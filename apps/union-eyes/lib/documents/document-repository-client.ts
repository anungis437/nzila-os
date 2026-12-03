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

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type DownloadResult = {
  downloadUrl: string | null;
  denial: JourneyDenial | null;
};

export type MutationResult = {
  accepted: boolean;
  denial: JourneyDenial | null;
};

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

/** Only a canonical identity receipt confirms a save. Lost/invalid answers never trigger another write. */
async function submitMutation(path: string, payload: Record<string, unknown>, documentId: string | null, fetchImpl: FetchLike): Promise<MutationResult> {
  try {
    const response = await fetchImpl(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    if (!mutationAccepted(response.status)) return { accepted: false, denial: response.status >= 500 || response.status === 408 ? 'write_unconfirmed' : mutationDenialFromStatus(response.status) };
    const body = await readBody(response);
    const data = body && typeof body === 'object' && 'data' in body ? body.data : null;
    const row = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : null;
    if (!body || typeof body !== 'object' || !('success' in body) || body.success !== true || !row || typeof row.id !== 'string' || !isDocumentId(row.id) ||
      (documentId !== null && (row.documentId !== documentId || !Number.isSafeInteger(row.versionNo) || Number(row.versionNo) < 1)))
      return { accepted: false, denial: 'write_unconfirmed' };
    return { accepted: true, denial: null };
  } catch {
    return { accepted: false, denial: 'write_unconfirmed' };
  }
}

export async function submitRepositoryDocument(payload: Record<string, unknown>, fetchImpl: FetchLike = fetch): Promise<MutationResult> {
  return submitMutation(CANONICAL_DOCUMENT_COLLECTION_PATH, payload, null, fetchImpl);
}

export async function submitDocumentVersion(documentId: string, payload: { fileUrl: string; contentHash?: string; expectedVersionNo?: number }, fetchImpl: FetchLike = fetch): Promise<MutationResult> {
  if (!isDocumentId(documentId)) return { accepted: false, denial: 'malformed_id' };
  return submitMutation(`/api/documents/repository/${documentId}/versions`, payload, documentId, fetchImpl);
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
