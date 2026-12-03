import { envelopeData, envelopeRow, isRecord, readApiError } from '@/lib/client/api-envelope'
import {
  readCanonicalIntake,
  readCreatedDocument,
  repositoryIntakePayload,
} from '@/lib/documents/ocr-intake'
import {
  AgreementSourceRecordSchema,
  type AgreementSourceRecord,
} from '@/lib/documents/agreement-source-contract'

export interface SourceAgreement {
  id: string
  title: string
  cbaNumber: string
  version: number
}
export interface SourceAttachment {
  agreementId: string
  agreementVersion: number
  source: AgreementSourceRecord | null
}
export interface PendingAgreementSource {
  agreementId: string
  expectedCbaVersion: number
  documentId: string
  versionId: string
  filename: string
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
  const row = envelopeRow(body)
  if (
    row.agreementId !== agreementId ||
    typeof row.agreementVersion !== 'number' ||
    !Number.isSafeInteger(row.agreementVersion) ||
    row.agreementVersion < 1
  )
    throw new Error(failure)
  const source = row.source === null ? null : AgreementSourceRecordSchema.safeParse(row.source)
  if (source !== null && !source.success) throw new Error(failure)
  return {
    agreementId,
    agreementVersion: row.agreementVersion,
    source: source?.success ? source.data : null,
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

/** Persist through the canonical intake and repository APIs. Only server-issued identifiers are retained for the next step. */
export async function uploadAgreementDocument(
  agreement: SourceAgreement,
  file: File,
  signal: AbortSignal,
  failure: string,
): Promise<PendingAgreementSource> {
  const form = new FormData()
  form.set('file', file)
  form.set('operation', 'create_document')
  const intake = readCanonicalIntake(
    await requestSourceJson(
      '/api/documents/intakes',
      { method: 'POST', body: form, signal },
      failure,
    ),
  )
  if (!intake) throw new Error(failure)
  const document = readCreatedDocument(
    await requestSourceJson(
      '/api/documents/repository',
      {
        method: 'POST',
        signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...repositoryIntakePayload(intake, 'public_internal'),
          title: `${agreement.title}: ${file.name}`.slice(0, 300),
          documentType: 'collective_agreement',
          linkedEntityType: 'collective_agreement',
          linkedEntityId: agreement.id,
        }),
      },
      failure,
    ),
  )
  if (!document || document.privacyLabel !== 'public_internal') throw new Error(failure)
  const detail = envelopeData(
    await requestSourceJson(
      `/api/documents/repository/${document.id}`,
      { signal, cache: 'no-store' },
      failure,
    ),
  )
  if (!Array.isArray(detail.versions)) throw new Error(failure)
  const versions = detail.versions
    .filter(isRecord)
    .filter((row) => typeof row.id === 'string' && row.versionNo === 1)
  if (versions.length !== 1) throw new Error(failure)
  return {
    agreementId: agreement.id,
    expectedCbaVersion: agreement.version,
    documentId: document.id,
    versionId: versions[0].id as string,
    filename: file.name,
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
