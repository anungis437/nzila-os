/** Restricted canonical sessions on an owned clone. No live data, identity merge, finance, email delivery or staging acceptance. */
import { randomUUID, createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { sql } from 'drizzle-orm'
import { withCanonicalTenantScope } from '@/lib/db/canonical-transaction-scope'
import { ensureOwnDirectoryProfile } from '@/lib/members/own-directory-profile'
import { UserRole } from '@/lib/auth/roles'
import { createClaim } from '@/db/queries/claims-queries'
import { findReadableCase, requireCaseFilingCapacity } from '@/lib/cases/case-authorization'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { strictCsvRecords } from '@/lib/import/strict-csv'
import { importMemberships } from '@/lib/membership/import-memberships'
import {
  membershipImportAuthorityIn,
  lockMembershipImportIn,
} from '@/lib/membership/lifecycle/import-authority'
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest'
import { serializeRawDates } from '@/db/driver-dates'
import type { RLSTx } from '@/lib/db/with-rls-context'
import {
  installNativeBusinessContext,
  nativeActionUrl,
  withNativeCanonicalActor,
  createNativeCanonicalSession,
} from '../../scripts/runtime/native-canonical-fixture'
import { seedDeclaredCanonicalActor } from './native-declared-actor'
import { readMemberLifecycleIn, recordMemberFactIn } from '@/lib/membership/lifecycle/service'
import {
  requestMemberTransferIn,
  advanceMemberTransferIn,
  readMemberTransfersIn,
} from '@/lib/membership/lifecycle/transfers'
import {
  openMemberIdentityReviewIn,
  decideMemberIdentityReviewIn,
  readMemberIdentityReviewsIn,
} from '@/lib/membership/lifecycle/identity-reviews'
import type { FactCommand } from '@/lib/membership/lifecycle/contract'
import { createInvite, acceptInvite } from '../../../../packages/platform-auth/src/invites/service'
// Only the Next request/response transport is replaced. The actor is installed exclusively
// inside the real bearer gateway callback; authDb still revalidates the inviter and recipient.
const requestTransport = vi.hoisted(() => ({
  actor: null as null | { userId: string; orgId: string },
  sessionCookiesWritten: 0,
}))
vi.mock('../../../../packages/platform-auth/src/entra/server', () => ({
  auth: async () => {
    if (!requestTransport.actor) throw new Error('No authenticated native request')
    return requestTransport.actor
  },
}))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: () => undefined,
    set: (name: string, _secret: string, options: { httpOnly?: boolean }) => {
      if (name !== 'nzila_session' || options.httpOnly !== true)
        throw new Error('Unexpected native session cookie output')
      // Deliberately discard the bearer. No provider/inbox delivery is exercised here.
      requestTransport.sessionCookiesWritten++
    },
  }),
}))
const URL = process.env.UE_AUTHORITY_COMBINED_URL
const ORG = randomUUID(),
  DEST = randomUUID(),
  OTHER = randomUUID(),
  ADMIN = 'member-admin:' + randomUUID(),
  MEMBER = 'member:' + randomUUID(),
  STAFF = 'member-staff:' + randomUUID(),
  FOREIGN = 'foreign-admin:' + randomUUID(),
  ROW = randomUUID(),
  STAFFROW = randomUUID(),
  DUPROW = randomUUID()
const actor = (organizationId = ORG, actorUserId = ADMIN) => ({ organizationId, actorUserId })
const base = (facet: FactCommand['facet'] = 'membership_status'): FactCommand => ({
  facet,
  value: facet === 'membership_status' ? 'retired' : 'unknown',
  operationId: randomUUID(),
  expectedRevision: 0,
  effectiveFrom: '2026-01-01T00:00:00.000001Z',
  effectiveUntil: null,
  reviewState: 'documented',
  evidenceRef: 'Synthetic recorded source',
  note: null,
})
const causes = (e: unknown) => {
  let r = '',
    c = e as { message?: string; cause?: unknown } | null
  for (let i = 0; c && i < 8; i++, c = c.cause as typeof c) r += ' ' + c.message
  return r
}
const rejectedWith = async (work: Promise<unknown>, message: RegExp) => {
  const outcome = await work.then(
    () => null,
    (error: unknown) => error,
  )
  expect(outcome).not.toBeNull()
  expect(causes(outcome)).toMatch(message)
}
describe.skipIf(!URL)(
  'canonical effective-dated member lifecycle and governed non-destructive continuity',
  () => {
    let operator: pg.Client, client: ReturnType<typeof postgres>, db: ReturnType<typeof drizzle>
    const run = <T>(user: string, org: string, fn: (tx: RLSTx) => Promise<T>) =>
      withNativeCanonicalActor(user, org, (binding) =>
        db.transaction(async (tx) => {
          await tx.execute(sql.raw('SET LOCAL ROLE union_eyes_runtime'))
          await installNativeBusinessContext((s) => tx.execute(s), binding)
          return withCanonicalTenantScope(tx as unknown as RLSTx, binding, fn)
        }),
      )
    beforeAll(async () => {
      operator = new pg.Client({ connectionString: URL })
      await operator.connect()
      client = postgres(nativeActionUrl('union_eyes_runtime'), {
        max: 4,
        onnotice: () => undefined,
      })
      serializeRawDates(client)
      db = drizzle(client)
      for (const org of [ORG, DEST, OTHER])
        await operator.query(
          `INSERT INTO organizations(id,name,slug,organization_type,hierarchy_path,hierarchy_level,sectors,clc_affiliated,member_count,active_member_count,settings,features_enabled,status,created_at,updated_at,remittance_day) VALUES($1,'Lifecycle fixture',$2,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`,
          [org, 'lifecycle-' + org],
        )
      for (const org of [ORG, DEST]) await seedDeclaredCanonicalActor(operator, ADMIN, org, 'admin')
      await seedDeclaredCanonicalActor(operator, MEMBER, ORG, 'member')
      await seedDeclaredCanonicalActor(operator, STAFF, ORG, 'steward')
      await seedDeclaredCanonicalActor(operator, FOREIGN, OTHER, 'admin')
      for (const [id, user] of [
        [ROW, MEMBER],
        [STAFFROW, STAFF],
        [DUPROW, 'legacy-unresolved:' + randomUUID()],
      ])
        await operator.query(
          `INSERT INTO organization_members(id,organization_id,user_id,name,email,role,status,is_primary,exempt_from_per_capita,created_at,updated_at) VALUES($1,$2,$3,'Synthetic member',$4,'member','active',false,false,now(),now())`,
          [id, ORG, user, 'contact-' + id + '@example.test'],
        )
      const migrationSource = readFileSync(
        new globalThis.URL(
          '../migrations-platform/0108_member_lifecycle_facts.sql',
          import.meta.url,
        ),
        'utf8',
      )
      const exists = (
        await operator.query(
          "SELECT to_regclass('public.ue_member_lifecycle_events') IS NOT NULL AS installed",
        )
      ).rows[0].installed
      if (!exists) {
        await operator.query(migrationSource)
        await operator.query(
          readFileSync(
            new globalThis.URL(
              '../migrations-cache/0079_member_lifecycle_rls_closure.sql',
              import.meta.url,
            ),
            'utf8',
          ),
        )
      }
      // An already installed programme must be this exact child source, not an inherited/partially applied namesake.
      const programs = [
        ...migrationSource.matchAll(
          /CREATE FUNCTION public\.(\w+)\(\) RETURNS trigger[\s\S]*? AS \$(\w+)\$([\s\S]*?)\$\2\$/g,
        ),
      ]
      expect(programs).toHaveLength(4)
      for (const program of programs) {
        const actual = await operator.query(
          'SELECT p.prosrc FROM pg_proc p WHERE p.oid=to_regprocedure($1)',
          ['public.' + program[1] + '()'],
        )
        expect(actual.rows).toEqual([{ prosrc: program[3] }])
      }
    }, 120000)
    afterAll(async () => {
      await client?.end({ timeout: 5 })
      await operator?.end()
    })
    let originalCaseId = ''
    it('creates a real primary case through the existing filing capacity and atomic create path', async () => {
      originalCaseId = await run(MEMBER, ORG, async (tx) => {
        await requireCaseFilingCapacity(tx, { userId: MEMBER, organizationId: ORG }, 'member')
        await ensureOwnDirectoryProfile(tx, {
          userId: MEMBER,
          organizationId: ORG,
          role: UserRole.MEMBER,
          email: `native-actor-${createHash('sha256').update(MEMBER).digest('hex').slice(0, 24)}@example.test`,
          firstName: 'Synthetic',
          lastName: 'Member',
          isSystemAdmin: false,
        })
        const claim = await createClaim(
          {
            organizationId: ORG,
            memberId: MEMBER,
            claimType: 'workplace_safety',
            description: 'Synthetic membership continuity case',
            status: 'submitted',
            priority: 'medium',
            isAnonymous: false,
          },
          tx,
        )
        await persistAtomicAudit(tx, {
          organizationId: ORG,
          userId: MEMBER,
          action: 'claim.create',
          resourceType: 'claims',
          resourceId: claim.claimId,
          details: { event: 'SYNTHETIC_MEMBERSHIP_CONTINUITY_CASE' },
        })
        return claim.claimId
      })
      expect(
        await run(MEMBER, ORG, (tx) =>
          findReadableCase(
            tx,
            { userId: MEMBER, organizationId: ORG, role: 'member' },
            originalCaseId,
          ),
        ),
      ).toMatchObject({ claimId: originalCaseId, memberId: MEMBER })
    })
    it('records retirement, represented worker and standing independently without changing account or case authority', async () => {
      for (const command of [
        base(),
        { ...base('represented_worker'), value: 'represented' },
        { ...base('standing'), value: 'exception_recorded' },
        { ...base('democratic_rights'), value: 'requires_review', reviewState: 'requires_review' },
      ] satisfies FactCommand[])
        await run(ADMIN, ORG, (tx) => recordMemberFactIn(tx, actor(), ROW, command))
      const read = await run(MEMBER, ORG, (tx) =>
        readMemberLifecycleIn(tx, actor(ORG, MEMBER), ROW),
      )
      expect(read.current.map((e) => [e.facet, e.value])).toEqual(
        expect.arrayContaining([
          ['membership_status', 'retired'],
          ['represented_worker', 'represented'],
          ['standing', 'exception_recorded'],
          ['democratic_rights', 'requires_review'],
        ]),
      )
      expect(read).toMatchObject({ canManage: false, accountAccess: 'separate' })
      expect(
        await run(MEMBER, ORG, (tx) =>
          findReadableCase(
            tx,
            { userId: MEMBER, organizationId: ORG, role: 'member' },
            originalCaseId,
          ),
        ),
      ).toMatchObject({ claimId: originalCaseId })
      expect(
        (
          await operator.query(
            'SELECT role,is_active FROM user_management.organization_users WHERE organization_id=$1 AND user_id=$2',
            [ORG, MEMBER],
          )
        ).rows,
      ).toEqual([{ role: 'member', is_active: true }])
    })
    it('retains exact effective instants, future scheduling and expiry without reviving old facts', async () => {
      const c = {
        ...base('membership_card'),
        value: 'recorded',
        effectiveUntil: '2026-01-02T00:00:00.000002Z',
      }
      const first = await run(ADMIN, ORG, (tx) => recordMemberFactIn(tx, actor(), ROW, c))
      expect(first.event.effectiveFrom).toBe('2026-01-01T00:00:00.000001Z')
      await run(ADMIN, ORG, (tx) =>
        recordMemberFactIn(tx, actor(), ROW, {
          ...c,
          operationId: randomUUID(),
          expectedRevision: 1,
          value: 'unknown',
          effectiveFrom: '2099-01-01T00:00:00Z',
          effectiveUntil: null,
          reviewState: 'requires_review',
        }),
      )
      const view = await run(MEMBER, ORG, (tx) =>
        readMemberLifecycleIn(tx, actor(ORG, MEMBER), ROW),
      )
      expect(view.current.some((e) => e.facet === 'membership_card')).toBe(false)
      expect(view.scheduled[0]).toMatchObject({ value: 'unknown', reviewState: 'requires_review' })
      expect(view.headRevisions.membership_card).toBe(2)
    })
    it('replays the exact committed command and rejects another payload using its operation ID', async () => {
      const c = base('representation_rights'),
        first = await run(ADMIN, ORG, (tx) => recordMemberFactIn(tx, actor(), ROW, c))
      expect(await run(ADMIN, ORG, (tx) => recordMemberFactIn(tx, actor(), ROW, c))).toMatchObject({
        event: { id: first.event.id },
        replay: true,
      })
      await expect(
        run(ADMIN, ORG, (tx) => recordMemberFactIn(tx, actor(), ROW, { ...c, value: 'recorded' })),
      ).rejects.toMatchObject({ status: 409 })
      expect(
        (
          await operator.query(
            "SELECT count(*)::int n FROM audit_logs WHERE action='member.lifecycle.fact_recorded' AND resource_id=$1",
            [first.event.id],
          )
        ).rows[0].n,
      ).toBe(1)
    })
    it('denies foreign, ordinary staff, fabricated actor and legacy unresolved target identities', async () => {
      await expect(
        run(FOREIGN, OTHER, (tx) => readMemberLifecycleIn(tx, actor(OTHER, FOREIGN), ROW)),
      ).rejects.toMatchObject({ status: 404 })
      await expect(
        run(STAFF, ORG, (tx) => recordMemberFactIn(tx, actor(ORG, STAFF), ROW, base())),
      ).rejects.toMatchObject({ status: 403 })
      await expect(
        run(MEMBER, ORG, (tx) => recordMemberFactIn(tx, actor(), ROW, base())),
      ).rejects.toMatchObject({ code: 'DENIED' })
      await expect(
        run(ADMIN, ORG, (tx) => recordMemberFactIn(tx, actor(), DUPROW, base())),
      ).rejects.toMatchObject({ status: 404 })
    })
    it('requires coupled audit even for direct INSERT, and rejects overwriting retained facts', async () => {
      await expect(
        run(ADMIN, ORG, (tx) =>
          tx.execute(
            sql`INSERT INTO ue_member_lifecycle_events(id,organization_id,member_user_id,facet,value,revision,effective_from,review_state,evidence_ref,recorded_by,operation_id) VALUES(${randomUUID()}::uuid,${ORG}::uuid,${MEMBER},'represented_worker','unknown',2,now(),'documented','Synthetic direct attempt',${ADMIN},${randomUUID()}::uuid)`,
          ),
        ),
      ).rejects.toSatisfy((error: unknown) =>
        /MEMBER_LIFECYCLE_MANDATORY_AUDIT_REQUIRED/.test(causes(error)),
      )
      await expect(
        operator.query(
          "UPDATE ue_member_lifecycle_events SET value='unknown' WHERE organization_id=$1",
          [ORG],
        ),
      ).rejects.toSatisfy((error: unknown) => /MEMBER_LIFECYCLE_APPEND_ONLY/.test(causes(error)))
      await expect(
        operator.query('DELETE FROM ue_member_lifecycle_events WHERE organization_id=$1', [ORG]),
      ).rejects.toSatisfy((error: unknown) => /MEMBER_LIFECYCLE_APPEND_ONLY/.test(causes(error)))
    })
    it('rolls the fact back if actual audit insertion fails', async () => {
      const op = randomUUID()
      await operator.query(
        `CREATE FUNCTION public.fixture_refuse_member_audit() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.action='member.lifecycle.fact_recorded' THEN RAISE EXCEPTION 'synthetic audit outage';END IF;RETURN NEW;END$$;CREATE TRIGGER fixture_refuse_member_audit BEFORE INSERT ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.fixture_refuse_member_audit()`,
      )
      try {
        await rejectedWith(
          run(ADMIN, ORG, (tx) =>
            recordMemberFactIn(tx, actor(), ROW, {
              ...base('represented_worker'),
              expectedRevision: 1,
              operationId: op,
            }),
          ),
          /synthetic audit outage/,
        )
      } finally {
        await operator.query(
          'DROP TRIGGER fixture_refuse_member_audit ON public.audit_logs;DROP FUNCTION public.fixture_refuse_member_audit()',
        )
      }
      expect(
        (
          await operator.query(
            'SELECT count(*)::int n FROM ue_member_lifecycle_events WHERE operation_id=$1',
            [op],
          )
        ).rows[0].n,
      ).toBe(0)
    })
    it('serializes concurrent revisions from two genuinely issued sessions without dropping either outcome', async () => {
      const first = await createNativeCanonicalSession(ADMIN, ORG),
        second = await createNativeCanonicalSession(ADMIN, ORG),
        command = base('standing')
      const invoke = (session: typeof first) =>
        session.withBinding((binding) =>
          db.transaction(async (tx) => {
            await tx.execute(sql.raw('SET LOCAL ROLE union_eyes_runtime'))
            await installNativeBusinessContext((s) => tx.execute(s), binding)
            return recordMemberFactIn(tx as unknown as RLSTx, actor(), STAFFROW, {
              ...command,
              operationId: randomUUID(),
            })
          }),
        )
      try {
        const results = await Promise.allSettled([invoke(first), invoke(second)])
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
        const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
        expect(rejected.reason).toMatchObject({ status: 409 })
      } finally {
        await first.revoke()
        await second.revoke()
      }
    })
    let transferId = '',
      revision = 0
    it('leaves destination onboarding/source authority review pending and grants nothing on request', async () => {
      const c = {
        operationId: randomUUID(),
        memberId: ROW,
        destinationOrganizationId: DEST,
        effectiveFrom: '2026-02-01T00:00:00Z',
        evidenceRef: 'Synthetic allocation request',
        consentEvidenceRef: 'Synthetic documented transfer consent',
        note: null,
      }
      const requested = await run(ADMIN, ORG, (tx) => requestMemberTransferIn(tx, actor(), c))
      transferId = requested.event.transferId
      revision = 1
      expect(await run(ADMIN, ORG, (tx) => requestMemberTransferIn(tx, actor(), c))).toMatchObject({
        event: { transferId },
        replay: true,
      })
      await expect(
        run(ADMIN, DEST, (tx) =>
          advanceMemberTransferIn(tx, actor(DEST), transferId, {
            operationId: randomUUID(),
            expectedRevision: revision,
            action: 'destination_confirmed',
            evidenceRef: 'Cannot invent accepted invitation',
            note: null,
          }),
        ),
      ).rejects.toSatisfy((error: unknown) =>
        /MEMBER_TRANSFER_DESTINATION_ONBOARDING_REQUIRED/.test(causes(error)),
      )
      expect(
        (
          await operator.query(
            'SELECT count(*)::int n FROM user_management.organization_users WHERE user_id=$1 AND organization_id=$2',
            [MEMBER, DEST],
          )
        ).rows[0].n,
      ).toBe(0)
      const staff = await run(ADMIN, ORG, (tx) =>
        requestMemberTransferIn(tx, actor(), {
          ...c,
          memberId: STAFFROW,
          operationId: randomUUID(),
        }),
      )
      await expect(
        run(ADMIN, ORG, (tx) =>
          advanceMemberTransferIn(tx, actor(), staff.event.transferId, {
            operationId: randomUUID(),
            expectedRevision: 1,
            action: 'source_reviewed',
            evidenceRef: 'Still an active source steward',
            note: null,
          }),
        ),
      ).rejects.toSatisfy((error: unknown) =>
        /MEMBER_TRANSFER_SOURCE_AUTHORITY_REVIEW_PENDING/.test(causes(error)),
      )
    })
    it('consumes actual local invitation acceptance before destination confirmation and completes a reviewed allocation without migrating roles/cases', async () => {
      const email =
        'native-actor-' +
        createHash('sha256').update(MEMBER).digest('hex').slice(0, 24) +
        '@example.test'
      const issued = await withNativeCanonicalActor(ADMIN, DEST, async (binding) => {
        requestTransport.actor = { userId: binding.userId, orgId: binding.organizationId }
        try {
          return await createInvite({
            email,
            organizationId: binding.organizationId,
            invitedBy: binding.userId,
            role: 'member',
          })
        } finally {
          requestTransport.actor = null
        }
      })
      expect(issued.success).toBe(true)
      const cookieCount = requestTransport.sessionCookiesWritten
      const accepted = await acceptInvite({ token: issued.token! })
      expect(accepted).toMatchObject({
        success: true,
        user: { id: MEMBER, organizationId: DEST, role: 'member' },
      })
      expect(requestTransport.sessionCookiesWritten).toBe(cookieCount + 1)
      const invitation = (
        await operator.query(
          'SELECT accepted_user_id,accepted_at IS NOT NULL AS accepted FROM user_management.invites WHERE id=$1',
          [issued.inviteId],
        )
      ).rows[0]
      expect(invitation).toEqual({ accepted_user_id: MEMBER, accepted: true })
      for (const [org, action] of [
        [DEST, 'destination_confirmed'],
        [ORG, 'source_reviewed'],
        [DEST, 'completed'],
      ] as const) {
        const receipt = await run(ADMIN, org, (tx) =>
          advanceMemberTransferIn(tx, actor(org), transferId, {
            operationId: randomUUID(),
            expectedRevision: revision,
            action,
            evidenceRef: 'Synthetic ' + action,
            note: null,
          }),
        )
        revision = receipt.event.revision
      }
      expect(
        (await run(MEMBER, ORG, (tx) => readMemberTransfersIn(tx, actor(ORG, MEMBER)))).events.some(
          (e) => e.action === 'completed',
        ),
      ).toBe(true)
      expect(
        await run(MEMBER, ORG, (tx) =>
          findReadableCase(
            tx,
            { userId: MEMBER, organizationId: ORG, role: 'member' },
            originalCaseId,
          ),
        ),
      ).toMatchObject({ claimId: originalCaseId, organizationId: ORG })
      expect(
        await run(MEMBER, DEST, (tx) =>
          findReadableCase(
            tx,
            { userId: MEMBER, organizationId: DEST, role: 'member' },
            originalCaseId,
          ),
        ),
      ).toBeNull()
      // Reallocation gives the destination no historical case access by hierarchy: its administrator cannot reach the case either.
      expect(
        await run(ADMIN, DEST, (tx) =>
          findReadableCase(
            tx,
            { userId: ADMIN, organizationId: DEST, role: 'admin' },
            originalCaseId,
          ),
        ),
      ).toBeNull()
      expect(
        (
          await operator.query(
            'SELECT organization_id::text,role,is_active FROM user_management.organization_users WHERE user_id=$1 ORDER BY organization_id',
            [MEMBER],
          )
        ).rows,
      ).toEqual(
        expect.arrayContaining([
          { organization_id: ORG, role: 'member', is_active: true },
          { organization_id: DEST, role: 'member', is_active: true },
        ]),
      )
    })
    it('records member dispute/appeal and requires fresh review rather than silently completing', async () => {
      const { event } = await run(ADMIN, ORG, (tx) =>
        requestMemberTransferIn(tx, actor(), {
          operationId: randomUUID(),
          memberId: ROW,
          destinationOrganizationId: DEST,
          effectiveFrom: '2026-03-01T00:00:00Z',
          evidenceRef: 'Second recorded allocation',
          consentEvidenceRef: 'Synthetic consent',
          note: null,
        }),
      )
      await run(MEMBER, ORG, (tx) =>
        advanceMemberTransferIn(tx, actor(ORG, MEMBER), event.transferId, {
          operationId: randomUUID(),
          expectedRevision: 1,
          action: 'disputed',
          evidenceRef: 'Member dispute record',
          note: null,
        }),
      )
      await expect(
        run(ADMIN, DEST, (tx) =>
          advanceMemberTransferIn(tx, actor(DEST), event.transferId, {
            operationId: randomUUID(),
            expectedRevision: 2,
            action: 'completed',
            evidenceRef: 'No resolution exists',
            note: null,
          }),
        ),
      ).rejects.toSatisfy((error: unknown) =>
        /MEMBER_TRANSFER_DISPUTE_REVIEW_REQUIRED/.test(causes(error)),
      )
      // The source office resolves the dispute; only a fresh confirmation and review after it complete the allocation.
      let revision = 2
      const step = async (by: string, org: string, action: 'resolved' | 'destination_confirmed' | 'source_reviewed' | 'completed' | 'appealed') => {
        const receipt = await run(by, org, (tx) =>
          advanceMemberTransferIn(tx, by === MEMBER ? actor(org, MEMBER) : actor(org), event.transferId, {
            operationId: randomUUID(),
            expectedRevision: revision,
            action,
            evidenceRef: 'Synthetic ' + action,
            note: null,
          }),
        )
        revision = receipt.event.revision
      }
      await step(ADMIN, ORG, 'resolved')
      await step(ADMIN, DEST, 'destination_confirmed')
      await step(ADMIN, ORG, 'source_reviewed')
      await step(ADMIN, DEST, 'completed')
      // The member may appeal a completed allocation; the appeal is recorded and blocks any further completion until resolved.
      await step(MEMBER, ORG, 'appealed')
      const events = (await run(MEMBER, ORG, (tx) => readMemberTransfersIn(tx, actor(ORG, MEMBER)))).events
        .filter((e) => e.transferId === event.transferId).map((e) => e.action)
      expect(events).toEqual(expect.arrayContaining(['disputed', 'resolved', 'completed', 'appealed']))
      await expect(step(ADMIN, DEST, 'completed')).rejects.toSatisfy((error: unknown) =>
        /MEMBER_TRANSFER_(DISPUTE_REVIEW_REQUIRED|STALE_OR_IMMUTABLE|APPROVALS_REQUIRED)/.test(causes(error)))
    })
    it('allows an actual local steward to open import quarantine but keeps identity resolution administrative', async () => {
      const command = {
        operationId: randomUUID(),
        sourceSystem: 'synthetic-import',
        externalMemberId: '0000456',
        candidateMemberIds: [],
        evidenceRef: 'Synthetic source row; unresolved directory',
        note: null,
      }
      const opened = await run(STAFF, ORG, async (tx) => {
        await lockMembershipImportIn(tx, actor(ORG, STAFF), [])
        return openMemberIdentityReviewIn(tx, actor(ORG, STAFF), command, 'import')
      })
      expect(opened.event).toMatchObject({
        origin: 'import',
        candidateMemberIds: [],
        recordedBy: STAFF,
      })
      await expect(
        run(MEMBER, ORG, (tx) => membershipImportAuthorityIn(tx, actor(ORG, MEMBER))),
      ).rejects.toMatchObject({ status: 403 })
      await expect(
        run(FOREIGN, OTHER, (tx) => membershipImportAuthorityIn(tx, actor(ORG, FOREIGN))),
      ).rejects.toSatisfy((e: unknown) => /DENIED|actor|organization|membership/i.test(causes(e)))
      await expect(
        run(STAFF, ORG, (tx) =>
          decideMemberIdentityReviewIn(tx, actor(ORG, STAFF), opened.event.reviewId, {
            operationId: randomUUID(),
            expectedRevision: 1,
            decision: 'reject',
            selectedMemberId: null,
            evidenceRef: 'Not administrative authority',
            note: null,
          }),
        ),
      ).rejects.toMatchObject({ status: 403 })
      const planned = await run(ADMIN, ORG, (tx) =>
        decideMemberIdentityReviewIn(tx, actor(), opened.event.reviewId, {
          operationId: randomUUID(),
          expectedRevision: 1,
          decision: 'review_candidates',
          selectedMemberId: null,
          candidateMemberIds: [STAFFROW],
          evidenceRef: 'Actual roster candidate reviewed',
          note: null,
        }),
      )
      expect(planned.event).toMatchObject({
        origin: 'import',
        revision: 2,
        status: 'opened',
        candidateMemberIds: [STAFFROW],
      })
      const resolved = await run(ADMIN, ORG, (tx) =>
        decideMemberIdentityReviewIn(tx, actor(), opened.event.reviewId, {
          operationId: randomUUID(),
          expectedRevision: 2,
          decision: 'resolve',
          selectedMemberId: STAFFROW,
          evidenceRef: 'Canonical source binding confirmed',
          note: null,
        }),
      )
      expect(resolved.event).toMatchObject({
        origin: 'import',
        revision: 3,
        selectedMemberId: STAFFROW,
      })
    })
    it('denies roster titles, inactive canonical standing and removed membership at the import boundary', async () => {
      await operator.query(
        "UPDATE organization_members SET role='national_president' WHERE id=$1",
        [ROW],
      )
      try {
        await expect(
          run(MEMBER, ORG, (tx) => membershipImportAuthorityIn(tx, actor(ORG, MEMBER))),
        ).rejects.toMatchObject({ status: 403 })
      } finally {
        await operator.query("UPDATE organization_members SET role='member' WHERE id=$1", [ROW])
      }
      const user = 'withdrawn-import-steward:' + randomUUID()
      await seedDeclaredCanonicalActor(operator, user, ORG, 'steward')
      const session = await createNativeCanonicalSession(user, ORG)
      const invoke = () =>
        session.withBinding((binding) =>
          db.transaction(async (transaction) => {
            const tx = transaction as unknown as RLSTx
            await tx.execute(sql`SET LOCAL ROLE union_eyes_runtime`)
            await installNativeBusinessContext((s) => tx.execute(s), binding)
            return membershipImportAuthorityIn(tx, actor(ORG, user))
          }),
        )
      try {
        await operator.query(
          'UPDATE user_management.organization_users SET is_active=false WHERE organization_id=$1 AND user_id=$2',
          [ORG, user],
        )
        await rejectedWith(invoke(), /MEMBERSHIP_REQUIRED|SESSION_AUTHORITY_REQUIRED/)
        await operator.query(
          'UPDATE user_management.organization_users SET is_active=true WHERE organization_id=$1 AND user_id=$2',
          [ORG, user],
        )
        await operator.query(
          "UPDATE user_management.users SET lifecycle_state='inactive',is_active=false WHERE user_id=$1",
          [user],
        )
        await rejectedWith(invoke(), /MEMBERSHIP_REQUIRED|SESSION_AUTHORITY_REQUIRED/)
        await operator.query(
          "UPDATE user_management.users SET lifecycle_state='active',is_active=true WHERE user_id=$1",
          [user],
        )
        await operator.query(
          'DELETE FROM user_management.organization_users WHERE organization_id=$1 AND user_id=$2',
          [ORG, user],
        )
        await rejectedWith(invoke(), /MEMBERSHIP_REQUIRED|SESSION_AUTHORITY_REQUIRED/)
      } finally {
        await operator.query(
          "UPDATE user_management.users SET lifecycle_state='active',is_active=true WHERE user_id=$1",
          [user],
        )
        await session.revoke()
      }
    })
    it('quarantines real candidate rows and resolves one stable external ID without merging or minting a person', async () => {
      const opened = await run(ADMIN, ORG, (tx) =>
        openMemberIdentityReviewIn(tx, actor(), {
          operationId: randomUUID(),
          sourceSystem: 'synthetic-registry',
          externalMemberId: '000123',
          candidateMemberIds: [ROW, DUPROW],
          evidenceRef: 'Reviewed synthetic source reference',
          note: null,
        }),
      )
      await expect(
        run(ADMIN, ORG, (tx) =>
          decideMemberIdentityReviewIn(tx, actor(), opened.event.reviewId, {
            operationId: randomUUID(),
            expectedRevision: 1,
            decision: 'resolve',
            selectedMemberId: DUPROW,
            evidenceRef: 'An unresolved legacy row is not canonical',
            note: null,
          }),
        ),
      ).rejects.toMatchObject({ status: 409 })
      const decision = {
        operationId: randomUUID(),
        expectedRevision: 1,
        decision: 'resolve' as const,
        selectedMemberId: ROW,
        evidenceRef: 'Actual canonical candidate selected',
        note: null,
      }
      const resolved = await run(ADMIN, ORG, (tx) =>
        decideMemberIdentityReviewIn(tx, actor(), opened.event.reviewId, decision),
      )
      expect(resolved.event.status).toBe('resolved')
      expect(
        await run(ADMIN, ORG, (tx) =>
          decideMemberIdentityReviewIn(tx, actor(), opened.event.reviewId, decision),
        ),
      ).toMatchObject({ replay: true })
      expect(
        (
          await operator.query(
            'SELECT external_member_id,user_id FROM organization_members WHERE id=$1',
            [ROW],
          )
        ).rows[0],
      ).toEqual({ external_member_id: '000123', user_id: MEMBER })
      expect(
        (
          await operator.query(
            'SELECT count(*)::int n FROM organization_members WHERE id=ANY($1::uuid[])',
            [[ROW, DUPROW]],
          )
        ).rows[0].n,
      ).toBe(2)
      const read = await run(ADMIN, ORG, (tx) => readMemberIdentityReviewsIn(tx, actor()))
      expect(read.candidates.find((c) => c.id === DUPROW)?.canonicalIdentity).toBe(false)
      expect(read.sourceCounts).toEqual(
        expect.arrayContaining([{ source: 'synthetic-registry', members: 1, bound: 1 }]),
      )
    })
    it('binds the exact quoted CSV source ID to an existing canonical member without shifted identities or new account authority', async () => {
      const person = 'quoted-csv-member:' + randomUUID(),
        memberId = randomUUID()
      await seedDeclaredCanonicalActor(operator, person, ORG, 'member')
      await operator.query(
        `INSERT INTO organization_members(id,organization_id,user_id,name,email,role,status,is_primary,exempt_from_per_capita,created_at,updated_at) VALUES($1,$2,$3,'Existing contact','quoted-csv@example.test','member','active',false,false,now(),now())`,
        [memberId, ORG, person],
      )
      const [row] = strictCsvRecords(
        'email,name,external_member_id\r\nquoted-csv@example.test,"Doe, Jane\r\nReviewed",0000123',
      )
      const candidate = {
        line: 2,
        userId: person,
        email: row.email,
        name: row.name,
        external: { source: 'controlled-csv', id: row.external_member_id },
      }
      const result = await run(ADMIN, ORG, async (tx) => {
        await lockMembershipImportIn(tx, actor(), [candidate])
        const outcome = await importMemberships(tx, ORG, [candidate])
        await persistAtomicAudit(tx, {
          organizationId: ORG,
          userId: ADMIN,
          action: 'member.import',
          resourceType: 'organization_members',
          resourceId: memberId,
          details: { source: 'controlled-csv', bound: outcome.bound },
        })
        return outcome
      })
      expect(result).toMatchObject({ inserted: 0, bound: 1, conflicts: [] })
      expect(
        (
          await operator.query(
            'SELECT user_id,external_member_id,external_member_source,role,status FROM organization_members WHERE id=$1',
            [memberId],
          )
        ).rows,
      ).toEqual([
        {
          user_id: person,
          external_member_id: '0000123',
          external_member_source: 'controlled-csv',
          role: 'member',
          status: 'active',
        },
      ])
      expect(
        (
          await operator.query(
            'SELECT role,is_active FROM user_management.organization_users WHERE user_id=$1 AND organization_id=$2',
            [person, ORG],
          )
        ).rows,
      ).toEqual([{ role: 'member', is_active: true }])
    })
  },
)
