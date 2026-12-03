/** Owned component fixture: genuine canonical session/helper SQL, synthetic data; no native qualification. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { caseDomainFixture } from './case-primary-domain-testkit'
import { compileAuthorityMembershipReaderSql } from '../../lib/authority/store/platform-identity'
import { compileExternalReadRolePreparationSql,compileExternalReadRoleFinalizationSql } from '../../lib/external-resource-read/source'
import {currentCanonicalAlertTableSql,currentCanonicalAlertPolicySql,assertCurrentCanonicalAlertPolicies,OPERATIONAL_EXISTING_ALERT_POLICIES_QUERY} from './operational-source-policy-testkit'
import { OPERATIONAL_PREAUTH_SQL,compileOperationalDiagnosticsSql } from '../auth/operational-controls-authority'
export async function operationalControlsFixture(options:{legacyV6Rls?:boolean;beforeOperationalInstall?:(fixture:Awaited<ReturnType<typeof caseDomainFixture>>)=>Promise<void>}={}){
 const f=await caseDomainFixture(false)
 try{
  await f.db.exec('CREATE TABLE organizations(id uuid PRIMARY KEY)')
  await f.db.query('INSERT INTO organizations VALUES($1)',[f.org])
  await f.db.exec('ALTER TABLE organizations OWNER TO ue_v2_owner')
  await f.db.exec(readFileSync(resolve(__dirname,'../migrations-platform/0100_support_access_grants.sql'),'utf8'))
  await f.db.exec(`CREATE TABLE ingestion_batches(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid,status varchar(30),private_payload text);
   ALTER TABLE ue_support_access_grants OWNER TO ue_v2_owner;ALTER TABLE ue_support_access_grants ENABLE ROW LEVEL SECURITY;ALTER TABLE ue_support_access_grants FORCE ROW LEVEL SECURITY;
   ALTER TABLE ingestion_batches OWNER TO ue_v2_owner;ALTER TABLE ingestion_batches ENABLE ROW LEVEL SECURITY;ALTER TABLE ingestion_batches FORCE ROW LEVEL SECURITY;`)
  await f.db.exec(compileAuthorityMembershipReaderSql())
  await f.db.exec(compileExternalReadRolePreparationSql())
  await f.db.exec(compileExternalReadRoleFinalizationSql())
  if(options.beforeOperationalInstall)await options.beforeOperationalInstall(f)
  await f.db.exec('BEGIN;SET LOCAL ROLE ue_v2_owner')
  await f.db.exec(OPERATIONAL_PREAUTH_SQL)
  await f.db.exec('COMMIT')
  await f.db.exec(compileOperationalDiagnosticsSql())
  for(const statement of currentCanonicalAlertTableSql())await f.db.exec(statement)
  await f.db.exec('ALTER TABLE alert_rules OWNER TO ue_v2_owner;ALTER TABLE alert_rules ENABLE ROW LEVEL SECURITY;ALTER TABLE alert_rules FORCE ROW LEVEL SECURITY;ALTER TABLE alert_executions OWNER TO ue_v2_owner;ALTER TABLE alert_executions ENABLE ROW LEVEL SECURITY;ALTER TABLE alert_executions FORCE ROW LEVEL SECURITY')
  for(const statement of currentCanonicalAlertPolicySql())await f.db.exec(statement)
  const sourcePolicies=(await f.db.query(OPERATIONAL_EXISTING_ALERT_POLICIES_QUERY)).rows
  const additionalSourcePolicies=await assertCurrentCanonicalAlertPolicies(sourcePolicies as never)
  const rls=readFileSync(resolve(__dirname,'../migrations-cache/0080_operational_controls_rls_closure.sql'),'utf8')
  const prior=rls.slice(0,rls.indexOf('\n-- V7:'))
  if(createHash('sha256').update(prior).digest('hex')!=='ed0f9316acb5832552856880197480be09effae4438933c91139c30b1172bb4d')throw new Error('Frozen V6 RLS preimage differs')
  await f.db.exec(options.legacyV6Rls?prior:rls)
  await f.db.exec('GRANT SELECT,INSERT ON alert_rules,alert_executions TO union_eyes_runtime;GRANT SELECT,INSERT ON alert_rules TO union_eyes_system;GRANT INSERT ON alert_executions TO union_eyes_system')
  await f.db.exec('GRANT SELECT,INSERT,UPDATE ON ue_operational_incidents TO union_eyes_runtime')
  await f.db.query("INSERT INTO user_management.users(user_id,email,email_verified,is_active,lifecycle_state) VALUES('ops-admin','ops-admin@example.invalid',true,true,'active')")
  await f.db.query("INSERT INTO user_management.organization_users VALUES('ops-admin',$1,'admin',true)",[f.org])
  await f.db.query("INSERT INTO user_management.user_sessions(user_id,organization_id,session_token_hash,is_active,expires_at) VALUES('ops-admin',$1,$2,true,now()+interval '1 hour')",[f.org,createHash('sha256').update(f.bearer).digest('hex')])
  await f.db.exec('REVOKE CREATE ON SCHEMA public FROM ue_v2_owner')
  return {...f,additionalSourcePolicies}
 }catch(error){await f.db.close();throw error}
}
