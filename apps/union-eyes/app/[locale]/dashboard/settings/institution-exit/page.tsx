import { withCanonicalApiContext } from '@/lib/auth/canonical-context'
import { getCurrentUser } from '@/lib/api-auth-guard'
import { ApiError } from '@/lib/api/framework'
import { requirePlatformStaffAuthority } from '@/lib/platform/platform-staff'
import { PLATFORM_ORGANIZATION_ID } from '@/lib/authority/platform-organization'
import { InstitutionExitPanel } from '@/components/institution-exit/institution-exit-panel'
export const dynamic = 'force-dynamic'
export default function InstitutionExitPage({ params }: { params: Promise<{ locale: string }> }) {
  return withCanonicalApiContext(async () => {
    const user = await getCurrentUser()
    if (!user?.id || !user.organizationId) throw ApiError.unauthorized()
    const identity = { userId: user.id, organizationId: user.organizationId },
      platformMetadata = user.organizationId === PLATFORM_ORGANIZATION_ID
    if (platformMetadata)
      await requirePlatformStaffAuthority(identity, 'platform.organization.manage')
    const { locale } = await params
    return (
      <InstitutionExitPanel
        identity={identity}
        platformMetadata={platformMetadata}
        locale={locale === 'fr' ? 'fr' : 'en'}
      />
    )
  })
}
