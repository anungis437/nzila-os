/** Resolve a governed inbound business-person link through the actual base directory.
 * This is identity verification only; it creates no membership, assignment or represented rights.
 */
import {activeMembershipSource} from './active-membership-source'
import type {MembershipSource} from './facts'
import type {SqlExecutor} from './executor'
import {isPrincipalId,isUuid} from './executor'
import {canonicalMemberForInboundWrite,type DirectoryPersonIdentity} from '../represented-member-identity'
export async function resolveInboundCanonicalMember(exec:SqlExecutor,organizationId:string,directoryId:string,
 memberships:MembershipSource=activeMembershipSource):Promise<string|null>{
 if(!isUuid(organizationId)||!isUuid(directoryId))return null
 const read=async()=>{
  const result=await exec.query<{id:string;organization_id:string;user_id:string;status:string;deleted_at:unknown|null}>(
   `SELECT id::text,organization_id::text,user_id,status,deleted_at FROM public.organization_members
     WHERE organization_id=$1::uuid AND (id=$2::uuid OR user_id IN
       (SELECT user_id FROM public.organization_members WHERE organization_id=$1::uuid AND id=$2::uuid))`,[organizationId,directoryId])
  return result.rows.map((r):DirectoryPersonIdentity=>({id:r.id,organizationId:r.organization_id,userId:r.user_id,status:r.status,deletedAt:r.deleted_at}))
 }
 const preliminary=await read(),targets=preliminary.filter(r=>r.id===directoryId)
 if(targets.length!==1||!isPrincipalId(targets[0].userId))return null
 const principal=targets[0].userId
 // Existing canonical standing/relationship writers serialize on this actual principal.
 await exec.query(`SELECT pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||$1,0))`,[principal])
 const directoryRows=await read()
 const current=await memberships(exec,organizationId,[principal])
 return canonicalMemberForInboundWrite({organizationId,directoryId,directoryRows,canonicalMemberships:current})
}
