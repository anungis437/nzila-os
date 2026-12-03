import { ApiShapeError, isRecord } from './api-envelope'

/** A response status is evidence of refusal; arbitrary server text is not localized UI copy. */
export class RequestFailure extends Error {
  constructor(readonly status: number, readonly reason?: string) {
    super(`Request failed (${status})`)
    this.name = 'RequestFailure'
  }
}

export type FailureOperation = 'read' | 'write'
export type FailureKey = 'authentication' | 'forbidden' | 'unavailable' | 'conflict' | 'invalid' | 'rateLimited' |
  'notImplemented' | 'network' | 'unexpected' | 'unconfirmed' | 'missingOrganization' | 'missingInvitation' | 'missingStaffInvitation'
export type FailureTranslator = (key: FailureKey) => string

// These are the existing onboarding preconditions, not translations of arbitrary server sentences.
const onboardingReasons: Readonly<Record<string, FailureKey>> = {
  'This step cannot be marked complete: the system found no the organization record.': 'missingOrganization',
  'This step cannot be marked complete: the system found no an accepted or usable invitation in this organization.': 'missingInvitation',
  'This step cannot be marked complete: the system found no an accepted staff invitation in this organization.': 'missingStaffInvitation',
}

export async function responseFailure(response: Response): Promise<RequestFailure> {
  const body: unknown = await response.json().catch(() => null)
  const message = isRecord(body) && typeof body.message === 'string' ? body.message :
    isRecord(body) && isRecord(body.error) && typeof body.error.message === 'string' ? body.error.message : undefined
  return new RequestFailure(response.status, message && Object.hasOwn(onboardingReasons, message) ? message : undefined)
}

/** A lost/malformed reply cannot establish whether a write committed. Never replay it here. */
export function isUnconfirmedWrite(error: unknown): boolean {
  return !(error instanceof RequestFailure && [400, 401, 403, 404, 409, 422, 429, 501].includes(error.status))
}

export function requestFailureText(error: unknown, t: FailureTranslator, fallback: string, operation: FailureOperation = 'read'): string {
  if (error instanceof RequestFailure) {
    if (error.reason && Object.hasOwn(onboardingReasons, error.reason)) return t(onboardingReasons[error.reason]!)
    if (error.status === 401) return t('authentication')
    if (error.status === 403) return t('forbidden')
    // Missing and inaccessible resources remain indistinguishable.
    if (error.status === 404) return t('unavailable')
    if (error.status === 409) return t('conflict')
    if (error.status === 400 || error.status === 422) return t('invalid')
    if (error.status === 429) return t('rateLimited')
    if (error.status === 501) return t('notImplemented')
  }
  if (operation === 'write' && isUnconfirmedWrite(error)) return t('unconfirmed')
  if (error instanceof TypeError) return t('network')
  if (error instanceof ApiShapeError || error instanceof SyntaxError) return t('unexpected')
  return fallback
}
