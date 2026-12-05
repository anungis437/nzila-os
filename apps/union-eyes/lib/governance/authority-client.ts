/**
 * Browser model of the governance authority console: response shapes, the request helper and form parsing.
 *
 * The authority routes answer `{ success, data }` with the store's own value, so `data` is parsed here directly. A write
 * whose answer is lost or malformed may already be committed: the caller must read the register back before another write.
 */
import { z } from 'zod'
import { readApiError } from '@/lib/client/api-envelope'

export class AuthorityRequestError extends Error {
  constructor(
    message: string,
    public readonly requiresReload: boolean,
    public readonly status?: number,
    public readonly code?: string,
  ) {
    super(message)
    this.name = 'AuthorityRequestError'
  }
}

const iso = z.string().min(1)

export const InstrumentView = z.object({
  id: z.string().uuid(),
  instrumentType: z.enum(['mandate', 'delegation']),
  role: z.enum(['holder', 'issuer']),
  kind: z.string(),
  powers: z.array(z.string()),
  holderUserId: z.string(),
  issuerUserId: z.string(),
  status: z.string(),
  effectiveAt: iso,
  expiresAt: iso.nullable(),
  revokedAt: iso.nullable(),
  effective: z.boolean(),
  reasons: z.array(z.string()),
})
export type InstrumentDisplay = z.infer<typeof InstrumentView>

export const RuleView = z.object({
  id: z.string().uuid(),
  domain: z.string(),
  operation: z.string(),
  version: z.number().int(),
  status: z.enum(['draft', 'active', 'retired']),
  issuerCapacities: z.array(z.string()),
  issuerMandateKind: z.string().nullable(),
  issuerMandatePower: z.string().nullable(),
  allowedPowers: z.array(z.string()),
  maxTermDays: z.number().int().nullable(),
  requiresAcceptance: z.boolean(),
  requiredIndependentApprovals: z.number().int(),
  sourceInstrument: z.string(),
  draftedBy: z.string(),
  approvedBy: z.array(z.string()),
  createdAt: iso,
  activatedAt: iso.nullable(),
  retiredAt: iso.nullable(),
  adoptionRequestId: z.string().uuid().nullable(),
  adoptionStatus: z.string().nullable(),
})
export type RuleDisplay = z.infer<typeof RuleView>

export const ApprovalView = z.object({
  id: z.string().uuid(),
  subjectType: z.string(),
  subjectId: z.string().uuid(),
  proposedBy: z.string(),
  requiredApprovals: z.number().int(),
  approvals: z.number().int(),
  rejections: z.number().int(),
  riskClass: z.string(),
  status: z.string(),
  createdAt: iso,
  relation: z.enum(['proposer', 'named_approver', 'eligible']),
  myDecision: z.enum(['approved', 'rejected']).nullable(),
  canDecide: z.boolean(),
  denialReasons: z.array(z.string()),
})
export type ApprovalDisplay = z.infer<typeof ApprovalView>

export const RecusalView = z.object({
  id: z.string().uuid(),
  principalUserId: z.string(),
  resourceType: z.string(),
  resourceId: z.string().uuid(),
  reason: z.string().nullable(),
  declaredAt: iso,
  liftedAt: iso.nullable(),
  liftedBy: z.string().nullable(),
  own: z.boolean(),
  canLift: z.boolean(),
})
export type RecusalDisplay = z.infer<typeof RecusalView>

export const TrusteeshipView = z.object({
  id: z.string().uuid(),
  trusteeUserId: z.string(),
  scope: z.object({ powers: z.array(z.string()), unitIds: z.array(z.string()).optional() }).passthrough(),
  sourceInstrument: z.string(),
  reason: z.string(),
  effectiveAt: iso,
  expiresAt: iso,
  suspendedMandateIds: z.array(z.string().uuid()),
  proposedBy: z.string(),
  approvalRequestId: z.string().uuid(),
  status: z.enum(['pending', 'active', 'ended']),
  state: z.string(),
  endRequest: z.object({ id: z.string().uuid(), status: z.string() }).nullable().optional(),
}).passthrough()
export type TrusteeshipDisplay = z.infer<typeof TrusteeshipView>

const VersionView = z.object({
  id: z.string().uuid(),
  version: z.number().int(),
  content: z.unknown(),
  contentSha256: z.string(),
  sourceInstrument: z.string().nullable(),
  authoredBy: z.string(),
  authoredAt: iso,
  approvalRequestId: z.string().uuid().nullable(),
  approvedBy: z.string().nullable(),
  approvedAt: iso.nullable(),
})
export const InstrumentHistoryView = z.object({
  kind: z.string(),
  key: z.string(),
  current: VersionView.nullable(),
  pending: z.array(VersionView),
  versions: z.array(VersionView),
})
export type InstrumentHistoryDisplay = z.infer<typeof InstrumentHistoryView>

export const StewardRowView = z.object({
  id: z.string().uuid(),
  stewardId: z.string(),
  stewardType: z.string(),
  status: z.string(),
  startDate: z.string(),
  endDate: z.string().nullable(),
}).passthrough()
export const StewardDirectoryView = z.object({ data: z.array(StewardRowView), view: z.enum(['officer', 'member']) }).passthrough()
export type StewardDisplay = z.infer<typeof StewardRowView>

export const DormantAuthorityItemView = z.object({
  id: z.string().uuid(),
  instrumentType: z.enum(['mandate', 'delegation', 'case_assignment']),
  role: z.enum(['holder', 'delegator']),
  kind: z.string(),
  powers: z.array(z.string()),
  caseId: z.string().uuid().nullable(),
  status: z.string(),
  expiresAt: iso.nullable(),
  disposition: z.enum(['revoke_mandate', 'revoke_delegation', 'case_access']),
})
export const DormantAuthorityView = z.object({
  principalUserId: z.string(),
  membershipActive: z.boolean(),
  total: z.number().int().nonnegative(),
  items: z.array(DormantAuthorityItemView),
  withheld: z.number().int().nonnegative(),
})
export type DormantAuthorityDisplay = z.infer<typeof DormantAuthorityView>

/** The same members, ignoring order and repetition: how a read-back set of powers or references is compared. */
export const sameMembers = (a: readonly string[], b: readonly string[]) => {
  const x = new Set(a)
  const y = new Set(b)
  return x.size === y.size && [...x].every((v) => y.has(v))
}

/** Stable JSON (sorted object keys) so stored content can be compared with what was submitted. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object')
    return `{${Object.keys(value as Record<string, unknown>).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

/** Writes carry their outcome under `data`; only the fields the console reads back are parsed. */
export const Written = z.record(z.string(), z.unknown())

export async function authorityRequest<S extends z.ZodType>(
  url: string,
  schema: S,
  signal: AbortSignal,
  init: RequestInit = {},
): Promise<z.output<S>> {
  signal.throwIfAborted()
  const writing = !!init.method && !['GET', 'HEAD'].includes(init.method.toUpperCase())
  let response: Response
  try {
    response = await fetch(url, { cache: 'no-store', credentials: 'same-origin', ...init, signal })
  } catch (problem) {
    if (writing) throw new AuthorityRequestError('The write response was not received. Reload before repeating the change.', true)
    throw problem
  }
  signal.throwIfAborted()
  if (!response.ok) {
    const copy = response.clone()
    const code = await copy.json().then((b: { code?: unknown }) => (typeof b?.code === 'string' ? b.code : undefined), () => undefined)
    throw new AuthorityRequestError(
      await readApiError(response, `HTTP ${response.status}`),
      writing && (response.status === 409 || response.status >= 500),
      response.status,
      code,
    )
  }
  try {
    const body = (await response.json()) as { data?: unknown }
    signal.throwIfAborted()
    return schema.parse(body?.data)
  } catch (problem) {
    if (writing) throw new AuthorityRequestError('The write response could not be verified. Reload before repeating the change.', true)
    throw problem
  }
}

export const post = (body: unknown = {}): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

export const field = (form: FormData, name: string) => String(form.get(name) ?? '').trim()
export const optionalField = (form: FormData, name: string) => field(form, name) || undefined
export const list = (value: string) => [...new Set(value.split(/[,\n]/).map((v) => v.trim()).filter(Boolean))]
/** A `datetime-local` value is the reader's local wall time; the routes need an explicit offset. */
export const instant = (value: string) => {
  const parsed = new Date(value)
  if (!value || Number.isNaN(parsed.getTime())) throw new AuthorityRequestError('Enter a valid date and time.', false)
  return parsed.toISOString()
}

export const MANDATE_KINDS = ['supervisory', 'executive_office', 'governance_review'] as const
export const RULE_DOMAINS = ['supervisory', 'executive_office', 'governance_review', 'delegation', 'case_assignment', 'recusal'] as const
export const RULE_OPERATIONS = ['issue', 'amend', 'suspend', 'revoke', 'lift'] as const
export const CAPACITIES = ['member', 'steward', 'chief_steward', 'officer', 'executive', 'financial_officer', 'trustee', 'auditor', 'governance_reviewer', 'privacy_officer'] as const
export const RESOURCE_TYPES = ['case', 'financial_transaction', 'member_financial_record', 'approval_request', 'governance_review', 'workaid_matter', 'message_thread', 'message_retention', 'council_election'] as const
export const RECUSAL_RESOURCE_TYPES = ['case', 'financial_transaction', 'member_financial_record', 'approval_request', 'governance_review', 'workaid_matter'] as const
export const INSTRUMENT_KINDS = ['policy', 'interpretation'] as const
export const STEWARD_TYPES = ['chief_steward', 'steward', 'alternate_steward'] as const

/** A mandate whose issuance approval was requested: the issuer re-submits exactly these fields with the approval. */
export interface PreparedMandate {
  id: string
  approvalRequestId: string
  fields: {
    holderUserId: string
    kind: (typeof MANDATE_KINDS)[number]
    powers: string[]
    scope?: { unitIds?: string[] }
    sourceInstrument?: string
    justification?: string
    effectiveAt: string
    expiresAt: string
  }
}
const PreparedMandateSchema = z.array(
  z.object({
    id: z.string().uuid(),
    approvalRequestId: z.string().uuid(),
    fields: z.object({
      holderUserId: z.string().min(1),
      kind: z.enum(MANDATE_KINDS),
      powers: z.array(z.string()).min(1),
      scope: z.object({ unitIds: z.array(z.string()).optional() }).optional(),
      sourceInstrument: z.string().optional(),
      justification: z.string().optional(),
      effectiveAt: z.string(),
      expiresAt: z.string(),
    }),
  }),
)
const PREPARED_PREFIX = 'ue.governance.prepared-mandates.'
const preparedKey = (organizationId: string, userId: string) => `${PREPARED_PREFIX}${organizationId}.${userId}`
/**
 * Prepared mandates name a holder and powers awaiting an approval: governance-sensitive. They live in session storage
 * only (gone when the browser session ends, never shared across tabs of another session), are keyed by organization and
 * user so another tenant or principal never reads them, and are cleared once issued or forgotten. Opening the console
 * for an organization and principal clears every other organization's or principal's drafts (a tenant or session change
 * in the same tab) and any legacy persistent copy.
 */
const draftStore = () => globalThis.sessionStorage
function purgePreparedExcept(storage: Storage | undefined, keep: string | null) {
  if (!storage) return
  const stale: string[] = []
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (key?.startsWith(PREPARED_PREFIX) && key !== keep) stale.push(key)
  }
  for (const key of stale) storage.removeItem(key)
}
export function readPreparedMandates(organizationId: string, userId: string): PreparedMandate[] {
  try {
    purgePreparedExcept(globalThis.localStorage, null)
    purgePreparedExcept(draftStore(), preparedKey(organizationId, userId))
    const parsed = PreparedMandateSchema.safeParse(JSON.parse(draftStore()?.getItem(preparedKey(organizationId, userId)) ?? '[]'))
    return parsed.success ? parsed.data : []
  } catch {
    return []
  }
}
export function writePreparedMandates(organizationId: string, userId: string, value: PreparedMandate[]) {
  if (value.length === 0) draftStore()?.removeItem(preparedKey(organizationId, userId))
  else draftStore()?.setItem(preparedKey(organizationId, userId), JSON.stringify(value.slice(-20)))
}
