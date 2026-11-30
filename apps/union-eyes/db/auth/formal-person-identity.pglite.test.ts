/** Full source constructor/data regression on disposable PGlite. Actual canonical session SQL and
 * forced RLS use declared synthetic identities/assignment fixtures; not native LOGIN or staging proof. */
import {caseDomainFixture} from '../__tests__/case-primary-domain-testkit'
import {randomUUID} from 'node:crypto'
import {compileGuardFunction} from './physical-guard-catalog'
import {FORMAL_PERSON_IDENTITY_GUARDS} from './formal-person-identity-guards'
import {expect,it} from 'vitest'
import {compileFormalPersonIdentitySql,FORMAL_PERSON_IDENTITY_BODY,FORMAL_PERSON_IDENTITY_CATALOG_QUERY,formalPersonIdentityViolations,FORMAL_PERSON_SOURCE_CATALOG_QUERY,formalPersonSourceViolations,FORMAL_PERSON_READ_CATALOG_QUERY,formalPersonReadViolations} from './formal-person-identity'

async function fixture(){
 const f=await caseDomainFixture(),db=f.db,org=f.org,foreign=randomUUID(),id=randomUUID(),person=randomUUID(),uuid=randomUUID(),member=f.member
 await f.seed(async()=>{
  await db.query('INSERT INTO grievances(id,organization_id,represented_member_user_id,created_by) VALUES($1,$2,$3,$3)',[id,org,member])
  await db.query("INSERT INTO organization_members VALUES($1,$2,$3,'active',NULL)",[person,org,member])
  await db.query("INSERT INTO user_management.users(user_id,email,email_verified,is_active,lifecycle_state) VALUES($1,$2,true,true,'active')",[uuid,uuid+'@example.invalid'])
  await db.query("INSERT INTO user_management.organization_users VALUES($1,$2,'member',true)",[uuid,org])
  const rule=(await db.query<{id:string}>("SELECT id FROM ue_authority_issuance_rules WHERE domain='case_assignment' LIMIT 1")).rows[0].id
  await db.query("INSERT INTO ue_authority_resource_relationships(organization_id,principal_user_id,resource_type,resource_id,relation,origin,granted_by,issuance_rule_id,effective_at) VALUES($1,$2,'case',$3,'assignee','explicit','assigner',$4,now()-interval '1 minute')",[org,f.actor,id,rule])
 })
 const read=async(targetOrg=org,proposed:string|null=null,live=true,actor=f.actor)=>f.tenant(actor,async tx=>{
  if(!live)await tx.query("SELECT set_config('app.current_session_token','invalid-synthetic-session',true)")
  const value=(await tx.query<{identity:Record<string,unknown>|null}>('SELECT public.ue_case_represented_identity_v1($1,$2,$3) AS identity',[targetOrg,id,proposed])).rows[0].identity
  const restored=(await tx.query("SELECT coalesce(current_setting('ue.person_identity_org',true),'') AS org,coalesce(current_setting('ue.person_identity_case',true),'') AS id,coalesce(current_setting('ue.person_identity_canonical',true),'') AS canonical,coalesce(current_setting('ue.person_identity_legacy',true),'') AS legacy")).rows[0]
  expect(restored).toEqual({org:'',id:'',canonical:'',legacy:''});return value
 })
 const installGuard=async()=>{
  const fn=FORMAL_PERSON_IDENTITY_GUARDS.functions[0]
  await db.exec(compileGuardFunction(fn).join('\n')+`;ALTER FUNCTION public.ue_guard_directory_person_identity() OWNER TO ue_v2_owner;`+FORMAL_PERSON_IDENTITY_GUARDS.triggers[0].definition+`;GRANT SELECT,INSERT,UPDATE ON organization_members TO union_eyes_runtime;CREATE POLICY fixture_directory_runtime ON organization_members TO union_eyes_runtime USING(organization_id::text=current_setting('app.current_org_id',true)) WITH CHECK(organization_id::text=current_setting('app.current_org_id',true));`)
 }
 const runtime=async<T>(work:()=>Promise<T>,actor=f.actor)=>f.tenant(actor,()=>work())
 return{db,org,foreign,id,person,uuid,member,read,installGuard,runtime,actor:f.actor,tenant:f.tenant,seed:f.seed,close:()=>db.close()}
}
it('constructs the exact fixed source programme and resolves a real same-org business-person/text-principal link',async()=>{
 const f=await fixture();try{
  await f.db.query('UPDATE grievances SET grievant_id=$1',[f.person])
  expect(await f.read()).toMatchObject({consistent:true,principalUserId:f.member,basis:'explicit_canonical',currentCanonicalStanding:true,reason:null})
  const body=(await f.db.query<{prosrc:string}>("SELECT prosrc FROM pg_proc WHERE proname='ue_case_represented_identity_v1'")).rows[0].prosrc
  expect(body).toBe(FORMAL_PERSON_IDENTITY_BODY)
  const catalog=(await f.db.query(FORMAL_PERSON_IDENTITY_CATALOG_QUERY)).rows as Record<string,unknown>[]
  expect(formalPersonIdentityViolations(catalog)).toEqual([])
  const sourceCatalog=(await f.db.query(FORMAL_PERSON_SOURCE_CATALOG_QUERY)).rows as Record<string,unknown>[]
  expect(formalPersonSourceViolations(sourceCatalog)).toEqual([])
  expect(formalPersonReadViolations((await f.db.query(FORMAL_PERSON_READ_CATALOG_QUERY)).rows as Record<string,unknown>[])).toEqual([])
  for(const delta of [{runtime_execute:true},{system_execute:true},{installer_only_inherited_owner:false},{public_execute:true},{exact_acl:false}])
   expect(formalPersonSourceViolations(sourceCatalog.map(row=>({...row,...delta})))).not.toEqual([])
  for(const delta of [{prosrc:'SELECT true'},{owner:'postgres'},{proparallel:'s'},{runtime_execute:false},{system_execute:true},{public_execute:true},{exact_acl:false},{defaults:'gen_random_uuid()'},{reader_create:true},{reader_grant_option:true}])
   expect(formalPersonIdentityViolations(catalog.map(row=>({...row,...delta})))).not.toEqual([])
  await expect(f.db.exec(compileFormalPersonIdentitySql())).rejects.toThrow('requires exact reconciliation')
 }finally{await f.close()}
})
it('refuses arbitrary retargeting, foreign organization and expired transport without leaking directory rows',async()=>{
 const f=await fixture();try{
  expect(await f.read(f.foreign)).toBeNull();expect(await f.read(f.org,null,false)).toBeNull()
  expect(await f.read(f.org,randomUUID())).toMatchObject({consistent:false,principalUserId:null,reason:'person_identity_requires_review'})
  await f.db.exec('BEGIN;SET LOCAL ROLE union_eyes_runtime')
  try{await expect(f.db.query('SELECT * FROM organization_members')).rejects.toMatchObject({code:'42501'})}finally{await f.db.exec('ROLLBACK')}
  await f.db.exec('BEGIN;SET LOCAL ROLE union_eyes_system')
  try{await expect(f.db.query('SELECT public.ue_case_represented_identity_v1($1,$2)',[f.org,f.id])).rejects.toMatchObject({code:'42501'})}finally{await f.db.exec('ROLLBACK')}
  for(const role of ['union_eyes_runtime','union_eyes_system']){
   await f.db.exec('BEGIN;SET LOCAL ROLE '+role)
   try{await f.db.query("SELECT set_config('ue.person_identity_org',$1,true),set_config('ue.person_identity_case',$2,true)",[f.org,f.id]);await expect(f.db.query('SELECT public.ue_case_person_source_v1($1,$2)',[f.org,f.id])).rejects.toMatchObject({code:'42501'})}finally{await f.db.exec('ROLLBACK')}
  }
 }finally{await f.close()}
})
it('detects foreign business UUID collisions hidden from the ordinary tenant directory view',async()=>{
 const f=await fixture();try{
  await f.db.query('UPDATE grievances SET represented_member_user_id=NULL,grievant_id=$1',[f.uuid])
  await f.db.query("INSERT INTO organization_members VALUES($1,$2,$3,'active',NULL),($4,$5,$6,'active',NULL)",[f.uuid,f.foreign,'foreign-person',randomUUID(),f.org,f.uuid])
  expect(await f.read()).toMatchObject({principalUserId:null,basis:'unresolved',reason:'person_identity_requires_review'})
 }finally{await f.close()}
})
it('requires positive legacy linkage and current canonical standing; preserves source facts and refuses imported UUID fallback',async()=>{
 const f=await fixture();try{
  await f.db.query('UPDATE grievances SET represented_member_user_id=NULL,grievant_id=$1',[f.uuid])
  expect(await f.read()).toMatchObject({principalUserId:null,reason:'person_identity_requires_review'})
  await f.db.query("INSERT INTO organization_members VALUES($1,$2,$3,'active',NULL)",[randomUUID(),f.org,f.uuid])
  expect(await f.read()).toMatchObject({principalUserId:f.uuid,basis:'verified_legacy_canonical'})
  await f.db.query("UPDATE grievances SET source_system='governed-import'")
  expect(await f.read()).toMatchObject({principalUserId:null,reason:'person_identity_requires_review'})
  await f.db.query('UPDATE grievances SET source_system=NULL,represented_member_user_id=$1,grievant_id=NULL',[f.member])
  await f.db.query('UPDATE user_management.organization_users SET is_active=false WHERE user_id=$1',[f.member])
  expect(await f.read()).toMatchObject({consistent:true,principalUserId:null,knownCanonicalUserId:f.member,reason:'canonical_standing_not_current'})
 }finally{await f.close()}
})
it('checks an initial formal continuation against the actual primary member, never a supplied canonical user',async()=>{
 const f=await fixture();try{
  await f.db.exec('DELETE FROM grievances')
  await f.db.query("INSERT INTO claims(claim_id,organization_id,member_id,status) VALUES($1,$2,$3,'under_review')",[f.id,f.org,f.member])
  expect(await f.read(f.org,f.person)).toMatchObject({consistent:true,principalUserId:f.member,basis:'explicit_canonical'})
  expect(await f.read(f.org,f.uuid)).toMatchObject({consistent:false,principalUserId:null,reason:'person_identity_requires_review'})
 }finally{await f.close()}
})

it('mints every runtime directory business ID and prevents a self-chosen old-person collision',async()=>{
 const f=await fixture();try{
  await f.installGuard()
  const target='fresh-invited:'+randomUUID(),chosen=randomUUID()
  await f.db.query("INSERT INTO user_management.users(user_id,email,email_verified,is_active,lifecycle_state) VALUES($1,$2,true,true,'active')",[target,target+'@example.invalid']);await f.db.query("INSERT INTO user_management.organization_users VALUES($1,$2,'member',true)",[target,f.org])
  await f.db.query('UPDATE grievances SET represented_member_user_id=NULL,grievant_id=$1',[chosen])
  const actual=await f.runtime(async()=>(await f.db.query<{id:string}>("INSERT INTO organization_members VALUES($1,$2,$3,'active',NULL) RETURNING id",[chosen,f.org,target])).rows[0].id)
  expect(actual).not.toBe(chosen)
  expect((await f.db.query('SELECT user_id FROM organization_members WHERE id=$1',[actual])).rows).toEqual([{user_id:target}])
  expect(await f.read()).toMatchObject({principalUserId:null,reason:'person_identity_requires_review'})
 }finally{await f.close()}
})
it('refuses raw directory identity retargeting and retains legitimate status administration',async()=>{
 const f=await fixture();try{
  await f.installGuard()
  for(const [field,value] of [['user_id','another-principal'],['id',randomUUID()],['organization_id',f.foreign]])
   await expect(f.runtime(()=>f.db.query(`UPDATE organization_members SET ${field}=$1 WHERE id=$2`,[value,f.person]))).rejects.toMatchObject({code:'42501'})
  await f.runtime(()=>f.db.query("UPDATE organization_members SET status='inactive' WHERE id=$1",[f.person]))
  expect((await f.db.query('SELECT id,organization_id,user_id,status FROM organization_members WHERE id=$1',[f.person])).rows).toEqual([{id:f.person,organization_id:f.org,user_id:f.member,status:'inactive'}])
 }finally{await f.close()}
})
it('keeps self-profile and actual staff import identities separate from pending invitation records',async()=>{
 const f=await fixture();try{
  await f.installGuard()
  const self=await f.runtime(()=>f.db.query<{id:string}>("INSERT INTO organization_members VALUES($1,$2,$3,'active',NULL) RETURNING id",[randomUUID(),f.org,f.member]),f.member)
  expect(self.rows[0].id).toMatch(/^[a-f0-9-]{36}$/)
  const pending='not-yet-accepted:'+randomUUID()
  await f.runtime(()=>f.db.query("INSERT INTO organization_members VALUES($1,$2,$3,'pending',NULL)",[randomUUID(),f.org,pending]))
  const business=await f.runtime(() => f.db.query<{id:string}>("INSERT INTO organization_members VALUES($1,$2,$3,'active',NULL) RETURNING id",[randomUUID(),f.org,'business-worker:'+randomUUID()]))
  await f.db.query('UPDATE grievances SET represented_member_user_id=NULL,grievant_id=$1',[business.rows[0].id])
  expect(await f.read()).toMatchObject({principalUserId:null,basis:'unresolved',reason:'person_identity_requires_review'})
  expect((await f.db.query('SELECT is_active FROM user_management.organization_users WHERE user_id=$1',[pending])).rows).toEqual([])
  await expect(f.runtime(()=>f.db.query("INSERT INTO organization_members VALUES($1,$2,$3,'active',NULL)",[randomUUID(),f.org,'another-person']),f.member)).rejects.toMatchObject({code:'42501'})
 }finally{await f.close()}
})

it('returns SQL NULL for unrelated live same-org sessions, the same non-identifying outcome as an unavailable case',async()=>{
 const f=await fixture();try{
  expect(await f.read(f.org,null,true,'unrelated')).toBeNull()
  expect(await f.read(f.org,null,true,f.member)).toMatchObject({principalUserId:f.member})
  expect(await f.read(f.org,null,true,f.actor)).toMatchObject({principalUserId:f.member})
  const unknown=(await f.tenant('unrelated',tx=>tx.query<{identity:unknown}>('SELECT public.ue_case_represented_identity_v1($1,$2) AS identity',[f.org,randomUUID()]))).rows[0].identity
  expect(unknown).toBeNull()
 }finally{await f.close()}
})
