/** Actual restricted sessions/RLS and unchanged case governance. Explicit seams: audit failure injection,
 * source-read pause, Next transport/entitlement and secondary NAR emission only. No institutional policy,
 * attachment-complete export, provider transfer, deletion, fresh-adoption or served HTTP claim. */
import { randomUUID, createHash } from 'node:crypto'
import { loadCurrentSecurityPlan } from '../../../../tooling/scripts/lib/union-eyes-current-security-programs'
import { registeredSecurityCompanions } from '../auth/security-companions'
import { parseSql } from '../../scripts/lib/sql-census/parse'
import { TENANT_EXIT_TABLES } from '../../lib/tenant-exit/storage-policy'
import { compileTenantExitStorageSql } from '../auth/tenant-exit-storage-contract'
import { qualifyOwnedNativeApplicationPrivileges } from './native-application-privileges'
import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { sql } from 'drizzle-orm'
import { beforeAll, afterAll, expect, it, vi } from 'vitest'
import type { RLSTx } from '@/lib/db/with-rls-context'
import {
  withCanonicalTenantScope,
  nestedCanonicalTenantScope,
  canonicalTenantPrincipal,
} from '@/lib/db/canonical-transaction-scope'
import {
  nativeActionUrl,
  withNativeCanonicalActor,
  installNativeBusinessContext,
  closeNativeCanonicalSessions,
} from '@/scripts/runtime/native-canonical-fixture'
import { seedDeclaredCanonicalActor } from './native-declared-actor'
import { openRestrictedNativeInstaller } from './native-restricted-installer'
import { serializeRawDates } from '@/db/driver-dates'
import { createClaim } from '@/db/queries/claims-queries'
import { ensureOwnDirectoryProfile } from '@/lib/members/own-directory-profile'
import { UserRole } from '@/lib/auth/roles'
import { requireCaseFilingCapacity } from '@/lib/cases/case-authorization'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { activeMembershipSource } from '@/lib/authority/store/active-membership-source'
import { drizzleExecutor, decideCase } from '@/lib/authority/store/route-adapter'
import {
  adoptGuardedIssuanceRule,
  type GuardedWithin,
} from '@/scripts/bootstrap-v2/runtime-guarded-case-fixtures'
import { DEFAULT_ISSUANCE_TEMPLATES } from '@/lib/authority/issuance'
import {
  requestIssuanceApproval,
  issueMandate,
  acceptInstrument,
  assignCase,
  revokeCaseAssignment,
} from '@/lib/authority/store/lifecycle'
import { recordApprovalDecision } from '@/lib/authority/store/mutations'
import {
  createTenantExitRequestIn,
  getTenantExitRequestIn,
  prepareTenantExitArtifactIn,
  downloadTenantExitArtifactIn,
  acknowledgeTenantExitTransferIn,
} from '@/lib/tenant-exit/service'
const control = vi.hoisted(() => ({
  failAudit: false,
  captured: null as (() => void) | null,
  wait: null as Promise<void> | null,
}))
vi.mock('@/lib/audit/atomic-audit', async (original) => {
  const actual = await original<typeof import('@/lib/audit/atomic-audit')>()
  return {
    ...actual,
    persistAtomicAudit: async (...args: Parameters<typeof actual.persistAtomicAudit>) => {
      await actual.persistAtomicAudit(...args)
      if (control.failAudit && args[1].action.startsWith('tenant_exit.'))
        throw Error('injected exit audit settlement failure')
    },
  }
})
vi.mock('@/lib/tenant-exit/case-projection', async (original) => {
  const actual = await original<typeof import('@/lib/tenant-exit/case-projection')>()
  return {
    ...actual,
    readExitCaseProjectionsIn: async (
      ...args: Parameters<typeof actual.readExitCaseProjectionsIn>
    ) => {
      const result = await actual.readExitCaseProjectionsIn(...args)
      if (control.wait) {
        control.captured?.()
        await control.wait
      }
      return result
    },
  }
})
vi.mock('@/lib/cases/case-authorization', async (original) => {
  const actual = await original<typeof import('@/lib/cases/case-authorization')>()
  return {
    ...actual,
    getCaseActor: async () => {
      const actor = canonicalTenantPrincipal()
      if (!actor) throw Error('Actual native gateway required')
      return { ...actor, role: 'steward' }
    },
  }
})
vi.mock('@/lib/db/with-rls-context', () => ({
  withRLSContext: async (fn: (tx: RLSTx) => Promise<unknown>) => {
    const actor = canonicalTenantPrincipal()
    if (!actor) throw Error('Actual native gateway required')
    const result = await nestedCanonicalTenantScope(actor.userId, actor.organizationId, fn as never)
    if (!result.nested) throw Error('Native business TX required')
    return result.value
  },
}))
vi.mock('@/services/platform-economics/entitlement-guard', () => ({
  requireEntitlement: async () => undefined,
}))
vi.mock('@/lib/evidence', () => ({ buildUnionEvidencePack: async () => undefined }))
import { POST as addNote } from '@/app/api/cases/[caseId]/notes/route'
const ORG = randomUUID(),
  FOREIGN = randomUUID(),
  CASES: string[] = [],
  relationships = new Map<string, string>()
const people = {
  member: randomUUID(),
  officer: randomUUID(),
  handler: randomUUID(),
  president: randomUUID(),
  vice: randomUUID(),
  treasurer: randomUUID(),
  chief: randomUUID(),
  outsider: randomUUID(),
  unrelated: randomUUID(),
}
const roles = {
  member: 'member',
  officer: 'officer',
  handler: 'steward',
  president: 'president',
  vice: 'vice_president',
  treasurer: 'secretary_treasurer',
  chief: 'chief_steward',
  outsider: 'steward',
  unrelated: 'admin',
}
type Who = keyof typeof people
const actor = (who: Who) => ({
  userId: people[who],
  organizationId: who === 'outsider' ? FOREIGN : ORG,
})
let operator: pg.Client,
  runtime: ReturnType<typeof postgres>,
  installer: Awaited<ReturnType<typeof openRestrictedNativeInstaller>> | undefined
const as = <T>(who: Who, fn: (tx: RLSTx) => Promise<T>) =>
  withNativeCanonicalActor(people[who], actor(who).organizationId, (binding) =>
    drizzle(runtime).transaction(async (raw) => {
      const tx = raw as unknown as RLSTx
      await tx.execute(sql`SET LOCAL ROLE union_eyes_runtime`)
      await installNativeBusinessContext((s) => tx.execute(s), binding)
      return withCanonicalTenantScope(tx, binding, fn)
    }),
  )
const deps = { memberships: activeMembershipSource }
const cause = (error: unknown) => {
  let c = error as { message?: string; cause?: unknown } | null,
    s = ''
  for (let n = 0; c && n < 10; n++, c = c.cause as typeof c) s += ' ' + c.message
  return s
}
const refuses = async (work: Promise<unknown>, expected: RegExp) => {
  const error = await work.then(
    () => null,
    (e) => e,
  )
  expect(error).not.toBeNull()
  expect(cause(error)).toMatch(expected)
}
const request = (caseIds = CASES.slice(0, 1), who: Who = 'handler', operationId = randomUUID()) =>
  as(who, (tx) =>
    createTenantExitRequestIn(tx, actor(who), {
      operationId,
      reason: 'Synthetic bounded selected-case export',
      cases: caseIds.map((id) => ({ kind: 'claim' as const, id })),
    }),
  )
beforeAll(async () => {
  const operatorUrl = process.env.UE_NATIVE_OPERATOR_URL
  if (!operatorUrl || operatorUrl !== process.env.UE_AUTHORITY_COMBINED_URL)
    throw Error('Explicit owned operator and real four native identities required')
  const target = new URL(operatorUrl)
  if (
    !['127.0.0.1', 'localhost'].includes(target.hostname) ||
    !/^\/ue_native_/.test(target.pathname)
  )
    throw Error('Only an owned clone is accepted')
  const urls = [
    'UE_NATIVE_RUNTIME_URL',
    'UE_NATIVE_SYSTEM_URL',
    'AUTH_DATABASE_URL',
    'AUTH_SYSTEM_DATABASE_URL',
  ].map((key) => new URL(process.env[key] || 'invalid'))
  if (
    new Set(urls.map((u) => u.username)).size !== 4 ||
    urls.some(
      (u) =>
        u.host !== target.host ||
        u.pathname !== target.pathname ||
        u.username === target.username ||
        !u.password,
    )
  )
    throw Error('Four distinct real native identities required')
  vi.stubEnv('EVIDENCE_SEAL_KEY', 'a'.repeat(64))
  const plan = loadCurrentSecurityPlan(new URL('../../../../', import.meta.url).pathname)
  const companion = registeredSecurityCompanions(plan.tables).find(entry => entry.id === 'tenant-exit-storage')
  expect(companion, 'Current tenant-exit storage must be registered').toBeTruthy()
  expect(companion!.compile()).toBe(compileTenantExitStorageSql())
  operator = new pg.Client({ connectionString: operatorUrl })
  await operator.connect()
  expect((await qualifyOwnedNativeApplicationPrivileges(operator, plan)).mismatches).toEqual([])
  // This service cohort starts on the current installation. Reinstall its
  // exact registered policy programme through the genuine restricted owner;
  // replaying the strict historical table constructor here has no preimage.
  // Released-to-current table construction remains a separate upgrade proof.
  installer = await openRestrictedNativeInstaller(operatorUrl)
  const programme = companion!.compile()
  const parsed = await parseSql(programme)
  if (!parsed.ok) throw Error('Registered tenant-exit policy programme must parse')
  const policies = parsed.statements.flatMap(statement => statement.CreatePolicyStmt ? [statement.CreatePolicyStmt] : [])
  expect(policies).toHaveLength(7)
  const identifiers = policies.map(policy => {
    const schema = policy.table?.schemaname, table = policy.table?.relname, name = policy.policy_name
    if (schema !== 'public' || !TENANT_EXIT_TABLES.includes(table) || typeof name !== 'string' || !name.startsWith(table + '_'))
      throw Error('Only exact registered tenant-exit policy identities may be reinstalled')
    return [schema, table, name] as const
  })
  expect(new Set(identifiers.map(identity => JSON.stringify(identity))).size).toBe(7)
  const quote = (identifier: string) => '"' + identifier.replaceAll('"', '""') + '"'
  // The full current preimage was verified above. Replace only these exact
  // source-owned policies atomically; FORCE RLS stays enabled throughout and
  // the unchanged current programme is committed in the same transaction.
  await installer.asOwner(async owner => {
    for (const [schema, table, name] of identifiers)
      await owner.query(`DROP POLICY ${quote(name)} ON ${quote(schema)}.${quote(table)}`)
    await owner.query(programme)
  })
  await installer.dispose()
  installer = undefined
  expect((await qualifyOwnedNativeApplicationPrivileges(operator, plan)).mismatches).toEqual([])
  runtime = postgres(nativeActionUrl('union_eyes_runtime'), { max: 6, onnotice: () => undefined })
  serializeRawDates(runtime)
  for (const org of [ORG, FOREIGN])
    await operator.query(
      `INSERT INTO organizations(id,name,slug,organization_type,hierarchy_path,hierarchy_level,sectors,clc_affiliated,member_count,active_member_count,settings,features_enabled,status,created_at,updated_at,remittance_day) VALUES($1,'Synthetic exit fixture',$2,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`,
      [org, 'exit-' + org],
    )
  for (const who of Object.keys(people) as Who[])
    await seedDeclaredCanonicalActor(operator, people[who], actor(who).organizationId, roles[who])
  for (const who of ['member', 'handler'] as const)
    await as(who, (tx) =>
      ensureOwnDirectoryProfile(tx, {
        ...actor(who),
        role: who === 'member' ? UserRole.MEMBER : UserRole.STEWARD,
        email: `native-actor-${createHash('sha256').update(people[who]).digest('hex').slice(0, 24)}@example.test`,
        firstName: 'Synthetic',
        lastName: 'Exit',
        isSystemAdmin: false,
      }),
    )
  for (let n = 0; n < 4; n++)
    CASES.push(
      await as('member', async (tx) => {
        await requireCaseFilingCapacity(tx, actor('member'), 'member')
        const claim = await createClaim(
          {
            organizationId: ORG,
            memberId: people.member,
            claimType: 'workplace_safety',
            description: 'Synthetic controlled source ' + n,
            status: 'submitted',
            priority: 'medium',
            isAnonymous: false,
          },
          tx,
        )
        await persistAtomicAudit(tx, {
          ...actor('member'),
          action: 'claim.create',
          resourceType: 'claims',
          resourceId: claim.claimId,
          details: { event: 'SYNTHETIC_EXIT_CASE' },
        })
        return claim.claimId
      }),
    )
  const within: GuardedWithin = (principal, operation) =>
    as(
      (Object.keys(people) as Who[]).find((w) => people[w] === principal.userId)!,
      (tx) => operation(tx, drizzleExecutor(tx)),
    )
  const party = {
    organizationId: ORG,
    member: actor('member'),
    officer: actor('officer'),
    handler: actor('handler'),
    executives: [actor('president'), actor('vice'), actor('treasurer')] as [
      ReturnType<typeof actor>,
      ReturnType<typeof actor>,
      ReturnType<typeof actor>,
    ],
    classes: [actor('member'), actor('handler'), actor('president')] as [
      ReturnType<typeof actor>,
      ReturnType<typeof actor>,
      ReturnType<typeof actor>,
    ],
  }
  for (const [domain, operation] of [
    ['supervisory', 'issue'],
    ['case_assignment', 'issue'],
    ['case_assignment', 'revoke'],
  ] as const) {
    const { rationale: _, ...template } = DEFAULT_ISSUANCE_TEMPLATES.find(
      (t) => t.domain === domain && t.operation === operation,
    )!
    await adoptGuardedIssuanceRule(within, party, template)
  }
  const grant = {
    id: randomUUID(),
    organizationId: ORG,
    issuerUserId: people.president,
    holderUserId: people.chief,
    kind: 'supervisory' as const,
    powers: ['read', 'assign'],
    scope: { resourceIds: CASES },
    sourceInstrument: 'Synthetic packet authority fixture only',
    effectiveAt: new Date(Date.now() - 1000),
    expiresAt: new Date(Date.now() + 3600000),
  }
  const request = await as('president', (tx) =>
    requestIssuanceApproval(drizzleExecutor(tx), deps, {
      ...grant,
      instrumentId: grant.id,
      namedApproverIds: [people.treasurer],
    }),
  )
  await as('treasurer', (tx) =>
    recordApprovalDecision(drizzleExecutor(tx), deps, {
      organizationId: ORG,
      approvalRequestId: request,
      approverUserId: people.treasurer,
      decision: 'approved',
    }),
  )
  await as('president', (tx) =>
    issueMandate(drizzleExecutor(tx), deps, { ...grant, approvalRequestId: request }),
  )
  await as('chief', (tx) =>
    acceptInstrument(drizzleExecutor(tx), {
      organizationId: ORG,
      instrumentType: 'mandate',
      instrumentId: grant.id,
      holderUserId: people.chief,
    }),
  )
  for (const CASE of CASES)
    relationships.set(
      CASE,
      await as('chief', (tx) =>
        assignCase(drizzleExecutor(tx), deps, {
          organizationId: ORG,
          issuerUserId: people.chief,
          caseId: CASE,
          assigneeUserId: people.handler,
          effectiveAt: grant.effectiveAt,
          expiresAt: grant.expiresAt,
        }),
      ),
    )
}, 180000)
afterAll(async () => {
  control.wait = null
  control.captured = null
  await runtime?.end({ timeout: 5 })
  await operator?.end()
  await closeNativeCanonicalSessions()
  await installer?.dispose()
  vi.unstubAllEnvs()
})
it('installs through the genuine restricted owner and retains exact source RLS with no SYSTEM grants', async () => {
  const rows = (
    await operator.query(
      `SELECT relname,relrowsecurity,relforcerowsecurity,pg_get_userbyid(relowner) owner,has_table_privilege('union_eyes_system',oid,'SELECT,INSERT,UPDATE,DELETE') system FROM pg_class WHERE relnamespace='public'::regnamespace AND relname IN('ue_tenant_exit_requests','ue_tenant_exit_artifacts') ORDER BY relname`,
    )
  ).rows
  expect(rows).toHaveLength(2)
  for (const row of rows)
    expect(row).toMatchObject({
      relrowsecurity: true,
      relforcerowsecurity: true,
      owner: 'ue_v2_owner',
      system: false,
    })
  expect(
    (
      await as('handler', (tx) =>
        decideCase(tx, {
          ...actor('handler'),
          caseId: CASES[0],
          action: 'case:export_sealed_evidence',
        }),
      )
    ).effect,
  ).toBe('allow')
})
it('keeps raw genesis audit-coupled, requester-bound and transition-restricted', async () => {
  const id = randomUUID()
  await refuses(
    as('handler', (tx) =>
      tx.execute(
        sql`INSERT INTO ue_tenant_exit_requests(id,organization_id,user_id,operation_id,purpose,reason,selected_cases,status,revision,institution_disposition,created_at,updated_at) VALUES(${id}::uuid,${ORG}::uuid,${people.handler},${randomUUID()}::uuid,'ue_tenant_exit_selected_cases_v1','No coupled audit',${JSON.stringify([{ kind: 'claim', id: CASES[0] }])}::jsonb,'requested',0,'blocked_missing_adopted_controller_retention_holds',now(),now())`,
      ),
    ),
    /TENANT_EXIT_MANDATORY_ATOMIC_AUDIT_REQUIRED/,
  )
  expect(
    (
      await operator.query('SELECT count(*)::int count FROM ue_tenant_exit_requests WHERE id=$1', [
        id,
      ])
    ).rows[0].count,
  ).toBe(0)
  const own = await request()
  await refuses(
    as('handler', (tx) =>
      tx.execute(
        sql`UPDATE ue_tenant_exit_requests SET status='partial_ready',revision=revision+1 WHERE id=${own.id}::uuid`,
      ),
    ),
    /TENANT_EXIT_BOUND_ARTIFACT_REQUIRED|ue_tenant_exit/,
  )
  await refuses(
    as('handler', (tx) =>
      tx.execute(sql`DELETE FROM ue_tenant_exit_requests WHERE id=${own.id}::uuid`),
    ),
    /permission denied|TENANT_EXIT_RECORD_RETAINED/,
  )
})
it('persists encrypted partial artifacts and records only a digest-verified actual download receipt', async () => {
  const operation = randomUUID(),
    r = await request([CASES[0]], 'handler', operation)
  expect((await request([CASES[0]], 'handler', operation)).id).toBe(r.id)
  const prepared = await as('handler', (tx) =>
    prepareTenantExitArtifactIn(tx, actor('handler'), r.id),
  )
  expect(prepared.status).toBe('partial_ready')
  expect(prepared.boundaries.organizationComplete).toBe(false)
  const stored = (
    await operator.query(
      "SELECT encode(ciphertext,'hex') bytes FROM ue_tenant_exit_artifacts WHERE request_id=$1",
      [r.id],
    )
  ).rows[0].bytes
  expect(Buffer.from(stored, 'hex').toString()).not.toContain('Synthetic controlled source')
  const file = await as('handler', (tx) => downloadTenantExitArtifactIn(tx, actor('handler'), r.id))
  expect(createHash('sha256').update(file.bytes).digest('hex')).toBe(file.sha256)
  const payload = JSON.parse(file.bytes.toString())
  expect(payload.caseEvidence).toHaveLength(1)
  expect(payload.sourceCapture.contract).toBe('single_read_committed_statement')
  expect(JSON.stringify(payload)).not.toContain('memberId')
  const proof = {
    artifactId: file.artifactId,
    sha256: file.sha256,
    bytes: file.bytes.length,
    downloadToken: file.downloadToken,
    confirmation: 'downloaded_and_digest_verified',
  }
  await refuses(
    as('handler', (tx) =>
      acknowledgeTenantExitTransferIn(tx, actor('handler'), r.id, {
        ...proof,
        downloadToken: 'f'.repeat(64),
      }),
    ),
    /download_required/,
  )
  expect(
    (
      await as('handler', (tx) =>
        acknowledgeTenantExitTransferIn(tx, actor('handler'), r.id, proof),
      )
    ).status,
  ).toBe('transfer_recorded')
  expect(
    (
      await as('handler', (tx) =>
        acknowledgeTenantExitTransferIn(tx, actor('handler'), r.id, proof),
      )
    ).status,
  ).toBe('transfer_recorded')
  await refuses(
    as('handler', (tx) =>
      tx.execute(
        sql`UPDATE audit_logs SET details='{}'::jsonb WHERE action='tenant_exit.request.transfer_recorded' AND resource_id=${r.id}`,
      ),
    ),
    /TENANT_EXIT_AUDIT_RETAINED|permission denied/,
  )
  await refuses(
    as('handler', (tx) =>
      tx.execute(
        sql`UPDATE ue_tenant_exit_artifacts SET plaintext_sha256=${'f'.repeat(64)} WHERE request_id=${r.id}::uuid`,
      ),
    ),
    /permission denied|TENANT_EXIT_RECORD_RETAINED/,
  )
})
it('does not turn tenant title, foreign identity or unknown case into content authority', async () => {
  const r = await request()
  for (const who of ['member', 'outsider', 'unrelated'] as const) {
    await refuses(
      as(who, (tx) => getTenantExitRequestIn(tx, actor(who), r.id)),
      /not_found/,
    )
    const own = await request([CASES[0]], who)
    const result = await as(who, (tx) => prepareTenantExitArtifactIn(tx, actor(who), own.id))
    expect(result.status).toBe('blocked')
    expect(result.artifact).toBeNull()
  }
  const absent = await request([randomUUID()])
  expect(
    (await as('handler', (tx) => prepareTenantExitArtifactIn(tx, actor('handler'), absent.id)))
      .status,
  ).toBe('blocked')
})
it('rolls back both artifact and state when the mandatory audit fails', async () => {
  const r = await request()
  control.failAudit = true
  try {
    await refuses(
      as('handler', (tx) => prepareTenantExitArtifactIn(tx, actor('handler'), r.id)),
      /injected exit audit settlement failure/,
    )
  } finally {
    control.failAudit = false
  }
  expect(
    (await operator.query('SELECT status FROM ue_tenant_exit_requests WHERE id=$1', [r.id])).rows[0]
      .status,
  ).toBe('requested')
  expect(
    (
      await operator.query(
        'SELECT count(*)::int count FROM ue_tenant_exit_artifacts WHERE request_id=$1',
        [r.id],
      )
    ).rows[0].count,
  ).toBe(0)
})
async function waitForBlockedWriter() {
  for (let n = 0; n < 100; n++) {
    const graph = (
      await operator.query(
        `SELECT a.pid,pg_blocking_pids(a.pid) blockers,a.wait_event_type,a.wait_event FROM pg_stat_activity a WHERE a.datname=current_database() AND a.pid<>pg_backend_pid() AND cardinality(pg_blocking_pids(a.pid))>0`,
      )
    ).rows
    if (graph.length) {
      console.warn('TENANT_EXIT_NATIVE_LOCK_GRAPH ' + JSON.stringify(graph))
      return graph
    }
    await delay(25)
  }
  throw Error('Expected actual PostgreSQL blocked writer was not observed')
}
it('captures one coherent source snapshot while a real notes caller waits, then exposes the next source version', async () => {
  const r = await request([CASES[1]])
  let release!: () => void
  control.wait = new Promise<void>((resolve) => (release = resolve))
  const captured = new Promise<void>((resolve) => (control.captured = resolve))
  const preparing = as('handler', (tx) => prepareTenantExitArtifactIn(tx, actor('handler'), r.id))
  await captured
  const note = 'Concurrent source change ' + randomUUID()
  const writer = as('handler', () =>
    addNote(
      new Request('http://localhost/api/cases/' + CASES[1] + '/notes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: note, isInternal: true }),
      }),
      { params: Promise.resolve({ caseId: CASES[1] }) },
    ),
  )
  let graph: unknown
  try {
    graph = await waitForBlockedWriter()
  } finally {
    release()
    control.wait = null
    control.captured = null
  }
  expect(graph).toBeTruthy()
  await preparing
  expect((await writer).status).toBe(201)
  const before = JSON.parse(
    (
      await as('handler', (tx) => downloadTenantExitArtifactIn(tx, actor('handler'), r.id))
    ).bytes.toString(),
  )
  expect(JSON.stringify(before)).not.toContain(note)
  const next = await request([CASES[1]])
  await as('handler', (tx) => prepareTenantExitArtifactIn(tx, actor('handler'), next.id))
  expect(
    (
      await as('handler', (tx) => downloadTenantExitArtifactIn(tx, actor('handler'), next.id))
    ).bytes.toString(),
  ).toContain(note)
})
it('serializes a real governed assignment revocation and refuses later plaintext release', async () => {
  const r = await request([CASES[2]])
  let release!: () => void
  control.wait = new Promise<void>((resolve) => (release = resolve))
  const captured = new Promise<void>((resolve) => (control.captured = resolve))
  const preparing = as('handler', (tx) => prepareTenantExitArtifactIn(tx, actor('handler'), r.id))
  await captured
  const revoking = as('chief', (tx) =>
    revokeCaseAssignment(drizzleExecutor(tx), deps, {
      organizationId: ORG,
      issuerUserId: people.chief,
      caseId: CASES[2],
      relationshipId: relationships.get(CASES[2])!,
    }),
  )
  try {
    expect(await waitForBlockedWriter()).not.toHaveLength(0)
  } finally {
    release()
    control.wait = null
    control.captured = null
  }
  await preparing
  await revoking
  await refuses(
    as('handler', (tx) => downloadTenantExitArtifactIn(tx, actor('handler'), r.id)),
    /authority_changed/,
  )
})
it('rechecks wall-clock expiry after capture and saves no stale-authority artifact', async () => {
  const id = CASES[3]
  await as('chief', (tx) =>
    revokeCaseAssignment(drizzleExecutor(tx), deps, {
      organizationId: ORG,
      issuerUserId: people.chief,
      caseId: id,
      relationshipId: relationships.get(id)!,
    }),
  )
  await as('chief', (tx) =>
    assignCase(drizzleExecutor(tx), deps, {
      organizationId: ORG,
      issuerUserId: people.chief,
      caseId: id,
      assigneeUserId: people.handler,
      effectiveAt: new Date(Date.now() - 1000),
      expiresAt: new Date(Date.now() + 2000),
    }),
  )
  const r = await request([id])
  let release!: () => void
  control.wait = new Promise<void>((resolve) => (release = resolve))
  const captured = new Promise<void>((resolve) => (control.captured = resolve))
  const work = as('handler', (tx) => prepareTenantExitArtifactIn(tx, actor('handler'), r.id))
  await captured
  await delay(2300)
  release()
  control.wait = null
  control.captured = null
  await refuses(work, /authority_changed/)
  expect(
    (
      await operator.query(
        'SELECT count(*)::int count FROM ue_tenant_exit_artifacts WHERE request_id=$1',
        [r.id],
      )
    ).rows[0].count,
  ).toBe(0)
  expect(
    (await operator.query('SELECT status FROM ue_tenant_exit_requests WHERE id=$1', [r.id])).rows[0]
      .status,
  ).toBe('requested')
})

it('serializes concurrent same-operation requests, artifact preparation and self receipts exactly once', async () => {
  const operation = randomUUID(),
    requests = await Promise.all([
      request([CASES[0]], 'handler', operation),
      request([CASES[0]], 'handler', operation),
    ])
  expect(requests[0].id).toBe(requests[1].id)
  const id = requests[0].id
  const prepared = await Promise.all([
    as('handler', (tx) => prepareTenantExitArtifactIn(tx, actor('handler'), id)),
    as('handler', (tx) => prepareTenantExitArtifactIn(tx, actor('handler'), id)),
  ])
  expect(prepared[0].artifactId).toBe(prepared[1].artifactId)
  expect(
    (
      await operator.query(
        'SELECT count(*)::int count FROM ue_tenant_exit_artifacts WHERE request_id=$1',
        [id],
      )
    ).rows[0].count,
  ).toBe(1)
  const file = await as('handler', (tx) => downloadTenantExitArtifactIn(tx, actor('handler'), id))
  const proof = {
    artifactId: file.artifactId,
    sha256: file.sha256,
    bytes: file.bytes.length,
    downloadToken: file.downloadToken,
    confirmation: 'downloaded_and_digest_verified',
  }
  const receipts = await Promise.all([
    as('handler', (tx) => acknowledgeTenantExitTransferIn(tx, actor('handler'), id, proof)),
    as('handler', (tx) => acknowledgeTenantExitTransferIn(tx, actor('handler'), id, proof)),
  ])
  expect(receipts.map((x) => x.status)).toEqual(['transfer_recorded', 'transfer_recorded'])
  const audits = (
    await operator.query(
      `SELECT action,count(*)::int count FROM audit_logs WHERE resource_id=$1 OR details->>'requestId'=$1 GROUP BY action`,
      [id],
    )
  ).rows
  for (const action of [
    'tenant_exit.request.created',
    'tenant_exit.artifact.prepared',
    'tenant_exit.request.partial_ready',
    'tenant_exit.request.transfer_recorded',
  ])
    expect(audits.find((r) => r.action === action)?.count).toBe(1)
})
it('does not promote a raw fake receipt event to a verified transfer', async () => {
  const r = await request([CASES[0]])
  await as('handler', (tx) => prepareTenantExitArtifactIn(tx, actor('handler'), r.id))
  await as('handler', (tx) =>
    persistAtomicAudit(tx, {
      ...actor('handler'),
      action: 'tenant_exit.request.transfer_recorded',
      resourceType: 'ue_tenant_exit_requests',
      resourceId: r.id,
      details: {
        requestId: r.id,
        receiptProof: { purpose: 'ue_tenant_exit_self_receipt_v1', seal: 'forged' },
      },
    }),
  )
  const result = await as('handler', (tx) => getTenantExitRequestIn(tx, actor('handler'), r.id))
  expect(result.status).toBe('blocked')
  expect(result.blockReason).toBe('receipt_verification_failed')
  expect(result.transfer).toBeNull()
})
it('keeps requester privacy even when an unrelated permissive runtime policy is broad', async () => {
  const r = await request()
  const policyInstaller = await openRestrictedNativeInstaller(process.env.UE_NATIVE_OPERATOR_URL!)
  try {
    await policyInstaller.asOwner((owner) => owner.query(
      'CREATE POLICY fixture_permissive_exit ON public.ue_tenant_exit_requests AS PERMISSIVE FOR ALL TO union_eyes_runtime USING(true) WITH CHECK(true)',
    ))
    for (const who of ['member', 'outsider', 'unrelated'] as const) {
      await refuses(
        as(who, (tx) => getTenantExitRequestIn(tx, actor(who), r.id)),
        /not_found/,
      )
      expect(
        await as(
          who,
          async (tx) =>
            (
              await drizzleExecutor(tx).query(
                'SELECT id FROM public.ue_tenant_exit_requests WHERE id=$1::uuid',
                [r.id],
              )
            ).rows,
        ),
      ).toEqual([])
    }
    await refuses(
      as('handler', (tx) =>
        tx.execute(
          sql`UPDATE ue_tenant_exit_requests SET user_id=${people.unrelated} WHERE id=${r.id}::uuid`,
        ),
      ),
      /TENANT_EXIT_VERIFIED_REQUESTER_REQUIRED|row-level security|TENANT_EXIT_TRANSITION_REFUSED/,
    )
  } finally {
    try {
      await policyInstaller.asOwner((owner) => owner.query('DROP POLICY IF EXISTS fixture_permissive_exit ON public.ue_tenant_exit_requests'))
    } finally { await policyInstaller.dispose() }
  }
})
