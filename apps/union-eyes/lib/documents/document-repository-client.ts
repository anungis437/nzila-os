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
} from '@/lib/documents/canonical-journey';
import { assessUpload, readCanonicalIntake } from '@/lib/documents/ocr-intake';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type DownloadResult = {
  downloadUrl: string | null;
  denial: JourneyDenial | null;
};

export type MutationResult = {
  accepted: boolean;
  denial: JourneyDenial | null;
};

export type PendingDocumentVersion = { documentId: string; intakeId: string; contentHash: string; expectedVersionNo?: number };
export type VersionFileResult = MutationResult & { pendingVersion?: PendingDocumentVersion };

async function readBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export async function requestAuthorizedDownload(
  documentId: string,
  fetchImpl: FetchLike = fetch,
): Promise<DownloadResult> {
  if (!isDocumentId(documentId)) {
    return { downloadUrl: null, denial: 'malformed_id' };
  }

  const response = await fetchImpl(canonicalDownloadPath(documentId), { method: 'GET' });
  const body = await readBody(response);
  const downloadUrl = authorizedDownloadUrl(response.status, body);
  if (!downloadUrl) {
    return { downloadUrl: null, denial: denialFromStatus(response.status) };
  }
  return { downloadUrl, denial: null };
}

export async function submitRepositoryDocument(
  payload: Record<string, unknown>,
  fetchImpl: FetchLike = fetch,
): Promise<MutationResult> {
  const response = await fetchImpl(CANONICAL_DOCUMENT_COLLECTION_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!mutationAccepted(response.status)) {
    return { accepted: false, denial: mutationDenialFromStatus(response.status) };
  }
  return { accepted: true, denial: null };
}

export async function submitDocumentVersion(
  documentId: string,
  payload: ({ fileUrl: string; intakeId?: never } | { intakeId: string; fileUrl?: never }) & { contentHash?: string; expectedVersionNo?: number },
  fetchImpl: FetchLike = fetch,
): Promise<MutationResult> {
  if (!isDocumentId(documentId)) {
    return { accepted: false, denial: 'malformed_id' };
  }
  const response = await fetchImpl(`/api/documents/repository/${documentId}/versions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!mutationAccepted(response.status)) {
    return { accepted: false, denial: mutationDenialFromStatus(response.status) };
  }
  const body = await readBody(response);
  if (!body || typeof body !== 'object' || (body as { success?: unknown }).success !== true) return { accepted: false, denial: 'upload_rejected' };
  const version = body && typeof body === 'object' ? (body as { data?: unknown }).data : null;
  if (!version || typeof version !== 'object') return { accepted: false, denial: 'upload_rejected' };
  const row = version as Record<string, unknown>;
  if (typeof row.id !== 'string' || !isDocumentId(row.id) || row.documentId !== documentId
    || !Number.isInteger(row.versionNo) || Number(row.versionNo) < 1 || typeof row.contentHash !== 'string'
    || !/^[a-f0-9]{64}$/.test(row.contentHash) || (payload.contentHash && row.contentHash !== payload.contentHash.toLowerCase())) {
    return { accepted: false, denial: 'upload_rejected' };
  }
  return { accepted: true, denial: null };
}

/** Upload bytes to a target-bound canonical intake, then consume that receipt through the authorized version route. */
export async function submitDocumentVersionFile(documentId: string, file: File,
  expectedVersionNo?: number, fetchImpl: FetchLike = fetch): Promise<VersionFileResult> {
  if (!isDocumentId(documentId)) return { accepted: false, denial: 'malformed_id' };
  if (!assessUpload(file).ok) return { accepted: false, denial: 'upload_rejected' };
  try {
    const form = new FormData();
    form.set('file', file); form.set('operation', 'append_version'); form.set('targetDocumentId', documentId);
    const response = await fetchImpl('/api/documents/intakes', { method: 'POST', body: form });
    if (!response.ok) return { accepted: false, denial: mutationDenialFromStatus(response.status) };
    const intake = readCanonicalIntake(await readBody(response));
    if (!intake) return { accepted: false, denial: 'upload_rejected' };
    return retryDocumentVersion({ documentId, intakeId: intake.intakeId, contentHash: intake.checksum, expectedVersionNo }, fetchImpl);
  } catch { return { accepted: false, denial: 'upload_rejected' }; }
}

/** Preserve the same receipt after an uncertain response. The server replays an accepted intake instead of appending again. */
export async function retryDocumentVersion(pending: PendingDocumentVersion, fetchImpl: FetchLike = fetch): Promise<VersionFileResult> {
  try {
    const { documentId, ...payload } = pending;
    const result = await submitDocumentVersion(documentId, payload, fetchImpl);
    return result.accepted ? result : { ...result, pendingVersion: pending };
  } catch { return { accepted: false, denial: 'upload_rejected', pendingVersion: pending }; }
}

export type BulkDownloadResult = {
  report: BulkDownloadReport | null;
  denial: JourneyDenial | null;
};

/**
 * One request, per-document outcomes. A report with failures is still a report: the links already issued are real, so
 * the caller must use them and show which documents were refused, not treat the batch as failed or as succeeded.
 */
export async function requestBulkDownload(
  documentIds: string[],
  fetchImpl: FetchLike = fetch,
): Promise<BulkDownloadResult> {
  if (documentIds.length === 0) return { report: null, denial: 'none_selected' };
  if (documentIds.length > BULK_DOWNLOAD_LIMIT) return { report: null, denial: 'bulk_limit' };
  if (!documentIds.every(isDocumentId)) return { report: null, denial: 'malformed_id' };

  let response: Response;
  try {
    response = await fetchImpl('/api/documents/repository/downloads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ documentIds }),
    });
  } catch {
    return { report: null, denial: 'bulk_unavailable' };
  }
  const report = bulkReportFrom(response.status, await readBody(response));
  if (!report) {
    return { report: null, denial: response.status === 401 || response.status === 403 ? 'unauthorized' : 'bulk_unavailable' };
  }
  return { report, denial: null };
}

export function listDenied(status: number, body: unknown): JourneyDenial | null {
  if (!mutationAccepted(status)) {
    return status === 401 || status === 403 ? 'unauthorized' : 'list_unavailable';
  }
  if (!body || typeof body !== 'object' || !Array.isArray((body as { data?: unknown }).data)) {
    return 'list_unavailable';
  }
  return null;
}

export { repositoryRows };
