/** Actual canonical session/case/directory source SQL with one explicit private
 * code-storage port. This does not qualify the complete ledger consumer,
 * representation record, adoption, packet constructor or native LOGIN. */
import {randomUUID,createHash} from 'node:crypto'
import {expect,it} from 'vitest'
import {caseDomainFixture} from '../__tests__/case-primary-domain-testkit'
import {EXTERNAL_RECIPIENT_SOURCE_FUNCTION} from './external-recipient-source'
import {EXTERNAL_RECIPIENT_ACTOR_FUNCTIONS} from './external-recipient-actor'
import {EXTERNAL_RECIPIENT_TERMINAL_ID_BODY} from '../../lib/representation-workflows/external-recipient-code-program'
import {externalRecipientCodeTerminalId,externalRecipientSharingCode} from '../../lib/representation-workflows/external-recipient-code'
async function fixture(){
 const f=await caseDomainFixture(),caseId=randomUUID(),directoryId=randomUUID(),foreign=randomUUID(),recipient='recipient:canonical-text:'+randomUUID(),codeId=randomUUID(),evidenceId=externalRecipientCodeTerminalId(codeId)
 try{
 const code=externalRecipientSharingCode({organizationId:foreign,recipientUserId:recipient,codeId},'source-recipient-controlled-test-signing-key-0001')
 const createdAt=new Date(Date.now()-1000).toISOString()
 const source={version:1,phase:'created',codeId,organizationId:foreign,recipientUserId:recipient,tokenSha256:code.tokenSha256,
  createdAt,expiresAt:new Date(Date.parse(createdAt)+900000).toISOString()}
 await f.seed(async()=>{
  await f.db.query('INSERT INTO grievances(id,organization_id,represented_member_user_id,created_by) VALUES($1,$2,$3,$3)',[caseId,f.org,f.member])
  await f.db.query('INSERT INTO case_authority_scopes(id,organization_id,case_id,grievance_id) VALUES($1,$2,$3,$3)',[randomUUID(),f.org,caseId])
  await f.db.query("INSERT INTO organization_members(id,organization_id,user_id,status) VALUES($1,$2,$3,'active')",[directoryId,f.org,f.member])
  const rule=(await f.db.query<{id:string}>("SELECT id FROM ue_authority_issuance_rules WHERE domain='case_assignment' LIMIT 1")).rows[0].id
  await f.db.query("INSERT INTO ue_authority_resource_relationships(organization_id,principal_user_id,resource_type,resource_id,relation,origin,granted_by,issuance_rule_id,effective_at) VALUES($1,$2,'case',$3,'assignee','explicit','assigner',$4,now()-interval '1 minute')",[f.org,f.actor,caseId,rule])
  await f.db.query("INSERT INTO user_management.users(user_id,email,email_verified,is_active,lifecycle_state) VALUES($1,'controlled@example.invalid',true,true,'active')",[recipient])
  await f.db.query("INSERT INTO user_management.organization_users VALUES($1,$2,'member',true)",[recipient,foreign])
  await f.db.query("INSERT INTO user_management.user_sessions(user_id,organization_id,session_token_hash,is_active,expires_at) VALUES($1,$2,$3,true,now()+interval '1 hour')",[recipient,foreign,createHash('sha256').update(f.bearer).digest('hex')])
 })
 await f.db.exec(`CREATE ROLE ue_external_packet_reader NOLOGIN NOINHERIT;GRANT USAGE ON SCHEMA public TO ue_external_packet_reader;
  CREATE TABLE external_recipient_source_fixture(code_id uuid PRIMARY KEY,token_hash text,body jsonb);
  GRANT SELECT ON external_recipient_source_fixture TO ue_external_packet_reader;
  CREATE FUNCTION public.ue_external_recipient_code_source_v1(code_id uuid,token_hash text) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog
   AS 'SELECT f.body FROM public.external_recipient_source_fixture f WHERE f.code_id=$1 AND f.token_hash=$2';
  ALTER FUNCTION public.ue_external_recipient_code_source_v1(uuid,text) OWNER TO ue_external_packet_reader;
  REVOKE ALL ON FUNCTION public.ue_external_recipient_code_source_v1(uuid,text) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION public.ue_external_recipient_code_source_v1(uuid,text) TO nzila_auth_org_authority_reader;
  CREATE FUNCTION public.ue_external_recipient_terminal_id_v1(code_id uuid) RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog AS $terminal$${EXTERNAL_RECIPIENT_TERMINAL_ID_BODY}$terminal$;
  REVOKE ALL ON FUNCTION public.ue_external_recipient_terminal_id_v1(uuid) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION public.ue_external_recipient_terminal_id_v1(uuid) TO nzila_auth_org_authority_reader;`)
 await f.db.query('INSERT INTO external_recipient_source_fixture VALUES($1,$2,$3)',[codeId,code.tokenSha256,JSON.stringify({source,terminal:null})])
 for(const fn of[...EXTERNAL_RECIPIENT_ACTOR_FUNCTIONS,EXTERNAL_RECIPIENT_SOURCE_FUNCTION]){
  const args=fn.args.split(',').filter(Boolean).map(v=>v.trim().split(/\s+/).slice(1).join(' ')).join(',')
  await f.db.exec(`CREATE FUNCTION public.${fn.name}(${fn.args}) RETURNS ${fn.returns} LANGUAGE plpgsql VOLATILE SECURITY DEFINER
   SET search_path=pg_catalog AS $recipient_source$${fn.body}$recipient_source$;
   ALTER FUNCTION public.${fn.name}(${args}) OWNER TO nzila_auth_org_authority_reader;
   REVOKE ALL ON FUNCTION public.${fn.name}(${args}) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
   GRANT EXECUTE ON FUNCTION public.${fn.name}(${args}) TO ue_external_packet_reader;`)
 }
 await f.db.exec(`CREATE FUNCTION fixture_recipient_source(case_id uuid,code_id uuid,code_hash text,evidence_id uuid) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog
  AS 'SELECT public.ue_external_recipient_source_v1($1,$2,$3,$4)';ALTER FUNCTION fixture_recipient_source(uuid,uuid,text,uuid) OWNER TO ue_external_packet_reader;
  REVOKE ALL ON FUNCTION fixture_recipient_source(uuid,uuid,text,uuid) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION fixture_recipient_source(uuid,uuid,text,uuid) TO union_eyes_runtime;`)
 const read=(actor=f.actor,hash=code.tokenSha256)=>f.tenant(actor,async tx=>{
  const result=(await tx.query<{value:Record<string,unknown>|null}>('SELECT public.fixture_recipient_source($1,$2,$3,$4) value',[caseId,codeId,hash,evidenceId])).rows[0].value
  const after=(await tx.query("SELECT coalesce(current_setting('ue.case_domain_org',true),'') org,coalesce(current_setting('ue.person_identity_org',true),'') person")).rows[0]
  expect(after).toEqual({org:'',person:''});return result
 })
 return{...f,caseId,codeId,code,source,evidenceId,recipient,foreign,directoryId,read}
 }catch(error){await f.db.close();throw error}
}
it('projects the exact canonical recipient only for the current actual case exporter and returns no foreign identity to an unrelated member',async()=>{
 const f=await fixture();try{
  expect(await f.read()).toMatchObject({organizationId:f.org,caseId:f.caseId,actorUserId:f.actor,
   representedMemberUserId:f.member,representedDirectoryId:f.directoryId,recipientUserId:f.recipient,recipientOrganizationId:f.foreign})
  expect(await f.read('unrelated')).toBeNull();expect(await f.read(f.member)).toBeNull()
  expect(await f.read(f.actor,'0'.repeat(64))).toBeNull()
  await expect(f.tenant(f.actor,tx=>tx.query('SELECT public.ue_external_recipient_source_v1($1,$2,$3,$4)',[f.caseId,f.codeId,f.code.tokenSha256,f.evidenceId]))).rejects.toMatchObject({code:'42501'})
  await expect(f.tenant(f.actor,tx=>tx.query('SELECT public.ue_external_recipient_code_source_v1($1,$2)',[f.codeId,f.code.tokenSha256]))).rejects.toMatchObject({code:'42501'})
 }finally{await f.db.close()}
})
it('refuses stale recipient membership/contact, ambiguous directory and a terminal code without changing any account or case authority',async()=>{
 const f=await fixture();try{
  await f.db.query('UPDATE user_management.organization_users SET is_active=false WHERE user_id=$1',[f.recipient]);expect(await f.read()).toBeNull()
  await f.db.query('UPDATE user_management.organization_users SET is_active=true WHERE user_id=$1',[f.recipient])
  await f.db.query('UPDATE user_management.users SET email_verified=false WHERE user_id=$1',[f.recipient]);expect(await f.read()).toBeNull()
  await f.db.query('UPDATE user_management.users SET email_verified=true WHERE user_id=$1',[f.recipient])
  await f.db.query("INSERT INTO organization_members(id,organization_id,user_id,status) VALUES($1,$2,$3,'active')",[randomUUID(),f.org,f.member]);expect(await f.read()).toBeNull()
  await f.db.query('DELETE FROM organization_members WHERE id<>$1 AND user_id=$2',[f.directoryId,f.member])
  await f.db.query('UPDATE external_recipient_source_fixture SET body=$2 WHERE code_id=$1',[f.codeId,JSON.stringify({source:f.source,terminal:{id:randomUUID(),recordedBy:f.recipient,payload:{phase:'revoked'}}})]);expect(await f.read()).toBeNull()
 }finally{await f.db.close()}
})
