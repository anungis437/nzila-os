import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// DEF-0B4-OHS-FILINGS-NO-CASE-AUTHORITY, DEF-0B5-OHS-WITHDRAWAL-REFUSAL-NO-CASE-AUTHORITY: a steward role is the floor, not the authority over a
// member's CNESST filing, preventive withdrawal or right-of-refusal record; the member a new record names must be a live member of the caller's
// organization; and a withdrawal or refusal carries the roster name, not a name taken from the body.
const roster = vi.hoisted(() => ({ rows: [] as Array<{ name: string }>, where: [] as unknown[] }))
vi.mock('@/db/db', () => {
  const chain = {
    select: () => chain,
    from: () => chain,
    where: (condition: unknown) => {
      roster.where.push(condition)
      return chain
    },
    limit: async () => roster.rows,
  }
  return { db: chain }
})

const captured = vi.hoisted(() => ({ opts: [] as Array<Record<string, unknown>> }))
vi.mock('@/lib/api/crud-factory', () => ({
  crudRoutes: (opts: Record<string, unknown>) => {
    captured.opts.push(opts)
    return opts.itemRoute ? { GET: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() } : { GET: vi.fn(), POST: vi.fn() }
  },
}))

import {
  assertLiveMemberOfOrganization,
  beforeFilingCreate,
  beforeMemberRecordCreate,
  memberRecordReadable,
  memberRecordWritable,
} from '@/lib/cnesst/member-record-authority'
import { ApiError, ErrorCode } from '@/lib/api/errors'

const ORG = '11111111-1111-4111-8111-111111111111'
const OTHER_ORG = '22222222-2222-4222-8222-222222222222'
const AUTHOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const REP = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const MEMBER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const STEWARD = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'

const rejection = async (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error as InstanceType<typeof ApiError>)

describe('who reads and changes a member\'s CNESST record', () => {
  const filing = { organizationId: ORG, createdBy: AUTHOR, unionRepId: REP, memberId: MEMBER }
  const withdrawal = { organizationId: ORG, createdBy: AUTHOR, memberId: MEMBER }

  it('admits the author, the representative a filing names and the member it concerns, and no other steward of the organization', async () => {
    for (const userId of [AUTHOR, REP, MEMBER]) expect(await memberRecordReadable(filing, { userId, organizationId: ORG }), userId).toBe(true)
    expect(await memberRecordReadable(filing, { userId: STEWARD, organizationId: ORG })).toBe(false)
    expect(await memberRecordReadable(withdrawal, { userId: REP, organizationId: ORG })).toBe(false)
  })

  it('admits nobody to a row that names no holder, or to a row of another organization', async () => {
    const unattributed = { organizationId: ORG, createdBy: null, memberId: MEMBER }
    expect(await memberRecordReadable(unattributed, { userId: AUTHOR, organizationId: ORG })).toBe(false)
    expect(await memberRecordReadable(unattributed, { userId: STEWARD, organizationId: ORG })).toBe(false)
    expect(await memberRecordReadable(filing, { userId: AUTHOR, organizationId: OTHER_ORG })).toBe(false)
    expect(await memberRecordReadable(filing, { userId: AUTHOR, organizationId: null })).toBe(false)
  })

  it('lets only the holder change the record; the member it concerns and any other steward are answered as for a missing record', async () => {
    expect(await memberRecordWritable(filing, { userId: AUTHOR, organizationId: ORG })).toEqual({ ok: true })
    expect(await memberRecordWritable(filing, { userId: REP, organizationId: ORG })).toEqual({ ok: true })
    for (const userId of [MEMBER, STEWARD, null]) {
      const error = await rejection(memberRecordWritable(filing, { userId, organizationId: ORG }))
      expect(error?.code, String(userId)).toBe(ErrorCode.NOT_FOUND)
    }
    expect((await rejection(memberRecordWritable(filing, { userId: AUTHOR, organizationId: OTHER_ORG })))?.code).toBe(ErrorCode.NOT_FOUND)
    expect((await rejection(memberRecordWritable({ ...withdrawal, createdBy: null }, { userId: AUTHOR, organizationId: ORG })))?.code).toBe(ErrorCode.NOT_FOUND)
  })
})

describe('the member a new record names', () => {
  beforeEach(() => {
    roster.rows = []
    roster.where = []
  })

  it('must be a live member of the caller\'s organization: an unknown id is not found and a malformed one is a client error', async () => {
    expect((await rejection(assertLiveMemberOfOrganization(MEMBER, ORG)))?.code).toBe(ErrorCode.NOT_FOUND)
    for (const bad of ['not-a-uuid', 42, undefined, null]) {
      expect((await rejection(assertLiveMemberOfOrganization(bad, ORG)))?.code, String(bad)).toBe(ErrorCode.VALIDATION_ERROR)
    }
    expect((await rejection(assertLiveMemberOfOrganization(MEMBER, null)))?.code).toBe(ErrorCode.FORBIDDEN)
  })

  it('stores the roster name on a withdrawal or refusal, whatever the body carried', async () => {
    roster.rows = [{ name: 'Roster Name' }]
    expect(await beforeMemberRecordCreate({ memberId: MEMBER, memberName: 'Invented' }, { organizationId: ORG })).toMatchObject({ memberId: MEMBER, memberName: 'Roster Name' })
    roster.rows = []
    expect((await rejection(beforeMemberRecordCreate({ memberId: MEMBER }, { organizationId: ORG })))?.code).toBe(ErrorCode.NOT_FOUND)
  })

  it('checks the member a filing names, and lets a filing that concerns no single member through', async () => {
    expect((await rejection(beforeFilingCreate({ memberId: MEMBER }, { organizationId: ORG })))?.code).toBe(ErrorCode.NOT_FOUND)
    roster.where = []
    expect(await beforeFilingCreate({ title: 'Dangerous conditions' }, { organizationId: ORG })).toEqual({ title: 'Dangerous conditions' })
    expect(roster.where).toHaveLength(0)
  })

  it('checks the active, undeleted membership in this organization', () => {
    const source = readFileSync(join(process.cwd(), 'lib/cnesst/member-record-authority.ts'), 'utf8')
    for (const term of ['eq(organizationMembers.organizationId, organizationId)', 'eq(organizationMembers.userId, memberId)', "eq(organizationMembers.status, 'active')", 'isNull(organizationMembers.deletedAt)']) {
      expect(source).toContain(term)
    }
  })
})

describe('the CNESST routes use the record authority', () => {
  beforeEach(() => {
    captured.opts = []
  })

  it('filings: listed and read only by a holder or the member, changed only by a holder, and the named member is checked', async () => {
    await import('@/app/api/cnesst/filings/route')
    await import('@/app/api/cnesst/filings/[id]/route')
    const [collection, item] = captured.opts
    expect(collection.rowReadAuthority).toBe(memberRecordReadable)
    expect(collection.beforeCreate).toBe(beforeFilingCreate)
    expect(item.rowReadAuthority).toBe(memberRecordReadable)
    expect(item.lockedAuthCheck).toBe(memberRecordWritable)
    for (const field of ['incidentId', 'unionRepId', 'status', 'outcome', 'compensationAwarded']) {
      expect(collection.writableFields as string[]).not.toContain(field)
      expect(item.writableFields as string[]).not.toContain(field)
    }
  })

  it('withdrawals and refusals: the same authority, the member checked and their name taken from the roster', async () => {
    await import('@/app/api/cnesst/preventive-withdrawals/route')
    await import('@/app/api/cnesst/preventive-withdrawals/[id]/route')
    await import('@/app/api/cnesst/right-of-refusal/route')
    await import('@/app/api/cnesst/right-of-refusal/[id]/route')
    const [withdrawals, withdrawal, refusals, refusal] = captured.opts
    for (const collection of [withdrawals, refusals]) {
      expect(collection.rowReadAuthority).toBe(memberRecordReadable)
      expect(collection.beforeCreate).toBe(beforeMemberRecordCreate)
      expect(collection.writableFields as string[]).toContain('memberId')
      for (const field of ['memberName', 'cneesstFilingId', 'outcome', 'status', 'cneesstIrrWeeklyAmount']) expect(collection.writableFields as string[]).not.toContain(field)
    }
    for (const item of [withdrawal, refusal]) {
      expect(item.rowReadAuthority).toBe(memberRecordReadable)
      expect(item.lockedAuthCheck).toBe(memberRecordWritable)
      for (const field of ['memberId', 'memberName', 'cneesstFilingId', 'outcome', 'status']) expect(item.writableFields as string[]).not.toContain(field)
    }
  })
})

describe('platform 0082_w2d_ohs_record_author on PGlite', () => {
  const dir = join(process.cwd(), 'db/migrations-platform')
  const run = async (pg: PGlite, file: string) => {
    for (const sql of readFileSync(join(dir, file), 'utf8').split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean)) await pg.exec(sql)
  }
  const FORWARD = '0082_w2d_ohs_record_author.sql'
  const ROLLBACK = '0082_w2d_ohs_record_author.rollback.sql'
  const columns = async (pg: PGlite) =>
    (await pg.query<{ table_name: string; data_type: string; is_nullable: string }>(
      `SELECT table_name, data_type, is_nullable FROM information_schema.columns WHERE column_name = 'created_by' ORDER BY table_name`,
    )).rows

  const fresh = async () => {
    const pg = new PGlite()
    await pg.exec(`
      CREATE TABLE preventive_withdrawals (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
      CREATE TABLE right_of_refusal_events (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
      INSERT INTO preventive_withdrawals (organization_id) VALUES (gen_random_uuid());
    `)
    return pg
  }

  it('adds a nullable text created_by to both relations, invents no author for an existing row, and is idempotent', async () => {
    const pg = await fresh()
    await run(pg, FORWARD)
    await run(pg, FORWARD)
    expect(await columns(pg)).toEqual(['preventive_withdrawals', 'right_of_refusal_events'].map((table_name) => ({ table_name, data_type: 'text', is_nullable: 'YES' })))
    expect((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM preventive_withdrawals WHERE created_by IS NULL`)).rows[0].n).toBe(1)
    await pg.close()
  })

  it('fails closed on an absent relation or a created_by of another type', async () => {
    const pg = await fresh()
    await pg.exec(`DROP TABLE right_of_refusal_events`)
    await expect(run(pg, FORWARD)).rejects.toThrow(/right_of_refusal_events does not exist/)
    await pg.exec(`CREATE TABLE right_of_refusal_events (id uuid primary key, created_by uuid)`)
    await expect(run(pg, FORWARD)).rejects.toThrow(/is uuid, not text/)
    await pg.close()
  })

  it('the rollback refuses while an author is recorded, and otherwise removes exactly what it added', async () => {
    const pg = await fresh()
    await pg.exec(`ALTER TABLE right_of_refusal_events ADD COLUMN created_by text`)
    await run(pg, FORWARD)
    await pg.exec(`UPDATE preventive_withdrawals SET created_by = 'someone'`)
    await expect(run(pg, ROLLBACK)).rejects.toThrow(/holds an author/)
    await pg.exec(`UPDATE preventive_withdrawals SET created_by = NULL`)
    await run(pg, ROLLBACK)
    expect((await columns(pg)).map((c) => c.table_name)).toEqual(['right_of_refusal_events'])
    await pg.close()
  })
})
