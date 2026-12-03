import { withCanonicalApiContext } from '@/lib/auth/canonical-context'
import { NextResponse } from 'next/server'
import { getCaseActor } from '@/lib/cases/case-authorization'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { createTenantExitRequestIn, listTenantExitRequestsIn } from '@/lib/tenant-exit/service'
import { tenantExitRequestSchema, tenantExitCursorSchema } from '@/lib/tenant-exit/contract'
import {
  EXIT_PRIVATE_HEADERS,
  tenantExitErrorResponse,
  readTenantExitJson,
} from '@/lib/tenant-exit/http'
async function handleGET(request: Request) {
  try {
    const actor = await getCaseActor(),
      url = new URL(request.url),
      cursor = url.searchParams.get('cursor')
    if (cursor && cursor.length > 512) throw new SyntaxError('Cursor too long')
    const page = cursor
      ? tenantExitCursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')))
      : undefined
    const result = await withRLSContext((tx) => listTenantExitRequestsIn(tx, actor, page))
    return NextResponse.json(result, { headers: EXIT_PRIVATE_HEADERS })
  } catch (error) {
    return tenantExitErrorResponse(error)
  }
}
async function handlePOST(request: Request) {
  try {
    const actor = await getCaseActor(),
      input = tenantExitRequestSchema.parse(await readTenantExitJson(request))
    const result = await withRLSContext((tx) => createTenantExitRequestIn(tx, actor, input))
    return NextResponse.json(result, { status: 201, headers: EXIT_PRIVATE_HEADERS })
  } catch (error) {
    return tenantExitErrorResponse(error)
  }
}

export async function GET(...args: Parameters<typeof handleGET>) {
  try {
    return await withCanonicalApiContext(() => handleGET(...args))
  } catch (error) {
    return tenantExitErrorResponse(error)
  }
}

export async function POST(...args: Parameters<typeof handlePOST>) {
  try {
    return await withCanonicalApiContext(() => handlePOST(...args))
  } catch (error) {
    return tenantExitErrorResponse(error)
  }
}
