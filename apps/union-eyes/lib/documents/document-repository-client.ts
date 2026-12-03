import {
  CANONICAL_DOCUMENT_COLLECTION_PATH,
  authorizedDownloadUrl,
  canonicalDownloadPath,
  bulkReportFrom,
  denialFromStatus,
  isDocumentId,
  mutationDenialFromStatus,
  BULK_DOWNLOAD_LIMIT,
  type BulkDownloadReport,
  mutationAccepted,
  repositoryRows,
  type JourneyDenial,
} from '@/lib/documents/canonical-journey'
import { MAX_CASE_SUBMISSION_BYTES } from './case-submission-contract'
import { assessUpload, readCanonicalIntake } from '@/lib/documents/ocr-intake'

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export type DownloadResult = {
  downloadUrl: string | null
  denial: JourneyDenial | null
}

export type MutationResult = {
  accepted: boolean
  denial: JourneyDenial | null
}

export type PendingDocumentVersion = {
  documentId: string
  intakeId: string
  contentHash: string
  expectedVersionNo?: number
}
export type VersionFileResult = MutationResult & { pendingVersion?: PendingDocumentVersion }

async function readBody(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

export async function requestAuthorizedDownload(
  documentId: string,
  fetchImpl: FetchLike = fetch,
): Promise<DownloadResult> {
  if (!isDocumentId(documentId)) {
    return { downloadUrl: null, denial: 'malformed_id' }
  }

  const response = await fetchImpl(canonicalDownloadPath(documentId), { method: 'GET' })
  const body = await readBody(response)
  const downloadUrl = authorizedDownloadUrl(response.status, body)
  if (!downloadUrl) {
    return { downloadUrl: null, denial: denialFromStatus(response.status) }
  }
  return { downloadUrl, denial: null }
}

export async function submitRepositoryDocument(
  payload: Record<string, unknown>,
  fetchImpl: FetchLike = fetch,
): Promise<MutationResult> {
  const response = await fetchImpl(CANONICAL_DOCUMENT_COLLECTION_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!mutationAccepted(response.status)) {
    return { accepted: false, denial: mutationDenialFromStatus(response.status) }
  }
  return { accepted: true, denial: null }
}

export async function submitDocumentVersion(
  documentId: string,
  payload: { intakeId: string; contentHash?: string; expectedVersionNo?: number },
  fetchImpl: FetchLike = fetch,
): Promise<MutationResult> {
  if (!isDocumentId(documentId)) {
    return { accepted: false, denial: 'malformed_id' }
  }
  if (
    !payload ||
    !isDocumentId(payload.intakeId) ||
    Object.keys(payload).some(
      (key) => !['intakeId', 'contentHash', 'expectedVersionNo'].includes(key),
    ) ||
    (payload.contentHash !== undefined && !/^[a-f0-9]{64}$/i.test(payload.contentHash)) ||
    (payload.expectedVersionNo !== undefined &&
      (!Number.isInteger(payload.expectedVersionNo) || payload.expectedVersionNo < 1))
  )
    return { accepted: false, denial: 'upload_rejected' }
  const response = await fetchImpl(`/api/documents/repository/${documentId}/versions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!mutationAccepted(response.status)) {
    return { accepted: false, denial: mutationDenialFromStatus(response.status) }
  }
  const body = await readBody(response)
  if (!body || typeof body !== 'object' || (body as { success?: unknown }).success !== true)
    return { accepted: false, denial: 'upload_rejected' }
  const version = body && typeof body === 'object' ? (body as { data?: unknown }).data : null
  if (!version || typeof version !== 'object') return { accepted: false, denial: 'upload_rejected' }
  const row = version as Record<string, unknown>
  if (
    typeof row.id !== 'string' ||
    !isDocumentId(row.id) ||
    row.documentId !== documentId ||
    !Number.isInteger(row.versionNo) ||
    Number(row.versionNo) < 1 ||
    typeof row.contentHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(row.contentHash) ||
    (payload.contentHash && row.contentHash !== payload.contentHash.toLowerCase())
  ) {
    return { accepted: false, denial: 'upload_rejected' }
  }
  return { accepted: true, denial: null }
}

/** Upload bytes to a target-bound canonical intake, then consume that receipt through the authorized version route. */
export async function submitDocumentVersionFile(
  documentId: string,
  file: File,
  expectedVersionNo?: number,
  fetchImpl: FetchLike = fetch,
): Promise<VersionFileResult> {
  if (!isDocumentId(documentId)) return { accepted: false, denial: 'malformed_id' }
  if (!assessUpload(file).ok) return { accepted: false, denial: 'upload_rejected' }
  try {
    const form = new FormData()
    form.set('file', file)
    form.set('operation', 'append_version')
    form.set('targetDocumentId', documentId)
    const response = await fetchImpl('/api/documents/intakes', { method: 'POST', body: form })
    if (!response.ok) return { accepted: false, denial: mutationDenialFromStatus(response.status) }
    const intake = readCanonicalIntake(await readBody(response))
    if (!intake) return { accepted: false, denial: 'upload_rejected' }
    return retryDocumentVersion(
      { documentId, intakeId: intake.intakeId, contentHash: intake.checksum, expectedVersionNo },
      fetchImpl,
    )
  } catch {
    return { accepted: false, denial: 'upload_rejected' }
  }
}

/** Preserve the same receipt after an uncertain response. The server replays an accepted intake instead of appending again. */
export async function retryDocumentVersion(
  pending: PendingDocumentVersion,
  fetchImpl: FetchLike = fetch,
): Promise<VersionFileResult> {
  try {
    const { documentId, ...payload } = pending
    const result = await submitDocumentVersion(documentId, payload, fetchImpl)
    return result.accepted ? result : { ...result, pendingVersion: pending }
  } catch {
    return { accepted: false, denial: 'upload_rejected', pendingVersion: pending }
  }
}

export type BulkDownloadResult = {
  report: BulkDownloadReport | null
  denial: JourneyDenial | null
}

/**
 * One request, per-document outcomes. A report with failures is still a report: the links already issued are real, so
 * the caller must use them and show which documents were refused, not treat the batch as failed or as succeeded.
 */
export async function requestBulkDownload(
  documentIds: string[],
  fetchImpl: FetchLike = fetch,
): Promise<BulkDownloadResult> {
  if (documentIds.length === 0) return { report: null, denial: 'none_selected' }
  if (documentIds.length > BULK_DOWNLOAD_LIMIT) return { report: null, denial: 'bulk_limit' }
  if (!documentIds.every(isDocumentId)) return { report: null, denial: 'malformed_id' }

  let response: Response
  try {
    response = await fetchImpl('/api/documents/repository/downloads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ documentIds }),
    })
  } catch {
    return { report: null, denial: 'bulk_unavailable' }
  }
  const report = bulkReportFrom(response.status, await readBody(response))
  if (!report) {
    return {
      report: null,
      denial:
        response.status === 401 || response.status === 403 ? 'unauthorized' : 'bulk_unavailable',
    }
  }
  return { report, denial: null }
}

export function listDenied(status: number, body: unknown): JourneyDenial | null {
  if (!mutationAccepted(status)) {
    return status === 401 || status === 403 ? 'unauthorized' : 'list_unavailable'
  }
  if (!body || typeof body !== 'object' || !Array.isArray((body as { data?: unknown }).data)) {
    return 'list_unavailable'
  }
  return null
}

export { repositoryRows }

/** New ordinary files use the existing canonical intake, never a user-entered URL/hash. */
export type RepositoryFileMetadata = {
  title: string
  documentType: string
  privacyLabel: string
  linkedEntityType?: 'case' | 'grievance' | 'collective_agreement'
  linkedEntityId?: string
}
export type PendingRepositoryDocumentFile = {
  input: RepositoryFileMetadata & { intakeId: string; filename: string; mimeType: string }
  size: number
}
export type RepositoryDocumentFileResult = MutationResult & {
  pendingDocument?: PendingRepositoryDocumentFile
  document?: { id: string; versionId: string }
}
export async function retryRepositoryDocumentFile(
  pending: PendingRepositoryDocumentFile,
  fetchImpl: FetchLike = fetch,
): Promise<RepositoryDocumentFileResult> {
  try {
    const response = await fetchImpl(CANONICAL_DOCUMENT_COLLECTION_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pending.input),
    })
    const body = await readBody(response)
    const data =
      body && typeof body === 'object' && (body as { success?: unknown }).success === true
        ? (body as { data?: unknown }).data
        : null
    const row = data && typeof data === 'object' ? (data as Record<string, unknown>) : null
    if (
      !response.ok ||
      !row ||
      typeof row.id !== 'string' ||
      !isDocumentId(row.id) ||
      typeof row.versionId !== 'string' ||
      !isDocumentId(row.versionId) ||
      row.filename !== pending.input.filename ||
      row.mimeType !== pending.input.mimeType ||
      row.fileSize !== pending.size ||
      row.title !== pending.input.title ||
      row.documentType !== pending.input.documentType ||
      row.privacyLabel !== pending.input.privacyLabel
    ) {
      return {
        accepted: false,
        denial:
          response.ok || response.status === 400
            ? 'upload_rejected'
            : mutationDenialFromStatus(response.status),
        pendingDocument: pending,
      }
    }
    return {
      accepted: true,
      denial: null,
      pendingDocument: pending,
      document: { id: row.id, versionId: row.versionId },
    }
  } catch {
    return { accepted: false, denial: 'upload_rejected', pendingDocument: pending }
  }
}
export async function submitRepositoryDocumentFile(
  file: File,
  metadata: RepositoryFileMetadata,
  fetchImpl: FetchLike = fetch,
  onPending?: (pending: PendingRepositoryDocumentFile) => void,
): Promise<RepositoryDocumentFileResult> {
  const title = metadata.title.trim(),
    documentType = metadata.documentType.trim()
  const linkedId = metadata.linkedEntityId?.trim()
  if (
    !assessUpload(file).ok ||
    file.name.length > 255 ||
    !title ||
    title.length > 300 ||
    !documentType ||
    documentType.length > 120 ||
    (Boolean(linkedId) &&
      ['case', 'grievance'].includes(metadata.linkedEntityType ?? '') &&
      file.size > MAX_CASE_SUBMISSION_BYTES) ||
    documentType === 'member_submission' ||
    ![
      'public_internal',
      'team_confidential',
      'lro_confidential',
      'privileged',
      'case_restricted',
      'highly_sensitive',
    ].includes(metadata.privacyLabel) ||
    (linkedId
      ? !isDocumentId(linkedId) ||
        !['case', 'grievance', 'collective_agreement'].includes(metadata.linkedEntityType ?? '')
      : false)
  )
    return { accepted: false, denial: 'upload_rejected' }
  try {
    const form = new FormData()
    form.set('file', file)
    form.set('operation', 'create_document')
    const response = await fetchImpl('/api/documents/intakes', { method: 'POST', body: form })
    if (!response.ok)
      return {
        accepted: false,
        denial:
          response.status === 400 ? 'upload_rejected' : mutationDenialFromStatus(response.status),
      }
    const intake = readCanonicalIntake(await readBody(response))
    if (
      !intake ||
      intake.filename !== file.name ||
      intake.size !== file.size ||
      intake.mimeType !== file.type
    )
      return { accepted: false, denial: 'upload_rejected' }
    const input = {
      title,
      documentType,
      privacyLabel: metadata.privacyLabel,
      intakeId: intake.intakeId,
      filename: intake.filename,
      mimeType: intake.mimeType,
      ...(linkedId
        ? { linkedEntityType: metadata.linkedEntityType, linkedEntityId: linkedId }
        : {}),
    }
    const pending = { input, size: intake.size }
    onPending?.(pending)
    return retryRepositoryDocumentFile(pending, fetchImpl)
  } catch {
    return { accepted: false, denial: 'upload_rejected' }
  }
}
