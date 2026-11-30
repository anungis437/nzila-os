import { NextResponse } from 'next/server'
import { ZodError } from 'zod'
import { readBoundedJson, RequestBodyTooLargeError } from '@/lib/api/bounded-json'
import { caseAuthorizationResponse } from '@/lib/cases/case-authorization'
import { authorizationDenialResponse } from '@/lib/api/authorization-denial'
import { TenantExitError } from './service'
export const EXIT_PRIVATE_HEADERS = {
  'Cache-Control': 'private, no-store',
  Pragma: 'no-cache',
  'X-Content-Type-Options': 'nosniff',
}
export class TenantExitHttpError extends Error {
  constructor(readonly status: number) {
    super('Tenant exit request refused')
  }
}
export async function readTenantExitJson(request: Request) {
  const type = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (type !== 'application/json') throw new TenantExitHttpError(415)
  const origin = request.headers.get('origin'),
    configured = process.env.NEXT_PUBLIC_APP_URL
  const expected = new URL(configured || request.url).origin
  if (request.headers.get('sec-fetch-site') === 'cross-site' || (origin && origin !== expected))
    throw new TenantExitHttpError(403)
  return readBoundedJson(request, 16384)
}
export function tenantExitErrorResponse(error: unknown) {
  if (error instanceof TenantExitHttpError)
    return NextResponse.json(
      { error: 'Request origin or content type refused' },
      { status: error.status, headers: EXIT_PRIVATE_HEADERS },
    )
  if (error instanceof RequestBodyTooLargeError)
    return NextResponse.json(
      { error: 'Request body is too large' },
      { status: 413, headers: EXIT_PRIVATE_HEADERS },
    )
  if (
    error instanceof RangeError &&
    /^TENANT_EXIT_(SOURCE|ARTIFACT)_SIZE|^TENANT_EXIT_SOURCE_TOO_LARGE/.test(error.message)
  )
    return NextResponse.json(
      { error: 'This selected scope exceeds the bounded export size. No partial file was saved.' },
      { status: 413, headers: EXIT_PRIVATE_HEADERS },
    )
  if (error instanceof RangeError && error.message === 'TENANT_EXIT_CANDIDATE_SCAN_BOUND_EXCEEDED')
    return NextResponse.json(
      {
        error:
          'The authorized case search exceeds this bounded page. No case details were released.',
      },
      { status: 503, headers: EXIT_PRIVATE_HEADERS },
    )
  if (error instanceof ZodError || error instanceof SyntaxError)
    return NextResponse.json(
      { error: 'Invalid tenant exit request' },
      { status: 400, headers: EXIT_PRIVATE_HEADERS },
    )
  let cause: unknown = error
  for (let depth = 0; depth < 8 && cause && typeof cause === 'object'; depth++) {
    if (['42P01', '42703'].includes(String((cause as { code?: string }).code)))
      return NextResponse.json(
        {
          error: 'Selected-case exports are not provisioned on this release',
          code: 'TENANT_EXIT_NOT_PROVISIONED',
        },
        { status: 501, headers: EXIT_PRIVATE_HEADERS },
      )
    cause = (cause as { cause?: unknown }).cause
  }
  if (error instanceof TenantExitError) {
    const status =
      error.kind === 'not_found' ? 404 : error.kind === 'artifact_unavailable' ? 503 : 409
    return NextResponse.json({ error: error.kind }, { status, headers: EXIT_PRIVATE_HEADERS })
  }
  return (
    caseAuthorizationResponse(error) ??
    authorizationDenialResponse(error) ??
    NextResponse.json(
      { error: 'Tenant exit request could not be completed' },
      { status: 500, headers: EXIT_PRIVATE_HEADERS },
    )
  )
}
