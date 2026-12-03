/** Test-only independently source-created policy artifact. All four paths/hashes are supplied by the owned runner. */
import {readFileSync} from 'node:fs'
import {isDeepStrictEqual} from 'node:util'
import {assertPolicySourceArtifactBytes,assertPolicySourceBinding,policySourceInputs,type PolicySourceBinding,type PolicySourceTable} from '../../../../tooling/scripts/lib/union-eyes-policy-source-contract'
import {SUPPORT_GRANT_POLICY_TABLES,SUPPORT_GRANT_OWNER_TOPOLOGY_SQL,type SupportGrantOwnerTopology} from '../auth/support-grant-authority'
import {OPERATIONAL_PREAUTH_SQL} from '../auth/operational-controls-authority'
import type pg from 'pg'
import {parseSql} from '../../scripts/lib/sql-census/parse'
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
 return {policies,forwardAdditionalStatements:additional,forwardActivationStatements,ownerTopology:context.ownerTopology}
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
