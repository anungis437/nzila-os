import { withCanonicalApiContext } from '@/lib/auth/canonical-context'
import { NextResponse } from 'next/server'
import { getCaseActor } from '@/lib/cases/case-authorization'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { acknowledgeTenantExitTransferIn } from '@/lib/tenant-exit/service'
import { tenantExitTransferSchema } from '@/lib/tenant-exit/contract'
import { requireEntitlement } from '@/services/platform-economics/entitlement-guard'
import {
  EXIT_PRIVATE_HEADERS,
  tenantExitErrorResponse,
  readTenantExitJson,
} from '@/lib/tenant-exit/http'
async function handlePOST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await getCaseActor(),
      { id } = await params,
      input = tenantExitTransferSchema.parse(await readTenantExitJson(request))
    await requireEntitlement(actor.organizationId, 'grievance_case_suite')
    return NextResponse.json(
      await withRLSContext((tx) => acknowledgeTenantExitTransferIn(tx, actor, id, input)),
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
