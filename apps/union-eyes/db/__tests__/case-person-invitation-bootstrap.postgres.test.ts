/** Real invitation redemption/new-user/session services on an owned canonical clone, followed
 * by the actual accepted bearer and directory projection. Only Next cookie/request transport is
 * adapted; no new user, membership or accepted session is seeded or inferred from a mock.
 * No invitation/provider/inbox delivery, served browser or full117 adoption claim. */
import {randomUUID,createHash} from 'node:crypto'
import pg from 'pg'
import postgres from 'postgres'
import {drizzle} from 'drizzle-orm/postgres-js'
import {sql} from 'drizzle-orm'
import {UserRole} from '@/lib/auth/roles'
import {NextRequest} from 'next/server'
import {beforeAll,afterAll,describe,it,expect,vi} from 'vitest'
import {seedDeclaredCanonicalActor} from './native-declared-actor'
import {withNativeCanonicalActor,nativeActionUrl,installNativeBusinessContext} from '../../scripts/runtime/native-canonical-fixture'
import {withCanonicalTenantScope} from '@/lib/db/canonical-transaction-scope'
import {ensureOwnDirectoryProfile} from '@/lib/members/own-directory-profile'
import type {RLSTx} from '@/lib/db/with-rls-context'
import {serializeRawDates} from '@/db/driver-dates'
import {createInvite} from '../../../../packages/platform-auth/src/invites/service'
import {handleAcceptInvite} from '../../../../packages/platform-auth/src/invites/handlers'
import {withBearerOrgBinding,type AuthenticatedOrgBinding} from '../../../../packages/platform-auth/src/org-binding'

const transport=vi.hoisted(()=>({actor:null as null|{userId:string;orgId:string},cookie:null as string|null}))
vi.mock('../../../../packages/platform-auth/src/entra/server',()=>({auth:async()=>{
 if(!transport.actor)throw new Error('Native request transport has no validated actor');return transport.actor
}}))
vi.mock('next/headers',()=>({cookies:async()=>({get:()=>undefined,set:(name:string,value:string,options:{httpOnly?:boolean})=>{
 if(name!=='nzila_session'||options.httpOnly!==true)throw new Error('Unexpected accepted session transport')
 transport.cookie=value
}})}))
const URL=process.env.UE_AUTHORITY_COMBINED_URL,ORG=randomUUID(),ADMIN='invite-guard-admin:'+randomUUID()
describe.skipIf(!URL)('new invitation ordering with the real directory identity guard',()=>{
 let operator:pg.Client,client:ReturnType<typeof postgres>,database:ReturnType<typeof drizzle>
 let first:{userId:string;email:string;bearer:string},profileId:string
 const withAccepted=<T>(person:typeof first,work:(binding:AuthenticatedOrgBinding)=>Promise<T>)=>
  withBearerOrgBinding(person.bearer,{organizationId:ORG,expectedActorUserId:person.userId},work)
 const inBusiness=<T>(person:typeof first,work:(tx:RLSTx,binding:AuthenticatedOrgBinding)=>Promise<T>)=>withAccepted(person,binding=>database.transaction(async tx=>{
  await tx.execute(sql.raw('SET LOCAL ROLE union_eyes_runtime'))
  await installNativeBusinessContext(statement=>tx.execute(statement),binding)
  return withCanonicalTenantScope(tx as unknown as RLSTx,binding,scoped=>work(scoped,binding))
 }))
 const inviteNew=async()=>{
  const email='directory-guard-new-'+randomUUID()+'@example.test'
  expect((await operator.query('SELECT user_id FROM user_management.users WHERE email=$1',[email])).rowCount).toBe(0)
  const issued=await withNativeCanonicalActor(ADMIN,ORG,async binding=>{
   transport.actor={userId:binding.userId,orgId:binding.organizationId}
   try{return await createInvite({email,organizationId:binding.organizationId,invitedBy:binding.userId,role:'member'})}
   finally{transport.actor=null}
  })
  expect(issued.success).toBe(true);if(!issued.token)throw new Error('Invitation token was not returned by the actual service')
  transport.cookie=null
  const response=await handleAcceptInvite(new NextRequest('http://localhost/api/auth/accept-invite',{
   method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:issued.token,firstName:'Synthetic',lastName:'Invited Member'}),
  }))
  expect(response.status).toBe(200)
  const result=await response.json() as {user?:{id:string;email:string;organizationId:string;role:string};requiresMfa?:boolean}
  expect(result.requiresMfa).not.toBe(true)
  expect(result.user?.organizationId).toBe(ORG);expect(result.user?.role).toBe('member');expect(result.user?.email).toBe(email)
  if(!result.user||!transport.cookie)throw new Error('Acceptance did not issue a user and actual session cookie')
  const bearer:string=transport.cookie;transport.cookie=null
  const committed=(await operator.query(`SELECT u.user_id,u.is_active,m.is_active AS membership_active,i.accepted_user_id,
   EXISTS(SELECT FROM user_management.user_sessions s WHERE s.user_id=u.user_id AND s.organization_id=$2
    AND s.session_token_hash=$3 AND s.is_active AND s.expires_at>clock_timestamp()) AS accepted_session
   FROM user_management.users u JOIN user_management.organization_users m USING(user_id)
   JOIN user_management.invites i ON i.accepted_user_id=u.user_id WHERE u.user_id=$1 AND m.organization_id=$2 AND i.id=$4`,
  [result.user.id,ORG,createHash('sha256').update(bearer).digest('hex'),issued.inviteId])).rows
  expect(committed).toEqual([{user_id:result.user.id,is_active:true,membership_active:true,accepted_user_id:result.user.id,accepted_session:true}])
  return{userId:result.user.id,email,bearer}
 }
 beforeAll(async()=>{
  const runtimeUrl=nativeActionUrl('union_eyes_runtime') // Validate owned loopback tuple before opening even the operator session.
  operator=new pg.Client({connectionString:URL});await operator.connect()
  client=postgres(runtimeUrl,{max:2,onnotice:()=>undefined});serializeRawDates(client);database=drizzle(client)
  await operator.query(`INSERT INTO organizations(id,name,slug,organization_type,hierarchy_path,hierarchy_level,sectors,clc_affiliated,member_count,active_member_count,settings,features_enabled,status,created_at,updated_at,remittance_day)
   VALUES($1,'Owned invitation guard fixture',$2,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`,[ORG,'owned-invite-guard-'+ORG])
  await seedDeclaredCanonicalActor(operator,ADMIN,ORG,'admin')
 },60000)
 afterAll(async()=>{transport.actor=null;transport.cookie=null;await client?.end();await operator?.end()})
 it('accepts a genuinely new principal and commits its actual membership and session before business projection',async()=>{
  first=await inviteNew()
  expect((await operator.query('SELECT id FROM organization_members WHERE organization_id=$1 AND user_id=$2',[ORG,first.userId])).rowCount).toBe(0)
  await withAccepted(first,async binding=>{expect(binding.userId).toBe(first.userId);expect(binding.role).toBe('member')})
 },60000)
 it('projects the accepted session through the real canonical tenant boundary and returns the persisted server-minted profile ID',async()=>{
  const receipt=await inBusiness(first,(tx,binding)=>ensureOwnDirectoryProfile(tx,{userId:binding.userId,organizationId:binding.organizationId,
   role:UserRole.MEMBER,email:first.email,firstName:'Synthetic',lastName:'Invited Member',isSystemAdmin:false}))
  expect(receipt.created).toBe(true);profileId=receipt.memberId;expect(profileId).toMatch(/^[a-f0-9-]{36}$/)
  expect((await operator.query('SELECT id::text,user_id FROM organization_members WHERE id=$1 AND organization_id=$2',[profileId,ORG])).rows).toEqual([{id:profileId,user_id:first.userId}])
  const replay=await inBusiness(first,(tx,binding)=>ensureOwnDirectoryProfile(tx,{userId:binding.userId,organizationId:binding.organizationId,
   role:UserRole.MEMBER,email:first.email,firstName:'Synthetic',lastName:'Invited Member',isSystemAdmin:false}))
  expect(replay).toEqual({memberId:profileId,created:false})
 },60000)
 it('denies retargeting and ignores a self-chosen business UUID without blocking a second real new-member onboarding',async()=>{
  await expect(inBusiness(first,tx=>tx.execute(sql`UPDATE organization_members SET user_id='another-person' WHERE id=${profileId}::uuid`))).rejects.toSatisfy((error:unknown)=>{
   let cursor=error as {message?:string;cause?:unknown}|undefined;for(let n=0;cursor&&n<8;n++,cursor=cursor.cause as typeof cursor)if(cursor.message?.includes('DIRECTORY_PERSON_IDENTITY_IMMUTABLE'))return true;return false
  })
  const second=await inviteNew(),chosen=randomUUID()
  const actual=await inBusiness(second,async tx=>{
   const result=await tx.execute(sql`INSERT INTO organization_members(id,organization_id,user_id,name,email,role,status,is_primary,exempt_from_per_capita,created_at,updated_at)
    VALUES(${chosen}::uuid,${ORG}::uuid,${second.userId},'Synthetic second member',${second.email},'member','active',false,false,now(),now()) RETURNING id::text`)
   const rows=Array.isArray(result)?result:(result as unknown as {rows:{id:string}[]}).rows
   return (rows[0] as {id:string}).id
  })
  expect(actual).not.toBe(chosen)
  expect((await operator.query('SELECT id FROM organization_members WHERE id=$1',[chosen])).rowCount).toBe(0)
  const replay=await inBusiness(second,(tx,binding)=>ensureOwnDirectoryProfile(tx,{userId:binding.userId,organizationId:binding.organizationId,
   role:UserRole.MEMBER,email:second.email,firstName:'Synthetic',lastName:'Second Member',isSystemAdmin:false}))
  expect(replay).toEqual({memberId:actual,created:false})
 },60000)
})
