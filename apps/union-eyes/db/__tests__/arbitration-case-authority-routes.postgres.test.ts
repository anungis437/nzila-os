/**
 * Arbitration case authority on the combined schema, as the real roles (DEF-0B3-ARBITRATION-RECORD-NO-CASE-AUTHORITY).
 *
 * B98 (lib/arbitration/arbitration-case-authority.ts) made every arbitration write and the per-row read hook ask the authority
 * kernel's case-access verdict, and the item route declared `retainOnDelete` so no arbitration is ever removed through the generic
 * route. What had no end-to-end proof is the wiring itself: that the generic CRUD factory actually calls that hook for the
 * collection list (not only a single item), that DELETE refuses every caller unconditionally, and that an update re-checks edit
 * authority rather than the read authority a GET accepts.
 *
 * Nothing in the authority path is mocked. Each organization's case is created, assigned, formalized and made adjudication-ready
 * by the real canonical fixtures (scripts/bootstrap-v2/runtime-guarded-case-fixtures.ts, runtime-procedure-fixtures.ts and
 * runtime-arbitration-fixtures.ts): production-issued canonical sessions, governed assignments, an adopted synthetic procedure
 * source, accepted executive mandates, the recorded adjudicability finding, approval and representation, and the original
 * arbitration create command with its mandatory audit. Every route call below goes through the unmodified route handlers and
 * withApi inside a real signed-in request for that actor, against the restricted union_eyes_runtime login. The read-only
 * collaborator holds a real read-only case grant issued through grantCaseAccessGuarded; the steward without standing is a real
 * member of the organization with no case relationship.
 *
 * Runs on the per-file owned canonical clone (UE_AUTHORITY_COMBINED_URL and the restricted logins come from
 * scripts/runtime/native-canonical-fixture.ts); skipped only when no clone was provisioned.
 */
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { nativeActionUrl } from '@/scripts/runtime/native-canonical-fixture'
import { openRuntimeSessionFactory } from '@/scripts/bootstrap-v2/runtime-column-fixtures'
import {
  createGuardedActor,
  openGuardedSessionHarness,
  qualifyGuardedCaseRuntimeSecurity,
  type GuardedActor,
  type GuardedCaseParty,
} from '@/scripts/bootstrap-v2/runtime-guarded-case-fixtures'
import { prepareProcedureRuntimeFixtures } from '@/scripts/bootstrap-v2/runtime-procedure-fixtures'
import { prepareArbitrationRuntimeFixtures } from '@/scripts/bootstrap-v2/runtime-arbitration-fixtures'
import type { WorkflowRuntimeInput } from '@/scripts/bootstrap-v2/runtime-workflow-fixtures'
import { root } from '@/scripts/bootstrap-v2/source'
import { loadCurrentSecurityPlan } from '../../../../tooling/scripts/lib/union-eyes-current-security-programs'
import { insertOrganization } from './page-reads-seed'

const URL = process.env.UE_AUTHORITY_COMBINED_URL

type Row = Record<string, unknown>
type Answer = { status: number; body: Row }

describe.skipIf(!URL)('arbitration case authority on the combined schema, as the real roles', () => {
  const tag = `arb${randomUUID().slice(0, 8)}`
  const ORG_A = randomUUID()
  const ORG_B = randomUUID()
  let operator: pg.Client, runtime: pg.Client, system: pg.Client
  let sessions: ReturnType<typeof openRuntimeSessionFactory> | undefined
  let harness: ReturnType<typeof openGuardedSessionHarness> | undefined
  let ends: Array<() => Promise<void>> = []
  let { ErrorCode } = {} as typeof import('@/lib/api/errors')

  let partyA: GuardedCaseParty, partyB: GuardedCaseParty
  // steward: the case handler, primary assignee of the organization A case; stewardOrgB: the same for organization B.
  let steward: GuardedActor, stewardOrgB: GuardedActor
  // readOnlyCollaborator holds a live read-only grant on the organization A case; noStanding is an organization A steward with no relationship.
  let readOnlyCollaborator: GuardedActor, noStanding: GuardedActor
  // DELETE's own role floor is admin (crud-factory defaults deleteRole to 'admin' when writeRole is below it), so only an
  // admin caller actually reaches retainOnDelete; a steward is refused by the role floor first.
  let orgAdmin: GuardedActor
  let caseOwned = '', caseOrgB = '', arbitrationOwned = '', arbitrationOrgB = ''

  const send = (actor: GuardedActor, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', options: { id?: string; body?: Row } = {}) =>
    harness!.withinRequest(actor, async (): Promise<Answer> => {
      const route: Record<string, (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response>> =
        options.id === undefined ? await import('@/app/api/arbitrations/route') : await import('@/app/api/arbitrations/[id]/route')
      const url = `http://127.0.0.1/api/arbitrations${options.id === undefined ? '' : `/${options.id}`}`
      const init = options.body === undefined ? { method } : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(options.body) }
      const response = await route[method](new NextRequest(url, init), { params: Promise.resolve(options.id === undefined ? {} : { id: options.id }) })
      return { status: response.status, body: (await response.json()) as Row }
    })
  const payload = (answer: Answer) => {
    expect(answer.status, JSON.stringify(answer.body)).toBe(200)
    const data = answer.body.data as Row
    return (data && typeof data === 'object' && 'data' in data ? data.data : data) as Row | Row[]
  }
  const refusal = (answer: Answer) => {
    expect(answer.status).not.toBe(200)
    return answer.body.code
  }
  const listIds = async (actor: GuardedActor) => (payload(await send(actor, 'GET')) as Row[]).map((row) => row.id)

  beforeAll(async () => {
    ;({ ErrorCode } = await import('@/lib/api/errors'))
    // The source procedure fixture refuses to drive original routes while any outbound provider is configured
    // (NATIVE_ROUTE_PROVIDER_CREDENTIALS_MUST_BE_ABSENT); none of these routes needs one.
    for (const name of ['REDIS_URL', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'RESEND_API_KEY']) vi.stubEnv(name, '')
    operator = new pg.Client({ connectionString: URL })
    runtime = new pg.Client({ connectionString: nativeActionUrl('union_eyes_runtime') })
    system = new pg.Client({ connectionString: nativeActionUrl('union_eyes_system') })
    for (const client of [operator, runtime, system]) await client.connect()
    sessions = openRuntimeSessionFactory(operator, process.env.AUTH_DATABASE_URL!, process.env.AUTH_SYSTEM_DATABASE_URL)
    const plan = loadCurrentSecurityPlan(root)
    for (const [id, name] of [[ORG_A, `Arbitration Alpha ${tag}`], [ORG_B, `Arbitration Beta ${tag}`]]) {
      await insertOrganization(operator, tag, { id, name })
      // Plain synthetic commercial metadata the procedure fixture's module admission reads; no authority is seeded here.
      const account = randomUUID()
      await operator.query(`INSERT INTO billing_accounts(id,organization_id,display_name,billing_email) VALUES($1,$2,$3,$4)`,
        [account, id, `Synthetic billing ${tag}`, `billing-${id}@example.invalid`])
      await operator.query(`INSERT INTO commercial_contracts(organization_id,billing_account_id,contract_number,name,status,effective_date,expiration_date)
        VALUES($1,$2,$3,'Synthetic native contract','active',now()-interval '1 day',now()+interval '30 days')`, [id, account, `ARB-${tag}-${id.slice(0, 8)}`])
    }
    const guarded = await qualifyGuardedCaseRuntimeSecurity({ operator, runtime, system, sessions, plan, organizationIds: [ORG_A, ORG_B] })
    expect(guarded.reports.filter((report) => report.status !== 'PASS').map((report) => `${report.table}:${report.failure}`)).toEqual([])
    expect(guarded.parties).toHaveLength(2)
    ;[partyA, partyB] = guarded.parties!
    const input: WorkflowRuntimeInput = { operator, runtime, system, sessions, plan, guarded }
    harness = openGuardedSessionHarness(input)
    ends.push(harness.end)
    // Each person's own directory profile, projected from their live canonical session exactly as the runtime qualification does.
    for (const party of guarded.parties!) {
      const people = [party.party.member, party.party.handler, party.party.officer, ...party.party.executives, party.party.classes[0], party.party.classes[1]]
      for (const person of new Map(people.map((person) => [person.userId, person])).values()) await harness.projectOwnDirectory(person)
    }
    const procedure = await prepareProcedureRuntimeFixtures(input)
    ends.push(procedure.end)
    const arbitration = await prepareArbitrationRuntimeFixtures(input, procedure.sourceForCase)
    ends.push(arbitration.end)
    // The original create command, its ordered decisions and audit, the per-actor isolation and the audited update are all
    // qualified by the source fixture itself before any route below is exercised.
    const report = await arbitration.qualifyTable('arbitrations')
    expect(report.failure).toBeUndefined()
    expect(report.status).toBe('PASS')
    const [ownedRow, orgBRow] = arbitration.seedRows.arbitrations!
    steward = partyA.party.handler
    stewardOrgB = partyB.party.handler
    orgAdmin = partyA.party.classes[1]
    caseOwned = partyA.caseId
    caseOrgB = partyB.caseId
    arbitrationOwned = String(ownedRow.id)
    arbitrationOrgB = String(orgBRow.id)
    expect(ownedRow.grievance_id).toBe(caseOwned)
    expect(orgBRow.grievance_id).toBe(caseOrgB)

    readOnlyCollaborator = await createGuardedActor(operator, ORG_A, 'steward')
    noStanding = await createGuardedActor(operator, ORG_A, 'steward')
    const { grantCaseAccessGuarded } = await import('@/lib/services/case-access-service')
    const granted = await harness.withinRequest(partyA.party.officer, () => grantCaseAccessGuarded({
      organizationId: ORG_A, grievanceId: caseOwned, userId: readOnlyCollaborator.userId, grantedBy: partyA.party.officer.userId,
      accessRole: 'read_only', expiresAt: new Date(Date.now() + 86_400_000),
    }))
    expect(granted).toMatchObject({ ok: true, access: { relation: 'collaborator', canEditCaseNotes: false } })
  }, 900_000)

  afterAll(async () => {
    for (const end of ends.reverse()) await end()
    ends = []
    await sessions?.dispose()
    for (const client of [operator, runtime, system]) await client?.end()
    vi.unstubAllEnvs()
  })

  it('the collection lists only arbitrations whose case the caller may read, counting only those', async () => {
    const ids = await listIds(steward)
    expect(ids).toContain(arbitrationOwned)
    expect(ids).not.toContain(arbitrationOrgB)
    expect(await listIds(readOnlyCollaborator)).toContain(arbitrationOwned)
    expect(await listIds(noStanding)).not.toContain(arbitrationOwned)
    expect(await listIds(stewardOrgB)).toEqual([arbitrationOrgB])
  })

  it('the item route answers not-found for a case the caller may not read, not forbidden', async () => {
    expect(refusal(await send(noStanding, 'GET', { id: arbitrationOwned }))).toBe(ErrorCode.NOT_FOUND)
  })

  it('an organization never sees another organization\'s arbitration, even as the holder of a case there', async () => {
    expect(refusal(await send(steward, 'GET', { id: arbitrationOrgB }))).toBe(ErrorCode.NOT_FOUND)
    expect(refusal(await send(stewardOrgB, 'GET', { id: arbitrationOwned }))).toBe(ErrorCode.NOT_FOUND)
  })

  it('a read-only collaborator reads the arbitration but may not update it', async () => {
    expect((payload(await send(readOnlyCollaborator, 'GET', { id: arbitrationOwned })) as Row).id).toBe(arbitrationOwned)
    expect(refusal(await send(readOnlyCollaborator, 'PATCH', { id: arbitrationOwned, body: { boardName: 'Renamed' } }))).toBe(ErrorCode.FORBIDDEN)
  })

  it('the case owner may update their own arbitration', async () => {
    const updated = payload(await send(steward, 'PATCH', { id: arbitrationOwned, body: { boardName: 'Renamed Board' } })) as Row
    expect(updated.boardName).toBe('Renamed Board')
  })

  it('DELETE refuses every caller unconditionally, including the case owner, before any row is read', async () => {
    expect(refusal(await send(orgAdmin, 'DELETE', { id: arbitrationOwned }))).toBe(ErrorCode.CONFLICT)
    expect(refusal(await send(orgAdmin, 'DELETE', { id: 'does-not-exist' }))).toBe(ErrorCode.CONFLICT)
  })

  it('DELETE refuses a caller below its own role floor before retainOnDelete is ever reached', async () => {
    // withApi's own minimum-role check answers before the handler, so retainOnDelete's 409 is never reached.
    const answer = await send(steward, 'DELETE', { id: arbitrationOwned })
    expect(answer.status).toBe(403)
    expect(answer.body.code).toBe(ErrorCode.INSUFFICIENT_PERMISSIONS)
  })

  it('creating an arbitration requires edit authority on the named grievance, not only membership in its organization', async () => {
    const body = { grievanceId: caseOwned, arbitrationNumber: `NEW-${tag}`, boardName: 'Board', boardType: 'grievance' }
    expect(refusal(await send(readOnlyCollaborator, 'POST', { body }))).toBe(ErrorCode.FORBIDDEN)
    const created = payload(await send(steward, 'POST', { body: { ...body, arbitrationNumber: `NEW2-${tag}` } })) as Row
    expect(created.grievanceId).toBe(caseOwned)
  })

  it('creating an arbitration against another organization\'s grievance is refused before any case-access check', async () => {
    const body = { grievanceId: caseOrgB, arbitrationNumber: `CROSS-${tag}`, boardName: 'Board', boardType: 'grievance' }
    expect(refusal(await send(steward, 'POST', { body }))).toBe(ErrorCode.NOT_FOUND)
  })
})
