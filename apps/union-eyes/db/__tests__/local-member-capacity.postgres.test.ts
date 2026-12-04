import { withAdditionalHistoricalCase, closeAdditionalHistoricalCases } from './fixtures/additional-historical-case'
/** Constructor/replay uses an independent702a managed profile; membership/security uses the current fixture. Neither context alone proves serving readiness. */
import { readFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import pg from 'pg'
import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import { CASE_SCOPE_PHYSICAL_GUARDS } from '../auth/case-scope-physical-guards'
import { AUTHORITY_ISSUER_BODY } from '../auth/authority-issuer-guards'
import { mapMembershipRows } from '../../lib/authority/store/identity'
import { nativeActionUrl, setNativeBusinessContext, withNativeCanonicalActor } from '../../scripts/runtime/native-canonical-fixture'
import { seedDeclaredCanonicalActor } from './native-declared-actor'
import { openRestrictedNativeInstaller } from './native-restricted-installer'

const url = process.env.UE_AUTHORITY_COMBINED_URL
const migration = readFileSync(new URL('../migrations-platform/0113_local_member_capacity_convergence.sql', import.meta.url), 'utf8')
const governance = readFileSync(new URL('../migrations-platform/0110_authority_platform_kind_parity.sql', import.meta.url), 'utf8')
const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const scope = CASE_SCOPE_PHYSICAL_GUARDS.functions.find(f => f.name === 'ue_case_scope_amendment_authorized')!
const signatures = ['public.ue_case_scope_amendment_authorized(uuid,uuid,uuid)', 'public.ue_authority_guard_issuer()', 'public.ue_load_deadline_reminder(uuid,jsonb,boolean)']
const org = randomUUID(), foreign = randomUUID(), clerk = 'native-clerk:' + randomUUID()
const membershipRefused = (error: unknown): boolean => {
  for (let value = error as { code?: string; message?: string; cause?: unknown } | null, depth = 0;
    value && depth < 8; depth++, value = value.cause as typeof value) {
    if (value.code === 'MEMBERSHIP_REQUIRED') return true
    if (value.code === '42501' && /row-level security.*user_sessions/i.test(value.message ?? '')) return true
  }
  return false
}

describe.skipIf(!url)('preserving local membership capacity upgrade', () => {
  let fixture: Awaited<ReturnType<typeof openRestrictedNativeInstaller>>
  const snapshot = (client: pg.Client) => client.query<Record<string, unknown>>(
    `SELECT p.oid::text,p.oid::regprocedure::text AS signature,pg_get_userbyid(p.proowner) AS owner,
      p.proacl::text AS acl,p.proconfig::text[] AS config,p.prosrc AS body
      FROM pg_proc p WHERE p.oid=ANY($1::regprocedure[]) ORDER BY p.oid`, [signatures],
  ).then(r => r.rows)
  const current = () => fixture.asOwner(snapshot)
  const refused = (change: string, message: RegExp) => fixture.asOwner(async client => {
    await client.query(change)
    await client.query('SAVEPOINT refusal')
    await expect(client.query(migration)).rejects.toThrow(message)
    await client.query('ROLLBACK TO SAVEPOINT refusal')
  }, true)
  beforeAll(async () => {
    fixture = await openRestrictedNativeInstaller(url!)
    // A qualified old-parent clone needs0110 first. Fresh final source already
    // has the current issuer; it is never regressed to an older body.
    const issuer = (await current()).find(r => String(r.signature).endsWith('ue_authority_guard_issuer()'))
    if (!issuer || digest(String(issuer.body)) !== digest(AUTHORITY_ISSUER_BODY))
      await fixture.asOwner(client => client.query(governance))
    for (const id of [org, foreign]) await fixture.operator.query(
      `INSERT INTO organizations(id,name,slug,organization_type,hierarchy_path,hierarchy_level,sectors,clc_affiliated,member_count,active_member_count,settings,features_enabled,status,created_at,updated_at,remittance_day)
       VALUES($1,'Local capacity fixture',$2,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`, [id, 'capacity-' + id],
    )
    await seedDeclaredCanonicalActor(fixture.operator, clerk, org, 'clerk')
  }, 120_000)
  afterAll(async () => { try { await fixture?.dispose() } finally { await closeAdditionalHistoricalCases() } })

  it('executes the entire constructor as the genuine restricted installer and preserves identities and grants', async () => withAdditionalHistoricalCase("local-member-capacity.postgres.test.ts", "preserving local membership capacity upgrade executes the entire constructor as the genuine restricted installer and preserves identities and grants", async historical => {
    // The managed predecessor denies its operator USAGE on the application schema; catalogue reads run in the qualified
    // installer session as the database owner, like the harness's own phase observations.
    const before = await historical.asProtectedInstaller(snapshot)
    await historical.asProtectedInstaller(client => client.query(migration))
    const after = await historical.asProtectedInstaller(snapshot)
    for (const signature of signatures) {
      const row = after.find(r => String(r.signature).replaceAll('public.', '') === signature.replaceAll('public.', ''))!
      expect(row).toBeDefined()
      const expected = historical.releasedAfter.find(descriptor => descriptor.signature === signature)
      expect(expected).toBeDefined()
      expect(digest(String(row.body))).toBe(expected!.bodyDigest)
      const prior = before.find(r => r.oid === row.oid)!
      expect(prior).toBeDefined()
      for (const key of ['oid', 'owner', 'acl', 'config']) expect(row[key]).toEqual(prior[key])
    }
  }))
  it('replays without changing source or catalog identities', async () => withAdditionalHistoricalCase("local-member-capacity.postgres.test.ts", "preserving local membership capacity upgrade replays without changing source or catalog identities", async historical => {
    const prior = await historical.asProtectedInstaller(snapshot)
    await historical.asProtectedInstaller(client => client.query(migration))
    expect(await historical.asProtectedInstaller(snapshot)).toEqual(prior)
  }))
  it('refuses an unreviewed body atomically', async () => {
    await refused(`CREATE OR REPLACE FUNCTION public.ue_case_scope_amendment_authorized(${scope.args}) RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp AS $body$${scope.body}\n-- unreviewed source\n$body$`, /exact source, metadata or ACL differs/)
    expect((await current()).find(r => r.body === scope.body)).toBeDefined()
  })
  it('refuses an unexpected EXECUTE edge', async () => {
    await refused('GRANT EXECUTE ON FUNCTION public.ue_case_scope_amendment_authorized(uuid,uuid,uuid) TO PUBLIC', /exact source, metadata or ACL differs/)
  })
  it.each(['SAFE', 'RESTRICTED'])('refuses unreviewed PARALLEL %s metadata', async mode => {
    await refused(`ALTER FUNCTION public.ue_case_scope_amendment_authorized(uuid,uuid,uuid) PARALLEL ${mode}`, /exact source, metadata or ACL differs/)
  })
  it('refuses changed execution cost metadata', async () => {
    await refused('ALTER FUNCTION public.ue_case_scope_amendment_authorized(uuid,uuid,uuid) COST 99', /exact source, metadata or ACL differs/)
  })
  it('refuses a new overload rather than inspecting only the expected signature', async () => {
    await refused("CREATE FUNCTION public.ue_case_scope_amendment_authorized(uuid,uuid,text) RETURNS boolean LANGUAGE sql AS 'SELECT false'", /function or overload differs/)
  })
  it('refuses the runtime login as an upgrade executor', async () => {
    const client = new pg.Client({ connectionString: nativeActionUrl('union_eyes_runtime', url) })
    await client.connect()
    try {
      await client.query('BEGIN;SET LOCAL ROLE union_eyes_runtime')
      await expect(client.query(migration)).rejects.toThrow(/protected migration executor/)
      await client.query('ROLLBACK')
    } finally { await client.end() }
  })
  it('resolves actual Clerk membership facts without staff power', async () => {
    const client = new pg.Client({ connectionString: nativeActionUrl('union_eyes_runtime', url) })
    await client.connect()
    try {
      await withNativeCanonicalActor(clerk, org, async binding => {
        await client.query('BEGIN;SET LOCAL ROLE union_eyes_runtime')
        try {
          await setNativeBusinessContext(client, binding)
          const rows = (await client.query('SELECT * FROM user_management.ue_authority_membership_rows($1::uuid,$2::text[])', [org, [clerk]])).rows
          expect(rows).toHaveLength(1)
          expect(mapMembershipRows(rows)[0].capacities).toEqual(['member'])
          expect((await client.query("SELECT user_management.auth_business_org_authorized($1::uuid,ARRAY['steward','chief_steward','officer','president','admin']::text[]) AS allowed", [org])).rows[0].allowed).toBe(false)
          await client.query('COMMIT')
        } catch (error) { await client.query('ROLLBACK'); throw error }
      })
    } finally { await client.end() }
  })
  it('cannot select a foreign organization', async () => {
    let entered = false
    await expect(withNativeCanonicalActor(clerk, foreign, async () => { entered = true })).rejects.toSatisfy(membershipRefused)
    expect(entered).toBe(false)
    expect((await fixture.operator.query('SELECT count(*)::int AS count FROM user_management.user_sessions WHERE user_id=$1 AND organization_id=$2', [clerk, foreign])).rows).toEqual([{ count: 0 }])
  })
  it('cannot reuse a session after membership deactivation', async () => {
    await fixture.operator.query('UPDATE user_management.organization_users SET is_active=false WHERE user_id=$1 AND organization_id=$2', [clerk, org])
    let entered = false
    await expect(withNativeCanonicalActor(clerk, org, async () => { entered = true })).rejects.toSatisfy(membershipRefused)
    expect(entered).toBe(false)
  })
})
