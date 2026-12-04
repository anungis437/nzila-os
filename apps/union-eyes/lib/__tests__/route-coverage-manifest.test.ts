import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { AUTH_MANDATORY_AUDIT_SERVICES, BALLOT_SECRECY_EXEMPT_ROUTES, COMPUTE_ONLY_ROUTES, READ_ONLY_POST_ROUTES, UNATTRIBUTABLE_WRITE_ROUTES, KERNEL_AUDITED_CALLS, KERNEL_GOVERNANCE_AUDITED_CALLS, KERNEL_AUDITED_WRITERS, delegatedRouteBoundaries, auditGap, kernelPending, scanRoutes, summarize } from '../../scripts/lib/route-coverage-scan'

/**
 * Route-coverage manifest and ratchets (UE-CONV-K-008). Every app/api route is recorded with how it authenticates,
 * what bounds its data, whether its writes are audited atomically and whether the authority kernel decides it.
 * Regenerate with `npx tsx scripts/generate-route-manifest.ts` from apps/union-eyes.
 */
const ROOT = join(__dirname, '..', '..')
const REGISTER = join(ROOT, '..', '..', 'docs', 'union-eyes', 'convergence', 'register')
const manifest = JSON.parse(readFileSync(join(REGISTER, 'ue-route-coverage-manifest.json'), 'utf8')) as { routes: ReturnType<typeof scanRoutes>; summary: ReturnType<typeof summarize> }
const baselines = JSON.parse(readFileSync(join(REGISTER, 'ue-route-coverage-baselines.json'), 'utf8')) as { auditGap: string[]; kernelPending: string[] }
const fresh = scanRoutes(ROOT)

/** Exact declaration bodies prevent a later unrelated function from satisfying a boundary proof. */
const sourceOf = (path: string) => readFileSync(join(ROOT, path), 'utf8')
function functionBody(source: string, name: string) {
  const file = ts.createSourceFile('boundary.ts', source, ts.ScriptTarget.Latest, true)
  const declaration = file.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name)
  expect(declaration, name).toBeDefined()
  return declaration!.getText(file).replace(/\s+/g, ' ')
}
function procedureParentProof() {
  const parent = functionBody(sourceOf('lib/procedural-rules/case-source.ts'), 'requireProcedureCaseIn')
  expect(parent.match(/action: 'case:read'/g)).toHaveLength(2)
  expect(parent).toContain("loadProcedureParentIn(tx, actor.organizationId, id, caseKindOf(actor), action === 'case:transition')")
  expect(parent).toContain('decideCase(tx, { ...actor, caseId: id, action })')
  expect(parent).toContain("throw ApiError.forbidden('This action is not permitted for this case.')")
}

/** Mutating routes that are deliberately reachable without a session. Each is bounded by something other than identity. */
const PUBLIC_BY_DESIGN: Record<string, string> = {
  'auth/forgot-password/route.ts': 'Anonymous by nature; returns a neutral message whether or not the account exists.',
  'auth/magic-link/request/route.ts': 'Anonymous sign-in request; returns a neutral message whether or not the account exists.',
  'contact/route.ts': 'Public contact form; forwards the enquiry to the CRM service.',
  'communications/unsubscribe/[recipientId]/route.ts': 'Recipient unsubscribe by a signed, action-bound link: the token names the recipient, campaign or scope, and the write is confined to that organization.',
  'icra/telemetry/route.ts': 'Anonymous product telemetry for the public assessment; rate limited to 60 requests a minute.',
  'staging-proof/deadline-engine/scenario/route.ts': 'Staging proof harness. Answers only an image built for staging (build-time NEXT_PUBLIC_APP_ENV), with the runtime switches, an HMAC over a fresh timestamp and a single-use nonce; every run creates and retires its own synthetic organization.',
  'workbook/checkout/route.ts': 'Public workbook purchase; verifies the workbook exists, then creates a Stripe checkout.',
  'workbook/checkout/redeem/route.ts': 'One-time redemption of a fulfilled checkout intent by an opaque high-entropy reference; rate limited and confined to that intent.',
  'workbook/start/route.ts': 'Public pseudonymous intake: creates a workbook with no tenant and no access to tenant data; the id is a bearer reference until an authenticated user claims it.',
}

/** Routes that only read or redirect and carry no guard: each is reachable without a session on purpose, and says why. Every other read route answers to withApi, a role or session check, a capability or a secret. */
const PUBLIC_READS_BY_DESIGN: Record<string, string> = {
  'auth/[...nextauth]/route.ts': 'The identity provider\'s sign-in, callback and session handlers (@nzila/platform-auth/entra/config): the sign-in flow is the credential.',
  'auth/sso/start/route.ts': 'Public OIDC sign-in initiation; accepts only a provider UUID, rate limits by trusted client address and discloses no provider configuration.',
  'auth/sso/callback/route.ts': 'Public OIDC callback; requires a bounded single-use state and code, validates the provider response and rate limits by trusted client address.',
  'auth_core/health/route.ts': 'Health probe that combines the application health answer with the reachability of the Django API; no tenant data.',
  'health/liveness/route.ts': 'Liveness probe for the platform: answers 200 while the server runs.',
  'health/route.ts': 'Health probe for the platform: the dependency checks, no tenant data.',
  'ready/route.ts': 'Readiness probe for the platform: database, queue, storage and catalog admission checks, no tenant data.',
  'status/route.ts': 'Public system status (lib/monitoring/status-page.ts): service state, no tenant data.',
  'version/route.ts': 'Build and environment metadata for deployment verification.',
  'communications/track/click/route.ts': 'Click tracking by a signed, destination-bound link: an unsigned or forged link redirects nowhere (TRACKING_CLICK_OPEN_REDIRECT = NO).',
  'communications/track/open/[campaignId]/[recipientId]/route.ts': 'Open-tracking pixel: only an action-bound signed token records an open; every other request is answered with the neutral pixel.',
  'exit-interviews/institutional-cognition/route.ts': 'Legacy slug: a 308 redirect to the organizational-cognition route, which holds the guard; it answers no data.',
  'exit-interviews/institutional-learning/route.ts': 'Legacy slug: a 308 redirect to the organizational-learning route, which holds the guard; it answers no data.',
  'exit-interviews/institutional-narratives/route.ts': 'Legacy slug: a 308 redirect to the organizational-narratives route, which holds the guard; it answers no data.',
  'exit-interviews/institutional-precedent/route.ts': 'Legacy slug: a 308 redirect to the organizational-precedent route, which holds the guard; it answers no data.',
}

describe('route coverage manifest (UE-CONV-K-008)', () => {
  it('is current: every route file is recorded exactly as the scanner sees it', () => {
    expect(manifest.routes).toEqual(fresh)
  })

  it('keeps the full 995-route summary in sync with the current scanner, not only route entries', () => {
    expect(manifest.summary).toEqual(summarize(fresh))
  })

  it('lists no mutating route without an authentication or authorization mechanism, except the documented public flows', () => {
    const unguarded = fresh.filter((e) => e.mutating && e.guard === 'NONE').map((e) => e.route)
    expect(unguarded.filter((r) => !(r in PUBLIC_BY_DESIGN))).toEqual([])
    expect(Object.keys(PUBLIC_BY_DESIGN).filter((r) => !unguarded.includes(r))).toEqual([])
  })

  it('lists no read route without an authentication mechanism, except the documented public ones', () => {
    const open = fresh.filter((e) => !e.mutating && e.guard === 'NONE').map((e) => e.route)
    expect(open.filter((r) => !(r in PUBLIC_READS_BY_DESIGN))).toEqual([])
    expect(Object.keys(PUBLIC_READS_BY_DESIGN).filter((r) => !open.includes(r))).toEqual([])
  })

  it('does not record a route as unguarded when it is written with a factory or a session check that guards it', () => {
    for (const e of fresh.filter((r) => r.guard === 'NONE')) {
      expect(readFileSync(join(ROOT, 'app', 'api', e.route), 'utf8'), e.route).not.toMatch(/\bwithApi\(|\bcognitionRoute\(|\bauthenticateUser\(/)
    }
  })

  it('bounds every public write with a control the route can be shown to carry', () => {
    const CONTROL: Record<string, RegExp> = {
      'auth/': /^$/, // limited per client IP by the proxy; asserted below
      'contact/route.ts': /guardPublicIntake/,
      'communications/unsubscribe/[recipientId]/route.ts': /verifyTrackingToken\(/,
      'workbook/start/route.ts': /guardPublicIntake/,
      'workbook/checkout/route.ts': /guardPublicIntake/,
      'workbook/checkout/redeem/route.ts': /guardPublicIntake/,
      'icra/telemetry/route.ts': /checkRateLimit\(/,
      'staging-proof/deadline-engine/scenario/route.ts': /BUILD_APP_ENV:\s*process\.env\.NEXT_PUBLIC_APP_ENV/,
    };
    for (const route of Object.keys(PUBLIC_BY_DESIGN)) {
      const key = route.startsWith('auth/') ? 'auth/' : route;
      expect(CONTROL[key], `${route} needs a documented control`).toBeDefined();
      if (key === 'auth/') continue;
      expect(readFileSync(join(ROOT, 'app', 'api', route), 'utf8'), route).toMatch(CONTROL[key]);
    }
    expect(readFileSync(join(ROOT, 'proxy.ts'), 'utf8')).toMatch(/pathname\.startsWith\('\/api\/auth\/'\)[\s\S]*RATE_LIMITS\.AUTH_IP/);
  });

  it('puts the capability-token routes behind the capability limiter or their own limiter', () => {
    for (const e of fresh.filter((r) => r.mutating && r.guard === 'CAPABILITY_TOKEN')) {
      expect(readFileSync(join(ROOT, 'app', 'api', e.route), 'utf8'), e.route).toMatch(/guardPublicIntake|checkRateLimit\(|rateLimit\(|withClaimedWorkbookAccess/);
    }
  });

  it('treats the legacy event write alias as audited only while the canonical route remains tenant-scoped and atomically audited', () => {
    const alias = readFileSync(join(ROOT, 'app', 'api', 'events', '[id]', 'route.ts'), 'utf8')
    const canonical = readFileSync(join(ROOT, 'app', 'api', 'calendar', 'events', '[id]', 'route.ts'), 'utf8')
    expect(alias).toMatch(/canonicalPATCH\(request/)
    expect(alias).toMatch(/canonicalDELETE\(request/)
    expect(alias).toMatch(/from ['"]@\/app\/api\/calendar\/events\/\[id\]\/route['"]/)
    expect(canonical).toMatch(/withRLSContext\(\{ organizationId, userId \}/)
    expect(canonical).toMatch(/eq\(calendarEvents\.organizationId, organizationId\)/)
    expect((canonical.match(/await persistAtomicAudit\(tx,/g) ?? []).length).toBe(2)
    expect(fresh.find((e) => e.route === 'events/[id]/route.ts')?.audit).toBe('ATOMIC_SERVICE')
  })

  it('never lets the audit gap grow: a new mutating route needs route-level atomic audit', () => {
    const current = fresh.filter(auditGap).map((e) => e.route)
    expect(current.filter((r) => !baselines.auditGap.includes(r))).toEqual([])
  })

  it('never lets the kernel-adoption backlog grow: a new case, document or message mutation is decided by the kernel', () => {
    const current = fresh.filter(kernelPending).map((e) => e.route)
    expect(current.filter((r) => !baselines.kernelPending.includes(r))).toEqual([])
  })

  it('has closed the kernel-adoption backlog: every case, claim, document and message mutation has a decision path', () => {
    expect(baselines.kernelPending).toEqual([]);
    expect(fresh.filter(kernelPending).map((e) => e.route)).toEqual([]);
  });

  it('removes a baseline entry when its route is fixed, so the ratchet only shrinks', () => {
    expect(baselines.auditGap.filter((r) => !fresh.some((e) => e.route === r && auditGap(e)))).toEqual([])
    expect(baselines.kernelPending.filter((r) => !fresh.some((e) => e.route === r && kernelPending(e)))).toEqual([])
  })

  it('treats a route as kernel-decided only when it imports the kernel or the kernel-backed case access service', () => {
    for (const e of fresh.filter((r) => r.kernel && r.guard !== 'DELEGATED')) {
      const source = readFileSync(join(ROOT, 'app', 'api', e.route), 'utf8')
      if (delegatedRouteBoundaries(source).some(boundary => boundary.kernel)) continue
      expect(source).toMatch(/lib\/authority|case-access-service|download-issuance|ocr-authority|intake-lifecycle|route-adapter|findReadableCase\(|requireCaseFilingCapacity\(|hasCaseFilingCapacity\(|requireKernelCaseAction\(|(?:listCaseDeadlines|createCaseDeadline|changeCaseDeadline)\(|(?:readGrievanceProcedure|recordProcedureBinding|recordProceduralFact|voidProceduralFact|computeGrievanceDeadline|resolveProceduralException|readGroupParticipants|addGroupParticipant|withdrawGroupParticipant|recordRepresentation|readRepresentationRecords|assembleHandoffPacket|listHandoffPackets)\(/)
    }
  })

  it('recognizes procedural entry points through the typed physical parent and current kernel action', () => {
    const service = sourceOf('lib/procedural-rules/grievance-procedure.ts')
    procedureParentProof()
    expect(functionBody(service, 'requireGrievance')).toContain('await requireProcedureCaseIn(tx, actor, grievanceId, action)')
    expect(functionBody(service, 'readGrievanceProcedure')).toContain("await requireProcedureCaseIn(tx, actor, grievanceId, 'case:read_internal')")
    for (const name of ['recordProcedureBinding', 'recordProceduralFact', 'voidProceduralFact', 'computeGrievanceDeadline', 'resolveProceduralException']) {
      const entry = functionBody(service, name)
      const body = name === 'recordProceduralFact' ? entry + functionBody(service, 'recordProceduralFactIn') : entry
      expect(body, name).toContain("await requireGrievance(tx, actor, grievanceId, 'case:transition')")
      expect(entry, name).toContain('withRLSContext({ organizationId: actor.organizationId }')
    }
    for (const name of ['recordProcedureBindingIn', 'recordProceduralFactIn', 'voidProceduralFact', 'computeGrievanceDeadlineIn', 'resolveProceduralException'])
      expect(functionBody(service, name), name).toContain('persistAtomicAudit(tx,')
  })

  it('recognizes representation entry points through the same typed formal parent and kernel action', () => {
    const service = sourceOf('lib/representation-workflows/service.ts')
    procedureParentProof()
    expect(functionBody(service, 'requireGrievance')).toContain("await requireProcedureCaseIn(tx, { ...actor, caseKind: 'grievance' }, grievanceId, action)")
    for (const [name, action] of [['readGroupParticipants', 'case:read_internal'], ['addGroupParticipant', 'case:transition'], ['withdrawGroupParticipant', 'case:transition'], ['recordRepresentation', 'case:transition'], ['readRepresentationRecords', 'case:read_internal']]) {
      const body = functionBody(service, name)
      expect(body, name).toContain(`await requireGrievance(tx, actor, grievanceId, '${action}')`)
      expect(body, name).toContain('withRLSContext({ organizationId: actor.organizationId }')
      if (action === 'case:transition') expect(body, name).toContain('await persistAtomicAudit(tx,')
    }
  })

  it('recognizes packet assembly through the actual assembler and the bounded pure-kernel recipient purpose', () => {
    const service = sourceOf('lib/representation-workflows/handoff-packet.ts')
    expect(functionBody(service, 'assembleHandoffPacket')).toContain('await buildHandoffPacketIn(tx, actor, grievanceId, input)')
    const build = functionBody(service, 'buildHandoffPacketIn')
    expect(build).toContain('await authorizePacketRecipientIn(tx, actor, grievanceId, input.recipientUserId)')
    expect(build).toContain('await persistAtomicAudit(')
    const recipient = functionBody(sourceOf('lib/representation-workflows/packet-recipient.ts'), 'authorizePacketRecipientIn')
    expect(recipient).toContain('(await sessionActor(exec)) !== actor.userId')
    expect(recipient).toContain("decideCase(tx, { ...actor, caseId, action: 'case:export_sealed_evidence' })")
    expect(recipient).toContain('principalUserId: recipientUserId')
    expect(recipient).toContain("if (!may('case:read'))")
    expect(recipient).toContain('decide({ ...request, action }, currentFacts, loaded?.resource, new Date())')
    expect(recipient).toContain('await lockAuthorityReadSet(exec,')
  })

  it('recognizes institution-exit only through its authenticated tenant transaction and mandatory audit', () => {
    const http = sourceOf('lib/institution-exit/http.ts')
    expect(functionBody(http, 'institutionExitRoute')).toContain('withApi({ auth: { required: true }, bodyLimitBytes: 16384 }')
    const handler = functionBody(http, 'institutionExitHandler')
    expect(handler).toContain('if (!ctx.userId || !ctx.organizationId) throw ApiError.unauthorized()')
    expect(handler).toContain('withRLSContext( { organizationId: actor.organizationId, userId: actor.userId }')
    const service = sourceOf('lib/institution-exit/service.ts')
    expect(functionBody(service, 'audit')).toContain('await persistAtomicAudit(tx,')
    for (const row of fresh.filter(row => row.route.startsWith('institution-exit/'))) {
      expect(row).toMatchObject({ guard: 'WITH_API', data: 'TENANT_TX' })
      if (row.mutating) expect(row.audit).toBe('ATOMIC_SERVICE')
    }
  })

  it('recognizes formal document acceptance only through its typed case write authority and same-transaction audit', () => {
    const service = functionBody(sourceOf('lib/documents/formal-case-document.ts'), 'acceptFormalCaseDocumentIntake')
    expect(service).toContain("requireDocumentCaseWriteIn(tx, actor, { kind: 'grievance', id: grievanceId })")
    expect(service).toContain('withRLSContext({ organizationId: actor.organizationId }')
    expect(service).toContain('await persistAtomicAudit(tx,')
    const gate = functionBody(sourceOf('lib/documents/case-document-write.ts'), 'requireDocumentCaseWriteIn')
    expect(gate).toContain("action: 'case:read'")
    expect(gate).toContain("operation === 'upload' ? 'case:upload_evidence' : 'case:modify_document'")
    expect(gate).toContain('loadProcedureParentIn(tx, actor.organizationId, target.id, target.kind, true)')
    expect(fresh.find(row => row.route === 'grievances/[id]/documents/route.ts')).toMatchObject({ kernel: true, data: 'TENANT_TX', audit: 'ATOMIC_SERVICE' })
  })

  it('recognizes external-recipient intents through actual-session sealed-export authority and same-transaction audit', () => {
    const source = sourceOf('lib/representation-workflows/external-recipient-link-service.ts')
    expect(source).toContain('withRLSContext({organizationId:actor.organizationId},tx=>recordExternalRecipientLinkIn(tx,actor,caseId,input))')
    expect(functionBody(source, 'actorIn')).toContain('await bindSessionActor(exec,actor.userId)')
    const record = functionBody(source, 'recordExternalRecipientLinkIn')
    expect(record).toContain('public.ue_external_recipient_link_v1(')
    expect(record).toContain('await auditExternalRecipientCodeIn(tx,actor,result.receiptId,result.source)')
    expect(functionBody(sourceOf('lib/representation-workflows/external-recipient-service.ts'), 'auditExternalRecipientCodeIn')).toContain('await persistAtomicAudit(tx,')
    expect(sourceOf('db/auth/external-recipient-source.ts')).toContain('public.ue_external_packet_actual_export_v1(org,case_id) IS NOT TRUE')
    expect(sourceOf('db/auth/external-recipient-actor.ts')).toContain("requested_action CONSTANT text:='case:export_sealed_evidence'")
    expect(sourceOf('db/auth/external-recipient-actor.ts')).toContain('EXTERNAL_RECIPIENT_ACTUAL_EXPORT_BODY=CASE_DOMAIN_AUTHORIZED_BODY')
    expect(fresh.find(row => row.route === 'grievances/[id]/external-recipients/route.ts')).toMatchObject({ kernel: true, data: 'TENANT_TX', audit: 'ATOMIC_SERVICE' })
  })

  it('recognizes packet lifecycle mutations through current case actions and mandatory atomic append', () => {
    const source = sourceOf('lib/representation-workflows/packet-lifecycle.ts')
    expect(functionBody(source, 'packetContextIn')).toContain("action: 'case:read_internal'")
    expect(functionBody(source, 'packetContextIn')).toContain('await lockAuthorityReadSet(exec,')
    for (const [name, inner] of [['attestPacket', 'attestPacketIn'], ['acknowledgePacket', 'acknowledgePacketIn']]) {
      expect(functionBody(source, name)).toContain(`withRLSContext({ organizationId: actor.organizationId }, tx => ${inner}(tx, actor, caseId, packetId, input))`)
      expect(functionBody(source, inner)).toContain('await packetContextIn(tx, actor, caseId, packetId)')
      expect(functionBody(source, inner)).toContain('await appendIn(tx, actor, caseId,')
    }
    const attest = functionBody(source, 'attestPacketIn'), receipt = functionBody(source, 'acknowledgePacketIn')
    expect(attest).toContain("action: 'case:transition'")
    expect(attest).toContain("action: 'case:export_sealed_evidence'")
    expect(receipt).toContain('actor.userId !== row.recipient_user_id')
    expect(receipt).toContain('public.ue_packet_receipt_authorized(')
    expect(receipt).toContain('await verifiedDownloadIn(tx, actor, row, attestation.id, signed)')
    expect(functionBody(source, 'appendIn')).toContain('await persistAtomicAudit(tx,')
    for (const suffix of ['attestation', 'receipt']) expect(fresh.find(row => row.route === `grievances/[id]/handoff-packets/[packetId]/${suffix}/route.ts`))
      .toMatchObject({ kernel: true, data: 'TENANT_TX', audit: 'ATOMIC_SERVICE' })
  })

  it('recognizes the deadline boundary only while both writes require case-specific kernel authority and mandatory audit', () => {
    const service = readFileSync(join(ROOT, 'lib', 'cases', 'case-deadlines.ts'), 'utf8')
    for (const name of ['createCaseDeadline', 'changeCaseDeadline']) {
      expect(service).toMatch(new RegExp(`export async function ${name}[\\s\\S]*?targetFor\\(tx, actor, reference, true\\)`))
    }
    expect(service).toContain("action: 'case:read_internal'")
    expect(service).toContain("action: 'case:draft_action'")
    expect(service).toContain("requireCaseFilingCapacity(tx, actor, 'handler')")
    expect(service).toContain('await writeDeadlineAuditEvent(')
    const route = fresh.find(entry => entry.route === 'cases/[caseId]/deadlines/route.ts')!
    expect(route).toMatchObject({ kernel: true, data: 'TENANT_TX', audit: 'ATOMIC_SERVICE' })
  })

  it('classifies the operational read separately from the canonical checkpoint that is itself the durable audit event', () => {
    expect(fresh.find(entry => entry.route === 'cron/base-operations-monitor/route.ts')).toMatchObject({ audit: 'ATOMIC_SERVICE' })
    expect(fresh.find(entry => entry.route === 'cron/daily-audit-seal/route.ts')).toMatchObject({ audit: 'ATOMIC_SERVICE' })
    const runtime = readFileSync(join(ROOT, 'lib/audit/daily-audit-seal-runtime.ts'), 'utf8')
    const store = readFileSync(join(ROOT, 'lib/audit/daily-audit-seal-store.ts'), 'utf8')
    expect(runtime).toMatch(/withSystemContext\(async tx =>[\s\S]*?return sealAuditPartition\(tx,/)
    expect(store).toMatch(/appendCanonicalPlatformAuditLog\(tx, entry, \{ recordId: seal.recordId \}\)/)
    expect(store).toMatch(/appendCanonicalAuditLog\(tx, \{ \.\.\.entry, organizationId: input.organizationId \}, \{ recordId: seal.recordId \}\)/)
    // There is no separate checkpoint table/state write to detach from audit.
    expect(store).not.toMatch(/\bINSERT\s+INTO|\bUPDATE\s+public\.|\.insert\(|\.update\(/i)
  })

  it('counts a platform-auth service as audited only while its audit record is mandatory, not best-effort', () => {
    const authSrc = join(__dirname, '..', '..', '..', '..', 'packages', 'platform-auth', 'src')
    for (const [name, { file, proof }] of Object.entries(AUTH_MANDATORY_AUDIT_SERVICES)) {
      expect(readFileSync(join(authSrc, file), 'utf8'), name).toMatch(proof)
    }
  })

  it('counts a case-assignment mutator as audited only while the store records its audit row on the same executor', () => {
    const store = join(__dirname, '..', 'authority', 'store')
    const mutations = readFileSync(join(store, 'mutations.ts'), 'utf8')
    expect(mutations).toMatch(/export async function insertRelationship[\s\S]*?auditAuthorityMutation\(exec[\s\S]*?export async function revokeRelationship/)
    expect(mutations).toMatch(/export async function revokeRelationship[\s\S]*?auditAuthorityMutation\(exec/)
    const lifecycle = readFileSync(join(store, 'lifecycle.ts'), 'utf8')
    expect(lifecycle).toMatch(/export async function assignCase[\s\S]*?return insertRelationship\(/)
    expect(lifecycle).toMatch(/export async function revokeCaseAssignment[\s\S]*?await revokeRelationship\(/)
    expect(KERNEL_AUDITED_CALLS.length).toBeGreaterThan(0)
  })

  it('counts a governance lifecycle call as audited only while it reaches a writer that audits on the same executor', () => {
    const store = join(__dirname, '..', 'authority', 'store')
    const body = (file: string, name: string) => {
      const text = readFileSync(join(store, file), 'utf8')
      const start = text.indexOf(`export async function ${name}(`)
      expect(start, `${file}:${name}`).toBeGreaterThan(-1)
      const next = text.indexOf('\nexport ', start + 1)
      return text.slice(start, next === -1 ? undefined : next)
    }
    for (const writer of KERNEL_AUDITED_WRITERS) expect(body('mutations.ts', writer), writer).toContain('auditAuthorityMutation(exec')
    for (const [name, { file, reaches }] of Object.entries(KERNEL_GOVERNANCE_AUDITED_CALLS)) {
      expect(KERNEL_AUDITED_CALLS, name).toContain(name)
      for (const call of reaches) {
        const callee = call.replace('(exec', '').replace('revokeDelegationRow', 'revokeDelegation')
        expect(['auditAuthorityMutation', ...KERNEL_AUDITED_WRITERS, ...Object.keys(KERNEL_GOVERNANCE_AUDITED_CALLS)], `${name} -> ${callee}`).toContain(callee)
        expect(body(file, name), `${name} must call ${call}`).toContain(call)
      }
    }
    // revokeDelegationRow is lifecycle.ts's import alias of mutations.ts's revokeDelegation.
    expect(readFileSync(join(store, 'lifecycle.ts'), 'utf8')).toMatch(/revokeDelegation as revokeDelegationRow,/)
  })

  it('exempts from per-ballot audit only the ballot-casting routes, and only while they cast a secret ballot', () => {
    const api = join(__dirname, '..', '..', 'app', 'api')
    expect(BALLOT_SECRECY_EXEMPT_ROUTES).toHaveLength(2)
    for (const route of BALLOT_SECRECY_EXEMPT_ROUTES) {
      const source = readFileSync(join(api, route), 'utf8')
      expect(source, route).toMatch(/castVote\(/)
      expect(source, route).not.toMatch(/persistAtomicAudit|buildUnionEvidencePack\([^)]*actorId[^)]*optionId/)
    }
  })

  it('counts performAuditedOperation as audited only while it records the intent before running the operation', () => {
    const source = readFileSync(join(__dirname, '..', 'audit', 'operation-audit.ts'), 'utf8')
    const intent = source.indexOf("entry('requested')")
    const run = source.indexOf('await operation()')
    const outcome = source.indexOf("entry('completed'")
    expect(intent).toBeGreaterThan(-1)
    expect(intent).toBeLessThan(run)
    expect(run).toBeLessThan(outcome)
    // a failure to record the intent must stop the operation
    expect(source).toMatch(/catch \(error\) \{[\s\S]*?throw new OperationAuditError[\s\S]*?\}\s*\n\s*try \{\s*\n\s*const result = await operation\(\)/)
  })

  it('keeps a route on the compute-only list only while neither it nor its calculators write or hold a database client', () => {
    const root = join(__dirname, '..', '..')
    const WRITE = /\.(insert|update|delete)\(|\b(INSERT\s+INTO|UPDATE\s+\w|DELETE\s+FROM)\b|\.transaction\(/i
    const DB_VALUE_IMPORT = /^import\s+(?!type\b)[^\n]*from\s+['"]@\/db(\/db)?['"]/m
    for (const [route, modules] of Object.entries(COMPUTE_ONLY_ROUTES)) {
      const source = readFileSync(join(root, 'app', 'api', route), 'utf8')
      expect(source, route).not.toMatch(WRITE)
      for (const mod of modules) {
        const text = readFileSync(join(root, mod), 'utf8')
        expect(text, mod).not.toMatch(WRITE)
        expect(text, mod).not.toMatch(DB_VALUE_IMPORT)
      }
    }
    expect(readFileSync(join(root, 'app', 'api', 'admin/billing-cycles/preview/route.ts'), 'utf8')).toMatch(/dryRun:\s*true/)
  })

  it('keeps a route on the read-only POST list only while it holds no write and imports nothing that changes state', () => {
    const WRITE = /\.(insert|update|delete)\(|\b(INSERT\s+INTO|UPDATE\s+\w|DELETE\s+FROM|TRUNCATE)\b|putBlob\(|deleteBlob\(|\.transaction\(/i
    const MUTATING_NAME = /^(set|update|create|delete|remove|insert|upsert|enable|disable|toggle|track|save|write|revoke|grant|assign|apply|persist|store|record|send|submit|approve|import|sync)[A-Z_]/
    for (const route of READ_ONLY_POST_ROUTES) {
      const source = readFileSync(join(ROOT, 'app', 'api', route), 'utf8')
      expect(source, route).not.toMatch(WRITE)
      expect(source, route).not.toMatch(/persistAtomicAudit|performAuditedOperation/)
      const names = [...source.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"](?!zod|next)/g)]
        .flatMap((m) => m[1].split(',').map((n) => n.trim().split(/\s+as\s+/)[0]).filter(Boolean))
        .filter((n) => !/^type\s/.test(n) && !/Headers$/.test(n))
      expect(names.filter((n) => MUTATING_NAME.test(n)), route).toEqual([])
      expect(fresh.find((e) => e.route === route)?.mutating, route + ' is not mutating; remove it from the list').toBe(true)
    }
  })

  it('keeps an unattributable write exempt only while the route carries the control that bounds it', () => {
    for (const [route, { why, control }] of Object.entries(UNATTRIBUTABLE_WRITE_ROUTES)) {
      expect(why.length, route).toBeGreaterThan(20)
      expect(readFileSync(join(ROOT, 'app', 'api', route), 'utf8'), route).toMatch(control)
      expect(fresh.find((e) => e.route === route)?.audit, route).toBe('EXEMPT_UNATTRIBUTABLE')
    }
  })

  it('counts the shared download-issuance core as kernel-decided only while it asks the kernel-backed case access service', () => {
    const core = readFileSync(join(ROOT, 'lib', 'documents', 'download-issuance.ts'), 'utf8')
    // Issuance and the byte route share one locator; the kernel decides every case-linked document there.
    expect(functionBody(core, 'issueDocumentDownload')).toContain('await locateDocumentDownload(tx, input)')
    expect(functionBody(core, 'locateDocumentDownload')).toContain('await loadDocumentReadScopeIn(tx, { organizationId, userId }, [row.id])')
    expect(functionBody(core, 'locateDocumentDownload')).toContain('decideDocumentRead(scope, row,')
    // The one read decision sends every document that names a case to the kernel, on all of its links.
    const scope = sourceOf('lib/documents/document-read-scope.ts')
    expect(functionBody(scope, 'loadDocumentReadScopeIn')).toContain('await caseDocumentReadDecisionsIn(tx, actor, [...caseBound])')
    expect(functionBody(scope, 'decideDocumentRead')).toContain("scope.caseReads.get(document.id)?.effect === 'allow'")
    const reader = sourceOf('lib/documents/case-document-read.ts')
    expect(functionBody(reader, 'caseDocumentReadAllowedIn')).toContain('await caseDocumentReadDecisionsIn(tx, actor, [documentId])')
    const decisions = functionBody(reader, 'caseDocumentReadDecisionsIn')
    expect(decisions).toContain('await lockAuthorityReadSet(exec,')
    expect(decisions).toContain('await enforceDocumentRead(exec, { memberships: activeMembershipSource }')
    const enforce = functionBody(sourceOf('lib/authority/store/enforce.ts'), 'enforceDocumentRead')
    expect(enforce).toContain('await enforceAuthority(')
    expect(enforce).toContain("actionForClass(classify(''))")
    expect(core).toMatch(/persistAtomicAudit\(/)
    // Every route that delegates to the core must not issue a link by any other path.
    for (const route of ['documents/repository/downloads/route.ts', 'documents/[id]/download/route.ts']) {
      const source = readFileSync(join(ROOT, 'app', 'api', route), 'utf8')
      expect(source, route).toMatch(/issueDocumentDownload\(/)
      expect(source, route).not.toMatch(/generateSasUrl|fileUrl/)
    }
    // The byte route re-decides through the same locator before and after storage I/O, and never signs storage.
    const content = readFileSync(join(ROOT, 'app', 'api', 'documents/[id]/content/route.ts'), 'utf8')
    expect(content.match(/locateDocumentDownload\(tx, /g)?.length).toBe(2)
    expect(content).not.toMatch(/generateSasUrl|fileUrl/)
  })
})
