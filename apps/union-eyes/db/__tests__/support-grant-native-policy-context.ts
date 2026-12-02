/** Test-only independently source-created policy artifact. All four paths/hashes are supplied by the owned runner. */
import {readFileSync} from 'node:fs'
import {isDeepStrictEqual} from 'node:util'
import {assertPolicySourceArtifactBytes,assertPolicySourceBinding,policySourceInputs,completePolicySourceViolations,type PolicySourceBinding,type PolicySourceTable} from '../../../../tooling/scripts/lib/union-eyes-policy-source-contract'
import {SUPPORT_GRANT_POLICY_TABLES,SUPPORT_GRANT_OWNER_TOPOLOGY_SQL,type SupportGrantOwnerTopology} from '../auth/support-grant-authority'
import {OPERATIONAL_PREAUTH_SQL} from '../auth/operational-controls-authority'
import type pg from 'pg'
import {parseSql} from '../../scripts/lib/sql-census/parse'
import {currentSecurityProjection,loadCurrentSecurityPlan} from '../../../../tooling/scripts/lib/union-eyes-current-security-programs'
import {compileExternalPacketRolePreparationSql} from '../../scripts/bootstrap-v2/external-packet-installer-bridge'
import {compileExternalPacketCurrentInstallationSql} from '../auth/external-packet-companion'
import {EXTERNAL_PACKET_OWNER} from '../../lib/representation-workflows/external-packet-owner'
import {admissionQueries,currentFunctionViolations,currentFunctionExecutionViolations} from '../../lib/operations/catalog-admission-core.mjs'
import {root} from '../../scripts/bootstrap-v2/source'
import {planCanonicalOwnership} from '../../../../tooling/scripts/lib/union-eyes-current-security-installer'
export async function loadSupportGrantNativePolicies(){
 const read=(pathKey:string,hashKey:string)=>{const path=process.env[pathKey];if(!path)throw Error('Independent whole-source policy input required: '+pathKey);const bytes=readFileSync(path,'utf8');assertPolicySourceArtifactBytes(bytes,process.env[hashKey]);return bytes}
 const context=JSON.parse(read('UE_SUPPORT_POLICY_CONTEXT_PATH','UE_SUPPORT_POLICY_CONTEXT_SHA256')) as {programmes:string[];scope:string[];tables:PolicySourceTable[];ownerTopology:SupportGrantOwnerTopology;forwardActivationStatements:string[];forwardAdditionalStatements:string[]}
 const artifact=JSON.parse(read('UE_SUPPORT_POLICY_ARTIFACT_PATH','UE_SUPPORT_POLICY_ARTIFACT_SHA256')) as PolicySourceBinding
 if(!isDeepStrictEqual([...context.scope].sort(),[...SUPPORT_GRANT_POLICY_TABLES].sort()))throw Error('Exact six-table support source scope required')
 const policies=await assertPolicySourceBinding(context.programmes,context.scope,context.tables,artifact)
 const source=await policySourceInputs(context.programmes,context.scope,context.tables)
 const additional=context.forwardAdditionalStatements
 for(const sql of additional){
  const parsed=await parseSql(sql)
  if(!parsed.ok||parsed.statements.length!==1||parsed.statements[0].CreatePolicyStmt?.table?.schemaname!=='public'||!['ue_operational_incidents','alert_rules','alert_executions'].includes(parsed.statements[0].CreatePolicyStmt?.table?.relname))throw Error('Only exact source-declared incident/alert policies may supplement the forward fixture')
  if(!source.statements.includes(sql))throw Error('Forward fixture policy is not an exact current whole-source statement')
 }
 const selected=new Set(context.scope),activation:string[]=[]
 for(const programme of context.programmes){
  const parsed=await parseSql(programme);if(!parsed.ok)throw Error('Complete source activation programme parse required')
  for(const [index,node] of parsed.statements.entries()){
   if(node.GrantStmt?.objtype==='OBJECT_TABLE'){
    const objects=node.GrantStmt.objects.map((object:{RangeVar?:{schemaname?:string;relname?:string}})=>object.RangeVar?.schemaname+'.'+object.RangeVar?.relname) as string[]
    if(!objects.some(name=>selected.has(name)))continue
    if(objects.some(name=>!selected.has(name)))throw Error('Mixed-scope source activation refused')
    activation.push(parsed.texts[index])
   }
   if(node.AlterTableStmt){
    const statement=node.AlterTableStmt
    if(!selected.has(statement.relation.schemaname+'.'+statement.relation.relname))continue
    const kinds=statement.cmds.map((command:{AlterTableCmd:{subtype:string}})=>command.AlterTableCmd.subtype) as string[]
    if(kinds.every(kind=>['AT_EnableRowSecurity','AT_ForceRowSecurity'].includes(kind)))activation.push(parsed.texts[index])
   }
  }
 }
 // The real current source ownership producer declares the six final owners. Its inputs are source topology, not target metadata.
 const ownership=planCanonicalOwnership({tables:context.scope.map(name=>({name}))} as Parameters<typeof planCanonicalOwnership>[0],context.scope.map(name=>({schema:name.split('.')[0],table:name.split('.')[1],relkind:'r',owner:'postgres'})),[],'postgres').statements
 const forwardActivationStatements=[...ownership,...activation]
 if(!isDeepStrictEqual(forwardActivationStatements,context.forwardActivationStatements))throw Error('Complete exact source activation geometry differs')
 if(context.ownerTopology?.databaseOwner!=='ue_v2_owner'||context.ownerTopology.schemaOwner!=='pg_database_owner'||context.ownerTopology.ownerPublicCreate!==true||!Array.isArray(context.ownerTopology.acl))throw Error('Complete declared canonical owner/schema topology required')
 return {policies,programmes:context.programmes,forwardAdditionalStatements:additional,forwardActivationStatements,ownerTopology:context.ownerTopology}
}
/** The historical0109 constructor is unchanged. Its trusted owner's existing schema ACL is preserved in either fixture topology. */
export async function installOperationalPreAuthWithPreservedOwner(admin:pg.Client){
 const before=(await admin.query(SUPPORT_GRANT_OWNER_TOPOLOGY_SQL)).rows[0].topology as SupportGrantOwnerTopology
 if(!before.ownerPublicCreate)await admin.query('GRANT CREATE ON SCHEMA public TO ue_v2_owner')
 await admin.query('SET LOCAL ROLE ue_v2_owner')
 await admin.query(OPERATIONAL_PREAUTH_SQL)
 await admin.query('RESET ROLE')
 if(!before.ownerPublicCreate)await admin.query('REVOKE CREATE ON SCHEMA public FROM ue_v2_owner')
 if(!isDeepStrictEqual((await admin.query(SUPPORT_GRANT_OWNER_TOPOLOGY_SQL)).rows[0].topology,before))throw Error('Historical operational pre-auth installer changed owner/schema topology')
}

/** The historical forward fixture shares audit_logs with newer source programmes.
 * Admit the whole current six-table policy set, preserving every existing body.
 * Only missing private audit policies and their exact source-owned prerequisites
 * are added. No observed target row becomes an expected policy or function. */
export async function installCurrentSupportAuditPrerequisites(admin:pg.Client,context:Awaited<ReturnType<typeof loadSupportGrantNativePolicies>>){
 const database=(await admin.query('SELECT current_database() AS name')).rows[0]?.name
 if(typeof database!=='string'||!/^ue_native_[A-Za-z0-9_]+$/.test(database))throw Error('Owned native child database required')
 const projection=await currentSecurityProjection(loadCurrentSecurityPlan(root))
 if(context.programmes.some(programme=>!projection.sourcePrograms.includes(programme)))throw Error('Exact current source programmes required')
 const source=await policySourceInputs(context.programmes,SUPPORT_GRANT_POLICY_TABLES,loadCurrentSecurityPlan(root).tables)
 const query=`SELECT n.nspname AS schema,c.relname AS table,p.polname AS name,p.polcmd AS command,p.polpermissive AS permissive,
 ARRAY(SELECT CASE WHEN role=0 THEN 'PUBLIC'::text ELSE pg_get_userbyid(role)::text END FROM unnest(p.polroles) role ORDER BY 1) AS roles,
 pg_get_expr(p.polqual,p.polrelid) AS using,pg_get_expr(p.polwithcheck,p.polrelid) AS check
 FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname||'.'||c.relname=ANY($1::text[]) ORDER BY n.nspname,c.relname,p.polname`
 const existing=(await admin.query(query,[SUPPORT_GRANT_POLICY_TABLES])).rows
 const key=(p:{schema:string;table:string;name:string})=>p.schema+'.'+p.table+':'+p.name
 const present=new Set(existing.map(key)),expectedExisting=context.policies.filter(p=>present.has(key(p)))
 if(completePolicySourceViolations(expectedExisting,existing,SUPPORT_GRANT_POLICY_TABLES).length)throw Error('Existing whole support policy preimage differs from current source')
 const missing=context.policies.filter(p=>!present.has(key(p)))
 if(missing.some(p=>p.schema!=='public'||p.table!=='audit_logs'||p.roles.length!==1||!['nzila_auth_org_authority_reader',EXTERNAL_PACKET_OWNER].includes(p.roles[0])))throw Error('Only source-declared missing private audit policies may supplement this fixture')
 // Source role preparation contributes its exact USAGE grant only: no role,
 // membership or CREATE grant is borrowed from the installer window.
 const prepare=await parseSql(compileExternalPacketRolePreparationSql({rolesPreprovisioned:true}))
 if(!prepare.ok)throw Error('Current packet role prerequisite source must parse')
 const usage=prepare.statements.flatMap((node,index)=>node.GrantStmt?.objtype==='OBJECT_SCHEMA'&&node.GrantStmt.is_grant===true&&node.GrantStmt.privileges?.length===1&&node.GrantStmt.privileges[0].AccessPriv?.priv_name==='usage'&&node.GrantStmt.grantees?.length===1&&node.GrantStmt.grantees[0].RoleSpec?.rolename===EXTERNAL_PACKET_OWNER?[prepare.texts[index]]:[])
 if(usage.length!==1)throw Error('One exact source private-owner namespace USAGE declaration required')
 await admin.query(usage[0])
 const name='ue_external_recipient_terminal_id_v1',signature='public.'+name+'(uuid)'
 const current=(await admin.query('SELECT to_regprocedure($1) AS value',[signature])).rows[0].value
 if(current===null){
  const parsed=await parseSql(compileExternalPacketCurrentInstallationSql())
  if(!parsed.ok)throw Error('Current packet function prerequisite source must parse')
  const names=(parts:Array<{String?:{sval?:string}}>|undefined)=>parts?.map(part=>part.String?.sval).join('.')
  const selected=parsed.statements.flatMap((node,index)=>{
   if(names(node.CreateFunctionStmt?.funcname)==='public.'+name)return [parsed.texts[index]]
   if(node.GrantStmt?.objtype==='OBJECT_FUNCTION'&&node.GrantStmt.objects?.length===1&&names(node.GrantStmt.objects[0].ObjectWithArgs?.objname)==='public.'+name)return [parsed.texts[index]]
   if(node.AlterOwnerStmt?.objectType==='OBJECT_FUNCTION'&&names(node.AlterOwnerStmt.object?.ObjectWithArgs?.objname)==='public.'+name)return [parsed.texts[index]]
   return []
  })
  if(selected.length!==4)throw Error('Exact source function/create/ACL/owner prerequisite set required')
  for(const statement of selected)await admin.query(statement)
 }
 const functions=projection.functions.filter(f=>f.schema==='public'&&f.name===name)
 const attributes=projection.executionAttributes.filter(f=>f.signature===signature)
 const functionQuery=admissionQueries.find(q=>q.name==='currentFunctions')?.sql
 if(functions.length!==1||attributes.length!==1||!functionQuery)throw Error('Complete independent function source descriptor required')
 const actual=(await admin.query(functionQuery)).rows.filter(f=>f.schema==='public'&&f.name===name)
 if(currentFunctionViolations(functions,actual).length||currentFunctionExecutionViolations(functions,attributes,actual).length)throw Error('Complete source-owned policy prerequisite function differs')
 for(const policy of missing){
  const index=source.policies.findIndex(p=>key(p)===key(policy))
  if(index<0)throw Error('Missing policy lacks its exact source AST')
  await admin.query(source.statements[index])
 }
 if(completePolicySourceViolations(context.policies,(await admin.query(query,[SUPPORT_GRANT_POLICY_TABLES])).rows,SUPPORT_GRANT_POLICY_TABLES).length)throw Error('Whole current support policy postimage differs')
}
