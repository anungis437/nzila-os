/**
 * Authority store — versioned governance instruments (platform 0093).
 *
 * An organization's representation protocol, policies and authorized interpretations are kept as append-only versions.
 * Saving appends the next version, unapproved; it never overwrites an earlier one, so the approved version stays in force
 * while a revision waits and every version that decisions were made under is kept. The CURRENT version is the highest
 * approved version; the database refuses approving a version older than an approved one, so that pointer never moves back.
 *
 * Two approval modes:
 *   - `kernel`: appending opens an approval request bound to the exact version. Votes are the kernel's own
 *     `governance:approve` (named approver, or a live executive-office mandate with `approve`; one person one vote;
 *     recusal, adverse party and self-approval refused). Approval needs that request satisfied by an approver who is still
 *     an active member and is not the author.
 *   - `independent_actor`: the representation protocol's existing contract — approved by an active member other than the
 *     author, behind the route's administrator floor.
 *
 * Every mutation writes its audit record through the caller's transaction (and the kernel's own events through
 * auditAuthorityMutation), so the version and its audit commit or roll back together.
 */
import { createHash, randomUUID } from 'node:crypto'
import type { EnforcementDeps } from './enforce'
import { AuthorityStoreError, bindSessionActor, type SqlExecutor } from './executor'
import { loadIssuanceApproval } from './facts'
import { openApprovalRequest, requirePrincipals, requireUuids } from './mutations'
import type { AppointmentAudit } from './steward-appointment'

type Row = Record<string, unknown>

export const INSTRUMENT_KINDS = ['representation_protocol', 'policy', 'interpretation'] as const
export type InstrumentKind = (typeof INSTRUMENT_KINDS)[number]
export const INSTRUMENT_VERSION_SUBJECT = 'instrument_version'
export const INSTRUMENT_KEY = /^[a-z0-9][a-z0-9_.-]{0,99}$/
export type InstrumentApprovalMode = 'kernel' | 'independent_actor'

/** Stable JSON (sorted keys) so the same content always hashes the same. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Row).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Row)[k])}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}
export const instrumentContentHash = (content: unknown): string => createHash('sha256').update(canonical(content)).digest('hex')

export interface InstrumentVersionView {
  id: string
  version: number
  content: unknown
  contentSha256: string
  sourceInstrument: string | null
  authoredBy: string
  authoredAt: string
  approvalRequestId: string | null
  approvedBy: string | null
  approvedAt: string | null
}

const iso = (v: unknown): string => (v instanceof Date ? v : new Date(String(v))).toISOString()
const mapVersion = (r: Row): InstrumentVersionView => ({
  id: String(r.id),
  version: Number(r.version),
  content: r.content,
  contentSha256: String(r.content_sha256),
  sourceInstrument: (r.source_instrument as string | null) ?? null,
  authoredBy: String(r.authored_by),
  authoredAt: iso(r.authored_at),
  approvalRequestId: r.approval_request_id ? String(r.approval_request_id) : null,
  approvedBy: (r.approved_by as string | null) ?? null,
  approvedAt: r.approved_at ? iso(r.approved_at) : null,
})

function requireInstrument(kind: string, key: string): asserts kind is InstrumentKind {
  if (!(INSTRUMENT_KINDS as readonly string[]).includes(kind)) throw new AuthorityStoreError('PRECONDITION', 'unknown instrument kind')
  if (!INSTRUMENT_KEY.test(key)) throw new AuthorityStoreError('PRECONDITION', 'instrument key must be a lowercase slug')
}

async function activeMember(exec: SqlExecutor, deps: EnforcementDeps, org: string, user: string): Promise<boolean> {
  const rows = (await deps.memberships(exec, org, [user])).filter((m) => m.userId === user && m.organizationId === org)
  return rows.length === 1 && rows[0].status === 'active'
}

export interface InstrumentHistory {
  kind: InstrumentKind
  key: string
  /** The highest approved version: the one in force. */
  current: InstrumentVersionView | null
  /** Unapproved versions newer than the current one, oldest first. */
  pending: InstrumentVersionView[]
  versions: InstrumentVersionView[]
}

export async function readInstrumentHistory(exec: SqlExecutor, i: { organizationId: string; kind: string; key: string }): Promise<InstrumentHistory> {
  requireUuids(i.organizationId)
  requireInstrument(i.kind, i.key)
  const versions = (
    await exec.query<Row>(
      `SELECT * FROM public.ue_governance_instrument_versions
        WHERE organization_id = $1 AND instrument_kind = $2 AND instrument_key = $3 ORDER BY version`,
      [i.organizationId, i.kind, i.key],
    )
  ).rows.map(mapVersion)
  const approved = versions.filter((v) => v.approvedAt !== null)
  const current = approved.length > 0 ? approved[approved.length - 1] : null
  const pending = versions.filter((v) => v.approvedAt === null && (!current || v.version > current.version))
  return { kind: i.kind, key: i.key, current, pending, versions }
}

export interface AppendInstrumentVersionInput {
  organizationId: string
  authorUserId: string
  kind: InstrumentKind
  key: string
  content: unknown
  sourceInstrument?: string | null
  approval: InstrumentApprovalMode
  /** kernel mode: named approvers (never the author). When empty, only live executive-office mandates with `approve` decide. */
  namedApproverIds?: readonly string[]
}

export async function appendInstrumentVersion(
  exec: SqlExecutor,
  deps: EnforcementDeps,
  i: AppendInstrumentVersionInput,
  audit: AppointmentAudit,
): Promise<{ versionId: string; version: number; contentSha256: string; approvalRequestId: string | null }> {
  requireUuids(i.organizationId)
  requirePrincipals(i.authorUserId, ...(i.namedApproverIds ?? []))
  requireInstrument(i.kind, i.key)
  await bindSessionActor(exec, i.authorUserId, 'author')
  const named = [...new Set(i.namedApproverIds ?? [])]
  if (named.includes(i.authorUserId)) throw new AuthorityStoreError('DENIED', 'SELF_APPROVAL: the author cannot be a named approver')
  for (const approver of named) {
    if (!(await activeMember(exec, deps, i.organizationId, approver))) {
      throw new AuthorityStoreError('DENIED', 'NOT_AN_ACTIVE_MEMBER: a named approver is not an active member of this organization')
    }
  }
  if (!(await activeMember(exec, deps, i.organizationId, i.authorUserId))) {
    throw new AuthorityStoreError('DENIED', 'NOT_AN_ACTIVE_MEMBER: the author is not an active member of this organization')
  }
  if (i.content === undefined || i.content === null) throw new AuthorityStoreError('PRECONDITION', 'content is required')
  // One writer per instrument at a time: the next version number is decided under this lock (the database re-checks it).
  await exec.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`ue_instrument:${i.organizationId}:${i.kind}:${i.key}`])
  const latest = (
    await exec.query<Row>(
      `SELECT coalesce(max(version), 0)::int AS v FROM public.ue_governance_instrument_versions
        WHERE organization_id = $1 AND instrument_kind = $2 AND instrument_key = $3`,
      [i.organizationId, i.kind, i.key],
    )
  ).rows[0]
  const version = Number(latest?.v ?? 0) + 1
  const versionId = randomUUID()
  const contentSha256 = instrumentContentHash(i.content)
  let approvalRequestId: string | null = null
  if (i.approval === 'kernel') approvalRequestId = randomUUID()
  await exec.query(
    `INSERT INTO public.ue_governance_instrument_versions
       (id, organization_id, instrument_kind, instrument_key, version, content, content_sha256, source_instrument, authored_by, approval_request_id)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10)`,
    [versionId, i.organizationId, i.kind, i.key, version, JSON.stringify(i.content), contentSha256, i.sourceInstrument ?? null, i.authorUserId, approvalRequestId],
  )
  if (approvalRequestId) {
    await openApprovalRequest(exec, {
      id: approvalRequestId,
      organizationId: i.organizationId,
      subjectType: INSTRUMENT_VERSION_SUBJECT,
      subjectId: versionId,
      proposedBy: i.authorUserId,
      subjectAuthorId: i.authorUserId,
      requiredApprovals: 1,
      riskClass: 'medium',
      namedApproverIds: named,
    })
  }
  await audit({
    organizationId: i.organizationId,
    userId: i.authorUserId,
    action: `governance_instrument.${i.kind}.append`,
    resourceType: 'ue_governance_instrument_versions',
    resourceId: versionId,
    details: { kind: i.kind, key: i.key, version, contentSha256, approvalRequestId },
  })
  return { versionId, version, contentSha256, approvalRequestId }
}

export async function approveInstrumentVersion(
  exec: SqlExecutor,
  deps: EnforcementDeps,
  i: { organizationId: string; actorUserId: string; kind: InstrumentKind; key: string; versionId: string; approval: InstrumentApprovalMode },
  audit: AppointmentAudit,
): Promise<{ versionId: string; version: number; approvedBy: string; approvedAt: string }> {
  requireUuids(i.organizationId, i.versionId)
  requirePrincipals(i.actorUserId)
  requireInstrument(i.kind, i.key)
  await bindSessionActor(exec, i.actorUserId, 'approver')
  if (!(await activeMember(exec, deps, i.organizationId, i.actorUserId))) {
    throw new AuthorityStoreError('DENIED', 'NOT_AN_ACTIVE_MEMBER: the actor is not an active member of this organization')
  }
  const row = (
    await exec.query<Row>(
      `SELECT * FROM public.ue_governance_instrument_versions
        WHERE organization_id = $1 AND id = $2 AND instrument_kind = $3 AND instrument_key = $4 FOR UPDATE`,
      [i.organizationId, i.versionId, i.kind, i.key],
    )
  ).rows[0]
  if (!row) throw new AuthorityStoreError('NOT_FOUND', 'instrument version not found in this organization')
  const v = mapVersion(row)
  if (v.approvedAt) throw new AuthorityStoreError('ALREADY_TERMINAL', 'this version is already approved')
  const newer = await exec.query(
    `SELECT 1 FROM public.ue_governance_instrument_versions
      WHERE organization_id = $1 AND instrument_kind = $2 AND instrument_key = $3 AND version > $4 AND approved_at IS NOT NULL`,
    [i.organizationId, i.kind, i.key, v.version],
  )
  if (newer.rows.length > 0) throw new AuthorityStoreError('PRECONDITION', 'INSTRUMENT_VERSION_STALE: a newer version is already approved')

  let approvedBy: string
  if (i.approval === 'independent_actor') {
    if (i.actorUserId === v.authoredBy) throw new AuthorityStoreError('DENIED', 'SELF_APPROVAL: a version must be approved by someone other than its author')
    approvedBy = i.actorUserId
  } else {
    if (!v.approvalRequestId) throw new AuthorityStoreError('PRECONDITION', 'APPROVAL_NOT_SATISFIED: no approval request is bound to this version')
    const approval = await loadIssuanceApproval(exec, i.organizationId, v.approvalRequestId)
    if (!approval || approval.status !== 'satisfied' || approval.subjectType !== INSTRUMENT_VERSION_SUBJECT || approval.subjectId !== v.id) {
      throw new AuthorityStoreError('PRECONDITION', 'APPROVAL_NOT_SATISFIED: the approval bound to this version is not satisfied')
    }
    const independent: string[] = []
    for (const line of new Set(approval.approvingLines)) {
      if (line !== v.authoredBy && (await activeMember(exec, deps, i.organizationId, line))) independent.push(line)
    }
    if (independent.length < 1) throw new AuthorityStoreError('PRECONDITION', 'APPROVAL_NOT_SATISFIED: no independent approver remains an active member')
    approvedBy = independent.sort()[0]
  }
  const updated = (
    await exec.query<Row>(
      `UPDATE public.ue_governance_instrument_versions SET approved_by = $3, approved_at = now()
        WHERE organization_id = $1 AND id = $2 AND approved_at IS NULL RETURNING approved_at`,
      [i.organizationId, i.versionId, approvedBy],
    )
  ).rows[0]
  if (!updated) throw new AuthorityStoreError('ALREADY_TERMINAL', 'this version is already approved')
  await audit({
    organizationId: i.organizationId,
    userId: i.actorUserId,
    action: `governance_instrument.${i.kind}.approve`,
    resourceType: 'ue_governance_instrument_versions',
    resourceId: i.versionId,
    details: { kind: i.kind, key: i.key, version: v.version, approvedBy, mode: i.approval, approvalRequestId: v.approvalRequestId },
  })
  return { versionId: i.versionId, version: v.version, approvedBy, approvedAt: iso(updated.approved_at) }
}
