import { envelopeData, envelopeRow, readApiError } from '@/lib/client/api-envelope'
import {
  submitRepositoryDocumentFile,
  retryRepositoryDocumentFile,
  type PendingRepositoryDocumentFile,
  type RepositoryDocumentFileResult,
} from '@/lib/documents/document-repository-client'
import {
  AgreementDocumentVersionsSchema,
  AgreementSourceAnswerSchema,
  type AgreementSourceView,
} from '@/lib/documents/agreement-source-contract'

export interface SourceAgreement {
  id: string
  title: string
  cbaNumber: string
  version: number
}
export type SourceAttachment = AgreementSourceView
export interface PendingAgreementSource {
  agreementId: string
  expectedCbaVersion: number
  documentId: string
  versionId: string
  filename: string
}
/** A server-issued create receipt is retained before any acceptance POST. It is not an attached CBA source. */
export interface PendingAgreementUpload {
  agreementId: string
  expectedCbaVersion: number
  filename: string
  pendingDocument: PendingRepositoryDocumentFile
  acceptedDocument?: { id: string; versionId: string }
}
export class AgreementSourceRequestError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'AgreementSourceRequestError'
  }
}
export async function requestSourceJson(url: string, init: RequestInit, failure: string) {
  const response = await fetch(url, init)
  if (!response.ok)
    throw new AgreementSourceRequestError(response.status, await readApiError(response, failure))
  return (await response.json()) as unknown
}
export function sourceView(body: unknown, agreementId: string, failure: string): SourceAttachment {
  const parsed = AgreementSourceAnswerSchema.safeParse(envelopeRow(body))
  if (!parsed.success || parsed.data.agreementId !== agreementId) throw new Error(failure)
  return {
    agreementId: parsed.data.agreementId,
    agreementVersion: parsed.data.agreementVersion,
    source: parsed.data.source,
  }
}
export async function readAgreementSourceClient(
  agreementId: string,
  signal: AbortSignal,
  failure: string,
) {
  return sourceView(
    await requestSourceJson(
      `/api/cbas/${agreementId}/source-document`,
      { signal, cache: 'no-store' },
      failure,
    ),
    agreementId,
    failure,
  )
}

/** Persist through the canonical intake/repository; expose its receipt before the acceptance call can become uncertain. */
export async function uploadAgreementDocument(
  agreement: SourceAgreement,
  file: File,
  signal: AbortSignal,
  failure: string,
  onPending?: (pending: PendingAgreementUpload) => void,
): Promise<PendingAgreementSource> {
  const fetchBound = (url: string, init?: RequestInit) => fetch(url, { ...init, signal })
  const pending = (receipt: PendingRepositoryDocumentFile): PendingAgreementUpload => ({
    agreementId: agreement.id,
    expectedCbaVersion: agreement.version,
    filename: file.name,
    pendingDocument: receipt,
  })
  const result = await submitRepositoryDocumentFile(
    file,
    {
      title: `${agreement.title}: ${file.name}`.slice(0, 300),
      documentType: 'collective_agreement',
      privacyLabel: 'public_internal',
      linkedEntityType: 'collective_agreement',
      linkedEntityId: agreement.id,
    },
    fetchBound,
    (receipt) => onPending?.(pending(receipt)),
  )
  if (!result.pendingDocument) throw new Error(failure)
  const retained = {
    ...pending(result.pendingDocument),
    ...(result.accepted && result.document ? { acceptedDocument: result.document } : {}),
  }
  if (retained.acceptedDocument) onPending?.(retained)
  return readUploadedAgreementDocument(retained, result, signal, failure)
}
/** A retry consumes only the retained intake; it never calls the staging endpoint. */
export async function retryAgreementDocumentUpload(
  pending: PendingAgreementUpload,
  signal: AbortSignal,
  failure: string,
  onPending?: (pending: PendingAgreementUpload) => void,
): Promise<PendingAgreementSource> {
  // A previously verified acceptance acknowledgement needs only independent readback, not another create POST.
  const result: RepositoryDocumentFileResult = pending.acceptedDocument
    ? {
        accepted: true,
        denial: null,
        pendingDocument: pending.pendingDocument,
        document: pending.acceptedDocument,
      }
    : await retryRepositoryDocumentFile(pending.pendingDocument, (url, init) =>
        fetch(url, { ...init, signal }),
      )
  const retained = {
    ...pending,
    ...(result.accepted && result.document ? { acceptedDocument: result.document } : {}),
  }
  if (retained.acceptedDocument) onPending?.(retained)
  return readUploadedAgreementDocument(retained, result, signal, failure)
}
async function readUploadedAgreementDocument(
  pending: PendingAgreementUpload,
  result: RepositoryDocumentFileResult,
  signal: AbortSignal,
  failure: string,
): Promise<PendingAgreementSource> {
  if (!result.accepted || !result.document)
    throw new AgreementSourceRequestError(
      result.denial === 'unauthorized' ? 403 : result.denial === 'conflict' ? 409 : 500,
      failure,
    )
  const body = await requestSourceJson(
    `/api/documents/repository/${result.document.id}`,
    { signal, cache: 'no-store' },
    failure,
  )
  const row = envelopeData(body),
    detail = AgreementDocumentVersionsSchema.safeParse(row)
  if (
    !detail.success ||
    row.id !== result.document.id ||
    detail.data.versions.filter(
      (version) => version.id === result.document!.versionId && version.versionNo === 1,
    ).length !== 1
  )
    throw new Error(failure)
  return {
    agreementId: pending.agreementId,
    expectedCbaVersion: pending.expectedCbaVersion,
    filename: pending.filename,
    documentId: result.document.id,
    versionId: result.document.versionId,
  }
}

/** Retry uses the same persisted identifiers. A successful response is confirmed by an independent source readback. */
export async function attachAndReadAgreementSource(
  pending: PendingAgreementSource,
  signal: AbortSignal,
  failure: string,
) {
  const written = sourceView(
    await requestSourceJson(
      `/api/cbas/${pending.agreementId}/source-document`,
      {
        method: 'POST',
        signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          documentId: pending.documentId,
          versionId: pending.versionId,
          expectedCbaVersion: pending.expectedCbaVersion,
        }),
      },
      failure,
    ),
    pending.agreementId,
    failure,
  )
  const readback = await readAgreementSourceClient(pending.agreementId, signal, failure)
  if (
    !written.source ||
    !readback.source ||
    readback.agreementVersion !== written.agreementVersion ||
    readback.source.versionId !== pending.versionId ||
    readback.source.documentId !== pending.documentId ||
    readback.source.contentHash !== written.source.contentHash
  )
    throw new Error(failure)
  return readback
}
