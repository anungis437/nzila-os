/** Complete function facet for the final117 H&S programme. Policy/table admission is separately mandatory. */
import {isDeepStrictEqual} from 'node:util'
import {projectCurrentCompilerSecurity,type CurrentFunctionDescriptor} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import {projectFunctionExecutionAttributes} from '../../../../tooling/scripts/lib/union-eyes-function-execution-attributes'
import {compileAuthBootstrapSql} from '../../scripts/bootstrap-v2/auth-sql'
import {compileAuthorityMembershipReaderSql} from '../../lib/authority/store/platform-identity'
import {compileExternalReadRolePreparationSql} from '../../lib/external-resource-read/source'
import {compileCaseDomainSupportSql} from './case-primary-domain-guards'
import {HS_AUTHORITY_CATALOG_QUERY,HS_CASE_SOURCE_DIGEST,HS_FUNCTIONS,compileHealthSafetyIncidentAuthoritySql,healthSafetyCurrentFunctions} from './health-safety-incident-authority'
import {HS_WORKFLOW_FUNCTIONS,HS_WORKFLOW_CURRENT_FUNCTIONS,HS_WORKFLOW_POLICY_TABLES,compileHealthSafetyWorkflowInstallationSql} from './health-safety-workflow-authority'
import {projectSourcePhysicalTriggers} from '../../scripts/bootstrap-v2/physical-trigger-source'
import {admissionQueries,physicalTriggerViolations} from '../../lib/operations/catalog-admission-core.mjs'
import {assertPolicySourceArtifactBytes,assertPolicySourceBinding,completePolicySourceViolations,type PolicySourceBinding,type PolicySourceTable} from '../../../../tooling/scripts/lib/union-eyes-policy-source-contract'
import {assertTableGeometryArtifactBytes,assertTableGeometrySourceBinding,tableGeometryCatalogQuery,tableGeometryViolations,type TableGeometry,type TableGeometrySourceArtifact} from '../../../../tooling/scripts/lib/union-eyes-table-geometry'
import type {InstallerOwnerContext} from './installer-owner-context'
import {CASE_AUTHORITY_READER_ROLE} from './case-authority-reader-schema'
import {compileFormalPersonIdentitySql} from './formal-person-identity'
import {assertHealthSafetyWorkflowSourceEpoch} from './health-safety-workflow-source-pins'
const literal=(value:string)=>`'${value.replaceAll("'","''")}'`
function replaceExactly(source:string,before:string,after:string,count:number){if(source.split(before).length!==count+1)throw Error('Exact H&S catalogue source geometry changed');return source.split(before).join(after)}
/** Function/role/policy/qualified-trigger facet, also executable in the component PostgreSQL version. */
export function healthSafetyWorkflowFunctionCatalogueQuery(){
 const oldNames=HS_FUNCTIONS.map(fn=>literal(fn.name)).join(','),names=[...HS_FUNCTIONS,...HS_WORKFLOW_FUNCTIONS].map(fn=>literal(fn.name)).join(',')
 let query=replaceExactly(HS_AUTHORITY_CATALOG_QUERY,oldNames,names,2)
 query=replaceExactly(query,"to_regclass('public.workplace_incidents'),to_regclass('public.ue_health_safety_incident_bindings'),to_regclass('public.audit_logs')",HS_WORKFLOW_POLICY_TABLES.map(table=>`to_regclass(${literal(table)})`).join(','),1)
 query=replaceExactly(query,"'workplace_incidents','ue_health_safety_incident_bindings','audit_logs'",HS_WORKFLOW_POLICY_TABLES.map(table=>literal(table.slice('public.'.length))).join(','),1)
 query=replaceExactly(query,") AND reader.rolname="," OR (n.nspname='public' AND p.proname IN('ue_case_domain_authorized','ue_case_person_source_v1','ue_case_person_projection_read_v1','ue_case_represented_identity_v1'))) AND reader.rolname=",1)
 query=replaceExactly(query,"jsonb_build_object('table',c.relname,'name',t.tgname","jsonb_build_object('tableSchema',(SELECT trigger_namespace.nspname FROM pg_namespace trigger_namespace WHERE trigger_namespace.oid=c.relnamespace),'table',c.relname,'name',t.tgname",1)
 const completeTriggerQuery=admissionQueries.find(query=>query.name==='physicalTriggers')?.sql
 if(!completeTriggerQuery)throw Error('Canonical complete qualified trigger query required')
 const mainFrom=' FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang CROSS JOIN pg_roles reader'
 query=replaceExactly(query,mainFrom,` ,(SELECT COALESCE(jsonb_agg(to_jsonb(complete_trigger)),'[]'::jsonb) FROM (${completeTriggerQuery}) complete_trigger) AS complete_physical_triggers\n`+mainFrom,1)
 return query
}
/** Full nativePG16 programme query. The narrower function facet cannot satisfy whole admission. */
export function healthSafetyWorkflowCatalogueQuery(){
 const mainFrom=' FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang CROSS JOIN pg_roles reader'
 return replaceExactly(healthSafetyWorkflowFunctionCatalogueQuery(),mainFrom,` ,(SELECT COALESCE(jsonb_agg(to_jsonb(complete_geometry)),'[]'::jsonb) FROM (${tableGeometryCatalogQuery(HS_WORKFLOW_POLICY_TABLES)}) complete_geometry) AS complete_table_geometry\n`+mainFrom,1)
}
const sharedCaseProgrammes=()=>[compileFormalPersonIdentitySql(),compileCaseDomainSupportSql()]
const sharedProgrammes=()=>[compileAuthBootstrapSql({rolesPreprovisioned:true}),compileAuthorityMembershipReaderSql(),...sharedCaseProgrammes(),compileExternalReadRolePreparationSql({rolesPreprovisioned:true})]
const requiredShared=['public.ue_case_domain_authorized(uuid,uuid,text)','public.ue_case_person_source_v1(uuid,uuid,uuid)','public.ue_case_person_projection_read_v1(uuid,uuid)','public.ue_case_represented_identity_v1(uuid,uuid,uuid)']
const normalize=(fn:CurrentFunctionDescriptor)=>({...fn,executeAcl:[...fn.executeAcl].sort((a,b)=>a.role.localeCompare(b.role))})
export async function healthSafetyWorkflowCurrentFunctions(){
 assertHealthSafetyWorkflowSourceEpoch(sharedCaseProgrammes(),compileHealthSafetyIncidentAuthoritySql()+'\n'+compileHealthSafetyWorkflowInstallationSql())
 const shared=(await projectCurrentCompilerSecurity(sharedProgrammes())).functions
 const required=requiredShared.map(signature=>{
  const found=shared.filter(fn=>fn.signature===signature)
  if(found.length!==1)throw Error('Final117 H&S shared source profile is required: '+signature)
  return found[0]
 })
 if(required[0].bodyDigest!==HS_CASE_SOURCE_DIGEST)throw Error('Final H&S copied predicate does not bind the actual current case source')
 const own=(await projectCurrentCompilerSecurity([compileHealthSafetyWorkflowInstallationSql()])).functions
 if(own.length!==HS_WORKFLOW_CURRENT_FUNCTIONS.length||own.some(fn=>!HS_WORKFLOW_CURRENT_FUNCTIONS.some(expected=>isDeepStrictEqual(normalize(fn),normalize(expected)))))throw Error('Exact owned H&S workflow source profiles differ')
 return [...await healthSafetyCurrentFunctions(),...own,...required]
}
export async function healthSafetyWorkflowExecutionAttributes(){
 const expected=await healthSafetyWorkflowCurrentFunctions()
 const headers=await projectFunctionExecutionAttributes([...sharedProgrammes(),compileHealthSafetyIncidentAuthoritySql(),compileHealthSafetyWorkflowInstallationSql()])
 return expected.map(fn=>{
  const matching=headers.filter(header=>header.signature===fn.signature)
  if(matching.length!==1)throw Error('Exact H&S execution-header source profile is required: '+fn.signature)
  return matching[0]
 })
}
/** This is deliberately only a function facet. It never grants whole-program eligibility on its own. */
export async function healthSafetyWorkflowFunctionViolations(rows:Record<string,unknown>[]){
 const {currentFunctionViolations}=await import('../../lib/operations/catalog-admission-core.mjs')
 const violations=currentFunctionViolations(await healthSafetyWorkflowCurrentFunctions(),rows)
 for(const expected of await healthSafetyWorkflowExecutionAttributes()){
  const actual=rows.find(row=>row.signature===expected.signature)
  if(!actual||Object.entries(expected).some(([key,value])=>!isDeepStrictEqual(actual[key],value)))violations.push(expected.signature+': exact source execution attributes differ')
 }
 return violations
}
/** Source-derived qualified attachments, including extras in any non-system schema. Not whole-program admission. */
export async function healthSafetyWorkflowTriggerViolations(rows:Record<string,unknown>[]){
 const programmes=[compileHealthSafetyIncidentAuthoritySql(),compileHealthSafetyWorkflowInstallationSql()]
 const functions=(await projectCurrentCompilerSecurity(programmes)).functions
 const owners=Object.fromEntries(HS_WORKFLOW_POLICY_TABLES.map(table=>[table,'ue_v2_owner']))
 const expected=await projectSourcePhysicalTriggers([],programmes,owners)
 const actual=rows[0]?.complete_physical_triggers
 if(!Array.isArray(actual))return ['Complete qualified H&S physical trigger catalogue is missing']
 return physicalTriggerViolations(expected,actual,functions)
}
export interface HealthSafetyWorkflowSourceContext {
 /** Whole effective ordered additive current installation, including manifest grants and all policy producers. */
 programmes:readonly string[]
 /** Whole ordered physical declarations, with source types/constraints/indexes for all six protected tables. */
 physicalProgrammes:readonly string[]
 tables:readonly PolicySourceTable[]
 policyArtifactBytes:string
 policyArtifactSha256:string
 geometryArtifactBytes:string
 geometryArtifactSha256:string
 ownerTopology:InstallerOwnerContext
}
/** All facets are mandatory. Independent committed source artifacts supply expectations, never this target. */
export async function healthSafetyWorkflowAuthorityViolations(rows:Record<string,unknown>[],context?:HealthSafetyWorkflowSourceContext):Promise<string[]>{
 if(!context)return ['Complete independently source-bound H&S workflow context is required']
 assertPolicySourceArtifactBytes(context.policyArtifactBytes,context.policyArtifactSha256)
 assertTableGeometryArtifactBytes(context.geometryArtifactBytes,context.geometryArtifactSha256)
 const policies=JSON.parse(context.policyArtifactBytes) as PolicySourceBinding
 const geometry=JSON.parse(context.geometryArtifactBytes) as TableGeometrySourceArtifact
 const expectedPolicies=await assertPolicySourceBinding(context.programmes,HS_WORKFLOW_POLICY_TABLES,context.tables,policies)
 await assertTableGeometrySourceBinding(context.physicalProgrammes,HS_WORKFLOW_POLICY_TABLES,geometry)
 const projected=await projectCurrentCompilerSecurity(context.programmes)
 for(const expected of await healthSafetyWorkflowCurrentFunctions()){
  const matches=projected.functions.filter(fn=>fn.signature===expected.signature)
  if(matches.length!==1||!isDeepStrictEqual(normalize(matches[0]),normalize(expected)))throw Error('Whole-source H&S function graph differs: '+expected.signature)
 }
 const violations=[...await healthSafetyWorkflowFunctionViolations(rows),...await healthSafetyWorkflowTriggerViolations(rows)]
 const first=rows[0]
 if(!first)return [...violations,'H&S workflow catalogue is absent']
 if(['rolsuper','rolbypassrls','rolcanlogin','rolinherit','rolcreatedb','rolcreaterole','runtime_reader_member','system_reader_member'].some(key=>first[key]!==false)||first.reader_public_usage!==true||first.reader_public_create!==false||first.reader_public_grant_option!==false)violations.push('Exact bounded H&S reader role/schema graph differs')
 if(!isDeepStrictEqual(first.owner_topology,context.ownerTopology))violations.push('Exact declared H&S database owner/schema/expanded ACL context differs')
 const actualPolicies=first.programme_policies
 if(!Array.isArray(actualPolicies))violations.push('Complete H&S policy catalogue is absent')
 else violations.push(...completePolicySourceViolations(expectedPolicies,actualPolicies,HS_WORKFLOW_POLICY_TABLES))
 const actualGeometry=first.complete_table_geometry
 if(!Array.isArray(actualGeometry))violations.push('Complete H&S table geometry catalogue is absent')
 else violations.push(...tableGeometryViolations(geometry.tables,actualGeometry as TableGeometry[],HS_WORKFLOW_POLICY_TABLES))
 const tables=first.protected_tables
 if(!Array.isArray(tables)||tables.length!==HS_WORKFLOW_POLICY_TABLES.length)violations.push('Complete protected H&S object set differs')
 for(const qualified of HS_WORKFLOW_POLICY_TABLES){
  const table=qualified.slice('public.'.length),actual=Array.isArray(tables)?tables.find(row=>row.table===table):undefined
  const privileges=(role:string)=>projected.tableGrants.find(grant=>grant.schema==='public'&&grant.table===table&&grant.role===role)?.privileges??[]
  const columns=projected.columnGrants.filter(grant=>grant.schema==='public'&&grant.table===table&&grant.role===CASE_AUTHORITY_READER_ROLE)
  const expectedColumns=columns.find(grant=>grant.privilege==='SELECT')?.columns??[]
  const equalSet=(a:unknown,b:readonly string[])=>Array.isArray(a)&&isDeepStrictEqual([...a].sort(),[...b].sort())
  const systemAny=privileges('union_eyes_system').length>0||projected.columnGrants.some(grant=>grant.schema==='public'&&grant.table===table&&grant.role==='union_eyes_system'&&grant.columns.length>0)
  if(!actual||actual.owner!=='ue_v2_owner'||actual.rls!==true||actual.forceRls!==true||!equalSet(actual.readerColumns,expectedColumns)||!equalSet(actual.readerTablePrivileges,privileges(CASE_AUTHORITY_READER_ROLE))||!equalSet(actual.runtimePrivileges,privileges('union_eyes_runtime'))||actual.systemAny!==systemAny||columns.some(grant=>grant.privilege!=='SELECT'||grant.grantable))violations.push(qualified+': complete source owner/RLS/effective grants differ')
 }
 return violations
}
