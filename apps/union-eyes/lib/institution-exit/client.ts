/** Browser transport: account binding and retained operations, never an authority assertion. */
import { z } from 'zod'
import {
  institutionExitInput,
  institutionExitCursor,
  institutionExitReceiptSchema,
  operationInput,
  selectedReceiptInput,
  INSTITUTION_EXIT_BLOCKERS,
  declaredObjectSchema,
  canonicalDeclaredObjects,
  caseObservationInput,
} from './contract'
export type ExitIdentity = { organizationId: string; userId: string }
const uuid = z.string().uuid()
const timestamp = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/)
const viewSchema = z
  .object({
    id: uuid,
    organizationId: uuid,
    userId: z.string().min(1),
    targetOrganizationId: uuid,
    operationId: uuid,
    reason: z.string().min(1).max(1000),
    declaredObjects: z.array(declaredObjectSchema).max(100),
    phase: z.enum(['open', 'cancelled']),
    status: z.enum(['blocked', 'cancelled']),
    scopeBasis: z.literal('requester_declared_unverified'),
    coverage: z.literal('unknown'),
    organizationComplete: z.literal(false),
    controllerAuthority: z.literal('not_adopted'),
    retention: z.literal('not_adopted'),
    holds: z.literal('not_verified'),
    liveDeletion: z.literal('disabled'),
    externalTransferVerified: z.literal(false),
    blockers: z.array(z.enum(INSTITUTION_EXIT_BLOCKERS)),
    receipts: z
      .array(
        z
          .object({
            id: uuid,
            operationId: uuid,
            sequence: z.number().int().min(1).max(1000),
            recordedAt: timestamp,
            observation: institutionExitReceiptSchema,
          })
          .strict(),
      )
      .max(1000)
      .nullable(),
    receiptHistory: z.enum(['verified', 'not_loaded']),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
  .strict()
export type InstitutionExitView = z.infer<typeof viewSchema>
export function readInstitutionExitView(
  value: unknown,
  identity: ExitIdentity,
  expected?: { id?: string; operationId?: string },
) {
  const row = viewSchema.parse(value)
  if (
    row.organizationId !== identity.organizationId ||
    row.userId !== identity.userId ||
    (expected?.id && row.id !== expected.id) ||
    (expected?.operationId && row.operationId !== expected.operationId) ||
    row.status !== (row.phase === 'open' ? 'blocked' : 'cancelled') ||
    JSON.stringify(row.blockers) !== JSON.stringify(INSTITUTION_EXIT_BLOCKERS) ||
    (row.receiptHistory === 'verified') !== (row.receipts !== null)
  )
    throw Error('EXIT_METADATA_RESPONSE_BINDING_REFUSED')
  const ids = new Set<string>(),
    operations = new Set<string>()
  for (const [index, receipt] of (row.receipts ?? []).entries()) {
    if (
      receipt.sequence !== index + 1 ||
      ids.has(receipt.id) ||
      operations.has(receipt.operationId)
    )
      throw Error('EXIT_METADATA_HISTORY_REFUSED')
    ids.add(receipt.id)
    operations.add(receipt.operationId)
  }
  return row
}
const pendingSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('open'), body: institutionExitInput }).strict(),
  z.object({ action: z.literal('assess'), id: uuid, body: operationInput }).strict(),
  z.object({ action: z.literal('checkpoint'), id: uuid, body: operationInput }).strict(),
  z.object({ action: z.literal('cancel'), id: uuid, body: operationInput }).strict(),
  z
    .object({ action: z.literal('selected-receipt'), id: uuid, body: selectedReceiptInput })
    .strict(),
  z.object({ action: z.literal('observe-case'), id: uuid, body: caseObservationInput }).strict(),
])
export type PendingInstitutionExit = z.infer<typeof pendingSchema>
type StoragePort = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
const key = (identity: ExitIdentity) =>
  'ue.institution-exit.pending:' + identity.organizationId + ':' + identity.userId
const savedSchema = z
  .object({
    version: z.literal(1),
    organizationId: uuid,
    userId: z.string().min(1),
    pending: pendingSchema,
  })
  .strict()
export function loadPendingInstitutionExit(
  storage: StoragePort,
  identity: ExitIdentity,
): PendingInstitutionExit | null {
  const raw = storage.getItem(key(identity))
  if (raw === null) return null
  if (raw.length > 16384) throw Error('EXIT_METADATA_PENDING_REFUSED')
  const saved = savedSchema.parse(JSON.parse(raw))
  if (saved.organizationId !== identity.organizationId || saved.userId !== identity.userId)
    throw Error('EXIT_METADATA_PENDING_BINDING_REFUSED')
  return saved.pending
}
export function savePendingInstitutionExit(
  storage: StoragePort,
  identity: ExitIdentity,
  pending: PendingInstitutionExit,
) {
  const parsed = pendingSchema.parse(pending)
  const existing = loadPendingInstitutionExit(storage, identity)
  if (existing && JSON.stringify(existing) !== JSON.stringify(parsed))
    throw Error('EXIT_METADATA_PENDING_OPERATION_EXISTS')
  storage.setItem(key(identity), JSON.stringify({ version: 1, ...identity, pending: parsed }))
  const roundtrip = loadPendingInstitutionExit(storage, identity)
  if (JSON.stringify(roundtrip) !== JSON.stringify(parsed))
    throw Error('EXIT_METADATA_STORAGE_UNAVAILABLE')
  return parsed
}
async function boundedJson(response: Response, signal: AbortSignal) {
  if (
    !response.ok ||
    response.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
    !response.body
  )
    throw Error('EXIT_METADATA_REQUEST_REFUSED')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      if (signal.aborted) throw Error('EXIT_METADATA_ABORTED')
      const part = await reader.read()
      if (part.done) break
      size += part.value.length
      if (size > 4194304) throw Error('EXIT_METADATA_RESPONSE_TOO_LARGE')
      chunks.push(part.value)
    }
  } finally {
    await reader.cancel()
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  if (signal.aborted) throw Error('EXIT_METADATA_ABORTED')
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
}
export async function fetchInstitutionExit(
  identity: ExitIdentity,
  id: string,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
) {
  uuid.parse(id)
  const response = await fetcher('/api/institution-exit/requests/' + id, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  })
  const row = readInstitutionExitView(await boundedJson(response, signal), identity, { id })
  if (row.receiptHistory !== 'verified') throw Error('EXIT_METADATA_HISTORY_REQUIRED')
  return row
}
export async function listInstitutionExits(
  identity: ExitIdentity,
  signal: AbortSignal,
  cursor?: z.infer<typeof institutionExitCursor>,
  fetcher: typeof fetch = fetch,
) {
  const suffix = cursor
    ? '?cursor=' +
      encodeURIComponent(
        btoa(JSON.stringify(institutionExitCursor.parse(cursor)))
          .replaceAll('+', '-')
          .replaceAll('/', '_')
          .replaceAll('=', ''),
      )
    : ''
  const response = await fetcher('/api/institution-exit/requests' + suffix, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  })
  const page = z
    .object({ items: z.array(z.unknown()).max(25), nextCursor: institutionExitCursor.nullable() })
    .strict()
    .parse(await boundedJson(response, signal))
  const items = page.items.map((row) => readInstitutionExitView(row, identity))
  if (
    items.some((row) => row.receiptHistory !== 'not_loaded') ||
    new Set(items.map((row) => row.id)).size !== items.length
  )
    throw Error('EXIT_METADATA_LIST_REFUSED')
  return { items, nextCursor: page.nextCursor }
}
/** Persist before network. Clear only after an exact operation-bound acknowledgement; every failure keeps it. */
export async function submitInstitutionExit(
  storage: StoragePort,
  identity: ExitIdentity,
  raw: PendingInstitutionExit,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
) {
  const pending = savePendingInstitutionExit(storage, identity, raw)
  const url =
    '/api/institution-exit/requests' +
    (pending.action === 'open' ? '' : '/' + pending.id + '/' + pending.action)
  const response = await fetcher(url, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(pending.body),
  })
  const row = readInstitutionExitView(
    await boundedJson(response, signal),
    identity,
    pending.action === 'open' ? { operationId: pending.body.operationId } : { id: pending.id },
  )
  if (
    row.receiptHistory !== 'verified' ||
    (pending.action === 'open' && row.targetOrganizationId !== pending.body.targetOrganizationId) ||
    (pending.action === 'open' &&
      (row.reason !== pending.body.reason ||
        JSON.stringify(canonicalDeclaredObjects(row.declaredObjects)) !==
          JSON.stringify(canonicalDeclaredObjects(pending.body.declaredObjects)))) ||
    (pending.action === 'cancel' && row.phase !== 'cancelled') ||
    (!['open', 'cancel'].includes(pending.action) &&
      !row.receipts?.some(
        (receipt) =>
          receipt.operationId === pending.body.operationId &&
          receipt.observation.kind ===
            (pending.action === 'assess'
              ? 'assessment'
              : pending.action === 'checkpoint'
                ? 'recovery_checkpoint'
                : pending.action === 'observe-case'
                  ? 'case_authority_observation'
                  : 'prior_selected_case_self_receipt') &&
          (pending.action !== 'observe-case' ||
            (receipt.observation.kind === 'case_authority_observation' &&
              receipt.observation.caseKind === pending.body.kind &&
              receipt.observation.caseId === pending.body.id)) &&
          (pending.action !== 'selected-receipt' ||
            (receipt.observation.kind === 'prior_selected_case_self_receipt' &&
              receipt.observation.sourceRequestId === pending.body.selectedCaseRequestId)),
      ))
  )
    throw Error('EXIT_METADATA_ACKNOWLEDGEMENT_REFUSED')
  // A later action must not be cleared by an older request finishing out of order.
  if (JSON.stringify(loadPendingInstitutionExit(storage, identity)) === JSON.stringify(pending))
    storage.removeItem(key(identity))
  return row
}
