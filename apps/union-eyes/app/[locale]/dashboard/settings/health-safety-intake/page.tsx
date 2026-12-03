import {notFound} from 'next/navigation'
import {requireUser} from '@/lib/api-auth-guard'
import {withRLSContext} from '@/lib/db/with-rls-context'
import {requireOperationalAdministrator} from '@/lib/operations/control-authority'
import {OperationalControlError} from '@/lib/operations/control-contract'
import {IntakeFollowupQueue} from '@/components/health-safety/IntakeFollowupQueue'
import {withCanonicalApiContext} from '@/lib/auth/canonical-context'
export const dynamic='force-dynamic'
export default async function HealthSafetyIntakePage(){
 return withCanonicalApiContext(async()=>{
  const user=await requireUser()
  if(!user.organizationId)notFound()
  try{await withRLSContext({organizationId:user.organizationId,userId:user.userId},tx=>requireOperationalAdministrator(tx,{organizationId:user.organizationId!,userId:user.userId}))}
  catch(error){if(error instanceof OperationalControlError&&error.code==='forbidden')notFound();throw error}
  return <IntakeFollowupQueue/>
 })
}
