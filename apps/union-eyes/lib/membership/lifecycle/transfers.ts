/** Transfers record allocation/onboarding/review, never move cases or mint destination account authority. */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { bindSessionActor } from '@/lib/authority/store/executor'
import { drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { lockAuthorityReadSet } from '@/lib/authority/store/read-lock'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { canonicalHistoryInstant } from '@/lib/membership/history-instant'
import { memberAuthorityIn, MemberLifecycleError, resultRows, type MemberActor } from './service'
import {
  transferActionSchema,
  transferRequestSchema,
  type TransferAction,
  type TransferEvent,
  type TransferRequest,
} from './contract'
const cols =
  sql.raw(`id::text,transfer_id::text AS "transferId",source_organization_id::text AS "sourceOrganizationId",destination_organization_id::text AS "destinationOrganizationId",member_user_id AS "memberUserId",revision,action,
 to_char(effective_from AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "effectiveFrom",evidence_ref AS "evidenceRef",consent_evidence_ref AS "consentEvidenceRef",note,recorded_by AS "recordedBy",to_char(recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "recordedAt",operation_id::text AS "operationId"`)
async function record(tx: RLSTx, a: MemberActor, row: Omit<TransferEvent, 'recordedAt'>) {
  const [event] = resultRows<TransferEvent>(
    await tx.execute(sql`INSERT INTO public.ue_member_transfer_events(id,transfer_id,source_organization_id,destination_organization_id,member_user_id,revision,action,effective_from,evidence_ref,consent_evidence_ref,note,recorded_by,operation_id)
 VALUES(${row.id}::uuid,${row.transferId}::uuid,${row.sourceOrganizationId}::uuid,${row.destinationOrganizationId}::uuid,${row.memberUserId},${row.revision},${row.action},${row.effectiveFrom}::timestamptz,${row.evidenceRef},${row.consentEvidenceRef},${row.note},${a.actorUserId},${row.operationId}::uuid) RETURNING ${cols}`),
  )
  await persistAtomicAudit(tx, {
    organizationId: a.organizationId,
    userId: a.actorUserId,
    action: 'member.transfer.' + event.action,
    resourceType: 'ue_member_transfer_events',
    resourceId: event.id,
    details: {
      transferId: event.transferId,
      revision: event.revision,
      operationId: event.operationId,
      accountAccessChanged: false,
    },
  })
  return { event, replay: false }
}
async function ownContext(tx: RLSTx, a: MemberActor) {
  const exec = drizzleExecutor(tx)
  await bindSessionActor(exec, a.actorUserId)
  return exec
}
async function repeated(tx: RLSTx, a: MemberActor, operationId: string) {
  return resultRows<TransferEvent>(
    await tx.execute(
      sql`SELECT ${cols} FROM public.ue_member_transfer_events WHERE operation_id=${operationId}::uuid AND ${a.organizationId}::uuid IN(source_organization_id,destination_organization_id)`,
    ),
  )[0]
}
export async function requestMemberTransferIn(tx: RLSTx, a: MemberActor, input: TransferRequest) {
  const c = transferRequestSchema.safeParse(input)
  if (!c.success) throw new MemberLifecycleError(400, 'Invalid transfer request')
  if (c.data.destinationOrganizationId === a.organizationId)
    throw new MemberLifecycleError(400, 'Choose a different destination organization')
  const m = await memberAuthorityIn(tx, a, c.data.memberId, true),
    prior = await repeated(tx, a, c.data.operationId)
  if (prior) {
    if (
      prior.action !== 'requested' ||
      prior.recordedBy !== a.actorUserId ||
      prior.memberUserId !== m.userId ||
      prior.destinationOrganizationId !== c.data.destinationOrganizationId ||
      prior.effectiveFrom !== canonicalHistoryInstant(c.data.effectiveFrom) ||
      prior.evidenceRef !== c.data.evidenceRef ||
      prior.consentEvidenceRef !== c.data.consentEvidenceRef ||
      prior.note !== c.data.note
    )
      throw new MemberLifecycleError(409, 'This operation already names a different transfer')
    return { event: prior, replay: true }
  }
  const id = randomUUID()
  return record(tx, a, {
    id: randomUUID(),
    transferId: id,
    sourceOrganizationId: a.organizationId,
    destinationOrganizationId: c.data.destinationOrganizationId,
    memberUserId: m.userId,
    revision: 1,
    action: 'requested',
    effectiveFrom: c.data.effectiveFrom,
    evidenceRef: c.data.evidenceRef,
    consentEvidenceRef: c.data.consentEvidenceRef,
    note: c.data.note,
    recordedBy: a.actorUserId,
    operationId: c.data.operationId,
  })
}
export async function readMemberTransfersIn(tx: RLSTx, a: MemberActor, page = 1) {
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000)
    throw new MemberLifecycleError(400, 'Invalid transfer page')
  await ownContext(tx, a)
  const rows = resultRows<TransferEvent>(
    await tx.execute(
      sql`SELECT ${cols} FROM public.ue_member_transfer_events WHERE ${a.organizationId}::uuid IN(source_organization_id,destination_organization_id) ORDER BY recorded_at DESC,id DESC LIMIT 101 OFFSET ${(page - 1) * 100}`,
    ),
  )
  const allowed =
    (
      await drizzleExecutor(tx).query<{ allowed: boolean }>(
        "SELECT user_management.auth_business_org_authorized($1::uuid,ARRAY['admin']::text[]) AS allowed",
        [a.organizationId],
      )
    ).rows[0]?.allowed === true
  return {
    organizationId: a.organizationId,
    canManage: allowed,
    actorUserId: a.actorUserId,
    events: rows.slice(0, 100),
    hasMore: rows.length > 100,
    accountAccessChanged: false,
    historyRemainsInOrigin: true,
  }
}
export async function advanceMemberTransferIn(
  tx: RLSTx,
  a: MemberActor,
  transferId: string,
  input: TransferAction,
) {
  const c = transferActionSchema.safeParse(input)
  if (!c.success) throw new MemberLifecycleError(400, 'Invalid transfer action')
  const exec = await ownContext(tx, a)
  const first = resultRows<TransferEvent>(
    await tx.execute(
      sql`SELECT ${cols} FROM public.ue_member_transfer_events WHERE transfer_id=${transferId}::uuid AND ${a.organizationId}::uuid IN(source_organization_id,destination_organization_id) ORDER BY revision LIMIT 1`,
    ),
  )[0]
  if (!first) throw new MemberLifecycleError(404, 'Transfer not found')
  await lockAuthorityReadSet(exec, {
    principalUserId: a.actorUserId,
    organizationId: a.organizationId,
    resourceIds: [transferId],
    relatedPrincipalIds: [first.memberUserId],
  })
  const prior = await repeated(tx, a, c.data.operationId)
  if (prior) {
    if (
      prior.transferId !== transferId ||
      prior.action !== c.data.action ||
      prior.revision !== c.data.expectedRevision + 1 ||
      prior.evidenceRef !== c.data.evidenceRef ||
      prior.note !== c.data.note ||
      prior.recordedBy !== a.actorUserId
    )
      throw new MemberLifecycleError(409, 'This operation already names another transfer action')
    return { event: prior, replay: true }
  }
  const latest = resultRows<TransferEvent>(
    await tx.execute(
      sql`SELECT ${cols} FROM public.ue_member_transfer_events WHERE transfer_id=${transferId}::uuid ORDER BY revision DESC LIMIT 1`,
    ),
  )[0]
  if (!latest || latest.revision !== c.data.expectedRevision)
    throw new MemberLifecycleError(409, 'The transfer changed; reload before continuing')
  // Database source guard revalidates side-specific current admin/member authority, onboarding and review under the same locks.
  return record(tx, a, {
    ...first,
    id: randomUUID(),
    revision: latest.revision + 1,
    action: c.data.action,
    evidenceRef: c.data.evidenceRef,
    note: c.data.note,
    recordedBy: a.actorUserId,
    operationId: c.data.operationId,
  })
}
