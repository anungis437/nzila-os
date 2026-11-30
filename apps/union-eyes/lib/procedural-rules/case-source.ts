/** Trusted adapter over the two EXISTING case models. Public claim_id is never the claims row PK.
 * Route namespaces choose the expected model; current tenant rows and governed mirror provenance decide its identity.
 * No model is manufactured, no absent parent is silently substituted, and a raw same-id collision grants nothing. */
import { sql, type SQL } from 'drizzle-orm'
import { ApiError } from '@/lib/api/errors'
import { decideCase } from '@/lib/authority/store/route-adapter'
import type { RLSTx } from '@/lib/db/with-rls-context'
export type ProcedureCaseKind = 'claim' | 'grievance'
export type ProcedureDeadlineTable = 'claim_deadlines' | 'grievance_deadlines'
export interface ProcedureCaseActor { organizationId: string; userId: string; caseKind?: ProcedureCaseKind }
export interface ProcedureParent {
  kind: ProcedureCaseKind; id: string; internalId: string; organizationId: string; status: string
  agreementId: string | null; employerRef: string | null
  governedFormalMirror: boolean;
  deadlineTable: ProcedureDeadlineTable; resourceType: 'claims' | 'grievances'
}
async function rows<T>(tx: RLSTx, statement: SQL): Promise<T[]> { const result = await tx.execute(statement) as unknown; return Array.isArray(result) ? result as T[] : (result as { rows?: T[] }).rows ?? [] }
export const caseKindOf = (actor: Pick<ProcedureCaseActor, 'caseKind'>): ProcedureCaseKind => actor.caseKind ?? 'grievance'
export const procedureParentColumn = (actor: Pick<ProcedureCaseActor, 'caseKind'>): SQL => sql.raw(caseKindOf(actor) === 'claim' ? 'claim_id' : 'grievance_id')
export const procedureParentScope = (actor: ProcedureCaseActor, id: string): SQL => sql`case_kind=${caseKindOf(actor)} AND ${procedureParentColumn(actor)}=${id}::uuid AND organization_id=${actor.organizationId}::uuid`
export const parentValues = (actor: ProcedureCaseActor, id: string): SQL => sql`${caseKindOf(actor)},${caseKindOf(actor) === 'claim' ? id : null}::uuid,${caseKindOf(actor) === 'grievance' ? id : null}::uuid`
export const deadlineTableOf = (actor: Pick<ProcedureCaseActor, 'caseKind'>): ProcedureDeadlineTable => caseKindOf(actor) === 'claim' ? 'claim_deadlines' : 'grievance_deadlines'
export const deadlineTableSql = (actor: Pick<ProcedureCaseActor, 'caseKind'>): SQL => sql.raw(deadlineTableOf(actor))
export const deadlineParentScope = (actor: ProcedureCaseActor, id: string): SQL => caseKindOf(actor) === 'claim'
  ? sql`claim_id=${id}::uuid AND organization_id=${actor.organizationId}::uuid`
  : sql`grievance_id=${id}::uuid AND grievance_id IN(SELECT id FROM grievances WHERE organization_id=${actor.organizationId}::uuid)`

/** Caller must already have case standing or be in the case creation transaction. All reads remain tenant scoped.
 * Consistent lock order is claim then formal grievance, shared by escalation and this adapter. */
export async function loadProcedureParentIn(tx: RLSTx, organizationId: string, id: string, kind: ProcedureCaseKind, lock = false): Promise<ProcedureParent> {
  const claims = await rows<{ id: string; claim_id: string; status: string; metadata: Record<string, unknown> | null }>(tx, sql`SELECT id::text,claim_id::text,status,metadata FROM claims WHERE organization_id=${organizationId}::uuid AND claim_id=${id}::uuid ${lock ? sql`FOR UPDATE` : sql``}`)
  const formal = await rows<{ id: string; status: string; cba_id: string | null; employer_id: string | null }>(tx, sql`SELECT id::text,status,cba_id::text,employer_id::text FROM grievances WHERE organization_id=${organizationId}::uuid AND id=${id}::uuid ${lock ? sql`FOR UPDATE` : sql``}`)
  if (claims.length > 1 || formal.length > 1 || !(kind === 'claim' ? claims.length : formal.length)) throw ApiError.notFound('Case')
  if (claims.length && formal.length) {
    const [scope] = await rows<{ claim_id: string | null; grievance_id: string | null; grievance_mirror_id: string | null; mirror_recorded_by: string | null; mirror_recorded_at: unknown }>(tx, sql`SELECT claim_id::text,grievance_id::text,grievance_mirror_id::text,mirror_recorded_by,mirror_recorded_at FROM case_authority_scopes WHERE organization_id=${organizationId}::uuid AND case_id=${id}::uuid`)
    const metadata = claims[0].metadata
    if (!scope || scope.claim_id !== id || scope.grievance_id !== null || scope.grievance_mirror_id !== id || !scope.mirror_recorded_by || !scope.mirror_recorded_at || metadata?.escalatedGrievanceId !== id || metadata?.escalationKernelIdentity !== id)
      throw ApiError.conflict('The case has contradictory model parents; reconcile its governed identity before proceeding.', { code: 'ambiguous_case_parent' })
  }
  const primary = claims[0]; const grievance = formal[0]
  return kind === 'claim'
    ? { kind, id: primary.claim_id, internalId: primary.id, organizationId, status: primary.status, governedFormalMirror: formal.length === 1, agreementId: null, employerRef: null, deadlineTable: 'claim_deadlines', resourceType: 'claims' }
    : { kind, id: grievance.id, internalId: grievance.id, organizationId, status: grievance.status, governedFormalMirror: claims.length === 1, agreementId: grievance.cba_id, employerRef: grievance.employer_id, deadlineTable: 'grievance_deadlines', resourceType: 'grievances' }
}
export async function requireProcedureCaseIn(tx: RLSTx, actor: ProcedureCaseActor, id: string, action: 'case:read_internal' | 'case:transition') {
  if ((await decideCase(tx, { ...actor, caseId: id, action: 'case:read' })).effect !== 'allow') throw ApiError.notFound('Case')
  const parent = await loadProcedureParentIn(tx, actor.organizationId, id, caseKindOf(actor), action === 'case:transition')
  if ((await decideCase(tx, { ...actor, caseId: id, action: 'case:read' })).effect !== 'allow') throw ApiError.notFound('Case')
  if (action === 'case:transition' && parent.kind === 'claim' && parent.governedFormalMirror) throw ApiError.conflict('This primary phase continues in a governed formal grievance. Record procedural work on the formal source.', { code: 'formalized_primary_procedure_archived' })
  if ((await decideCase(tx, { ...actor, caseId: id, action })).effect !== 'allow') throw ApiError.forbidden('This action is not permitted for this case.')
  return parent
}
