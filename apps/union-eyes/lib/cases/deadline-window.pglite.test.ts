import { beforeAll, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { RLSTx } from '@/lib/db/with-rls-context'

const state = vi.hoisted(() => ({ decisions: new Map<string, 'internal' | 'member_visible'>(), asked: [] as string[] }))
vi.mock('@/lib/authority/store/route-adapter', () => ({
  decideCase: async (_tx: unknown, request: { userId: string; caseId: string; action: string }) => {
    state.asked.push(`${request.caseId}:${request.action}`)
    const visibility = state.decisions.get(`${request.userId}:${request.caseId}`)
    return visibility ? { effect: 'allow', scope: { visibility } } : { effect: 'deny' }
  },
}))
import { listAuthorizedDeadlineWindow } from './deadline-window'
import { MEMBER_VISIBLE_DEADLINE_TYPE } from './case-deadline-contract'

const org = '11111111-1111-4111-8111-111111111111', foreign = '22222222-2222-4222-8222-222222222222'
const caseA = '33333333-3333-4333-8333-333333333333', caseB = '44444444-4444-4444-8444-444444444444'
let pg: PGlite
const dialect = new PgDialect()
const tx = { execute: async (query: Parameters<PgDialect['sqlToQuery']>[0]) => { const q = dialect.sqlToQuery(query); return (await pg.query(q.sql, q.params)).rows } } as unknown as RLSTx
const page = { page: 1, limit: 50, offset: 0 }

beforeAll(async () => {
  pg = new PGlite()
  await pg.exec(`CREATE TABLE claim_deadlines(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, claim_id uuid NOT NULL,
    deadline_name text NOT NULL, deadline_type text NOT NULL, due_date timestamptz NOT NULL, priority text, status text NOT NULL)`)
  const row = (o: string, c: string, name: string, type: string, due: string, status = 'pending') =>
    pg.query(`INSERT INTO claim_deadlines(organization_id,claim_id,deadline_name,deadline_type,due_date,status) VALUES($1,$2,$3,$4,now() + $5::interval,$6)`, [o, c, name, type, due, status])
  await row(org, caseA, 'A internal soon', 'procedural:step', '2 days')
  await row(org, caseA, 'A member-visible soon', MEMBER_VISIBLE_DEADLINE_TYPE, '3 days')
  await row(org, caseB, 'B soon', 'procedural:step', '1 day')
  await row(org, caseA, 'A overdue', 'procedural:step', '-2 days')
  await row(org, caseA, 'A far', 'procedural:step', '60 days')
  await row(org, caseA, 'A done', 'procedural:step', '1 day', 'completed')
  await row(foreign, caseA, 'Other organization', 'procedural:step', '1 day')
})

describe('organization deadline window, decided on each deadline\'s case', () => {
  it('lists only the cases the caller may read, soonest first, within the window', async () => {
    state.decisions = new Map([['steward:' + caseA, 'internal']])
    state.asked = []
    const answer = await listAuthorizedDeadlineWindow(tx, { organizationId: org, userId: 'steward' }, 'upcoming', page)
    expect(answer.data.map((row) => row.deadlineName)).toEqual(['A internal soon', 'A member-visible soon'])
    expect(answer.pagination).toEqual({ page: 1, limit: 50, total: 2, totalPages: 1 })
    expect(state.asked.sort()).toEqual([`${caseA}:case:read`, `${caseB}:case:read`])
  })

  it('shows a member-visible decision only the member-visible deadline type', async () => {
    state.decisions = new Map([['member:' + caseA, 'member_visible']])
    const answer = await listAuthorizedDeadlineWindow(tx, { organizationId: org, userId: 'member' }, 'upcoming', page)
    expect(answer.data.map((row) => row.deadlineName)).toEqual(['A member-visible soon'])
  })

  it('refuses everything without a case relationship and never reaches another organization', async () => {
    state.decisions = new Map()
    expect((await listAuthorizedDeadlineWindow(tx, { organizationId: org, userId: 'outsider' }, 'upcoming', page)).data).toEqual([])
    state.decisions = new Map([['steward:' + caseA, 'internal']])
    expect((await listAuthorizedDeadlineWindow(tx, { organizationId: foreign, userId: 'steward' }, 'overdue', page)).data).toEqual([])
  })

  it('reads the overdue window from the same authority', async () => {
    state.decisions = new Map([['steward:' + caseA, 'internal'], ['steward:' + caseB, 'internal']])
    const answer = await listAuthorizedDeadlineWindow(tx, { organizationId: org, userId: 'steward' }, 'overdue', page)
    expect(answer.data.map((row) => row.deadlineName)).toEqual(['A overdue'])
  })
})
