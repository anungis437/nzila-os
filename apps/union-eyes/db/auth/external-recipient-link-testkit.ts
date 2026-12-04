/** Actual canonical SQL + request ledger + pending representation constructor.
 * Existing assignment and legacy-table DDL are declared component fixtures;
 * no native LOGIN, institutional adoption, active grant or packet release. */
import {randomUUID,createHash} from 'node:crypto'
import {caseDomainFixture} from '../__tests__/case-primary-domain-testkit'
import {EXTERNAL_RECIPIENT_ACTOR_FUNCTIONS} from './external-recipient-actor'
import {EXTERNAL_RECIPIENT_SOURCE_FUNCTION,EXTERNAL_RECIPIENT_CONTEXT_FUNCTION} from './external-recipient-source'
import {EXTERNAL_RECIPIENT_RECEIPT_AUTHORITY_FUNCTION} from './external-recipient-receipt'
import {installCurrentPacketAuditFixture} from '../../lib/representation-workflows/__tests__/external-recipient-code-fixture'
import {compileExternalRecipientCodeSql} from '../../lib/representation-workflows/external-recipient-code-program'
import {compileExternalRecipientLinkSql} from '../../lib/representation-workflows/external-recipient-link-program'
import {externalRecipientSharingCode} from '../../lib/representation-workflows/external-recipient-code'
export async function externalRecipientLinkFixture(){
 const f=await caseDomainFixture(),caseId=randomUUID(),foreign=randomUUID(),recipient='actual-recipient:text:'+randomUUID(),codeId=randomUUID(),directoryId=randomUUID()
 try{
 const token=externalRecipientSharingCode({organizationId:foreign,recipientUserId:recipient,codeId},'controlled-recipient-link-signing-key-00001')
 await f.seed(async()=>{
  await f.db.query('INSERT INTO grievances(id,organization_id,represented_member_user_id,created_by) VALUES($1,$2,$3,$3)',[caseId,f.org,f.member])
  await f.db.query('INSERT INTO case_authority_scopes(id,organization_id,case_id,grievance_id) VALUES($1,$2,$3,$3)',[randomUUID(),f.org,caseId])
  await f.db.query("INSERT INTO organization_members(id,organization_id,user_id,status) VALUES($1,$2,$3,'active')",[directoryId,f.org,f.member])
  const rule=(await f.db.query<{id:string}>("SELECT id FROM ue_authority_issuance_rules WHERE domain='case_assignment' LIMIT 1")).rows[0].id
  await f.db.query("INSERT INTO ue_authority_resource_relationships(organization_id,principal_user_id,resource_type,resource_id,relation,origin,granted_by,issuance_rule_id,effective_at) VALUES($1,$2,'case',$3,'assignee','explicit','assigner',$4,now()-interval '1 minute')",[f.org,f.actor,caseId,rule])
  await f.db.query("INSERT INTO user_management.users(user_id,email,email_verified,is_active,lifecycle_state) VALUES($1,'controlled-recipient@example.invalid',true,true,'active')",[recipient])
  await f.db.query("INSERT INTO user_management.organization_users VALUES($1,$2,'member',true)",[recipient,foreign])
  await f.db.query("INSERT INTO user_management.user_sessions(user_id,organization_id,session_token_hash,is_active,expires_at) VALUES($1,$2,$3,true,now()+interval '1 hour')",[recipient,foreign,createHash('sha256').update(f.bearer).digest('hex')])
 })
 await f.db.exec(`CREATE ROLE ue_external_packet_reader NOLOGIN NOINHERIT;GRANT USAGE ON SCHEMA public TO ue_external_packet_reader;
  GRANT SELECT,INSERT ON public.ue_authority_requests TO ue_external_packet_reader;
  GRANT SELECT(id,organization_id,user_id,resource_type,resource_id,action,details) ON public.audit_logs TO ue_external_packet_reader;
  CREATE TABLE public.representation_authorities(id uuid PRIMARY KEY,organization_id uuid NOT NULL,matter_type text NOT NULL,matter_id uuid NOT NULL,
   represented_person_id uuid NOT NULL,representative_user_id text NOT NULL,representative_organization_id uuid NOT NULL,scope text[] NOT NULL,
   source text NOT NULL,status text NOT NULL,effective_at timestamptz NOT NULL,expires_at timestamptz,revoked_at timestamptz,revoked_by text,
   superseded_by_authority_id uuid,evidence_document_id uuid,created_by text NOT NULL,created_at timestamptz NOT NULL,updated_at timestamptz NOT NULL,metadata jsonb);
  ALTER TABLE public.representation_authorities ENABLE ROW LEVEL SECURITY;ALTER TABLE public.representation_authorities FORCE ROW LEVEL SECURITY;
  GRANT SELECT,INSERT,UPDATE,DELETE ON public.representation_authorities TO union_eyes_runtime;
  CREATE POLICY fixture_existing_representation_runtime ON public.representation_authorities TO union_eyes_runtime
   USING(organization_id::text=current_setting('app.current_org_id',true)) WITH CHECK(organization_id::text=current_setting('app.current_org_id',true));`)
 await installCurrentPacketAuditFixture(f.db)
 await f.db.exec(compileExternalRecipientCodeSql())
 for(const fn of[...EXTERNAL_RECIPIENT_ACTOR_FUNCTIONS,EXTERNAL_RECIPIENT_SOURCE_FUNCTION,EXTERNAL_RECIPIENT_CONTEXT_FUNCTION,EXTERNAL_RECIPIENT_RECEIPT_AUTHORITY_FUNCTION]){
  const types=fn.args.split(',').filter(Boolean).map(v=>v.trim().split(/\s+/).slice(1).join(' ')).join(',')
  await f.db.exec(`CREATE FUNCTION public.${fn.name}(${fn.args}) RETURNS ${fn.returns} LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $source$${fn.body}$source$;
   ALTER FUNCTION public.${fn.name}(${types}) OWNER TO nzila_auth_org_authority_reader;
   REVOKE ALL ON FUNCTION public.${fn.name}(${types}) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
   GRANT EXECUTE ON FUNCTION public.${fn.name}(${types}) TO ue_external_packet_reader;`)
 }
 await f.db.exec(compileExternalRecipientLinkSql())
 const as=async<T>(user:string,org:string,callback:(tx:typeof f.db)=>Promise<T>)=>f.tenant(user,async tx=>{
  await tx.query("SELECT set_config('app.current_org_id',$1,true)",[org]);return callback(tx)
 })
 const audit=async(tx:typeof f.db,user:string,org:string,id:string,value:{codeId:string;phase:string})=>tx.query(`INSERT INTO audit_logs
  (id,audit_id,created_at,updated_at,organization_id,user_id,resource_type,resource_id,action,details)
  VALUES(gen_random_uuid(),gen_random_uuid(),clock_timestamp(),clock_timestamp(),$1,$2,'external_recipient_code',$3,$4,
   jsonb_build_object('codeId',$5::text,'requestHash',encode(sha256(convert_to($6::jsonb::text,'UTF8')),'hex')))`,
 [org,user,id,'external_recipient_code.'+value.phase,value.codeId,JSON.stringify(value)])
 await as(recipient,foreign,async tx=>{
  const value=(await tx.query<{value:{source:{codeId:string;phase:string};receiptId:string}}>('SELECT ue_external_recipient_code_create_v1($1,$2) value',[codeId,token.tokenSha256])).rows[0].value
  await audit(tx,recipient,foreign,value.receiptId,value.source)
 })
 const operationId=randomUUID(),source='Controlled recorded source; no institutional adoption',effectiveAt=new Date(Date.now()-1000).toISOString(),expiresAt=new Date(Date.now()+86400000).toISOString()
 const claim=(user=f.actor,withAudit=true)=>as(user,f.org,async tx=>{
  const value=(await tx.query<{value:{receiptId:string;source:{codeId:string;phase:string};recordedNow:boolean}|null}>(
   'SELECT public.ue_external_recipient_link_v1($1,$2,$3,$4,$5,$6::timestamptz,$7::timestamptz) value',
   [caseId,codeId,token.tokenSha256,operationId,source,effectiveAt,expiresAt])).rows[0].value
  if(value?.recordedNow&&withAudit)await audit(tx,user,f.org,value.receiptId,value.source)
  return value
 })
 return{...f,primaryOnlyCaseId:f.caseId,caseId,foreign,recipient,codeId,token,directoryId,operationId,source,effectiveAt,expiresAt,as,audit,claim}
 }catch(error){await f.db.close();throw error}
}
