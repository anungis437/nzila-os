/** Governed publication of a recorded agreement source from an already admitted canonical document version.
 * Source identity/hash/key/version come from accepted intake records; bytes are bounded, hashed and rescanned before
 * a short transaction rechecks authority, classification and identity, then couples the CBA/link/audit writes. */
import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { ApiError, ErrorCode } from '@/lib/api/errors'
import { liveMembershipRoleIn } from '@/lib/authority/store/live-membership-role'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { getRoleLevel, TENANT_LOCAL_ROLES, UserRole } from '@/lib/auth/roles'
import { withRLSContext, type RLSTx } from '@/lib/db/with-rls-context'
import { blobIntakeStorage } from '@/lib/documents/intake-storage'
import { INTAKE_MAX_BYTES } from '@/lib/documents/intake-lifecycle'
import { scanBufferWithClamAV, type MalwareScanResult } from '@/lib/security/clamav'
import { isDocumentVisibleByPolicy } from './document-governance-service'
import { hasDocumentContextAccess } from './document-member-scope'

const hash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex')
export { AgreementSourceRecordSchema } from '@/lib/documents/agreement-source-contract'
import {
  AgreementSourceRecordSchema,
  AgreementSourceViewSchema,
  AgreementSourceWriteViewSchema,
  type AgreementSourceRecord,
  type AgreementSourceView,
  type AgreementSourceWriteView,
} from '@/lib/documents/agreement-source-contract'
import { verifyAdmittedAgreementSourceIn } from '@/lib/documents/agreement-target'
export type AgreementSourceActor = { organizationId: string; userId: string }
export const AttachAgreementSourceSchema = z
  .object({
    documentId: z.string().uuid(),
    versionId: z.string().uuid(),
    expectedCbaVersion: z.number().int().positive(),
  })
  .strict()
export type AttachAgreementSourceInput = z.infer<typeof AttachAgreementSourceSchema>
interface AgreementRow {
  id: string
  version: number
  document_hash: string | null
  updated_at: Date | string
  source: unknown
}
interface VersionRow {
  document_id: string
  version_id: string
  version_no: number
  privacy_label: string
  uploaded_by: string
  storage_key: string
  content_hash: string
  intake_id: string
  size_bytes: number | string
  mime_type: string
  matter_type: string | null
  matter_id: string | null
}
interface LinkRow {
  linked_entity_type: string
  linked_entity_id: string
}
async function rows<T>(tx: RLSTx, query: ReturnType<typeof sql>): Promise<T[]> {
  const result = (await tx.execute(query)) as unknown
  return Array.isArray(result) ? (result as T[]) : ((result as { rows?: T[] })?.rows ?? [])
}
async function agreementIn(tx: RLSTx, organizationId: string, agreementId: string, lock = false) {
  const [agreement] = await rows<AgreementRow>(
    tx,
    sql`SELECT id::text, version, document_hash, updated_at, structured_data->'proceduralSource' AS source
    FROM collective_agreements WHERE id = ${agreementId}::uuid AND organization_id = ${organizationId}::uuid ${lock ? sql`FOR UPDATE` : sql``}`,
  )
  if (!agreement) throw ApiError.notFound('Agreement')
  return agreement
}

/** Existing CBA administration eligibility, reloaded from the actor's live membership. Platform/affiliate titles confer no tenant capacity. */
export async function requireAgreementSourceAdministratorIn(
  tx: RLSTx,
  actor: AgreementSourceActor,
  agreementId: string,
) {
  const role = await liveMembershipRoleIn(tx, actor.organizationId, actor.userId)
  if (
    !role ||
    !(TENANT_LOCAL_ROLES as readonly string[]).includes(role) ||
    getRoleLevel(role as UserRole) < getRoleLevel(UserRole.STEWARD)
  )
    throw ApiError.forbidden('Active agreement administration capacity required.')
  return agreementIn(tx, actor.organizationId, agreementId, true)
}

async function referenceIn(
  tx: RLSTx,
  actor: AgreementSourceActor,
  agreementId: string,
  input: AttachAgreementSourceInput,
  lockDocument = false,
) {
  const agreement = await requireAgreementSourceAdministratorIn(tx, actor, agreementId)
  const [version] = await rows<VersionRow>(
    tx,
    sql`SELECT d.id::text AS document_id, d.privacy_label, d.uploaded_by,
    v.id::text AS version_id, v.version_no, v.storage_key, v.content_hash, i.id::text AS intake_id, i.size_bytes, i.mime_type, i.matter_type, i.matter_id::text
    FROM documents d JOIN document_versions v ON v.document_id = d.id AND v.organization_id = d.organization_id
    JOIN document_intakes i ON i.accepted_document_id = d.id AND i.accepted_version_id = v.id AND i.organization_id = d.organization_id
      AND i.storage_key = v.storage_key AND i.content_hash = v.content_hash AND i.status = 'accepted' AND i.object_state = 'attached'
      AND (i.operation = 'create_document' OR (i.operation = 'append_version' AND i.target_document_id = d.id))
    WHERE d.id = ${input.documentId}::uuid AND v.id = ${input.versionId}::uuid AND d.organization_id = ${actor.organizationId}::uuid
      AND d.deleted_at IS NULL AND d.status = 'active' ${lockDocument ? sql`FOR UPDATE OF d` : sql``}`,
  )
  if (!version) throw ApiError.notFound('Accepted agreement document version')
  const links = await rows<LinkRow>(
    tx,
    sql`SELECT linked_entity_type, linked_entity_id::text FROM document_links
    WHERE document_id = ${version.document_id}::uuid AND organization_id = ${actor.organizationId}::uuid ORDER BY linked_entity_type, linked_entity_id`,
  )
  const allAgreementLinks = links.every(
    (link) =>
      link.linked_entity_type === 'collective_agreement' && link.linked_entity_id === agreementId,
  )
  if (
    !allAgreementLinks ||
    (version.matter_type !== null &&
      (version.matter_type !== 'collective_agreement' || version.matter_id !== agreementId))
  ) {
    throw ApiError.conflict(
      'The document belongs to a different matter; it cannot become this agreement source.',
      { code: 'agreement_document_scope_mismatch' },
    )
  }
  // Agreement sources are published to this organization's members. Case/private material never becomes public by attaching it.
  const context = hasDocumentContextAccess({
    isStaff: false,
    canViewCase: false,
    hasExplicitGrant: false,
    linkedEntityType: links.length ? 'collective_agreement' : null,
    linkedEntityId: links.length ? agreementId : null,
    privacyLabel: version.privacy_label,
    uploadedBy: version.uploaded_by,
    userId: actor.userId,
  })
  if (
    version.privacy_label !== 'public_internal' ||
    !isDocumentVisibleByPolicy('public_internal', {
      isOrgMember: true,
      isPrimaryOwner: false,
      hasCaseAccess: context,
      canViewPrivateDocuments: false,
      hasExplicitDocumentGrant: false,
    })
  )
    throw ApiError.forbidden('The source document must already be shared with this organization.')
  const size = Number(version.size_bytes)
  const issuedPrefix = `documents/${actor.organizationId}/intake/${version.intake_id}/`
  if (
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > INTAKE_MAX_BYTES ||
    !version.storage_key.startsWith(issuedPrefix) ||
    !/^[a-f0-9]{16}$/.test(version.storage_key.slice(issuedPrefix.length)) ||
    !/^[a-f0-9]{64}$/.test(version.content_hash)
  ) {
    throw ApiError.conflict('Canonical intake content identity is invalid.', {
      code: 'agreement_document_intake_invalid',
    })
  }
  return { agreement, version, links }
}
const stable = (value: unknown) => JSON.stringify(value)
const currentSource = (agreement: AgreementRow) =>
  AgreementSourceRecordSchema.safeParse(agreement.source)
const sameSource = (agreement: AgreementRow, version: VersionRow) => {
  const parsed = currentSource(agreement)
  return (
    parsed.success &&
    parsed.data.documentId === version.document_id &&
    parsed.data.versionId === version.version_id &&
    parsed.data.contentHash === version.content_hash &&
    parsed.data.intakeId === version.intake_id &&
    parsed.data.storageKeyDigest === hash(version.storage_key) &&
    agreement.document_hash === version.content_hash
  )
}

export interface AgreementSourceDependencies {
  read: (key: string, maxBytes: number) => Promise<Buffer>
  scan: (bytes: Buffer) => Promise<MalwareScanResult>
}
const productionDependencies: AgreementSourceDependencies = {
  read: blobIntakeStorage.read,
  scan: scanBufferWithClamAV,
}

export async function attachAgreementSource(
  actor: AgreementSourceActor,
  agreementId: string,
  input: AttachAgreementSourceInput,
  deps: AgreementSourceDependencies = productionDependencies,
): Promise<AgreementSourceWriteView> {
  const before = await withRLSContext({ organizationId: actor.organizationId }, (tx) =>
    referenceIn(tx, actor, agreementId, input),
  )
  if (
    before.agreement.version !== input.expectedCbaVersion &&
    !sameSource(before.agreement, before.version)
  )
    throw ApiError.conflict('The agreement changed; reload before attaching a source.')
  const bytes = await deps.read(before.version.storage_key, Number(before.version.size_bytes))
  if (
    bytes.length !== Number(before.version.size_bytes) ||
    hash(bytes) !== before.version.content_hash
  )
    throw ApiError.conflict('The stored object is not the accepted document content.', {
      code: 'agreement_document_content_changed',
    })
  const scan = await deps.scan(bytes)
  if (scan.status !== 'clean')
    throw new ApiError(
      scan.status === 'infected' ? ErrorCode.VALIDATION_ERROR : ErrorCode.SERVICE_UNAVAILABLE,
      scan.status === 'infected'
        ? 'Agreement source blocked by malware scan.'
        : 'Malware scanner unavailable; source attachment is blocked.',
    )
  const scanRecord = z
    .object({
      status: z.literal('clean'),
      engine: z.literal('clamav'),
      scannedAt: z.string().datetime({ offset: true }),
    })
    .parse({ status: scan.status, engine: scan.engine, scannedAt: scan.scannedAt })
  return withRLSContext({ organizationId: actor.organizationId }, async (tx) => {
    const current = await referenceIn(tx, actor, agreementId, input, true)
    if (
      stable(current.version) !== stable(before.version) ||
      stable(current.links) !== stable(before.links)
    )
      throw ApiError.conflict('Document authority or accepted version changed during verification.')
    if (sameSource(current.agreement, current.version)) {
      await persistAtomicAudit(tx, {
        ...actor,
        action: 'cba.source_document.reverify',
        resourceType: 'collective_agreements',
        resourceId: agreementId,
        details: {
          documentId: input.documentId,
          versionId: input.versionId,
          contentHash: current.version.content_hash,
          scan: scanRecord,
          replay: true,
        },
      })
      return AgreementSourceWriteViewSchema.parse({
        agreementId,
        agreementVersion: current.agreement.version,
        source: AgreementSourceRecordSchema.parse(current.agreement.source),
        replay: true,
      })
    }
    if (
      current.agreement.version !== input.expectedCbaVersion ||
      stable(current.agreement) !== stable(before.agreement)
    )
      throw ApiError.conflict('The agreement changed during verification.')
    const source: AgreementSourceRecord = {
      documentId: current.version.document_id,
      versionId: current.version.version_id,
      versionNo: Number(current.version.version_no),
      intakeId: current.version.intake_id,
      contentHash: current.version.content_hash,
      storageKeyDigest: hash(current.version.storage_key),
      sizeBytes: Number(current.version.size_bytes),
      mimeType: current.version.mime_type,
      scan: scanRecord,
      attachedBy: actor.userId,
      attachedAt: new Date().toISOString(),
    }
    await tx.execute(sql`INSERT INTO document_links (id, organization_id, document_id, linked_entity_type, linked_entity_id, linked_by, linked_at, metadata)
      VALUES (gen_random_uuid(), ${actor.organizationId}::uuid, ${source.documentId}::uuid, 'collective_agreement', ${agreementId}::uuid, ${actor.userId}, now(), '{}'::jsonb)
      ON CONFLICT (document_id, linked_entity_type, linked_entity_id) DO NOTHING`)
    const [updated] = await rows<{ version: number }>(
      tx,
      sql`UPDATE collective_agreements SET document_hash = ${source.contentHash}, document_url = NULL,
      structured_data = jsonb_set(COALESCE(structured_data, '{}'::jsonb), '{proceduralSource}', ${JSON.stringify(source)}::jsonb),
      version = version + 1, last_modified_by = ${actor.userId}, updated_at = now()
      WHERE id = ${agreementId}::uuid AND organization_id = ${actor.organizationId}::uuid AND version = ${input.expectedCbaVersion} RETURNING version`,
    )
    if (!updated) throw ApiError.conflict('The agreement changed before source attachment.')
    await persistAtomicAudit(tx, {
      ...actor,
      action: 'cba.source_document.attach',
      resourceType: 'collective_agreements',
      resourceId: agreementId,
      details: {
        previousVersion: current.agreement.version,
        agreementVersion: updated.version,
        previousSource: current.agreement.source,
        source,
      },
    })
    return AgreementSourceWriteViewSchema.parse({
      agreementId,
      agreementVersion: updated.version,
      source,
      replay: false,
    })
  })
}

export async function readAgreementSource(
  actor: AgreementSourceActor,
  agreementId: string,
): Promise<AgreementSourceView> {
  return withRLSContext({ organizationId: actor.organizationId }, async (tx) => {
    const agreement = await agreementIn(tx, actor.organizationId, agreementId)
    const source = currentSource(agreement)
    if (agreement.source !== null && !source.success)
      throw ApiError.conflict('The recorded source requires review.')
    if (
      source.success &&
      !(await verifyAdmittedAgreementSourceIn(tx, actor.organizationId, agreementId, source.data))
    )
      throw ApiError.conflict('The recorded source admission is no longer available.')
    return AgreementSourceViewSchema.parse({
      agreementId,
      agreementVersion: agreement.version,
      source: source.success ? source.data : null,
    })
  })
}

/**
 * An extraction-versus-rendering discrepancy of an admitted source (UEQ-SRC-01): text extracted from the source differs from
 * what the document renders (a table, a footnote, a French passage). While one is open, no rule may be drafted, reviewed or
 * adopted against this agreement edition (lib/procedural-rules/agreement-edition.ts refuses the edition capture). A source
 * administrator records it; a different administrator resolves it. Both are versioned writes with a same-transaction audit.
 */
export const SourceDiscrepancySchema = z.object({
  state: z.enum(['open', 'resolved']),
  description: z.string().trim().min(3).max(2000),
  recordedBy: z.string().min(1),
  recordedAt: z.string(),
  resolution: z.string().trim().min(3).max(2000).nullable(),
  resolvedBy: z.string().min(1).nullable(),
  resolvedAt: z.string().nullable(),
}).strict()
export type SourceDiscrepancy = z.infer<typeof SourceDiscrepancySchema>
export const SourceDiscrepancyActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('record_discrepancy'), expectedCbaVersion: z.number().int().positive(), description: z.string().trim().min(3).max(2000) }).strict(),
  z.object({ action: z.literal('resolve_discrepancy'), expectedCbaVersion: z.number().int().positive(), resolution: z.string().trim().min(3).max(2000) }).strict(),
])
export type SourceDiscrepancyAction = z.infer<typeof SourceDiscrepancyActionSchema>

export async function changeAgreementSourceDiscrepancy(
  actor: AgreementSourceActor,
  agreementId: string,
  input: SourceDiscrepancyAction,
): Promise<{ agreementId: string; agreementVersion: number; discrepancy: SourceDiscrepancy }> {
  return withRLSContext({ organizationId: actor.organizationId }, async (tx) => {
    const agreement = await requireAgreementSourceAdministratorIn(tx, actor, agreementId)
    if (Number(agreement.version) !== input.expectedCbaVersion) throw ApiError.conflict('The agreement changed; reload before recording.')
    const [row] = await rows<{ discrepancy: unknown }>(tx, sql`SELECT structured_data->'sourceDiscrepancy' AS discrepancy FROM collective_agreements
      WHERE id = ${agreementId}::uuid AND organization_id = ${actor.organizationId}::uuid`)
    const current = row?.discrepancy == null ? null : SourceDiscrepancySchema.safeParse(row.discrepancy)
    if (current && !current.success) throw ApiError.conflict('The recorded source discrepancy requires review.')
    const open = current?.success && current.data.state === 'open' ? current.data : null
    const now = new Date().toISOString()
    let discrepancy: SourceDiscrepancy
    if (input.action === 'record_discrepancy') {
      if (open) throw ApiError.conflict('A source discrepancy is already open for this agreement.', { code: 'source_discrepancy_already_open' })
      discrepancy = { state: 'open', description: input.description, recordedBy: actor.userId, recordedAt: now, resolution: null, resolvedBy: null, resolvedAt: null }
    } else {
      if (!open) throw ApiError.conflict('No source discrepancy is open for this agreement.', { code: 'source_discrepancy_not_open' })
      if (open.recordedBy === actor.userId)
        throw ApiError.forbidden('Another administrator resolves a source discrepancy you recorded.')
      discrepancy = { ...open, state: 'resolved', resolution: input.resolution, resolvedBy: actor.userId, resolvedAt: now }
    }
    const [updated] = await rows<{ version: number }>(tx, sql`UPDATE collective_agreements
      SET structured_data = jsonb_set(COALESCE(structured_data, '{}'::jsonb), '{sourceDiscrepancy}', ${JSON.stringify(discrepancy)}::jsonb),
          version = version + 1, last_modified_by = ${actor.userId}, updated_at = now()
      WHERE id = ${agreementId}::uuid AND organization_id = ${actor.organizationId}::uuid AND version = ${input.expectedCbaVersion} RETURNING version`)
    if (!updated) throw ApiError.conflict('The agreement changed before the discrepancy was recorded.')
    await persistAtomicAudit(tx, {
      ...actor,
      action: input.action === 'record_discrepancy' ? 'cba.source_discrepancy.recorded' : 'cba.source_discrepancy.resolved',
      resourceType: 'collective_agreements',
      resourceId: agreementId,
      details: { agreementVersion: updated.version, state: discrepancy.state, recordedBy: discrepancy.recordedBy, resolvedBy: discrepancy.resolvedBy },
    })
    return { agreementId, agreementVersion: updated.version, discrepancy }
  })
}
