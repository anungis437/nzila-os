import { z } from 'zod'
import { CaseSubmissionAnswer, CaseSubmissionIntakeAnswer, CASE_SUBMISSION_MIME_TYPES, MAX_CASE_SUBMISSION_BYTES } from './case-submission-contract'
import { apiErrorMessageFor } from '@/lib/client/api-envelope'
type FetchLike = (input: string, init?: RequestInit) => Promise<Response>
async function bodyOf(response: Response): Promise<unknown> { try { return await response.json() } catch { return null } }
/** A refusal's own sentence below 500; never a server error's text, and never anything from an answer that was not a refusal. */
const refusal = (response: Response, body: unknown, fallback: string) => response.ok ? fallback : apiErrorMessageFor(response.status, body, fallback)
/** The same accepted-intake identity may be retried after a lost response; a retry never stages another object. */
export async function uploadCaseSubmission(file: File, caseId: string, options: { signal?: AbortSignal; fetchImpl?: FetchLike } = {}) {
  if (!z.string().uuid().safeParse(caseId).success || file.size <= 0 || file.size > MAX_CASE_SUBMISSION_BYTES || !(CASE_SUBMISSION_MIME_TYPES as readonly string[]).includes(file.type))
    throw new Error('The file type or size is not supported for this case.')
  const fetchImpl = options.fetchImpl ?? fetch
  const form = new FormData(); form.append('file', file); form.append('operation', 'create_document'); form.append('caseId', caseId)
  const staged = await fetchImpl('/api/documents/intakes', { method: 'POST', body: form, signal: options.signal })
  const stagedBody = await bodyOf(staged)
  const intake = CaseSubmissionIntakeAnswer.safeParse(stagedBody)
  if (!staged.ok || !intake.success) throw new Error(refusal(staged, stagedBody, 'The file could not be staged.'))
  if (intake.data.data.size !== file.size || intake.data.data.mimeType !== file.type || intake.data.data.filename !== file.name) throw new Error('The staged upload does not match the selected file.')
  const accept = () => fetchImpl(`/api/cases/${caseId}/evidence`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ intakeId: intake.data.data.intakeId }), signal: options.signal })
  let accepted: Response
  try { accepted = await accept() } catch (error) {
    if (options.signal?.aborted) throw error
    accepted = await accept()
  }
  const acceptedBody = await bodyOf(accepted), receipt = CaseSubmissionAnswer.safeParse(acceptedBody)
  if (!accepted.ok || !receipt.success) throw new Error(refusal(accepted, acceptedBody, 'The evidence was not accepted.'))
  const attachment = receipt.data.data.attachment
  if (attachment.fileSize !== intake.data.data.size || attachment.fileType !== intake.data.data.mimeType || attachment.fileName !== intake.data.data.filename)
    throw new Error('The accepted evidence does not match the staged file.')
  return attachment
}
