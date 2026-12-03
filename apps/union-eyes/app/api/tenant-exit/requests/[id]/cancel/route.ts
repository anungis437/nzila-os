import { withCanonicalApiContext } from '@/lib/auth/canonical-context'
import { NextResponse } from 'next/server'
import { getCaseActor } from '@/lib/cases/case-authorization'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { cancelTenantExitRequestIn } from '@/lib/tenant-exit/service'
import {
  EXIT_PRIVATE_HEADERS,
  tenantExitErrorResponse,
  readTenantExitJson,
} from '@/lib/tenant-exit/http'
async function handlePOST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await readTenantExitJson(request)
    const actor = await getCaseActor(),
      { id } = await params
    return NextResponse.json(
      await withRLSContext((tx) => cancelTenantExitRequestIn(tx, actor, id)),
      { headers: EXIT_PRIVATE_HEADERS },
    )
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
