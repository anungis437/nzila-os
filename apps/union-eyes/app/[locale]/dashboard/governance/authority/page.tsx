import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getLocale } from 'next-intl/server'
import { PageHeading } from '@/components/dashboard/page-heading'
import { AuthorityConsole } from '@/components/governance/authority-console'
import { requireUser } from '@/lib/api-auth-guard'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Governance authority | UnionEyes',
  description: 'Issuance rules, mandates, approvals, delegations, recusals, succession, trusteeships, policies and steward appointments.',
}

/**
 * The page decides nothing: it mounts the console for the authenticated principal in their bound organization, and every
 * read and write is decided by the authority kernel behind /api/governance/authority/** (a title never grants authority).
 */
export default async function GovernanceAuthorityPage() {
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
        title={french ? 'Pouvoirs de gouvernance' : 'Governance authority'}
        description={french
          ? 'Règles d’attribution, mandats, approbations, délégations, récusations, successions, tutelles, politiques et nominations. Chaque décision est prise par le noyau d’autorité; cette page n’accorde rien par elle-même.'
          : 'Issuance rules, mandates, approvals, delegations, recusals, succession, trusteeships, policies and appointments. Every decision is made by the authority kernel; this page grants nothing by itself.'}
      />
      <AuthorityConsole key={`${user.organizationId}:${user.userId}`} organizationId={user.organizationId} userId={user.userId} />
    </div>
  )
}
