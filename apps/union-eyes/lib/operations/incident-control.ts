import { createHash, randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { z } from 'zod'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { requireOperationalAdministrator } from './control-authority'
import {
  incidentAction,
  incidentInput,
  OperationalControlError,
  type OperationalActor,
} from './control-contract'

const rows = <T>(value: unknown): T[] =>
  (Array.isArray(value) ? value : (value as { rows: T[] }).rows) as T[]
interface Incident {
  id: string
  organization_id: string
  kind: 'operational' | 'privacy'
  summary: string
  severity: string
  owner_user_id: string
  status: 'open' | 'contained' | 'remediated' | 'closed'
  version: number
  remediation_evidence: string | null
  privacy_review: {
    reviewerUserId: string
    applicableLaw: string
    decision: string
    evidence: string
  } | null
  request_hash: string
  created_at: Date | string
  updated_at: Date | string
}
const fail = (code: ConstructorParameters<typeof OperationalControlError>[0]): never => {
  throw new OperationalControlError(code)
}
export function incidentView(row: Incident) {
  const { request_hash: _hash, ...value } = row
  return { ...value, externalNotificationDispatched: false, legalDeadlineCalculated: false }
}
export async function listOperationalIncidents(
  tx: RLSTx,
  actor: OperationalActor,
  kind?: 'privacy',
) {
  await requireOperationalAdministrator(tx, actor)
  const found = rows<Incident>(
    await tx.execute(sql`SELECT * FROM public.ue_operational_incidents
    WHERE organization_id=${actor.organizationId}::uuid ${kind ? sql`AND kind=${kind}` : sql``} ORDER BY created_at DESC,id DESC LIMIT 100`),
  )
  return found.map(incidentView)
}
export async function createOperationalIncident(
  tx: RLSTx,
  actor: OperationalActor,
  supplied: z.infer<typeof incidentInput>,
) {
  const input = incidentInput.parse(supplied)
  await requireOperationalAdministrator(tx, actor)
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ue.ops.create:${actor.organizationId}:${input.clientRequestId}`},0))`,
  )
  const digest = createHash('sha256')
    .update(
      JSON.stringify({
        kind: input.kind,
        summary: input.summary,
        severity: input.severity,
        actor: actor.userId,
      }),
    )
    .digest('hex')
  const previous = rows<Incident>(
    await tx.execute(
      sql`SELECT * FROM public.ue_operational_incidents WHERE organization_id=${actor.organizationId}::uuid AND client_request_id=${input.clientRequestId}::uuid`,
    ),
  )[0]
  if (previous) {
    if (previous.request_hash !== digest) return fail('conflict')
    return { incident: incidentView(previous), duplicate: true }
  }
  const id = randomUUID()
  const [created] = rows<Incident>(
    await tx.execute(sql`INSERT INTO public.ue_operational_incidents
    (id,organization_id,kind,summary,severity,owner_user_id,created_by,client_request_id,request_hash)
    VALUES (${id}::uuid,${actor.organizationId}::uuid,${input.kind},${input.summary},${input.severity},${actor.userId},${actor.userId},${input.clientRequestId}::uuid,${digest}) RETURNING *`),
  )
  await persistAtomicAudit(tx, {
    organizationId: actor.organizationId,
    userId: actor.userId,
    action: 'operations.incident.created',
    resourceType: 'ue_operational_incidents',
    resourceId: id,
    details: { kind: input.kind, severity: input.severity, version: 1 },
  })
  return { incident: incidentView(created), duplicate: false }
}
/** The outcome of an on-call delivery, recorded after the incident committed: an audited fact, never an assumed success. */
export async function recordOnCallDispatch(
  tx: RLSTx,
  actor: OperationalActor,
  incidentId: string,
  dispatch: { attempted: boolean; delivered: boolean; status: number | null; reason: string; at: string },
) {
  await requireOperationalAdministrator(tx, actor)
  const [found] = rows<{ id: string }>(
    await tx.execute(sql`SELECT id::text FROM public.ue_operational_incidents WHERE organization_id=${actor.organizationId}::uuid AND id=${incidentId}::uuid`),
  )
  if (!found) return fail('not_found')
  await persistAtomicAudit(tx, {
    organizationId: actor.organizationId,
    userId: actor.userId,
    action: dispatch.delivered ? 'operations.incident.on_call_delivered' : 'operations.incident.on_call_not_delivered',
    resourceType: 'ue_operational_incidents',
    resourceId: incidentId,
    details: { attempted: dispatch.attempted, delivered: dispatch.delivered, status: dispatch.status, reason: dispatch.reason, at: dispatch.at },
  })
  return dispatch
}
export async function changeOperationalIncident(
  tx: RLSTx,
  actor: OperationalActor,
  id: string,
  supplied: z.infer<typeof incidentAction>,
) {
  const input = incidentAction.parse(supplied)
  // Sorted principal locks precede the resource row lock, matching lifecycle/authority writers.
  await requireOperationalAdministrator(
    tx,
    actor,
    input.action === 'assign' ? [input.ownerUserId] : [],
  )
  const [current] = rows<Incident>(
    await tx.execute(
      sql`SELECT * FROM public.ue_operational_incidents WHERE organization_id=${actor.organizationId}::uuid AND id=${id}::uuid FOR UPDATE`,
    ),
  )
  if (!current) return fail('not_found')
  if (current.version !== input.expectedVersion) return fail('conflict')
  if (current.status === 'closed') return fail('invalid_transition')
  if (input.action !== 'assign' && current.owner_user_id !== actor.userId) return fail('forbidden')
  let status: Incident['status'] = current.status,
    owner = current.owner_user_id,
    remediation = current.remediation_evidence,
    review = current.privacy_review
  if (input.action === 'assign') owner = input.ownerUserId
  if (input.action === 'contain') {
    if (status !== 'open') return fail('invalid_transition')
    status = 'contained'
  }
  if (input.action === 'remediate') {
    if (status !== 'contained') return fail('invalid_transition')
    status = 'remediated'
    remediation = input.evidence
  }
  if (input.action === 'review_privacy') {
    if (current.kind !== 'privacy') return fail('invalid_transition')
    review = {
      reviewerUserId: actor.userId,
      applicableLaw: input.applicableLaw,
      decision: input.decision,
      evidence: input.evidence,
    }
  }
  if (input.action === 'close') {
    if (status !== 'remediated' || !remediation) return fail('invalid_transition')
    // A required external notice remains unresolved here: this product does not dispatch it.
    if (current.kind === 'privacy' && review?.decision !== 'notification_not_required')
      return fail('privacy_review_required')
    status = 'closed'
  }
  const [changed] = rows<Incident>(
    await tx.execute(sql`UPDATE public.ue_operational_incidents
    SET status=${status},owner_user_id=${owner},remediation_evidence=${remediation},privacy_review=${review ? JSON.stringify(review) : null}::jsonb,
      version=version+1,updated_at=clock_timestamp() WHERE id=${id}::uuid AND organization_id=${actor.organizationId}::uuid RETURNING *`),
  )
  await persistAtomicAudit(tx, {
    organizationId: actor.organizationId,
    userId: actor.userId,
    action: `operations.incident.${input.action}`,
    resourceType: 'ue_operational_incidents',
    resourceId: id,
    details: { previousVersion: current.version, version: changed.version, ...input },
  })
  return incidentView(changed)
}
