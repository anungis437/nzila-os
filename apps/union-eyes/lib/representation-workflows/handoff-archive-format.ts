/** Binary handoff archive. Every binary descriptor is inside the existing server-sealed evidence envelope.
 * The integrity seal is a server attestation, not a signatory's certificate signature or delivery receipt. */
import { createHash } from 'node:crypto'
import type { PacketAttestation, PacketReceipt } from './packet-lifecycle-contract'
import { verifiedPacketAttestation, verifiedPacketReceipt } from './packet-lifecycle-seal'
import type { verifyHandoffArchiveSource } from './handoff-archive-contract'
import { packetSourceFingerprint } from './packet-lifecycle-source'
import { sha256Of } from './packet-digest'
import archiver from 'archiver'
import { PassThrough } from 'node:stream'
import { buildEvidencePackage, verifySeal } from '@/lib/evidence-export'

export const HANDOFF_MAX_DOCUMENTS = 100
export const HANDOFF_MAX_FILE_BYTES = 10 * 1024 * 1024
export const HANDOFF_MAX_TOTAL_BYTES = 25 * 1024 * 1024
export const HANDOFF_MAX_ARCHIVE_BYTES = 34 * 1024 * 1024
export interface HandoffArchiveFile {
  documentId: string
  versionId: string
  versionNo: number
  contentSha256: string
  mimeType: string
  bytes: Buffer
}
export interface HandoffArchiveContext {
  organizationId: string
  grievanceId: string
  packetId: string
  sourcePacketSha256: string
  recipientUserId: string
  exportedBy: string
  contentMode: 'internal' | 'limited'
  handoffRecordId: string | null
  /** Previously recipient-filtered immutable case snapshot. No internal source manifest is exposed to limited recipients. */
  content: Record<string, unknown>
  /** Optional immutable application attestations; never inferred from a signed-day documentary row. */
  lifecycle?: { sourceManifest: ReturnType<typeof verifyHandoffArchiveSource>['manifest'];
    attestation: { recordId: string; value: PacketAttestation }; receipt?: { recordId: string; value: PacketReceipt } }
}
const id = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const digest = (value: Buffer) => createHash('sha256').update(value).digest('hex')
export const handoffArchiveEntryName = (file: Pick<HandoffArchiveFile, 'documentId' | 'versionId'>) =>
  `documents/${file.documentId}/${file.versionId}.bin`

export async function buildHandoffArchive(context: HandoffArchiveContext, files: readonly HandoffArchiveFile[]) {
  if (![context.organizationId, context.grievanceId, context.packetId].every(value => id.test(value))
    || !/^[a-f0-9]{64}$/.test(context.sourcePacketSha256) || !context.exportedBy || !context.recipientUserId)
    throw new Error('Invalid handoff archive identity')
  if (files.length > HANDOFF_MAX_DOCUMENTS) throw new Error('Handoff archive document limit exceeded')
  const ordered = files.map(file => ({ ...file, bytes: Buffer.from(file.bytes) })).sort((a, b) => a.documentId.localeCompare(b.documentId))
  const documents = new Set<string>()
  let total = 0
  const descriptors = ordered.map(file => {
    if (!id.test(file.documentId) || !id.test(file.versionId) || !Number.isInteger(file.versionNo) || file.versionNo < 1
      || documents.has(file.documentId) || !/^[a-f0-9]{64}$/.test(file.contentSha256)
      || file.bytes.length <= 0 || file.bytes.length > HANDOFF_MAX_FILE_BYTES || digest(file.bytes) !== file.contentSha256)
      throw new Error('Invalid handoff archive file source')
    documents.add(file.documentId); total += file.bytes.length
    if (total > HANDOFF_MAX_TOTAL_BYTES) throw new Error('Handoff archive byte limit exceeded')
    return { documentId: file.documentId, versionId: file.versionId, versionNo: file.versionNo,
      sha256: file.contentSha256, sizeBytes: file.bytes.length, mimeType: file.mimeType, entryName: handoffArchiveEntryName(file) }
  })
  const snapshotJson = JSON.stringify(context.content)
  if (Buffer.byteLength(snapshotJson, 'utf8') > 2 * 1024 * 1024)
    throw new Error('Handoff archive snapshot limit exceeded')
  let lifecycle: Omit<NonNullable<HandoffArchiveContext['lifecycle']>, 'sourceManifest'> | undefined
  if (context.lifecycle) {
    const attestation = { recordId: context.lifecycle.attestation.recordId,
      value: verifiedPacketAttestation(context.lifecycle.attestation.value) }
    const bound = attestation.value
    const { packetSha256, ...sourceBody } = context.lifecycle.sourceManifest
    if (packetSha256 !== context.sourcePacketSha256 || sha256Of({ manifest: sourceBody, content: context.content }) !== packetSha256
      || bound.sourceSha256 !== packetSourceFingerprint({ manifest: context.lifecycle.sourceManifest, content: context.content }))
      throw new Error('Handoff archive signed source fingerprint mismatch')
    if (!id.test(attestation.recordId) || context.contentMode !== 'internal' || !context.handoffRecordId
      || bound.organizationId !== context.organizationId || bound.caseId !== context.grievanceId
      || bound.packetId !== context.packetId || bound.packetSha256 !== context.sourcePacketSha256
      || bound.recipientUserId !== context.recipientUserId || bound.handoffRecordId !== context.handoffRecordId
      || bound.signedBy === context.recipientUserId) throw new Error('Handoff archive attestation identity mismatch')
    lifecycle = { attestation }
    const included = context.lifecycle.sourceManifest.documents.included
    if (included.length !== descriptors.length || included.some(item => !descriptors.some(file => file.documentId === item.documentId
      && file.versionId === item.versionId && file.versionNo === item.versionNo && file.sha256 === item.contentSha256)))
      throw new Error('Handoff archive signed document census mismatch')
    if (context.lifecycle.receipt) {
      const receipt = { recordId: context.lifecycle.receipt.recordId, value: verifiedPacketReceipt(context.lifecycle.receipt.value) }, received = receipt.value
      if (!id.test(receipt.recordId) || received.organizationId !== bound.organizationId || received.caseId !== bound.caseId
        || received.packetId !== bound.packetId || received.packetSha256 !== bound.packetSha256
        || received.recipientUserId !== bound.recipientUserId || received.receivedBy !== bound.recipientUserId
        || received.handoffRecordId !== bound.handoffRecordId || received.attestationRecordId !== attestation.recordId
        || received.attestationSeal !== bound.seal || received.downloadEvidence.sourceSha256 !== bound.sourceSha256) throw new Error('Handoff archive receipt identity mismatch')
      lifecycle.receipt = receipt
    }
  }
  const envelope = buildEvidencePackage({ caseId: context.grievanceId, organizationId: context.organizationId,
    exportedBy: context.exportedBy, notes: [], auditTrail: [], caseRecord: {
      claimId: context.grievanceId, organizationId: context.organizationId, artifact: 'handoff_document_archive/v1',
      packetId: context.packetId, sourcePacketSha256: context.sourcePacketSha256,
      recipientUserId: context.recipientUserId, contentMode: context.contentMode,
      handoffRecordId: context.handoffRecordId, snapshot: JSON.parse(snapshotJson), files: descriptors,
      ...(lifecycle ? { packetLifecycle: lifecycle } : {}),
      signatureDisclosure: { integrity: 'server_hmac_sha256', executiveSignature: lifecycle ? 'authenticated_app_attestation_not_certificate_signature' : 'separate_documentary_record_not_certificate_verified',
        recipientDelivery: 'not_asserted' },
    } })
  if (!envelope.verification.sealValid || !verifySeal(envelope.pack)) throw new Error('Handoff archive seal failed')
  const archive = archiver('zip', { zlib: { level: 6 } })
  const output = new PassThrough(), chunks: Buffer[] = []
  let archiveBytes = 0
  const settled = new Promise<Buffer>((resolve, reject) => {
    output.on('data', (value: Buffer) => {
      archiveBytes += value.length
      if (archiveBytes > HANDOFF_MAX_ARCHIVE_BYTES) { const error = new Error('Handoff archive output limit exceeded'); archive.abort(); output.destroy(error); return }
      chunks.push(Buffer.from(value))
    })
    output.once('end', () => resolve(Buffer.concat(chunks)))
    output.once('error', reject); archive.once('error', reject)
    output.once('close', () => { if (!output.readableEnded) reject(new Error('Handoff archive stream closed before completion')) })
  })
  void settled.catch(() => undefined)
  archive.pipe(output)
  try {
    archive.append(JSON.stringify(envelope.manifest, null, 2), { name: 'manifest.json' })
    archive.append(JSON.stringify(envelope.pack, null, 2), { name: 'evidence-pack.json' })
    archive.append(JSON.stringify(envelope.verification, null, 2), { name: 'verification.json' })
    for (const file of ordered) archive.append(file.bytes, { name: handoffArchiveEntryName(file) })
    const [, bytes] = await Promise.all([archive.finalize(), settled]); return { bytes, sha256: digest(bytes),
    seal: envelope.pack.seal, files: descriptors, sourcePacketSha256: context.sourcePacketSha256, envelope } }
  catch (error) { archive.abort(); output.destroy(); await settled.catch(() => undefined); throw error }
}
