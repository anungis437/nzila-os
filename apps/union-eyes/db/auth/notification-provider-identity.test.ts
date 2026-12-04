import {INSTALLER_OWNER_CONTEXT_QUERY} from './installer-owner-context'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, describe, expect, it } from 'vitest'
import { compileNotificationProviderIdentitySql, NOTIFICATION_PROVIDER_CATALOG_QUERY, notificationProviderIdentityViolations,
  NOTIFICATION_PROVIDER_CONTEXT, NOTIFICATION_PROVIDER_GUARD } from './notification-provider-identity'
import { CASE_AUTHORITY_READER_ROLE } from './case-authority-reader-schema'
import { parseSql } from '../../scripts/lib/sql-census/parse'
import { projectCurrentCompilerSecurity } from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import { projectSourcePhysicalTriggers } from '../../scripts/bootstrap-v2/physical-trigger-source'
let db: PGlite | undefined
async function fixture(install=true) {
  db = new PGlite()
  await db.exec(`CREATE ROLE ue_v2_owner NOLOGIN; CREATE ROLE union_eyes_runtime NOLOGIN; CREATE ROLE union_eyes_system NOLOGIN;
    CREATE ROLE ${CASE_AUTHORITY_READER_ROLE} NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
    GRANT USAGE ON SCHEMA public TO ${CASE_AUTHORITY_READER_ROLE};
    CREATE TABLE notification_delivery_log(id uuid PRIMARY KEY,organization_id uuid NOT NULL,external_event_id text,event text NOT NULL);
    ALTER TABLE notification_delivery_log OWNER TO ue_v2_owner;
    ALTER TABLE notification_delivery_log ENABLE ROW LEVEL SECURITY; ALTER TABLE notification_delivery_log FORCE ROW LEVEL SECURITY;
    CREATE UNIQUE INDEX notification_delivery_log_provider_event_uidx ON notification_delivery_log(external_event_id,event) WHERE external_event_id IS NOT NULL;`)
  if(install)await db.exec(compileNotificationProviderIdentitySql())
}
async function restrictedInstaller(){
  await db!.exec(`DO $owner$ BEGIN EXECUTE format('ALTER DATABASE %I OWNER TO ue_v2_owner',current_database());END $owner$;
    ALTER SCHEMA public OWNER TO pg_database_owner;
    GRANT ${CASE_AUTHORITY_READER_ROLE} TO ue_v2_owner WITH ADMIN FALSE,INHERIT TRUE,SET TRUE;
    CREATE ROLE ue_v2_fixture_installer LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
    GRANT ue_v2_owner TO ue_v2_fixture_installer WITH ADMIN FALSE,INHERIT FALSE,SET TRUE;
    SET SESSION AUTHORIZATION ue_v2_fixture_installer;`)
}
const row = (org: string, message: string, event: string) => db!.query(`INSERT INTO notification_delivery_log(id,organization_id,external_event_id,event) VALUES(gen_random_uuid(),$1,$2,$3)`, [org,message,event])
const ORG_A = 'a1111111-1111-4111-8111-111111111111', ORG_B = 'b1111111-1111-4111-8111-111111111111'
afterEach(async () => { await db?.close(); db = undefined })
describe('bounded notification provider identity source', () => {
  it('projects one deny-only function and exact column-specific trigger without application EXECUTE or raw identity grants', async () => {
    const program = compileNotificationProviderIdentitySql(), parsed = await parseSql(program)
    expect(parsed.ok).toBe(true)
    const projected = await projectCurrentCompilerSecurity([program])
    expect(projected.functions).toHaveLength(1)
    expect(projected.functions[0]).toMatchObject({ name: NOTIFICATION_PROVIDER_GUARD, owner: CASE_AUTHORITY_READER_ROLE,
      definer: true, returns: 'trigger', executeAcl: [{ role: CASE_AUTHORITY_READER_ROLE, grantable: false }] })
    expect(projected.columnGrants).toEqual([{ schema:'public',table:'notification_delivery_log',role:CASE_AUTHORITY_READER_ROLE,
      privilege:'SELECT',columns:['external_event_id','id','organization_id'],grantable:false }])
    expect(projected.tableGrants).toEqual([])
    const triggers = await projectSourcePhysicalTriggers([], [program], {'public.notification_delivery_log':'ue_v2_owner'})
    expect(triggers).toHaveLength(1)
    expect(triggers[0]).toMatchObject({ name:'notification_delivery_log_provider_owner',function_name:NOTIFICATION_PROVIDER_GUARD,
      tgtype:23,columns:['external_event_id','organization_id'],is_constraint:false })
    expect(program).not.toMatch(/GRANT\s+.*user_management|CREATE ROLE/)
  })
  it('executes the source on a component catalog and admits only its exact private metadata', async () => {
    await fixture()
    expect(await notificationProviderIdentityViolations((await db!.query<Record<string,unknown>>(NOTIFICATION_PROVIDER_CATALOG_QUERY)).rows)).toEqual([])
    await db!.exec(`GRANT SELECT(event) ON notification_delivery_log TO ${CASE_AUTHORITY_READER_ROLE}`)
    expect(await notificationProviderIdentityViolations((await db!.query<Record<string,unknown>>(NOTIFICATION_PROVIDER_CATALOG_QUERY)).rows)).toContain('notification provider exact private column grants differ')
  }, 20_000)
  it('refuses duplicate events and foreign owners, preserves null-ID failures and restores private context', async () => {
    await fixture()
    await db!.exec('BEGIN')
    const original = JSON.stringify({messageId:'private-prior'})
    await db!.query('SELECT set_config($1,$2,true)',[NOTIFICATION_PROVIDER_CONTEXT,original])
    await row(ORG_A,'actual-provider','accepted')
    expect((await db!.query<{context:string}>('SELECT current_setting($1,true) AS context',[NOTIFICATION_PROVIDER_CONTEXT])).rows[0].context).toBe(original)
    await db!.exec('COMMIT')
    await expect(row(ORG_A,'actual-provider','accepted')).rejects.toMatchObject({code:'23505'})
    await expect(row(ORG_B,'actual-provider','delivered')).rejects.toThrow('another organization')
    await row(ORG_A,'actual-provider','delivered')
    for (let i=0;i<2;i++) await db!.query(`INSERT INTO notification_delivery_log(id,organization_id,event) VALUES(gen_random_uuid(),$1,'failed')`,[ORG_A])
    expect((await db!.query<{count:number}>('SELECT count(*)::int AS count FROM notification_delivery_log')).rows[0].count).toBe(4)
  }, 20_000)
  it('rejects widened policies, altered bodies, application EXECUTE and same-name overloads', async () => {
    await fixture()
    await db!.exec(`ALTER POLICY ue_notification_provider_identity_reader ON notification_delivery_log USING (true)`)
    expect(await notificationProviderIdentityViolations((await db!.query<Record<string,unknown>>(NOTIFICATION_PROVIDER_CATALOG_QUERY)).rows)).toContain('notification provider private provider-ID scope differs')
    await db!.exec(`GRANT EXECUTE ON FUNCTION public.${NOTIFICATION_PROVIDER_GUARD}() TO PUBLIC`)
    expect((await notificationProviderIdentityViolations((await db!.query<Record<string,unknown>>(NOTIFICATION_PROVIDER_CATALOG_QUERY)).rows)).length).toBeGreaterThan(1)
    await db!.exec(`CREATE FUNCTION public.${NOTIFICATION_PROVIDER_GUARD}(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT true'`)
    expect(await notificationProviderIdentityViolations((await db!.query<Record<string,unknown>>(NOTIFICATION_PROVIDER_CATALOG_QUERY)).rows)).toContain('notification provider source program is missing or overloaded')
  }, 20_000)
  it('constructs under the restricted owner with a temporary exact reader handoff and preserves full topology',async()=>{
    await fixture(false)
    await restrictedInstaller()
    const before=(await db!.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows
    await db!.exec('BEGIN;SET LOCAL ROLE ue_v2_owner;')
    await db!.exec(compileNotificationProviderIdentitySql())
    expect((await db!.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows).toEqual(before)
    expect(await notificationProviderIdentityViolations((await db!.query<Record<string,unknown>>(NOTIFICATION_PROVIDER_CATALOG_QUERY)).rows)).toEqual([])
    expect((await db!.query('SELECT session_user::text AS login,current_user::text AS role')).rows).toEqual([{login:'ue_v2_fixture_installer',role:'ue_v2_owner'}])
    await db!.exec('COMMIT;RESET SESSION AUTHORIZATION')
    expect((await db!.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows).toEqual(before)
  },20_000)
  it('rolls back the exact reader lease function policy and column grants after failure inside ownership transfer',async()=>{
    await fixture(false)
    await restrictedInstaller()
    const before=(await db!.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows
    const memberships=(await db!.query('SELECT roleid,member,grantor,admin_option,inherit_option,set_option FROM pg_auth_members ORDER BY roleid,member,grantor')).rows
    const columns=(await db!.query("SELECT attname,attacl FROM pg_attribute WHERE attrelid='public.notification_delivery_log'::regclass AND attnum>0 ORDER BY attnum")).rows
    const anchor=`ALTER FUNCTION public.${NOTIFICATION_PROVIDER_GUARD}() OWNER TO ${CASE_AUTHORITY_READER_ROLE};`
    const programme=compileNotificationProviderIdentitySql();expect(programme.split(anchor)).toHaveLength(2)
    await db!.exec('BEGIN;SET LOCAL ROLE ue_v2_owner;')
    await expect(db!.exec(programme.replace(anchor,anchor+'SELECT 1/0;'))).rejects.toMatchObject({code:'22012'})
    await db!.exec('ROLLBACK;RESET SESSION AUTHORIZATION')
    expect((await db!.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows).toEqual(before)
    expect((await db!.query('SELECT roleid,member,grantor,admin_option,inherit_option,set_option FROM pg_auth_members ORDER BY roleid,member,grantor')).rows).toEqual(memberships)
    expect((await db!.query("SELECT attname,attacl FROM pg_attribute WHERE attrelid='public.notification_delivery_log'::regclass AND attnum>0 ORDER BY attnum")).rows).toEqual(columns)
    expect((await db!.query(NOTIFICATION_PROVIDER_CATALOG_QUERY)).rows).toEqual([])
    expect((await db!.query("SELECT count(*)::int AS count FROM pg_policy WHERE polrelid='public.notification_delivery_log'::regclass")).rows).toEqual([{count:0}])
  },20_000)
  it('keeps metadata inspection safe when the source table/function is absent', async () => {
    db = new PGlite()
    expect((await db.query(NOTIFICATION_PROVIDER_CATALOG_QUERY)).rows).toEqual([])
    expect(await notificationProviderIdentityViolations([])).toContain('notification provider source program is missing or overloaded')
  }, 20_000)
})
