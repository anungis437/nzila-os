/** Whole preserving constructor on actual component SQL. NativePG16/full source artifacts remain separate gates. */
import {readFileSync} from 'node:fs'
import {afterAll,beforeAll,describe,expect,it} from 'vitest'
import {healthSafetyIncidentFixture} from '../__tests__/health-safety-incident-testkit'
import {declareHealthSafetyWorkflowStores} from '../__tests__/health-safety-workflow-testkit'
import {INSTALLER_OWNER_CONTEXT_QUERY,type InstallerOwnerContext} from './installer-owner-context'
import {compileHealthSafetyWorkflowForwardSql,immutableHealthSafetyCoreReference} from './health-safety-workflow-programme'
import {healthSafetyWorkflowCurrentFunctions,healthSafetyWorkflowExecutionAttributes,healthSafetyWorkflowFunctionCatalogueQuery,healthSafetyWorkflowTriggerViolations} from './health-safety-workflow-current-contract'
import {currentFunctionViolations} from '../../lib/operations/catalog-admission-core.mjs'
import {compileCanonicalMembershipGrant} from '../../../../packages/db/src/auth-storage-authority/membership-semantics'
import {INSTALLER_FUNCTION_OWNER_ROLES} from '../../scripts/bootstrap-v2/execution-roles'
import {CASE_AUTHORITY_READER_ROLE} from './case-authority-reader-schema'
let f:Awaited<ReturnType<typeof healthSafetyIncidentFixture>>
let raw:string
const signature='public.ue_hs_case_authorized(uuid,uuid,text,text)'
beforeAll(async()=>{
 f=await healthSafetyIncidentFixture({corePhase:'immutable-forward-preimage'})
 // The legacy synthetic fixture creates this schema as postgres. The actual
 // canonical source declares ue_v2_owner; model that ownership before testing
 // the genuine protected installer, without adding any runtime/private grants.
 const source=JSON.parse(readFileSync(new URL('../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json',import.meta.url),'utf8')) as {statements:Array<{canonicalId:string;sql:string}>}
 expect(source.statements.find(statement=>statement.canonicalId==='CURRENT_SCHEMA:user_management')?.sql).toBe('CREATE SCHEMA user_management AUTHORIZATION ue_v2_owner;')
 await f.db.exec('ALTER SCHEMA user_management OWNER TO ue_v2_owner')
 // Match the existing minimum-installer delegation, absent from the legacy
 // synthetic fixture: only the trusted installer inherits function ownership.
 expect(INSTALLER_FUNCTION_OWNER_ROLES).toContain(CASE_AUTHORITY_READER_ROLE)
 await f.db.exec('ALTER ROLE ue_v2_owner INHERIT')
 await f.db.exec(compileCanonicalMembershipGrant('ue_v2_owner',[CASE_AUTHORITY_READER_ROLE],{inherit:true,set:true,memberRoleInherit:true}))
 await declareHealthSafetyWorkflowStores(f)
 raw=readFileSync(new URL('../migrations-cache/0084_health_safety_source_context_and_followthrough_rls.sql',import.meta.url),'utf8')
 expect(raw).toBe(await compileHealthSafetyWorkflowForwardSql())
},60000)
afterAll(async()=>{await f?.db.close()})
const newProgrammeCount=async()=>(await f.db.query<{count:number}>("SELECT count(*)::int AS count FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN('ue_hs_metadata_administrator','ue_hs_context_write_guard','ue_hs_intake_completion_guard','ue_hs_workflow_audit_guard')")).rows[0].count
const oldProfile=async()=>{
 const reference=await immutableHealthSafetyCoreReference(),rows=(await f.db.query(healthSafetyWorkflowFunctionCatalogueQuery())).rows
 expect(currentFunctionViolations(reference.profiles,rows)).toEqual([])
 expect(await newProgrammeCount()).toBe(0)
}
describe('entire scoped0084 preserving source constructor',()=>{
 it('executes the complete raw migration under both database-owner contexts and preserves old rows plus expanded schema ACL',async()=>{
  const original=(await f.db.query<{topology:InstallerOwnerContext}>(INSTALLER_OWNER_CONTEXT_QUERY)).rows[0].topology
  const database=String((await f.db.query('SELECT current_database() AS name')).rows[0].name)
  const quote=(value:string)=>'"'+value.replaceAll('"','""')+'"'
  const historical=(await f.db.query('SELECT md5(to_jsonb(w)::text) AS hash FROM workplace_incidents w WHERE id=$1',[f.historical])).rows
  try{
   for(const databaseOwner of [original.databaseOwner,'ue_v2_owner']){
    await f.db.exec(`ALTER DATABASE ${quote(database)} OWNER TO ${quote(databaseOwner)}`)
    const before=(await f.db.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows[0].topology
    await f.db.exec('BEGIN')
    if(databaseOwner==='ue_v2_owner')await f.db.exec('SET LOCAL ROLE ue_v2_owner')
    try{
     await f.db.exec(raw)
     const rows=(await f.db.query(healthSafetyWorkflowFunctionCatalogueQuery())).rows
     expect(currentFunctionViolations(await healthSafetyWorkflowCurrentFunctions(),rows)).toEqual([])
     for(const expected of await healthSafetyWorkflowExecutionAttributes()){
      const actual=rows.find(row=>row.signature===expected.signature)
      expect(actual).toBeTruthy();for(const [key,value] of Object.entries(expected))expect(actual?.[key]).toEqual(value)
     }
     expect(await healthSafetyWorkflowTriggerViolations(rows)).toEqual([])
     expect(rows[0].reader_public_create).toBe(false)
     expect((await f.db.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows[0].topology).toEqual(before)
    }finally{await f.db.exec('ROLLBACK')}
    expect((await f.db.query('SELECT md5(to_jsonb(w)::text) AS hash FROM workplace_incidents w WHERE id=$1',[f.historical])).rows).toEqual(historical)
    expect((await f.db.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows[0].topology).toEqual(before)
    await oldProfile()
   }
  }finally{await f.db.exec(`ALTER DATABASE ${quote(database)} OWNER TO ${quote(original.databaseOwner)}`)}
  expect((await f.db.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows[0].topology).toEqual(original)
 })
 it.each([
  ['old public execute ACL',`GRANT EXECUTE ON FUNCTION ${signature} TO PUBLIC`,'body/metadata/ACL differs'],
  ['old same-name overload',"CREATE FUNCTION public.ue_hs_case_authorized(row_org uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$",'overload differs'],
  ['private fixed structural-helper execute ACL','GRANT EXECUTE ON FUNCTION public.ue_case_person_source_v1(uuid,uuid,uuid) TO union_eyes_runtime','body/metadata/ACL differs'],
 ])('refuses %s and leaves no partial upgrade',async(_label,tamper,message)=>{
  await f.db.exec('BEGIN')
  try{await f.db.exec(tamper);await expect(f.db.exec(raw)).rejects.toThrow(message)}finally{await f.db.exec('ROLLBACK')}
  await oldProfile()
 })
})
