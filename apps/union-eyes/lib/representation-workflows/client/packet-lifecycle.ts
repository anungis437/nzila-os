/** Retain one command before I/O; lost acknowledgements are settled by independent exact-operation readback. */
import { envelopeRow, isRecord } from '@/lib/client/api-envelope'
import { PacketLifecycleViewSchema, type PacketAttestationCommand, type PacketReceiptCommand, type PacketLifecycleView } from '../packet-lifecycle-contract'
export type PacketLifecyclePending = {
  organizationId: string; caseId: string; packetId: string; actorId: string;
} & ({ kind: 'attestation'; command: PacketAttestationCommand } | { kind: 'receipt'; command: PacketReceiptCommand })
type FetchLike = (url: string, init?: RequestInit) => Promise<Response>
export const packetLifecycleUrl = (caseId: string, packetId: string) => `/api/grievances/${caseId}/handoff-packets/${packetId}`
export async function loadPacketLifecycle(scope: Pick<PacketLifecyclePending, 'organizationId' | 'caseId' | 'packetId'>,
  fetchImpl: FetchLike = fetch, signal?: AbortSignal) {
  const response = await fetchImpl(packetLifecycleUrl(scope.caseId, scope.packetId) + '/lifecycle', { cache: 'no-store', signal })
  if (!response.ok) throw new Error('packet_lifecycle_unavailable')
  const value = PacketLifecycleViewSchema.parse(envelopeRow(await response.json()))
  if (value.organizationId !== scope.organizationId || value.caseId !== scope.caseId || value.packetId !== scope.packetId)
    throw new Error('packet_lifecycle_context_changed')
  for (const record of value.records) {
    const bound = record.value
    if (bound.organizationId !== scope.organizationId || bound.caseId !== scope.caseId || bound.packetId !== scope.packetId
      || bound.packetSha256 !== value.packetSha256) throw new Error('packet_lifecycle_record_mismatch')
  }
  return value
}
export function commandReadback(view: PacketLifecycleView, pending: PacketLifecyclePending) {
  if (view.organizationId !== pending.organizationId || view.caseId !== pending.caseId || view.packetId !== pending.packetId
    || view.packetSha256 !== pending.command.packetSha256) return false
  return view.records.some(record => {
    if (record.value.operationId !== pending.command.operationId) return false
    return pending.kind === 'attestation' && record.kind === 'packet_executive_attestation'
      ? record.value.signedBy === pending.actorId && record.value.signatureId === pending.command.signatureId
      : pending.kind === 'receipt' && record.kind === 'packet_recipient_receipt'
        && record.value.receivedBy === pending.actorId && record.value.attestationRecordId === pending.command.attestationRecordId
  })
}
export async function retryPacketLifecycle(pending: PacketLifecyclePending, fetchImpl: FetchLike = fetch, signal?: AbortSignal): Promise<
  { confirmed: true; view: PacketLifecycleView } | { confirmed: false; pending: PacketLifecyclePending; view?: PacketLifecycleView }
  | { confirmed: false; rejected: true; view: PacketLifecycleView }
> {
  // A successful independent read can settle a lost POST without issuing it again.
  try {
    const view = await loadPacketLifecycle(pending, fetchImpl, signal)
    if (view.packetSha256 !== pending.command.packetSha256) return { confirmed: false, pending }
    if (commandReadback(view, pending)) return { confirmed: true, view }
  } catch { return { confirmed: false, pending } }
  let rejected = false
  try {
    const response = await fetchImpl(packetLifecycleUrl(pending.caseId, pending.packetId) + '/' + pending.kind, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pending.command), signal,
    })
    if ([400, 403, 404, 409, 422].includes(response.status)) {
      const body: unknown = await response.json()
      rejected = isRecord(body) && body.success === false && isRecord(body.error)
        && typeof body.error.code === 'string' && typeof body.error.message === 'string'
    }
    // POST status/body alone never proves the durable row or permission-bound readback.
  } catch {
    if (signal?.aborted) return { confirmed: false, pending }
  }
  try {
    const view = await loadPacketLifecycle(pending, fetchImpl, signal)
    if (commandReadback(view, pending)) return { confirmed: true, view }
    return rejected ? { confirmed: false, rejected: true, view } : { confirmed: false, pending, view }
  } catch { return { confirmed: false, pending } }
}
