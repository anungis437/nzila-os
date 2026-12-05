/**
 * Governed matters store. Every write runs in the caller's own tenant transaction with its same-transaction audit record
 * (the storage guard refuses COMMIT without it); a matter, its acts and its roster are visible only to its live parties.
 * Decisions are decided by the kernel's facts: the decider must hold an effective mandate of the kind and power the
 * organization's adopted `policy/governed-matters` instrument names for that act, and is never the matter's own subject.
 */
import { createHash, randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { sqlIn } from '@/lib/db/sql-in'
import { drizzleExecutor, kernelDeps } from '@/lib/authority/store/route-adapter'
import { changeMandate } from '@/lib/authority/store/lifecycle'
import { readInstrumentHistory } from '@/lib/authority/store/governance-instruments'
import { loadHolderMandates } from '@/lib/authority/store/facts'
import { assessMandate } from '@/lib/authority/common'
import { MATTER_TYPES, type MatterTypeDefinition } from './definitions'
import { activeMembershipSource } from '@/lib/authority/store/active-membership-source'
import {
  admitAct,
  governedMatterPolicySchema,
  GOVERNED_MATTER_POLICY_KEY,
  isClosed,
  rosterOf,
  type GovernedMatterPolicy,
  type RecordedAct,
} from './rules'

export interface MatterActor {
  organizationId: string
  userId: string
}

export class GovernedMatterError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

const rows = <T>(result: unknown): T[] =>
  (Array.isArray(result) ? result : ((result as { rows?: T[] }).rows ?? [])) as T[]

const iso = (v: unknown) => (v instanceof Date ? v : new Date(String(v))).toISOString()

export interface MatterSummary {
  id: string
  matterType: string
  title: string
  subjectMemberUserId: string | null
  openedBy: string
  openedAt: string
  lastAct: string
  revision: number
  closed: boolean
  myRole: string | null
}

export interface MatterActView {
  revision: number
  act: string
  payload: Record<string, unknown>
  evidenceRef: string | null
  decisionMandateId: string | null
  recordedBy: string
  recordedAt: string
}

export interface MatterView extends MatterSummary {
  acts: MatterActView[]
  roster: { principalUserId: string; role: string }[]
}

async function adoptedPolicy(tx: RLSTx, organizationId: string): Promise<GovernedMatterPolicy | null> {
  const history = await readInstrumentHistory(drizzleExecutor(tx), { organizationId, kind: 'policy', key: GOVERNED_MATTER_POLICY_KEY })
  if (!history.current) return null
  const parsed = governedMatterPolicySchema.safeParse(history.current.content)
  // An adopted but unreadable policy confers nothing: decisions fail closed.
  return parsed.success ? parsed.data : null
}

async function audit(tx: RLSTx, actor: MatterActor, action: string, resourceId: string, operationId: string, details: Record<string, unknown>) {
  await persistAtomicAudit(tx, {
    organizationId: actor.organizationId,
    userId: actor.userId,
    action,
    resourceType: 'governed_matter',
    resourceId,
    details: { ...details, operationId },
  })
}

function typeOf(key: string): MatterTypeDefinition {
  const type = MATTER_TYPES[key]
  if (!type) throw new GovernedMatterError(400, 'UNKNOWN_MATTER_TYPE', 'Unknown matter type.')
  return type
}

async function insertAct(
  tx: RLSTx,
  actor: MatterActor,
  matterId: string,
  revision: number,
  act: string,
  payload: Record<string, unknown>,
  evidenceRef: string | null,
  decisionMandateId: string | null,
  operationId: string,
) {
  const id = randomUUID()
  await tx.execute(sql`INSERT INTO public.ue_governed_matter_acts(id,organization_id,matter_id,revision,act,payload,evidence_ref,decision_mandate_id,recorded_by,operation_id)
    VALUES(${id}::uuid,${actor.organizationId}::uuid,${matterId}::uuid,${revision},${act},${JSON.stringify(payload)}::jsonb,${evidenceRef},${decisionMandateId}::uuid,${actor.userId},${operationId}::uuid)`)
  await audit(tx, actor, `governed_matter.act.${act}`, id, operationId, { matterId, revision, act })
  return id
}

async function insertParty(
  tx: RLSTx,
  actor: MatterActor,
  matterId: string,
  revision: number,
  principal: string,
  role: string,
  action: 'granted' | 'revoked',
  operationId: string,
) {
  const id = randomUUID()
  // Each table carries its own operation identity; the party row derives one from the act's so a replay stays exact.
  const partyOperation = derivedOperation(operationId, 'party')
  await tx.execute(sql`INSERT INTO public.ue_governed_matter_parties(id,organization_id,matter_id,revision,principal_user_id,party_role,action,recorded_by,operation_id)
    VALUES(${id}::uuid,${actor.organizationId}::uuid,${matterId}::uuid,${revision},${principal},${role},${action},${actor.userId},${partyOperation}::uuid)`)
  await audit(tx, actor, `governed_matter.party_${action}`, id, partyOperation, { matterId, revision, principalUserId: principal, role })
}

/** A deterministic UUID derived from an operation, so one command writes the same identities when replayed. */
export function derivedOperation(operationId: string, purpose: string): string {
  const h = createHash('sha256').update(`${operationId}:${purpose}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`
}

async function readActs(tx: RLSTx, matterId: string): Promise<MatterActView[]> {
  const list = rows<Record<string, unknown>>(await tx.execute(sql`SELECT revision,act,payload,evidence_ref,decision_mandate_id,recorded_by,recorded_at
    FROM public.ue_governed_matter_acts WHERE matter_id=${matterId}::uuid ORDER BY revision`))
  return list.map((r) => ({
    revision: Number(r.revision),
    act: String(r.act),
    payload: (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as Record<string, unknown>,
    evidenceRef: (r.evidence_ref as string | null) ?? null,
    decisionMandateId: (r.decision_mandate_id as string | null) ?? null,
    recordedBy: String(r.recorded_by),
    recordedAt: iso(r.recorded_at),
  }))
}

async function readMatterRow(tx: RLSTx, actor: MatterActor, matterId: string) {
  const [row] = rows<Record<string, unknown>>(await tx.execute(sql`SELECT id,matter_type,title,subject_member_user_id,opened_by,opened_at
    FROM public.ue_governed_matters WHERE organization_id=${actor.organizationId}::uuid AND id=${matterId}::uuid`))
  // Not a party: indistinguishable from a matter that does not exist.
  if (!row) throw new GovernedMatterError(404, 'MATTER_NOT_FOUND', 'Matter not found.')
  return row
}

function summarize(row: Record<string, unknown>, acts: MatterActView[], actor: MatterActor): MatterView {
  const type = typeOf(String(row.matter_type))
  const history: RecordedAct[] = acts.map((a) => ({ act: a.act, revision: a.revision, payload: a.payload, recordedAt: a.recordedAt }))
  const roster = rosterOf(history)
  const last = acts[acts.length - 1]
  return {
    id: String(row.id),
    matterType: type.key,
    title: String(row.title),
    subjectMemberUserId: (row.subject_member_user_id as string | null) ?? null,
    openedBy: String(row.opened_by),
    openedAt: iso(row.opened_at),
    lastAct: last?.act ?? 'opened',
    revision: last?.revision ?? 0,
    closed: isClosed(history, type),
    myRole: roster.get(actor.userId) ?? null,
    acts,
    roster: [...roster.entries()].map(([principalUserId, role]) => ({ principalUserId, role })),
  }
}

export async function readMatterIn(tx: RLSTx, actor: MatterActor, matterId: string): Promise<MatterView> {
  const row = await readMatterRow(tx, actor, matterId)
  const acts = await readActs(tx, matterId)
  if (acts.length === 0) throw new GovernedMatterError(404, 'MATTER_NOT_FOUND', 'Matter not found.')
  return summarize(row, acts, actor)
}

export async function listMattersIn(tx: RLSTx, actor: MatterActor, filter: { matterType?: string } = {}): Promise<MatterSummary[]> {
  if (filter.matterType) typeOf(filter.matterType)
  const list = rows<Record<string, unknown>>(await tx.execute(sql`SELECT m.id,m.matter_type,m.title,m.subject_member_user_id,m.opened_by,m.opened_at
    FROM public.ue_governed_matters m WHERE m.organization_id=${actor.organizationId}::uuid
    ${filter.matterType ? sql`AND m.matter_type=${filter.matterType}` : sql``} ORDER BY m.opened_at DESC, m.id LIMIT 200`))
  const out: MatterSummary[] = []
  for (const row of list) {
    const acts = await readActs(tx, String(row.id))
    // The opener of a matter whose roster was never opened, or a revoked party, reads no acts: not listed.
    if (acts.length === 0) continue
    const { acts: _acts, roster: _roster, ...summary } = summarize(row, acts, actor)
    out.push(summary)
  }
  return out
}

export interface OpenMatterInput {
  operationId: string
  matterType: string
  title: string
  subjectMemberUserId: string | null
  opening: unknown
}

export async function openMatterIn(tx: RLSTx, actor: MatterActor, input: OpenMatterInput): Promise<MatterView> {
  const type = typeOf(input.matterType)
  const [prior] = rows<{ id: string; matter_type: string; title: string }>(await tx.execute(sql`SELECT id,matter_type,title FROM public.ue_governed_matters
    WHERE organization_id=${actor.organizationId}::uuid AND operation_id=${input.operationId}::uuid`))
  if (prior) {
    if (prior.matter_type !== type.key || prior.title !== input.title)
      throw new GovernedMatterError(409, 'OPERATION_REUSED', 'This operation already opened a different matter.')
    return readMatterIn(tx, actor, prior.id)
  }
  if (type.subjectRequired && !input.subjectMemberUserId) throw new GovernedMatterError(400, 'SUBJECT_REQUIRED', 'This matter concerns a named member.')
  if (type.openerRole === 'subject' && input.subjectMemberUserId !== actor.userId)
    throw new GovernedMatterError(403, 'OWN_REQUEST_ONLY', 'A member opens this request only for themself.')
  const opening = type.opening.safeParse(input.opening ?? {})
  if (!opening.success) throw new GovernedMatterError(400, 'INVALID_OPENING', opening.error.issues.map((i) => i.message).join('; '))
  const id = randomUUID()
  await tx.execute(sql`INSERT INTO public.ue_governed_matters(id,organization_id,matter_type,subject_member_user_id,title,opened_by,operation_id)
    VALUES(${id}::uuid,${actor.organizationId}::uuid,${type.key},${input.subjectMemberUserId},${input.title},${actor.userId},${input.operationId}::uuid)`)
  await audit(tx, actor, 'governed_matter.opened', id, input.operationId, { matterType: type.key })
  await insertParty(tx, actor, id, 1, actor.userId, type.openerRole, 'granted', input.operationId)
  await insertAct(tx, actor, id, 1, 'opened', { ...(opening.data as Record<string, unknown>), openedBy: actor.userId, openerRole: type.openerRole }, null, null,
    derivedOperation(input.operationId, 'opened'))
  if (input.subjectMemberUserId && input.subjectMemberUserId !== actor.userId) {
    const operation = derivedOperation(input.operationId, 'subject')
    await insertAct(tx, actor, id, 2, 'party_granted', { principalUserId: input.subjectMemberUserId, role: 'subject' }, null, null, operation)
    await insertParty(tx, actor, id, 2, input.subjectMemberUserId, 'subject', 'granted', operation)
  }
  return readMatterIn(tx, actor, id)
}

export interface RecordActInput {
  operationId: string
  expectedRevision: number
  act: string
  payload: unknown
  evidenceRef: string | null
  decisionMandateId: string | null
}

/** Every member a payload names (a key ending in UserId) must be an active member of this organization: an ineligible
 * nominee, delegate or chair is refused, and a name never becomes a party by being written into a payload. */
async function requireNamedMembers(tx: RLSTx, actor: MatterActor, payload: Record<string, unknown>) {
  const named = [...new Set(Object.entries(payload).filter(([k, v]) => k.endsWith('UserId') && typeof v === 'string').map(([, v]) => String(v)))]
  if (!named.length) return
  const rowsFound = await activeMembershipSource(drizzleExecutor(tx), actor.organizationId, named)
  for (const id of named) {
    const mine = rowsFound.filter((m) => m.userId === id && m.organizationId === actor.organizationId)
    if (mine.length !== 1 || mine[0].status !== 'active')
      throw new GovernedMatterError(409, 'NOT_AN_ACTIVE_MEMBER', 'A person named here is not an active member of this organization.')
  }
}

/** A delegate is selected from an eligibility snapshot: they must be recorded eligible in that session of this organization. */
async function requireSnapshotEligible(tx: RLSTx, actor: MatterActor, sessionId: string, delegateUserId: string) {
  const [row] = rows<{ eligible: boolean }>(await tx.execute(sql`SELECT EXISTS(SELECT FROM public.voter_eligibility ve
      JOIN public.voting_sessions vs ON vs.id = ve.session_id
      JOIN public.organization_members om ON om.id = ve.member_id AND om.organization_id = vs.organization_id
     WHERE vs.organization_id = ${actor.organizationId}::uuid AND ve.session_id = ${sessionId}::uuid
       AND om.user_id = ${delegateUserId} AND ve.is_eligible IS TRUE) AS eligible`))
  if (row?.eligible !== true)
    throw new GovernedMatterError(409, 'NOT_IN_ELIGIBILITY_SNAPSHOT', 'The delegate is not recorded eligible in that eligibility snapshot.')
}

export interface MatterReport {
  matterType: string
  total: number
  open: number
  closed: number
  byLastAct: Record<string, number>
  byOutcome: Record<string, number>
}

/**
 * A de-identified report over the matters of one type the caller handles: counts by state, last act and decided outcome.
 * No identity, title, subject or content leaves the store (SVC-08: medical details stay with the authorized representative).
 */
export async function reportMattersIn(tx: RLSTx, actor: MatterActor, matterType: string): Promise<MatterReport> {
  typeOf(matterType)
  const summaries = (await listMattersIn(tx, actor, { matterType })).filter((m) => m.myRole === 'handler')
  const report: MatterReport = { matterType, total: summaries.length, open: 0, closed: 0, byLastAct: {}, byOutcome: {} }
  for (const summary of summaries) {
    if (summary.closed) report.closed++
    else report.open++
    report.byLastAct[summary.lastAct] = (report.byLastAct[summary.lastAct] ?? 0) + 1
    const decided = (await readActs(tx, summary.id)).filter((a) => typeof a.payload.outcome === 'string').at(-1)
    if (decided) report.byOutcome[String(decided.payload.outcome)] = (report.byOutcome[String(decided.payload.outcome)] ?? 0) + 1
  }
  return report
}

async function requireDecisionMandate(tx: RLSTx, actor: MatterActor, matter: MatterView, mandateId: string, authority: { mandateKind: string; power: string }) {
  if (matter.subjectMemberUserId === actor.userId || matter.myRole === 'subject')
    throw new GovernedMatterError(403, 'SELF_DECISION', 'The member a matter concerns cannot decide it.')
  const mandates = await loadHolderMandates(drizzleExecutor(tx), actor.organizationId, actor.userId)
  const now = new Date()
  const held = mandates.find((m) => m.id === mandateId && m.kind === authority.mandateKind && m.powers.includes(authority.power)
    // A mandate bound to specific resources decides this matter if it names the matter, or names the organization as a whole.
    && (!m.scope.resourceIds?.length || m.scope.resourceIds.includes(matter.id) || m.scope.resourceIds.includes(actor.organizationId))
    && assessMandate(m, actor.organizationId, now).effective)
  if (!held) throw new GovernedMatterError(403, 'DECISION_MANDATE_NOT_HELD', 'A current, accepted mandate with the adopted decision power is required.')
}

export async function recordActIn(tx: RLSTx, actor: MatterActor, matterId: string, input: RecordActInput): Promise<MatterView> {
  const [prior] = rows<{ matter_id: string; act: string; revision: number }>(await tx.execute(sql`SELECT matter_id,act,revision FROM public.ue_governed_matter_acts
    WHERE organization_id=${actor.organizationId}::uuid AND operation_id=${input.operationId}::uuid`))
  if (prior) {
    if (prior.matter_id !== matterId || prior.act !== input.act)
      throw new GovernedMatterError(409, 'OPERATION_REUSED', 'This operation already recorded a different act.')
    return readMatterIn(tx, actor, matterId)
  }
  const matter = await readMatterIn(tx, actor, matterId)
  if (matter.revision !== input.expectedRevision)
    throw new GovernedMatterError(409, 'MATTER_CHANGED', 'The matter changed; reload before recording.')
  const type = typeOf(matter.matterType)
  const opened = matter.acts.find((a) => a.act === 'opened')?.payload ?? {}
  const admission = admitAct({
    type,
    history: matter.acts,
    act: input.act,
    payload: input.payload,
    evidenceRef: input.evidenceRef,
    actorRole: matter.myRole,
    actorIsOpener: matter.openedBy === actor.userId,
    decisionMandateId: input.decisionMandateId,
    policy: await adoptedPolicy(tx, actor.organizationId),
    openingPayload: opened,
  })
  if (!admission.ok)
    throw new GovernedMatterError(admission.refusal === 'HANDLER_REQUIRED' || admission.refusal === 'DECISION_MANDATE_REQUIRED' ? 403 : 409,
      admission.refusal, admission.detail ?? admission.refusal)
  await requireNamedMembers(tx, actor, admission.payload)
  if (typeof admission.payload.eligibilitySessionId === 'string')
    await requireSnapshotEligible(tx, actor, admission.payload.eligibilitySessionId, String(admission.payload.delegateUserId))
  if (admission.decision) await requireDecisionMandate(tx, actor, matter, input.decisionMandateId!, admission.decision)
  const roster = input.act === 'party_granted' || input.act === 'party_revoked'
  const principal = roster ? String(admission.payload.principalUserId) : ''
  const role = roster ? String(admission.payload.role) : ''
  if (roster) {
    const current = rosterOf(matter.acts).get(principal)
    if (input.act === 'party_revoked' && role === 'subject' && type.subjectPermanent)
      throw new GovernedMatterError(409, 'SUBJECT_IS_PERMANENT', 'The member this matter concerns stays on its roster.')
    if (input.act === 'party_revoked' && principal === actor.userId)
      throw new GovernedMatterError(409, 'SELF_REVOCATION', 'Another handler ends your role on this matter.')
    if (input.act === 'party_revoked' && current !== role)
      throw new GovernedMatterError(409, 'NOT_A_PARTY', 'That principal does not hold that role on this matter.')
    if (input.act === 'party_granted' && current)
      throw new GovernedMatterError(409, 'ALREADY_A_PARTY', 'That principal is already a party; revoke the current role first.')
    if (input.act === 'party_granted' && role === 'subject' && matter.subjectMemberUserId !== principal)
      throw new GovernedMatterError(409, 'SUBJECT_IS_FIXED', 'Only the member the matter concerns is its subject.')
  }
  const revision = matter.revision + 1
  await insertAct(tx, actor, matterId, revision, input.act, admission.payload, input.evidenceRef,
    admission.decision ? input.decisionMandateId : null, input.operationId)
  if (roster)
    await insertParty(tx, actor, matterId, revision, principal, role, input.act === 'party_granted' ? 'granted' : 'revoked', input.operationId)
  if (type.key === 'excluded_management_appointment') await applyOfficeSuspension(tx, actor, matter, input.act, admission.payload)
  return readMatterIn(tx, actor, matterId)
}

/**
 * The offices an excluded-management appointment suspends are the subject's own office mandates, paused and later resumed through
 * the kernel under the organization's active 'suspend' rule, in the same transaction as the act: a refused change refuses the act.
 */
async function applyOfficeSuspension(tx: RLSTx, actor: MatterActor, matter: MatterView, act: string, payload: Record<string, unknown>) {
  const ids = act === 'offices_suspended'
    ? (payload.officeMandateIds as string[])
    : act === 'reinstated'
      ? matter.acts.filter((a) => a.act === 'offices_suspended').flatMap((a) => a.payload.officeMandateIds as string[])
      : []
  if (!ids.length) return
  if (!ids.every((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)))
    throw new GovernedMatterError(409, 'NOT_AN_OFFICE_OF_THE_SUBJECT', 'A mandate named here is not a mandate id.')
  const exec = drizzleExecutor(tx)
  const named = rows<{ id: string; kind: string; status: string; principal_user_id: string }>(await tx.execute(sql`SELECT id::text, kind, status, principal_user_id
      FROM public.ue_authority_mandates WHERE organization_id = ${actor.organizationId}::uuid AND ${sqlIn(sql`id`, [...new Set(ids)])} AND revoked_at IS NULL`))
  for (const id of new Set(ids)) {
    const mandate = named.find((m) => m.id === id && m.principal_user_id === matter.subjectMemberUserId)
    if (!mandate || mandate.kind === 'emergency_access')
      throw new GovernedMatterError(409, 'NOT_AN_OFFICE_OF_THE_SUBJECT', 'Each mandate named must be an office the member this matter concerns holds.')
    const change = act === 'offices_suspended' ? 'suspend' : 'resume'
    if (change === 'suspend' ? mandate.status !== 'active' : mandate.status !== 'suspended')
      throw new GovernedMatterError(409, 'OFFICE_STATE_CHANGED', `An office named here is no longer ${change === 'suspend' ? 'active' : 'suspended'}.`)
    await changeMandate(exec, kernelDeps, { organizationId: actor.organizationId, issuerUserId: actor.userId, mandateId: id, change })
  }
}
