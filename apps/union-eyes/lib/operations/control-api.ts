import { ApiError } from '@/lib/api/framework'
import { OperationalControlError } from './control-contract'
export function operationalApiError(error: unknown): never {
  if (error instanceof OperationalControlError) {
    if (error.code === 'not_found') throw ApiError.notFound('Operational record')
    if (error.code === 'forbidden')
      throw ApiError.forbidden('Live operational administrator authority required')
    throw ApiError.conflict(error.message)
  }
  throw error
}

/** UI requests bind the selected tenant; a changed session selection cannot redirect an in-flight operation. */
export function assertOperationalRequestOrganization(
  request: Request,
  organizationId: string | null | undefined,
) {
  const expected = request.headers.get('x-ue-expected-organization')
  if (expected && expected !== organizationId)
    throw ApiError.conflict('The selected organization changed. Reload before continuing.')
}
