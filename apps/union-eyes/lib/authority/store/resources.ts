/**
 * Authority store — authoritative resource-fact loaders.
 *
 * Every fact comes from a current, server-side, organization-scoped record. No
 * client claim, role seniority or token content contributes. Where the source
 * schema cannot truthfully supply a fact, the loader does NOT guess: it omits the
 * fact (so a scoped authority cannot match) or returns null / throws, which the
 * enforcement wrapper turns into a denial.
 *
 * Source coverage (see docs/union-eyes/convergence for the full matrix):
 *   case          public.grievances, else public.claims (creator, represented member, classification) + ue_authority_resource_relationships
 *                 (governed assignments) + ue_authority_workaid_matters (counsel control)
 *   document      public.documents + public.document_links (every link that names a case of the tenant, resolved to the model
 *                 that holds the identifier; a document on several cases needs authority on each of them)
 *   financial     public.payments (amount, currency) + ue_authority_financial_steps
 *   review        ue_authority_reviews
 *   workaid       ue_authority_workaid_matters (union-side references only)
 *   message       message_threads (identity of the conversation only; never its subject or body)
 * No authoritative source exists for: case unit/territory, case respondents,
 * member financial records keyed to a principal, or WorkAid counsel content.
 */
import { loadDocumentCaseTargets } from '@/lib/documents/case-document-target'
import { loadCaseSubmissionSource } from '@/lib/documents/case-submission-source'
import { createHash } from 'node:crypto'
import { requireBaseFinancialAuthority } from '@/lib/finance/base-release-boundary'
import type {
  AuthorityRequest,
  CaseFacts,
  FinancialTransactionFacts,
  CouncilElectionFacts,
  GovernanceReviewFacts,
  MessageRetentionFacts,
  MessageThreadFacts,
  ResourceFacts,
  ResourceRelationship,
  WorkAidMatterFacts,
} from '../ontology'
import { ACTIVE_CASE_RESPONDENT_SQL, validInstant } from '../common'
import { DEFAULT_DOCUMENT_CLASS_POLICY, type DocumentClassPolicy } from '../document-class'
import { AuthorityStoreError, isPrincipalId, isUuid, parsePgTextArray, type SqlExecutor } from './executor'
import { activeMembershipSource } from './active-membership-source'
import { currentStateContextEnabled } from '@/lib/auth/canonical-bootstrap'
import {readFormalPersonIdentity} from './formal-person-source'
import type { MembershipSource } from './facts'
import { resolveFormalRepresentedIdentity, type DirectoryPersonIdentity } from '../represented-member-identity'

type Row = Record<string, unknown>

export interface LoadedResource {
  resource: ResourceFacts
  /** Relationships DERIVED from source records (origin 'derived' or explicit rows owned elsewhere). */
  relationships?: ResourceRelationship[]
}

export type ResourceLoader = (exec: SqlExecutor, req: AuthorityRequest, now: Date) => Promise<LoadedResource | null>

/** Deterministic uuid-shaped id for a derived row, so facts stay stable across loads. */
export function derivedId(...parts: string[]): string {
  const h = createHash('sha256').update(parts.join('|')).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

const toDate = (v: unknown): Date => {
  const d = v instanceof Date ? v : new Date(String(v))
  if (Number.isNaN(d.getTime())) throw new Error(`unmappable timestamp: ${String(v)}`)
  return d
}

/** Exact decimal-string -> integer minor units. Never goes through floating point. */
export function decimalToMinor(value: unknown): number {
  const text = String(value).trim()
  const m = /^(\d{1,15})(?:\.(\d{1,2}))?$/.exec(text)
  if (!m) throw new Error(`amount is not a non-negative decimal with at most 2 places: ${text}`)
  const minor = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || '0')
  if (!Number.isSafeInteger(minor)) throw new Error('amount exceeds the safe integer range')
  return minor
}

// ── Case ─────────────────────────────────────────────────────────────────────

export async function loadCase(exec: SqlExecutor, req: AuthorityRequest, now: Date, policy: DocumentClassPolicy = DEFAULT_DOCUMENT_CLASS_POLICY, identityMemberships: MembershipSource = activeMembershipSource): Promise<LoadedResource | null> {
  const org = req.resource.organizationId
  if (!isUuid(org) || !isUuid(req.resource.id)) return null
  if (!validInstant(now)) throw new Error('invalid case evaluation clock')
  const scopes = (await exec.query<Row>(
    `SELECT s.*, u.organization_id::text AS unit_organization_id, u.status::text AS unit_status, u.archived_at AS unit_archived_at,
            t.organization_id::text AS territory_organization_id,t.retired_at AS territory_retired_at,t.source_instrument AS territory_instrument
       FROM public.case_authority_scopes s
       LEFT JOIN public.bargaining_units u ON u.id=s.unit_id
       LEFT JOIN public.case_territories t ON t.id=s.territory_id
      WHERE s.organization_id=$1::uuid AND s.case_id=$2::uuid`, [org, req.resource.id],
  )).rows
  if (scopes.length > 1) throw new Error('contradictory case authority scope')
  const scope = scopes[0]
  const grievance = (await exec.query<Row>(
    `SELECT id::text AS id,organization_id::text AS organization_id,created_by,
            grievant_id::text AS legacy_represented_member_id,represented_member_user_id,source_system,external_case_id,created_at,
            COALESCE(is_confidential,false) AS is_confidential,COALESCE(has_legal_implications,false) AS has_legal_implications
       FROM public.grievances WHERE organization_id=$1::uuid AND id=$2::uuid`, [org, req.resource.id],
  )).rows[0]
  const claim = (await exec.query<Row>(
    `SELECT claim_id::text AS id,organization_id::text AS organization_id,member_id AS created_by,
            member_id AS represented_member_id,created_at,false AS is_confidential,false AS has_legal_implications
       FROM public.claims WHERE organization_id=$1::uuid AND claim_id=$2::uuid`, [org, req.resource.id],
  )).rows[0]
  if (!grievance && !claim) return null
  if (grievance) {
    const represented = grievance.represented_member_user_id == null ? null : String(grievance.represented_member_user_id)
    const legacy = grievance.legacy_represented_member_id == null ? null : String(grievance.legacy_represented_member_id)
    if (currentStateContextEnabled()) {
      try{
        const resolution=await readFormalPersonIdentity(exec,org,req.resource.id)
        grievance.represented_member_id=resolution.principalUserId
        grievance.represented_person_identity={state:resolution.basis==='unresolved'?'review_required':'resolved',basis:resolution.basis,reason:resolution.reason}
      }catch(error){
        if(!(error instanceof AuthorityStoreError)||error.code!=='DENIED')throw error
        // A read-less actor receives no represented-person fact. The unchanged kernel
        // must still evaluate its independent creator, assignment and mandate sources.
        grievance.represented_member_id=null
        grievance.represented_person_identity={state:'not_disclosed',basis:'unresolved',reason:null}
      }
    } else if (represented !== null && legacy === null) {
      // An explicit recorded canonical reference is an identity fact. The unchanged kernel's current
      // canonical membership/lifecycle check still decides whether this request may exercise it.
      const valid=isPrincipalId(represented)
      grievance.represented_member_id = valid?represented:null
      grievance.represented_person_identity = valid?{ state: 'resolved', basis: 'explicit_canonical', reason: null }
        :{state:'review_required',basis:'unresolved',reason:'person_identity_requires_review'}
    } else {
      const candidate = represented ?? legacy
      const linked = (await exec.query<{id:string;organization_id:string;user_id:string;status:string;deleted_at:unknown|null}>(
        `SELECT id::text,organization_id::text,user_id,status,deleted_at FROM public.organization_members
          WHERE organization_id=$1::uuid AND (user_id=$2 OR id=$3::uuid)`,[org,candidate,legacy])).rows
      const directoryRows:DirectoryPersonIdentity[]=linked.map(r=>({id:r.id,organizationId:r.organization_id,userId:r.user_id,status:r.status,deletedAt:r.deleted_at}))
      const memberships = candidate && isPrincipalId(candidate) ? await identityMemberships(exec,org,[candidate]) : []
      const resolution=resolveFormalRepresentedIdentity({organizationId:org,canonicalUserId:represented,legacyGrievantId:legacy,
        importBusinessProvenance:grievance.source_system!=null||grievance.external_case_id!=null,directoryRows,canonicalMemberships:memberships})
      // Person ambiguity suppresses only the derived subject relationship. A separately governed
      // staff relationship or the immutable creator is still evaluated by the unchanged kernel.
      // Typed-parent/mirror ambiguity below remains a hard refusal for the whole resource.
      grievance.represented_member_id = resolution.principalUserId
      grievance.represented_person_identity = { state: resolution.basis === 'unresolved' ? 'review_required' : 'resolved',
        basis: resolution.basis, reason: resolution.basis==='unresolved'?'person_identity_requires_review':resolution.reason }
    }
  }
  let row: Row
  if (scope) {
    const claimParent = scope.claim_id != null && scope.grievance_id == null && String(scope.claim_id) === req.resource.id
    const grievanceParent = scope.grievance_id != null && scope.claim_id == null && String(scope.grievance_id) === req.resource.id
    if (!claimParent && !grievanceParent) throw new Error('invalid canonical case parent')
    if (claimParent) {
      if (!claim) throw new Error('canonical claim parent is missing')
      row = claim
      if (grievance) {
        const original = (await exec.query<{ metadata: Record<string, unknown> | null }>(
          'SELECT metadata FROM public.claims WHERE organization_id=$1::uuid AND claim_id=$2::uuid', [org, req.resource.id],
        )).rows[0]
        if (original?.metadata?.escalatedGrievanceId !== req.resource.id || original.metadata.escalationKernelIdentity !== req.resource.id)
          throw new Error('same-id formal continuation has no coherent original-record provenance')
        const recordedAt = scope.mirror_recorded_at == null ? null : toDate(scope.mirror_recorded_at)
        if (String(scope.grievance_mirror_id) !== req.resource.id || !recordedAt || recordedAt.getTime() > now.getTime()
          || !isPrincipalId(scope.mirror_recorded_by) || grievance.represented_member_user_id !== claim.represented_member_id) {
          throw new Error('same-id grievance has no coherent governed mirror provenance')
        }
        // A formal mirror can narrow classification; it never replaces the canonical creator, member or governed scope.
        row = { ...claim, is_confidential: grievance.is_confidential === true, has_legal_implications: grievance.has_legal_implications === true }
      } else if (scope.grievance_mirror_id != null) throw new Error('recorded grievance mirror is missing')
    } else {
      if (!grievance || claim) throw new Error('ambiguous or missing canonical grievance parent')
      row = grievance
    }
  } else {
    if (grievance && claim) throw new Error('ambiguous same-id case parents lack governed provenance')
    row = grievance ?? claim!
  }
  if (scope?.unit_id != null && scope.unit_organization_id !== org) throw new Error('case unit belongs to another organization or is missing')
  if (scope?.territory_id != null && scope.territory_organization_id !== org) throw new Error('case territory belongs to another organization or is missing')
  const respondents = scope ? (await exec.query<Row>(
    `SELECT respondent_user_id FROM public.case_respondents WHERE organization_id=$1::uuid AND scope_id=$2::uuid
       AND ${ACTIVE_CASE_RESPONDENT_SQL.replaceAll('clock_timestamp()', '$3::timestamptz')}`,
    [org, scope.id, now],
  )).rows : []
  if (respondents.some(party => !isPrincipalId(party.respondent_user_id))) throw new Error('case respondent identity is malformed')

  // Counsel control comes only from an accepted, unwithdrawn WorkAid referral.
  const counsel = (
    await exec.query<Row>(
      `SELECT 1 FROM public.ue_authority_workaid_matters
        WHERE organization_id = $1::uuid AND case_id = $2::uuid AND counsel_accepted_at IS NOT NULL AND withdrawn_at IS NULL`,
      [org, req.resource.id],
    )
  ).rows.length > 0

  const facts: CaseFacts = {
    kind: 'case',
    id: String(row.id),
    organizationId: String(row.organization_id),
    // Jurisdiction is an adopted persisted fact, never inferred from the organization or workplace.
    unitId: scope?.unit_id != null && scope.unit_status === 'active' && scope.unit_archived_at == null ? String(scope.unit_id) : null,
    territoryId: scope?.territory_id != null && scope.territory_retired_at == null && typeof scope.territory_instrument === 'string'
      && scope.territory_instrument.trim().length > 0 ? String(scope.territory_id) : null,
    // Legal implications are the only privilege signal; confidentiality is carried separately.
    classification: row.has_legal_implications === true ? 'privileged' : 'standard',
    confidential: row.is_confidential === true,
    counselControlled: counsel,
    adverseUserIds: [...new Set(respondents.map(party => String(party.respondent_user_id)))],
    ...(row === grievance ? { representedPersonIdentity: grievance?.represented_person_identity as CaseFacts['representedPersonIdentity'] } : {}),
  }
  if (req.action === 'case:submit_own_evidence') {
    // This fact never comes from a request/role/metadata label. A formalized primary
    // phase cannot accept another original submission under its shared case identity.
    facts.primarySubmissionOpen = false
    if (claim && !grievance) {
      const current = (await exec.query<{ status: string; closed_at: unknown; resolution_outcome: string | null; metadata: Record<string, unknown> | null }>(
        'SELECT status::text AS status,closed_at,resolution_outcome,metadata FROM public.claims WHERE organization_id=$1::uuid AND claim_id=$2::uuid',
        [org, req.resource.id],
      )).rows[0]
      facts.primarySubmissionOpen = !!current && current.closed_at == null && current.resolution_outcome !== 'escalated_to_grievance'
        && !current.metadata?.escalatedGrievanceId && !current.metadata?.escalationKernelIdentity
        && ['submitted', 'under_review', 'assigned', 'investigation', 'pending_documentation'].includes(current.status)
    }
  }
  if (req.action === 'case:read_own_submission' && isUuid(req.documentId)) {
    const doc = await loadDocument(exec, org, req.documentId, policy)
    facts.requestedDocumentIsPrincipalsOwnSubmission =
      !!doc && !doc.privileged && doc.uploadedBy === req.principalUserId && doc.caseIds.includes(facts.id)
  }

  const relationships: ResourceRelationship[] = []
  const creator = row.created_by as string | null
  if (isPrincipalId(creator)) {
    relationships.push({
      id: derivedId('creator', facts.id, creator),
      organizationId: org,
      principalUserId: creator,
      resource: { type: 'case', id: facts.id, organizationId: org },
      relation: 'creator',
      permissions: [],
      privilegedAccess: false,
      origin: 'derived',
      grantedBy: null,
      status: 'active',
      effectiveAt: toDate(row.created_at),
      expiresAt: null,
      revokedAt: null,
    })
  }

  const representedMember = row.represented_member_id as string | null
  if (isPrincipalId(representedMember) && representedMember !== creator) {
    relationships.push({
      id: derivedId('represented_member', facts.id, representedMember),
      organizationId: org,
      principalUserId: representedMember,
      resource: { type: 'case', id: facts.id, organizationId: org },
      relation: 'represented_member', permissions: [], privilegedAccess: false,
      origin: 'derived', grantedBy: null, status: 'active',
      effectiveAt: toDate(row.created_at), expiresAt: null, revokedAt: null,
    })
  }

  // Authorship and represented-member identity come from their explicit case fields, never generic related-case links or contact details.
  // Every assignment, ownership and collaborator
  // relationship is an explicit, governed kernel record loaded with the principal's facts (ue_authority_resource_relationships).
  // The pre-kernel collaborator table is deliberately not read: it carried flags, not governed grants.
  return { resource: facts, relationships }
}

// ── Document ─────────────────────────────────────────────────────────────────

export interface DocumentFacts {
  id: string
  organizationId: string
  uploadedBy: string | null
  /** Legal privilege flag or a privileged label under the policy in force. */
  privileged: boolean
  containsLegalPrivilege: boolean
  /** Medical, disciplinary or member-PII flags: information that may concern someone other than the reader. */
  thirdPartySensitive: boolean
  /** documents.privacy_label; null when absent. Anything unrecognised is treated as the union's working file. */
  label: string | null
  /** Every case this document is attached to (sorted, distinct). Access requires authority on each of them. */
  caseIds: string[]
}

export async function loadDocument(
  exec: SqlExecutor,
  organizationId: string,
  documentId: string,
  policy: DocumentClassPolicy = DEFAULT_DOCUMENT_CLASS_POLICY,
): Promise<DocumentFacts | null> {
  if (!isUuid(organizationId) || !isUuid(documentId)) return null
  const doc = (
    await exec.query<Row>(
      `SELECT id::text AS id, organization_id::text AS organization_id, uploaded_by,
              privacy_label::text AS privacy_label, COALESCE(contains_legal_privilege, false) AS contains_legal_privilege,
              (COALESCE(contains_medical_sensitive, false) OR COALESCE(medical_sensitive, false)
               OR COALESCE(disciplinary_sensitive, false) OR COALESCE(member_pii, false)) AS third_party_sensitive
         FROM public.documents WHERE organization_id = $1::uuid AND id = $2::uuid`,
      [organizationId, documentId],
    )
  ).rows[0]
  if (!doc) return null
  const targets = await loadDocumentCaseTargets(exec, organizationId, documentId)
  const submission = targets.some(target => target.kind === 'claim') ? await loadCaseSubmissionSource(exec, organizationId, documentId) : null
  // An admitted submission keeps the one case it was admitted to; a second case on it is a provenance contradiction.
  if (submission && (targets.length !== 1 || submission.caseId !== targets[0].id || submission.principalUserId !== doc.uploaded_by))
    throw new Error('The admitted document creator or typed primary source changed')
  return {
    id: String(doc.id),
    organizationId: String(doc.organization_id),
    uploadedBy: (doc.uploaded_by as string | null) ?? null,
    privileged: doc.contains_legal_privilege === true || policy.privilegedLabels.includes(String(doc.privacy_label)),
    containsLegalPrivilege: doc.contains_legal_privilege === true,
    thirdPartySensitive: doc.third_party_sensitive === true,
    label: doc.privacy_label ? String(doc.privacy_label) : null,
    caseIds: targets.map(target => target.id),
  }
}

// ── Financial transaction ────────────────────────────────────────────────────

/**
 * Whether the deployed public.payments relation can serve as an authoritative transaction source at all. Under the
 * Django-first lineage it is a four-column stub (id, created_at, updated_at, organization_id); the Drizzle shape the
 * kernel's finance policy needs adds amount, currency and the payer. Routes use this to keep finance actions
 * UNAVAILABLE rather than simulating them, and registration refuses with the exact missing columns.
 */
export const PAYMENT_SOURCE_COLUMNS = ['id', 'organization_id', 'amount', 'currency', 'member_id'] as const

export interface FinanceSourceReadiness {
  ready: boolean
  missingColumns: string[]
}

export async function financeSourceReadiness(exec: SqlExecutor): Promise<FinanceSourceReadiness> {
  const rows = (
    await exec.query<Row>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'payments'`,
    )
  ).rows
  const present = new Set(rows.map((r) => String(r.column_name)))
  const missingColumns = PAYMENT_SOURCE_COLUMNS.filter((c) => !present.has(c))
  return { ready: missingColumns.length === 0, missingColumns }
}

export async function loadFinancialTransaction(exec: SqlExecutor, req: AuthorityRequest): Promise<LoadedResource | null> {
  const org = req.resource.organizationId
  if (!isUuid(org) || !isUuid(req.resource.id)) return null
  requireBaseFinancialAuthority()
  const steps = (
    await exec.query<Row>(
      `SELECT step, actor, account_id::text AS account_id, required_approvals, amount_minor::text AS amount_minor, currency, at
         FROM public.ue_authority_financial_steps
        WHERE organization_id = $1::uuid AND subject_type = 'payment' AND subject_id = $2::uuid ORDER BY at, id`,
      [org, req.resource.id],
    )
  ).rows
  const registered = steps.find((s) => s.step === 'registered')
  if (!registered) return null
  const payment = (
    await exec.query<Row>(
      `SELECT amount::text AS amount, currency, member_id FROM public.payments WHERE organization_id = $1::uuid AND id = $2::uuid`,
      [org, req.resource.id],
    )
  ).rows[0]
  if (!payment) return null
  const amountMinor = decimalToMinor(payment.amount)
  const currency = String(payment.currency ?? '')
  // The registration is a snapshot. If the source amount or currency moved since, the record is contradictory.
  if (String(registered.amount_minor) !== String(amountMinor) || registered.currency !== currency) {
    throw new Error('payment amount or currency changed after registration')
  }
  const by = (step: string) => steps.find((s) => s.step === step)
  const approvals = steps.filter((s) => s.step === 'approved').map((s) => ({ userId: String(s.actor), at: toDate(s.at) }))
  const required = Number(registered.required_approvals)
  const state: FinancialTransactionFacts['state'] = by('voided')
    ? 'void'
    : by('reconciled')
      ? 'reconciled'
      : by('executed')
        ? 'executed'
        : by('prepared') && approvals.length >= required
          ? 'approved'
          : by('prepared')
            ? 'prepared'
            : 'draft'
  const payee = payment.member_id as string | null
  const facts: FinancialTransactionFacts = {
    kind: 'financial_transaction',
    id: req.resource.id,
    organizationId: org,
    accountId: String(registered.account_id),
    amountMinor,
    currency,
    state,
    preparedBy: by('prepared') ? String(by('prepared')!.actor) : null,
    approvals,
    requiredApprovals: required,
    executedBy: by('executed') ? String(by('executed')!.actor) : null,
    reconciledBy: by('reconciled') ? String(by('reconciled')!.actor) : null,
    // A payee can never act on their own payment.
    adverseUserIds: isPrincipalId(payee) ? [payee] : [],
  }
  return { resource: facts }
}

// ── Governance review ────────────────────────────────────────────────────────

// Cache 0047 lets the database show a review only to its participants and to overseers a live mandate names. A review the
// principal cannot see is therefore not found here, and the kernel denies it as RESOURCE_FACTS_MISSING, which is exactly what a
// review that does not exist produces; a denial never confirms that someone is a respondent.
export async function loadReview(exec: SqlExecutor, req: AuthorityRequest): Promise<LoadedResource | null> {
  const org = req.resource.organizationId
  if (!isUuid(org) || !isUuid(req.resource.id)) return null
  const r = (
    await exec.query<Row>(
      `SELECT id::text AS id, organization_id::text AS organization_id, complainant_user_id, adverse_user_ids,
              classification, remediation_owner_user_id
         FROM public.ue_authority_reviews WHERE organization_id = $1::uuid AND id = $2::uuid`,
      [org, req.resource.id],
    )
  ).rows[0]
  if (!r) return null
  const facts: GovernanceReviewFacts = {
    kind: 'governance_review',
    id: String(r.id),
    organizationId: String(r.organization_id),
    adverseUserIds: parsePgTextArray(r.adverse_user_ids),
    complainantUserId: (r.complainant_user_id as string | null) ?? null,
    classification: r.classification === 'privileged' ? 'privileged' : 'standard',
    remediationOwnerUserId: (r.remediation_owner_user_id as string | null) ?? null,
  }
  return { resource: facts }
}

// ── WorkAid (union side only) ────────────────────────────────────────────────

export async function loadWorkAidMatter(exec: SqlExecutor, req: AuthorityRequest): Promise<LoadedResource | null> {
  const org = req.resource.organizationId
  if (!isUuid(org) || !isUuid(req.resource.id)) return null
  const r = (
    await exec.query<Row>(
      `SELECT id::text AS id, organization_id::text AS organization_id, member_user_id, case_id::text AS case_id
         FROM public.ue_authority_workaid_matters WHERE organization_id = $1::uuid AND id = $2::uuid AND withdrawn_at IS NULL`,
      [org, req.resource.id],
    )
  ).rows[0]
  if (!r) return null
  const facts: WorkAidMatterFacts = {
    kind: 'workaid_matter',
    id: String(r.id),
    organizationId: String(r.organization_id),
    memberUserId: String(r.member_user_id),
    caseId: String(r.case_id),
    counselControlled: true,
  }
  return { resource: facts }
}

export async function loadMessageThread(exec: SqlExecutor, req: AuthorityRequest): Promise<LoadedResource | null> {
  const org = req.resource.organizationId
  if (!isUuid(org) || !isUuid(req.resource.id)) return null
  const r = (
    await exec.query<Row>(
      `SELECT id::text AS id, organization_id::text AS organization_id, member_id, staff_id, status
         FROM public.message_threads WHERE organization_id = $1::uuid AND id = $2::uuid`,
      [org, req.resource.id],
    )
  ).rows[0]
  if (!r) return null
  const facts: MessageThreadFacts = {
    kind: 'message_thread',
    id: String(r.id),
    organizationId: String(r.organization_id),
    memberUserId: String(r.member_id),
    assigneeUserId: r.staff_id == null ? null : String(r.staff_id),
    status: r.status === 'closed' ? 'closed' : 'open',
  }
  return { resource: facts }
}

function namedElectionUserIds(value: unknown): string[] {
  if (!value || typeof value !== 'object') return []
  if (Array.isArray(value)) return value.flatMap(namedElectionUserIds)
  const record = value as Record<string, unknown>
  const ids = typeof record.userId === 'string' ? [record.userId] : []
  return [...ids, ...Object.values(record).flatMap(namedElectionUserIds)]
}

function jsonElectionValue(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

/**
 * A council election is visible only through its ownership row for this organization.
 * The ownership relation is unqualified. When it is absent this returns null and does not
 * query `council_elections`, so a missing relation is not an existence oracle.
 */
export async function loadCouncilElection(exec: SqlExecutor, req: AuthorityRequest): Promise<LoadedResource | null> {
  const org = req.resource.organizationId
  if (!isUuid(org) || !isUuid(req.resource.id)) return null
  const relation = (await exec.query<{ rel: string | null }>(`SELECT to_regclass('public.election_organization_ownership')::text AS rel`)).rows[0]?.rel
  if (!relation) return null
  const r = (
    await exec.query<Row>(
      `SELECT e.id::text AS id, o.organization_id::text AS organization_id, e.verified_by, e.verification_date, e.candidates, e.winners
         FROM public.council_elections e
         INNER JOIN public.election_organization_ownership o ON o.election_id = e.id
        WHERE e.id = $1::uuid AND o.organization_id = $2::uuid`,
      [req.resource.id, org],
    )
  ).rows[0]
  if (!r) return null
  const facts: CouncilElectionFacts = {
    kind: 'council_election',
    id: String(r.id),
    organizationId: String(r.organization_id),
    certified: r.verified_by != null || r.verification_date != null,
    namedUserIds: [...new Set([...namedElectionUserIds(jsonElectionValue(r.candidates)), ...namedElectionUserIds(jsonElectionValue(r.winners))])],
  }
  return { resource: facts }
}

/** The organization's retention duty. There is no row to load: the duty is the organization itself. */
export async function loadMessageRetention(_exec: SqlExecutor, req: AuthorityRequest): Promise<LoadedResource | null> {
  const org = req.resource.organizationId
  if (!isUuid(org) || req.resource.id !== org) return null
  const facts: MessageRetentionFacts = { kind: 'message_retention', id: org, organizationId: org }
  return { resource: facts }
}

/** The canonical loaders under the document classification policy in force (provisional default unless an institution supplies one). */
export const createCanonicalResourceLoader = (policy: DocumentClassPolicy = DEFAULT_DOCUMENT_CLASS_POLICY): ResourceLoader => async (exec, req, now) => {
  switch (req.resource.type) {
    case 'case':
      return loadCase(exec, req, now, policy)
    case 'financial_transaction':
      return loadFinancialTransaction(exec, req)
    case 'governance_review':
      return loadReview(exec, req)
    case 'workaid_matter':
      return loadWorkAidMatter(exec, req)
    case 'message_thread':
      return loadMessageThread(exec, req)
    case 'message_retention':
      return loadMessageRetention(exec, req)
    case 'council_election':
      return loadCouncilElection(exec, req)
    default:
      // member_financial_record has no authoritative principal-keyed source; approval_request is loaded by the store.
      return null
  }
}

export const canonicalResourceLoader: ResourceLoader = createCanonicalResourceLoader()
