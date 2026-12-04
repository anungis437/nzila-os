import { createHash, randomUUID } from 'node:crypto'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { drizzleExecutor, decideCase } from '@/lib/authority/store/route-adapter'
import { lockAuthorityReadSet } from '@/lib/authority/store/read-lock'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { readExitCaseProjectionsIn } from './case-projection'
import { verifyExitPayload } from './payload-verification'
import {
  exitDownloadToken,
  verifyExitDownloadToken,
  downloadTokenSha256,
  sealExitReceipt,
  verifyExitReceipt,
} from './receipt-proof'
import { buildEvidencePackage } from '@/lib/evidence-export'
import { DEFAULT_DOCUMENT_CLASS_POLICY } from '@/lib/authority/document-class'
import {
  decideRestrictedClassRelease,
  sessionClassAuthority,
  type ClassWithholdingRecord,
} from '@/lib/documents/restricted-class-withholding'
import {
  canonicalExitCases,
  TENANT_EXIT_BOUNDARIES,
  TENANT_EXIT_PURPOSE,
  tenantExitRequestSchema,
  tenantExitTransferSchema,
  type TenantExitActor,
  type TenantExitRequestInput,
  type TenantExitInventoryEntry,
} from './contract'
import { openExitArtifact, sealExitArtifact, type ExitArtifactEnvelope } from './artifact-envelope'
export class TenantExitError extends Error {
  constructor(
    readonly kind:
      'not_found' | 'conflict' | 'authority_changed' | 'artifact_unavailable' | 'download_required',
  ) {
    super('Tenant exit operation refused: ' + kind)
  }
}
interface RequestRow {
  id: string
  organization_id: string
  user_id: string
  operation_id: string
  purpose: string
  reason: string
  selected_cases: Array<{ kind: 'claim'; id: string }>
  status: string
  revision: number
  institution_disposition: string
  block_reason: string | null
  artifact_id: string | null
  created_at: string
  updated_at: string
}
interface ArtifactRow {
  id: string
  request_id: string
  envelope_version: number
  nonce: string
  tag: string
  ciphertext: Buffer
  plaintext_sha256: string
  plaintext_bytes: number
  included_case_ids: string[]
  inventory: TenantExitInventoryEntry[]
}
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
function fail(kind: ConstructorParameters<typeof TenantExitError>[0]): never {
  throw new TenantExitError(kind)
}
const requestColumns = `id::text,organization_id::text,user_id,operation_id::text,purpose,reason,selected_cases,status,revision,institution_disposition,block_reason,artifact_id::text,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
 to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at`
async function ownedRequest(tx: RLSTx, actor: TenantExitActor, id: string, locked = false) {
  if (!uuid.test(id)) return null
  return (
    (
      await drizzleExecutor(tx).query<RequestRow>(
        `SELECT ${requestColumns} FROM public.ue_tenant_exit_requests
 WHERE organization_id=$1::uuid AND user_id=$2 AND id=$3::uuid${locked ? ' FOR UPDATE' : ''}`,
        [actor.organizationId, actor.userId, id],
      )
    ).rows[0] ?? null
  )
}
function summary(
  row: RequestRow,
  receipt: import('./receipt-proof').ExitReceiptProof | null = null,
) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    userId: row.user_id,
    operationId: row.operation_id,
    reason: row.reason,
    cases: row.selected_cases,
    status: row.status === 'partial_ready' && receipt ? 'transfer_recorded' : row.status,
    revision: row.revision,
    boundaries: TENANT_EXIT_BOUNDARIES,
    institutionDisposition: row.institution_disposition,
    blockReason: row.block_reason,
    artifactId: row.artifact_id,
    transfer: receipt
      ? { sha256: receipt.sha256, bytes: receipt.bytes, acknowledgedAt: receipt.acknowledgedAt }
      : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}
async function audit(
  tx: RLSTx,
  actor: TenantExitActor,
  action: string,
  id: string,
  resourceType: string,
  details: Record<string, unknown>,
) {
  await persistAtomicAudit(tx, {
    organizationId: actor.organizationId,
    userId: actor.userId,
    action,
    resourceType,
    resourceId: id,
    details,
  })
}
/** All delegation principals precede the complete case/request resource set; a changed census is a retry. */
async function lockExitReadSet(tx: RLSTx, actor: TenantExitActor, row: RequestRow) {
  const exec = drizzleExecutor(tx),
    census = async () =>
      (
        await exec.query<{ id: string }>(
          `SELECT DISTINCT delegator_user_id AS id FROM public.ue_authority_delegations
 WHERE organization_id=$1::uuid AND delegate_user_id=$2 AND status='active' AND revoked_at IS NULL`,
          [actor.organizationId, actor.userId],
        )
      ).rows.map((x) => x.id)
  const principals = await census(),
    delegation =
      (
        await exec.query<{ id: string | null }>(
          "SELECT NULLIF(current_setting('app.authority_delegation_id',true),'') AS id",
        )
      ).rows[0]?.id ?? null
  await lockAuthorityReadSet(exec, {
    principalUserId: actor.userId,
    organizationId: actor.organizationId,
    resourceIds: [row.id, ...row.selected_cases.map((x) => x.id)],
    relatedPrincipalIds: principals,
    delegationId: delegation,
  })
  if ((await census()).some((id) => !principals.includes(id))) fail('authority_changed')
}
async function ensureExport(tx: RLSTx, actor: TenantExitActor, caseId: string) {
  return (
    (await decideCase(tx, { ...actor, caseId, action: 'case:export_sealed_evidence' })).effect ===
      'allow' &&
    (await decideCase(tx, { ...actor, caseId, action: 'case:read_internal' })).effect === 'allow'
  )
}
async function loadArtifact(tx: RLSTx, actor: TenantExitActor, request: RequestRow) {
  if (!request.artifact_id) return null
  return (
    (
      await drizzleExecutor(tx).query<ArtifactRow>(
        `SELECT id::text,request_id::text,envelope_version,nonce,tag,ciphertext,plaintext_sha256,plaintext_bytes,included_case_ids,inventory
 FROM public.ue_tenant_exit_artifacts WHERE organization_id=$1::uuid AND user_id=$2 AND request_id=$3::uuid AND id=$4::uuid`,
        [actor.organizationId, actor.userId, request.id, request.artifact_id],
      )
    ).rows[0] ?? null
  )
}
export async function createTenantExitRequestIn(
  tx: RLSTx,
  actor: TenantExitActor,
  raw: TenantExitRequestInput,
) {
  const input = tenantExitRequestSchema.parse(raw),
    cases = canonicalExitCases(input),
    exec = drizzleExecutor(tx),
    id = randomUUID()
  const inserted = (
    await exec.query<{ id: string }>(
      `INSERT INTO public.ue_tenant_exit_requests
 (id,organization_id,user_id,operation_id,purpose,reason,selected_cases,status,revision,institution_disposition,created_at,updated_at)
 VALUES($1::uuid,$2::uuid,$3,$4::uuid,$5,$6,$7::jsonb,'requested',0,'blocked_missing_adopted_controller_retention_holds',transaction_timestamp(),transaction_timestamp())
 ON CONFLICT(organization_id,user_id,operation_id) DO NOTHING RETURNING id::text`,
      [
        id,
        actor.organizationId,
        actor.userId,
        input.operationId,
        TENANT_EXIT_PURPOSE,
        input.reason,
        JSON.stringify(cases),
      ],
    )
  ).rows[0]
  const row = (
    await exec.query<RequestRow>(
      `SELECT ${requestColumns} FROM public.ue_tenant_exit_requests WHERE organization_id=$1::uuid AND user_id=$2 AND operation_id=$3::uuid`,
      [actor.organizationId, actor.userId, input.operationId],
    )
  ).rows[0]
  if (
    !row ||
    row.reason !== input.reason ||
    JSON.stringify(canonicalExitCases({ ...input, cases: row.selected_cases })) !==
      JSON.stringify(cases)
  )
    fail('conflict')
  if (inserted)
    await audit(tx, actor, 'tenant_exit.request.created', row.id, 'ue_tenant_exit_requests', {
      requestId: row.id,
      operationId: row.operation_id,
      caseIds: cases.map((x) => x.id),
      boundaries: TENANT_EXIT_BOUNDARIES,
    })
  return getTenantExitRequestIn(tx, actor, row.id)
}
async function signedReceipt(
  tx: RLSTx,
  actor: TenantExitActor,
  row: RequestRow,
  artifact: ArtifactRow,
) {
  const rows = (
    await drizzleExecutor(tx).query<{ proof: unknown }>(
      `SELECT details->'receiptProof' AS proof FROM public.audit_logs WHERE organization_id=$1::uuid AND user_id=$2 AND resource_id=$3 AND resource_type='ue_tenant_exit_requests' AND action='tenant_exit.request.transfer_recorded' ORDER BY created_at,id LIMIT 3`,
      [actor.organizationId, actor.userId, row.id],
    )
  ).rows
  if (rows.length > 1) fail('artifact_unavailable')
  if (!rows.length) return null
  const proof = rows[0].proof as import('./receipt-proof').ExitReceiptProof
  if (
    !verifyExitReceipt(proof, {
      ...actor,
      requestId: row.id,
      artifactId: artifact.id,
      sha256: artifact.plaintext_sha256,
      bytes: artifact.plaintext_bytes,
      acknowledgedAt: proof?.acknowledgedAt,
    })
  )
    fail('artifact_unavailable')
  return proof
}
export async function getTenantExitRequestIn(tx: RLSTx, actor: TenantExitActor, id: string) {
  const row = await ownedRequest(tx, actor, id)
  if (!row) fail('not_found')
  const artifact = await loadArtifact(tx, actor, row)
  if (!artifact) return { ...summary(row), artifact: null }
  try {
    const bytes = openExitArtifact(
      {
        version: artifact.envelope_version as 1,
        nonce: artifact.nonce,
        tag: artifact.tag,
        ciphertext: Buffer.from(artifact.ciphertext),
        sha256: artifact.plaintext_sha256,
        bytes: artifact.plaintext_bytes,
      },
      { ...actor, requestId: id, artifactId: artifact.id },
    )
    verifyExitPayload(
      bytes,
      { ...actor, requestId: id, artifactId: artifact.id },
      artifact.included_case_ids,
    )
  } catch {
    return {
      ...summary(row),
      status: 'blocked',
      blockReason: 'artifact_verification_failed',
      artifact: { state: 'unavailable' as const },
    }
  }
  let receipt: Awaited<ReturnType<typeof signedReceipt>>
  try {
    receipt = await signedReceipt(tx, actor, row, artifact)
  } catch {
    return {
      ...summary(row),
      status: 'blocked',
      blockReason: 'receipt_verification_failed',
      artifact: { state: 'unavailable' as const },
    }
  }
  return {
    ...summary(row, receipt),
    artifact: {
      state: 'stored_verified' as const,
      id: artifact.id,
      sha256: artifact.plaintext_sha256,
      bytes: artifact.plaintext_bytes,
      inventory: artifact.inventory,
      downloadRequiresCurrentCaseAuthority: true,
    },
  }
}
export async function listTenantExitRequestsIn(
  tx: RLSTx,
  actor: TenantExitActor,
  cursor?: { createdAt: string; id: string },
) {
  if (
    cursor &&
    (!uuid.test(cursor.id) ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(cursor.createdAt))
  )
    fail('conflict')
  const rows = (
    await drizzleExecutor(tx).query<RequestRow>(
      `SELECT ${requestColumns} FROM public.ue_tenant_exit_requests WHERE organization_id=$1::uuid AND user_id=$2
 ${cursor ? 'AND (created_at,id)<($3::timestamptz,$4::uuid)' : ''} ORDER BY created_at DESC,id DESC LIMIT 26`,
      cursor
        ? [actor.organizationId, actor.userId, cursor.createdAt, cursor.id]
        : [actor.organizationId, actor.userId],
    )
  ).rows
  const page = rows.slice(0, 25),
    last = page.at(-1)
  const items = []
  for (const row of page) items.push(await getTenantExitRequestIn(tx, actor, row.id))
  return {
    items,
    nextCursor: rows.length > 25 && last ? { createdAt: last.created_at, id: last.id } : null,
    boundaries: TENANT_EXIT_BOUNDARIES,
  }
}
export async function prepareTenantExitArtifactIn(tx: RLSTx, actor: TenantExitActor, id: string) {
  const preliminary = await ownedRequest(tx, actor, id)
  if (!preliminary) fail('not_found')
  await lockExitReadSet(tx, actor, preliminary)
  const row = await ownedRequest(tx, actor, id, true)
  if (!row) fail('not_found')
  if (row.artifact_id) return getTenantExitRequestIn(tx, actor, id)
  if (row.status !== 'requested') fail('conflict')
  const inventory: TenantExitInventoryEntry[] = [],
    packages = [],
    allowed: string[] = []
  for (const selected of row.selected_cases) {
    if (await ensureExport(tx, actor, selected.id)) {
      allowed.push(selected.id)
      inventory.push({ ...selected, disposition: 'included' })
    } else inventory.push({ ...selected, disposition: 'not_available_for_export' })
  }
  const captured: Awaited<ReturnType<typeof readExitCaseProjectionsIn>> = allowed.length
    ? await readExitCaseProjectionsIn(tx, actor.organizationId, allowed)
    : { cases: new Map(), sourceCapture: null }
  for (const selected of inventory.filter((x) => x.disposition === 'included')) {
    const projection = captured.cases.get(selected.id)
    if (!projection) fail('authority_changed')
    const { documentClassFacts, ...records } = projection
    // Linked documents travel only as references the requester holds class authority for; the rest are recorded
    // as withheld by id, class, reason and required authority. No document title, name, location or byte leaves.
    const classWithholding: ClassWithholdingRecord = {
      documentClassPolicy: {
        version: DEFAULT_DOCUMENT_CLASS_POLICY.version,
        approvedBy: DEFAULT_DOCUMENT_CLASS_POLICY.approvedBy,
      },
      included: [],
      withheld: [],
    }
    const mayRead = sessionClassAuthority(tx, actor, selected.id)
    for (const fact of documentClassFacts) {
      const decision = await decideRestrictedClassRelease(
        {
          id: fact.id,
          submittedBy: fact.uploadedBy,
          privacyLabel: fact.privacyLabel,
          containsLegalPrivilege: fact.containsLegalPrivilege === true,
          thirdPartySensitive: fact.thirdPartySensitive === true,
          admitted: true,
        },
        actor.userId,
        mayRead,
      )
      if (decision.released)
        classWithholding.included.push({ documentId: decision.documentId, class: decision.class })
      else classWithholding.withheld.push(decision.withheld)
    }
    packages.push(
      buildEvidencePackage({
        exportedBy: actor.userId,
        caseId: selected.id,
        organizationId: actor.organizationId,
        ...records,
        classWithholding,
      }),
    )
  }
  if (!packages.length) {
    await drizzleExecutor(tx).query(
      `UPDATE public.ue_tenant_exit_requests SET status='blocked',block_reason='no_selected_case_export_authority',revision=revision+1 WHERE id=$1::uuid AND organization_id=$2::uuid AND user_id=$3`,
      [id, actor.organizationId, actor.userId],
    )
    await audit(tx, actor, 'tenant_exit.request.blocked', id, 'ue_tenant_exit_requests', {
      requestId: id,
      reason: 'no_selected_case_export_authority',
    })
    return getTenantExitRequestIn(tx, actor, id)
  }
  const artifactId = randomUUID(),
    payload = Buffer.from(
      JSON.stringify({
        purpose: TENANT_EXIT_PURPOSE,
        version: 1,
        requestId: id,
        artifactId,
        organizationId: actor.organizationId,
        exportedBy: actor.userId,
        boundaries: TENANT_EXIT_BOUNDARIES,
        sourceCapture: captured.sourceCapture,
        inventory,
        caseEvidence: packages,
      }),
    ),
    envelope = sealExitArtifact(payload, { ...actor, requestId: id, artifactId }),
    included = inventory.filter((x) => x.disposition === 'included').map((x) => x.id)
  verifyExitPayload(payload, { ...actor, requestId: id, artifactId }, included)
  for (const caseId of included)
    if (!(await ensureExport(tx, actor, caseId))) fail('authority_changed')
  await drizzleExecutor(tx).query(
    `INSERT INTO public.ue_tenant_exit_artifacts
 (id,organization_id,user_id,request_id,envelope_version,purpose,included_case_ids,inventory,ciphertext,nonce,tag,plaintext_sha256,plaintext_bytes,created_at)
 VALUES($1::uuid,$2::uuid,$3,$4::uuid,1,$5,$6::uuid[],$7::jsonb,decode($8,'hex'),$9,$10,$11,$12,transaction_timestamp())`,
    [
      artifactId,
      actor.organizationId,
      actor.userId,
      id,
      TENANT_EXIT_PURPOSE,
      included,
      JSON.stringify(inventory),
      envelope.ciphertext.toString('hex'),
      envelope.nonce,
      envelope.tag,
      envelope.sha256,
      envelope.bytes,
    ],
  )
  await audit(tx, actor, 'tenant_exit.artifact.prepared', artifactId, 'ue_tenant_exit_artifacts', {
    requestId: id,
    sha256: envelope.sha256,
    bytes: envelope.bytes,
    includedCaseIds: included,
    boundaries: TENANT_EXIT_BOUNDARIES,
  })
  await drizzleExecutor(tx).query(
    `UPDATE public.ue_tenant_exit_requests SET status='partial_ready',artifact_id=$1::uuid,revision=revision+1 WHERE id=$2::uuid AND organization_id=$3::uuid AND user_id=$4`,
    [artifactId, id, actor.organizationId, actor.userId],
  )
  await audit(tx, actor, 'tenant_exit.request.partial_ready', id, 'ue_tenant_exit_requests', {
    requestId: id,
    artifactId,
    sha256: envelope.sha256,
    boundaries: TENANT_EXIT_BOUNDARIES,
  })
  return getTenantExitRequestIn(tx, actor, id)
}
async function authorizedArtifact(tx: RLSTx, actor: TenantExitActor, id: string) {
  const row = await ownedRequest(tx, actor, id)
  if (!row) fail('not_found')
  await lockExitReadSet(tx, actor, row)
  const current = await ownedRequest(tx, actor, id, true)
  if (!current || current.status !== 'partial_ready') fail('artifact_unavailable')
  const artifact = await loadArtifact(tx, actor, current)
  if (!artifact) fail('artifact_unavailable')
  for (const caseId of artifact.included_case_ids)
    if (!(await ensureExport(tx, actor, caseId))) fail('authority_changed')
  let bytes: Buffer
  try {
    bytes = openExitArtifact(
      {
        version: artifact.envelope_version as 1,
        nonce: artifact.nonce,
        tag: artifact.tag,
        ciphertext: Buffer.from(artifact.ciphertext),
        sha256: artifact.plaintext_sha256,
        bytes: artifact.plaintext_bytes,
      } satisfies ExitArtifactEnvelope,
      { ...actor, requestId: id, artifactId: artifact.id },
    )
  } catch {
    fail('artifact_unavailable')
  }
  try {
    verifyExitPayload(
      bytes,
      { ...actor, requestId: id, artifactId: artifact.id },
      artifact.included_case_ids,
    )
  } catch {
    fail('artifact_unavailable')
  }
  for (const caseId of artifact.included_case_ids)
    if (!(await ensureExport(tx, actor, caseId))) fail('authority_changed')
  return { row: current, artifact, bytes }
}
export async function downloadTenantExitArtifactIn(tx: RLSTx, actor: TenantExitActor, id: string) {
  const value = await authorizedArtifact(tx, actor, id),
    downloadToken = exitDownloadToken(
      { ...actor, requestId: id, artifactId: value.artifact.id },
      { sha256: value.artifact.plaintext_sha256, bytes: value.artifact.plaintext_bytes },
    )
  await audit(
    tx,
    actor,
    'tenant_exit.artifact.downloaded',
    value.artifact.id,
    'ue_tenant_exit_artifacts',
    {
      requestId: id,
      sha256: value.artifact.plaintext_sha256,
      bytes: value.artifact.plaintext_bytes,
      downloadTokenSha256: downloadTokenSha256(downloadToken),
      caseIds: value.artifact.included_case_ids,
      boundaries: TENANT_EXIT_BOUNDARIES,
    },
  )
  return {
    bytes: value.bytes,
    artifactId: value.artifact.id,
    sha256: value.artifact.plaintext_sha256,
    requestId: id,
    downloadToken,
  }
}
export async function acknowledgeTenantExitTransferIn(
  tx: RLSTx,
  actor: TenantExitActor,
  id: string,
  raw: unknown,
) {
  const input = tenantExitTransferSchema.parse(raw),
    value = await authorizedArtifact(tx, actor, id),
    exec = drizzleExecutor(tx)
  if (
    !verifyExitDownloadToken(
      input.downloadToken,
      { ...actor, requestId: id, artifactId: value.artifact.id },
      { sha256: value.artifact.plaintext_sha256, bytes: value.artifact.plaintext_bytes },
    )
  )
    fail('download_required')
  if (
    input.artifactId !== value.artifact.id ||
    input.sha256 !== value.artifact.plaintext_sha256 ||
    input.bytes !== value.artifact.plaintext_bytes ||
    createHash('sha256').update(value.bytes).digest('hex') !== input.sha256
  )
    fail('conflict')
  if (await signedReceipt(tx, actor, value.row, value.artifact))
    return getTenantExitRequestIn(tx, actor, id)
  const prior = (
    await exec.query<{ id: string }>(
      `SELECT id::text FROM public.audit_logs WHERE organization_id=$1::uuid AND user_id=$2 AND resource_id=$3 AND action='tenant_exit.artifact.downloaded'
 AND details->>'requestId'=$4 AND details->>'sha256'=$5 AND details->>'downloadTokenSha256'=$6 LIMIT 1`,
      [
        actor.organizationId,
        actor.userId,
        input.artifactId,
        id,
        input.sha256,
        downloadTokenSha256(input.downloadToken),
      ],
    )
  ).rows[0]
  if (!prior) fail('download_required')
  const acknowledgedAt = (
    await exec.query<{ at: string }>(
      `SELECT to_char(transaction_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at`,
    )
  ).rows[0].at
  const proof = sealExitReceipt({
    purpose: 'ue_tenant_exit_self_receipt_v1',
    version: 1,
    ...actor,
    requestId: id,
    artifactId: input.artifactId,
    sha256: input.sha256,
    bytes: input.bytes,
    acknowledgedAt,
    downloadAuditId: prior.id,
    downloadTokenSha256: downloadTokenSha256(input.downloadToken),
  })
  await audit(tx, actor, 'tenant_exit.request.transfer_recorded', id, 'ue_tenant_exit_requests', {
    requestId: id,
    artifactId: input.artifactId,
    sha256: input.sha256,
    bytes: input.bytes,
    downloadAuditId: prior.id,
    recipientUserId: actor.userId,
    scope: 'self_download_acknowledgement',
    receiptProof: proof,
    boundaries: TENANT_EXIT_BOUNDARIES,
  })
  return getTenantExitRequestIn(tx, actor, id)
}
export async function cancelTenantExitRequestIn(tx: RLSTx, actor: TenantExitActor, id: string) {
  const row = await ownedRequest(tx, actor, id)
  if (!row) fail('not_found')
  await lockExitReadSet(tx, actor, row)
  const locked = await ownedRequest(tx, actor, id, true)
  if (!locked) fail('not_found')
  if (locked.status === 'cancelled') return summary(locked)
  if (!['requested', 'partial_ready'].includes(locked.status)) fail('conflict')
  await drizzleExecutor(tx).query(
    `UPDATE public.ue_tenant_exit_requests SET status='cancelled',revision=revision+1 WHERE organization_id=$1::uuid AND user_id=$2 AND id=$3::uuid`,
    [actor.organizationId, actor.userId, id],
  )
  await audit(tx, actor, 'tenant_exit.request.cancelled', id, 'ue_tenant_exit_requests', {
    requestId: id,
  })
  return getTenantExitRequestIn(tx, actor, id)
}
