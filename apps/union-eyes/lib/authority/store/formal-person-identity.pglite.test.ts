/** Source/model regression: actual stored rows, canonical membership mapping and unchanged pure kernel.
 * Operator-only disposable PGlite fixtures declare identity inputs; this is NOT a canonical LOGIN or staging proof.
 */
import {PGlite} from '@electric-sql/pglite'
import {randomUUID} from 'node:crypto'
import {expect,it} from 'vitest'
import {loadCase} from './resources'
import {resolveInboundCanonicalMember} from './inbound-member-identity'
import {canonicalMembershipSource} from './identity'
import type {MembershipSource} from './facts'
import type {SqlExecutor} from './executor'
import type {AuthorityRequest} from '../ontology'
import {DEFAULT_DOCUMENT_CLASS_POLICY,type DocumentClassPolicy} from '../document-class'
import {decide} from '../kernel'
import {facts,relationship} from '../__tests__/fixtures'
import {CASE_SCOPE_FACTS_FIXTURE_SQL} from '@/db/__tests__/case-scope-facts-fixture'
const loadWithIdentity:(exec:SqlExecutor,req:AuthorityRequest,now:Date,policy:DocumentClassPolicy,memberships:MembershipSource)=>ReturnType<typeof loadCase>=loadCase
async function fixture(){
 const pg=new PGlite(),org=randomUUID(),foreign=randomUUID(),id=randomUUID(),person=randomUUID(),text='member:'+randomUUID(),uuid=randomUUID(),creator='converter:'+randomUUID(),now=new Date()
 await pg.exec(`CREATE TABLE grievances(id uuid,organization_id uuid,created_by text,grievant_id uuid,represented_member_user_id text,source_system text,external_case_id text,created_at timestamptz,is_confidential boolean,has_legal_implications boolean);
 CREATE TABLE claims(claim_id uuid,organization_id uuid,member_id text,created_at timestamptz,metadata jsonb);
 CREATE TABLE organization_members(id uuid,organization_id uuid,user_id text,status text,deleted_at timestamptz);
 CREATE TABLE ue_authority_workaid_matters(organization_id uuid,case_id uuid,counsel_accepted_at timestamptz,withdrawn_at timestamptz);
 CREATE SCHEMA user_management;CREATE TABLE user_management.users(user_id text,is_active boolean,lifecycle_state text);
 CREATE TABLE user_management.organization_users(user_id text,organization_id uuid,role text,is_active boolean);`)
 await pg.exec(CASE_SCOPE_FACTS_FIXTURE_SQL)
 for(const user of [text,uuid,creator]){
  await pg.query("INSERT INTO user_management.users VALUES($1,true,'active')",[user])
  await pg.query("INSERT INTO user_management.organization_users VALUES($1,$2,'member',true)",[user,org])
 }
 await pg.query("INSERT INTO grievances VALUES($1,$2,$3,NULL,$4,NULL,NULL,$5,false,false)",[id,org,creator,text,now])
 await pg.query("INSERT INTO organization_members VALUES($1,$2,$3,'active',NULL)",[person,org,text])
 const exec:SqlExecutor={query:async<T>(sql:string,values?:unknown[])=>({rows:(await pg.query(sql,values)).rows as T[]})}
 const request=(user:string):AuthorityRequest=>({principalUserId:user,organizationId:org,action:'case:read',resource:{type:'case',id,organizationId:org}})
 const read=async(user:string,staff=false)=>{
  const req=request(user),loaded=await loadWithIdentity(exec,req,now,DEFAULT_DOCUMENT_CLASS_POLICY,canonicalMembershipSource)
  if(!loaded)return{loaded,decision:null}
  const memberships=await canonicalMembershipSource(exec,org,[user])
  const sourceRelationships=staff?[...(loaded.relationships??[]),relationship({principalUserId:user,organizationId:org,resource:{type:'case',id,organizationId:org},relation:'assignee',effectiveAt:new Date(now.getTime()-1000),expiresAt:null})]:loaded.relationships
  const context={...facts(user,['member'],{relationships:sourceRelationships}),memberships:staff?memberships.map(m=>({...m,capacities:['steward' as const]})):memberships}
  return{loaded,decision:decide(req,context,loaded.resource,now)}
 }
 return{pg,exec,org,foreign,id,person,text,uuid,creator,read,close:()=>pg.close()}
}
it('recognizes an explicit canonical text principal and a congruent base-directory business UUID',async()=>{
 const f=await fixture();try{
  await f.pg.query('UPDATE grievances SET grievant_id=$1 WHERE id=$2',[f.person,f.id])
  const result=await f.read(f.text);expect(result.decision).toMatchObject({effect:'allow',scope:{visibility:'member_visible'}})
 }finally{await f.close()}
})
it('never grants a source business UUID collision to a different live canonical account',async()=>{
 const f=await fixture();try{
  await f.pg.query('UPDATE grievances SET represented_member_user_id=NULL,grievant_id=$1 WHERE id=$2',[f.uuid,f.id])
  await f.pg.query('UPDATE organization_members SET id=$1 WHERE user_id=$2',[f.uuid,f.text])
  await f.pg.query("INSERT INTO organization_members VALUES($1,$2,$3,'active',NULL)",[randomUUID(),f.org,f.uuid])
  expect((await f.read(f.uuid)).decision?.effect).toBe('deny')
 }finally{await f.close()}
})
it('preserves positively linked canonical-UUID legacy read and the separate recorded creator relationship',async()=>{
 const f=await fixture();try{
  await f.pg.query('UPDATE grievances SET represented_member_user_id=NULL,grievant_id=$1 WHERE id=$2',[f.uuid,f.id])
  await f.pg.query("INSERT INTO organization_members VALUES($1,$2,$3,'active',NULL)",[randomUUID(),f.org,f.uuid])
  expect((await f.read(f.uuid)).decision).toMatchObject({effect:'allow',scope:{visibility:'member_visible'}})
  expect((await f.read(f.creator)).loaded?.relationships).toEqual(expect.arrayContaining([expect.objectContaining({relation:'creator',principalUserId:f.creator})]))
 }finally{await f.close()}
})
it('refuses unresolved imported references even when a matching UUID account and contact row exist',async()=>{
 const f=await fixture();try{
  await f.pg.query("UPDATE grievances SET represented_member_user_id=NULL,grievant_id=$1,source_system='governed-source',external_case_id='external-person-business-reference' WHERE id=$2",[f.uuid,f.id])
  await f.pg.query("INSERT INTO organization_members VALUES($1,$2,$3,'active',NULL)",[randomUUID(),f.org,f.uuid])
  expect((await f.read(f.uuid)).decision?.effect).toBe('deny')
 }finally{await f.close()}
})
it('refuses unlinked, foreign and duplicate directory fallbacks without erasing the original case or creator',async()=>{
 const f=await fixture();try{
  await f.pg.query('UPDATE grievances SET represented_member_user_id=NULL,grievant_id=$1 WHERE id=$2',[f.uuid,f.id])
  expect((await f.read(f.uuid)).decision?.effect).toBe('deny')
  await f.pg.query("INSERT INTO organization_members VALUES($1,$2,$3,'active',NULL)",[randomUUID(),f.foreign,f.uuid])
  expect((await f.read(f.uuid)).decision?.effect).toBe('deny')
  await f.pg.query("INSERT INTO organization_members VALUES($1,$2,$3,'active',NULL),($4,$2,$3,'active',NULL)",[randomUUID(),f.org,f.uuid,randomUUID()])
  expect((await f.read(f.uuid)).decision?.effect).toBe('deny')
  expect((await f.pg.query('SELECT created_by,grievant_id FROM grievances WHERE id=$1',[f.id])).rows).toEqual([{created_by:f.creator,grievant_id:f.uuid}])
 }finally{await f.close()}
})
it('does not acquire member rights from an inactive canonical account while staff/creator source history is preserved',async()=>{
 const f=await fixture();try{
  await f.pg.query('UPDATE user_management.users SET is_active=false WHERE user_id=$1',[f.text])
  expect((await f.read(f.text)).decision?.effect).toBe('deny')
  expect((await f.read(f.creator)).loaded?.relationships).toEqual(expect.arrayContaining([expect.objectContaining({relation:'creator',principalUserId:f.creator})]))
 }finally{await f.close()}
})

it('withholds only the ambiguous person relationship while preserving immutable creator and current staff decisions',async()=>{
 const f=await fixture();try{
  await f.pg.query('UPDATE grievances SET grievant_id=$1 WHERE id=$2',[f.uuid,f.id])
  const subject=await f.read(f.text)
  expect(subject.decision?.effect).toBe('deny')
  expect(subject.loaded?.resource).toMatchObject({representedPersonIdentity:{state:'review_required',reason:'person_identity_requires_review'}})
  expect(subject.loaded?.relationships?.some(r=>r.relation==='represented_member')).toBe(false)
  expect((await f.read(f.creator)).decision).toMatchObject({effect:'allow',scope:{visibility:'member_visible'}})
  expect((await f.read(f.uuid,true)).decision).toMatchObject({effect:'allow',scope:{visibility:'internal'}})
 }finally{await f.close()}
})
it('keeps typed-parent ambiguity fail closed even when a current staff relationship exists',async()=>{
 const f=await fixture();try{
  await f.pg.query('INSERT INTO claims(claim_id,organization_id,member_id,created_at) VALUES($1,$2,$3,$4)',[f.id,f.org,f.text,new Date()])
  await expect(f.read(f.uuid,true)).rejects.toThrow('ambiguous same-id case parents')
 }finally{await f.close()}
})

it('resolves a governed inbound business directory ID to its real canonical text member without guessing',async()=>{
 const f=await fixture();try{
  expect(await resolveInboundCanonicalMember(f.exec,f.org,f.person,canonicalMembershipSource)).toBe(f.text)
  expect(await resolveInboundCanonicalMember(f.exec,f.org,f.uuid,canonicalMembershipSource)).toBeNull()
  expect(await resolveInboundCanonicalMember(f.exec,f.foreign,f.person,canonicalMembershipSource)).toBeNull()
  await f.pg.query('UPDATE user_management.organization_users SET is_active=false WHERE user_id=$1',[f.text])
  expect(await resolveInboundCanonicalMember(f.exec,f.org,f.person,canonicalMembershipSource)).toBeNull()
 }finally{await f.close()}
})
it('does not bind ambiguous or deleted inbound directory identities even if the canonical account remains current',async()=>{
 const f=await fixture();try{
  await f.pg.query("INSERT INTO organization_members VALUES($1,$2,$3,'active',NULL)",[randomUUID(),f.org,f.text])
  expect(await resolveInboundCanonicalMember(f.exec,f.org,f.person,canonicalMembershipSource)).toBeNull()
  await f.pg.query('DELETE FROM organization_members WHERE id<>$1',[f.person])
  await f.pg.query('UPDATE organization_members SET deleted_at=now() WHERE id=$1',[f.person])
  expect(await resolveInboundCanonicalMember(f.exec,f.org,f.person,canonicalMembershipSource)).toBeNull()
 }finally{await f.close()}
})
