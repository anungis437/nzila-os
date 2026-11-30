import {describe,it,expect} from 'vitest'
import {currentPhysicalSourceProgrammes} from '../../../../tooling/scripts/lib/union-eyes-companion-source-context'
import {RETAINED_EVIDENCE_GUARDS} from '../../db/auth/retained-evidence-guards'
import type {V2Plan} from './source'
import type {PhysicalGuardContract} from '../../db/auth/physical-guard-catalog'
const plan=(sql:string[])=>({statements:sql.map(sql=>({sql}))}) as V2Plan
const contract=(constraints:PhysicalGuardContract['constraints'])=>({source:'test-source',tables:['a','b'],functions:[],triggers:[],references:[],constraints})
describe('whole source physical constraint convergence',()=>{
 it('preserves exact source declaration while independently retaining catalog deparse',async()=>{
 const ack=RETAINED_EVIDENCE_GUARDS.flatMap(c=>c.constraints).find(c=>c.name==='signature_documents_provider_ack_ck')!
 expect(ack.definition).toContain("'internal'::text")
 const sql=`CREATE TABLE public.signature_documents(provider_acknowledged_at timestamptz,provider_envelope_id text,provider text,CONSTRAINT signature_documents_provider_ack_ck ${ack.createDefinition});`
 expect(await currentPhysicalSourceProgrammes(plan([sql]),[contract([ack])])).toEqual([sql])
 })
 it('reports every conflicting family identity without appending replacement DDL',async()=>{
 const c=contract(['a','b'].map(table_name=>({table_name,name:table_name+'_check',type:'c',definition:'CHECK (id > 0)'})))
 let error:unknown;try{await currentPhysicalSourceProgrammes(plan(['CREATE TABLE public.a(id int CONSTRAINT a_check CHECK(id<0));','CREATE TABLE public.b(id int CONSTRAINT b_check CHECK(id<0));']),[c])}catch(e){error=e}
 expect(error).toBeInstanceOf(Error)
 const conflicts=JSON.parse((error as Error).message.split('UE_CURRENT_PHYSICAL_SOURCE_CONSTRAINT_CONFLICTS:')[1])
 expect(conflicts.map((c:{table:string;constraint:string})=>[c.table,c.constraint])).toEqual([['a','a_check'],['b','b_check']])
 expect(conflicts.every((c:{declared:unknown;guard:unknown})=>c.declared&&c.guard)).toBe(true)
 })
})
