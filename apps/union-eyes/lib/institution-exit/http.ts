import { NextResponse } from 'next/server'
import { ZodError, z } from 'zod'
import { withApi, ApiError, type ApiContext } from '@/lib/api/framework'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { requirePlatformStaffAuthority } from '@/lib/platform/platform-staff'
import { PLATFORM_ORGANIZATION_ID } from '@/lib/authority/platform-organization'
import { institutionExitCursor, operationInput, type InstitutionExitActor } from './contract'
import {
  InstitutionExitError,
  openInstitutionExitIn,
  listInstitutionExitsIn,
  readInstitutionExitIn,
  assessInstitutionExitIn,
  checkpointInstitutionExitIn,
  recordSelectedCaseReceiptIn,
  cancelInstitutionExitIn,
  observeInstitutionExitCaseIn,
} from './service'
export const INSTITUTION_EXIT_ACTIONS = [
  'list',
  'open',
  'read',
  'assess',
  'checkpoint',
  'selected-receipt',
  'cancel',
  'observe-case',
] as const
export type InstitutionExitAction = (typeof INSTITUTION_EXIT_ACTIONS)[number]
const headers = {
  'Cache-Control': 'private, no-store',
  Pragma: 'no-cache',
  'X-Content-Type-Options': 'nosniff',
}
function transport(request: Request) {
  if (['GET', 'HEAD'].includes(request.method)) return
  const origin = request.headers.get('origin'),
    expected = new URL(process.env.NEXT_PUBLIC_APP_URL || request.url).origin
  if (request.headers.get('sec-fetch-site') === 'cross-site' || (origin && origin !== expected))
    throw ApiError.forbidden('Request origin refused')
  if (
    request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
  )
    throw ApiError.badRequest('JSON request required')
}
function errorResponse(error: unknown) {
  if (error instanceof InstitutionExitError) {
    const status =
      error.kind === 'scope_denied'
        ? 403
        : error.kind === 'not_found'
          ? 404
          : error.kind === 'integrity_unavailable'
            ? 503
            : 409
    return NextResponse.json({ error: error.kind }, { status, headers })
  }
  let cause = error as { code?: string; cause?: unknown } | null
  for (let n = 0; cause && n < 10; n++, cause = cause.cause as typeof cause)
    if (['42P01', '42703'].includes(String(cause.code)))
      return NextResponse.json(
        { error: 'Institution-exit metadata is not provisioned on this release' },
        { status: 501, headers },
      )
  if (error instanceof ZodError) throw ApiError.fromZod(error)
  if (error instanceof SyntaxError) throw ApiError.badRequest('Invalid request cursor')
  throw error
}
/** withApi establishes the existing verified canonical bridge through transaction commit. */
export async function institutionExitHandler(
  action: InstitutionExitAction,
  ctx: Pick<ApiContext, 'userId' | 'organizationId' | 'request' | 'body' | 'params'>,
) {
  try {
    transport(ctx.request)
    if (!ctx.userId || !ctx.organizationId) throw ApiError.unauthorized()
    const actor: InstitutionExitActor = { userId: ctx.userId, organizationId: ctx.organizationId }
    // The platform branch is an operator-metadata action in PLATFORM_ORG, never title-only customer access.
    if (actor.organizationId === PLATFORM_ORGANIZATION_ID)
      await requirePlatformStaffAuthority(actor, 'platform.organization.manage')
    const value = await withRLSContext(
      { organizationId: actor.organizationId, userId: actor.userId },
      async (tx) => {
        if (action === 'open') return openInstitutionExitIn(tx, actor, ctx.body)
        if (action === 'list') {
          const raw = new URL(ctx.request.url).searchParams.get('cursor')
          if (raw && raw.length > 512) throw ApiError.badRequest('Invalid cursor')
          const cursor = raw
            ? institutionExitCursor.parse(
                JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')),
              )
            : undefined
          return listInstitutionExitsIn(tx, actor, cursor)
        }
        const id = z.string().uuid().parse(ctx.params.id).toLowerCase()
        if (action === 'read') return readInstitutionExitIn(tx, actor, id)
        if (action === 'assess') return assessInstitutionExitIn(tx, actor, id, ctx.body)
        if (action === 'checkpoint') return checkpointInstitutionExitIn(tx, actor, id, ctx.body)
        if (action === 'selected-receipt')
          return recordSelectedCaseReceiptIn(tx, actor, id, ctx.body)
        if (action === 'observe-case') return observeInstitutionExitCaseIn(tx, actor, id, ctx.body)
        if (action === 'cancel') {
          operationInput.parse(ctx.body)
          return cancelInstitutionExitIn(tx, actor, id)
        }
        throw ApiError.badRequest('Unsupported institution-exit action')
      },
    )
    return NextResponse.json(value, { status: action === 'open' ? 201 : 200, headers })
  } catch (error) {
    return errorResponse(error)
  }
}
export function institutionExitRoute(action: InstitutionExitAction) {
  return withApi({ auth: { required: true }, bodyLimitBytes: 16384 }, (ctx) =>
    institutionExitHandler(action, ctx),
  )
}
