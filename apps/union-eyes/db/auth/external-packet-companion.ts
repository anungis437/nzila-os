/** One additive current114 programme, derived from declared source columns. No target catalogue supplies authority. */
import {isDeepStrictEqual} from 'node:util'
import {createHash} from 'node:crypto'
import {parseSql,type ParseNode} from '../../scripts/lib/sql-census/parse'
import type {CurrentPolicyDescriptor} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import {is} from 'drizzle-orm'
import {PgTable,getTableConfig} from 'drizzle-orm/pg-core'
import * as applicationSchema from '../schema'
import {caseAuthorityScopes} from '../schema/domains/claims/case-authority-scope'
import {ueImportedDocumentEvidence} from '../schema/ingestion-schema'
import {EXTERNAL_PACKET_OWNER} from '../../lib/representation-workflows/external-packet-owner'
import {EXTERNAL_PACKET_CURRENT_FUNCTIONS,EXTERNAL_PACKET_CURRENT_POLICY_TABLES,compileExternalPacketCurrentProgramFromColumns,compileExternalPacketCurrentProgramSql} from '../../lib/representation-workflows/external-packet-current-program'
import {EXTERNAL_PACKET_SOURCE_TABLES,externalPacketPurposeColumns,type ExternalPacketSourceColumnDescriptor} from '../../lib/representation-workflows/external-packet-source-policies'
import {projectCurrentCompilerSecurity} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import {projectFunctionExecutionAttributes} from '../../../../tooling/scripts/lib/union-eyes-function-execution-attributes'
import {assertPolicySourceArtifactBytes,assertPolicySourceBinding,completePolicySourceViolations,type PolicySourceBinding} from '../../../../tooling/scripts/lib/union-eyes-policy-source-contract'
import {assertTableGeometryArtifactBytes,tableGeometryCatalogQuery,tableGeometryViolations,type TableGeometrySourceArtifact,type TableGeometry} from '../../../../tooling/scripts/lib/union-eyes-table-geometry'
import {assertCompleteCompanionGeometrySource,type CompleteCompanionSourceContext} from '../../../../tooling/scripts/lib/union-eyes-companion-source-context'
import {projectSourcePhysicalTriggers} from '../../scripts/bootstrap-v2/physical-trigger-source'
import {admissionQueries,currentFunctionViolations,currentFunctionExecutionViolations,physicalTriggerViolations,externalPacketRoleViolations} from '../../lib/operations/catalog-admission-core.mjs'
import {INSTALLER_OWNER_CONTEXT_QUERY} from './installer-owner-context'
const literal=(value:string)=>`'${value.replaceAll("'","''")}'`
export const COMPLETE_EXTERNAL_PACKET_SCOPE=EXTERNAL_PACKET_CURRENT_POLICY_TABLES.map(table=>'public.'+table).sort()
/** Actual application exports plus the existing direct canonical scope/import declarations; no guessed columns. The async assertion also binds the whole physical source DDL. */
export function externalPacketDeclaredColumns():ExternalPacketSourceColumnDescriptor[]{
 const schemaExports:Record<string,unknown>=applicationSchema
 const declarations:unknown[]=[...Object.values(schemaExports),caseAuthorityScopes,ueImportedDocumentEvidence]
 const tables=[...new Set(declarations.filter((value):value is PgTable=>is(value,PgTable)))]
 return EXTERNAL_PACKET_SOURCE_TABLES.map(table=>{
  const matches=tables.filter(value=>getTableConfig(value).name===table)
  if(matches.length!==1)throw Error('Exact exported external packet source table required: '+table)
  return {table,select:externalPacketPurposeColumns(table,getTableConfig(matches[0]).columns.map(column=>column.name))}
 })
}
export function compileExternalPacketCurrentInstallationSql(){return compileExternalPacketCurrentProgramFromColumns(externalPacketDeclaredColumns())}
/** This is mandatory before publication/installation: source declarations alone are not a substitute for actual physical-source binding. */
export async function assertExternalPacketCurrentSourceBinding(input:{physicalProgrammes:readonly string[];programme:string}){
 const sync=compileExternalPacketCurrentInstallationSql()
 if(input.programme!==sync||await compileExternalPacketCurrentProgramSql({physicalProgrammes:input.physicalProgrammes})!==sync)
  throw Error('UE_EXTERNAL_PACKET_EXACT_PHYSICAL_SOURCE_PROGRAMME_REQUIRED')
}
const query=(name:string)=>{const found=admissionQueries.find(entry=>entry.name===name);if(!found)throw Error('Required canonical packet catalogue facet is absent: '+name);return found.sql}
/** One row contains complete independent metadata facets; all function overloads and qualified trigger attachments remain visible. */
export function externalPacketCatalogueQuery(){
 const facet=(sql:string)=>`(SELECT COALESCE(jsonb_agg(to_jsonb(source_row)),'[]'::jsonb) FROM (${sql}) source_row)`
 return `SELECT jsonb_build_object(
  'functions',${facet(query('currentFunctions'))},'policies',${facet(`SELECT n.nspname AS schema,c.relname AS table,p.polname AS name,p.polcmd AS command,p.polpermissive AS permissive,ARRAY(SELECT CASE WHEN r=0 THEN 'PUBLIC'::text ELSE pg_get_userbyid(r)::text END FROM unnest(p.polroles) r) AS roles,pg_get_expr(p.polqual,p.polrelid) AS using,pg_get_expr(p.polwithcheck,p.polrelid) AS check FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'`)},
  'triggers',${facet(query('physicalTriggers'))},'geometry',${facet(tableGeometryCatalogQuery(COMPLETE_EXTERNAL_PACKET_SCOPE))},
  'tables',${facet(`SELECT n.nspname AS schema,c.relname AS table,pg_get_userbyid(c.relowner) AS owner,c.relrowsecurity AS rls,c.relforcerowsecurity AS force_rls,has_table_privilege('union_eyes_runtime',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege('union_eyes_runtime',c.oid,'SELECT,INSERT,UPDATE,REFERENCES') AS runtime_any,has_table_privilege('union_eyes_system',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege('union_eyes_system',c.oid,'SELECT,INSERT,UPDATE,REFERENCES') AS system_any FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE (n.nspname||'.'||c.relname) IN(${COMPLETE_EXTERNAL_PACKET_SCOPE.map(literal).join(',')})`)},
  'role',${facet(query('externalPacketRole'))},'objects',${facet(query('externalPacketObjectPrivileges'))},
  'schemas',${facet(query('externalPacketSchemas'))},'ownedFunctions',${facet(query('externalPacketOwnedFunctions'))},
  'topology',(SELECT topology FROM (${INSTALLER_OWNER_CONTEXT_QUERY}) owner_context)) AS profile`
}
function array(value:unknown,name:string):Record<string,unknown>[]{
 if(!Array.isArray(value)||value.some(row=>!row||typeof row!=='object'||Array.isArray(row)))throw Error('Complete packet catalogue facet is malformed: '+name)
 return value
}
/** Full source-derived dependency closure, not a helper-name exemption or a historical179 preimage. */
async function dependencyClosure(functions:Awaited<ReturnType<typeof projectCurrentCompilerSecurity>>['functions'],programmes:readonly string[]){
 const bodies=new Map<string,string>()
 for(const programme of programmes){
  const parsed=await parseSql(programme);if(!parsed.ok)throw Error('Complete packet source must parse')
  for(const node of parsed.statements){
   const fn=node.CreateFunctionStmt;if(!fn)continue
   const options=(fn.options??[]).map((item:ParseNode)=>item.DefElem),body=options.find((option:ParseNode)=>option.defname==='as')?.arg?.List?.items?.[0]?.String?.sval
   if(typeof body!=='string')throw Error('Exact packet dependency source body required')
   bodies.set(createHash('sha256').update(body).digest('hex'),body)
  }
 }
 const ownNames=new Set(EXTERNAL_PACKET_CURRENT_FUNCTIONS.map(fn=>'public.'+fn.name)),needed=new Set(ownNames),pending=[...ownNames]
 while(pending.length){
  const name=pending.pop()!,matches=functions.filter(fn=>fn.schema+'.'+fn.name===name)
  if(matches.length!==1)throw Error('Packet exact source function/dependency is missing or overloaded: '+name)
  const body=bodies.get(matches[0].bodyDigest);if(body===undefined)throw Error('Complete source dependency body is absent: '+name)
  for(const match of body.matchAll(/\b(?:(public|user_management)\.)?(ue_[a-z0-9_]+|auth_[a-z0-9_]+)\s*\(/g)){
   const dependency=(match[1]??'public')+'.'+match[2]
   if(!needed.has(dependency)){needed.add(dependency);pending.push(dependency)}
  }
 }
 return functions.filter(fn=>needed.has(fn.schema+'.'+fn.name))
}
const canonical=(value:unknown)=>JSON.stringify(value)
/** Full source/role/ACL/policy/geometry/trigger/dependency admission. Nothing is learned from the target. */
export async function externalPacketCompanionViolations(rows:Record<string,unknown>[],context?:CompleteCompanionSourceContext):Promise<string[]>{
 if(!context)return ['Complete independently source-bound external packet context is required']
 await assertExternalPacketCurrentSourceBinding({physicalProgrammes:context.physicalProgrammes,programme:compileExternalPacketCurrentInstallationSql()})
 assertPolicySourceArtifactBytes(context.policyArtifactBytes,context.policyArtifactSha256)
 assertTableGeometryArtifactBytes(context.geometryArtifactBytes,context.geometryArtifactSha256)
 const expectedPolicies=await assertPolicySourceBinding(context.programmes,COMPLETE_EXTERNAL_PACKET_SCOPE,context.tables,JSON.parse(context.policyArtifactBytes) as PolicySourceBinding)
 const geometry=JSON.parse(context.geometryArtifactBytes) as TableGeometrySourceArtifact
 await assertCompleteCompanionGeometrySource(context)
 const projected=await projectCurrentCompilerSecurity(context.programmes),own=await projectCurrentCompilerSecurity([compileExternalPacketCurrentInstallationSql()])
 for(const fn of own.functions){
  const matches=projected.functions.filter(current=>current.signature===fn.signature)
  if(matches.length!==1||!isDeepStrictEqual(matches[0],fn))throw Error('Packet own body/header/ACL differs from complete current source: '+fn.signature)
 }
 const expected=await dependencyClosure(projected.functions,context.programmes),headers=await projectFunctionExecutionAttributes(context.programmes)
 if(rows.length!==1||!rows[0].profile||typeof rows[0].profile!=='object'||Array.isArray(rows[0].profile))return ['Complete packet catalogue profile is absent']
 const profile=rows[0].profile as Record<string,unknown>,actualFunctions=array(profile.functions,'functions')
 const failures=[...currentFunctionViolations(expected,actualFunctions),...currentFunctionExecutionViolations(expected,headers.filter(header=>expected.some(fn=>fn.signature===header.signature)),actualFunctions)]
 const snapshots={externalPacketRole:array(profile.role,'role'),currentFunctions:actualFunctions,externalPacketSchemas:array(profile.schemas,'schemas'),externalPacketOwnedFunctions:array(profile.ownedFunctions,'ownedFunctions')}
 failures.push(...externalPacketRoleViolations(projected.functions,snapshots))
 if(!isDeepStrictEqual(profile.topology,context.ownerTopology))failures.push('Complete packet installer owner/schema/expanded ACL topology differs')
 failures.push(...completePolicySourceViolations(expectedPolicies,array(profile.policies,'policies') as unknown as CurrentPolicyDescriptor[],COMPLETE_EXTERNAL_PACKET_SCOPE))
 failures.push(...tableGeometryViolations(geometry.tables,array(profile.geometry,'geometry') as unknown as TableGeometry[],COMPLETE_EXTERNAL_PACKET_SCOPE))
 const expectedTriggers=await projectSourcePhysicalTriggers([], [compileExternalPacketCurrentInstallationSql()],Object.fromEntries(COMPLETE_EXTERNAL_PACKET_SCOPE.map(table=>[table,'ue_v2_owner'])))
 failures.push(...physicalTriggerViolations(expectedTriggers,array(profile.triggers,'triggers'),own.functions))
 const actualTables=array(profile.tables,'tables')
 if(actualTables.length!==COMPLETE_EXTERNAL_PACKET_SCOPE.length)failures.push('External packet protected table set differs')
 for(const qualified of COMPLETE_EXTERNAL_PACKET_SCOPE){
  const found=actualTables.filter(row=>row.schema+'.'+row.table===qualified)
  if(found.length!==1||found[0].owner!=='ue_v2_owner'||found[0].rls!==true||found[0].force_rls!==true)failures.push(qualified+': canonical owner/forced RLS differs')
 }
 const grants=projected.tableGrants.filter(grant=>grant.role===EXTERNAL_PACKET_OWNER),columns=projected.columnGrants.filter(grant=>grant.role===EXTERNAL_PACKET_OWNER)
 const expectedObjects=[...grants.flatMap(grant=>grant.privileges.map(privilege=>({schema:grant.schema,table:grant.table,column:null,privilege,grantable:false}))),...columns.flatMap(grant=>grant.columns.map(column=>({schema:grant.schema,table:grant.table,column,privilege:grant.privilege,grantable:grant.grantable??false})))].map(canonical).sort()
 const actualObjects=array(profile.objects,'objects').map(row=>canonical({schema:row.schema,table:row.table,column:row.column,privilege:row.privilege,grantable:row.grantable})).sort()
 if(!isDeepStrictEqual(actualObjects,expectedObjects))failures.push('External packet exact full table/column/expanded grant ACL differs')
 for(const table of ['ue_external_packet_requests','ue_external_packet_events']){
  const actual=actualTables.find(row=>row.schema==='public'&&row.table===table)
  if(!actual||actual.runtime_any!==false||actual.system_any!==false)failures.push(table+': effective runtime/SYSTEM raw privilege is forbidden')
  if(projected.tableGrants.some(grant=>grant.table===table&&['union_eyes_runtime','union_eyes_system','PUBLIC'].includes(grant.role)&&grant.privileges.length)||projected.columnGrants.some(grant=>grant.table===table&&['union_eyes_runtime','union_eyes_system','PUBLIC'].includes(grant.role)&&grant.columns.length))failures.push(table+': ordinary runtime/SYSTEM/PUBLIC raw authority is forbidden')
 }
 return failures
}
