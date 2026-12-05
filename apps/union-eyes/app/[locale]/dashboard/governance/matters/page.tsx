import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getLocale } from 'next-intl/server'
import { PageHeading } from '@/components/dashboard/page-heading'
import { GovernedMatterConsole } from '@/components/governed-matters/matter-console'
import { requireUser } from '@/lib/api-auth-guard'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Governed matters | UnionEyes',
  description: 'Confidential governed matters kept apart from grievances: discipline, disputes, releases, notices, referrals and member services.',
}

/** The page decides nothing: every read and write is decided by /api/governed-matters/**, its storage guards and the kernel. */
export default async function GovernedMattersPage() {
  let user: Awaited<ReturnType<typeof requireUser>>
  try {
    user = await requireUser()
  } catch {
    redirect('/login')
  }
  if (!user.organizationId) redirect('/dashboard')
  const french = (await getLocale()) === 'fr-CA'
  return (
    <div className="flex flex-col gap-4 p-4 md:p-6">
      <PageHeading
        eyebrow={french ? 'Gouvernance' : 'Governance'}
        title={french ? 'Dossiers régis' : 'Governed matters'}
        description={french
          ? 'Dossiers confidentiels distincts des griefs. Seules les parties d’un dossier le voient; chaque décision exige le pouvoir adopté par l’organisation et le mandat de la personne qui décide.'
          : 'Confidential matters kept apart from grievances. Only a matter’s parties see it; every decision needs the authority the organization adopted and the decider’s own mandate.'}
      />
      <GovernedMatterConsole key={`${user.organizationId}:${user.userId}`} organizationId={user.organizationId} userId={user.userId} />
    </div>
  )
}
