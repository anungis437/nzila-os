import {withCanonicalApiContext} from '@/lib/auth/canonical-context'
import {requireUser} from '@/lib/api-auth-guard'
import {redirect} from 'next/navigation'
import {RecipientSharingCodeConsole} from '@/components/procedure/external-recipient-console'
import {ExternalPacketInbox} from '@/components/procedure/external-packet-console'
export const dynamic='force-dynamic'
/** Own identity sharing only. Every API independently proves the real current
 * canonical principal, selected organization and verified membership/contact. */
export default async function RecipientIdentitySharingPage(){
 return withCanonicalApiContext(async()=>{
  const user=await requireUser();if(!user.organizationId)redirect('/dashboard')
  return <div className="space-y-5"><RecipientSharingCodeConsole organizationId={user.organizationId} actorUserId={user.userId}/><ExternalPacketInbox organizationId={user.organizationId} actorUserId={user.userId}/></div>
 })
}
