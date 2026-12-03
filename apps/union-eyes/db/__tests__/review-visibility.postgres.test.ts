/**
 * F03-A on real PostgreSQL: row visibility of the governance review register and its event history.
 * Canonical V2 requires the current source compiler policies already installed; the explicit idempotency/rollback controls
 * use that current compiler in a discarded transaction. Historical SQL0047 is exercised only in its original noncanonical context.
 *
 * DEF-0C1-REV-REVIEW-ROWS-ARE-PROTECTED-BY-AN-ORGANIZATION-ONLY-RLS-POLICY-SO-ADVERSE-PARTY-COMPLAINANT-AND-PRIVILEGE-CONFIDENTIALITY-IS-APPLICATION-CODE-ONLY.
 * The kernel store runs unmodified as the real union_eyes_runtime role under FORCE row-level security with the exact grants the
 * storage-authority manifest activates, against the combined Django + Drizzle schema. Every read below is raw SQL with no application
 * filter, so what comes back is what the database shows. This proves that
 *   - the migration applies twice, rolls back and re-applies; without it a member who is neither party nor overseer reads every review and
 *     every review snapshot in the event history (the control), with it that member reads none;
 *   - the grants are unchanged (SELECT, INSERT, UPDATE, never DELETE) and both tables stay FORCE-RLS with exactly one added restrictive policy;
 *   - an opener or complainant sees their review, a person named as adverse sees nothing even with a live mandate that names the review,
 *     an overseer sees exactly the reviews a live, accepted, unrecused mandate names, and an expired, revoked, unaccepted or recused one sees none;
 *   - the kernel reports a hidden review as not found, so a denial never confirms that someone is a respondent;
 *   - a person who cannot see a review cannot update it, a review cannot name its own opener as adverse, and another organization's mandate confers nothing.
 *
 * Skipped unless UE_AUTHORITY_COMBINED_URL points at an ADMIN connection to a disposable, fully bootstrapped database (the same preparation as
 * authority-kernel-combined.postgres.test.ts). Authority records are append-only, so every run uses fresh organizations and principals.
 */
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { authorityKernelEntries } from '../rls-storage-authority/authority-kernel'
import { U, seedMembership, type Db } from './authority-kernel-harness'
import { kit } from './authority-kernel-testkit'
import { auditAuthorityMutation, reconcileAuthorityAudit } from '../../lib/authority/store/audit'
import { enforceAuthority } from '../../lib/authority/store/enforce'
import type { SqlExecutor } from '../../lib/authority/store/executor'
import { activeMembershipSource } from '../../lib/authority/store/active-membership-source'
import { runAuthorityTransaction } from '../../lib/authority/store/executor'
import { nativeActionUrl, setNativeBusinessContext, withNativeCanonicalActor } from '../../scripts/runtime/native-canonical-fixture'
import { compileCurrentReviewVisibilitySql, REVIEW_VISIBILITY_POLICIES, REVIEW_VISIBILITY_SCOPE } from '../auth/review-visibility-current'
import { assertCurrentSourceCommitments, type V2Plan } from '../../scripts/bootstrap-v2/source'
import packaged from '../../lib/operations/catalog-v2-decisions.json'
import { assertPolicySourceArtifactBytes, assertPolicySourceBinding, completePolicySourceViolations } from '../../../../tooling/scripts/lib/union-eyes-policy-source-contract'
import { scopeCompleteCompanionSourceContext, type CompleteCompanionSourceContext } from '../../../../tooling/scripts/lib/union-eyes-companion-source-context'
import type { CurrentPolicyDescriptor } from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import { SECURITY_COMPANION_POLICY_CATALOG_QUERY } from '../../../../tooling/scripts/lib/union-eyes-security-companion-contract'
import { acceptInstrument, changeMandate, declareOwnRecusal, liftRecusal } from '../../lib/authority/store/lifecycle'
import { CANONICAL_AUDIT_HEAD_CATALOG_QUERY, canonicalAuditHeadViolations, CANONICAL_AUDIT_FAMILY_CATALOG_QUERY, canonicalAuditFamilyViolations } from '../auth/canonical-audit-head-authority'
import { canonicalAuditContentHash } from '../../lib/audit/canonical-audit-chain'
import { POLICY_VERSION } from '../../lib/authority/ontology'
import { openMemberReview } from '../../lib/authority/store/review-intake'
import { registerReview } from '../../lib/authority/store/workflow'

/** Exact metadata view of every declared restrictive policy in the kernel scope. */
function restrictiveKernelPolicyRows(policies: readonly CurrentPolicyDescriptor[], scope: readonly string[]) {
  const commands: Record<string, string> = { r: 'SELECT', a: 'INSERT', w: 'UPDATE', d: 'DELETE', '*': 'ALL' }
  return policies.filter(policy => scope.includes(`${policy.schema}.${policy.table}`)
    && !policy.permissive && !policy.name.startsWith('ue_v2_'))
    .map(policy => {
      const cmd = commands[policy.command]
      if (!cmd) throw new Error('Unknown kernel policy command')
      return { tablename: policy.table, policyname: policy.name, permissive: 'RESTRICTIVE', cmd, roles: `{${policy.roles.join(',')}}` }
    }).sort((left, right) => left.tablename.localeCompare(right.tablename) || left.policyname.localeCompare(right.policyname))
}

const URL = process.env.UE_AUTHORITY_COMBINED_URL
const CANONICAL = process.env.UE_CANONICAL_BOOTSTRAP_V2 === '1'
const adapt = (c: pg.Client): Db => ({ exec: (sql) => c.query(sql), query: (sql, params) => c.query(sql, params as unknown[]) as never })
const MIGRATION = '../migrations-cache/0047_authority_reviews_visibility_rls.sql'
const ROLLBACK = '../migrations-cache/0047_authority_reviews_visibility_rls.rollback.sql'

describe.skipIf(!URL)('review visibility on the combined deployed schema, as the runtime role', () => {
  const sfx = randomUUID().slice(0, 8)
  const ORG = randomUUID()
  const ORG_B = randomUUID()
  const P = {
    opener: `rvn-opener-${sfx}`,
    filer: `rvn-filer-${sfx}`,
    adverse: `rvn-adverse-${sfx}`,
    adverse2: `rvn-adverse2-${sfx}`,
    stranger: `rvn-stranger-${sfx}`,
    overseer: `rvn-overseer-${sfx}`,
    privileged: `rvn-privileged-${sfx}`,
    expiring: `rvn-expiring-${sfx}`,
    revoked: `rvn-revoked-${sfx}`,
    unaccepted: `rvn-unaccepted-${sfx}`,
    recused: `rvn-recused-${sfx}`,
    foreign: `rvn-foreign-${sfx}`,
  }
  let admin: pg.Client
  let runtime: pg.Client
  let k: ReturnType<typeof kit>
  let R1: string // opened by opener, names adverse
  let R2: string // opened by filer, names adverse2
  let R3: string // privileged, opened by filer, names adverse
  let RB: string // another organization

  let canonicalPlan: V2Plan | undefined
  let expectedCurrentPolicies: readonly CurrentPolicyDescriptor[] | undefined
  let expectedCanonicalKernelPolicies: readonly CurrentPolicyDescriptor[] | undefined
  const kernelPolicyScope = authorityKernelEntries.map(entry => `public.${entry.table}`).sort()
  const sqlOf = (file: string) => {
    if (CANONICAL && file === MIGRATION) return [compileCurrentReviewVisibilitySql(canonicalPlan!.tables)]
    if (CANONICAL && file === ROLLBACK) return [...REVIEW_VISIBILITY_POLICIES].reverse().map(policy => `DROP POLICY IF EXISTS ${policy.name} ON public.${policy.table}`)
    return readFileSync(resolve(__dirname, file), 'utf8').split('--> statement-breakpoint')
  }
  const actualCurrentPolicies = async (scope: readonly string[] = REVIEW_VISIBILITY_SCOPE): Promise<CurrentPolicyDescriptor[]> =>
    (await admin.query(SECURITY_COMPANION_POLICY_CATALOG_QUERY)).rows
      .filter(row => scope.includes(`${row.schema_name}.${row.table_name}`))
      .map(row => ({ schema: row.schema_name, table: row.table_name, name: row.polname, command: row.polcmd, permissive: row.polpermissive, roles: row.roles, using: row.qual, check: row.with_check }))
  // The kit defaults to the harness organization; this suite runs in fresh organizations.
  const as = (user: string, org = ORG) => <T>(fn: (t: SqlExecutor) => Promise<T>): Promise<T> => k.as(user, org)(fn)
  const col = async <T>(user: string, sqlText: string, org = ORG, params: unknown[] = []): Promise<T[]> =>
    as(user, org)(async (t) => (await t.query<{ v: T }>(sqlText, params)).rows.map((row) => row.v))
  const reviews = (user: string, org = ORG) => col<string>(user, `SELECT id::text v FROM ue_authority_reviews ORDER BY id`, org)
  const reviewEvents = (user: string, org = ORG) =>
    col<string>(user, `SELECT DISTINCT source_id::text v FROM ue_authority_events WHERE source_table = 'ue_authority_reviews' ORDER BY 1`, org)
  const sorted = (...ids: string[]) => [...ids].sort()
  const decideMonitor = (user: string, review: string) =>
    as(user)((t) => enforceAuthority(t, k.deps, { principalUserId: user, organizationId: ORG, action: 'review:monitor', resource: { type: 'governance_review', id: review, organizationId: ORG } }, { authenticated: true }))
  const open = (user: string, adverse: string[], org = ORG) =>
    as(user, org)((t) => openMemberReview(t, k.deps, { organizationId: org, actorUserId: user, reviewType: 'complaint', adverseUserIds: adverse })).then((r) => r.id)

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: URL })
    await admin.connect()
    if (CANONICAL) {
      canonicalPlan = JSON.parse(readFileSync(resolve(__dirname, '../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'), 'utf8')) as V2Plan
      assertCurrentSourceCommitments(canonicalPlan)
      expect(createHash('sha256').update(JSON.stringify(canonicalPlan)).digest('hex')).toBe(packaged.currentSecurity.sourcePlanDigest)
      const completeContext = packaged.currentSecurity.completeCompanionSource as unknown as CompleteCompanionSourceContext
      // Scoping validates the entire source policy and geometry artifacts before projecting the three review/audit tables.
      const context = await scopeCompleteCompanionSourceContext(completeContext, REVIEW_VISIBILITY_SCOPE)
      const completePolicies = JSON.parse(completeContext.policyArtifactBytes) as { policies: CurrentPolicyDescriptor[] }
      expectedCanonicalKernelPolicies = completePolicies.policies.filter(policy => kernelPolicyScope.includes(`${policy.schema}.${policy.table}`))
      assertPolicySourceArtifactBytes(context.policyArtifactBytes, context.policyArtifactSha256)
      expectedCurrentPolicies = await assertPolicySourceBinding(context.programmes, REVIEW_VISIBILITY_SCOPE, context.tables, JSON.parse(context.policyArtifactBytes))
      for (const policy of REVIEW_VISIBILITY_POLICIES)
        expect(expectedCurrentPolicies.filter(p => p.table === policy.table && p.name === policy.name && p.command === 'r' && !p.permissive && p.roles.length === 1 && p.roles[0] === 'union_eyes_runtime')).toHaveLength(1)
      // Do not heal an incomplete canonical installer inside the test fixture.
      // Both policies must already have come from its qualified source compiler.
      expect(completePolicySourceViolations(expectedCurrentPolicies, await actualCurrentPolicies(), REVIEW_VISIBILITY_SCOPE)).toEqual([])
    } else for (const statement of sqlOf(MIGRATION)) await admin.query(statement)
    const d = adapt(admin)
    for (const [org, slug] of [[ORG, `rvn-a-${sfx}`], [ORG_B, `rvn-b-${sfx}`]]) {
      await admin.query(
        `INSERT INTO organizations (id, name, slug, organization_type, hierarchy_path, hierarchy_level, sectors, clc_affiliated, member_count, active_member_count, settings, features_enabled, status, created_at, updated_at, remittance_day)
         VALUES ($1,$2,$3,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`,
        [org, slug, slug],
      )
    }
    const executives: Array<[string, string]> = [[U.president, 'president'], [U.vp, 'vice_president'], [U.treasurer, 'secretary_treasurer']]
    for (const org of [ORG, ORG_B]) for (const [user, role] of executives) await seedMembership(d, user, org, role)
    for (const user of Object.values(P)) await seedMembership(d, user, ORG, 'member')
    await seedMembership(d, P.opener, ORG_B, 'member')
    await seedMembership(d, P.foreign, ORG_B, 'member')

    runtime = new pg.Client({ connectionString: CANONICAL ? nativeActionUrl('union_eyes_runtime', URL) : URL })
    await runtime.connect()
    await runtime.query('SET ROLE union_eyes_runtime')
    if (CANONICAL) {
      const principal = (await runtime.query('SELECT session_user AS login,current_user AS role')).rows[0]
      expect(principal.role).toBe('union_eyes_runtime')
      expect(principal.login).not.toBe(principal.role)
      expect((await admin.query('SELECT rolcanlogin,rolsuper,rolbypassrls,rolinherit,rolcreatedb,rolcreaterole FROM pg_roles WHERE rolname=$1', [principal.login])).rows).toEqual([
        { rolcanlogin: true, rolsuper: false, rolbypassrls: false, rolinherit: false, rolcreatedb: false, rolcreaterole: false },
      ])
    }
    // Canonical V2: each actor works in their own verified business session (ue_v2_verified_business_session), and membership facts
    // come from the reader-owned definer the topology answers (activeMembershipSource); the system role reads no identity relation.
    k = kit(adapt(runtime), activeMembershipSource, (user, org, operation) =>
      withNativeCanonicalActor(user, org, (binding) => runAuthorityTransaction(runtime as unknown as SqlExecutor,
        { organizationId: binding.organizationId, userId: binding.userId, sessionToken: binding.sessionToken }, async (tx) => {
          await tx.query('SET LOCAL ROLE union_eyes_runtime')
          return operation(tx)
        })))
    await k.adoptDefaultRules(
      ORG,
      (domain, operation) => (domain === 'governance_review' && ['issue', 'revoke'].includes(operation)) || (domain === 'recusal' && operation === 'lift'),
    )
    await k.adoptDefaultRules(ORG_B, (domain, operation) => domain === 'governance_review' && operation === 'issue')

    R1 = await open(P.opener, [P.adverse])
    R2 = await open(P.filer, [P.adverse2])
    R3 = await as(P.filer)((t) => registerReview(t, k.deps, { organizationId: ORG, openedBy: P.filer, complainantUserId: P.filer, reviewType: 'complaint', adverseUserIds: [P.adverse], classification: 'privileged' }))
    RB = await open(P.opener, [], ORG_B)
  }, 300_000)

  afterAll(async () => {
    await runtime?.end().catch(() => undefined)
    await admin?.end().catch(() => undefined)
  })

  describe('the migration and the catalog', () => {
    it('applies twice, rolls back and re-applies, all inside a transaction that is then discarded', async () => {
      await admin.query('BEGIN')
      try {
        for (const statement of sqlOf(MIGRATION)) await admin.query(statement)
        for (const statement of sqlOf(MIGRATION)) await admin.query(statement)
        const names = CANONICAL ? `ARRAY['ue_authority_reviews_visibility', 'ue_authority_events_review_visibility','ue_authority_review_audit_visibility']` : `ARRAY['ue_authority_reviews_visibility', 'ue_authority_events_review_visibility']`
        expect(Number((await admin.query(`SELECT count(*) n FROM pg_policies WHERE policyname = ANY (${names})`)).rows[0].n)).toBe(CANONICAL ? 3 : 2)
        await admin.query(sqlOf(ROLLBACK).join(';'))
        expect(Number((await admin.query(`SELECT count(*) n FROM pg_policies WHERE policyname = ANY (${names})`)).rows[0].n)).toBe(0)
        for (const statement of sqlOf(MIGRATION)) await admin.query(statement)
        expect(Number((await admin.query(`SELECT count(*) n FROM pg_policies WHERE policyname = ANY (${names})`)).rows[0].n)).toBe(CANONICAL ? 3 : 2)
      } finally {
        await admin.query('ROLLBACK')
      }
    })

    it('adds exactly one restrictive SELECT policy for the runtime role to each table, and leaves every grant and the FORCE RLS state alone', async () => {
      // Keep legacy migration expectations exact; canonical V2 must match every source-bound kernel policy, including the existing request boundaries.
      const policies = await admin.query(
        `SELECT tablename, policyname, permissive, cmd, roles::text roles FROM pg_policies WHERE permissive = 'RESTRICTIVE' AND policyname NOT LIKE 'ue\\_v2\\_%' AND tablename = ANY ($1::text[]) ORDER BY tablename, policyname`,
        [authorityKernelEntries.map((e) => e.table)],
      )
      if (CANONICAL) {
        expect(expectedCanonicalKernelPolicies).toBeDefined()
        expect(completePolicySourceViolations(expectedCanonicalKernelPolicies!, await actualCurrentPolicies(kernelPolicyScope), kernelPolicyScope)).toEqual([])
        const expectedRestrictive = restrictiveKernelPolicyRows(expectedCanonicalKernelPolicies!, kernelPolicyScope)
        expect(expectedRestrictive).toHaveLength(5)
        expect(policies.rows).toEqual(expectedRestrictive)
      } else expect(policies.rows).toEqual([
        { tablename: 'ue_authority_events', policyname: 'ue_authority_events_review_visibility', permissive: 'RESTRICTIVE', cmd: 'SELECT', roles: '{union_eyes_runtime}' },
        { tablename: 'ue_authority_reviews', policyname: 'ue_authority_reviews_visibility', permissive: 'RESTRICTIVE', cmd: 'SELECT', roles: '{union_eyes_runtime}' },
      ])
      for (const table of ['ue_authority_reviews', 'ue_authority_events']) {
        // The application roles' policies (canonical V2's dedicated readers carry their own, which this migration does not touch).
        if (CANONICAL) {
          const actual = await actualCurrentPolicies()
          expect(completePolicySourceViolations(expectedCurrentPolicies!, actual, REVIEW_VISIBILITY_SCOPE)).toEqual([])
        } else {
        expect(Number((await admin.query(`SELECT count(*) n FROM pg_policies WHERE tablename = $1 AND policyname NOT LIKE 'ue\\_v2\\_%' AND roles && ARRAY['union_eyes_runtime','union_eyes_system']::name[]`, [table])).rows[0].n)).toBe(6)
        }
        expect((await admin.query(`SELECT policyname, permissive FROM pg_policies WHERE tablename = $1 AND policyname LIKE 'ue\\_v2\\_%' AND permissive = 'RESTRICTIVE'`, [table])).rows).toEqual([{ policyname: 'ue_v2_verified_business_session', permissive: 'RESTRICTIVE' }])
        expect((await admin.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = $1::regclass`, [table])).rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true })
        const entry = authorityKernelEntries.find((e) => e.table === table)!
        const live: string[] = []
        for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) {
          if ((await admin.query(`SELECT has_table_privilege('union_eyes_runtime', $1::regclass, $2) ok`, [table, privilege])).rows[0].ok) live.push(privilege)
        }
        expect(live.sort(), table).toEqual([...entry.requiredRuntimePrivileges].sort())
      }
    })

    it('control: without the policies a member who is neither party nor overseer reads every review and every review snapshot', async () => {
      // In the stranger's own verified business session, as canonical V2 requires of every runtime read.
      await withNativeCanonicalActor(P.stranger, ORG, async (binding) => {
      await admin.query('BEGIN')
      try {
        await admin.query('DROP POLICY ue_authority_reviews_visibility ON ue_authority_reviews')
        await admin.query('DROP POLICY ue_authority_events_review_visibility ON ue_authority_events')
        await admin.query('SET LOCAL ROLE union_eyes_runtime')
        await admin.query(`SELECT set_config('app.current_org_id', $1, true), set_config('app.current_user_id', $2, true)`, [ORG, P.stranger])
        await setNativeBusinessContext(admin, binding)
        const rows = (await admin.query(`SELECT id::text id, array_to_string(adverse_user_ids, ',') adverse FROM ue_authority_reviews`)).rows
        expect(rows.map((r) => r.id).sort()).toEqual(sorted(R1, R2, R3))
        expect(rows.find((r) => r.id === R1)!.adverse).toEqual(P.adverse)
        const snapshots = (await admin.query(`SELECT row_after FROM ue_authority_events WHERE source_table = 'ue_authority_reviews'`)).rows
        expect(snapshots.length).toBeGreaterThanOrEqual(3)
      } finally {
        await admin.query('ROLLBACK')
      }
      })
      expect(await reviews(P.stranger)).toEqual([])
    })
  })

  describe('participants and strangers', () => {
    it('a member sees only the reviews they opened or filed, however the register is queried', async () => {
      expect(await reviews(P.opener)).toEqual([R1])
      expect(await reviews(P.filer)).toEqual(sorted(R2, R3))
      expect(await reviews(P.stranger)).toEqual([])
      expect(await reviews(U.president)).toEqual([])
      expect(await col(P.stranger, `SELECT count(*)::int v FROM ue_authority_reviews`)).toEqual([0])
      expect(await col(P.stranger, `SELECT id::text v FROM ue_authority_reviews WHERE id = $1`, ORG, [R1])).toEqual([])
      expect(await col(P.stranger, `SELECT count(*)::int v FROM ue_authority_reviews WHERE organization_id = $1`, ORG, [ORG])).toEqual([0])
    })

    it('no authenticated principal shows nothing', async () => {
      for (const principal of ['', ' ']) {
        await admin.query('BEGIN')
        try {
          await admin.query('SET LOCAL ROLE union_eyes_runtime')
          await admin.query(`SELECT set_config('app.current_org_id', $1, true), set_config('app.current_user_id', $2, true)`, [ORG, principal])
          expect(Number((await admin.query(`SELECT count(*) n FROM ue_authority_reviews`)).rows[0].n)).toBe(0)
          expect(Number((await admin.query(`SELECT count(*) n FROM ue_authority_events WHERE source_table = 'ue_authority_reviews'`)).rows[0].n)).toBe(0)
        } finally {
          await admin.query('ROLLBACK')
        }
      }
    })
  })

  describe('adverse parties', () => {
    it('a person named as adverse sees nothing of the review, even with a live mandate that names it', async () => {
      expect(await reviews(P.adverse)).toEqual([])
      await k.grantMandate('governance_review', P.adverse, ['monitor', 'access_evidence'], { scope: { resourceIds: [R1, R3] } }, ORG)
      expect(await reviews(P.adverse)).toEqual([])
      expect(await col(P.adverse, `SELECT id::text v FROM ue_authority_reviews WHERE id = ANY ($1::uuid[])`, ORG, [[R1, R3]])).toEqual([])
      expect(await reviewEvents(P.adverse)).toEqual([])
    })

    it('the kernel reports such a review as not found, exactly as it reports a review that does not exist', async () => {
      const adverse = await decideMonitor(P.adverse, R1)
      expect(adverse.effect).toBe('deny')
      expect(adverse.reasons.map((r) => r.code)).toEqual(['RESOURCE_FACTS_MISSING'])
      expect((await decideMonitor(P.stranger, R1)).reasons.map((r) => r.code)).toEqual(['RESOURCE_FACTS_MISSING'])
      expect((await decideMonitor(P.adverse, randomUUID())).reasons.map((r) => r.code)).toEqual(['RESOURCE_FACTS_MISSING'])
    })

    it('someone who cannot see a review cannot close or reassign it', async () => {
      const touched = await as(P.adverse)(async (t) => {
        const closed = await t.query(`UPDATE ue_authority_reviews SET status = 'closed', closed_at = now() WHERE id = $1 RETURNING id`, [R1])
        const owned = await t.query(`UPDATE ue_authority_reviews SET remediation_owner_user_id = $2 WHERE id = $1 RETURNING id`, [R1, P.adverse])
        return closed.rows.length + owned.rows.length
      })
      expect(touched).toBe(0)
      expect((await admin.query(`SELECT status, remediation_owner_user_id FROM ue_authority_reviews WHERE id = $1`, [R1])).rows[0]).toEqual({ status: 'open', remediation_owner_user_id: null })
    })

    it('a review cannot be recorded with its own opener or complainant as an adverse party', async () => {
      const before = Number((await admin.query(`SELECT count(*) n FROM ue_authority_reviews WHERE organization_id = $1`, [ORG])).rows[0].n)
      await expect(as(P.opener)((t) => registerReview(t, k.deps, { organizationId: ORG, openedBy: P.opener, complainantUserId: P.opener, reviewType: 'complaint', adverseUserIds: [P.opener] })))
        .rejects.toMatchObject({ code: 'INVALID_CONTEXT', message: expect.stringContaining('SELF_ADVERSE') })
      await expect(as(P.opener)((t) => t.query(
        `INSERT INTO ue_authority_reviews (organization_id, review_type, complainant_user_id, adverse_user_ids, opened_by) VALUES ($1::uuid,'complaint',$2::text,ARRAY[$2::text],$2::text) RETURNING id`,
        [ORG, P.opener],
      ))).rejects.toThrow(/row-level security/)
      expect(Number((await admin.query(`SELECT count(*) n FROM ue_authority_reviews WHERE organization_id = $1`, [ORG])).rows[0].n)).toBe(before)
    })
  })

  describe('overseers', () => {
    it('an overseer sees exactly the reviews a live mandate names, and the kernel agrees', async () => {
      expect(await reviews(P.overseer)).toEqual([])
      await k.grantMandate('governance_review', P.overseer, ['monitor'], { scope: { resourceIds: [R1, R2] } }, ORG)
      expect(await reviews(P.overseer)).toEqual(sorted(R1, R2))
      expect(await reviewEvents(P.overseer)).toEqual(sorted(R1, R2))
      expect((await decideMonitor(P.overseer, R1)).effect).toBe('allow')
      expect((await decideMonitor(P.overseer, R3)).reasons.map((r) => r.code)).toEqual(['RESOURCE_FACTS_MISSING'])
    })

    it('a privileged review is visible to the same people only, and the kernel still withholds its evidence', async () => {
      expect(await reviews(P.filer)).toContain(R3)
      expect(await reviews(P.overseer)).not.toContain(R3)
      await k.grantMandate('governance_review', P.privileged, ['monitor', 'access_evidence'], { scope: { resourceIds: [R3] } }, ORG)
      expect(await reviews(P.privileged)).toEqual([R3])
      expect(await col(P.privileged, `SELECT classification v FROM ue_authority_reviews`)).toEqual(['privileged'])
      const evidence = await as(P.privileged)((t) => enforceAuthority(t, k.deps, { principalUserId: P.privileged, organizationId: ORG, action: 'review:access_evidence', resource: { type: 'governance_review', id: R3, organizationId: ORG } }, { authenticated: true }))
      expect(evidence.effect).toBe('deny')
      expect(evidence.reasons.map((r) => r.code)).toContain('PRIVILEGED_MATTER')
    })

    it('an expired mandate shows nothing', async () => {
      await k.grantMandate('governance_review', P.expiring, ['monitor'], { scope: { resourceIds: [R2] }, expiresAt: new Date(Date.now() + 5000) }, ORG)
      expect(await reviews(P.expiring)).toEqual([R2])
      await new Promise((resolve) => setTimeout(resolve, 5500))
      expect(await reviews(P.expiring)).toEqual([])
      expect(await reviewEvents(P.expiring)).toEqual([])
    }, 60_000)

    it('a revoked mandate shows nothing', async () => {
      const mandate = await k.grantMandate('governance_review', P.revoked, ['monitor'], { scope: { resourceIds: [R2] } }, ORG)
      expect(await reviews(P.revoked)).toEqual([R2])
      await as(U.president)((t) => changeMandate(t, k.deps, { organizationId: ORG, issuerUserId: U.president, mandateId: mandate, change: 'revoke' }))
      expect(await reviews(P.revoked)).toEqual([])
    })

    it('a mandate the holder has not accepted shows nothing until they accept it', async () => {
      const mandate = await k.grantMandate('governance_review', P.unaccepted, ['monitor'], { scope: { resourceIds: [R2] }, accept: false }, ORG)
      expect(await reviews(P.unaccepted)).toEqual([])
      await as(P.unaccepted)((t) => acceptInstrument(t, { organizationId: ORG, instrumentType: 'mandate', instrumentId: mandate, holderUserId: P.unaccepted }))
      expect(await reviews(P.unaccepted)).toEqual([R2])
    })

    it('a recused overseer sees nothing until the recusal is lifted', async () => {
      await k.grantMandate('governance_review', P.recused, ['monitor'], { scope: { resourceIds: [R2] } }, ORG)
      expect(await reviews(P.recused)).toEqual([R2])
      const recusal = await as(P.recused)((t) => declareOwnRecusal(t, { organizationId: ORG, principalUserId: P.recused, resourceType: 'governance_review', resourceId: R2, reason: 'personal conflict' }))
      expect(await reviews(P.recused)).toEqual([])
      await as(U.president)((t) => liftRecusal(t, k.deps, { organizationId: ORG, issuerUserId: U.president, recusalId: recusal }))
      expect(await reviews(P.recused)).toEqual([R2])
    })

    it('an overseer can act on a review they can see, and the audit link of that act still commits', async () => {
      const updated = await as(P.overseer)(async (t) => {
        const result = await t.query<{ id: string }>(`UPDATE ue_authority_reviews SET remediation_owner_user_id = $2 WHERE id = $1 RETURNING id::text id`, [R1, U.treasurer])
        await auditAuthorityMutation(t, { organizationId: ORG, action: 'review.update.test', resourceType: 'ue_authority_reviews', resourceId: R1 })
        return result.rows.map((row) => row.id)
      })
      expect(updated).toEqual([R1])
      expect(await reviewEvents(P.opener)).toEqual([R1])
    })
  })

  describe('other organizations', () => {
    it('a principal reads only the reviews of the organization context, and a mandate elsewhere confers nothing here', async () => {
      expect(await reviews(P.opener, ORG_B)).toEqual([RB])
      expect(await col(P.opener, `SELECT id::text v FROM ue_authority_reviews WHERE organization_id = $1`, ORG_B, [ORG])).toEqual([])
      await k.grantMandate('governance_review', P.foreign, ['monitor'], { scope: { resourceIds: [R1, RB] } }, ORG_B)
      expect(await reviews(P.foreign, ORG_B)).toEqual([RB])
      expect(await reviews(P.foreign, ORG)).toEqual([])
    })
  })

  describe('the event history', () => {
    it('an event of a review is visible exactly where the review is, and nowhere else', async () => {
      expect(await reviewEvents(P.opener)).toEqual([R1])
      expect(await reviewEvents(P.filer)).toEqual(sorted(R2, R3))
      expect(await reviewEvents(P.stranger)).toEqual([])
      expect(await reviewEvents(P.adverse)).toEqual([])
      expect(await col(P.filer, `SELECT DISTINCT row_after ->> 'complainant_user_id' v FROM ue_authority_events WHERE source_table = 'ue_authority_reviews'`)).toEqual([P.filer])
      expect(await col(P.stranger, `SELECT actor_user_id v FROM ue_authority_events WHERE source_id = $1`, ORG, [R1])).toEqual([])
    })

    it('events of every other authority relation stay organization-readable, as the kernel needs', async () => {
      const mandates = (await col<number>(P.stranger, `SELECT count(*)::int v FROM ue_authority_events WHERE source_table = 'ue_authority_mandates'`))[0]
      expect(mandates).toBeGreaterThan(0)
    })

    it('the audit reconciliation, which must read every event, is clean for a role that is not narrowed', async () => {
      for (const org of [ORG, ORG_B]) {
        expect(await reconcileAuthorityAudit(admin as unknown as SqlExecutor, org)).toEqual({ eventsWithoutAudit: [], auditRowsWithUnknownEvents: [], chainBreaks: [] })
      }
    })
  })

  describe('rollback restores the earlier behaviour', () => {
    it('after the rollback statements the stranger reads again (inside a discarded transaction)', async () => {
      await withNativeCanonicalActor(P.stranger, ORG, async (binding) => {
      await admin.query('BEGIN')
      try {
        await admin.query(sqlOf(ROLLBACK).join(';'))
        await admin.query('SET LOCAL ROLE union_eyes_runtime')
        await admin.query(`SELECT set_config('app.current_org_id', $1, true), set_config('app.current_user_id', $2, true)`, [ORG, P.stranger])
        await setNativeBusinessContext(admin, binding)
        expect(Number((await admin.query(`SELECT count(*) n FROM ue_authority_reviews`)).rows[0].n)).toBeGreaterThanOrEqual(3)
      } finally {
        await admin.query('ROLLBACK')
      }
      })
      expect(await reviews(P.stranger)).toEqual([])
    })
  })

  describe.skipIf(!CANONICAL)('canonical confidential review audit and complete chain', () => {
    const auditReviews = (user: string) => col<string>(user,
      `SELECT DISTINCT resource_id v FROM public.audit_logs WHERE resource_type='ue_authority_reviews' ORDER BY resource_id`)
    const counts = async () => (await admin.query(`SELECT
      (SELECT count(*)::int FROM public.ue_authority_reviews WHERE organization_id=$1)::int AS reviews,
      (SELECT count(*)::int FROM public.ue_authority_events WHERE organization_id=$1)::int AS events,
      (SELECT count(*)::int FROM public.audit_logs WHERE organization_id=$1)::int AS audits`, [ORG])).rows[0] as {reviews:number;events:number;audits:number}
    const head = async () => (await admin.query(`SELECT id::text,content_hash,previous_hash,created_at
      FROM public.audit_logs WHERE organization_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1`,[ORG])).rows
    const snapshot = async () => ({counts:await counts(),head:await head()})
    const expectWrites = (before: {reviews:number;events:number;audits:number},
      after: {reviews:number;events:number;audits:number}, n: number) =>
      expect(after).toEqual({reviews:before.reviews+n,events:before.events+n,audits:before.audits+n})
    const writeFresh = (user: string, reviewType: 'appeal'|'reconsideration', adverseUserIds: string[]) =>
      as(user)(t=>openMemberReview(t,k.deps,{organizationId:ORG,actorUserId:user,reviewType,adverseUserIds}))
    const isolated = async <T>(user: string, isolation: 'repeatable read'|'serializable',
      work: (tx: SqlExecutor, pid: number) => Promise<T>): Promise<T> => {
      const connection = new pg.Client({connectionString:nativeActionUrl('union_eyes_runtime',URL)})
      try {
        await connection.connect()
        return await withNativeCanonicalActor(user,ORG,async binding => {
          const tx = connection as unknown as SqlExecutor
          await tx.query('BEGIN ISOLATION LEVEL '+isolation)
          try {
            await tx.query('SET LOCAL search_path=pg_catalog,public,pg_temp')
            await tx.query('SET LOCAL ROLE union_eyes_runtime')
            await tx.query("SET LOCAL statement_timeout='20s'")
            await tx.query("SELECT set_config('app.current_org_id',$1,true),set_config('app.current_user_id',$2,true),set_config('app.current_session_token',$3,true)",[ORG,user,binding.sessionToken])
            await setNativeBusinessContext(tx,binding)
            const pid = (await tx.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0].pid
            const value = await work(tx,pid)
            await tx.query('SET CONSTRAINTS ALL IMMEDIATE');await tx.query('COMMIT')
            return value
          } catch(error) {await tx.query('ROLLBACK');throw error}
        })
      } finally {await connection.end()}
    }
    it('installed hash reader matches its exact source body, execution header, owner and callers', async () => {
      expect(canonicalAuditHeadViolations((await admin.query(CANONICAL_AUDIT_HEAD_CATALOG_QUERY)).rows)).toEqual([])
      expect(canonicalAuditFamilyViolations((await admin.query(CANONICAL_AUDIT_FAMILY_CATALOG_QUERY)).rows)).toEqual([])
    })
    it('raw audit identity and metadata obey the same opener and adverse-party boundaries', async () => {
      expect(await auditReviews(P.opener)).toEqual([R1])
      expect(await auditReviews(P.filer)).toEqual(sorted(R2,R3))
      expect(await auditReviews(P.adverse)).toEqual([])
      expect(await auditReviews(P.stranger)).toEqual([])
      const rawSql='SELECT id::text,resource_id,user_id,action,details FROM public.audit_logs WHERE resource_type=$1 AND resource_id=$2'
      expect((await admin.query(rawSql,['ue_authority_reviews',R1])).rows.length).toBeGreaterThan(0)
      for(const user of [P.adverse,P.stranger])
        expect((await as(user)(t=>t.query(rawSql,['ue_authority_reviews',R1]))).rows).toEqual([])
      // Other mandatory authority audits stay readable; unrelated activity remains visible.
      expect((await col<number>(P.stranger, `SELECT count(*)::int v FROM audit_logs WHERE resource_type<>'ue_authority_reviews'`))[0]).toBeGreaterThan(0)
    })
    it('refuses foreign, platform and forged hash-head authority while restoring the parent scope', async () => {
      for (const org of [ORG_B,null]) await expect(as(P.stranger)(t=>t.query(
        'SELECT public.ue_canonical_audit_chain_head($1::uuid)',[org]))).rejects.toMatchObject({code:'42501'})
      await expect(as(P.stranger)(async t=>{
        await t.query("SELECT set_config('app.current_org_id',$1,true),set_config('app.current_session_token','forged',true),set_config('ue.audit_chain_head_partition',$1,true)",[ORG_B])
        return t.query('SELECT public.ue_canonical_audit_chain_head($1::uuid)',[ORG_B])
      })).rejects.toMatchObject({code:'42501'})
      await as(P.stranger)(async t=>{
        await t.query("SELECT set_config('ue.audit_chain_head_partition','parent-sentinel',true)")
        const ownHead=(await t.query<{head:string}>('SELECT public.ue_canonical_audit_chain_head($1::uuid) AS head',[ORG])).rows[0].head
        expect(ownHead).toMatch(/^[a-f0-9]{64}$/)
        expect((await t.query<{scope:string}>("SELECT current_setting('ue.audit_chain_head_partition') AS scope")).rows[0].scope).toBe('parent-sentinel')
        await t.query('SAVEPOINT denied_audit_head')
        await expect(t.query('SELECT public.ue_canonical_audit_chain_head($1::uuid)',[ORG_B])).rejects.toMatchObject({code:'42501'})
        await t.query('ROLLBACK TO SAVEPOINT denied_audit_head')
        expect((await t.query<{scope:string}>("SELECT current_setting('ue.audit_chain_head_partition') AS scope")).rows[0].scope).toBe('parent-sentinel')
        await t.query('RELEASE SAVEPOINT denied_audit_head')
      })
    })
    it('preserves a single chain when a writer cannot see the preceding review audit', async () => {
      const before=await counts(),priorHead=await head(),created: string[]=[]
      for (const user of [P.opener,P.adverse,P.stranger,P.filer]) {
        const review=await writeFresh(user,'appeal',[user===P.opener?P.adverse:P.opener])
        expect(review.created).toBe(true);created.push(review.id)
      }
      expect(new Set(created).size).toBe(4)
      expectWrites(before,await counts(),4)
      expect(await head()).not.toEqual(priorHead)
      expect((await as(P.stranger)(t=>t.query('SELECT id,details FROM public.audit_logs WHERE resource_type=$1 AND resource_id=$2',['ue_authority_reviews',created[0]]))).rows).toEqual([])
      expect(await reconcileAuthorityAudit(adapt(admin),ORG)).toEqual({eventsWithoutAudit:[],auditRowsWithUnknownEvents:[],chainBreaks:[]})
    })
    it('serializes independent concurrent review writers with one complete mandatory audit chain', async () => {
      const users=[P.opener,P.filer,P.adverse,P.stranger],before=await counts(),priorHead=await head()
      let release!:()=>void,ready=0
      const allReady=new Promise<void>(resolve=>{release=resolve})
      const outcomes=await Promise.allSettled(users.map(async user=>{
        const connection=new pg.Client({connectionString:nativeActionUrl('union_eyes_runtime',URL)})
        try {
          await connection.connect()
          return await withNativeCanonicalActor(user,ORG,binding=>runAuthorityTransaction(connection as unknown as SqlExecutor,
            {organizationId:ORG,userId:user,sessionToken:binding.sessionToken},async t=>{
              await t.query('SET LOCAL ROLE union_eyes_runtime');await setNativeBusinessContext(t,binding)
              const pid=(await t.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0].pid
              ready+=1;if(ready===users.length)release();await allReady
              const review=await openMemberReview(t,k.deps,{organizationId:ORG,actorUserId:user,reviewType:'reconsideration',adverseUserIds:[user===P.opener?P.adverse:P.opener]})
              expect(review.created).toBe(true)
              return {id:review.id,pid}
            }))
        } catch(error) {release();throw error}
        finally {await connection.end()}
      }))
      expect(ready).toBe(4)
      for(const outcome of outcomes)expect(outcome.status).toBe('fulfilled')
      const fulfilled=outcomes.flatMap(outcome=>outcome.status==='fulfilled'?[outcome.value]:[])
      expect(new Set(fulfilled.map(value=>value.pid)).size).toBe(4)
      expect(new Set(fulfilled.map(value=>value.id)).size).toBe(4)
      expectWrites(before,await counts(),4);expect(await head()).not.toEqual(priorHead)
      expect(await reconcileAuthorityAudit(adapt(admin),ORG)).toEqual({eventsWithoutAudit:[],auditRowsWithUnknownEvents:[],chainBreaks:[]})
      expect((await admin.query('SELECT count(*)::int AS n FROM public.audit_logs WHERE organization_id=$1 AND previous_hash IS NULL',[ORG])).rows[0].n).toBe(1)
    },120_000)
    it('rolls review, snapshot, audit and head back on business and audit-store failures', async () => {
      const before=await snapshot()
      const input={organizationId:ORG,actorUserId:P.opener,reviewType:'reconsideration',adverseUserIds:[P.adverse,P.adverse2]}
      expect((await admin.query(`SELECT id FROM public.ue_authority_reviews WHERE organization_id=$1 AND opened_by=$2
        AND review_type=$3 AND adverse_user_ids::text[] @> $4::text[]`,[ORG,P.opener,input.reviewType,input.adverseUserIds])).rows).toEqual([])
      await expect(as(P.opener)(async t=>{
        const created=await openMemberReview(t,k.deps,input)
        expect(created.created).toBe(true)
        throw Error('CONTROLLED_REVIEW_BUSINESS_FAILURE')
      })).rejects.toThrow('CONTROLLED_REVIEW_BUSINESS_FAILURE')
      expect(await snapshot()).toEqual(before)
      const suffix=randomUUID().replaceAll('-',''),fn='review_audit_fault_'+suffix,trigger='review_audit_fault_'+suffix
      await admin.query(`CREATE FUNCTION public.${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.organization_id='${ORG}'::uuid AND NEW.resource_type='ue_authority_reviews' THEN
          RAISE EXCEPTION 'CONTROLLED_REVIEW_AUDIT_FAILURE'; END IF; RETURN NEW; END $$`)
      try {
        await admin.query(`CREATE TRIGGER ${trigger} BEFORE INSERT ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.${fn}()`)
        await expect(as(P.opener)(t=>openMemberReview(t,k.deps,input))).rejects.toThrow('CONTROLLED_REVIEW_AUDIT_FAILURE')
      } finally {await admin.query(`DROP TRIGGER IF EXISTS ${trigger} ON public.audit_logs; DROP FUNCTION public.${fn}()`)}
      expect(await snapshot()).toEqual(before)
      expect(await reconcileAuthorityAudit(adapt(admin),ORG)).toEqual({eventsWithoutAudit:[],auditRowsWithUnknownEvents:[],chainBreaks:[]})
    })
    it('database rejects an old visible-head writer after a hidden review and rolls its protected business, event and audit back', async () => {
      const hidden = await as(P.filer)(tx=>openMemberReview(tx,k.deps,{organizationId:ORG,actorUserId:P.filer,reviewType:'appeal',adverseUserIds:[P.stranger,P.adverse]}))
      expect(hidden.created).toBe(true)
      const before = await snapshot()
      const visibleHead = (await as(P.stranger)(tx=>tx.query<{content_hash:string}>('SELECT content_hash FROM public.audit_logs WHERE organization_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1',[ORG]))).rows[0].content_hash
      expect(visibleHead).not.toBe(before.head[0].content_hash)
      await expect(as(P.stranger)(async tx=>{
        const id=(await tx.query<{id:string}>(`INSERT INTO public.ue_authority_reviews(organization_id,review_type,complainant_user_id,adverse_user_ids,classification,opened_by)
          VALUES($1,'complaint',$2,ARRAY[]::text[],'standard',$2)RETURNING id::text AS id`,[ORG,P.stranger])).rows[0].id
        const events=(await tx.query<{id:string;txid:string}>(`SELECT id::text,txid::text FROM public.ue_authority_events
          WHERE organization_id=$1 AND source_table='ue_authority_reviews'AND source_id=$2 AND txid=txid_current() ORDER BY event_seq`,[ORG,id])).rows
        expect(events).toHaveLength(1)
        // The former application writer computed the chain from only rows its
        // principal could see. This exact obsolete algorithm must now fail.
        const previous=(await tx.query<{content_hash:string}>('SELECT content_hash FROM public.audit_logs WHERE organization_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1',[ORG])).rows[0]?.content_hash??null
        const details={reviewType:'complaint',openedBy:P.stranger,authorityEventIds:events.map(row=>row.id),authorityTxid:events[0].txid,policyVersion:POLICY_VERSION}
        const content=canonicalAuditContentHash({action:'authority.review.open',resourceType:'ue_authority_reviews',resourceId:id,userId:P.stranger,correlationId:'',details,previousHash:previous})
        await tx.query(`INSERT INTO public.audit_logs(id,audit_id,created_at,updated_at,organization_id,action,resource_type,resource_id,user_id,details,changes,content_hash,previous_hash)
          VALUES($1::uuid,$2::uuid,clock_timestamp(),clock_timestamp(),$3::uuid,'authority.review.open','ue_authority_reviews',$4,$5,$6::jsonb,'{}',$7,$8)`,
          [randomUUID(),randomUUID(),ORG,id,P.stranger,JSON.stringify(details),content,previous])
        await tx.query('SET CONSTRAINTS ALL IMMEDIATE')
      })).rejects.toMatchObject({code:'23514',message:'AUDIT_CHAIN_PREDECESSOR_REQUIRED'})
      expect(await snapshot()).toEqual(before)
      expect(await reconcileAuthorityAudit(adapt(admin),ORG)).toEqual({eventsWithoutAudit:[],auditRowsWithUnknownEvents:[],chainBreaks:[]})
    })
    it('database refuses repeatable-read review writers without losing their review, event, audit or head rollback', async () => {
      const input={organizationId:ORG,actorUserId:P.opener,reviewType:'appeal',adverseUserIds:[P.stranger,P.filer]}
      expect((await admin.query(`SELECT id FROM public.ue_authority_reviews WHERE organization_id=$1 AND opened_by=$2
        AND review_type=$3 AND adverse_user_ids::text[] @> $4::text[]`,[ORG,P.opener,input.reviewType,input.adverseUserIds])).rows).toEqual([])
      const before=await snapshot()
      await expect(isolated(P.opener,'repeatable read',tx=>openMemberReview(tx,k.deps,input)))
        .rejects.toMatchObject({code:'23514',message:'AUDIT_CHAIN_REPEATABLE_READ_REFUSED'})
      expect(await snapshot()).toEqual(before)
    })
    it('database guard restores the parent scope on predecessor failure and cannot be directly invoked by runtime', async () => {
      const before=await snapshot()
      await as(P.opener)(async tx=>{
        await tx.query("SELECT set_config('ue.audit_chain_head_partition','native-parent-sentinel',true)")
        await tx.query('SAVEPOINT predecessor_scope')
        await expect(tx.query(`INSERT INTO public.audit_logs(id,audit_id,created_at,updated_at,organization_id,action,resource_type,user_id,details,changes,content_hash,previous_hash)
          VALUES(gen_random_uuid(),gen_random_uuid(),clock_timestamp(),clock_timestamp(),$1,'native.bad_head','synthetic_native',$2,'{}','{}',$3,$4)`,[ORG,P.opener,'c'.repeat(64),'0'.repeat(64)]))
          .rejects.toMatchObject({code:'23514',message:'AUDIT_CHAIN_PREDECESSOR_REQUIRED'})
        await tx.query('ROLLBACK TO SAVEPOINT predecessor_scope')
        expect((await tx.query<{scope:string}>("SELECT current_setting('ue.audit_chain_head_partition') AS scope")).rows[0].scope).toBe('native-parent-sentinel')
        await tx.query('RELEASE SAVEPOINT predecessor_scope')
      })
      await expect(as(P.opener)(tx=>tx.query('SELECT public.ue_audit_guard_chain_predecessor()'))).rejects.toMatchObject({code:'42501'})
      expect(await snapshot()).toEqual(before)
    })
    it('serializable production review writers retry an observed database conflict and retain one complete chain', async () => {
      const before=await snapshot(),users=[P.opener,P.stranger],codes:string[]=[],firstPids:number[]=[]
      let ready=0,release!:()=>void
      const barrier=new Promise<void>(resolve=>{release=resolve})
      const outcomes=await Promise.allSettled(users.map(async user=>{
        for(let attempt=0;attempt<4;attempt++){
          try{return await isolated(user,'serializable',async(tx,pid)=>{
            await tx.query('SELECT count(*) FROM public.audit_logs')
            if(attempt===0){firstPids.push(pid);ready++;if(ready===2)release();await barrier}
            const review=await openMemberReview(tx,k.deps,{organizationId:ORG,actorUserId:user,reviewType:'reconsideration',adverseUserIds:[P.filer,P.adverse2]})
            expect(review.created).toBe(true);return review.id
          })}catch(error){release();const code=(error as {code?:string}).code;if(code!=='40001'||attempt===3)throw error;codes.push(code)}
        }
        throw Error('NATIVE_SERIALIZABLE_RETRY_EXHAUSTED')
      }))
      expect(ready).toBe(2);expect(new Set(firstPids).size).toBe(2)
      for(const outcome of outcomes)expect(outcome.status).toBe('fulfilled')
      expect(codes.length).toBeGreaterThan(0);expect(codes.every(code=>code==='40001')).toBe(true)
      expectWrites(before.counts,await counts(),2)
      expect(await reconcileAuthorityAudit(adapt(admin),ORG)).toEqual({eventsWithoutAudit:[],auditRowsWithUnknownEvents:[],chainBreaks:[]})
    },120_000)
  })
})
