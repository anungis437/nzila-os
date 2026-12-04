import { withCanonicalApiContext } from '@/lib/auth/canonical-context'
import { NextResponse } from 'next/server'
import { getCaseActor } from '@/lib/cases/case-authorization'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { downloadTenantExitArtifactIn } from '@/lib/tenant-exit/service'
import { requireEntitlement } from '@/services/platform-economics/entitlement-guard'
import { EXIT_PRIVATE_HEADERS, tenantExitErrorResponse } from '@/lib/tenant-exit/http'
async function handleGET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await getCaseActor(),
      { id } = await params
    await requireEntitlement(actor.organizationId, 'grievance_case_suite')
    const value = await withRLSContext((tx) => downloadTenantExitArtifactIn(tx, actor, id))
    return new NextResponse(new Uint8Array(value.bytes), {
      headers: {
        ...EXIT_PRIVATE_HEADERS,
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="selected-case-export-${value.artifactId}.json"`,
        'X-Exit-Request-Id': id,
        'X-Exit-Artifact-Id': value.artifactId,
        'X-Artifact-Sha256': value.sha256,
        'X-Exit-Download-Receipt': value.downloadToken,
        'Content-Digest': `sha-256=:${Buffer.from(value.sha256, 'hex').toString('base64')}:`,
      },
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
