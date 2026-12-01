/** Documentary mechanics on the owned native fixture; no account, office, dues or institution authority is inferred. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { recordMemberHistory, readMemberHistory, MemberHistoryError } from '../../lib/membership/history-integrity'
import { recordMemberFactIn } from '../../lib/membership/lifecycle/service'
import { requestMemberTransferIn } from '../../lib/membership/lifecycle/transfers'
import { openMemberIdentityReviewIn } from '../../lib/membership/lifecycle/identity-reviews'
import type { WorkflowRuntimeInput } from './runtime-workflow-fixtures'
import type { ColumnTableReport } from './runtime-column-security'
import type { RLSTx } from '../../lib/db/with-rls-context'
import type { SqlExecutor } from '../../lib/authority/store/executor'
import {
  openGuardedSessionHarness, readFixtureHistory, assertFixtureHistory, exactDenied, failureSummary,
  GUARDED_CASE_ACTOR_CLASSES, GUARDED_CASE_PARTIES, type GuardedCaseParty,
} from './runtime-guarded-case-fixtures'

export const MEMBER_RUNTIME_TABLES = [
  'member_history_events', 'ue_member_lifecycle_events',
  'ue_member_transfer_events', 'ue_member_identity_review_events',
] as const
export type MemberRuntimeTable = (typeof MEMBER_RUNTIME_TABLES)[number]
type Row = Record<string, unknown>
const HISTORY = [...MEMBER_RUNTIME_TABLES, 'audit_logs']
const q = (table: MemberRuntimeTable) => `public."${table}"`
const actorContext = (party: GuardedCaseParty) => ({
  organizationId: party.party.organizationId, actorUserId: party.party.classes[1].userId,
})

export interface MemberRuntimeQualification {
  qualifyTable(table: MemberRuntimeTable): Promise<ColumnTableReport>
  seedRows: Partial<Record<MemberRuntimeTable, [Row, Row]>>
  end(): Promise<void>
}

/** Independent required observations. Object-shaped markers alone never establish native execution. */
export function memberRuntimeReportComplete(report: ColumnTableReport): boolean {
  if(Object.hasOwn(report,'failure')||Object.hasOwn(report,'failedProof'))return false
  if (report.status !== 'PASS' || !MEMBER_RUNTIME_TABLES.some(table => table === report.table)) return false
  const names = [
    'PRIMARY_BEFORE_ORIGINAL_ESCALATION_VERIFIED', 'REAL_ADMIN_COMMAND_ROWS_AND_AUDIT_VERIFIED', 'ACTUAL_SUBJECT_ACCESS_VERIFIED',
    'SOURCE_COMMAND_AND_AUDIT_ROLLED_BACK', 'ORIGINAL_HISTORY_BYTES_PRESERVED',
    ...(report.table === 'member_history_events' ? ['HISTORY_SERVICE_SELF_ADMIN_AND_UNRELATED_READ_BOUNDARIES_VERIFIED', 'HISTORY_SERVICE_HIDDEN_EVENT_FILTER_VERIFIED'] : []),
    ...GUARDED_CASE_ACTOR_CLASSES.flatMap(actor => GUARDED_CASE_PARTIES.flatMap(party => [
      `${actor}:${party}:LIVE_SOURCE_READ_DECISION_VERIFIED`,
      `${actor}:${party}:FOREIGN_AND_ALL_MISSING_CONTEXTS_DENIED`,
      `${actor}:${party}:RAW_DELETION_DENIED_WITHOUT_RESIDUE`,
      `${actor}:${party}:RLS_BYPASS_AND_SYSTEM_ROLE_DENIED`,
    ])),
  ].map(name => `${report.table}:${name}`)
  return report.cases.length === names.length && names.every(name => report.cases.filter(value => value === name).length === 1)
}

export async function prepareMemberRuntimeFixtures(input: WorkflowRuntimeInput): Promise<MemberRuntimeQualification> {
  const parties = input.guarded.parties
  assert(parties && parties.length === 2, 'MEMBER_REAL_GUARDED_PARTIES_REQUIRED')
  assert(input.plan.authExecution, 'MEMBER_CANONICAL_AUTH_REQUIRED')
  const harness = openGuardedSessionHarness(input)
  const ids: [Partial<Record<MemberRuntimeTable, string>>, Partial<Record<MemberRuntimeTable, string>>] = [{}, {}]
  const seedRows: Partial<Record<MemberRuntimeTable, [Row, Row]>> = {}
  const directories: [string, string] = ['', '']
  const hiddenHistoryIds: [string, string] = ['', '']
  const destinations: [string, string] = [randomUUID(), randomUUID()]
  const effective = new Date(Date.now() - 86400000).toISOString()
  let prepared: Promise<void> | undefined
  let ended = false
  const history = () => readFixtureHistory(input.operator, HISTORY)
  const unchanged = (before: Awaited<ReturnType<typeof history>>) =>
    assertFixtureHistory(input.operator, HISTORY, before, 'MEMBER_ORIGINAL_HISTORY_CHANGED')
  const end = async () => { if (!ended) { ended = true; await harness.end() } }

  const command = async (table: MemberRuntimeTable, index: number, tx: RLSTx): Promise<string> => {
    const party = parties[index], actor = actorContext(party), operationId = randomUUID()
    if (table === 'member_history_events') {
      const result = await recordMemberHistory(tx, { ...actor, memberUserId: party.party.member.userId,
        operationId, title: 'Owned native documentary observation', eventDate: effective, visibleToMember: true })
      return result.event.id
    }
    if (table === 'ue_member_lifecycle_events') {
      const result = await recordMemberFactIn(tx, actor, directories[index], { operationId,
        facet: 'membership_card', value: 'recorded', expectedRevision: ids[index][table] ? 1 : 0,
        effectiveFrom: effective, effectiveUntil: null, reviewState: 'documented',
        evidenceRef: 'synthetic:owned-native-documentary-source', note: null })
      return result.event.id
    }
    if (table === 'ue_member_transfer_events') {
      const result = await requestMemberTransferIn(tx, actor, { operationId, memberId: directories[index],
        destinationOrganizationId: destinations[index], effectiveFrom: effective,
        evidenceRef: 'synthetic:owned-native-transfer-request',
        consentEvidenceRef: 'synthetic:owned-native-recorded-consent', note: null })
      return result.event.id
    }
    const result = await openMemberIdentityReviewIn(tx, actor, { operationId,
      sourceSystem: 'owned-native-review', externalMemberId: `native-${randomUUID()}`,
      candidateMemberIds: [directories[index]], evidenceRef: 'synthetic:owned-native-candidate-review', note: null })
    return result.event.id
  }
  const prepare = () => prepared ??= (async () => {
    for (const [index, party] of parties.entries()) {
      // Contact projection has already run through ensureOwnDirectoryProfile in the genuine subject session.
      const directory = (await input.operator.query<{ id: string; user_id: string; status: string }>(
        'SELECT id::text,user_id,status FROM organization_members WHERE organization_id=$1 AND user_id=$2 AND deleted_at IS NULL',
        [party.party.organizationId, party.party.member.userId])).rows
      assert.equal(directory.length, 1, 'MEMBER_SOURCE_DIRECTORY_REQUIRED')
      assert.equal(directory[0].status, 'active')
      assert.equal(directory[0].user_id, party.party.member.userId)
      directories[index] = directory[0].id
      // A destination handle is inert fixture metadata, not destination onboarding, controller authority or completed transfer.
      await input.operator.query(`INSERT INTO organizations(id,name,slug,organization_type,hierarchy_path,hierarchy_level,sectors)
        VALUES($1,'Native documentary transfer destination',$2,'local',ARRAY[]::text[],0,ARRAY[]::varchar[])`,
      [destinations[index], `native-transfer-${destinations[index]}`])
      for (const table of MEMBER_RUNTIME_TABLES)
        ids[index][table] = await harness.within(party.party.classes[1], tx => command(table, index, tx), { actorClass: 'ORG_ADMIN' })
      // A genuine local administrator records the non-member-visible observation through the same audited source command.
      hiddenHistoryIds[index] = await harness.withinRequest(party.party.classes[1], async tx => {
        const result = await recordMemberHistory(tx, { ...actorContext(party), memberUserId: party.party.member.userId,
          operationId: randomUUID(), title: 'Owned native administrator-only documentary observation',
          eventDate: effective, visibleToMember: false })
        assert.equal(result.repeated, false)
        assert.equal(result.event.userId, party.party.member.userId)
        assert.equal(result.event.organizationId, party.party.organizationId)
        assert.equal(result.event.actorId, party.party.classes[1].userId)
        assert.equal(result.event.identityState, 'canonical')
        assert.equal(result.event.visibleToMember, false)
        return result.event.id
      }, { actorClass: 'ORG_ADMIN' })
      const hidden = await input.operator.query<{count:string}>(
        `SELECT count(*)::text AS count FROM member_history_events h JOIN audit_logs a
          ON a.resource_id::text=h.id::text AND a.organization_id=h.organization_id
          WHERE h.id=$1 AND h.organization_id=$2 AND h.user_id=$3 AND h.actor_id=$4
          AND h.identity_state='canonical' AND h.visible_to_member=false
          AND a.user_id=$4 AND a.action='member.history_event.record' AND a.resource_type='member_history_events'`,
        [hiddenHistoryIds[index], party.party.organizationId, party.party.member.userId, party.party.classes[1].userId])
      assert.equal(hidden.rows[0].count, '1', 'MEMBER_HIDDEN_HISTORY_COMMAND_AND_AUDIT_REQUIRED')
    }
    for (const table of MEMBER_RUNTIME_TABLES) {
      const pair: Row[] = []
      for (const index of [0, 1]) {
        const rows = (await input.operator.query<{ row: Row; ue_v2_ctid: string }>(
          `SELECT to_jsonb(t) AS row,ctid::text AS ue_v2_ctid FROM ${q(table)} t WHERE id=$1`, [ids[index][table]])).rows
        assert.equal(rows.length, 1, `MEMBER_ACTUAL_COMMAND_ROW_REQUIRED:${table}`)
        assert.equal(rows[0].row.recorded_by ?? rows[0].row.actor_id, parties[index].party.classes[1].userId)
        pair.push({ ...rows[0].row, ue_v2_ctid: rows[0].ue_v2_ctid })
        const audits: {count:string}[] = (await input.operator.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM audit_logs WHERE organization_id=$1 AND user_id=$2 AND resource_id::text=$3',
          [parties[index].party.organizationId, parties[index].party.classes[1].userId, ids[index][table]])).rows
        assert.equal(audits.length, 1)
        assert.equal(audits[0].count, '1', `MEMBER_REAL_COMMAND_AUDIT_REQUIRED:${table}`)
      }
      seedRows[table] = [pair[0], pair[1]]
    }
  })()
  const visible = async (table: MemberRuntimeTable, exec: SqlExecutor) =>
    (await exec.query<{ id: string }>(`SELECT id::text FROM ${q(table)} WHERE id=ANY($1::uuid[])`,
      [[ids[0][table], ids[1][table]]])).rows.map(row => row.id)
  const qualifyTable = async (table: MemberRuntimeTable): Promise<ColumnTableReport> => {
    const cases: string[] = []
    const mark = (name: string) => { const value = `${table}:${name}`; assert(!cases.includes(value)); cases.push(value) }
    try {
      const mirrors = await input.operator.query<{count:string}>('SELECT count(*)::text AS count FROM grievances WHERE id=ANY($1::uuid[])',[parties.map(p=>p.caseId)])
      assert.equal(mirrors.rows[0].count,'0','NATIVE_PRIMARY_PHASE_REQUIRED')
      mark('PRIMARY_BEFORE_ORIGINAL_ESCALATION_VERIFIED')
      await prepare(); mark('REAL_ADMIN_COMMAND_ROWS_AND_AUDIT_VERIFIED')
      const before = await history()
      for (const [index, party] of parties.entries()) {
        // Manual identity review is administrator-only; ordinary documentary facts/history/transfer are also visible to their actual subject.
        await (table === 'member_history_events' ? harness.withinRequest : harness.within)(party.party.member, async (tx, exec) => {
          const found = await visible(table, exec)
          assert.equal(found.includes(ids[index][table]!), table !== 'ue_member_identity_review_events')
          assert(!found.includes(ids[1 - index][table]!))
          if (table === 'member_history_events') {
            const subject = { organizationId: party.party.organizationId, actorUserId: party.party.member.userId,
              memberUserId: party.party.member.userId, limit: 100 }
            const page = await readMemberHistory(tx, subject)
            assert(page.events.some(event => event.id === ids[index][table]), 'MEMBER_HISTORY_SOURCE_SERVICE_RECORD_REQUIRED')
            assert(!page.events.some(event => event.id === hiddenHistoryIds[index]), 'MEMBER_HISTORY_SOURCE_SERVICE_HIDDEN_FILTER_REQUIRED')
            assert(page.events.every(event => event.userId === party.party.member.userId &&
              event.organizationId === party.party.organizationId && event.identityState === 'canonical' && event.visibleToMember === true),
              'MEMBER_HISTORY_SOURCE_SERVICE_SUBJECT_SCOPE_REQUIRED')
            await assert.rejects(readMemberHistory(tx, { ...subject, includeSuperseded: true }),
              (error: unknown) => error instanceof MemberHistoryError && error.status === 403 && error.message === 'Historical corrections require records administration',
              'MEMBER_HISTORY_SOURCE_SERVICE_REFUSAL_REQUIRED')
            await assert.rejects(readMemberHistory(tx, { ...subject, memberUserId: parties[1 - index].party.member.userId }),
              (error: unknown) => error instanceof MemberHistoryError && error.status === 404 && error.message === 'Member history not found',
              'MEMBER_HISTORY_SOURCE_SERVICE_REFUSAL_REQUIRED')
          }
        })
        for (const [actorIndex, actor] of party.party.classes.entries()) {
          const actorClass = GUARDED_CASE_ACTOR_CLASSES[actorIndex], label = `${actorClass}:${GUARDED_CASE_PARTIES[index]}`
          await (table === 'member_history_events' ? harness.withinRequest : harness.within)(actor, async (tx, exec) => {
            const found = await visible(table, exec)
            // History SQL policy is tenant-scoped. Its public service separately enforces self/direct-local-admin reads.
            // The other three documentary tables additionally restrict their SQL rows to subject/direct administrator.
            assert.equal(found.includes(ids[index][table]!), table === 'member_history_events' || actorClass === 'ORG_ADMIN',
              'MEMBER_SOURCE_DATABASE_READ_SCOPE_REQUIRED')
            assert(!found.includes(ids[1 - index][table]!))
            if (table === 'member_history_events') {
              const request = { organizationId: party.party.organizationId, actorUserId: actor.userId,
                memberUserId: party.party.member.userId, limit: 100 }
              if (actorClass === 'ORG_ADMIN') {
                const page = await readMemberHistory(tx, request)
                assert(page.events.some(event => event.id === ids[index][table]), 'MEMBER_HISTORY_SOURCE_SERVICE_RECORD_REQUIRED')
                assert(page.events.some(event => event.id === hiddenHistoryIds[index] && event.visibleToMember === false),
                  'MEMBER_HISTORY_SOURCE_SERVICE_HIDDEN_FILTER_REQUIRED')
                assert(page.events.every(event => event.userId === party.party.member.userId &&
                  event.organizationId === party.party.organizationId && event.identityState === 'canonical'),
                  'MEMBER_HISTORY_SOURCE_SERVICE_SUBJECT_SCOPE_REQUIRED')
              } else {
                await assert.rejects(readMemberHistory(tx, request),
                  (error: unknown) => error instanceof MemberHistoryError && error.status === 403 && error.message === 'Direct organization administration is required',
                  'MEMBER_HISTORY_SOURCE_SERVICE_REFUSAL_REQUIRED')
              }
            }
          }, { actorClass })
          mark(`${label}:LIVE_SOURCE_READ_DECISION_VERIFIED`)
          for (const missing of ['user', 'org', 'bearer'] as const)
            await harness.within(actor, async (_tx, exec) => assert.equal((await visible(table, exec)).length, 0), { actorClass, missing })
          await harness.within(actor, async (_tx, exec) => assert.equal((await visible(table, exec)).length, 0),
            { actorClass, foreignOrg: party.party.organizationId === parties[0].party.organizationId ? parties[1].party.organizationId : parties[0].party.organizationId })
          mark(`${label}:FOREIGN_AND_ALL_MISSING_CONTEXTS_DENIED`)
          await assert.rejects(harness.within(actor, (_tx, exec) => exec.query(
            `DELETE FROM ${q(table)} WHERE id=$1`, [ids[index][table]]), { actorClass }), exactDenied)
          await unchanged(before)
          mark(`${label}:RAW_DELETION_DENIED_WITHOUT_RESIDUE`)
          await assert.rejects(harness.within(actor, async (_tx, exec) => {
            await exec.query('SET LOCAL row_security=off', [])
            await exec.query(`SELECT id FROM ${q(table)}`, [])
          }, { actorClass }), exactDenied)
          await assert.rejects(harness.within(actor, (_tx, exec) =>
            exec.query('SET LOCAL ROLE union_eyes_system', []), { actorClass }), exactDenied)
          await assert.rejects(harness.within(actor, (_tx, exec) =>
            exec.query('SET LOCAL ROLE ue_v2_owner', []), { actorClass }), exactDenied)
          await unchanged(before); mark(`${label}:RLS_BYPASS_AND_SYSTEM_ROLE_DENIED`)
        }
      }
      if (table === 'member_history_events') {
        mark('HISTORY_SERVICE_SELF_ADMIN_AND_UNRELATED_READ_BOUNDARIES_VERIFIED')
        mark('HISTORY_SERVICE_HIDDEN_EVENT_FILTER_VERIFIED')
      }
      mark('ACTUAL_SUBJECT_ACCESS_VERIFIED')
      for(const index of [0,1])await harness.within(parties[index].party.classes[1], async(tx,exec) => {
        const auditCount=async()=>Number((await exec.query<{count:string}>(
          'SELECT count(*)::text AS count FROM audit_logs WHERE organization_id=$1 AND user_id=$2',
          [parties[index].party.organizationId,parties[index].party.classes[1].userId])).rows[0].count)
        const count=await auditCount(),id=await command(table,index,tx)
        assert.equal((await exec.query(`SELECT id FROM ${q(table)} WHERE id=$1`,[id])).rows.length,1)
        assert.equal(await auditCount(),count+1,'MEMBER_SOURCE_MANDATORY_AUDIT_REQUIRED')
      }, { actorClass: 'ORG_ADMIN', rollback: true })
      await unchanged(before); mark('SOURCE_COMMAND_AND_AUDIT_ROLLED_BACK')
      await unchanged(before); mark('ORIGINAL_HISTORY_BYTES_PRESERVED')
      const report: ColumnTableReport = { table, status: 'PASS', cases }
      assert(memberRuntimeReportComplete(report))
      return report
    } catch (error) {
      return { table, status: 'FAIL', cases, failure: failureSummary(error, ['MEMBER_SOURCE_DIRECTORY_REQUIRED','MEMBER_REAL_GUARDED_PARTIES_REQUIRED',
        'MEMBER_SOURCE_DATABASE_READ_SCOPE_REQUIRED','MEMBER_HISTORY_SOURCE_SERVICE_RECORD_REQUIRED',
        'MEMBER_HISTORY_SOURCE_SERVICE_SUBJECT_SCOPE_REQUIRED','MEMBER_HISTORY_SOURCE_SERVICE_REFUSAL_REQUIRED',
        'MEMBER_HIDDEN_HISTORY_COMMAND_AND_AUDIT_REQUIRED','MEMBER_HISTORY_SOURCE_SERVICE_HIDDEN_FILTER_REQUIRED']) }
    }
  }
  return { qualifyTable, seedRows, end }
}
