/** Frozen red/green identity contract; native invitation/SQL proof remains separately required. */
import {randomUUID} from 'node:crypto'
import {expect,it} from 'vitest'
import {resolveFormalRepresentedIdentity,canonicalMemberForInboundWrite,type FormalPersonIdentityInput} from '../represented-member-identity'
const org=randomUUID(),foreign=randomUUID(),person=randomUUID(),textUser='canonical:real-text-member',uuidUser=randomUUID()
const directory=(user=textUser,id:string=person)=>({id,organizationId:org,userId:user,status:'active',deletedAt:null})
const membership=(user=textUser)=>({organizationId:org,userId:user,memberActive:true,userActive:true,lifecycleState:'active'})
const input=(user:string|null=textUser):FormalPersonIdentityInput=>({organizationId:org,canonicalUserId:user,legacyGrievantId:null,
 importBusinessProvenance:false,directoryRows:[directory(user??textUser)],canonicalMemberships:[membership(user??textUser)]})
it.each([{label:'opaque text',user:textUser},{label:'UUID-shaped',user:uuidUser}])('binds an explicit $label canonical principal to the exact same-org business person UUID',({user})=>{
 const x=input(user);x.legacyGrievantId=person
 expect(resolveFormalRepresentedIdentity(x)).toMatchObject({consistent:true,principalUserId:user,basis:'explicit_canonical',currentCanonicalStanding:true})
 expect(canonicalMemberForInboundWrite({organizationId:org,directoryId:person,directoryRows:x.directoryRows,canonicalMemberships:x.canonicalMemberships})).toBe(user)
})
it('preserves positively verified canonical-UUID legacy fallback and refuses an unproven UUID string',()=>{
 const x=input(null);x.legacyGrievantId=uuidUser;x.directoryRows=[directory(uuidUser)];x.canonicalMemberships=[membership(uuidUser)]
 expect(resolveFormalRepresentedIdentity(x)).toMatchObject({consistent:true,principalUserId:uuidUser,basis:'verified_legacy_canonical'})
 expect(resolveFormalRepresentedIdentity({...x,directoryRows:[]}).principalUserId).toBeNull()
 expect(resolveFormalRepresentedIdentity({...x,canonicalMemberships:[]}).principalUserId).toBeNull()
})
it('does not recertify old imported business references or grant a collided canonical UUID membership',()=>{
 const x=input(null);x.legacyGrievantId=uuidUser;x.directoryRows=[directory(uuidUser),directory('another-person',uuidUser)];x.canonicalMemberships=[membership(uuidUser)]
 expect(resolveFormalRepresentedIdentity(x).principalUserId).toBeNull()
 expect(resolveFormalRepresentedIdentity({...x,directoryRows:[directory(uuidUser)],importBusinessProvenance:true}).principalUserId).toBeNull()
 expect(resolveFormalRepresentedIdentity({...input(null),legacyGrievantId:person}).principalUserId).toBeNull()
})
it('refuses foreign directory IDs, conflicting legacy people and ambiguous directory/canonical links',()=>{
 const x={...input(),legacyGrievantId:person}
 expect(resolveFormalRepresentedIdentity({...x,directoryRows:[{...directory(),organizationId:foreign}]})).toMatchObject({consistent:false,principalUserId:null})
 expect(resolveFormalRepresentedIdentity({...x,directoryRows:[directory(),directory(textUser,randomUUID())]})).toMatchObject({consistent:false,principalUserId:null})
 expect(resolveFormalRepresentedIdentity({...x,legacyGrievantId:randomUUID()})).toMatchObject({consistent:false,principalUserId:null})
 expect(resolveFormalRepresentedIdentity({...x,canonicalMemberships:[membership(),membership()]}).principalUserId).toBeNull()
 expect(canonicalMemberForInboundWrite({organizationId:org,directoryId:person,directoryRows:[{...directory(),organizationId:foreign}],canonicalMemberships:[membership()]})).toBeNull()
})
it.each(['member','user','lifecycle','directory'] as const)('checks canonical standing and refuses new producer binding after %s loss',kind=>{
 const x=input();if(kind==='member')x.canonicalMemberships=[{...membership(),memberActive:false}]
 if(kind==='user')x.canonicalMemberships=[{...membership(),userActive:false}]
 if(kind==='lifecycle')x.canonicalMemberships=[{...membership(),lifecycleState:'removed'}]
 if(kind==='directory')x.directoryRows=[{...directory(),status:'inactive'}]
 if(kind!=='directory')expect(resolveFormalRepresentedIdentity(x)).toMatchObject({consistent:true,principalUserId:null,knownCanonicalUserId:textUser})
 expect(canonicalMemberForInboundWrite({organizationId:org,directoryId:person,directoryRows:x.directoryRows,canonicalMemberships:x.canonicalMemberships})).toBeNull()
})

it('accepts the existing canonical MembershipSource status projection without inventing raw auth fields',()=>{
 const x=input();x.canonicalMemberships=[{organizationId:org,userId:textUser,status:'active'}]
 expect(canonicalMemberForInboundWrite({organizationId:org,directoryId:person,directoryRows:x.directoryRows,canonicalMemberships:x.canonicalMemberships})).toBe(textUser)
 x.canonicalMemberships=[{organizationId:org,userId:textUser,status:'inactive'}]
 expect(canonicalMemberForInboundWrite({organizationId:org,directoryId:person,directoryRows:x.directoryRows,canonicalMemberships:x.canonicalMemberships})).toBeNull()
})
