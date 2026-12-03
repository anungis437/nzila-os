import {withCanonicalApiContext} from '@/lib/auth/canonical-context'
export const dynamic='force-dynamic'
import {requireUser} from '@/lib/api-auth-guard'
import {redirect} from 'next/navigation'
import {withRLSContext} from '@/lib/db/with-rls-context'
import {organizationMemberAdminIn} from '@/lib/membership/lifecycle/service'
import {MemberLifecycleError} from '@/lib/membership/lifecycle/errors'
import {MemberCaseIdentityReviewQueue} from '@/components/authority/case-person-review-console'
/** No case narratives or a numeric role floor. The same canonical member-admin scope
 * used by the mutation API independently admits this verification workspace. */
export default async function MemberCaseIdentityReviewPage(){
 return withCanonicalApiContext(async()=>{
 const user=await requireUser()
 if(!user.organizationId)redirect('/dashboard')
 try{await withRLSContext({organizationId:user.organizationId},tx=>organizationMemberAdminIn(tx,{organizationId:user.organizationId!,actorUserId:user.userId}))}
 catch(e){if(e instanceof MemberLifecycleError&&e.status===403)redirect('/dashboard');throw e}
 return <MemberCaseIdentityReviewQueue organizationId={user.organizationId} actorUserId={user.userId}/>
 })
}
