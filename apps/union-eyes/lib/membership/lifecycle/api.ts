import { ApiError } from '@/lib/api/framework'
import { MemberLifecycleError } from './service'
export function lifecycleApiError(error: unknown): never {
  if (error instanceof MemberLifecycleError) {
    if (error.status === 400) throw ApiError.badRequest(error.message)
    if (error.status === 403) throw ApiError.forbidden(error.message)
    if (error.status === 404) throw ApiError.notFound('Member lifecycle')
    throw ApiError.conflict(error.message)
  }
  // Only reviewed domain denials become actionable conflicts; unknown ACL/SQL errors remain infrastructure failures.
  let cause = error as { message?: string; cause?: unknown } | null
  for (let depth = 0; cause && depth < 8; depth++, cause = cause.cause as typeof cause) {
    const msg = String(cause.message ?? '')
    if (
      /MEMBER_TRANSFER_(DESTINATION_ONBOARDING_REQUIRED|SOURCE_AUTHORITY_REVIEW_PENDING|DISPUTE_REVIEW_REQUIRED|APPROVALS_REQUIRED|STALE_OR_IMMUTABLE)/.test(
        msg,
      )
    )
      throw ApiError.conflict(msg.match(/MEMBER_TRANSFER_[A-Z_]+/)![0])
    if (
      /MEMBER_(LIFECYCLE_CANONICAL_ADMIN_REQUIRED|TRANSFER_ADMIN_REQUIRED|TRANSFER_SOURCE_ADMIN_REQUIRED)/.test(
        msg,
      )
    )
      throw ApiError.forbidden('Current membership administration is required')
  }
  throw error
}
