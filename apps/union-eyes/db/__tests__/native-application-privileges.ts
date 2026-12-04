/** The bare-engine probe intentionally permits no application LOGIN edges.
 * An owned native application fixture installs source-declared parent and child
 * credentials. Prove that entire exact graph separately; retain the unchanged
 * bare-engine result and refuse every other native/source privilege difference. */
import assert from 'node:assert/strict'
import type pg from 'pg'
import {qualifyNativePrivileges} from '../../scripts/bootstrap-v2/manifest-security'
import {nativeFixtureLoginSql} from '../../scripts/bootstrap-v2/native-runtime-fixture'
import {AUTH_ROLE_MEMBERSHIP_EXPECTATIONS} from '../../scripts/bootstrap-v2/auth-sql'
import {FRAMEWORK_MEMBERSHIPS} from '../../scripts/bootstrap-v2/framework-contract'
import {CANONICAL_BOOTSTRAP_ROLES,INSTALLER_FUNCTION_OWNER_ROLES} from '../../scripts/bootstrap-v2/execution-roles'
import {assertCurrentSourceCommitments,type V2Plan} from '../../scripts/bootstrap-v2/source'
import {canonicalPostgresMajor,membershipCatalogProjectionSql} from '../../../../packages/db/src/auth-storage-authority/membership-semantics'
import {RUNTIME_LOGIN_BINDINGS,RUNTIME_OPERATOR} from '../../../../tooling/scripts/lib/ue-runtime-canonical-auth.mjs'
import {assertOperationalOwnedClone} from './operational-owned-clone'

interface Edge {member:string;granted:string;admin_option:boolean;inherit_option:boolean;set_option:boolean}
interface LoginBinding {role:string;target:string}
const loginKeys=[['UE_NATIVE_RUNTIME_URL','runtime','union_eyes_runtime'],['UE_NATIVE_SYSTEM_URL','system','union_eyes_system'],['AUTH_DATABASE_URL','auth','nzila_auth_gateway'],['AUTH_SYSTEM_DATABASE_URL','authsystem','nzila_auth_system_gateway']] as const
const ordered=(rows:readonly Edge[])=>rows.map(row=>({...row})).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))
function parentBindings(operator:string):LoginBinding[]{
 if(operator===RUNTIME_OPERATOR)return RUNTIME_LOGIN_BINDINGS.map(binding=>({role:binding.role,target:binding.target}))
 assert.equal(operator,'postgres','Only the two shipped native parent profiles are supported')
 const source=nativeFixtureLoginSql('0'.repeat(48),true)
 const matches=[...source.matchAll(/CREATE ROLE ([a-z0-9_]+) LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '[0-9a-f]{48}'; GRANT ([a-z0-9_]+) TO \1;/g)]
 assert.equal(matches.length,4,'Exact shipped source-fixture login producer required')
 return matches.map(match=>({role:match[1],target:match[2]}))
}
export async function qualifyOwnedNativeApplicationPrivileges(client:pg.Client,plan:V2Plan){
 const operatorValue=process.env.UE_NATIVE_OPERATOR_URL
 assert.ok(operatorValue);assertOperationalOwnedClone(operatorValue);assertCurrentSourceCommitments(plan)
 const operator=new URL(operatorValue),database=decodeURIComponent(operator.pathname.slice(1))
 const identity=(await client.query("SELECT current_database() AS database,session_user::text AS login,current_user::text AS role,current_setting('server_version_num') AS version")).rows[0]
 assert.equal(identity.database,database);assert.equal(identity.login,decodeURIComponent(operator.username));assert.equal(identity.role,identity.login)
 const major=canonicalPostgresMajor(identity.version);assert.equal(major,16)
 const children=loginKeys.map(([key,suffix,target])=>{const url=new URL(process.env[key]!);assert.equal(url.host,operator.host);assert.equal(url.pathname,operator.pathname);assert.equal(decodeURIComponent(url.username),database+'_'+suffix);return{role:decodeURIComponent(url.username),target}})
 const logins=[...parentBindings(identity.login),...children]
 assert.equal(new Set(logins.map(row=>row.role)).size,logins.length)
 const sourceEdges=Object.entries({...AUTH_ROLE_MEMBERSHIP_EXPECTATIONS,...FRAMEWORK_MEMBERSHIPS,ue_v2_owner:INSTALLER_FUNCTION_OWNER_ROLES})
  .flatMap(([member,targets])=>targets.map(granted=>({member,granted,admin_option:false,inherit_option:member==='ue_v2_owner',set_option:true})))
 const expected=ordered([...sourceEdges,...logins.map(binding=>({member:binding.role,granted:binding.target,admin_option:false,inherit_option:false,set_option:true}))])
 const projection=membershipCatalogProjectionSql(major),sensitive=[...CANONICAL_BOOTSTRAP_ROLES,...logins.map(row=>row.role)]
 const actual=(await client.query<Edge>(`SELECT member.rolname AS member,parent.rolname AS granted,${projection.adminOption} AS admin_option,${projection.inheritOption} AS inherit_option,${projection.setOption} AS set_option
  FROM pg_auth_members m JOIN pg_roles member ON member.oid=m.member JOIN pg_roles parent ON parent.oid=m.roleid
  WHERE member.rolname=ANY($1::text[]) OR parent.rolname=ANY($1::text[])`,[sensitive])).rows
 const attributes=(await client.query(`SELECT rolname,rolcanlogin,rolinherit,rolsuper,rolbypassrls,rolcreatedb,rolcreaterole,rolreplication FROM pg_roles WHERE rolname=ANY($1::text[]) ORDER BY rolname`,[logins.map(row=>row.role)])).rows
 const expectedAttributes=logins.map(row=>({rolname:row.role,rolcanlogin:true,rolinherit:false,rolsuper:false,rolbypassrls:false,rolcreatedb:false,rolcreaterole:false,rolreplication:false})).sort((a,b)=>a.rolname.localeCompare(b.rolname))
 try{assert.deepEqual(ordered(actual),expected);assert.deepEqual(attributes,expectedAttributes)}catch(error){throw new Error('NATIVE_APPLICATION_ROLE_GRAPH_DRIFT',{cause:error})}
 const bareEngineProbe=await qualifyNativePrivileges(client,plan,{postgresMajor:major})
 if(bareEngineProbe.mismatches.some(marker=>marker!=='INSTALLER_FUNCTION_OWNER_DELEGATION_DRIFT'))
  throw new Error('NATIVE_CURRENT_SOURCE_PRIVILEGE_DRIFT',{cause:bareEngineProbe})
 return{status:'PASS_CURRENT_NATIVE_SOURCE_WITH_EXACT_DECLARED_APPLICATION_GRAPH' as const,mismatches:[] as string[],
  bareEngineProbe,applicationRoleGraph:{parentOperator:identity.login,parentLogins:logins.length-children.length,childLogins:children.length,exactMemberships:expected.length,allLoginAttributesVerified:true,unknownEdgesAllowed:false}}
}
