/** Durable metadata protocol. This never reads another tenant's content or executes tenant deletion. */
import { randomUUID, createHash } from 'node:crypto'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { drizzleExecutor, decideCase, kernelDeps } from '@/lib/authority/store/route-adapter'
import { loadProcedureParentIn } from '@/lib/procedural-rules/case-source'
import { ApiError, ErrorCode } from '@/lib/api/errors'
import { lockAuthorityReadSet } from '@/lib/authority/store/read-lock'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { PLATFORM_ORGANIZATION_ID } from '@/lib/authority/platform-organization'
import { institutionExitMetadataPredicate } from '@/db/auth/institution-exit-guards'
import { getTenantExitRequestIn } from '@/lib/tenant-exit/service'
import {
  canonicalDeclaredObjects,
  institutionExitCursor,
  INSTITUTION_EXIT_PURPOSE,
  INSTITUTION_EXIT_BLOCKERS,
  institutionExitInput,
  institutionExitReceiptSchema,
  operationInput,
  selectedReceiptInput,
  caseObservationInput,
  type InstitutionExitActor,
  type InstitutionExitReceipt,
} from './contract'
import { sealInstitutionReceipt, verifyInstitutionReceipt } from './proof'
import {
  readOwnedSyntheticObservation,
  type OwnedSyntheticObservation,
} from './owned-deletion-protocol'
export class InstitutionExitError extends Error {
  constructor(
    readonly kind:
      | 'not_found'
      | 'scope_denied'
      | 'conflict'
      | 'integrity_unavailable'
      | 'history_bound_exceeded',
  ) {
    super('Institution exit metadata refused: ' + kind)
  }
}
const uuid = /^[a-f0-9-]{36}$/i
interface RequestRow {
  id: string
  organization_id: string
  user_id: string
  target_organization_id: string
  operation_id: string
  reason: string
  declared_objects: Array<{ kind: string; id: string }>
  phase: 'open' | 'cancelled'
  created_at: string
  updated_at: string
}
interface ReceiptRow {
  id: string
  operation_id: string
  sequence: number
  kind: string
  payload: unknown
  payload_hash: string
  actual_hash: string
  previous_hash: string | null
  proof: string
  recorded_at: string
}
function refuse(kind: ConstructorParameters<typeof InstitutionExitError>[0]): never {
  throw new InstitutionExitError(kind)
}
const requestColumns = `id::text,organization_id::text,user_id,target_organization_id::text,operation_id::text,reason,declared_objects,phase,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') created_at,to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') updated_at`
async function authority(tx: RLSTx, actor: InstitutionExitActor, target: string) {
  const allowed = (
    await drizzleExecutor(tx).query<{ allowed: boolean }>(
      `SELECT coalesce((${institutionExitMetadataPredicate('$1::uuid', '$2::text', '$3::uuid')}),false) allowed`,
      [actor.organizationId, actor.userId, target],
    )
  ).rows[0]?.allowed
  if (allowed !== true) refuse('scope_denied')
}
async function lockedRequest(tx: RLSTx, actor: InstitutionExitActor, id: string) {
  if (!uuid.test(id)) refuse('not_found')
  await lockAuthorityReadSet(drizzleExecutor(tx), {
    principalUserId: actor.userId,
    organizationId: actor.organizationId,
    resourceIds: [id],
  })
  const row = (
    await drizzleExecutor(tx).query<RequestRow>(
      `SELECT ${requestColumns} FROM public.ue_institution_exit_requests WHERE id=$1::uuid AND organization_id=$2::uuid AND user_id=$3 FOR UPDATE`,
      [id, actor.organizationId, actor.userId],
    )
  ).rows[0]
  if (!row) refuse('not_found')
  await authority(tx, actor, row.target_organization_id)
  return row
}
async function history(tx: RLSTx, actor: InstitutionExitActor, row: RequestRow) {
  const rows = (
    await drizzleExecutor(tx).query<ReceiptRow>(
      `SELECT id::text,operation_id::text,sequence,kind,payload,payload_hash,encode(sha256(convert_to(payload::text,'UTF8')),'hex') actual_hash,previous_hash,proof,to_char(recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') recorded_at FROM public.ue_institution_exit_receipts WHERE request_id=$1::uuid AND organization_id=$2::uuid AND user_id=$3 ORDER BY sequence LIMIT 1001`,
      [row.id, actor.organizationId, actor.userId],
    )
  ).rows
  if (rows.length > 1000) refuse('history_bound_exceeded')
  let previous: string | null = null
  for (const [index, receipt] of rows.entries()) {
    const body = institutionExitReceiptSchema.safeParse(receipt.payload)
    if (
      !body.success ||
      body.data.kind !== receipt.kind ||
      receipt.sequence !== index + 1 ||
      receipt.previous_hash !== previous ||
      receipt.actual_hash !== receipt.payload_hash ||
      !verifyInstitutionReceipt(
        {
          ...actor,
          requestId: row.id,
          receiptId: receipt.id,
          operationId: receipt.operation_id,
          sequence: receipt.sequence,
          previousHash: previous,
          payloadHash: receipt.payload_hash,
          recordedAt: receipt.recorded_at,
        },
        receipt.proof,
      )
    )
      refuse('integrity_unavailable')
    previous = receipt.proof
  }
  return rows
}
function view(row: RequestRow, receipts: ReceiptRow[]) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    userId: row.user_id,
    targetOrganizationId: row.target_organization_id,
    operationId: row.operation_id,
    reason: row.reason,
    declaredObjects: row.declared_objects,
    phase: row.phase,
    status: row.phase === 'cancelled' ? 'cancelled' : 'blocked',
    scopeBasis: 'requester_declared_unverified' as const,
    coverage: 'unknown' as const,
    organizationComplete: false as const,
    controllerAuthority: 'not_adopted' as const,
    retention: 'not_adopted' as const,
    holds: 'not_verified' as const,
    liveDeletion: 'disabled' as const,
    externalTransferVerified: false as const,
    blockers: INSTITUTION_EXIT_BLOCKERS,
    receipts: receipts.map((r) => ({
      id: r.id,
      operationId: r.operation_id,
      sequence: r.sequence,
      recordedAt: r.recorded_at,
      observation: r.payload,
    })),
    receiptHistory: 'verified' as const,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}
async function audit(
  tx: RLSTx,
  actor: InstitutionExitActor,
  action: string,
  type: string,
  id: string,
  operationId: string,
) {
  await persistAtomicAudit(tx, {
    ...actor,
    action,
    resourceType: type,
    resourceId: id,
    details: {
      operationId,
      scope: 'metadata_only',
      controllerAuthorityConferred: false,
      tenantDeletionEnabled: false,
    },
  })
}
export async function openInstitutionExitIn(tx: RLSTx, actor: InstitutionExitActor, raw: unknown) {
  const input = institutionExitInput.parse(raw),
    id = randomUUID(),
    declared = canonicalDeclaredObjects(input.declaredObjects)
  await lockAuthorityReadSet(drizzleExecutor(tx), {
    principalUserId: actor.userId,
    organizationId: actor.organizationId,
    resourceIds: [id],
  })
  await authority(tx, actor, input.targetOrganizationId)
  const exec = drizzleExecutor(tx),
    inserted = (
      await exec.query<{ id: string }>(
        `INSERT INTO public.ue_institution_exit_requests(id,organization_id,user_id,target_organization_id,operation_id,purpose,reason,declared_objects,phase,created_at,updated_at) VALUES($1::uuid,$2::uuid,$3,$4::uuid,$5::uuid,$6,$7,$8::jsonb,'open',transaction_timestamp(),transaction_timestamp()) ON CONFLICT(organization_id,user_id,operation_id) DO NOTHING RETURNING id::text`,
        [
          id,
          actor.organizationId,
          actor.userId,
          input.targetOrganizationId,
          input.operationId,
          INSTITUTION_EXIT_PURPOSE,
          input.reason,
          JSON.stringify(declared),
        ],
      )
    ).rows[0]
  const row = (
    await exec.query<RequestRow>(
      `SELECT ${requestColumns} FROM public.ue_institution_exit_requests WHERE organization_id=$1::uuid AND user_id=$2 AND operation_id=$3::uuid`,
      [actor.organizationId, actor.userId, input.operationId],
    )
  ).rows[0]
  if (
    !row ||
    row.target_organization_id !== input.targetOrganizationId ||
    row.reason !== input.reason ||
    JSON.stringify(canonicalDeclaredObjects(row.declared_objects)) !== JSON.stringify(declared)
  )
    refuse('conflict')
  if (inserted)
    await audit(
      tx,
      actor,
      'institution_exit.request.created',
      'ue_institution_exit_requests',
      row.id,
      input.operationId,
    )
  const result = view(row, await history(tx, actor, row))
  await authority(tx, actor, row.target_organization_id)
  return result
}
export async function readInstitutionExitIn(tx: RLSTx, actor: InstitutionExitActor, id: string) {
  const row = await lockedRequest(tx, actor, id)
  const result = view(row, await history(tx, actor, row))
  await authority(tx, actor, row.target_organization_id)
  return result
}
export async function listInstitutionExitsIn(
  tx: RLSTx,
  actor: InstitutionExitActor,
  cursor?: { at: string; id: string },
) {
  if (cursor) cursor = institutionExitCursor.parse(cursor)
  await lockAuthorityReadSet(drizzleExecutor(tx), {
    principalUserId: actor.userId,
    organizationId: actor.organizationId,
    resourceIds: [],
  })
  await authority(tx, actor, actor.organizationId)
  const rows = (
    await drizzleExecutor(tx).query<RequestRow>(
      `SELECT ${requestColumns} FROM public.ue_institution_exit_requests WHERE organization_id=$1::uuid AND user_id=$2 ${cursor ? 'AND(created_at,id)<($3::timestamptz,$4::uuid)' : ''} ORDER BY created_at DESC,id DESC LIMIT 26`,
      cursor
        ? [actor.organizationId, actor.userId, cursor.at, cursor.id]
        : [actor.organizationId, actor.userId],
    )
  ).rows
  await authority(tx, actor, actor.organizationId)
  const page = rows.slice(0, 25),
    last = page.at(-1)
  // A listing is metadata only. Empty receipt arrays must never masquerade as verified zero history.
  return {
    items: page.map((row) => ({
      ...view(row, []),
      receipts: null,
      receiptHistory: 'not_loaded' as const,
    })),
    nextCursor: rows.length > 25 && last ? { at: last.created_at, id: last.id } : null,
  }
}
async function append(
  tx: RLSTx,
  actor: InstitutionExitActor,
  row: RequestRow,
  operationId: string,
  payload: InstitutionExitReceipt,
) {
  if (row.phase !== 'open') refuse('conflict')
  const receipts = await history(tx, actor, row)
  const exec = drizzleExecutor(tx),
    parsed = institutionExitReceiptSchema.parse(payload),
    hash = (
      await exec.query<{ hash: string }>(
        `SELECT encode(sha256(convert_to($1::jsonb::text,'UTF8')),'hex') hash`,
        [JSON.stringify(parsed)],
      )
    ).rows[0].hash
  const existing = receipts.find((r) => r.operation_id === operationId)
  if (existing) {
    if (existing.payload_hash !== hash) refuse('conflict')
    await authority(tx, actor, row.target_organization_id)
    return view(row, receipts)
  }
  if (receipts.length >= 1000) refuse('history_bound_exceeded')
  const id = randomUUID(),
    at = (
      await exec.query<{ at: string }>(
        `SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') at`,
      )
    ).rows[0].at,
    previous = receipts.at(-1)?.proof ?? null,
    sequence = receipts.length + 1
  const proof = sealInstitutionReceipt({
    ...actor,
    requestId: row.id,
    receiptId: id,
    operationId,
    sequence,
    previousHash: previous,
    payloadHash: hash,
    recordedAt: at,
  })
  await exec.query(
    `INSERT INTO public.ue_institution_exit_receipts(id,organization_id,user_id,request_id,operation_id,sequence,kind,payload,payload_hash,previous_hash,proof,recorded_at) VALUES($1::uuid,$2::uuid,$3,$4::uuid,$5::uuid,$6,$7,$8::jsonb,$9,$10,$11,$12::timestamptz)`,
    [
      id,
      actor.organizationId,
      actor.userId,
      row.id,
      operationId,
      sequence,
      parsed.kind,
      JSON.stringify(parsed),
      hash,
      previous,
      proof,
      at,
    ],
  )
  await audit(
    tx,
    actor,
    'institution_exit.receipt.' + parsed.kind,
    'ue_institution_exit_receipts',
    id,
    operationId,
  )
  await authority(tx, actor, row.target_organization_id)
  return view(row, await history(tx, actor, row))
}
export async function assessInstitutionExitIn(
  tx: RLSTx,
  actor: InstitutionExitActor,
  id: string,
  raw: unknown,
) {
  const { operationId } = operationInput.parse(raw),
    row = await lockedRequest(tx, actor, id)
  return append(tx, actor, row, operationId, {
    kind: 'assessment',
    coverage: 'unknown',
    declaredObjects: row.declared_objects.length,
    blockers: [...INSTITUTION_EXIT_BLOCKERS],
    organizationComplete: false,
    deletionAllowed: false,
  })
}
export async function checkpointInstitutionExitIn(
  tx: RLSTx,
  actor: InstitutionExitActor,
  id: string,
  raw: unknown,
) {
  const { operationId } = operationInput.parse(raw),
    row = await lockedRequest(tx, actor, id),
    receipts = await history(tx, actor, row)
  const previous = receipts.find((r) => r.operation_id === operationId)
  const last = previous ? previous.sequence - 1 : receipts.length
  return append(tx, actor, row, operationId, {
    kind: 'recovery_checkpoint',
    lastVerifiedSequence: last,
    coverage: 'unknown',
    liveDeletion: 'disabled',
  })
}
export async function recordSelectedCaseReceiptIn(
  tx: RLSTx,
  actor: InstitutionExitActor,
  id: string,
  raw: unknown,
) {
  const { operationId, selectedCaseRequestId } = selectedReceiptInput.parse(raw),
    row = await lockedRequest(tx, actor, id)
  if (
    actor.organizationId === PLATFORM_ORGANIZATION_ID ||
    row.target_organization_id !== actor.organizationId
  )
    refuse('scope_denied')
  // This is a prior own receipt projection in the actual customer session, never a content read or org switch.
  const prior = await getTenantExitRequestIn(tx, actor, selectedCaseRequestId)
  if (
    prior.status !== 'transfer_recorded' ||
    !prior.transfer ||
    !prior.artifact ||
    prior.artifact.state !== 'stored_verified'
  )
    refuse('conflict')
  return append(tx, actor, row, operationId, {
    kind: 'prior_selected_case_self_receipt',
    sourceRequestId: selectedCaseRequestId,
    artifactId: prior.artifact.id,
    sha256: prior.transfer.sha256,
    bytes: prior.transfer.bytes,
    acknowledgedAt: prior.transfer.acknowledgedAt,
    organizationComplete: false,
    externalTransferVerified: false,
    currentContentAuthority: 'not_conferred',
  })
}
type CaseObservation = Extract<InstitutionExitReceipt, { kind: 'case_authority_observation' }>
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
async function observeCase(
  tx: RLSTx,
  actor: InstitutionExitActor,
  kind: 'primary_case' | 'formal_grievance',
  id: string,
): Promise<CaseObservation> {
  const exec = drizzleExecutor(tx),
    checkedAt = (
      await exec.query<{ at: string }>(
        `SELECT to_char(date_trunc('milliseconds',clock_timestamp()) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') at`,
      )
    ).rows[0].at
  const unavailable: CaseObservation = {
    kind: 'case_authority_observation',
    caseKind: kind,
    caseId: id,
    authority: 'not_available',
    checkedAt,
    sourceBindingSha256: null,
    sourceVersionSha256: null,
    decisionSha256: null,
    contentExported: false,
    attachmentCoverage: 'not_evaluated',
    currentContentAuthority: 'must_recheck',
    organizationComplete: false,
  }
  const decisions = []
  for (const action of [
    'case:read',
    'case:read_internal',
    'case:export_sealed_evidence',
  ] as const) {
    const decision = await decideCase(
      tx,
      { ...actor, caseId: id, action },
      { ...kernelDeps, now: () => new Date(checkedAt) },
    )
    // Denied, missing, foreign and unverifiable references share one result.
    // This never certifies absence or complete inventory; a SQL outage still
    // aborts this transaction and cannot be converted into a saved receipt.
    if (decision.effect !== 'allow') return unavailable
    decisions.push(decision)
  }
  let parent
  try {
    parent = await loadProcedureParentIn(
      tx,
      actor.organizationId,
      id,
      kind === 'primary_case' ? 'claim' : 'grievance',
    )
  } catch (error) {
    if (
      error instanceof ApiError &&
      (error.code === ErrorCode.NOT_FOUND || error.code === ErrorCode.CONFLICT)
    )
      return unavailable
    throw error
  }
  if (kind === 'primary_case' && parent.governedFormalMirror) return unavailable
  const table = kind === 'primary_case' ? 'claims' : 'grievances',
    column = kind === 'primary_case' ? 'claim_id' : 'id'
  const rows = (
    await exec.query<{ version: string }>(
      `SELECT xmin::text version FROM public.${table} WHERE organization_id=$1::uuid AND ${column}=$2::uuid AND id=$3::uuid`,
      [actor.organizationId, id, parent.internalId],
    )
  ).rows
  if (rows.length !== 1) refuse('conflict')
  const binding = {
    organizationId: actor.organizationId,
    kind,
    publicId: id,
    internalId: parent.internalId,
  }
  return {
    ...unavailable,
    authority: 'present_at_checked_instant',
    sourceBindingSha256: sha(binding),
    sourceVersionSha256: sha({ ...binding, version: rows[0].version }),
    decisionSha256: sha(decisions),
  }
}
/** A metadata observation, never content admission, export completeness or a future authority token. */
export async function observeInstitutionExitCaseIn(
  tx: RLSTx,
  actor: InstitutionExitActor,
  id: string,
  raw: unknown,
) {
  const input = caseObservationInput.parse(raw)
  if (actor.organizationId === PLATFORM_ORGANIZATION_ID) refuse('scope_denied')
  const preliminary = (
    await drizzleExecutor(tx).query<RequestRow>(
      `SELECT ${requestColumns} FROM public.ue_institution_exit_requests WHERE id=$1::uuid AND organization_id=$2::uuid AND user_id=$3`,
      [id, actor.organizationId, actor.userId],
    )
  ).rows[0]
  if (!preliminary) refuse('not_found')
  if (
    preliminary.target_organization_id !== actor.organizationId ||
    !preliminary.declared_objects.some((ref) => ref.kind === input.kind && ref.id === input.id)
  )
    refuse('scope_denied')
  // Census only current actor/delegator identities before taking ANY case/request resource lock.
  // This follows the same existing read-set order as selected-case export and its writers.
  const exec = drizzleExecutor(tx),
    delegators = async () =>
      (
        await exec.query<{ id: string }>(
          `SELECT DISTINCT delegator_user_id id FROM public.ue_authority_delegations WHERE organization_id=$1::uuid AND delegate_user_id=$2 AND status='active' AND revoked_at IS NULL`,
          [actor.organizationId, actor.userId],
        )
      ).rows.map((row) => row.id)
  const principals = await delegators(),
    delegation =
      (
        await exec.query<{ id: string | null }>(
          "SELECT NULLIF(current_setting('app.authority_delegation_id',true),'') id",
        )
      ).rows[0]?.id ?? null
  await lockAuthorityReadSet(exec, {
    principalUserId: actor.userId,
    organizationId: actor.organizationId,
    resourceIds: [id, input.id],
    relatedPrincipalIds: principals,
    delegationId: delegation,
  })
  if ((await delegators()).some((principal) => !principals.includes(principal))) refuse('conflict')
  const row = await lockedRequest(tx, actor, id)
  if (
    actor.organizationId === PLATFORM_ORGANIZATION_ID ||
    row.target_organization_id !== actor.organizationId
  )
    refuse('scope_denied')
  if (!row.declared_objects.some((ref) => ref.kind === input.kind && ref.id === input.id))
    refuse('scope_denied')
  const previous = (await history(tx, actor, row)).find(
    (receipt) => receipt.operation_id === input.operationId,
  )
  if (previous) {
    const parsed = institutionExitReceiptSchema.parse(previous.payload)
    if (
      parsed.kind !== 'case_authority_observation' ||
      parsed.caseKind !== input.kind ||
      parsed.caseId !== input.id
    )
      refuse('conflict')
    const result = view(row, await history(tx, actor, row))
    await authority(tx, actor, row.target_organization_id)
    return result
  }
  const observation = await observeCase(tx, actor, input.kind, input.id)
  const result = await append(tx, actor, row, input.operationId, observation)
  // Fresh wall-clock decisions and exact source version immediately precede return.
  // If standing/source changed, the coupled receipt+audit transaction rolls back.
  const final = await observeCase(tx, actor, input.kind, input.id)
  if (
    final.authority !== observation.authority ||
    final.sourceBindingSha256 !== observation.sourceBindingSha256 ||
    final.sourceVersionSha256 !== observation.sourceVersionSha256
  )
    refuse('conflict')
  return result
}
/** No HTTP/UI endpoint accepts these objects. Only the owned synthetic fixture can mint an observation. */
export async function recordOwnedDeletionObservationIn(
  tx: RLSTx,
  actor: InstitutionExitActor,
  id: string,
  observation: OwnedSyntheticObservation,
) {
  const row = await lockedRequest(tx, actor, id),
    payload = readOwnedSyntheticObservation(observation, { ...actor, requestId: id })
  return append(tx, actor, row, payload.operationId, payload)
}
export async function cancelInstitutionExitIn(tx: RLSTx, actor: InstitutionExitActor, id: string) {
  const row = await lockedRequest(tx, actor, id)
  await history(tx, actor, row)
  if (row.phase === 'cancelled') return view(row, await history(tx, actor, row))
  await drizzleExecutor(tx).query(
    `UPDATE public.ue_institution_exit_requests SET phase='cancelled' WHERE id=$1::uuid AND organization_id=$2::uuid AND user_id=$3`,
    [id, actor.organizationId, actor.userId],
  )
  await audit(
    tx,
    actor,
    'institution_exit.request.cancelled',
    'ue_institution_exit_requests',
    id,
    row.operation_id,
  )
  return readInstitutionExitIn(tx, actor, id)
}
