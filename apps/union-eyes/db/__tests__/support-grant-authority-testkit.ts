/** Source epoch fixture: retained malformed grants are inserted under original0100 before0109/0115 exist.
 * No installed protection is disabled, no live data or external identity is used. */
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {operationalControlsFixture} from './operational-controls-testkit'
import {compileSecurity} from '../../scripts/bootstrap-v2/security'
import type {V2Plan} from '../../scripts/bootstrap-v2/source'
import {compileSupportGrantAuthoritySql,supportGrantObjectViolations,SUPPORT_GRANT_AUTHORITY_CATALOG_QUERY,SUPPORT_GRANT_OWNER_TOPOLOGY_SQL,type SupportGrantOwnerTopology} from '../auth/support-grant-authority'
import {compileSupportGrantCurrentSql} from '../auth/support-grant-current-programme'
import {AUDIT_AUTHOR_GUARDS} from '../auth/audit-author-guards'
import {applyPhysicalGuards,inspectPhysicalGuards,planPhysicalGuards} from '../auth/physical-guard-catalog'
export async function supportGrantAuthorityFixture(options:{databaseOwner?:'ue_v2_owner';beforeAuthorityInstall?:(fixture:Awaited<ReturnType<typeof operationalControlsFixture>>)=>Promise<void>}={}){
 const malformed=randomUUID(),legacy=randomUUID(),legacyRequested=randomUUID(),platform='00000000-0000-0000-0000-000000000000',grantee='support-protocol-platform'
 const f=await operationalControlsFixture({beforeOperationalInstall:async f=>{
  await f.db.query(`INSERT INTO ue_support_access_grants(id,organization_id,grantee_user_id,requested_by,reason,duration_minutes,status,decided_by,created_at,decided_at,expires_at)
   VALUES($1,$2,$3,'retained-requester','Retained source0100 only',30,'approved','retained-decider','-infinity'::timestamptz,now()-interval '1 hour','infinity'::timestamptz)`,[malformed,f.org,grantee])
 }})
 try{
  const plan=JSON.parse(readFileSync(resolve(__dirname,'../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'),'utf8')) as V2Plan
  for(const sql of compileSecurity(plan).statements.filter(sql=>/^CREATE POLICY .* ON public\."ue_support_access_grants" /s.test(sql)))await f.db.exec(sql)
  await f.db.exec('GRANT SELECT,INSERT,UPDATE ON ue_support_access_grants TO union_eyes_runtime;GRANT SELECT ON ue_support_access_grants TO union_eyes_system')
  const execute=async(sql:string)=>(await f.db.query(sql)).rows
  await f.db.exec('GRANT CREATE ON SCHEMA public TO ue_v2_owner;BEGIN;SET LOCAL ROLE ue_v2_owner')
  try{const guards=planPhysicalGuards(AUDIT_AUTHOR_GUARDS,await inspectPhysicalGuards(AUDIT_AUTHOR_GUARDS,execute));await applyPhysicalGuards(AUDIT_AUTHOR_GUARDS,execute,guards.fingerprint);await f.db.exec('COMMIT')}catch(error){await f.db.exec('ROLLBACK');throw error}
  await f.db.exec('REVOKE CREATE ON SCHEMA public FROM ue_v2_owner')
  await f.db.query(`INSERT INTO ue_support_access_grants(id,organization_id,grantee_user_id,requested_by,reason,duration_minutes,status,decided_by,created_at,decided_at,expires_at,purpose)
   VALUES($1,$2,$3,'retained-unverified-requester','Retained pre0115 finite source record',30,'approved','retained-unverified-decider',now()-interval '1 minute',now(),now()+interval '29 minutes','operational_diagnostics')`,[legacy,f.org,grantee])
  await f.db.query(`INSERT INTO ue_support_access_grants(id,organization_id,grantee_user_id,requested_by,reason,duration_minutes,purpose) VALUES($1,$2,$3,'retained-requester','Retained pending source record',30,'operational_diagnostics')`,[legacyRequested,f.org,grantee])
  if(options.databaseOwner){const name=String((await f.db.query('SELECT current_database() AS name')).rows[0].name);await f.db.exec('ALTER DATABASE "'+name.replaceAll('"','""')+'" OWNER TO ue_v2_owner')}
  const ownerTopology=(await f.db.query<{topology:SupportGrantOwnerTopology}>(SUPPORT_GRANT_OWNER_TOPOLOGY_SQL)).rows[0].topology
  const before=(await f.db.query('SELECT id,md5(to_jsonb(g)::text) AS hash FROM ue_support_access_grants g ORDER BY id')).rows
  const identities=(await f.db.query("SELECT 'function' AS kind,p.oid::text AS oid FROM pg_proc p WHERE p.oid IN('public.ue_support_grant_write_lock()'::regprocedure,'public.ue_support_diagnostic_snapshot(uuid,uuid)'::regprocedure) UNION ALL SELECT 'trigger',oid::text FROM pg_trigger WHERE tgrelid='ue_support_access_grants'::regclass AND tgname='ue_support_grant_write_lock' ORDER BY kind,oid")).rows
  const migration=readFileSync(resolve(__dirname,'../migrations-platform/0115_support_grant_authority_closure.sql'),'utf8'),begin='-- BEGIN SUPPORT_GRANT_AUTHORITY_PROGRAM',end='-- END SUPPORT_GRANT_AUTHORITY_PROGRAM'
  if(migration.split(begin).length!==2||migration.split(end).length!==2||migration.slice(migration.indexOf(begin)+begin.length,migration.indexOf(end)).trim()!==compileSupportGrantAuthoritySql().trim())throw new Error('Exact current0115 full constructor and source programme differ')
  if(options.beforeAuthorityInstall)await options.beforeAuthorityInstall(f)
  await f.db.exec('BEGIN')
  try{await f.db.exec(migration);await f.db.exec('COMMIT')}catch(error){await f.db.exec('ROLLBACK');throw error}
  const after=(await f.db.query("SELECT id,md5((to_jsonb(g)-'authority_protocol_version')::text) AS hash FROM ue_support_access_grants g ORDER BY id")).rows
  if(JSON.stringify(before)!==JSON.stringify(after))throw new Error('0115 rewrote retained grant evidence')
  const afterIdentities=(await f.db.query("SELECT 'function' AS kind,p.oid::text AS oid FROM pg_proc p WHERE p.oid IN('public.ue_support_grant_write_lock()'::regprocedure,'public.ue_support_diagnostic_snapshot(uuid,uuid)'::regprocedure) UNION ALL SELECT 'trigger',oid::text FROM pg_trigger WHERE tgrelid='ue_support_access_grants'::regclass AND tgname='ue_support_grant_write_lock' ORDER BY kind,oid")).rows
  if(JSON.stringify(identities)!==JSON.stringify(afterIdentities))throw new Error('0115 changed retained function/trigger identities')
  const effectiveAuthorityProgrammes=Object.freeze([compileSupportGrantCurrentSql(),f.canonicalAuditHeadProgramme])
  const objectFailures=await supportGrantObjectViolations((await f.db.query(SUPPORT_GRANT_AUTHORITY_CATALOG_QUERY)).rows,ownerTopology,effectiveAuthorityProgrammes)
  if(objectFailures.length)throw new Error('0115 complete constructor object contract refused: '+objectFailures.join('; '))
  await f.db.query('INSERT INTO organizations(id) VALUES($1)',[platform])
  for(const [user,org,role] of [['support-reviewer',f.org,'admin'],['support-third-admin',f.org,'president'],['customer-platform-lead',f.org,'platform_lead'],['customer-system-admin',f.org,'system_admin'],[grantee,platform,'executive']]){
   await f.db.query("INSERT INTO user_management.users(user_id,email,email_verified,is_active,lifecycle_state) VALUES($1,$2,true,true,'active')",[user,user+'@example.invalid'])
   await f.db.query('INSERT INTO user_management.organization_users VALUES($1,$2,$3,true)',[user,org,role])
   await f.db.query("INSERT INTO user_management.user_sessions(user_id,organization_id,session_token_hash,is_active,expires_at) VALUES($1,$2,$3,true,now()+interval '1 hour')",[user,org,createHash('sha256').update(f.bearer).digest('hex')])
  }
  return {...f,malformed,legacy,legacyRequested,grantee,platform,ownerTopology,effectiveAuthorityProgrammes}
 }catch(error){await f.db.close();throw error}
}
