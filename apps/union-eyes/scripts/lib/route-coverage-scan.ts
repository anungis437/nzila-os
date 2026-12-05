import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import ts from 'typescript'
import { invokesTarget } from './call-reach'

/**
 * Route-coverage scan (UE-CONV-K-008). Reads every app/api route file and records, from its source text, how the
 * route authenticates, what bounds its data access, whether its writes are audited atomically and whether it is
 * decided by the authority kernel. It is a textual classification, not a proof: it exists so that no route is
 * unaccounted for and so that the unguarded and unaudited counts can only shrink.
 */
export type RouteGuard =
  | 'CRUD_FACTORY' | 'WITH_API' | 'WITH_API_PUBLIC' | 'ROLE_AUTH' | 'ADMIN_AUTH' | 'ORG_AUTH' | 'SESSION_AUTH' | 'CRON_SECRET'
  | 'WEBHOOK_SIGNATURE' | 'PLATFORM_AUTH_HANDLER' | 'CAPABILITY_TOKEN' | 'RETIRED' | 'DELEGATED' | 'NONE'
export type RouteAudit = 'COMPUTE_ONLY' | 'EXEMPT_UNATTRIBUTABLE' | 'EXEMPT_BALLOT_SECRECY' | 'ATOMIC' | 'ATOMIC_SERVICE' | 'NO_WRITES_FOUND' | 'CRUD_ATOMIC' | 'INTENT_OUTCOME' | 'BEST_EFFORT' | 'NONE' | 'READ_ONLY'
export type RouteData = 'TENANT_TX' | 'SYSTEM_CONTEXT' | 'CRUD_TENANT_TX' | 'AMBIENT_DB' | 'NONE'

export interface RouteEntry {
  route: string
  methods: string[]
  /** Only when the file serves live methods beside retired ones: the methods whose handler answers 501. A file whose every method does is guard RETIRED instead. */
  retiredMethods?: string[]
  /** True when a live method changes state; a retired method writes nothing, so it does not make a route mutating. */
  mutating: boolean
  guard: RouteGuard
  kernel: boolean
  /** A governed policy that is not the kernel (the kernel has no resource of this kind), with its own proofs. */
  subordinate: 'THREAD_POLICY' | 'EXTERNAL_AUTHORITY' | 'GOVERNED_MATTER_POLICY' | null
  data: RouteData
  audit: RouteAudit
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path, out)
    else if (entry.name === 'route.ts') out.push(path)
  }
  return out
}

function methodsOf(source: string): string[] {
  const found = new Set<string>()
  for (const m of METHODS) {
    if (new RegExp(`export\\s+(?:async\\s+function|const|let|function)\\s+${m}\\b`).test(source)) found.add(m)
  }
  for (const block of source.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of block[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim()
      if (name && (METHODS as readonly string[]).includes(name)) found.add(name)
    }
  }
  return [...found].sort()
}

/** A handler that only reports the capability as not built: the shared helpers that answer 501, and the 501 error itself. */
const RETIRED_CALL = /\b(?:retiredFinancialRoute|retiredHandler|recordsASendOnly|capabilityNotImplementedResponse|emergencyNotImplemented|notImplemented)\(/
const HANDLER_WRITES = /\.(insert|update|delete)\(|persistAtomicAudit/
// A handler that reads data answers with it; a 501 branch inside one (an unsupported option) does not make the handler retired.
const HANDLER_READS = /\bdb\b|\.select\(|\.selectDistinct\(|\.query\.|\bexecute\(|withRLSContext|withSystemContext|withSystemRLSContext|withPlatformAdminRLSContext|\bfetch\(/

/**
 * The exported methods whose handler only answers 501: it makes a retired-capability call and neither writes nor reads. A handler is its own declaration
 * and, transitively, the module-level declarations it names (`export const POST = handler`). One route file can serve a live GET beside a retired POST; judging the
 * file as a whole called it retired, which hid its live methods from the audit and kernel counts and made a caller of the live method look like a caller of a route
 * that cannot answer. A method the file does not declare itself (a destructured factory, a re-export) is live here.
 */
export function retiredMethodsOf(source: string): string[] {
  const file = ts.createSourceFile('route.ts', source, ts.ScriptTarget.Latest, true)
  const declared = new Map<string, string>()
  const exported = new Map<string, string>()
  for (const statement of file.statements) {
    const isExported = ts.canHaveModifiers(statement) && !!ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      declared.set(statement.name.text, statement.getText(file))
      if (isExported) exported.set(statement.name.text, statement.name.text)
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) continue
        declared.set(declaration.name.text, declaration.getText(file))
        if (isExported) exported.set(declaration.name.text, declaration.name.text)
      }
    } else if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const element of statement.exportClause.elements) exported.set(element.name.text, (element.propertyName ?? element.name).text)
    }
  }
  const handlerText = (name: string): string => {
    const seen = new Set<string>()
    const texts: string[] = []
    for (const queue = [name]; queue.length; ) {
      const current = queue.pop()!
      const text = declared.get(current)
      if (text === undefined || seen.has(current)) continue
      seen.add(current)
      texts.push(text)
      for (const identifier of text.matchAll(/[A-Za-z_$][\w$]*/g)) if (declared.has(identifier[0]) && !seen.has(identifier[0])) queue.push(identifier[0])
    }
    return texts.join('\n')
  }
  return METHODS.filter((method) => {
    const local = exported.get(method)
    if (!local) return false
    const text = handlerText(local)
    return RETIRED_CALL.test(text) && !HANDLER_WRITES.test(text) && !HANDLER_READS.test(text)
  })
}

/** Reviewed service boundaries, pinned to the imported implementation and an invoked HTTP export.
 * The manifest regressions follow each function through tenant context, action authority and mandatory audit.
 * An unused import, comment, unrelated local function or identically named function from another module grants no classification.
 */
interface DelegatedRouteBoundary {
  module: string
  calls: readonly string[]
  factory: boolean
  kernel: boolean
  subordinate?: 'EXTERNAL_AUTHORITY' | 'GOVERNED_MATTER_POLICY'
  audit?: 'ATOMIC_SERVICE'
}
export const DELEGATED_ROUTE_BOUNDARIES: readonly DelegatedRouteBoundary[] = [
  // Restricted investigations are governed matters, not cases: visible only to their party roster (storage guard and RLS, cache 0086),
  // with decisions decided under adopted kernel mandates (db/__tests__/governed-matters.postgres.test.ts).
  { module: '@/lib/governed-matters/store', calls: ['openMatterIn', 'listMattersIn'], factory: false, kernel: false, subordinate: 'GOVERNED_MATTER_POLICY', audit: 'ATOMIC_SERVICE' },
  { module: '@/lib/institution-exit/http', calls: ['institutionExitRoute'], factory: true, kernel: false },
  { module: '@/lib/documents/formal-case-document', calls: ['acceptFormalCaseDocumentIntake'], factory: false, kernel: true },
  { module: '@/lib/representation-workflows/external-recipient-link-service', calls: ['recordExternalRecipientLink', 'readExternalRecipientContext', 'readExternalRecipientLink', 'listExternalRecipientLinks'], factory: false, kernel: true },
  { module: '@/lib/representation-workflows/packet-lifecycle', calls: ['attestPacket', 'acknowledgePacket', 'readPacketLifecycle'], factory: false, kernel: true },
  { module: '@/lib/representation-workflows/external-packet-prepare-service', calls: ['prepareExternalPacket'], factory: false, kernel: true, audit: 'ATOMIC_SERVICE' },
  { module: '@/lib/representation-workflows/external-packet-prepare-service', calls: ['externalPacketChoices'], factory: false, kernel: true },
  { module: '@/lib/representation-workflows/external-packet-lifecycle-service', calls: ['readExternalPacket', 'listExternalPackets'], factory: false, kernel: false, subordinate: 'EXTERNAL_AUTHORITY' },
  { module: '@/lib/representation-workflows/external-packet-lifecycle-service', calls: ['consentExternalPacket', 'approveExternalPacket', 'issueExternalPacket', 'revokeExternalPacket', 'acknowledgeExternalPacket'], factory: false, kernel: false, subordinate: 'EXTERNAL_AUTHORITY', audit: 'ATOMIC_SERVICE' },
  { module: '@/lib/representation-workflows/external-packet-release-service', calls: ['releaseExternalPacket'], factory: false, kernel: false, subordinate: 'EXTERNAL_AUTHORITY', audit: 'ATOMIC_SERVICE' },
]

export function delegatedRouteBoundaries(source: string, method?: string) {
  const file = ts.createSourceFile('route.ts', source, ts.ScriptTarget.Latest, true)
  const imports = new Map<string, { module: string; name: string }>()
  const locals = new Map<string, ts.Node>()
  const roots: ts.Node[] = []
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && !statement.importClause?.isTypeOnly) {
      const bindings = statement.importClause?.namedBindings
      if (bindings && ts.isNamedImports(bindings)) for (const item of bindings.elements) {
        if (!item.isTypeOnly) imports.set(item.name.text, { module: statement.moduleSpecifier.text, name: (item.propertyName ?? item.name).text })
      }
    }
    const exported = ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      locals.set(statement.name.text, statement)
      if (exported && (!method || method === statement.name.text) && METHODS.includes(statement.name.text as typeof METHODS[number])) roots.push(statement)
    } else if (ts.isVariableStatement(statement)) {
      for (const item of statement.declarationList.declarations) if (ts.isIdentifier(item.name)) {
        locals.set(item.name.text, item)
        if (exported && (!method || method === item.name.text) && METHODS.includes(item.name.text as typeof METHODS[number])) roots.push(item)
      }
    } else if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const item of statement.exportClause.elements) if ((!method || method === item.name.text) && METHODS.includes(item.name.text as typeof METHODS[number])) {
        // Resolve after all declarations have been indexed.
        roots.push(item.propertyName ?? item.name)
      }
    }
  }
  const binds = (binding: ts.BindingName, name: string): boolean => ts.isIdentifier(binding)
    ? binding.text === name
    : binding.elements.some(item => ts.isBindingElement(item) && binds(item.name, name))
  const shadowed = (node: ts.Node, name: string) => {
    for (let parent = node.parent; parent && parent !== file; parent = parent.parent) {
      if (ts.isFunctionLike(parent) && parent.parameters.some(parameter => binds(parameter.name, name))) return true
      if (ts.isBlock(parent) && parent.statements.some(statement => ts.isVariableStatement(statement)
        && statement.declarationList.declarations.some(item => binds(item.name, name)))) return true
    }
    return false
  }
  const invoked = new Set<string>()
  const seen = new Set<ts.Node>()
  const visit = (node: ts.Node) => {
    if (seen.has(node)) return
    seen.add(node)
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      if (!shadowed(node, node.expression.text)) invoked.add(node.expression.text)
      const local = locals.get(node.expression.text)
      if (local) visit(local)
    }
    if (ts.isIdentifier(node)) {
      const local = locals.get(node.text)
      if (local) visit(local)
    }
    ts.forEachChild(node, visit)
  }
  roots.forEach(visit)
  return DELEGATED_ROUTE_BOUNDARIES.filter(boundary => [...invoked].some(name => {
    const imported = imports.get(name)
    return imported?.module === boundary.module && (boundary.calls as readonly string[]).includes(imported.name)
  }))
}

function guardOf(source: string): RouteGuard {
  if (/@nzila\/platform-auth\/[\w/-]*handlers/.test(source)) return 'PLATFORM_AUTH_HANDLER'
  if (/crudRoutes\(/.test(source)) return 'CRUD_FACTORY'
  // The identity provider's bearer token is the credential (lib/scim/scim-token.ts); the route acts for the token's organization.
  if (/authenticateScimRequest\(/.test(source)) return 'CAPABILITY_TOKEN'
  // The dedicated metrics:platform_operational:read service credential, compared in constant time; no session is accepted (#1118).
  if (/authenticateMetricsService\(|authenticateOperationalMetrics\(/.test(source)) return 'CAPABILITY_TOKEN'
  // requireSystemAdmin( is an administrator gate applied inside the handler; hasMinRole( is a role gate. Both were missed and the route
  // was reported as holding a bare session check.
  if (/withAdminAuth|withSystemAdminAuth|requireSystemAdmin\(/.test(source)) return 'ADMIN_AUTH'
  if (/withRoleAuth|withEnhancedRoleAuth|withSecureAPI|withMinRole|withApiAuth|\bhasMinRole\(/.test(source)) return 'ROLE_AUTH'
  if (/withOrganizationAuth|withOrganizationMiddleware|withExternalResourceAuth|external-resource-middleware/.test(source)) return 'ORG_AUTH'
  // cognitionRoute(engine) is the cognition engines' route factory: it wraps withApi with a signed-in, officer-or-above caller and the knowledge entitlement (lib/api/cognition-route.ts).
  if (/withApi\(|cognitionRoute\(/.test(source) || delegatedRouteBoundaries(source).some(boundary => boundary.factory)) return /required:\s*false/.test(source) ? 'WITH_API_PUBLIC' : 'WITH_API'
  if (/CRON_SECRET|verifyCronAuth|cronAuth/i.test(source)) return 'CRON_SECRET'
  if (/verify\w*(Webhook|Signature)|constructEvent|svix|x-signature|stripe-signature/i.test(source)) return 'WEBHOOK_SIGNATURE'
  if (/requireUser|requireApiAuth|getCurrentUser|\bauth\(\)|authenticateUser\(|getCaseActor\(|requireCaseAction|requirePermission|requireAuth/.test(source)) return 'SESSION_AUTH'
  if (/withClaimedWorkbookAccess|assessment-capability|verifyCapability/.test(source)) return 'CAPABILITY_TOKEN'
  if (/^\s*export\s*(\*|\{[^}]*\})\s*from\s*['"]\.{1,2}\//m.test(source) || /\bimport\s*\{[^}]*\bas\s+Delegate\w+[^}]*\}\s*from\s*['"]\.{1,2}\//.test(source)) return 'DELEGATED'
  return 'NONE'
}

function dataOf(source: string, guard: RouteGuard): RouteData {
  if (guard === 'CRUD_FACTORY') return 'CRUD_TENANT_TX'
  if (/withSystemContext|withSystemRLSContext|withPlatformAdminRLSContext/.test(source)) return 'SYSTEM_CONTEXT'
  if (/withRLSContext|rlsOrgContext:\s*true/.test(source) || delegatedRouteBoundaries(source).length > 0) return 'TENANT_TX'
  if (/from\s+['"]@\/db\/db['"]|\bdb\./.test(source)) return 'AMBIENT_DB'
  return 'NONE'
}

/**
 * Ballot-casting routes carry no per-ballot choice audit on purpose (G12): a row with the member and a choice, or a
 * member and a receipt that points at a choice, would let a reader link a voter to a selection. Acceptance, eligibility,
 * proxy authorization and recount are audited by lib/voting/ballot-process-audit.ts without that pair. The manifest test
 * pins this list: the route file itself must not call persistAtomicAudit.
 */
export const BALLOT_SECRECY_EXEMPT_ROUTES = ['voting/sessions/[id]/vote/route.ts', 'governance/elections/sessions/[id]/vote/route.ts']

/**
 * POST routes that compute and return a result and write nothing (a quote, a validation, a summary, a preview). They are
 * mutating by HTTP method only. Each names the first-party modules that do the computing; the manifest test verifies
 * the route's own source and those modules contain no write and no database client, so a route cannot stay on this
 * list after it starts persisting.
 */
export const COMPUTE_ONLY_ROUTES: Record<string, string[]> = {
  'billing/validate/route.ts': ['lib/services/transfer-pricing-service.ts'],
  'finance/pricing/quote/route.ts': ['services/platform-economics/pricing-calculator.ts'],
  'finance/pricing/compare/route.ts': ['services/platform-economics/pricing-calculator.ts'],
  'dues/arrears/calculate/route.ts': [],
  'dues/calculate/route.ts': [],
  'admin/billing-cycles/preview/route.ts': [],
}

/**
 * Routes that read, search, classify, summarise or validate and answer over POST (a body too large or too sensitive for a
 * query string). They are mutating by HTTP method only. The shared plumbing they reach (the auth guard, the audit logger,
 * the RLS context) writes its own records, so a transitive write scan cannot prove them read-only; instead each route is
 * pinned here after review, and route-coverage-manifest.test.ts verifies the route's own source holds no write and
 * imports no function whose name says it changes state.
 */
export const READ_ONLY_POST_ROUTES = [
  // base-operations-monitor now also processes the audited letter outbox and
  // is classified through that real service, rather than as a read-only POST.
  // POST is a guarded, explicit HTTP 501; no role repair or data mutation occurs.
  'admin/fix-super-admin-roles/route.ts',
  // POST answers HTTP 501 to a caller that passes the staging and signature gates: the deadline-engine proof is retired and writes nothing.
  'staging-proof/deadline-engine/scenario/route.ts',
  // ai/classify, ai/match-precedents, ai/search and ai/summarize now write an atomic audit record, so they are audited routes, not read-only.
  // The education reminder job only reads and sends email; it writes no row, and its per-send outcome is the job result.
  'cron/education-reminders/route.ts',
  // Signed provider callbacks for base-release exclusions: after signature verification, payment and fulfillment events
  // answer HTTP 501 (dues payments and rewards fulfillment are not in the base release) and every other topic is ignored.
  // Neither writes a row; they return to audited routes only when that processing is implemented again.
  'integrations/shopify/webhooks/route.ts',
  'payments/webhooks/paypal/route.ts',
  'ai/mamba/route.ts', 'ai/pension/plans/[id]/trustee-summary/route.ts',
  'ai/semantic-search/route.ts', 'carbon/validate/route.ts',
  // voice/transcribe writes an atomic audit record of each transcription, so it is an audited route, not read-only.
  'calendar-sync/connections/route.ts',
  'clause-library/search/route.ts', 'cognition/precedents/route.ts', 'compliance/validate/route.ts', 'emergency/pipeda/route.ts',
  'exit-interviews/graph-query/route.ts', 'exit-interviews/mitigation-comparison/route.ts', 'exit-interviews/scenarios/route.ts',
  'exit-interviews/search/route.ts', 'exit-interviews/simulation/route.ts', 'labour-standards/[jurisdiction]/compliance-check/route.ts',
  'members/segments/preview/route.ts', 'pension/t4a/route.ts', 'precedents/search/route.ts', 'profile/roles/route.ts',
  'social-media/analytics/route.ts', 'v2/[...path]/route.ts',
  'voting/verify/route.ts', 'workspace/telemetry/route.ts',
]

/**
 * Writes that cannot be attributed to an authenticated actor and organization, so an organization-keyed audit row cannot
 * be written for them: public pseudonymous intake, capability-token assessment flows, anonymous product telemetry, and
 * cron-secret platform jobs. Each is bounded by a control the route must be shown to carry (the manifest test checks it),
 * so the exemption is a statement about what the route is bounded by, not a gap in attention.
 */
export const UNATTRIBUTABLE_WRITE_ROUTES: Record<string, { why: string; control: RegExp }> = {
  // These two were counted atomically audited only because every route importing the e-mail sender also reached operation-audit.ts, which
  // contains persistAtomicAudit. They have no organization to audit against (the caller is anonymous); platform-auth records the request in
  // its own auth audit log, and the routes are limited per client address by the proxy.
  'auth/forgot-password/route.ts': { why: 'Anonymous password-reset request with a neutral answer; there is no organization or actor. platform-auth records password_reset_request in its own auth audit log.', control: /forgotPassword\(/ },
  'auth/magic-link/request/route.ts': { why: 'Anonymous sign-in link request with a neutral answer; there is no organization or actor. platform-auth records magic_link_requested in its own auth audit log.', control: /requestMagicLink\(/ },
  'icra/start/route.ts': { why: 'Public pseudonymous assessment intake; no actor, no tenant.', control: /guardPublicIntake|rateLimit\(/ },
  'icra/submit/route.ts': { why: 'Public assessment submission by capability; no actor, no tenant.', control: /guardPublicIntake|rateLimit\(|assessment-capability/ },
  'icra/[assessmentId]/answer/route.ts': { why: 'Answer to a pseudonymous assessment, authorised by its capability token.', control: /assessment-capability|rateLimit\(/ },
  'icra/[assessmentId]/submit/route.ts': { why: 'Submission of a pseudonymous assessment, authorised by its capability token.', control: /assessment-capability|rateLimit\(/ },
  'icra/[assessmentId]/capability/exchange/route.ts': { why: 'Exchanges a capability for a cookie; writes nothing audit-relevant.', control: /assessment-capability|rateLimit\(/ },
  'icra/checkout/route.ts': { why: 'Creates a payment-provider session for a pseudonymous assessment; no actor.', control: /assessment-capability|guardPublicIntake|rateLimit\(/ },
  'icra/email-results/route.ts': { why: 'Emails results of a pseudonymous assessment to its holder; no actor.', control: /assessment-capability|guardPublicIntake|rateLimit\(/ },
  'icra/telemetry/route.ts': { why: 'Anonymous product telemetry.', control: /rateLimit\(|checkRateLimit\(/ },
  'contact/route.ts': { why: 'Public contact form: stores the submission in the system-only contact_submissions table before the CRM sync; no actor, no tenant (the row is platform-wide intake, not tenant data).', control: /guardPublicIntake/ },
  'workbook/checkout/route.ts': { why: 'Creates a payment-provider checkout session for a pseudonymous workbook, which is a bearer reference until claimed (the claim is audited); it stores nothing for the buyer here.', control: /guardPublicIntake/ },
  'workbook/start/route.ts': { why: 'Public pseudonymous workbook intake; the id is a bearer reference until claimed (the claim is audited).', control: /guardPublicIntake/ },
  'communications/unsubscribe/[recipientId]/route.ts': { why: 'Recipient unsubscribe by an action-bound, signed link (no session, no acting user). The append-only consent_records row it writes is the evidence of the change, and the write is confined to the organization the signed link names.', control: /verifyTrackingToken\(/ },
  'pilot/events/route.ts': { why: 'Pilot usage telemetry stamped from the session; an audit row per usage event would flood the audit log.', control: /withRoleAuth|withApiAuth/ },
  'location/track/route.ts': { why: 'Per-ping location telemetry of a consenting member; consent, geofence and disable changes are audited.', control: /withApiAuth/ },
  'cron/external-data-sync/route.ts': { why: 'Platform-wide reference data refresh; no acting organization.', control: /cron:\s*true/ },
  'cron/location-retention/route.ts': { why: 'Platform-wide 24-hour retention sweep over user-scoped location rows; no acting organization. Its evidence row (location_deletion_log) commits in the same system transaction, so a failed evidence write keeps the data for the next run.', control: /cron:\s*true/ },
  'organizations/switch/route.ts': { why: 'Session rotation is owned and audited by platform-auth; the legacy branch only validates membership and stores nothing.', control: /auth\(\)/ },
  'cron/sla-watchdog/route.ts': { why: 'Platform-wide scan with no acting organization; it writes one deduplicated inbox alert per claim, kind and deadline inside each organization\'s own context (an audit row per alert would double every alert), plus metrics.', control: /cron:\s*true|CRON_SECRET|verifyCronAuth|cronAuth/i },
}

const ATOMIC_AUDIT = /persistAtomicAudit|appendMandatoryAudit|performAtomic(?:System)?AuditedOperation/

/**
 * Platform-auth services whose audit record is part of the operation (a failed write fails and rolls back the change).
 * Each entry names the source that must carry that guarantee; route-coverage-manifest.test.ts verifies it.
 */
export const AUTH_MANDATORY_AUDIT_SERVICES: Record<string, { file: string; proof: RegExp }> = {
  createInvite: { file: 'invites/service.ts', proof: /\},\s*true\)\s*\n\s*\n\s*return \{ success: true, inviteId/ },
  reissueInvite: { file: 'invites/service.ts', proof: /logEvent\('invite_reissued',[\s\S]*?\}, true\)/ },
  revokeInvite: { file: 'invites/service.ts', proof: /logEvent\('invite_revoked',[\s\S]*?\}, true\)/ },
  updateOrgAuthPolicy: { file: 'policy/admin.ts', proof: /await withAuthSavepoint\(async \(\) => db\.insert\(authAuditLog\)[\s\S]*?org_policy_updated/ },
  disableMfa: { file: 'mfa/service.ts', proof: /mfa_disabled[\s\S]*?\}, db, true\)/ },
  enrollMfa: { file: 'mfa/service.ts', proof: /await logEvent\('mfa_enroll_started', \{ userId: input\.userId \}, db, true\)/ },
  verifyEnrollment: { file: 'mfa/service.ts', proof: /await logEvent\('mfa_enrolled', \{ userId: input\.userId \}, db, true\)/ },
}
/**
 * Governance lifecycle operations of the authority store (lib/authority/store/lifecycle.ts and mutations.ts), each mapped to
 * the store functions it must reach. Every one of them records its audit row with auditAuthorityMutation on the SAME
 * executor as its write, and the database's deferred constraint trigger (platform 0013) refuses COMMIT for any authority
 * event no canonical audit row names. route-coverage-manifest.test.ts verifies each body still makes those calls.
 */
export const KERNEL_GOVERNANCE_AUDITED_CALLS: Record<string, { file: 'lifecycle.ts' | 'mutations.ts'; reaches: readonly string[] }> = {
  draftIssuanceRule: { file: 'lifecycle.ts', reaches: ['auditAuthorityMutation(exec'] },
  draftDefaultIssuanceRules: { file: 'lifecycle.ts', reaches: ['draftIssuanceRule(exec'] },
  requestRuleAdoption: { file: 'lifecycle.ts', reaches: ['auditAuthorityMutation(exec', 'openApprovalRequest(exec'] },
  activateIssuanceRule: { file: 'lifecycle.ts', reaches: ['auditAuthorityMutation(exec'] },
  retireIssuanceRule: { file: 'lifecycle.ts', reaches: ['auditAuthorityMutation(exec'] },
  issueMandate: { file: 'lifecycle.ts', reaches: ['insertMandate(exec'] },
  requestIssuanceApproval: { file: 'lifecycle.ts', reaches: ['openApprovalRequest(exec'] },
  acceptInstrument: { file: 'lifecycle.ts', reaches: ['insertAcceptance(exec'] },
  changeMandate: { file: 'lifecycle.ts', reaches: ['changeMandateState(exec'] },
  issueDelegation: { file: 'lifecycle.ts', reaches: ['insertDelegation(exec'] },
  revokeDelegationGoverned: { file: 'lifecycle.ts', reaches: ['revokeDelegationRow(exec'] },
  declareOwnRecusal: { file: 'lifecycle.ts', reaches: ['insertRecusal(exec'] },
  liftRecusal: { file: 'lifecycle.ts', reaches: ['liftRecusalRow(exec'] },
  succeedOffice: { file: 'lifecycle.ts', reaches: ['revokeDelegationGoverned(exec', 'changeMandate(exec', 'issueMandate(exec'] },
  recordApprovalDecision: { file: 'mutations.ts', reaches: ['auditAuthorityMutation(exec'] },
}
/** The store row writers the governance operations reach; each must audit on its own executor (verified by test). */
export const KERNEL_AUDITED_WRITERS = ['insertMandate', 'changeMandateState', 'insertDelegation', 'revokeDelegation', 'insertAcceptance', 'insertRecusal', 'liftRecusalRow', 'openApprovalRequest']
/**
 * Case-assignment mutators that go through the authority store, whose relationship writes record their audit row on the
 * same executor (mutations.ts: insertRelationship / revokeRelationship call auditAuthorityMutation). Verified by test.
 */
export const KERNEL_AUDITED_CALLS = ['assignCase', 'reassignCase', 'revokeCaseAssignment', 'grantCaseAccessGuarded', 'revokeCaseAccessGuarded', 'assignPrimaryRepresentative', ...Object.keys(KERNEL_GOVERNANCE_AUDITED_CALLS)]
const KERNEL_AUDITED_CALL = new RegExp(`\\b(${KERNEL_AUDITED_CALLS.join('|')})\\(`)
const AUTH_AUDITED_CALL = new RegExp(`\\b(${Object.keys(AUTH_MANDATORY_AUDIT_SERVICES).join('|')})\\(`)

/** First-party modules the route imports (the `@/` alias and relative paths), resolved to files that exist. */
function localImports(root: string, file: string, source: string): string[] {
  const out: string[] = []
  for (const m of source.matchAll(/from\s*['"]((?:@\/|\.{1,2}\/)[^'"]+)['"]/g)) {
    const spec = m[1]
    const base = spec.startsWith('@/') ? join(root, spec.slice(2)) : join(dirname(file), spec)
    for (const candidate of [`${base}.ts`, join(base, 'index.ts')]) {
      if (existsSync(candidate) && !candidate.includes(`${sep}app${sep}api${sep}`)) { out.push(candidate); break }
    }
  }
  return out
}

/** Statements that change stored state: ORM writes and raw SQL writes. */
const WRITE_TOKEN = /\.(insert|update|delete)\(|\b(INSERT\s+INTO|UPDATE\s+\w|DELETE\s+FROM|TRUNCATE)\b|putBlob\(|deleteBlob\(|\.transaction\(/i

/** The route's first-party modules to a bounded depth (the route's own imports, then theirs). */
function reachable(root: string, file: string, source: string, depth: number, seen = new Set<string>()): string[] {
  const out: string[] = []
  for (const f of localImports(root, file, source)) {
    if (seen.has(f)) continue
    seen.add(f)
    out.push(f)
    if (depth > 1) out.push(...reachable(root, f, readFileSync(f, 'utf8'), depth - 1, seen))
  }
  return out
}

/** The generic-CRUD governance class of each table, read from lib/api/crud-governance.ts (the one place that decides it). */
function crudGovernanceByTable(root: string): Map<string, string> {
  const text = readFileSync(join(root, 'lib', 'api', 'crud-governance.ts'), 'utf8').replace(/\/\/[^\n]*/g, '')
  const out = new Map<string, string>()
  for (const m of text.matchAll(/const (DENIED|SUBJECT_OWNED|OWN_ROWS_READ|READ_ONLY|OPERATIONAL) = \[([\s\S]*?)\] as const/g)) {
    for (const name of m[2].matchAll(/'([\w]+)'/g)) out.set(name[1], m[1])
  }
  return out
}

function schemaTableNames(root: string): Map<string, string> {
  const out = new Map<string, string>()
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) visit(path)
      else if (/\.ts$/.test(entry.name)) {
        for (const m of readFileSync(path, 'utf8').matchAll(/export const (\w+)\s*=\s*pgTable\(\s*["'`](\w+)["'`]/g)) out.set(m[1], m[2])
      }
    }
  }
  visit(join(root, 'db', 'schema'))
  return out
}

/**
 * A generic CRUD route whose table is not OPERATIONAL (or SUBJECT_OWNED with an owner column) refuses every write with a 403 in
 * assertCrudWrite, so exporting POST/PATCH/DELETE does not make it a route that changes state. It was reported as mutating, with a
 * CRUD_ATOMIC audit, which overstated both.
 */
function crudWritesRefused(source: string, tables: Map<string, string>, names: Map<string, string>): boolean {
  const variable = /crudRoutes\(\s*\{[\s\S]*?\btable:\s*(\w+)/.exec(source)?.[1]
  const name = variable ? names.get(variable) : undefined
  if (!name) return false
  const governance = tables.get(name) ?? 'DENIED'
  if (governance === 'OPERATIONAL') return false
  if (governance === 'SUBJECT_OWNED' && /\bownerColumn\s*:/.test(source)) return false
  return true
}

function auditOf(route: string, source: string, guard: RouteGuard, mutating: boolean, imports: string[]): RouteAudit {
  if (!mutating) return 'READ_ONLY'
  if (BALLOT_SECRECY_EXEMPT_ROUTES.includes(route)) return 'EXEMPT_BALLOT_SECRECY'
  if (route in COMPUTE_ONLY_ROUTES || READ_ONLY_POST_ROUTES.includes(route)) return 'COMPUTE_ONLY'
  if (route in UNATTRIBUTABLE_WRITE_ROUTES) return 'EXEMPT_UNATTRIBUTABLE'
  // The checkpoint IS a canonical audit row, not a detached business write.
  // Keep this narrow delegation bound to its real service. The manifest
  // regression verifies the shared executor, and native tests prove actual
  // INSERT failure, rollback and concurrent retry identity on that schema.
  if (route === 'cron/daily-audit-seal/route.ts' &&
      /from ['"]@\/lib\/audit\/daily-audit-seal-runtime['"]/.test(source) &&
      /await runDailyAuditSeals\(\)/.test(source)) return 'ATOMIC_SERVICE'
  // The legacy event item API delegates PATCH/DELETE to the canonical handler, whose tenant-locked
  // transaction commits its mutation and mandatory audit together. This is a narrow, pinned alias:
  // the manifest ratchet checks both the delegate and the canonical audited implementation.
  if (route === 'events/[id]/route.ts' &&
      /from ['"]@\/app\/api\/calendar\/events\/\[id\]\/route['"]/.test(source) &&
      /canonicalPATCH\(request/.test(source) && /canonicalDELETE\(request/.test(source)) {
    return 'ATOMIC_SERVICE'
  }
  if (guard === 'CRUD_FACTORY') return 'CRUD_ATOMIC'
  if (ATOMIC_AUDIT.test(source)) return 'ATOMIC'
  // A reviewed SQL purpose constructor is atomic only for an actual invoked
  // mutation export; a guarded/audited sibling read lends it no authority.
  const liveMutations = methodsOf(source).filter(method => MUTATING.has(method) && !retiredMethodsOf(source).includes(method))
  if (liveMutations.length && liveMutations.every(method => delegatedRouteBoundaries(source, method)
    .some(boundary => boundary.audit === 'ATOMIC_SERVICE'))) return 'ATOMIC_SERVICE'
  // performAuditedOperation records the intent, then runs the effect, then records the outcome, each in its own transaction (see
  // lib/audit/operation-audit.ts). That is a durable two-phase record, not an atomic one: the effect and its audit row do not commit
  // together. operation-audit.ts itself contains persistAtomicAudit, so a route that only reaches it through that module is not atomic.
  // The route is two-phase if it calls the operation itself or invokes a named operation that reaches it (lib/../call-reach.ts). A module that merely
  // contains the call in an unrelated function does not make every route that imports it two-phase.
  const reached = imports.filter((f) => !f.endsWith('operation-audit.ts'))
  if (/\bperformAuditedOperation\(/.test(source) || invokesTarget(source, reached)) {
    return 'INTENT_OUTCOME'
  }
  if (reached.some((f) => ATOMIC_AUDIT.test(readFileSync(f, 'utf8')))) return 'ATOMIC_SERVICE'
  if (AUTH_AUDITED_CALL.test(source) || KERNEL_AUDITED_CALL.test(source)) return 'ATOMIC_SERVICE'
  // A mutating method whose handler and everything it reaches contain no write is read-only in effect.
  if (!WRITE_TOKEN.test(source) && !imports.some((f) => WRITE_TOKEN.test(readFileSync(f, 'utf8')))) return 'NO_WRITES_FOUND'
  if (/auditLog|auditDataMutation|auditSecurityEvent|logAuditEvent|recordAudit/.test(source)) return 'BEST_EFFORT'
  return 'NONE'
}

export function scanRoutes(root: string): RouteEntry[] {
  const api = join(root, 'app', 'api')
  const governance = crudGovernanceByTable(root)
  const tableNames = schemaTableNames(root)
  const entries = walk(api)
    .map((file) => {
      const source = readFileSync(file, 'utf8')
      const methods = methodsOf(source)
      const retiredMethods = retiredMethodsOf(source).filter((method) => methods.includes(method))
      const wholly = methods.length > 0 && retiredMethods.length === methods.length
      const guard = wholly ? 'RETIRED' : guardOf(source)
      // A retired route is mutating by its HTTP methods, as before; a route that serves live methods beside retired ones is mutating by the live ones.
      const mutating = (wholly ? methods : methods.filter((m) => !retiredMethods.includes(m))).some((m) => MUTATING.has(m)) && !(guard === 'CRUD_FACTORY' && crudWritesRefused(source, governance, tableNames))
      return {
        route: relative(api, file).split(sep).join('/'),
        methods,
        ...(retiredMethods.length > 0 && !wholly ? { retiredMethods } : {}),
        mutating,
        guard,
        kernel: delegatedRouteBoundaries(source).some(boundary => boundary.kernel) || /lib\/authority|case-access-service|lib\/documents\/(?:download-issuance|ocr-authority|intake-lifecycle)|authority\/store\/route-adapter|findReadableCase\(|requireCaseFilingCapacity\(|hasCaseFilingCapacity\(|requireKernelCaseAction\(/.test(source) || /\b(?:listCaseDeadlines|createCaseDeadline|changeCaseDeadline)\(/.test(source)
          || /\b(?:readGrievanceProcedure|recordProcedureBinding|recordProceduralFact|voidProceduralFact|computeGrievanceDeadline|resolveProceduralException|readGroupParticipants|addGroupParticipant|withdrawGroupParticipant|recordRepresentation|readRepresentationRecords|assembleHandoffPacket|listHandoffPackets)\(/.test(source),
        subordinate: (/lib\/messaging\/thread-(access|assignment|lifecycle|read-state)/.test(source)
          ? 'THREAD_POLICY'
          : /withExternalMatterResourceAuth/.test(source) || delegatedRouteBoundaries(source).some(boundary => boundary.subordinate === 'EXTERNAL_AUTHORITY')
            ? 'EXTERNAL_AUTHORITY'
            : delegatedRouteBoundaries(source).some(boundary => boundary.subordinate === 'GOVERNED_MATTER_POLICY')
              ? 'GOVERNED_MATTER_POLICY'
            : null) as RouteEntry['subordinate'],
        data: dataOf(source, guard),
        audit: auditOf(relative(api, file).split(sep).join('/'), source, guard, mutating, reachable(root, file, source, 3)),
      }
    })
    .sort((a, b) => a.route.localeCompare(b.route))
  // A route that only re-exports another route is governed by, and counted as, its target.
  const byFile = new Map(entries.map((e) => [e.route, e]))
  for (const e of entries) {
    if (e.guard !== 'DELEGATED') continue
    const source = readFileSync(join(api, e.route), 'utf8')
    const spec = source.match(/(?:\bas\s+Delegate\w+[^}]*\}|export\s*(?:\*|\{[^}]*\}))\s*from\s*['"](\.{1,2}\/[^'"]+)['"]/)?.[1]
    const target = spec ? byFile.get(relative(api, join(api, e.route, '..', spec + '.ts')).split(sep).join('/')) : undefined
    if (target && target.guard === 'RETIRED') e.guard = 'RETIRED'
    // Which of the delegating file's methods the target retires: the delegate answers 501 for those and serves the rest.
    const retired = (target?.retiredMethods ?? []).filter((method) => e.methods.includes(method))
    if (retired.length > 0) {
      if (retired.length === e.methods.length) e.guard = 'RETIRED'
      else {
        e.retiredMethods = retired
        e.mutating = e.methods.some((method) => MUTATING.has(method) && !retired.includes(method))
      }
    }
    if (target) { e.kernel = target.kernel; e.subordinate = target.subordinate; e.data = target.data; e.audit = target.audit }
  }
  return entries
}

/** Domains whose records are cases, documents or messages: their routes belong on the authority kernel. */
export const KERNEL_DOMAINS = /^(cases|claims|grievances|documents|messages|investigations|external\/grievances)\//

/** A mutating route with no route-level atomic audit (a service it calls may still audit; this is the evidence gap). */
export const auditGap = (e: RouteEntry) =>
  e.mutating && (e.audit === 'NONE' || e.audit === 'BEST_EFFORT') && !['RETIRED', 'PLATFORM_AUTH_HANDLER'].includes(e.guard)

export const kernelPending = (e: RouteEntry) =>
  e.mutating && KERNEL_DOMAINS.test(e.route) && !e.kernel && e.guard !== 'RETIRED' && e.subordinate === null

export function summarize(entries: RouteEntry[]) {
  const tally = <K extends string>(pick: (e: RouteEntry) => K, only: (e: RouteEntry) => boolean = () => true) => {
    const out: Record<string, number> = {}
    for (const e of entries.filter(only)) out[pick(e)] = (out[pick(e)] ?? 0) + 1
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)))
  }
  return {
    routes: entries.length,
    mutating: entries.filter((e) => e.mutating).length,
    kernel: entries.filter((e) => e.kernel).length,
    byGuard: tally((e) => e.guard),
    mutatingByGuard: tally((e) => e.guard, (e) => e.mutating),
    mutatingByAudit: tally((e) => e.audit, (e) => e.mutating),
    mutatingByData: tally((e) => e.data, (e) => e.mutating),
  }
}
