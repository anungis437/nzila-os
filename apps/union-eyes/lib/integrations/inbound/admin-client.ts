import { isRecord } from '@/lib/client/api-envelope'

export class InboundAdminRequestError extends Error {
  constructor(readonly status: number) {
    super('The request did not return a confirmed result')
  }
}

export async function inboundAdminRequest(
  path: string,
  body?: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    signal,
    ...(body
      ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  })
  const envelope: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new InboundAdminRequestError(response.status)
  if (!isRecord(envelope) || envelope.success !== true || !isRecord(envelope.data))
    throw new InboundAdminRequestError(502)
  return envelope.data
}

export function sourceRecordFromFile(text: string): Record<string, unknown> {
  if (new TextEncoder().encode(text).byteLength > 256 * 1024)
    throw new InboundAdminRequestError(400)
  const record: unknown = JSON.parse(text)
  if (!isRecord(record)) throw new InboundAdminRequestError(400)
  return record
}

export function confirmedReceipt(value: Record<string, unknown>): boolean {
  return (
    value.kind === 'receipt' &&
    value.persisted === true &&
    typeof value.receiptId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.receiptId) &&
    Number.isInteger(value.mappingVersion) &&
    Number(value.mappingVersion) > 0 &&
    ['claimed', 'completed', 'rejected', 'quarantined', 'failed'].includes(String(value.status))
  )
}
