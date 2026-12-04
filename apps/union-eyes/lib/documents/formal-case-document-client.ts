import { z } from 'zod'
import { readCanonicalIntake } from './ocr-intake'
import { MAX_CASE_SUBMISSION_BYTES, CASE_SUBMISSION_MIME_TYPES } from './case-submission-contract'
import { FormalCaseDocumentInput, FormalCaseDocumentReceipt } from './formal-case-document-contract'
import { apiErrorMessageFor } from '@/lib/client/api-envelope'

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>
export type PendingFormalCaseDocument = { grievanceId: string; input: FormalCaseDocumentInput }
export type FormalCaseDocumentResult =
  | {
      accepted: true
      receipt: z.infer<typeof FormalCaseDocumentReceipt>
      pending?: PendingFormalCaseDocument
    }
  | {
      accepted: false
      error: string
      code?:
        | 'invalid_file'
        | 'invalid_metadata'
        | 'stage_failed'
        | 'confirmation_failed'
        | 'unknown_acceptance'
      pending?: PendingFormalCaseDocument
    }
const answer = z.object({ success: z.literal(true), data: FormalCaseDocumentReceipt }).passthrough()
/** A refusal's own sentence below 500; never a server error's text, and never anything from an answer that was not a refusal. */
const refusal = (response: Response, body: unknown, fallback: string) =>
  response.ok ? fallback : apiErrorMessageFor(response.status, body, fallback)
async function bodyOf(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

export async function retryFormalCaseDocument(
  pending: PendingFormalCaseDocument,
  fetchImpl: FetchLike = fetch,
): Promise<FormalCaseDocumentResult> {
  try {
    const response = await fetchImpl(`/api/grievances/${pending.grievanceId}/documents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pending.input),
    })
    const body = await bodyOf(response),
      parsed = answer.safeParse(body)
    if (!response.ok || !parsed.success || parsed.data.data.grievanceId !== pending.grievanceId)
      return {
        accepted: false,
        error: refusal(response, body, 'The document was not confirmed.'),
        code: 'confirmation_failed',
        pending,
      }
    return { accepted: true, receipt: parsed.data.data, pending }
  } catch {
    return {
      accepted: false,
      error: 'The upload result is unknown. Retry the same upload receipt.',
      code: 'unknown_acceptance',
      pending,
    }
  }
}

export async function submitFormalCaseDocumentFile(
  grievanceId: string,
  file: File,
  metadata: Omit<FormalCaseDocumentInput, 'intakeId'>,
  fetchImpl: FetchLike = fetch,
): Promise<FormalCaseDocumentResult> {
  if (
    !z.string().uuid().safeParse(grievanceId).success ||
    !file.name ||
    file.name.length > 255 ||
    file.size <= 0 ||
    file.size > MAX_CASE_SUBMISSION_BYTES ||
    !(CASE_SUBMISSION_MIME_TYPES as readonly string[]).includes(file.type)
  )
    return {
      accepted: false,
      error: 'Choose a supported evidence file of at most 10 MB.',
      code: 'invalid_file',
    }
  const checkedMetadata = FormalCaseDocumentInput.omit({ intakeId: true }).safeParse(metadata)
  if (!checkedMetadata.success)
    return {
      accepted: false,
      error: 'Check the document title, type and classification.',
      code: 'invalid_metadata',
    }
  try {
    const form = new FormData()
    form.set('file', file)
    form.set('operation', 'create_document')
    form.set('grievanceId', grievanceId)
    const response = await fetchImpl('/api/documents/intakes', { method: 'POST', body: form })
    const body = await bodyOf(response),
      intake = readCanonicalIntake(body)
    if (
      !response.ok ||
      !intake ||
      intake.filename !== file.name ||
      intake.size !== file.size ||
      intake.mimeType !== file.type
    )
      return {
        accepted: false,
        error: refusal(response, body, 'The selected file was not staged.'),
        code: 'stage_failed',
      }
    const input = FormalCaseDocumentInput.safeParse({
      ...checkedMetadata.data,
      intakeId: intake.intakeId,
    })
    if (!input.success)
      return {
        accepted: false,
        error: 'Check the document title, type and classification.',
        code: 'invalid_metadata',
      }
    return retryFormalCaseDocument({ grievanceId, input: input.data }, fetchImpl)
  } catch {
    return { accepted: false, error: 'The file could not be staged.', code: 'stage_failed' }
  }
}
