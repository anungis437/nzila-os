/** Actual restricted session/RLS/transaction/owned-file protocol proof. No
 * institutional controller/retention adoption, external delivery, live deletion,
 * fresh canonical or served HTTP claim. Explicit ports: native canonical request
 * transport, source-read pause and mandatory-audit outage; real authority executes. */
import { randomUUID, createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import pg from 'pg'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { sql } from 'drizzle-orm'
import { beforeAll, afterAll, it, expect, vi } from 'vitest'
import type { RLSTx } from '@/lib/db/with-rls-context'
import {
  withCanonicalTenantScope,
  canonicalTenantPrincipal,
  nestedCanonicalTenantScope,
} from '@/lib/db/canonical-transaction-scope'
import {
  withNativeCanonicalActor,
  createNativeCanonicalSession,
  nativeActionUrl,
  installNativeBusinessContext,
  closeNativeCanonicalSessions,
} from '@/scripts/runtime/native-canonical-fixture'
import { seedDeclaredCanonicalActor } from './native-declared-actor'
import { openRestrictedNativeInstaller } from './native-restricted-installer'
import { serializeRawDates } from '@/db/driver-dates'
const control = vi.hoisted(() => ({
  failAudit: false,
  captured: null as null | (() => void),
  wait: null as Promise<void> | null,
}))
vi.mock('@/lib/procedural-rules/case-source', async (original) => {
  const actual = await original<typeof import('@/lib/procedural-rules/case-source')>()
  return {
    ...actual,
    loadProcedureParentIn: async (...args: Parameters<typeof actual.loadProcedureParentIn>) => {
      const result = await actual.loadProcedureParentIn(...args)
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
      const principal = canonicalTenantPrincipal()
      if (!principal) throw Error('Actual native canonical session required')
      return principal
    },
  }
})
vi.mock('@/lib/db/with-rls-context', () => ({
  withRLSContext: async (first: unknown, second?: (tx: RLSTx) => Promise<unknown>) => {
    const principal = canonicalTenantPrincipal(),
      fn = typeof first === 'function' ? first : second
    if (!principal || !fn) throw Error('Actual native transaction required')
    const result = await nestedCanonicalTenantScope(
      principal.userId,
      principal.organizationId,
      fn as never,
    )
    if (!result.nested) throw Error('Native nested transaction required')
    return result.value
  },
}))
vi.mock('@/lib/api/framework', async () => {
  const errors = await import('@/lib/api/errors')
  return {
    ...errors,
    withApi:
      (_options: unknown, handler: (ctx: unknown) => Promise<unknown>) =>
      async (request: Request, { params }: { params: Promise<Record<string, string>> }) => {
        const principal = canonicalTenantPrincipal()
        if (!principal) throw Error('Actual native session required')
        return handler({
          request,
          params: await params,
          body: request.method === 'GET' ? undefined : await request.clone().json(),
          userId: principal.userId,
          organizationId: principal.organizationId,
        })
      },
  }
})
vi.mock('@/lib/api/with-api', async () => {
  // Both production route import paths use the same declared native transport port.
  const { withApi } = await import('@/lib/api/framework')
  return { withApi }
})
vi.mock('@/lib/audit/atomic-audit', async (original) => {
  const actual = await original<typeof import('@/lib/audit/atomic-audit')>()
  return {
    ...actual,
    persistAtomicAudit: async (...args: Parameters<typeof actual.persistAtomicAudit>) => {
      await actual.persistAtomicAudit(...args)
      if (control.failAudit && args[1].action.startsWith('institution_exit.'))
        throw Error('injected metadata audit outage')
    },
  }
})
import {
  openInstitutionExitIn,
  readInstitutionExitIn,
  listInstitutionExitsIn,
  assessInstitutionExitIn,
  checkpointInstitutionExitIn,
  cancelInstitutionExitIn,
  recordOwnedDeletionObservationIn,
  observeInstitutionExitCaseIn,
} from '@/lib/institution-exit/service'
import { ensureOwnDirectoryProfile } from '@/lib/members/own-directory-profile'
import { requireCaseFilingCapacity } from '@/lib/cases/case-authorization'
import { createClaim } from '@/db/queries/claims-queries'
import { UserRole } from '@/lib/auth/roles'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import {
  adoptGuardedIssuanceRule,
  type GuardedWithin,
} from '@/scripts/bootstrap-v2/runtime-guarded-case-fixtures'
import { DEFAULT_ISSUANCE_TEMPLATES } from '@/lib/authority/issuance'
import { activeMembershipSource } from '@/lib/authority/store/active-membership-source'
import { drizzleExecutor } from '@/lib/authority/store/route-adapter'
import {
  requestIssuanceApproval,
  issueMandate,
  acceptInstrument,
  assignCase,
  revokeCaseAssignment,
} from '@/lib/authority/store/lifecycle'
import { recordApprovalDecision } from '@/lib/authority/store/mutations'
import { PATCH as updateCase } from '@/app/api/cases/[caseId]/route'
import { POST as formalizeCase } from '@/app/api/cases/[caseId]/escalate/route'
import { NextRequest } from 'next/server'
import { setTimeout as delay } from 'node:timers/promises'
import {
  createOwnedSyntheticExitTarget,
  verifyOwnedSyntheticDeletion,
} from '@/lib/institution-exit/owned-deletion-protocol'
const ORG = randomUUID(),
  FOREIGN = randomUUID(),
  PLATFORM = '00000000-0000-0000-0000-000000000000'
const people = {
  member: randomUUID(),
  other: randomUUID(),
  foreign: randomUUID(),
  title: randomUUID(),
  executive: randomUUID(),
  officer: randomUUID(),
  handler: randomUUID(),
  president: randomUUID(),
  vice: randomUUID(),
  treasurer: randomUUID(),
  chief: randomUUID(),
}
const roles = {
  member: 'member',
  other: 'member',
  foreign: 'member',
  title: 'admin',
  executive: 'executive',
  officer: 'officer',
  handler: 'steward',
  president: 'president',
  vice: 'vice_president',
  treasurer: 'secretary_treasurer',
  chief: 'chief_steward',
}
const CASES: { id: string; internalId: string }[] = [],
  relationships = new Map<string, string>()
let foreignCase: string
type Who = keyof typeof people
const actor = (who: Who) => ({
  userId: people[who],
  organizationId: who === 'foreign' ? FOREIGN : who === 'executive' ? PLATFORM : ORG,
})
let operator: pg.Client,
  runtime: ReturnType<typeof postgres>,
  installer: Awaited<ReturnType<typeof openRestrictedNativeInstaller>> | undefined
const bound = <T>(
  binding: Parameters<typeof installNativeBusinessContext>[1],
  work: (tx: RLSTx) => Promise<T>,
) =>
  drizzle(runtime).transaction(async (raw) => {
    const tx = raw as unknown as RLSTx
    await tx.execute(sql`SET LOCAL ROLE union_eyes_runtime`)
    await installNativeBusinessContext((s) => tx.execute(s), binding)
    return withCanonicalTenantScope(tx, binding, work)
  })
const as = <T>(who: Who, work: (tx: RLSTx) => Promise<T>) =>
  withNativeCanonicalActor(people[who], actor(who).organizationId, (binding) =>
    bound(binding, work),
  )
const input = (who: Who = 'member') => ({
  operationId: randomUUID(),
  targetOrganizationId: actor(who).organizationId,
  reason: 'Synthetic institution metadata request',
  declaredObjects: [],
})
const request = (who: Who = 'member') =>
  as(who, (tx) => openInstitutionExitIn(tx, actor(who), input(who)))
const declaredRequest = (
  who: Who,
  refs: { kind: 'primary_case' | 'formal_grievance'; id: string }[],
) =>
  as(who, (tx) => openInstitutionExitIn(tx, actor(who), { ...input(who), declaredObjects: refs }))
const observe = (
  who: Who,
  requestId: string,
  kind: 'primary_case' | 'formal_grievance',
  id: string,
  operationId = randomUUID(),
) =>
  as(who, (tx) =>
    observeInstitutionExitCaseIn(tx, actor(who), requestId, { operationId, kind, id }),
  )
async function waitForBlock(readerPid: number, writerPid: () => number) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const pid = writerPid()
    if (
      pid > 0 &&
      (
        await operator.query('SELECT $1::int=ANY(pg_blocking_pids($2::int)) blocked', [
          readerPid,
          pid,
        ])
      ).rows[0].blocked
    )
      return
    await delay(25)
  }
  throw Error('Actual canonical writer did not wait for metadata reader')
}
async function graph(label: string, pids: number[], sourceCaseId?: string) {
  const rows = (
    await operator.query(
      `SELECT l.pid,l.locktype,l.mode,l.granted,l.classid::text,l.objid::text,pg_blocking_pids(l.pid) blocked_by FROM pg_locks l WHERE l.pid=ANY($1::int[]) AND l.locktype='advisory' ORDER BY l.pid,l.granted,l.classid,l.objid`,
      [pids],
    )
  ).rows
  expect(rows.some((row) => row.granted === false)).toBe(true)
  if (sourceCaseId) {
    const key = BigInt.asUintN(
      64,
      BigInt(
        (
          await operator.query('SELECT hashtextextended($1,0)::text key', [
            'ue.case-mail.resource:' + sourceCaseId,
          ])
        ).rows[0].key,
      ),
    )
    const classid = (key >> 32n).toString(),
      objid = (key & 0xffffffffn).toString()
    expect(
      rows.some(
        (row) =>
          row.pid === pids[0] &&
          row.granted === true &&
          row.classid === classid &&
          row.objid === objid,
      ),
    ).toBe(true)
    expect(
      rows.some(
        (row) =>
          row.pid === pids[1] &&
          row.granted === false &&
          row.classid === classid &&
          row.objid === objid,
      ),
    ).toBe(true)
  }
  const directory = process.env.UE_NATIVE_GRAPH_OUTPUT_DIR
  if (directory) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    writeFileSync(
      path.join(directory, label + '.json'),
      JSON.stringify({ label, rows }, null, 2) + '\n',
      { mode: 0o600 },
    )
  }
}
function causes(error: unknown) {
  let value = error as { message?: string; cause?: unknown } | null,
    text = ''
  for (let n = 0; value && n < 10; n++, value = value.cause as typeof value)
    text += ' ' + value.message
  return text
}
async function refuses(work: Promise<unknown>, pattern: RegExp) {
  const error = await work.then(
    () => null,
    (error) => error,
  )
  expect(error).not.toBeNull()
  expect(causes(error)).toMatch(pattern)
}
beforeAll(async () => {
  const operatorUrl = process.env.UE_NATIVE_OPERATOR_URL
  if (!operatorUrl || operatorUrl !== process.env.UE_AUTHORITY_COMBINED_URL)
    throw Error('Explicit owned combined operator required')
  const target = new URL(operatorUrl)
  if (
    !['127.0.0.1', 'localhost'].includes(target.hostname) ||
    !/^\/ue_native_/.test(target.pathname)
  )
    throw Error('Owned canonical native clone required')
  const urls = [
    'UE_NATIVE_RUNTIME_URL',
    'UE_NATIVE_SYSTEM_URL',
    'AUTH_DATABASE_URL',
    'AUTH_SYSTEM_DATABASE_URL',
  ].map((key) => new URL(process.env[key] || 'invalid'))
  if (
    new Set(urls.map((url) => url.username)).size !== 4 ||
    urls.some(
      (url) =>
        url.host !== target.host ||
        url.pathname !== target.pathname ||
        url.username === target.username ||
        !url.password,
    )
  )
    throw Error('Four distinct actual native identities required')
  vi.stubEnv('EVIDENCE_SEAL_KEY', 'b'.repeat(64))
  vi.stubEnv('NAR_SIGNING_SECRET', 'owned-synthetic-institution-exit-case-check-secret')
  installer = await openRestrictedNativeInstaller(operatorUrl)
  await installer.asOwner(async (owner) => {
    const existing = (
      await owner.query("SELECT to_regclass('public.ue_institution_exit_requests') AS present")
    ).rows[0]?.present
    if (!existing) {
      await owner.query(
        readFileSync(
          new URL(
            '../migrations-platform/0119_institution_exit_metadata_protocol.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      )
      await owner.query(
        readFileSync(
          new URL(
            '../migrations-cache/0085_institution_exit_metadata_rls_closure.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      )
    }
  })
  operator = new pg.Client({ connectionString: operatorUrl })
  await operator.connect()
  runtime = postgres(nativeActionUrl('union_eyes_runtime'), { max: 6, onnotice: () => undefined })
  serializeRawDates(runtime)
  for (const org of [ORG, FOREIGN, PLATFORM])
    await operator.query(
      `INSERT INTO organizations(id,name,slug,organization_type,hierarchy_path,hierarchy_level,sectors,clc_affiliated,member_count,active_member_count,settings,features_enabled,status,created_at,updated_at,remittance_day) VALUES($1,'Synthetic exit metadata',$2,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1) ON CONFLICT(id) DO NOTHING`,
      [org, 'institution-metadata-' + org],
    )
  for (const who of Object.keys(people) as Who[])
    await seedDeclaredCanonicalActor(operator, people[who], actor(who).organizationId, roles[who], {
      systemAdmin: who === 'executive',
    })
  for (const who of ['member', 'handler', 'foreign'] as const)
    await as(who, (tx) =>
      ensureOwnDirectoryProfile(tx, {
        ...actor(who),
        role: who === 'handler' ? UserRole.STEWARD : UserRole.MEMBER,
        email: `native-actor-${createHash('sha256').update(people[who]).digest('hex').slice(0, 24)}@example.test`,
        firstName: 'Synthetic',
        lastName: 'Exit',
        isSystemAdmin: false,
      }),
    )
  async function create(who: 'member' | 'foreign', label: string) {
    return as(who, async (tx) => {
      await requireCaseFilingCapacity(tx, actor(who), 'member')
      const row = await createClaim(
        {
          organizationId: actor(who).organizationId,
          memberId: people[who],
          claimType: 'workplace_safety',
          description: label,
          status: 'submitted',
          priority: 'medium',
          isAnonymous: false,
        },
        tx,
      )
      await persistAtomicAudit(tx, {
        ...actor(who),
        action: 'claim.create',
        resourceType: 'claims',
        resourceId: row.claimId,
        details: { event: 'SYNTHETIC_METADATA_AUTHORITY_CASE' },
      })
      return { id: row.claimId, internalId: row.id }
    })
  }
  for (let n = 0; n < 3; n++)
    CASES.push(await create('member', 'Synthetic metadata authority reference ' + n))
  foreignCase = (await create('foreign', 'Foreign metadata authority reference')).id
  const within: GuardedWithin = (principal, operation) =>
    as(
      (Object.keys(people) as Who[]).find((who) => people[who] === principal.userId)!,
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
      (value) => value.domain === domain && value.operation === operation,
    )!
    await adoptGuardedIssuanceRule(within, party, template)
  }
  const deps = { memberships: activeMembershipSource },
    grant = {
      id: randomUUID(),
      organizationId: ORG,
      issuerUserId: people.president,
      holderUserId: people.chief,
      kind: 'supervisory' as const,
      powers: ['read', 'assign'],
      scope: { resourceIds: CASES.map((row) => row.id) },
      sourceInstrument: 'Synthetic owned metadata authority fixture only',
      effectiveAt: new Date(Date.now() - 1000),
      expiresAt: new Date(Date.now() + 3600000),
    }
  const approval = await as('president', (tx) =>
    requestIssuanceApproval(drizzleExecutor(tx), deps, {
      ...grant,
      instrumentId: grant.id,
      namedApproverIds: [people.treasurer],
    }),
  )
  await as('treasurer', (tx) =>
    recordApprovalDecision(drizzleExecutor(tx), deps, {
      organizationId: ORG,
      approvalRequestId: approval,
      approverUserId: people.treasurer,
      decision: 'approved',
    }),
  )
  await as('president', (tx) =>
    issueMandate(drizzleExecutor(tx), deps, { ...grant, approvalRequestId: approval }),
  )
  await as('chief', (tx) =>
    acceptInstrument(drizzleExecutor(tx), {
      organizationId: ORG,
      instrumentType: 'mandate',
      instrumentId: grant.id,
      holderUserId: people.chief,
    }),
  )
  for (const row of CASES)
    relationships.set(
      row.id,
      await as('chief', (tx) =>
        assignCase(drizzleExecutor(tx), deps, {
          organizationId: ORG,
          issuerUserId: people.chief,
          caseId: row.id,
          assigneeUserId: people.handler,
          effectiveAt: grant.effectiveAt,
          expiresAt: grant.expiresAt,
        }),
      ),
    )
  // A second actual assignment lets the source writer use a different principal.
  await as('chief', (tx) =>
    assignCase(drizzleExecutor(tx), deps, {
      organizationId: ORG,
      issuerUserId: people.chief,
      caseId: CASES[0].id,
      assigneeUserId: people.officer,
      effectiveAt: grant.effectiveAt,
      expiresAt: grant.expiresAt,
    }),
  )
}, 180000)
afterAll(async () => {
  await runtime?.end({ timeout: 5 })
  await closeNativeCanonicalSessions()
  await installer?.dispose()
  await operator?.end()
  vi.unstubAllEnvs()
}, 30000)
it('records own canonical metadata and actual platform executive metadata, preserving all blocked/unknown boundaries', async () => {
  const row = await request()
  expect(row.status).toBe('blocked')
  expect(row.coverage).toBe('unknown')
  expect(row.organizationComplete).toBe(false)
  expect(row.receipts).toEqual([])
  const assessed = await as('member', (tx) =>
    assessInstitutionExitIn(tx, actor('member'), row.id, { operationId: randomUUID() }),
  )
  expect(assessed.blockers).toHaveLength(6)
  expect(assessed.receipts[0].observation).toMatchObject({
    kind: 'assessment',
    deletionAllowed: false,
  })
  await refuses(
    as('title', (tx) =>
      openInstitutionExitIn(tx, actor('title'), {
        ...input('title'),
        targetOrganizationId: FOREIGN,
      }),
    ),
    /scope_denied/,
  )
  const platform = await as('executive', (tx) =>
    openInstitutionExitIn(tx, actor('executive'), {
      ...input('executive'),
      targetOrganizationId: FOREIGN,
    }),
  )
  expect(platform.organizationId).toBe(PLATFORM)
  expect(platform.targetOrganizationId).toBe(FOREIGN)
  expect(platform.externalTransferVerified).toBe(false)
})
it('keeps metadata private to the named user and acting organization; SYSTEM has no content or metadata grant', async () => {
  const row = await request()
  for (const who of ['other', 'foreign'] as const)
    await refuses(
      as(who, (tx) => readInstitutionExitIn(tx, actor(who), row.id)),
      /not_found/,
    )
  const system = new pg.Client({ connectionString: process.env.UE_NATIVE_SYSTEM_URL })
  await system.connect()
  try {
    await refuses(
      system.query('SELECT * FROM public.ue_institution_exit_requests'),
      /permission denied/,
    )
  } finally {
    await system.end()
  }
  const page = await as('member', (tx) => listInstitutionExitsIn(tx, actor('member')))
  expect(page.items.some((item) => item.id === row.id)).toBe(true)
  expect(
    page.items.every((item) => item.receipts === null && item.receiptHistory === 'not_loaded'),
  ).toBe(true)
})
it('serializes concurrent exact operations into one request and one recovery receipt', async () => {
  const body = input(),
    requests = await Promise.all([
      as('member', (tx) => openInstitutionExitIn(tx, actor('member'), body)),
      as('member', (tx) => openInstitutionExitIn(tx, actor('member'), body)),
    ])
  expect(requests[0].id).toBe(requests[1].id)
  const operationId = randomUUID()
  const replies = await Promise.all([
    as('member', (tx) =>
      checkpointInstitutionExitIn(tx, actor('member'), requests[0].id, { operationId }),
    ),
    as('member', (tx) =>
      checkpointInstitutionExitIn(tx, actor('member'), requests[0].id, { operationId }),
    ),
  ])
  expect(replies.map((row) => row.receipts.length)).toEqual([1, 1])
  const audits = (
    await operator.query(
      "SELECT count(*)::int n FROM public.audit_logs WHERE organization_id=$1 AND action='institution_exit.receipt.recovery_checkpoint' AND details->>'operationId'=$2",
      [ORG, operationId],
    )
  ).rows[0].n
  expect(audits).toBe(1)
  await refuses(
    as('member', (tx) =>
      openInstitutionExitIn(tx, actor('member'), { ...body, reason: 'different payload' }),
    ),
    /conflict/,
  )
})
it('rolls request and receipt state back when actual mandatory audit settlement fails', async () => {
  const body = input()
  control.failAudit = true
  try {
    await refuses(
      as('member', (tx) => openInstitutionExitIn(tx, actor('member'), body)),
      /injected metadata audit outage/,
    )
  } finally {
    control.failAudit = false
  }
  expect(
    (
      await operator.query(
        'SELECT count(*)::int n FROM public.ue_institution_exit_requests WHERE operation_id=$1',
        [body.operationId],
      )
    ).rows[0].n,
  ).toBe(0)
  const row = await request()
  control.failAudit = true
  try {
    await refuses(
      as('member', (tx) =>
        assessInstitutionExitIn(tx, actor('member'), row.id, { operationId: randomUUID() }),
      ),
      /injected metadata audit outage/,
    )
  } finally {
    control.failAudit = false
  }
  expect(
    (await as('member', (tx) => readInstitutionExitIn(tx, actor('member'), row.id))).receipts,
  ).toEqual([])
})
it('rejects raw genesis without same-transaction audit and retains originals and coupled audit', async () => {
  const id = randomUUID()
  await refuses(
    as('member', (tx) =>
      tx.execute(
        sql`INSERT INTO public.ue_institution_exit_requests(id,organization_id,user_id,target_organization_id,operation_id,purpose,reason,declared_objects,phase,created_at,updated_at) VALUES(${id}::uuid,${ORG}::uuid,${people.member},${ORG}::uuid,${randomUUID()}::uuid,'ue_institution_exit_metadata_v1','raw absent audit','[]'::jsonb,'open',now(),now())`,
      ),
    ),
    /INSTITUTION_EXIT_MANDATORY_ATOMIC_AUDIT_REQUIRED/,
  )
  const row = await request(),
    assessed = await as('member', (tx) =>
      assessInstitutionExitIn(tx, actor('member'), row.id, { operationId: randomUUID() }),
    )
  await refuses(
    as('member', (tx) =>
      tx.execute(
        sql`UPDATE public.ue_institution_exit_requests SET reason='rewrite' WHERE id=${row.id}::uuid`,
      ),
    ),
    /INSTITUTION_EXIT_TRANSITION_REFUSED/,
  )
  await refuses(
    as('member', (tx) =>
      tx.execute(
        sql`DELETE FROM public.ue_institution_exit_receipts WHERE id=${assessed.receipts[0].id}::uuid`,
      ),
    ),
    /permission denied|INSTITUTION_EXIT_RECORD_RETAINED/,
  )
  const statement =
    "UPDATE public.audit_logs SET details='{}' WHERE organization_id=$1 AND action='institution_exit.request.created' AND resource_id=$2"
  // FORCE RLS correctly hides the row from the restricted owner; a zero-row
  // write cannot prove that a row trigger fired.
  expect(
    (await installer!.asOwner((owner) => owner.query(statement, [ORG, row.id]))).rowCount,
  ).toBe(0)
  expect(
    (
      await operator.query(
        "SELECT count(*)::int n FROM public.audit_logs WHERE organization_id=$1 AND action='institution_exit.request.created' AND resource_id=$2",
        [ORG, row.id],
      )
    ).rows[0].n,
  ).toBe(1)
  // The fixture operator bypasses row visibility only to exercise the actual
  // retained-row guard. Its failed statement changes no audit bytes.
  await refuses(operator.query(statement, [ORG, row.id]), /INSTITUTION_EXIT_AUDIT_RETAINED/)
  expect(
    (await as('member', (tx) => readInstitutionExitIn(tx, actor('member'), row.id))).receipts,
  ).toHaveLength(1)
})
it('keeps restrictive requester policies effective even with deliberately broad permissive policies', async () => {
  const row = await request()
  await installer!.asOwner(async (owner) => {
    for (const table of ['ue_institution_exit_requests', 'ue_institution_exit_receipts'])
      await owner.query(
        `CREATE POLICY fixture_broad_metadata ON public.${table} FOR ALL TO union_eyes_runtime USING(true) WITH CHECK(true)`,
      )
  })
  try {
    await refuses(
      as('other', (tx) => readInstitutionExitIn(tx, actor('other'), row.id)),
      /not_found/,
    )
    await refuses(
      as('foreign', (tx) => openInstitutionExitIn(tx, actor('member'), input())),
      /actor does not match|DENIED|scope_denied/,
    )
  } finally {
    await installer!.asOwner(async (owner) => {
      for (const table of ['ue_institution_exit_requests', 'ue_institution_exit_receipts'])
        await owner.query(`DROP POLICY fixture_broad_metadata ON public.${table}`)
    })
  }
})
it('persists real owned-file conditional deletion uncertainty then verifies absence on exact recovery', async () => {
  const row = await request(),
    fixture = await createOwnedSyntheticExitTarget({ ...actor('member'), requestId: row.id })
  try {
    const object = await fixture.createObject(Buffer.from('owned synthetic fixture only')),
      plan = {
        objectId: object.objectId,
        expectedETag: object.etag,
        deletionOperationId: randomUUID(),
        attempt: 1,
      }
    fixture.loseNextDeleteAcknowledgement()
    const record = (observation: Parameters<typeof recordOwnedDeletionObservationIn>[3]) =>
      as('member', (tx) =>
        recordOwnedDeletionObservationIn(tx, actor('member'), row.id, observation),
      )
    expect(await verifyOwnedSyntheticDeletion(fixture.target, plan, record)).toBe('uncertain')
    expect(await fixture.inspect(object.objectId)).toBeNull()
    expect(
      await verifyOwnedSyntheticDeletion(fixture.target, { ...plan, attempt: 2 }, record),
    ).toBe('verified_absent')
    const observed = await as('member', (tx) => readInstitutionExitIn(tx, actor('member'), row.id))
    expect(
      observed.receipts.map((receipt) => (receipt.observation as { outcome: string }).outcome),
    ).toEqual(['started', 'uncertain', 'started', 'verified_absent'])
    expect(observed.liveDeletion).toBe('disabled')
    expect(observed.organizationComplete).toBe(false)
  } finally {
    await fixture.dispose()
  }
})
it('a replacement object blocks exact ETag deletion, and cancelled requests cannot gain new receipts', async () => {
  const row = await request(),
    fixture = await createOwnedSyntheticExitTarget({ ...actor('member'), requestId: row.id })
  try {
    const object = await fixture.createObject(Buffer.from('old synthetic bytes'))
    fixture.replaceAfterNextHead(Buffer.from('new bytes must survive'))
    const outcome = await verifyOwnedSyntheticDeletion(
      fixture.target,
      {
        objectId: object.objectId,
        expectedETag: object.etag,
        deletionOperationId: randomUUID(),
        attempt: 1,
      },
      (observation) =>
        as('member', (tx) =>
          recordOwnedDeletionObservationIn(tx, actor('member'), row.id, observation),
        ),
    )
    expect(outcome).toBe('blocked_etag')
    expect((await fixture.inspect(object.objectId))?.bytes.toString()).toBe(
      'new bytes must survive',
    )
    await as('member', (tx) => cancelInstitutionExitIn(tx, actor('member'), row.id))
    await refuses(
      as('member', (tx) =>
        checkpointInstitutionExitIn(tx, actor('member'), row.id, { operationId: randomUUID() }),
      ),
      /conflict/,
    )
  } finally {
    await fixture.dispose()
  }
})
it('observes only actual declared-case authority with sealed source/version and exact operation replay', async () => {
  const source = CASES[0],
    row = await declaredRequest('handler', [{ kind: 'primary_case', id: source.id }]),
    operationId = randomUUID()
  const result = await observe('handler', row.id, 'primary_case', source.id, operationId),
    receipt = result.receipts[0].observation
  expect(receipt).toMatchObject({
    kind: 'case_authority_observation',
    authority: 'present_at_checked_instant',
    caseKind: 'primary_case',
    caseId: source.id,
    sourceBindingSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    sourceVersionSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    contentExported: false,
    currentContentAuthority: 'must_recheck',
    attachmentCoverage: 'not_evaluated',
  })
  expect(JSON.stringify(receipt)).not.toContain('Synthetic metadata authority reference')
  expect(
    (await observe('handler', row.id, 'primary_case', source.id, operationId)).receipts,
  ).toEqual(result.receipts)
  await refuses(observe('handler', row.id, 'primary_case', randomUUID()), /scope_denied/)
  const platform = await as('executive', (tx) =>
    openInstitutionExitIn(tx, actor('executive'), {
      ...input('executive'),
      targetOrganizationId: ORG,
      declaredObjects: [{ kind: 'primary_case', id: source.id }],
    }),
  )
  await refuses(observe('executive', platform.id, 'primary_case', source.id), /scope_denied/)
})
it('collapses foreign/missing/unreadable/wrong-model references and handles the actual governed formal continuation explicitly', async () => {
  const source = CASES[1],
    missing = randomUUID(),
    refs = [
      { kind: 'primary_case' as const, id: foreignCase },
      { kind: 'primary_case' as const, id: missing },
      { kind: 'primary_case' as const, id: source.internalId },
      { kind: 'formal_grievance' as const, id: source.id },
    ]
  const row = await declaredRequest('handler', refs)
  for (const ref of refs) {
    const result = await observe('handler', row.id, ref.kind, ref.id)
    expect(result.receipts.at(-1)?.observation).toMatchObject({
      authority: 'not_available',
      sourceBindingSha256: null,
      sourceVersionSha256: null,
      decisionSha256: null,
      contentExported: false,
    })
  }
  const unrelated = await declaredRequest('other', [{ kind: 'primary_case', id: source.id }])
  expect(
    (await observe('other', unrelated.id, 'primary_case', source.id)).receipts[0].observation,
  ).toMatchObject({ authority: 'not_available', sourceBindingSha256: null })
  const formal = await as('handler', () =>
    formalizeCase(
      new NextRequest('http://localhost/api/cases/' + source.id + '/escalate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
      { params: Promise.resolve({ caseId: source.id }) },
    ),
  )
  expect(formal).toMatchObject({
    claim: { resolutionOutcome: 'escalated_to_grievance' },
    grievance: { id: source.id },
  })
  const continuation = await declaredRequest('handler', [
    { kind: 'primary_case', id: source.id },
    { kind: 'formal_grievance', id: source.id },
  ])
  expect(
    (await observe('handler', continuation.id, 'primary_case', source.id)).receipts[0].observation,
  ).toMatchObject({ authority: 'not_available' })
  expect(
    (await observe('handler', continuation.id, 'formal_grievance', source.id)).receipts.at(-1)
      ?.observation,
  ).toMatchObject({
    authority: 'present_at_checked_instant',
    caseKind: 'formal_grievance',
    sourceVersionSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
  })
})
it('holds the actual source version through capture while the production case writer waits, then observes its next committed version', async () => {
  const source = CASES[0],
    row = await declaredRequest('handler', [{ kind: 'primary_case', id: source.id }]),
    writerSession = await createNativeCanonicalSession(people.officer, ORG)
  let release!: () => void,
    signal!: () => void,
    startWriter!: () => void,
    writerBound!: () => void,
    readerPid = 0,
    writerPid = 0
  const held = new Promise<void>((resolve) => (release = resolve)),
    captured = new Promise<void>((resolve) => (signal = resolve)),
    writerStart = new Promise<void>((resolve) => (startWriter = resolve)),
    writerReady = new Promise<void>((resolve) => (writerBound = resolve))
  control.wait = held
  control.captured = signal
  let reader: Promise<Awaited<ReturnType<typeof observeInstitutionExitCaseIn>>> | undefined,
    writer: Promise<unknown> | undefined
  try {
    // Issue the writer's real bridge before the reader takes its principal lock.
    // A bridge INSERT is itself a principal writer; it cannot prove a case-write wait.
    writer = writerSession.withBinding(async (binding) => {
      writerBound()
      await writerStart
      return bound(binding, async (tx) => {
        writerPid = Number(
          (await drizzleExecutor(tx).query<{ pid: number }>('SELECT pg_backend_pid() pid')).rows[0]
            .pid,
        )
        return updateCase(
          new NextRequest('http://localhost/api/cases/' + source.id, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ description: 'Changed only after source observation commits' }),
          }),
          { params: Promise.resolve({ caseId: source.id }) },
        )
      })
    })
    await Promise.race([
      writerReady,
      writer.then(() => {
        throw Error('Writer completed before its actual binding gate')
      }),
    ])
    reader = as('handler', async (tx) => {
      readerPid = Number(
        (await drizzleExecutor(tx).query<{ pid: number }>('SELECT pg_backend_pid() pid')).rows[0]
          .pid,
      )
      return observeInstitutionExitCaseIn(tx, actor('handler'), row.id, {
        operationId: randomUUID(),
        kind: 'primary_case',
        id: source.id,
      })
    })
    await Promise.race([
      captured,
      reader.then(() => {
        throw Error('Observation completed before source capture gate')
      }),
    ])
    startWriter()
    await Promise.race([
      waitForBlock(readerPid, () => writerPid),
      writer.then(() => {
        throw Error('Actual case writer completed without waiting for source reader')
      }),
    ])
    await graph('actual119-source-observation-writer', [readerPid, writerPid], source.id)
    control.wait = null
    control.captured = null
    release()
    const first = await reader
    expect(await writer).toMatchObject({ updated: true, claimId: source.id })
    const next = await observe('handler', row.id, 'primary_case', source.id)
    const old = first.receipts[0].observation,
      newer = next.receipts.at(-1)!.observation
    expect(old).toMatchObject({ authority: 'present_at_checked_instant' })
    expect(newer).toMatchObject({ authority: 'present_at_checked_instant' })
    expect((newer as { sourceVersionSha256: string }).sourceVersionSha256).not.toBe(
      (old as { sourceVersionSha256: string }).sourceVersionSha256,
    )
  } finally {
    control.wait = null
    control.captured = null
    release()
    startWriter()
    await Promise.allSettled([reader, writer].filter(Boolean) as Promise<unknown>[])
    await writerSession.revoke()
  }
})
it('observes an actual assignment-revocation writer waiting, then records no continuing authority after revocation', async () => {
  const source = CASES[2],
    row = await declaredRequest('handler', [{ kind: 'primary_case', id: source.id }])
  let release!: () => void,
    signal!: () => void,
    readerPid = 0,
    writerPid = 0
  const held = new Promise<void>((resolve) => (release = resolve)),
    captured = new Promise<void>((resolve) => (signal = resolve))
  control.wait = held
  control.captured = signal
  let reader: Promise<unknown> | undefined, writer: Promise<unknown> | undefined
  try {
    reader = as('handler', async (tx) => {
      readerPid = Number(
        (await drizzleExecutor(tx).query<{ pid: number }>('SELECT pg_backend_pid() pid')).rows[0]
          .pid,
      )
      return observeInstitutionExitCaseIn(tx, actor('handler'), row.id, {
        operationId: randomUUID(),
        kind: 'primary_case',
        id: source.id,
      })
    })
    await Promise.race([
      captured,
      reader.then(() => {
        throw Error('Observation completed before source capture gate')
      }),
    ])
    writer = as('chief', async (tx) => {
      writerPid = Number(
        (await drizzleExecutor(tx).query<{ pid: number }>('SELECT pg_backend_pid() pid')).rows[0]
          .pid,
      )
      return revokeCaseAssignment(
        drizzleExecutor(tx),
        { memberships: activeMembershipSource },
        {
          organizationId: ORG,
          issuerUserId: people.chief,
          caseId: source.id,
          relationshipId: relationships.get(source.id)!,
        },
      )
    })
    await waitForBlock(readerPid, () => writerPid)
    await graph('actual119-case-authority-revocation', [readerPid, writerPid])
    control.wait = null
    control.captured = null
    release()
    await reader
    await writer
    const next = await observe('handler', row.id, 'primary_case', source.id)
    expect(next.receipts.at(-1)?.observation).toMatchObject({
      authority: 'not_available',
      sourceBindingSha256: null,
      sourceVersionSha256: null,
      currentContentAuthority: 'must_recheck',
    })
    expect(next.status).toBe('blocked')
    expect(next.organizationComplete).toBe(false)
  } finally {
    control.wait = null
    control.captured = null
    release()
    await Promise.allSettled([reader, writer].filter(Boolean) as Promise<unknown>[])
  }
})
