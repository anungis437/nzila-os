/** Representation identity only. Success confers no case, office, disclosure or file permission. */
import {isUuid} from '@/lib/authority/store/executor'
import {resolveFormalRepresentedIdentity,type DirectoryPersonIdentity,type CanonicalPersonStanding} from '@/lib/authority/represented-member-identity'
export type RepresentedDirectoryIdentity=DirectoryPersonIdentity
export interface RepresentedCaseIdentity {organizationId:string;representedMemberUserId:string|null;grievantId:string|null}
export type RepresentedPersonIdentityResult={ok:true;canonicalUserId:string;representedPersonId:string;basis:'canonical_uuid_legacy'|'base_directory'}
 |{ok:false;reason:'invalid_identity'|'conflicting_legacy_identity'|'missing_or_ambiguous_directory_identity'}
export function resolveRepresentedPersonIdentity(input:{caseIdentity:RepresentedCaseIdentity;representedPersonId:string;
 directoryRows:readonly RepresentedDirectoryIdentity[];canonicalMemberships:readonly CanonicalPersonStanding[]}):RepresentedPersonIdentityResult{
 if(!isUuid(input.representedPersonId))return{ok:false,reason:'invalid_identity'}
 const c=input.caseIdentity,resolved=resolveFormalRepresentedIdentity({organizationId:c.organizationId,canonicalUserId:c.representedMemberUserId,
  legacyGrievantId:c.grievantId,importBusinessProvenance:false,directoryRows:input.directoryRows,canonicalMemberships:input.canonicalMemberships})
 if(!resolved.consistent)return{ok:false,reason:resolved.reason==='invalid_identity'?'invalid_identity':'conflicting_legacy_identity'}
 if(!resolved.principalUserId)return{ok:false,reason:'missing_or_ambiguous_directory_identity'}
 if(c.grievantId===resolved.principalUserId&&c.grievantId===input.representedPersonId)
  return{ok:true,canonicalUserId:resolved.principalUserId,representedPersonId:input.representedPersonId,basis:'canonical_uuid_legacy'}
 const rows=input.directoryRows.filter(r=>r.organizationId===c.organizationId&&r.userId===resolved.principalUserId)
 if(rows.length!==1||rows[0].id!==input.representedPersonId||rows[0].deletedAt!==null||rows[0].status!=='active')
  return{ok:false,reason:'missing_or_ambiguous_directory_identity'}
 return{ok:true,canonicalUserId:resolved.principalUserId,representedPersonId:rows[0].id,basis:'base_directory'}
}
