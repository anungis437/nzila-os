/** Real current canonical/session/case SQL on disposable PGlite, with a declared
 * private packet-tuple storage port and pre-existing synthetic assignments.
 * No actual external packet constructor, native LOGIN, adoption or bytes claim. */
import {randomUUID,createHash} from 'node:crypto'
import {expect,it} from 'vitest'
import {caseDomainFixture} from '../__tests__/case-primary-domain-testkit'
import {EXTERNAL_PACKET_PARTY_FUNCTIONS} from './external-packet-party'
async function fixture(){
 const f=await caseDomainFixture(),id=randomUUID(),caseId=randomUUID(),packet=randomUUID(),foreign=randomUUID(),recipient='external-text:'+randomUUID()
 const tuple={requestId:id,organizationId:f.org,caseId,packetId:packet,purpose:'national_lro_handoff',issuerUserId:f.actor,
  representedMemberUserId:f.member,originalRecipientUserId:f.actor,representativeUserId:recipient,representativeOrganizationId:foreign,
  createdAt:new Date(Date.now()-1000).toISOString(),expiresAt:new Date(Date.now()+3600000).toISOString(),resourceIds:[randomUUID()],approverUserIds:['supervisor']}
 await f.seed(async()=>{
  await f.db.query('INSERT INTO grievances(id,organization_id,represented_member_user_id,created_by) VALUES($1,$2,$3,$3)',[caseId,f.org,f.member])
  await f.db.query("INSERT INTO case_authority_scopes(id,organization_id,case_id,grievance_id) VALUES($1,$2,$3,$3)",[randomUUID(),f.org,caseId])
  const rule=(await f.db.query<{id:string}>("SELECT id FROM ue_authority_issuance_rules WHERE domain='case_assignment' LIMIT 1")).rows[0].id
  await f.db.query("INSERT INTO ue_authority_resource_relationships(organization_id,principal_user_id,resource_type,resource_id,relation,origin,granted_by,issuance_rule_id,effective_at) VALUES($1,$2,'case',$3,'assignee','explicit','assigner',$4,now()-interval '1 minute')",[f.org,f.actor,caseId,rule])
  await f.db.query("INSERT INTO user_management.users(user_id,email,email_verified,is_active,lifecycle_state) VALUES($1,'external@example.test',true,true,'active')",[recipient])
  await f.db.query("INSERT INTO user_management.organization_users VALUES($1,$2,'member',true)",[recipient,foreign])
  await f.db.query("INSERT INTO user_management.user_sessions(user_id,organization_id,session_token_hash,is_active,expires_at) VALUES($1,$2,$3,true,now()+interval '1 hour')",[recipient,foreign,createHash('sha256').update(f.bearer).digest('hex')])
 })
 await f.db.exec(`CREATE ROLE ue_external_packet_reader NOLOGIN NOINHERIT;
  GRANT USAGE ON SCHEMA public TO ue_external_packet_reader;
  CREATE TABLE packet_party_tuple_fixture(id uuid PRIMARY KEY,body jsonb NOT NULL);
  GRANT SELECT ON packet_party_tuple_fixture TO ue_external_packet_reader;
  CREATE FUNCTION ue_external_packet_bound_parties_v1(requested_request_id uuid) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog
   AS 'SELECT body FROM public.packet_party_tuple_fixture WHERE id=requested_request_id';
  ALTER FUNCTION ue_external_packet_bound_parties_v1(uuid) OWNER TO ue_external_packet_reader;
  REVOKE ALL ON FUNCTION ue_external_packet_bound_parties_v1(uuid) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION ue_external_packet_bound_parties_v1(uuid) TO nzila_auth_org_authority_reader;`)
 await f.db.query('INSERT INTO packet_party_tuple_fixture VALUES($1,$2)',[id,JSON.stringify(tuple)])
 for(const fn of EXTERNAL_PACKET_PARTY_FUNCTIONS){
  const signature=fn.args.split(',').map(arg=>arg.trim().split(/\s+/).slice(1).join(' ')).join(',')
  await f.db.exec(`CREATE FUNCTION public.${fn.name}(${fn.args}) RETURNS ${fn.returns} LANGUAGE plpgsql VOLATILE SECURITY DEFINER
   SET search_path=pg_catalog AS $party$${fn.body}$party$;
   ALTER FUNCTION public.${fn.name}(${signature}) OWNER TO nzila_auth_org_authority_reader;
   REVOKE ALL ON FUNCTION public.${fn.name}(${signature}) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
   GRANT EXECUTE ON FUNCTION public.${fn.name}(${signature}) TO ue_external_packet_reader;`)
 }
 // Test-only caller port. Production will have typed constructor/read/action RPCs.
 await f.db.exec(`CREATE FUNCTION fixture_packet_party(requested_request_id uuid) RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog
  AS 'SELECT public.ue_external_packet_current_party_v1(requested_request_id)';
  ALTER FUNCTION fixture_packet_party(uuid) OWNER TO ue_external_packet_reader;
  REVOKE ALL ON FUNCTION fixture_packet_party(uuid) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION fixture_packet_party(uuid) TO union_eyes_runtime;`)
 const party=(actor:string,organization=f.org,target=id)=>f.tenant(actor,async tx=>{
  await tx.query("SELECT set_config('app.current_org_id',$1,true)",[organization])
  const value=(await tx.query<{party:string|null}>('SELECT public.fixture_packet_party($1) AS party',[target])).rows[0].party
  const restored=(await tx.query("SELECT coalesce(current_setting('ue.case_domain_org',true),'') org,coalesce(current_setting('ue.case_domain_case',true),'') id,coalesce(current_setting('ue.case_domain_people',true),'') people")).rows[0]
  expect(restored).toEqual({org:'',id:'',people:''})
  return value
 })
 return{...f,id,caseId,tuple,recipient,foreign,party}
}
it('admits only the real named issuer/member/recipient parties and returns SQL NULL for unrelated, foreign-context and unknown requests',async()=>{
 const f=await fixture();try{
  expect(await f.party(f.actor)).toBe('issuer')
  expect(await f.party(f.member)).toBe('member')
  expect(await f.party(f.recipient,f.foreign)).toBe('recipient')
  expect(await f.party('unrelated')).toBeNull()
  expect(await f.party(f.recipient)).toBeNull()
  expect(await f.party(f.actor,f.org,randomUUID())).toBeNull()
 }finally{await f.db.close()}
})
it('rechecks canonical account/session standing and refuses an expired exact request',async()=>{
 const f=await fixture();try{
  await f.db.query('UPDATE user_management.organization_users SET is_active=false WHERE user_id=$1',[f.recipient])
  expect(await f.party(f.recipient,f.foreign)).toBeNull()
  await f.db.query('UPDATE user_management.organization_users SET is_active=true WHERE user_id=$1',[f.recipient])
  await f.db.query('UPDATE packet_party_tuple_fixture SET body=jsonb_set(body,\'{expiresAt}\',to_jsonb($2::text)) WHERE id=$1',[f.id,new Date(Date.now()-1000).toISOString()])
  expect(await f.party(f.actor)).toBeNull()
 }finally{await f.db.close()}
})
it('does not turn a stale represented member into consent authority or let raw runtime invoke private standing/source functions',async()=>{
 const f=await fixture();try{
  await f.db.query("UPDATE packet_party_tuple_fixture SET body=jsonb_set(body,'{representedMemberUserId}',to_jsonb('unrelated'::text)) WHERE id=$1",[f.id])
  expect(await f.party('unrelated')).toBeNull()
  await expect(f.tenant(f.actor,tx=>tx.query('SELECT public.ue_external_packet_current_party_v1($1)',[f.id]))).rejects.toMatchObject({code:'42501'})
  await expect(f.tenant(f.actor,tx=>tx.query('SELECT public.ue_external_packet_actual_export_v1($1,$2)',[f.org,f.caseId]))).rejects.toMatchObject({code:'42501'})
 }finally{await f.db.close()}
})
