/** Released and additive SQL are independent declaration oracles, never executable bootstrap input. */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { getTableConfig, PgDialect, type PgTable } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import { employers } from '../../db/schema/union-structure-schema'
import * as memberLifecycle from '../../db/schema/member-lifecycle-schema'
import * as procedures from '../../db/schema/procedural-rules-schema'
import * as representation from '../../db/schema/representation-workflows-schema'
import { deadlines } from '../../db/schema/deadlines-schema'
import { deadlineReassignmentConvergence } from '../../db/schema/deadline-engine-schema'
import { parseSql, type ParseNode } from '../lib/sql-census/parse'
import { root, retainCurrentModelChecks, retainCurrentModelUniqueConstraints, assertCurrentModelConstraintDeclarations, type CurrentModel } from './source'

const declarations:PgTable[]=[...Object.values(memberLifecycle),employers,procedures.proceduralRuleSources,procedures.proceduralRuleSets,procedures.proceduralHolidayCalendars,
  procedures.proceduralRuleLifecycleEvents,procedures.grievanceProcedureBindings,procedures.grievanceProceduralFacts,procedures.grievanceProceduralExceptions,
  representation.grievanceGroupParticipants,representation.grievanceRepresentationRecords,representation.grievanceHandoffPackets,deadlines,deadlineReassignmentConvergence]
const identity=(table:string,parent:string,columns:string[],references:string[])=>JSON.stringify([table,parent,columns.map((column,index)=>[column,references[index]]).sort((a,b)=>a[0].localeCompare(b[0]))])
const names=(nodes:ParseNode[]|undefined)=>nodes?.map(node=>node.String.sval)??[]

it('retains every released procedural/representation FK and every new typed tenant-parent FK',async()=>{
 const expected=new Set<string>()
 const add=(table:string,node:ParseNode,column?:string)=>{
  if(node.contype!=='CONSTR_FOREIGN')return
  expected.add(identity(table,(node.pktable.schemaname??'public')+'.'+node.pktable.relname,names(node.fk_attrs).length?names(node.fk_attrs):[column!],names(node.pk_attrs)))
 }
 for(const tag of ['0094_procedural_rules','0095_representation_workflows','0097_grievance_handoff_packets','0104_case_procedure_sources','0108_member_lifecycle_facts']){
  const parsed=await parseSql(readFileSync(path.join(root,'apps/union-eyes/db/migrations-platform',tag+'.sql'),'utf8'))
  if(!parsed.ok)throw new Error(parsed.message)
  for(const statement of parsed.statements){
   const create=statement.CreateStmt
   if(create)for(const entry of create.tableElts??[]){
    if(entry.Constraint)add(create.relation.relname,entry.Constraint)
    if(entry.ColumnDef)for(const c of entry.ColumnDef.constraints??[])add(create.relation.relname,c.Constraint,entry.ColumnDef.colname)
   }
   const alter=statement.AlterTableStmt
   if(alter)for(const entry of alter.cmds??[]){const c=entry.AlterTableCmd?.def?.Constraint;if(c)add(alter.relation.relname,c)}
  }
 }
 // This strict forward declaration is inside PL/pgSQL, so parse its exact bounded source SQL.
 const convergence=readFileSync(path.join(root,'apps/union-eyes/db/migrations-platform/0107_base_integrity_source_convergence.sql'),'utf8')
 const declaration=convergence.match(/ALTER TABLE public\.employers ADD CONSTRAINT employers_parent_org_fk FOREIGN KEY\s*\([^;]*;/)
 expect(declaration).not.toBeNull()
 const parsedEmployer=await parseSql(declaration![0]);if(!parsedEmployer.ok)throw new Error(parsedEmployer.message)
 for(const statement of parsedEmployer.statements)for(const entry of statement.AlterTableStmt?.cmds??[]){const c=entry.AlterTableCmd?.def?.Constraint;if(c)add('employers',c)}
 expect(expected.size).toBe(41)
 const actual=new Set(declarations.flatMap(table=>{
  const config=getTableConfig(table)
  return config.foreignKeys.map(key=>{const reference=key.reference(),parent=getTableConfig(reference.foreignTable)
   return identity(config.name,(parent.schema??'public')+'.'+parent.name,reference.columns.map(column=>column.name),reference.foreignColumns.map(column=>column.name))})
 }))
 expect([...expected].filter(key=>!actual.has(key))).toEqual([])
})

it('keeps the employer CHECK exact across current Django and Drizzle producers',()=>{
 const config=getTableConfig(employers),check=config.checks.find(value=>value.name==='employers_parent_not_self_ck')!
 const value=new PgDialect().sqlToQuery(check.value).sql
 const declaration={name:check.name,value}
 const model={table:'employers',constraints:[],databaseConstraints:[{name:check.name,kind:'CheckConstraint',sql:'CONSTRAINT "employers_parent_not_self_ck" CHECK ((parent_company_id IS NULL OR parent_company_id <> id))'}]} as unknown as CurrentModel
 expect(retainCurrentModelChecks({[check.name]:declaration},model)).toEqual({[check.name]:declaration})
 expect(()=>retainCurrentModelChecks({[check.name]:{...declaration,value:'parent_company_id IS NULL'}},model)).toThrow('UE_V2_CURRENT_CONSTRAINT_DECLARATION_CONFLICT')
})

it('reports all conflicting model CHECK identities in one structured preflight without accepting either',()=>{
 const entry=(table:string,name:string)=>({symbol:table+'Declaration',model:{table,constraints:[],databaseConstraints:[{name,kind:'CheckConstraint',sql:'CHECK (a <> b)'}]} as unknown as CurrentModel,checks:{[name]:{name,value:'a = b'}}})
 const entries=[entry('first_model','first_ck'),entry('second_model','second_ck')]
 let caught:unknown
 try{assertCurrentModelConstraintDeclarations(entries)}catch(error){caught=error}
 expect(caught).toBeInstanceOf(Error)
 const prefix='UE_V2_CURRENT_CONSTRAINT_DECLARATION_CONFLICTS:'
 expect((caught as Error).message.startsWith(prefix)).toBe(true)
 const failures=JSON.parse((caught as Error).message.slice(prefix.length))
 expect(failures.map((value:{table:string;constraint:string})=>[value.table,value.constraint])).toEqual([['first_model','first_ck'],['second_model','second_ck']])
 expect(failures.every((value:{error:string})=>value.error.startsWith('UE_V2_CURRENT_CONSTRAINT_DECLARATION_CONFLICT:'))).toBe(true)
 const valid=entries.map(value=>({...value,checks:{[Object.keys(value.checks)[0]]:{name:Object.keys(value.checks)[0],value:'a <> b'}}}))
 expect(()=>assertCurrentModelConstraintDeclarations(valid)).not.toThrow()
})


describe('exact current-model named uniqueness baseline',()=>{
 const name='tenant_identity_uq',declaration={name,columns:['organization_id','id'],nullsNotDistinct:false}
 const model=(sql:string,extra:Record<string,unknown>={})=>({table:'example',constraints:[],databaseConstraints:[{name,kind:'UniqueConstraint',sql,...extra}]} as unknown as CurrentModel)
 it.each(['UNIQUE ("organization_id", "id")','UNIQUE NULLS DISTINCT ("organization_id", "id")'])('preserves an exact already-created constraint: %s',sql=>{
  expect(retainCurrentModelUniqueConstraints({[name]:declaration},model('CONSTRAINT "tenant_identity_uq" '+sql))).toEqual({[name]:declaration})
 })
 it.each([
  'UNIQUE ("id", "organization_id")',
  'UNIQUE NULLS NOT DISTINCT ("organization_id", "id")',
  'UNIQUE ("organization_id", "id") DEFERRABLE INITIALLY DEFERRED',
  'UNIQUE ("organization_id", "id") WHERE (id IS NOT NULL)',
 ])('refuses changed order/nulls/deferral/predicate: %s',sql=>{
  expect(()=>retainCurrentModelUniqueConstraints({[name]:declaration},model('CONSTRAINT "tenant_identity_uq" '+sql))).toThrow('UE_V2_CURRENT_UNIQUE_CONSTRAINT_DECLARATION_CONFLICT')
 })
 it('refuses an index-backed conditional constraint and reports UNIQUE plus CHECK conflicts together',()=>{
  expect(()=>retainCurrentModelUniqueConstraints({[name]:declaration},model('CREATE UNIQUE INDEX tenant_identity_uq ON example(organization_id,id) WHERE id IS NOT NULL',{deferredUniqueIndex:true}))).toThrow('UE_V2_CURRENT_UNIQUE_CONSTRAINT_DECLARATION_CONFLICT')
  const current=model('CONSTRAINT "tenant_identity_uq" UNIQUE ("id", "organization_id")')
  current.databaseConstraints!.push({name:'check_ck',kind:'CheckConstraint',sql:'CHECK(a <> b)'})
  let caught:unknown
  try{assertCurrentModelConstraintDeclarations([{symbol:'example',model:current,checks:{check_ck:{name:'check_ck',value:'a = b'}},uniqueConstraints:{[name]:declaration}}])}catch(error){caught=error}
  const conflicts=JSON.parse((caught as Error).message.split('UE_V2_CURRENT_CONSTRAINT_DECLARATION_CONFLICTS:')[1])
  expect(conflicts.map((entry:{constraint:string})=>entry.constraint)).toEqual(['check_ck',name])
 })
})
