/** Real canonical SQL/forced-RLS metadata component. Synthetic audit rows and privileged test role switching;
 * no native LOGIN, institutional adoption, actual packet producer or release qualification is asserted. */
import {randomUUID} from 'node:crypto'
import {afterAll,beforeAll,expect,it} from 'vitest'
import {caseDomainFixture,type CaseDomainDb} from '../__tests__/case-primary-domain-testkit'
import {compileExternalPacketEligibilitySql,EXTERNAL_PACKET_AUTH_BRIDGE_FUNCTIONS} from './external-packet-authority'
import {ExternalPacketEventKindSchema} from '../../lib/representation-workflows/external-packet-contract'

let f:Awaited<ReturnType<typeof caseDomainFixture>>
const signature='public.ue_external_packet_current_audit_row_v1(uuid,uuid)'
beforeAll(async()=>{
 f=await caseDomainFixture()
 await f.db.exec(`CREATE ROLE ue_external_packet_reader NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS;
  GRANT USAGE ON SCHEMA public TO ue_external_packet_reader;
  GRANT SELECT(id) ON public.audit_logs TO ue_external_packet_reader;
  -- Existing canonical source grant (the small case-domain fixture omits this sibling prerequisite).
  GRANT SELECT(id) ON public.audit_logs TO nzila_auth_org_authority_reader;`)
 // Register the actual closed bridge compiler, including the source-owned boolean descriptor.
 await f.db.exec(compileExternalPacketEligibilitySql())
},60_000)
afterAll(async()=>{if(f)await f.db.close()})
async function row(tx:CaseDomainDb,actor=f.actor,resource='external_recipient_code',action='external_recipient_code.created'){
 await tx.exec('SET LOCAL ROLE union_eyes_runtime')
 const id=randomUUID()
 await tx.query(`INSERT INTO public.audit_logs(id,audit_id,created_at,updated_at,organization_id,user_id,action,resource_type,resource_id,details)
  VALUES($1::uuid,$1::uuid,clock_timestamp(),clock_timestamp(),$2,$3,$4,$5,$1::text,'{}')`,[id,f.org,actor,action,resource])
 return id
}
async function check(tx:CaseDomainDb,id:string|null,auditOrg=f.org){
 await tx.exec('SET LOCAL ROLE ue_external_packet_reader')
 return(await tx.query<{current:boolean}>('SELECT public.ue_external_packet_current_audit_row_v1($1::uuid,$2::uuid) AS current',[id,auditOrg])).rows[0].current
}
async function metadataScope(tx:CaseDomainDb){return(await tx.query<{scope:string}>("SELECT coalesce(current_setting('ue.case_domain_org',true),'') scope")).rows[0].scope}

it('registers exactly the source owner, fixed header, one signature and packet-only execute ACL without adding xmin access',async()=>{
 const fn=EXTERNAL_PACKET_AUTH_BRIDGE_FUNCTIONS.find(value=>value.name==='ue_external_packet_current_audit_row_v1')
 expect(fn).toMatchObject({args:'requested_audit_id uuid, expected_audit_org uuid',returns:'boolean',owner:'nzila_auth_org_authority_reader',securityDefiner:true,volatility:'v',searchPath:['pg_catalog'],callers:['ue_external_packet_reader']})
 const rows=(await f.db.query<{owner:string;prosecdef:boolean;provolatile:string;proconfig:string[];identity:string}>(`SELECT r.rolname owner,p.prosecdef,p.provolatile,p.proconfig,pg_get_function_identity_arguments(p.oid) identity
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
  WHERE n.nspname='public' AND p.proname='ue_external_packet_current_audit_row_v1'`)).rows
 expect(rows).toEqual([{owner:'nzila_auth_org_authority_reader',prosecdef:true,provolatile:'v',proconfig:['search_path=pg_catalog'],identity:'requested_audit_id uuid, expected_audit_org uuid'}])
 const acl=(await f.db.query<{role:string;privilege_type:string;is_grantable:boolean}>(`SELECT coalesce(r.rolname,'PUBLIC') role,a.privilege_type,a.is_grantable
  FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a LEFT JOIN pg_roles r ON r.oid=a.grantee
  WHERE p.oid=$1::regprocedure ORDER BY role`,[signature])).rows
 expect(acl).toEqual([{role:'nzila_auth_org_authority_reader',privilege_type:'EXECUTE',is_grantable:false},{role:'ue_external_packet_reader',privilege_type:'EXECUTE',is_grantable:false}])
 await expect(f.tenant(f.actor,async tx=>{await tx.exec('SET LOCAL ROLE ue_external_packet_reader');await tx.query('SELECT xmin FROM public.audit_logs')})).rejects.toMatchObject({code:'42501'})
})
it('proves current rows for every closed packet audit resource/action family and preserves internal metadata scope',async()=>{
 await f.tenant(f.actor,async tx=>{
  await tx.query("SELECT set_config('ue.case_domain_org',$1,true)",['prior-synthetic-metadata-scope'])
  const pairs:[string,string][]=[...['created','revoked','consumed'].map(phase=>['external_recipient_code',`external_recipient_code.${phase}`] satisfies [string,string]),
   ['external_packet_request','external_packet.prepared'],...ExternalPacketEventKindSchema.options.map(kind=>['external_packet_event',`external_packet.${kind}`] satisfies [string,string])]
  for(const [resource,action]of pairs){const id=await row(tx,f.actor,resource,action);expect(await check(tx,id)).toBe(true);expect(await metadataScope(tx)).toBe('prior-synthetic-metadata-scope')}
 })
})
it('rejects committed historical rows and unknown or null identities without substituting timestamps',async()=>{
 const id=await f.tenant(f.actor,tx=>row(tx))
 await f.tenant(f.actor,async tx=>{expect(await check(tx,id)).toBe(false);expect(await check(tx,randomUUID())).toBe(false);expect(await check(tx,null)).toBe(false)})
})
it('rejects a different live actor and a foreign organization while keeping the real row current',async()=>{
 await f.tenant(f.member,async tx=>{
  const id=await row(tx,f.member);expect(await check(tx,id)).toBe(true)
  await tx.query("SELECT set_config('app.current_user_id',$1,true)",[f.actor]);expect(await check(tx,id)).toBe(false)
  await tx.query("SELECT set_config('app.current_user_id',$1,true)",[f.member]);expect(await check(tx,id)).toBe(true)
  await tx.query("SELECT set_config('app.current_org_id',$1,true)",[randomUUID()]);expect(await check(tx,id)).toBe(false)
  await tx.query("SELECT set_config('app.current_org_id',$1,true)",[f.org]);expect(await check(tx,id)).toBe(true)
 })
})
it('accepts a current issuer-org event audit for a real canonical foreign recipient without changing app authority',async()=>{
 const recipient=`synthetic-external-recipient:${randomUUID()}`,recipientOrg=randomUUID(),id=randomUUID()
 await f.db.query("INSERT INTO user_management.users(user_id,email,email_verified,is_active,lifecycle_state) VALUES($1,'synthetic-recipient@example.invalid',true,true,'active')",[recipient])
 await f.db.query("INSERT INTO user_management.organization_users VALUES($1,$2,'member',true)",[recipient,recipientOrg])
 await f.db.query("INSERT INTO user_management.user_sessions(user_id,organization_id,session_token_hash,is_active,expires_at) VALUES($1,$2,encode(sha256(convert_to($3,'UTF8')),'hex'),true,now()+interval '1 hour')",[recipient,recipientOrg,f.bearer])
 await f.tenant(recipient,async tx=>{
  await tx.query("SELECT set_config('app.current_org_id',$1,true),set_config('ue.case_domain_org','prior-foreign-metadata-scope',true)",[recipientOrg])
  expect((await tx.query<{allowed:boolean}>('SELECT user_management.auth_business_org_authorized($1,NULL::text[]) allowed',[recipientOrg])).rows[0].allowed).toBe(true)
  // Controlled metadata setup only, not a released archive/event producer or provider receipt.
  await tx.exec('SET LOCAL ROLE postgres')
  await tx.query(`INSERT INTO public.audit_logs(id,audit_id,created_at,updated_at,organization_id,user_id,action,resource_type,resource_id,details)
   VALUES($1::uuid,$1::uuid,clock_timestamp(),clock_timestamp(),$2,$3,'external_packet.recipient_acknowledged','external_packet_event',$1::text,'{}')`,[id,f.org,recipient])
  expect(await check(tx,id,f.org)).toBe(true)
  expect(await check(tx,id,recipientOrg)).toBe(false)
  expect(await metadataScope(tx)).toBe('prior-foreign-metadata-scope')
  const actual=(await tx.query<{actor:string;org:string;bearerMatches:boolean}>("SELECT current_setting('app.current_user_id',true) actor,current_setting('app.current_org_id',true) org,current_setting('app.current_session_token',true)=$1 AS \"bearerMatches\"",[f.bearer])).rows[0]
  expect(actual).toEqual({actor:recipient,org:recipientOrg,bearerMatches:true})
 })
})
it('does not turn a forged packet metadata GUC or audit organization argument into authority',async()=>{
 await f.tenant(f.actor,async tx=>{
  const id=await row(tx);const forged=randomUUID()
  await tx.query("SELECT set_config('ue.external_packet_org',$1,true)",[forged])
  expect(await check(tx,id,forged)).toBe(false)
  expect(await check(tx,id,f.org)).toBe(true)
 })
})
it('rejects unapproved resource families and event actions even for current own-actor rows',async()=>{
 await f.tenant(f.actor,async tx=>{
  expect(await check(tx,await row(tx,f.actor,'claims','external_recipient_code.created'))).toBe(false)
  expect(await check(tx,await row(tx,f.actor,'external_packet_event','external_packet.unknown_action'))).toBe(false)
 })
})
it('requires each real canonical context field and refuses a revoked session without changing the scope',async()=>{
 await f.tenant(f.actor,async tx=>{
  const id=await row(tx);expect(await check(tx,id)).toBe(true)
  for(const [name,value]of [['app.current_user_id',f.actor],['app.current_org_id',f.org],['app.current_session_token',f.bearer]]){
   await tx.query('SELECT set_config($1,\'\',true)',[name]);expect(await check(tx,id)).toBe(false)
   await tx.query('SELECT set_config($1,$2,true)',[name,value]);expect(await check(tx,id)).toBe(true)
  }
 })
 // Revoke and restore only the fixture's real source session row; no fake auth result.
 await f.db.query('UPDATE user_management.user_sessions SET is_active=false WHERE user_id=$1',[f.actor])
 try{await f.tenant(f.actor,async tx=>expect(await check(tx,randomUUID())).toBe(false))}finally{await f.db.query('UPDATE user_management.user_sessions SET is_active=true WHERE user_id=$1',[f.actor])}
})
it('denies direct runtime and SYSTEM execution and retains their authority boundaries',async()=>{
 await expect(f.tenant(f.actor,tx=>tx.query('SELECT public.ue_external_packet_current_audit_row_v1($1,$2)',[randomUUID(),f.org]))).rejects.toMatchObject({code:'42501'})
 await f.db.exec('BEGIN;SET LOCAL ROLE union_eyes_system')
 try{await expect(f.db.query('SELECT public.ue_external_packet_current_audit_row_v1($1,$2)',[randomUUID(),f.org])).rejects.toMatchObject({code:'42501'})}finally{await f.db.exec('ROLLBACK')}
})
it('recognizes released savepoint writes and removes the complete audit row on outer rollback',async()=>{
 const id=randomUUID(),rollback=new Error('controlled component rollback')
 await expect(f.tenant(f.actor,async tx=>{
  await tx.exec('SAVEPOINT current_audit_source')
  await tx.query(`INSERT INTO public.audit_logs(id,audit_id,created_at,updated_at,organization_id,user_id,action,resource_type,resource_id,details)
   VALUES($1::uuid,$1::uuid,clock_timestamp(),clock_timestamp(),$2,$3,'external_packet.prepared','external_packet_request',$1::text,'{}')`,[id,f.org,f.actor])
  await tx.exec('RELEASE SAVEPOINT current_audit_source');expect(await check(tx,id)).toBe(true);throw rollback
 })).rejects.toBe(rollback)
 expect((await f.db.query<{n:string}>('SELECT count(*)::text n FROM public.audit_logs WHERE id=$1',[id])).rows[0].n).toBe('0')
})
