import {externalPacketDeclarationEntries} from '../rls-storage-authority/external-packet'
/** Source/facet controls only. Whole independent source artifacts and native product journeys remain mandatory. */
import {readFileSync} from 'node:fs'
import path from 'node:path'
import {describe,expect,it} from 'vitest'
import {compileExternalPacketCurrentInstallationSql,assertExternalPacketCurrentSourceBinding,externalPacketDeclaredColumns,externalPacketCompanionViolations,COMPLETE_EXTERNAL_PACKET_SCOPE} from './external-packet-companion'
import {compileExternalPacketSourcePoliciesFromColumns,externalPacketPurposeColumns,EXTERNAL_PACKET_RESPONDENT_COLUMNS} from '../../lib/representation-workflows/external-packet-source-policies'
import {projectCurrentCompilerSecurity} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import {externalPacketRoleViolations} from '../../lib/operations/catalog-admission-core.mjs'
const physical=()=>{
 const plan=JSON.parse(readFileSync(new URL('../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json',import.meta.url),'utf8')) as {statements:Array<{sql:string}>}
 return plan.statements.map(statement=>statement.sql)
}
describe('source-owned current114 packet producer and strict role facet',()=>{
 it('binds the synchronous actual-export programme byte-for-byte to actual physical source declarations',async()=>{
  await expect(assertExternalPacketCurrentSourceBinding({physicalProgrammes:physical(),programme:compileExternalPacketCurrentInstallationSql()})).resolves.toBeUndefined()
  expect(COMPLETE_EXTERNAL_PACKET_SCOPE).toHaveLength(38)
  for(const entry of externalPacketDeclarationEntries){expect(entry.classification).toBe('TENANT_RLS_REQUIRED');expect(entry.requiredRuntimePrivileges).toEqual([]);expect(entry.requiredSystemPrivileges).toEqual([]);expect(entry.invocationAuthority).toBe('NONE');expect(entry.dbExecutionPrincipal).toBe('NONE')}
  expect(COMPLETE_EXTERNAL_PACKET_SCOPE).toContain('public.ue_external_packet_requests')
  expect(COMPLETE_EXTERNAL_PACKET_SCOPE).toContain('public.audit_logs')
  expect(COMPLETE_EXTERNAL_PACKET_SCOPE).toContain('public.case_respondents')
  expect(externalPacketDeclaredColumns().find(entry=>entry.table==='case_respondents')?.select).toEqual(EXTERNAL_PACKET_RESPONDENT_COLUMNS)
  for(const column of EXTERNAL_PACKET_RESPONDENT_COLUMNS)expect(()=>externalPacketPurposeColumns('case_respondents',EXTERNAL_PACKET_RESPONDENT_COLUMNS.filter(value=>value!==column))).toThrow('respondent source column is absent')
  for(const select of [[...EXTERNAL_PACKET_RESPONDENT_COLUMNS,'id'],EXTERNAL_PACKET_RESPONDENT_COLUMNS.slice(1),[...EXTERNAL_PACKET_RESPONDENT_COLUMNS].reverse()])expect(()=>compileExternalPacketSourcePoliciesFromColumns(externalPacketDeclaredColumns().map(entry=>entry.table==='case_respondents'?{...entry,select}:entry))).toThrow('purpose-bound respondent')
  expect(externalPacketDeclaredColumns().find(entry=>entry.table==='organization_members')?.select).toEqual(['deleted_at','name','organization_id','user_id'])
  expect(()=>externalPacketPurposeColumns('organization_members',['name','organization_id','user_id'])).toThrow('column is absent')
  expect(()=>compileExternalPacketSourcePoliciesFromColumns(externalPacketDeclaredColumns().map(entry=>entry.table==='organization_members'?{...entry,select:[...entry.select,'tenant_id']}:entry))).toThrow('purpose-bound')
 })
 it('refuses stale programme bytes and missing/malformed/duplicate source columns without target fallback',async()=>{
  await expect(assertExternalPacketCurrentSourceBinding({physicalProgrammes:physical(),programme:compileExternalPacketCurrentInstallationSql()+'\n-- unbound'})).rejects.toThrow('EXACT_PHYSICAL_SOURCE')
  await expect(assertExternalPacketCurrentSourceBinding({physicalProgrammes:[],programme:compileExternalPacketCurrentInstallationSql()})).rejects.toThrow()
  const columns=externalPacketDeclaredColumns()
  expect(()=>compileExternalPacketSourcePoliciesFromColumns(columns.slice(1))).toThrow('Exact ordered')
  for(const select of [['id','id'],['id; SELECT 1']])expect(()=>compileExternalPacketSourcePoliciesFromColumns(columns.map((entry,index)=>index?entry:{...entry,select}))).toThrow('Exact ordered')
 })
 it('requires the independent complete context; the function facet cannot manufacture whole programme eligibility',async()=>{
  expect(await externalPacketCompanionViolations([])).toEqual(['Complete independently source-bound external packet context is required'])
 })
 it('accepts only the source-owned isolated role/namespace/function-execution facet and refuses each authority expansion',async()=>{
  const {functions}=await projectCurrentCompilerSecurity([compileExternalPacketCurrentInstallationSql()])
  const role={rolname:'ue_external_packet_reader',isolated:true,public_usage:true,auth_usage:true,...Object.fromEntries(['rolsuper','rolinherit','rolcreaterole','rolcreatedb','rolcanlogin','rolbypassrls','rolreplication','public_create','public_grant_option','auth_create','auth_grant_option','any_create'].map(key=>[key,false]))}
  const snapshot={externalPacketRole:[role],currentFunctions:functions,externalPacketSchemas:['public','user_management'].map(schema=>({schema,usage:true,create:false,grantable:false})),externalPacketOwnedFunctions:functions.filter(fn=>fn.owner===role.rolname).map(fn=>({signature:fn.signature}))}
  expect(externalPacketRoleViolations(functions,snapshot)).toEqual([])
  for(const flag of ['rolcanlogin','rolinherit','rolbypassrls','rolreplication','public_create','auth_create','any_create'])expect(externalPacketRoleViolations(functions,{...snapshot,externalPacketRole:[{...role,[flag]:true}]})).not.toEqual([])
  expect(externalPacketRoleViolations(functions,{...snapshot,externalPacketRole:[{...role,isolated:false}]})).not.toEqual([])
  expect(externalPacketRoleViolations(functions,{...snapshot,externalPacketSchemas:[...snapshot.externalPacketSchemas,{schema:'unreviewed',usage:true,create:false,grantable:false}]})).not.toEqual([])
  expect(externalPacketRoleViolations(functions,{...snapshot,externalPacketOwnedFunctions:[...snapshot.externalPacketOwnedFunctions,{signature:'rogue.extra()'}]})).not.toEqual([])
  expect(externalPacketRoleViolations(functions,{...snapshot,currentFunctions:[...functions,{schema:'public',name:'unexpected',signature:'public.unexpected()',owner:'ue_v2_owner',executeAcl:[{role:role.rolname,grantable:false}]}]})).not.toEqual([])
 })
})

/** Uses current compiler source and the committed physical plan, without granting stale plan commitments eligibility. */
describe('complete current packet source call closure',()=>{
 it('binds every actual transitive call and source INSERT column list using the full ordered current producer graph',async()=>{
  const [{currentSecurityPrograms,CURRENT_CASE_GUARDS},{compileSecurity},{currentPhysicalSourceProgrammes},{currentEnterpriseWorkflowGuards},{sourceFunctionDependencyClosure},{EXTERNAL_PACKET_CURRENT_FUNCTIONS},{protectedWorkflowSourcePaths}]=await Promise.all([
   import('../../../../tooling/scripts/lib/union-eyes-current-security-programs'),import('../../scripts/bootstrap-v2/security'),import('../../../../tooling/scripts/lib/union-eyes-companion-source-context'),import('./enterprise-workflow-guards'),import('./source-function-dependencies'),import('../../lib/representation-workflows/external-packet-current-program'),import('../../scripts/bootstrap-v2/protected-workflow-source')])
  const root=path.resolve(import.meta.dirname,'../../../..'),plan=JSON.parse(readFileSync(path.join(root,'docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'),'utf8'))
  const programmes=currentSecurityPrograms(plan),security=compileSecurity(plan)
  expect(security.blockers).toEqual([])
  const source=[...programmes.auth,programmes.framework,...security.statements,...programmes.messaging,...programmes.preCompanionGuards,...programmes.companions,...programmes.postCompanionGuards,programmes.externalRead.prepare,programmes.externalRead.install,programmes.externalRead.authBridge,programmes.externalRead.finalize]
  const physical=await currentPhysicalSourceProgrammes(plan,[...CURRENT_CASE_GUARDS,...currentEnterpriseWorkflowGuards(plan.tables)],[...programmes.messaging,...programmes.companions])
  const {functions}=await projectCurrentCompilerSecurity(source)
  const closure=await sourceFunctionDependencyClosure({functions,programmes:source,physicalProgrammes:physical,roots:EXTERNAL_PACKET_CURRENT_FUNCTIONS.map(fn=>'public.'+fn.name)})
  expect(closure.length).toBeGreaterThan(EXTERNAL_PACKET_CURRENT_FUNCTIONS.length)
  expect(closure.some(fn=>fn.name==='ue_external_packet_events')).toBe(false)
  expect(closure.some(fn=>fn.name==='auth_business_org_authorized')).toBe(true)
  expect(protectedWorkflowSourcePaths(root)).toContain('apps/union-eyes/db/auth/source-function-dependencies.ts')
 })
})
