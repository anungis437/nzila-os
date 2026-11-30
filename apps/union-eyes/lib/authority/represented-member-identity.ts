/** Shared formal-person identity rules. Identity facts are NOT case authority; the unchanged kernel still decides access.
 * No row is updated, no UUID is manufactured, and no imported business-person reference becomes a login by equality.
 */
import type {MembershipStatus} from './ontology'
import {isPrincipalId,isUuid} from './store/executor'
export interface DirectoryPersonIdentity {id:string;organizationId:string;userId:string;status:string;deletedAt:unknown|null}
export type CanonicalPersonStanding={organizationId:string;userId:string}&(
 {memberActive:boolean;userActive:boolean;lifecycleState:string}|{status:MembershipStatus})
const currentStanding=(m:CanonicalPersonStanding)=>'status' in m?m.status==='active':m.memberActive&&m.userActive&&m.lifecycleState==='active' 
export interface FormalPersonIdentityInput {
 organizationId:string;canonicalUserId:string|null;legacyGrievantId:string|null;importBusinessProvenance:boolean;
 directoryRows:readonly DirectoryPersonIdentity[];canonicalMemberships:readonly CanonicalPersonStanding[]
}
export interface FormalPersonIdentityResolution {
 identityLineageSha256?:string|null;
 consistent:boolean;principalUserId:string|null;knownCanonicalUserId:string|null;
 basis:'explicit_canonical'|'verified_legacy_canonical'|'governed_reconciliation'|'unresolved';currentCanonicalStanding:boolean;
 reason:'person_identity_requires_review'|'invalid_identity'|'conflicting_legacy_identity'|'ambiguous_directory_identity'|'canonical_standing_not_current'|'unresolved_business_reference'|null
}
const unresolved=(reason:FormalPersonIdentityResolution['reason'],consistent=true,known:string|null=null):FormalPersonIdentityResolution=>
 ({consistent,principalUserId:null,knownCanonicalUserId:known,basis:'unresolved',currentCanonicalStanding:false,reason})
export function resolveFormalRepresentedIdentity(i:FormalPersonIdentityInput):FormalPersonIdentityResolution{
 if(!isUuid(i.organizationId)||(i.canonicalUserId!==null&&!isPrincipalId(i.canonicalUserId))
  ||(i.legacyGrievantId!==null&&!isUuid(i.legacyGrievantId)))return unresolved('invalid_identity',false)
 const live=(user:string)=>{
  const records=i.canonicalMemberships.filter(m=>m.organizationId===i.organizationId&&m.userId===user)
  return records.length===1&&currentStanding(records[0])
 }
 const directory=(user:string)=>i.directoryRows.filter(r=>r.organizationId===i.organizationId&&r.userId===user)
 const active=(row:DirectoryPersonIdentity)=>isUuid(row.id)&&row.status==='active'&&row.deletedAt===null
 const collision=(legacy:string,canonical:string)=>i.directoryRows.some(r=>r.id===legacy&&(r.organizationId!==i.organizationId||r.userId!==canonical))
 if(i.canonicalUserId!==null){
  const canonical=i.canonicalUserId,legacy=i.legacyGrievantId,rows=directory(canonical)
  if(rows.length>1)return unresolved('ambiguous_directory_identity',false,canonical)
  if(legacy!==null){
   if(collision(legacy,canonical))return unresolved('conflicting_legacy_identity',false,canonical)
   const samePersonDirectory=rows.length===1&&active(rows[0])&&rows[0].id===legacy
   const existingCanonicalUuid=legacy===canonical&&!i.importBusinessProvenance
   if(!samePersonDirectory&&!existingCanonicalUuid)return unresolved('conflicting_legacy_identity',false,canonical)
  }
  // Inactive canonical accounts do not erase identity/history or the staff's own case authority.
  // They produce no currently eligible represented-member principal.
  const current=live(canonical)
  return{consistent:true,principalUserId:current?canonical:null,knownCanonicalUserId:canonical,basis:'explicit_canonical',
   currentCanonicalStanding:current,reason:current?null:'canonical_standing_not_current'}
 }
 const legacy=i.legacyGrievantId
 if(legacy===null||i.importBusinessProvenance)return unresolved('unresolved_business_reference')
 if(collision(legacy,legacy))return unresolved('conflicting_legacy_identity')
 const rows=directory(legacy)
 if(rows.length>1)return unresolved('ambiguous_directory_identity')
 if(rows.length!==1||!active(rows[0]))return unresolved('unresolved_business_reference')
 if(!live(legacy))return unresolved('canonical_standing_not_current',true,legacy)
 return{consistent:true,principalUserId:legacy,knownCanonicalUserId:legacy,basis:'verified_legacy_canonical',currentCanonicalStanding:true,reason:null}
}
/** A governed producer can name a person ONLY from its already resolved source directory UUID.
 * Both the business link and actual active canonical account/membership are rechecked; no email/name lookup is used.
 */
export function canonicalMemberForInboundWrite(input:{organizationId:string;directoryId:string;directoryRows:readonly DirectoryPersonIdentity[];
 canonicalMemberships:readonly CanonicalPersonStanding[]}):string|null{
 if(!isUuid(input.organizationId)||!isUuid(input.directoryId))return null
 const rows=input.directoryRows.filter(r=>r.organizationId===input.organizationId&&r.id===input.directoryId)
 if(rows.length!==1||rows[0].status!=='active'||rows[0].deletedAt!==null||!isPrincipalId(rows[0].userId))return null
 const sameUser=input.directoryRows.filter(r=>r.organizationId===input.organizationId&&r.userId===rows[0].userId)
 const memberships=input.canonicalMemberships.filter(m=>m.organizationId===input.organizationId&&m.userId===rows[0].userId)
 return sameUser.length===1&&memberships.length===1&&currentStanding(memberships[0])?rows[0].userId:null
}
