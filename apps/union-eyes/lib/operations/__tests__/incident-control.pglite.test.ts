import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { RLSTx } from '@/lib/db/with-rls-context'
const state = vi.hoisted(() => ({
  failAudit: false,
  roles: new Map<string, string>(),
  audit: vi.fn(),
}))
vi.mock('@/lib/authority/store/live-membership-role', () => ({
  liveMembershipRoleIn: async (_tx: unknown, _org: string, userId: string) =>
    state.roles.get(userId) ?? null,
}))
vi.mock('@/lib/audit/atomic-audit', () => ({
  persistAtomicAudit: async (...args: unknown[]) => {
    if (state.failAudit) {
      state.failAudit = false
      throw new Error('forced audit failure')
    }
    state.audit(...args)
  },
}))
const service = await import('../incident-control')
const org = '11111111-1111-4111-8111-111111111111',
  actor = { organizationId: org, userId: 'admin-one' }
let pg: PGlite, db: ReturnType<typeof drizzle>
const run = <T>(work: (tx: RLSTx) => Promise<T>, userId = actor.userId) =>
  db.transaction(async (tx) => {
    await tx.execute(
      (await import('drizzle-orm')).sql`SELECT set_config('app.current_user_id',${userId},true)`,
    )
    return work(tx as unknown as RLSTx)
  })
const create = (kind: 'operational' | 'privacy' = 'operational', nonce = randomUUID()) =>
  run((tx) =>
    service.createOperationalIncident(tx, actor, {
      kind,
      clientRequestId: nonce,
      summary: 'Synthetic controlled incident',
      severity: 'high',
    }),
  )
beforeAll(async () => {
  pg = new PGlite()
  db = drizzle(pg)
  await pg.exec('CREATE ROLE ue_v2_owner; CREATE TABLE organizations(id uuid PRIMARY KEY);')
  await pg.query('INSERT INTO organizations VALUES ($1)', [org])
  const source = readFileSync(
    resolve(__dirname, '../../../db/migrations-platform/0109_operational_controls.sql'),
    'utf8',
  )
  const table = source.slice(
    source.indexOf('CREATE TABLE public.ue_operational_incidents'),
    source.indexOf('-- BEGIN OPERATIONAL_DIAGNOSTIC_AUTHORITY_PROGRAM'),
  )
  await pg.exec(table)
})
afterAll(async () => pg.close())
beforeEach(async () => {
  await pg.exec('TRUNCATE ue_operational_incidents')
  state.roles = new Map([
    ['admin-one', 'admin'],
    ['admin-two', 'admin'],
  ])
  state.failAudit = false
  state.audit.mockClear()
})
describe('actual incident service SQL and transition controls', () => {
  it('records ownership, replays identical create without a second effect, and rejects changed payload', async () => {
    const nonce = randomUUID(),
      first = await create('operational', nonce),
      again = await create('operational', nonce)
    expect(first.incident).toMatchObject({
      owner_user_id: actor.userId,
      status: 'open',
      version: 1,
      externalNotificationDispatched: false,
    })
    expect(again).toMatchObject({ duplicate: true, incident: { id: first.incident.id } })
    await expect(
      run((tx) =>
        service.createOperationalIncident(tx, actor, {
          kind: 'privacy',
          clientRequestId: nonce,
          summary: 'Different controlled incident',
          severity: 'high',
        }),
      ),
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(state.audit).toHaveBeenCalledTimes(1)
  })
  it('requires containment then remediation evidence before closure; retained closed records cannot change', async () => {
    const { incident } = await create(),
      id = incident.id
    await expect(
      run((tx) =>
        service.changeOperationalIncident(tx, actor, id, {
          action: 'close',
          expectedVersion: 1,
          evidence: 'A closure reference',
        }),
      ),
    ).rejects.toMatchObject({ code: 'invalid_transition' })
    await run((tx) =>
      service.changeOperationalIncident(tx, actor, id, {
        action: 'contain',
        expectedVersion: 1,
        evidence: 'Containment reference',
      }),
    )
    await run((tx) =>
      service.changeOperationalIncident(tx, actor, id, {
        action: 'remediate',
        expectedVersion: 2,
        evidence: 'Remediation verified locally',
      }),
    )
    const closed = await run((tx) =>
      service.changeOperationalIncident(tx, actor, id, {
        action: 'close',
        expectedVersion: 3,
        evidence: 'Final synthetic review',
      }),
    )
    expect(closed).toMatchObject({ status: 'closed', version: 4 })
    await expect(
      run((tx) =>
        service.changeOperationalIncident(tx, actor, id, {
          action: 'contain',
          expectedVersion: 4,
          evidence: 'Replayed containment',
        }),
      ),
    ).rejects.toMatchObject({ code: 'invalid_transition' })
  })
  it('refuses stale versions, inactive/foreign owner targets and non-owner transitions', async () => {
    const { incident } = await create(),
      id = incident.id
    await expect(
      run((tx) =>
        service.changeOperationalIncident(tx, actor, id, {
          action: 'assign',
          expectedVersion: 1,
          ownerUserId: 'foreign-person',
        }),
      ),
    ).rejects.toMatchObject({ code: 'owner_unavailable' })
    await run((tx) =>
      service.changeOperationalIncident(tx, actor, id, {
        action: 'assign',
        expectedVersion: 1,
        ownerUserId: 'admin-two',
      }),
    )
    await expect(
      run((tx) =>
        service.changeOperationalIncident(tx, actor, id, {
          action: 'contain',
          expectedVersion: 1,
          evidence: 'Synthetic evidence reference',
        }),
      ),
    ).rejects.toMatchObject({ code: 'conflict' })
    await expect(
      run((tx) =>
        service.changeOperationalIncident(tx, actor, id, {
          action: 'contain',
          expectedVersion: 2,
          evidence: 'Synthetic evidence reference',
        }),
      ),
    ).rejects.toMatchObject({ code: 'forbidden' })
  })
  it('never closes required/undetermined privacy notices; manual non-required decision is retained with applicable-law basis', async () => {
    const { incident } = await create('privacy'),
      id = incident.id
    await run((tx) =>
      service.changeOperationalIncident(tx, actor, id, {
        action: 'contain',
        expectedVersion: 1,
        evidence: 'Privacy containment reference',
      }),
    )
    await run((tx) =>
      service.changeOperationalIncident(tx, actor, id, {
        action: 'remediate',
        expectedVersion: 2,
        evidence: 'Privacy remediation reference',
      }),
    )
    await expect(
      run((tx) =>
        service.changeOperationalIncident(tx, actor, id, {
          action: 'close',
          expectedVersion: 3,
          evidence: 'Attempt premature closure',
        }),
      ),
    ).rejects.toMatchObject({ code: 'privacy_review_required' })
    await run((tx) =>
      service.changeOperationalIncident(tx, actor, id, {
        action: 'review_privacy',
        expectedVersion: 3,
        decision: 'notification_required',
        applicableLaw: 'Human supplied review basis',
        evidence: 'Controlled review reference',
      }),
    )
    await expect(
      run((tx) =>
        service.changeOperationalIncident(tx, actor, id, {
          action: 'close',
          expectedVersion: 4,
          evidence: 'Notice not dispatched here',
        }),
      ),
    ).rejects.toMatchObject({ code: 'privacy_review_required' })
    await run((tx) =>
      service.changeOperationalIncident(tx, actor, id, {
        action: 'review_privacy',
        expectedVersion: 4,
        decision: 'notification_not_required',
        applicableLaw: 'Corrected human review basis',
        evidence: 'Corrected review reference',
      }),
    )
    expect(
      await run((tx) =>
        service.changeOperationalIncident(tx, actor, id, {
          action: 'close',
          expectedVersion: 5,
          evidence: 'Human review retained',
        }),
      ),
    ).toMatchObject({
      status: 'closed',
      externalNotificationDispatched: false,
      legalDeadlineCalculated: false,
    })
  })
  it('denies customer platform titles as actors or incident owners even when canonical profile eligibility would pass a numeric floor', async () => {
    const { incident } = await create()
    for (const role of ['system_admin', 'platform_lead']) {
      state.roles.set('non-customer-title', role)
      await expect(
        run(
          (tx) => service.listOperationalIncidents(tx, { ...actor, userId: 'non-customer-title' }),
          'non-customer-title',
        ),
      ).rejects.toMatchObject({ code: 'forbidden' })
      await expect(
        run((tx) =>
          service.changeOperationalIncident(tx, actor, incident.id, {
            action: 'assign',
            expectedVersion: 1,
            ownerUserId: 'non-customer-title',
          }),
        ),
      ).rejects.toMatchObject({ code: 'owner_unavailable' })
    }
  })
  it('permits the canonical platform executive to own platform operations without inventing an independent reviewer', async () => {
    state.roles.set(actor.userId, 'executive')
    await expect(run((tx) => service.listOperationalIncidents(tx, actor))).rejects.toMatchObject({
      code: 'forbidden',
    })
    expect(
      await run((tx) =>
        service.listOperationalIncidents(tx, {
          ...actor,
          organizationId: '00000000-0000-0000-0000-000000000000',
        }),
      ),
    ).toEqual([])
  })
  it('rolls back creation and transition when mandatory audit fails', async () => {
    state.failAudit = true
    await expect(create()).rejects.toThrow('forced audit failure')
    expect((await pg.query('SELECT * FROM ue_operational_incidents')).rows).toHaveLength(0)
    const { incident } = await create()
    state.failAudit = true
    await expect(
      run((tx) =>
        service.changeOperationalIncident(tx, actor, incident.id, {
          action: 'contain',
          expectedVersion: 1,
          evidence: 'Synthetic containment reference',
        }),
      ),
    ).rejects.toThrow('forced audit failure')
    expect((await pg.query('SELECT status,version FROM ue_operational_incidents')).rows).toEqual([
      { status: 'open', version: 1 },
    ])
  })
  it('rejects forged actor binding and revoked administrator membership; database constraints reject null remediation and privacy closure', async () => {
    await expect(
      run((tx) => service.listOperationalIncidents(tx, actor), 'another-user'),
    ).rejects.toMatchObject({ code: 'forbidden' })
    state.roles.delete(actor.userId)
    await expect(create()).rejects.toMatchObject({ code: 'forbidden' })
    state.roles.set(actor.userId, 'admin')
    const { incident } = await create('privacy')
    await expect(
      pg.query("UPDATE ue_operational_incidents SET status='remediated' WHERE id=$1", [
        incident.id,
      ]),
    ).rejects.toBeTruthy()
    await expect(
      pg.query(
        "UPDATE ue_operational_incidents SET status='closed',remediation_evidence='Synthetic evidence' WHERE id=$1",
        [incident.id],
      ),
    ).rejects.toBeTruthy()
  })
})
