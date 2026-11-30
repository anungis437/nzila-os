import { withCanonicalApiContext } from '@/lib/auth/canonical-context'
import { getCaseActor } from '@/lib/cases/case-authorization'
import { TenantExitPanel } from '@/components/tenant-exit/tenant-exit-panel'
export const dynamic = 'force-dynamic'
async function tenantExitPageInCanonicalScope({ params }: { params: Promise<{ locale: string }> }) {
  const actor = await getCaseActor(),
    { locale } = await params
  return (
    <TenantExitPanel
      identity={{ organizationId: actor.organizationId, userId: actor.userId }}
      locale={locale === 'fr' ? 'fr' : 'en'}
    />
  )
}

export default function TenantExitPage(...args: Parameters<typeof tenantExitPageInCanonicalScope>) {
  return withCanonicalApiContext(() => tenantExitPageInCanonicalScope(...args))
}
