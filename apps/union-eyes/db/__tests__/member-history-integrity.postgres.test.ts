/** Real canonical PostgreSQL upgrade and business-session proof, not a lifecycle/transfer or deployed acceptance claim. */
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { sql } from 'drizzle-orm'
import { beforeAll, afterAll, describe, it, expect } from 'vitest'
import { serializeRawDates } from '@/db/driver-dates'
import {
  installNativeBusinessContext,
  nativeActionUrl,
  withNativeCanonicalActor,
} from '../../scripts/runtime/native-canonical-fixture'
import { seedDeclaredCanonicalActor } from './native-declared-actor'
import {
  correctMemberHistory,
  readMemberHistory,
  recordMemberHistory,
} from '@/lib/membership/history-integrity'
import type { RLSTx } from '@/lib/db/with-rls-context'

const DATABASE_URL = process.env.UE_AUTHORITY_COMBINED_URL
const ORG = randomUUID(),
  OTHER = randomUUID(),
  ADMIN = 'history-admin:' + randomUUID(),
  MEMBER = 'history-member:' + randomUUID(),
  STEWARD = 'history-steward:' + randomUUID()
const UUID_MEMBER = randomUUID(),
  LEGACY = randomUUID()
const date = new Date('2026-01-01T10:00:00Z')
const causes = (error: unknown) => {
  const out: string[] = []
  for (
    let e = error as { message?: string; code?: string; cause?: unknown } | null, n = 0;
    e && n < 8;
    n++, e = e.cause as typeof e
  )
    out.push(String(e.message) + ' ' + String(e.code))
  return out.join('\n')
}

describe.skipIf(!DATABASE_URL)('immutable member history across all database ingress', () => {
  let currentSchema = false
  let operator: pg.Client, client: ReturnType<typeof postgres>, db: ReturnType<typeof drizzle>
  const ctx = (memberUserId = MEMBER, actorUserId = ADMIN, organizationId = ORG) => ({
    organizationId,
    actorUserId,
    memberUserId,
  })
  const run = <T>(actor: string, org: string, work: (tx: RLSTx) => Promise<T>) =>
    withNativeCanonicalActor(actor, org, (binding) =>
      db.transaction(async (tx) => {
        await tx.execute(sql.raw('SET LOCAL ROLE union_eyes_runtime'))
        await installNativeBusinessContext((statement) => tx.execute(statement), binding)
        return work(tx as unknown as RLSTx)
      }),
    )
  const record = (
    member = MEMBER,
    operationId = randomUUID(),
    title = 'Observed membership contact',
  ) =>
    run(ADMIN, ORG, (tx) =>
      recordMemberHistory(tx, { ...ctx(member), operationId, title, eventDate: date }),
    )
  beforeAll(async () => {
    operator = new pg.Client({ connectionString: DATABASE_URL })
    await operator.connect()
    client = postgres(nativeActionUrl('union_eyes_runtime'), { max: 6, onnotice: () => undefined })
    serializeRawDates(client)
    db = drizzle(client)
    for (const org of [ORG, OTHER]) {
      await operator.query(
        `INSERT INTO organizations(id,name,slug,organization_type,hierarchy_path,hierarchy_level,sectors,clc_affiliated,member_count,active_member_count,settings,features_enabled,status,created_at,updated_at,remittance_day)
        VALUES($1,'History fixture',$2,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`,
        [org, 'history-' + org],
      )
      await seedDeclaredCanonicalActor(operator, ADMIN, org, 'admin')
    }
    for (const [id, role] of [
      [MEMBER, 'member'],
      [UUID_MEMBER, 'member'],
      [STEWARD, 'steward'],
    ])
      await seedDeclaredCanonicalActor(operator, id, ORG, role)
    currentSchema = (
      await operator.query(`SELECT EXISTS(SELECT FROM information_schema.columns
      WHERE table_schema='public' AND table_name='member_history_events' AND column_name='identity_state') AS installed`)
    ).rows[0].installed
    if (!currentSchema) {
      await operator.query(
        `INSERT INTO member_history_events(id,user_id,organization_id,event_type,event_category,event_date,event_title,is_public,visible_to_member,created_at,updated_at)
        VALUES($1,$2,$3,'status_change','membership',$4,'Legacy observation',false,true,now(),now())`,
        [LEGACY, UUID_MEMBER, ORG, date],
      )
      await operator.query(
        readFileSync(
          new URL('../migrations-platform/0103_member_history_integrity.sql', import.meta.url),
          'utf8',
        ),
      )
      await operator.query(
        readFileSync(
          new URL(
            '../migrations-cache/0077_member_history_integrity_rls_closure.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      )
    }
    console.info(
      `Member history native mode: ${currentSchema ? 'current installation; legacy admission refusal' : 'historical upgrade; legacy preservation'}`,
    )
  }, 120000)
  afterAll(async () => {
    await client?.end({ timeout: 5 })
    await operator?.end()
  })

  it('never converts an unresolved legacy identity into canonical authority', async () => {
    if (currentSchema) {
      await expect(
        operator.query(
          `INSERT INTO member_history_events(id,user_id,organization_id,event_type,event_category,event_date,event_title,is_public,visible_to_member,created_at,updated_at)
        VALUES($1,$2,$3,'status_change','membership',$4,'Unverified legacy admission',false,true,now(),now())`,
          [LEGACY, UUID_MEMBER, ORG, date],
        ),
        // An omitted identity takes the model's fail-safe default (legacy_unresolved) and is refused as unresolved.
      ).rejects.toThrow(/MEMBER_HISTORY_LEGACY_IDENTITY_UNRESOLVED/)
      expect((await operator.query(`SELECT pg_get_expr(d.adbin,d.adrelid) AS expression FROM pg_attribute a
        LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
        WHERE a.attrelid='public.member_history_events'::regclass AND a.attname='identity_state' AND NOT a.attisdropped`)).rows[0].expression)
        .toMatch(/^'legacy_unresolved'/)
      await expect(
        operator.query(
          `INSERT INTO member_history_events(id,user_id,organization_id,identity_state,event_type,event_category,event_date,event_title,is_public,visible_to_member,created_at,updated_at)
        VALUES($1,$2,$3,'legacy_unresolved','status_change','membership',$4,'Explicit unresolved legacy admission',false,true,now(),now())`,
          [LEGACY, UUID_MEMBER, ORG, date],
        ),
      ).rejects.toThrow(/MEMBER_HISTORY_LEGACY_IDENTITY_UNRESOLVED/)
      expect((await operator.query('SELECT count(*)::int AS count FROM member_history_events WHERE id=$1',[LEGACY])).rows).toEqual([{count:0}])
    } else
      expect(
        (
          await operator.query(
            'SELECT user_id,identity_state,event_title FROM member_history_events WHERE id=$1',
            [LEGACY],
          )
        ).rows,
      ).toEqual([
        {
          user_id: UUID_MEMBER,
          identity_state: 'legacy_unresolved',
          event_title: 'Legacy observation',
        },
      ])
    expect(
      (
        await run(UUID_MEMBER, ORG, (tx) =>
          readMemberHistory(tx, { ...ctx(UUID_MEMBER, UUID_MEMBER), limit: 10 }),
        )
      ).events,
    ).toEqual([])
    await expect(
      run(ADMIN, ORG, (tx) =>
        correctMemberHistory(tx, {
          ...ctx(UUID_MEMBER),
          operationId: randomUUID(),
          eventId: LEGACY,
          reason: 'Guessing is forbidden',
        }),
      ),
    ).rejects.toMatchObject({ status: 404 })
  })
  it('supports a verified non-UUID principal, idempotent retry and conflicting operation refusal', async () => {
    const operationId = randomUUID()
    const first = await record(MEMBER, operationId)
    const again = await record(MEMBER, operationId)
    expect(first.repeated).toBe(false)
    expect(again).toMatchObject({ event: { id: first.event.id }, repeated: true })
    await expect(record(MEMBER, operationId, 'A different command')).rejects.toMatchObject({
      status: 409,
    })
    const read = await run(MEMBER, ORG, (tx) =>
      readMemberHistory(tx, { ...ctx(MEMBER, MEMBER), limit: 100 }),
    )
    expect(read.events.map((e) => e.id)).toContain(first.event.id)
    expect(
      (
        await operator.query(
          'SELECT count(*)::int n FROM audit_logs WHERE action=$1 AND resource_id=$2',
          ['member.history_event.record', first.event.id],
        )
      ).rows[0].n,
    ).toBe(1)
  })
  it('paginates distinct PostgreSQL microseconds without losing or repeating same-millisecond records', async () => {
    const stamps = [
      '2026-02-01T00:00:00.123999Z',
      '2026-02-01T00:00:00.123456Z',
      '2026-02-01T00:00:00.123001Z',
    ]
    await run(ADMIN, ORG, (tx) =>
      recordMemberHistory(tx, {
        ...ctx(),
        operationId: randomUUID(),
        title: 'Older page anchor',
        eventDate: '2026-01-31T00:00:00Z',
      }),
    )
    const recorded: Awaited<ReturnType<typeof recordMemberHistory>>[] = []
    for (const eventDate of stamps)
      recorded.push(
        await run(ADMIN, ORG, (tx) =>
          recordMemberHistory(tx, {
            ...ctx(),
            operationId: randomUUID(),
            title: 'Precision page',
            eventDate,
          }),
        ),
      )
    let before: { date: string; id: string } | undefined
    for (let i = 0; i < stamps.length; i++) {
      const page = await run(MEMBER, ORG, (tx) =>
        readMemberHistory(tx, { ...ctx(MEMBER, MEMBER), limit: 1, before }),
      )
      expect(page.events.map((e) => e.id)).toEqual([recorded[i].event.id])
      expect(page.events[0].eventDate).toBe(stamps[i])
      expect(page.nextCursor).toEqual({ date: stamps[i], id: recorded[i].event.id })
      before = page.nextCursor!
    }
  })
  it('retains the original full timestamp in audited corrections and identical correction retries', async () => {
    const first = await run(ADMIN, ORG, (tx) =>
      recordMemberHistory(tx, {
        ...ctx(),
        operationId: randomUUID(),
        title: 'Microsecond observation',
        eventDate: '2026-03-01T05:30:00.654321+05:30',
      }),
    )
    const input = {
      ...ctx(),
      operationId: randomUUID(),
      eventId: first.event.id,
      reason: 'Correct wording',
      title: 'Corrected precise observation',
    }
    const corrected = await run(ADMIN, ORG, (tx) => correctMemberHistory(tx, input))
    expect(first.event.eventDate).toBe('2026-03-01T00:00:00.654321Z')
    expect(corrected.event.eventDate).toBe(first.event.eventDate)
    expect((await run(ADMIN, ORG, (tx) => correctMemberHistory(tx, input))).repeated).toBe(true)
    expect(
      (
        await operator.query(
          `SELECT count(DISTINCT event_date)::int n FROM member_history_events WHERE id=ANY($1::uuid[])`,
          [[first.event.id, corrected.event.id]],
        )
      ).rows[0].n,
    ).toBe(1)
  })
  it('distinguishes conflicting microsecond commands but accepts equivalent timezone retries', async () => {
    const input = {
      ...ctx(),
      operationId: randomUUID(),
      title: 'Precise command',
      eventDate: '2026-04-01T00:00:00.000001Z',
    }
    await run(ADMIN, ORG, (tx) => recordMemberHistory(tx, input))
    expect(
      (
        await run(ADMIN, ORG, (tx) =>
          recordMemberHistory(tx, { ...input, eventDate: '2026-04-01T05:30:00.000001+05:30' }),
        )
      ).repeated,
    ).toBe(true)
    await expect(
      run(ADMIN, ORG, (tx) =>
        recordMemberHistory(tx, { ...input, eventDate: '2026-04-01T00:00:00.000002Z' }),
      ),
    ).rejects.toMatchObject({ status: 409 })
  })
  it('appends visibility corrections, preserves original content and permits deterministic correction readback', async () => {
    const first = await record()
    const operationId = randomUUID()
    const correction = {
      ...ctx(),
      operationId,
      eventId: first.event.id,
      reason: 'Restrict visibility',
      visibleToMember: false,
      title: 'Corrected observation',
    }
    const hidden = await run(ADMIN, ORG, (tx) => correctMemberHistory(tx, correction))
    expect((await run(ADMIN, ORG, (tx) => correctMemberHistory(tx, correction))).repeated).toBe(
      true,
    )
    const own = await run(MEMBER, ORG, (tx) =>
      readMemberHistory(tx, { ...ctx(MEMBER, MEMBER), limit: 100 }),
    )
    expect(own.events.map((e) => e.id)).not.toContain(first.event.id)
    expect(own.events.map((e) => e.id)).not.toContain(hidden.event.id)
    const history = await run(ADMIN, ORG, (tx) =>
      readMemberHistory(tx, { ...ctx(), limit: 100, includeSuperseded: true }),
    )
    expect(history.events.find((e) => e.id === first.event.id)?.eventTitle).toBe(
      'Observed membership contact',
    )
    expect(history.events.find((e) => e.id === hidden.event.id)?.eventTitle).toBe(
      'Corrected observation',
    )
    const restored = await run(ADMIN, ORG, (tx) =>
      correctMemberHistory(tx, {
        ...ctx(),
        operationId: randomUUID(),
        eventId: hidden.event.id,
        reason: 'Member may view corrected note',
        visibleToMember: true,
      }),
    )
    const visible = await run(MEMBER, ORG, (tx) =>
      readMemberHistory(tx, { ...ctx(MEMBER, MEMBER), limit: 100 }),
    )
    expect(visible.events.map((e) => e.id)).toContain(restored.event.id)
    expect(visible.events.map((e) => e.id)).not.toContain(first.event.id)
    await expect(
      run(ADMIN, ORG, (tx) =>
        correctMemberHistory(tx, {
          ...ctx(),
          operationId: randomUUID(),
          eventId: first.event.id,
          reason: 'Stale correction',
        }),
      ),
    ).rejects.toMatchObject({ status: 409 })
  })
  it('serializes competing corrections with exactly one successor', async () => {
    const first = await record()
    const results = await Promise.allSettled(
      [1, 2].map((n) =>
        run(ADMIN, ORG, (tx) =>
          correctMemberHistory(tx, {
            ...ctx(),
            operationId: randomUUID(),
            eventId: first.event.id,
            reason: 'Concurrent correction ' + n,
            title: 'Correction ' + n,
          }),
        ),
      ),
    )
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1)
    expect(
      (
        await operator.query(
          'SELECT count(*)::int n FROM member_history_events WHERE supersedes_event_id=$1',
          [first.event.id],
        )
      ).rows[0].n,
    ).toBe(1)
  })
  it('refuses member/steward writes, another member history, missing canonical target and forged actor', async () => {
    for (const actor of [MEMBER, STEWARD]) {
      await expect(
        run(actor, ORG, (tx) =>
          recordMemberHistory(tx, {
            ...ctx(MEMBER, actor),
            operationId: randomUUID(),
            title: 'Forbidden',
            eventDate: date,
          }),
        ),
      ).rejects.toMatchObject({ status: 403 })
      if (actor === STEWARD)
        await expect(
          run(actor, ORG, (tx) => readMemberHistory(tx, { ...ctx(MEMBER, actor), limit: 10 })),
        ).rejects.toMatchObject({ status: 403 })
    }
    await expect(
      run(ADMIN, ORG, (tx) =>
        recordMemberHistory(tx, {
          ...ctx('unknown-principal'),
          operationId: randomUUID(),
          title: 'No identity',
          eventDate: date,
        }),
      ),
    ).rejects.toMatchObject({ status: 404 })
    await expect(
      run(MEMBER, ORG, (tx) =>
        recordMemberHistory(tx, {
          ...ctx(MEMBER, ADMIN),
          operationId: randomUUID(),
          title: 'Forged',
          eventDate: date,
        }),
      ),
    ).rejects.toThrow(/ACTOR_NOT_SESSION/)
    await expect(
      run(MEMBER, ORG, (tx) =>
        readMemberHistory(tx, { ...ctx(MEMBER, MEMBER), limit: 10, includeSuperseded: true }),
      ),
    ).rejects.toMatchObject({ status: 403 })
  })
  it('denies foreign tenancy and every UPDATE/DELETE path, retaining original rows', async () => {
    const first = await record()
    const foreign = await run(ADMIN, ORG, (tx) =>
      tx.execute(sql`INSERT INTO member_history_events(id,user_id,organization_id,identity_state,operation_id,event_type,event_category,event_date,event_title,actor_id,is_public,visible_to_member,created_at,created_by,updated_at)
      VALUES(gen_random_uuid(),${MEMBER},${OTHER}::uuid,'canonical',gen_random_uuid(),'membership_observation','membership',${date.toISOString()}::timestamptz,'Foreign',${ADMIN},false,true,now(),${ADMIN},now())`),
    ).then(
      () => null,
      (e) => e,
    )
    expect(causes(foreign)).toContain('42501')
    for (const statement of [
      `UPDATE member_history_events SET event_title='tamper' WHERE id='${first.event.id}'`,
      `DELETE FROM member_history_events WHERE id='${first.event.id}'`,
    ]) {
      const runtimeFailure = await run(ADMIN, ORG, (tx) => tx.execute(sql.raw(statement))).then(
        () => null,
        (e) => e,
      )
      expect(causes(runtimeFailure)).toContain('42501')
      await expect(operator.query(statement)).rejects.toThrow(/MEMBER_HISTORY_APPEND_ONLY/)
    }
    expect(
      (
        await operator.query('SELECT event_title FROM member_history_events WHERE id=$1', [
          first.event.id,
        ])
      ).rows[0].event_title,
    ).toBe('Observed membership contact')
    expect(
      (
        await operator.query(
          "SELECT has_table_privilege('union_eyes_runtime','member_history_events','UPDATE') u,has_table_privilege('union_eyes_runtime','member_history_events','DELETE') d,relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='member_history_events'::regclass",
        )
      ).rows[0],
    ).toEqual({ u: false, d: false, relrowsecurity: true, relforcerowsecurity: true })
  })
  it('rolls back a new event when mandatory audit fails', async () => {
    await operator.query(
      `CREATE FUNCTION public.history_audit_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='member.history_event.record' THEN RAISE EXCEPTION 'actual history audit fault'; END IF; RETURN NEW; END $$; CREATE TRIGGER history_audit_fault BEFORE INSERT ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.history_audit_fault()`,
    )
    const operationId = randomUUID()
    try {
      const failure = await record(MEMBER, operationId).then(
        () => null,
        (e) => e,
      )
      expect(causes(failure)).toContain('actual history audit fault')
      expect(
        (
          await operator.query(
            'SELECT count(*)::int n FROM member_history_events WHERE operation_id=$1',
            [operationId],
          )
        ).rows[0].n,
      ).toBe(0)
    } finally {
      await operator.query(
        'DROP TRIGGER history_audit_fault ON public.audit_logs; DROP FUNCTION public.history_audit_fault()',
      )
    }
  })
})
