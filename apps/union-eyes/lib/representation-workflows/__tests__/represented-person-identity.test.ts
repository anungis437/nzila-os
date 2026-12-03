/** Pure identity contract: real invitation/canonical session and SQL integration remain separate mandatory proofs. */
import {randomUUID} from 'node:crypto'
import {expect,it} from 'vitest'
import {resolveRepresentedPersonIdentity,type RepresentedCaseIdentity} from '../represented-person-identity'
const org=randomUUID(),other=randomUUID(),directoryId=randomUUID(),canonical='user_text:controlled-member'
const c:RepresentedCaseIdentity={organizationId:org,representedMemberUserId:canonical,grievantId:null}
const standing=(user=canonical)=>[{organizationId:org,userId:user,memberActive:true,userActive:true,lifecycleState:'active'}]
const row={id:directoryId,organizationId:org,userId:canonical,deletedAt:null,status:'active'}
it('maps the real base directory UUID to an exact canonical text user without casting the user or granting authority',()=>{
 expect(resolveRepresentedPersonIdentity({caseIdentity:c,representedPersonId:directoryId,directoryRows:[row],canonicalMemberships:standing()}))
  .toEqual({ok:true,canonicalUserId:canonical,representedPersonId:directoryId,basis:'base_directory'})
 const uuidUser=randomUUID()
 expect(resolveRepresentedPersonIdentity({caseIdentity:{...c,representedMemberUserId:uuidUser},representedPersonId:directoryId,
  directoryRows:[{...row,userId:uuidUser}],canonicalMemberships:standing(uuidUser)})).toEqual({ok:true,canonicalUserId:uuidUser,representedPersonId:directoryId,basis:'base_directory'})
})
it('preserves the exact prior canonical-UUID legacy binding and never fabricates a business UUID from text',()=>{
 const user=randomUUID()
 expect(resolveRepresentedPersonIdentity({caseIdentity:{...c,representedMemberUserId:user,grievantId:user},representedPersonId:user,directoryRows:[],canonicalMemberships:standing(user)}))
  .toEqual({ok:true,canonicalUserId:user,representedPersonId:user,basis:'canonical_uuid_legacy'})
 expect(resolveRepresentedPersonIdentity({caseIdentity:c,representedPersonId:canonical,directoryRows:[row],canonicalMemberships:standing()})).toEqual({ok:false,reason:'invalid_identity'})
})
it('refuses foreign, stale, removed, unlinked, duplicate and conflicting legacy identities',()=>{
 for(const rows of [[],[{...row,organizationId:other}],[{...row,userId:'another'}],[{...row,status:'inactive'}],
   [{...row,deletedAt:new Date()}],[row,{...row,id:randomUUID()}],[{...row,id:randomUUID()}]])
  expect(resolveRepresentedPersonIdentity({caseIdentity:c,representedPersonId:directoryId,directoryRows:rows,canonicalMemberships:standing()}).ok).toBe(false)
 expect(resolveRepresentedPersonIdentity({caseIdentity:{...c,grievantId:randomUUID()},representedPersonId:directoryId,directoryRows:[row],canonicalMemberships:standing()}))
  .toEqual({ok:false,reason:'conflicting_legacy_identity'})
 expect(resolveRepresentedPersonIdentity({caseIdentity:{...c,representedMemberUserId:null},representedPersonId:directoryId,directoryRows:[row],canonicalMemberships:standing()}).ok).toBe(false)
})
it('requires the authority UUID itself to name the unique directory record, even when a correct account row is also visible',()=>{
 const foreign={...row,id:randomUUID(),organizationId:other}
 expect(resolveRepresentedPersonIdentity({caseIdentity:c,representedPersonId:foreign.id,directoryRows:[row,foreign],canonicalMemberships:standing()}).ok).toBe(false)
})

it('recognizes a documented business UUID and explicit canonical text as the same person through actual directory linkage',()=>{
 expect(resolveRepresentedPersonIdentity({caseIdentity:{...c,grievantId:directoryId},representedPersonId:directoryId,directoryRows:[row],canonicalMemberships:standing()}))
  .toEqual({ok:true,canonicalUserId:canonical,representedPersonId:directoryId,basis:'base_directory'})
})
