import type pg from 'pg'
import { verifyDeclaredSource } from './manifest'
import { PGlite } from '@electric-sql/pglite'
import { describe, expect, it, vi } from 'vitest'
import baseline from '../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'
import { compileSecurity } from './security'
import { groupedForeignKeys, sourceForeignKeyColumns, foreignKeyTupleKey } from './foreign-key-groups'
import type { SourceTable, V2Plan } from './source'

// Isolate FK/catalog inspection; the existing defaults suites qualify the separate source-default producer.
vi.mock('./manifest-defaults', () => ({ verifyDeclaredDefaults: async () => ({ mismatches: [] }) }))

function fixture() {
  const authority = (name: string) => ({ table: name, classification: 'TENANT_RLS_REQUIRED',reason:'Synthetic tuple regression',supportingCapability:[],
    requiredRuntimePrivileges:['SELECT','INSERT','UPDATE'],requiredSystemPrivileges:[],invocationAuthority:'TENANT_USER',dbExecutionPrincipal:'TENANT_RUNTIME',reviewPriority:'NONE' } as const)
  const table = (name: string, columns: string[]): SourceTable => ({ name,source:'synthetic',sourceDigest:'synthetic',authority:authority(name),
    columns:columns.map(name=>({name,type:'text',notNull:name==='organization_id'||name==='id'})),foreignKeys:[] })
  const parent=table('tuple_parent',['id','organization_id','namespace','public_id'])
  const child=table('tuple_child',['id','organization_id','namespace','parent_id'])
  child.foreignKeys=sourceForeignKeyColumns(['organization_id','namespace','parent_id'],['organization_id','namespace','public_id'],parent.name)
  return {...baseline,authExecution:undefined,frameworkExecution:undefined,securityBlockers:[],tables:[parent,child]} as unknown as V2Plan
}

describe('current physical foreign-key tuple security source',()=>{
  it('retains grouping while preserving every individual column for existing source consumers',()=>{
    const keys=sourceForeignKeyColumns(['org','parent'],['organization_id','public_id'],'parent')
    expect(keys.map(key=>key.column)).toEqual(['org','parent'])
    expect(groupedForeignKeys(keys)).toHaveLength(1)
    expect(()=>groupedForeignKeys(keys.slice(1))).toThrow('UE_V2_FOREIGN_KEY_GROUP_INCOMPLETE')
    expect(()=>sourceForeignKeyColumns(['org'],[],'parent')).toThrow('UE_V2_FOREIGN_KEY_TUPLE_REQUIRED')
  })
  it('does not mistake independently sorted or swapped parent mappings for one constraint',()=>{
    expect(foreignKeyTupleKey(['org','parent'],['organization_id','public_id'])).toBe(foreignKeyTupleKey(['parent','org'],['public_id','organization_id']))
    expect(foreignKeyTupleKey(['org','parent'],['organization_id','public_id'])).not.toBe(foreignKeyTupleKey(['org','parent'],['public_id','organization_id']))
  })
  it('compiles one nullable tuple with one parent EXISTS, not independent column membership tests',()=>{
    const compiled=compileSecurity(fixture())
    expect(compiled.blockers).toEqual([])
    const rule=compiled.rules.find(rule=>rule.table==='tuple_child')!
    expect(rule.status).toBe('COMPLETE')
    expect(rule.checkPredicate?.match(/EXISTS/g)).toHaveLength(1)
    expect(rule.checkPredicate).toContain('"parent_id" IS NULL')
    expect(rule.checkPredicate).toContain('v2_fk."organization_id" = "tuple_child"."organization_id" AND v2_fk."namespace" = "tuple_child"."namespace" AND v2_fk."public_id" = "tuple_child"."parent_id"')
  })
  it('inspects one actual validated tuple, rejecting independent column FKs and NOT VALID substitutes',async()=>{
    const db=new PGlite()
    try{
      await db.exec(`CREATE TABLE tuple_parent(id text PRIMARY KEY,organization_id text NOT NULL UNIQUE,namespace text UNIQUE,public_id text UNIQUE,
        UNIQUE(organization_id,namespace,public_id));
        CREATE TABLE tuple_child(id text PRIMARY KEY,organization_id text NOT NULL REFERENCES tuple_parent(organization_id),
          namespace text REFERENCES tuple_parent(namespace),parent_id text REFERENCES tuple_parent(public_id));`)
      const plan=fixture();plan.currentModels={...plan.currentModels,models:[]};plan.statements=[]
      const inspect=()=>verifyDeclaredSource(db as unknown as pg.Client,plan)
      const before=await inspect()
      expect(before.mismatches).toContain('DECLARED_FOREIGN_KEY_MISMATCH:tuple_child.organization_id,namespace,parent_id')
      await db.exec('ALTER TABLE tuple_child ADD CONSTRAINT real_tuple FOREIGN KEY(organization_id,namespace,parent_id) REFERENCES tuple_parent(organization_id,namespace,public_id) NOT VALID')
      expect((await inspect()).status).toBe('FAIL')
      await db.exec('ALTER TABLE tuple_child VALIDATE CONSTRAINT real_tuple')
      expect((await inspect()).status).toBe('PASS_DECLARED_SOURCE_SUBSET')
    }finally{await db.close()}
  },20000)
  it('executes MATCH SIMPLE optional parents and refuses a tuple assembled from different visible parent rows',async()=>{
    const db=new PGlite()
    let step='setup'
    try{
      await db.exec(`CREATE ROLE union_eyes_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE union_eyes_system NOLOGIN NOSUPERUSER NOBYPASSRLS;
        CREATE TABLE tuple_parent(id text PRIMARY KEY,organization_id text NOT NULL,namespace text,public_id text);
        CREATE TABLE tuple_child(id text PRIMARY KEY,organization_id text NOT NULL,namespace text,parent_id text);`)
      await db.exec(compileSecurity(fixture()).statements.join('\n'))
      await db.exec(`SET ROLE union_eyes_runtime; SELECT set_config('app.current_org_id','org-a',false),set_config('app.current_user_id','synthetic-actor',false);`)
      // Regression: a nullable composite does not require ANY row from an absent optional parent.
      step='optional empty parent'
      await db.query("INSERT INTO tuple_child VALUES ('without-parent','org-a','unresolved',NULL)")
      step='seed visible parents'
      await db.query("INSERT INTO tuple_parent VALUES ('a','org-a','X','A'),('b','org-a','Y','B')")
      step='matching parent tuple'
      await db.query("INSERT INTO tuple_child VALUES ('valid','org-a','X','A')")
      await expect(db.query("INSERT INTO tuple_child VALUES ('split-parent','org-a','X','B')")).rejects.toMatchObject({code:'42501'})
      await expect(db.query("UPDATE tuple_child SET parent_id='B' WHERE id='valid'")).rejects.toMatchObject({code:'42501'})
      await expect(db.query("INSERT INTO tuple_child VALUES ('foreign','org-b',NULL,NULL)")).rejects.toMatchObject({code:'42501'})
      expect((await db.query('SELECT id FROM tuple_child ORDER BY id')).rows).toEqual([{id:'valid'},{id:'without-parent'}])
    }catch(error){throw new Error(step,{cause:error})}finally{await db.close()}
  },20000)
})


describe('source-owned composite self-parent visibility',()=>{
  it('compiles one typed invoker helper, preserving complete tuple mapping and MATCH SIMPLE',()=>{
    const plan=fixture(),self=plan.tables[0]
    self.name='tuple_self'
    self.columns.push({name:'parent_id',type:'text',notNull:false})
    self.foreignKeys=sourceForeignKeyColumns(['organization_id','namespace','parent_id'],['organization_id','namespace','public_id'],'tuple_self')
    plan.tables=[self]
    const compiled=compileSecurity(plan)
    expect(compiled.blockers).toEqual([])
    const functions=compiled.statements.filter(statement=>statement.startsWith('CREATE FUNCTION'))
    expect(functions).toHaveLength(1)
    expect(functions[0]).toContain('parent_key_0 text, parent_key_1 text, parent_key_2 text')
    expect(functions[0]).toContain('STABLE STRICT SECURITY INVOKER')
    expect(functions[0]).toContain('v2_parent."organization_id" = parent_key_0 AND v2_parent."namespace" = parent_key_1 AND v2_parent."public_id" = parent_key_2')
    expect(compiled.rules[0].checkPredicate).toContain('"parent_id" IS NULL')
    expect(compiled.rules[0].checkPredicate).toMatch(/ue_v2_visible_parent_[a-f0-9]+"\("organization_id", "namespace", "parent_id"\)/)
  })
  it('executes same-row self tuples without recursive UPDATE RLS and refuses split/foreign parents',async()=>{
    const plan=fixture(),self=plan.tables[0]
    self.name='tuple_self';self.columns.push({name:'parent_id',type:'text',notNull:false})
    self.foreignKeys=sourceForeignKeyColumns(['organization_id','namespace','parent_id'],['organization_id','namespace','public_id'],'tuple_self');plan.tables=[self]
    const db=new PGlite()
    try{
      await db.exec(`CREATE ROLE union_eyes_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS;CREATE ROLE union_eyes_system NOLOGIN NOSUPERUSER NOBYPASSRLS;
        CREATE TABLE tuple_self(id text PRIMARY KEY,organization_id text NOT NULL,namespace text,public_id text,parent_id text,
          UNIQUE(organization_id,namespace,public_id),FOREIGN KEY(organization_id,namespace,parent_id) REFERENCES tuple_self(organization_id,namespace,public_id));
        INSERT INTO tuple_self VALUES('foreign','org-b','X','F',NULL);`)
      await db.exec(compileSecurity(plan).statements.join('\n'))
      await db.exec(`SET ROLE union_eyes_runtime;SELECT set_config('app.current_org_id','org-a',false),set_config('app.current_user_id','synthetic-actor',false);`)
      await db.query("INSERT INTO tuple_self VALUES('no-parent','org-a',NULL,NULL,NULL),('a','org-a','X','A',NULL),('b','org-a','Y','B',NULL)")
      await db.query("INSERT INTO tuple_self VALUES('valid','org-a','X','C','A')")
      await expect(db.query("INSERT INTO tuple_self VALUES('split','org-a','X','D','B')")).rejects.toMatchObject({code:'42501'})
      await expect(db.query("INSERT INTO tuple_self VALUES('hidden','org-a','X','E','F')")).rejects.toMatchObject({code:'42501'})
      await expect(db.query("UPDATE tuple_self SET parent_id='B' WHERE id='valid'")).rejects.toMatchObject({code:'42501'})
      await db.query("UPDATE tuple_self SET parent_id=NULL WHERE id='valid'")
      await db.query("UPDATE tuple_self SET parent_id='A' WHERE id='valid'")
      expect((await db.query("SELECT parent_id FROM tuple_self WHERE id='valid'")).rows).toEqual([{parent_id:'A'}])
      expect((await db.query("SELECT id FROM tuple_self WHERE id='foreign'")).rows).toEqual([])
    }finally{await db.close()}
  },20000)
})
