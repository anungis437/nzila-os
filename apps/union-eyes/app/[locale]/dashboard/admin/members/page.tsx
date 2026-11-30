import {withCanonicalApiContext} from '@/lib/auth/canonical-context'
/**
 * Admin Members Management Page (server component wrapper)
 * Direct organization admins manage their own invitations. Platform support
 * retains its separately guarded console; a platform title grants no invite authority.
 */
export const dynamic = 'force-dynamic'

import { requireUser, hasMinRole } from '@/lib/api-auth-guard'
import { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import MembersConsole from '@/components/admin/members-console'
import OrganizationInvitations from '@/components/admin/organization-invitations'
import { MembershipTransferConsole } from '@/components/members/member-lifecycle-console'
import { Link } from '@/i18n/navigation'
import {withRLSContext} from '@/lib/db/with-rls-context'
import {organizationMemberAdminIn} from '@/lib/membership/lifecycle/service'
import {MemberLifecycleError} from '@/lib/membership/lifecycle/errors'
import { canManageOrganizationInvites } from '@nzila/platform-auth/invites'

type PageProps = {
  params: Promise<{ locale: string }>
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'adminMembersPage' })
  return {
    title: t('metaTitle'),
    description: t('metaDescription'),
  }
}

export default async function AdminMembersPage({params}: PageProps) {
 return withCanonicalApiContext(async()=>{
  const user = await requireUser()
  if (await canManageOrganizationInvites(user.userId, user.organizationId)){
    let canVerifyIdentity=false
    if(user.organizationId)try{
      await withRLSContext({organizationId:user.organizationId},tx=>organizationMemberAdminIn(tx,{organizationId:user.organizationId!,actorUserId:user.userId}))
      canVerifyIdentity=true
    }catch(error){if(!(error instanceof MemberLifecycleError&&error.status===403))throw error}
    const {locale}=await params
    return (
      <>
        <OrganizationInvitations />
        <MembershipTransferConsole />
        {canVerifyIdentity&&<Link href="/dashboard/admin/member-identity-reviews" className="inline-block rounded border px-4 py-2">{locale.startsWith('fr')?'Vérifier les liens d’identité proposés pour les dossiers':'Verify proposed case-person identity links'}</Link>}
      </>
    )
  }

  if (await hasMinRole('support_manager')) return <MembersConsole />
  redirect('/dashboard')
 })
}
