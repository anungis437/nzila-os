import { withCanonicalApiContext } from '@/lib/auth/canonical-context'
import { NextResponse } from 'next/server'
import { getCaseActor } from '@/lib/cases/case-authorization'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { getTenantExitRequestIn } from '@/lib/tenant-exit/service'
import { EXIT_PRIVATE_HEADERS, tenantExitErrorResponse } from '@/lib/tenant-exit/http'
async function handleGET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await getCaseActor(),
      { id } = await params
    return NextResponse.json(await withRLSContext((tx) => getTenantExitRequestIn(tx, actor, id)), {
      headers: EXIT_PRIVATE_HEADERS,
    })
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
