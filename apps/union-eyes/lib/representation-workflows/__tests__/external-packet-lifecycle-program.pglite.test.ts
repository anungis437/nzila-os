/** Actual lifecycle SQL/immutable stores/audit transactions with EXPLICIT
 * controlled standing, institution and fingerprint ports. No genuine session,
 * kernel/office/tenant or native qualification is inferred from this fixture. */
import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {PGlite} from '@electric-sql/pglite'
import {it,expect} from 'vitest'
import {CASE_DOMAIN_ROW_CURRENT_BODY} from '@/db/auth/case-primary-domain-guards'
import {installCurrentPacketAuditFixture} from './external-recipient-code-fixture'
import {externalArchiveFixture} from './external-packet-fixtures'
import {externalPacketBindingHash} from '../external-packet-seal'
import {compileExternalPacketLifecycleSql,EXTERNAL_PACKET_LIFECYCLE_FUNCTIONS} from '../external-packet-lifecycle-program'
import {compileExternalPacketInstitutionSql} from '../external-packet-institution-program'
import {compileExternalPacketStorePolicySql} from '../external-packet-program'
import {compileExternalPacketReadSql} from '../external-packet-read-program'
import {compileExternalPacketPrepareSql} from '../external-packet-prepare-program'
const declaration=readFileSync(new URL('../../../db/migrations-platform/0114_external_packet_purpose.sql',import.meta.url),'utf8')
async function fixture(){
 const db=new PGlite(),f=externalArchiveFixture(),b=f.binding,hash=externalPacketBindingHash(b)
 try{
 await db.exec(`CREATE ROLE ue_v2_owner NOLOGIN;CREATE ROLE union_eyes_runtime NOLOGIN;CREATE ROLE union_eyes_system NOLOGIN;
 CREATE ROLE ue_external_packet_reader NOLOGIN NOINHERIT;CREATE ROLE nzila_auth_org_authority_reader NOLOGIN;
 GRANT USAGE ON SCHEMA public TO ue_external_packet_reader,union_eyes_runtime;
 CREATE TABLE organizations(id uuid PRIMARY KEY);
 CREATE TABLE grievances(id uuid PRIMARY KEY,organization_id uuid NOT NULL,UNIQUE(organization_id,id));
 CREATE TABLE grievance_handoff_packets(id uuid PRIMARY KEY,organization_id uuid NOT NULL,grievance_id uuid,
  case_kind text,packet_sha256 text,recipient_user_id text,handoff_record_id uuid);
 CREATE TABLE grievance_representation_records(id uuid PRIMARY KEY,organization_id uuid NOT NULL,grievance_id uuid,
  case_kind text,record_kind text,parent_record_id uuid,payload jsonb);
 CREATE TABLE representation_authorities(id uuid PRIMARY KEY,organization_id uuid,matter_type text,matter_id uuid,status text,
  revoked_at timestamptz,superseded_by_authority_id uuid,representative_user_id text,representative_organization_id uuid,
  represented_person_id uuid,scope text[],source text,effective_at timestamptz,expires_at timestamptz,metadata jsonb);
 CREATE TABLE user_signatures(id uuid PRIMARY KEY,organization_id uuid,user_id text,is_active boolean,image_hash text,display_name text,display_title text);
 CREATE TABLE document_access_grants(organization_id uuid,document_id uuid,user_id text,status text,can_view boolean,can_download boolean,revoked_at timestamptz,expires_at timestamptz);
 CREATE TABLE external_document_access_grants(organization_id uuid,matter_type text,matter_id uuid,user_id text,document_id uuid,
  status text,revoked_at timestamptz,expires_at timestamptz,can_view boolean,can_download boolean);
 CREATE TABLE ue_authority_approval_decisions(id uuid,organization_id uuid,approval_request_id uuid,
  approver_user_id text,authority_line_user_id text,delegation_id uuid,decision text);
 CREATE TABLE audit_logs(id uuid PRIMARY KEY,audit_id uuid,created_at timestamptz,updated_at timestamptz,organization_id uuid,
  action text,resource_type text,resource_id text,user_id text,details jsonb,changes jsonb,content_hash text,previous_hash text,correlation_id uuid);
 `)
 await db.exec(declaration)
 const literal=(value:string)=>"'"+value.replaceAll("'","''")+"'"
 await db.exec(`CREATE SCHEMA user_management;
  -- Controlled standing remains exactly the named fixture principal/org tuple, not real app authentication.
  CREATE FUNCTION user_management.auth_business_org_authorized(row_org uuid,required_roles text[]) RETURNS boolean LANGUAGE sql AS $$SELECT required_roles IS NULL AND
   CASE current_setting('fixture.party',true)
    WHEN 'issuer' THEN row_org=${literal(b.organizationId)}::uuid AND current_setting('app.current_user_id',true)=${literal(b.issuerUserId)}
    WHEN 'member' THEN row_org=${literal(b.organizationId)}::uuid AND current_setting('app.current_user_id',true)=${literal(b.representedMemberUserId)}
    WHEN 'recipient' THEN row_org=${literal(b.representativeOrganizationId)}::uuid AND current_setting('app.current_user_id',true)=${literal(b.representativeUserId)}
    ELSE false END$$;
  ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;ALTER TABLE public.audit_logs FORCE ROW LEVEL SECURITY;
  -- The actual packet source writer uses these same org/actor/resource audit policy predicates.
  CREATE POLICY ue_packet_lifecycle_audit_chain_read ON public.audit_logs FOR SELECT TO ue_external_packet_reader
   USING(organization_id=NULLIF(current_setting('ue.external_packet_org',true),'')::uuid);
  CREATE POLICY ue_packet_lifecycle_audit_insert ON public.audit_logs FOR INSERT TO ue_external_packet_reader
   WITH CHECK(organization_id=NULLIF(current_setting('ue.external_packet_org',true),'')::uuid AND user_id=NULLIF(current_setting('app.current_user_id',true),'')
    AND ((resource_type='external_packet_event' AND action IN('external_packet.member_consented','external_packet.member_withdrew',
     'external_packet.grant_issued','external_packet.grant_revoked','external_packet.approval_cast','external_packet.archive_released','external_packet.recipient_acknowledged'))
      OR(resource_type='external_packet_request' AND action='external_packet.prepared')));`)
 await installCurrentPacketAuditFixture(db)
 await db.exec(`CREATE FUNCTION public.fixture_party(id uuid) RETURNS text LANGUAGE sql AS $$SELECT nullif(current_setting('fixture.party',true),'')$$;
 CREATE FUNCTION public.ue_external_packet_current_party_v1(id uuid) RETURNS text LANGUAGE sql AS $$SELECT public.fixture_party(id)$$;
 CREATE FUNCTION public.ue_external_packet_scope_v1(id uuid) RETURNS jsonb LANGUAGE sql AS $$SELECT binding FROM public.ue_external_packet_requests
  WHERE id=$1 AND public.fixture_party(id) IS NOT NULL$$;
 CREATE FUNCTION public.ue_external_packet_source_fingerprint_v1(org uuid,id uuid) RETURNS text LANGUAGE sql AS $$SELECT current_setting('fixture.fingerprint',true)$$;
 CREATE FUNCTION public.ue_external_packet_row_current_v1(row_xmin xid) RETURNS boolean LANGUAGE plpgsql AS $row$${CASE_DOMAIN_ROW_CURRENT_BODY}$row$;
 `)
 // These purpose ports are controlled, not replacements for the independent
 // native current-canonical standing/office/source test family.
 const helpers=['issuer_eligible','issuer_internal','issuer_third_party','issuer_privileged','issuer_office_live','member_live','recipient_live','subject_current','original_internal','original_third_party','original_privileged','current_authorizer']
 for(const helper of helpers)await db.exec(`CREATE FUNCTION public.ue_external_packet_${helper}_v1(id uuid) RETURNS boolean LANGUAGE sql AS
  $$SELECT coalesce(current_setting('fixture.live',true),'true')='true'$$`)
 await db.exec(compileExternalPacketInstitutionSql())
 await db.exec(`CREATE OR REPLACE FUNCTION public.ue_external_packet_institution_valid_v1(requested_request_id uuid) RETURNS boolean LANGUAGE sql AS
  $$SELECT coalesce(current_setting('fixture.institution',true),'true')='true'$$;
 GRANT SELECT ON ALL TABLES IN SCHEMA public TO ue_external_packet_reader;
 REVOKE SELECT ON public.audit_logs FROM ue_external_packet_reader;
 GRANT SELECT(id,audit_id,created_at,updated_at,organization_id,action,resource_type,resource_id,user_id,correlation_id,details,changes,content_hash,previous_hash)
  ON public.audit_logs TO ue_external_packet_reader;
 GRANT INSERT ON public.ue_external_packet_requests,public.ue_external_packet_events,public.audit_logs TO ue_external_packet_reader;
 ALTER TABLE public.ue_external_packet_requests ENABLE ROW LEVEL SECURITY;ALTER TABLE public.ue_external_packet_requests FORCE ROW LEVEL SECURITY;
 ALTER TABLE public.ue_external_packet_events ENABLE ROW LEVEL SECURITY;ALTER TABLE public.ue_external_packet_events FORCE ROW LEVEL SECURITY;`)
 await db.exec(compileExternalPacketStorePolicySql())
 await db.query('INSERT INTO organizations VALUES($1::uuid),($2::uuid)',[b.organizationId,b.representativeOrganizationId])
 await db.query('INSERT INTO grievances VALUES($1::uuid,$2::uuid)',[b.caseId,b.organizationId])
 await db.query(`INSERT INTO grievance_handoff_packets VALUES($1::uuid,$2::uuid,$3::uuid,'grievance',$4,$5,$6::uuid)`,
  [b.packetId,b.organizationId,b.caseId,b.packetSha256,b.originalRecipientUserId,f.source.manifest.handoffRecordId])
 await db.exec('ALTER TABLE grievance_handoff_packets ADD COLUMN manifest jsonb')
 await db.query('UPDATE grievance_handoff_packets SET manifest=$1::jsonb',[JSON.stringify(f.source.manifest)])
 await db.query(`INSERT INTO grievance_representation_records VALUES($1::uuid,$2::uuid,$3::uuid,'grievance','packet_executive_attestation',$4::uuid,$5::jsonb)`,
  [b.attestationRecordId,b.organizationId,b.caseId,f.source.manifest.handoffRecordId,JSON.stringify(f.attestation)])
 const person=randomUUID()
 await db.query(`INSERT INTO representation_authorities VALUES($1::uuid,$2::uuid,'grievance',$3::uuid,'pending',NULL,NULL,$4,$5::uuid,$6::uuid,
  ARRAY['national_lro_handoff'],$7,$8::timestamptz,$9::timestamptz,$10::jsonb)`,[b.representationAuthorityId,b.organizationId,b.caseId,b.representativeUserId,
  b.representativeOrganizationId,person,b.authoritySource,b.authorityEffectiveAt,b.authorityExpiresAt,
  JSON.stringify({externalPacketRecipientClaim:{representedMemberUserId:b.representedMemberUserId,representedDirectoryId:person}})])
 await db.query(`INSERT INTO user_signatures VALUES($1::uuid,$2::uuid,$3,true,$4,$5,$6)`,[f.grant.signatureId,b.organizationId,b.issuerUserId,
  f.grant.imageHash,f.grant.displayName,f.grant.displayTitle])
 await db.query(`INSERT INTO ue_external_packet_requests VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::uuid,$7,$8,$9,$10::uuid,$11::jsonb,$12,$13::timestamptz,$14::timestamptz)`,
  [b.requestId,b.organizationId,b.caseId,b.packetId,b.attestationRecordId,b.representativeOrganizationId,b.representativeUserId,
   b.representedMemberUserId,b.issuerUserId,randomUUID(),JSON.stringify(b),hash,b.createdAt,b.expiresAt])
 await db.exec(compileExternalPacketLifecycleSql());await db.exec(compileExternalPacketReadSql())
 await db.query("SELECT set_config('fixture.fingerprint',$1,false)",[b.liveSourceFingerprintSha256])
 async function as<T>(party:string,work:()=>Promise<T>){
  await db.exec('BEGIN;SET LOCAL ROLE union_eyes_runtime')
  try{
   const actor=party==='issuer'?b.issuerUserId:party==='member'?b.representedMemberUserId:party==='recipient'?b.representativeUserId:'authorizer'
   await db.query("SELECT set_config('fixture.party',$1,true),set_config('app.current_user_id',$2,true),set_config('app.current_org_id',$3,true)",
    [party,actor,party==='recipient'?b.representativeOrganizationId:b.organizationId])
   const result=await work();await db.exec('COMMIT');return result
  }catch(e){await db.exec('ROLLBACK');throw e}
 }
 async function append(party:string,kind:string,payload:Record<string,unknown>,operationId:string=randomUUID(),eventId:string=randomUUID(),at=new Date().toISOString()){
  return as(party,async()=> (await db.query<{value:{eventId:string;recordedNow:boolean}}>(`SELECT public.ue_external_packet_append_v1($1::uuid,$2,$3::uuid,$4::uuid,$5::timestamptz,$6::jsonb) value`,
   [b.requestId,kind,eventId,operationId,at,JSON.stringify({bindingSha256:hash,...payload})])).rows[0].value)
 }
 return{db,f,b,hash,as,append}
 }catch(e){await db.close();throw e}
}
it('constructs every new lifecycle/prepare function and attachment before transfer, keeping non-RPC functions private',async()=>{
 const f=await fixture();try{
  await f.db.exec(compileExternalPacketPrepareSql())
  expect(EXTERNAL_PACKET_LIFECYCLE_FUNCTIONS.filter(f=>f.callers.includes('union_eyes_runtime')).map(f=>f.name)).toEqual([
   'ue_external_packet_append_v1','ue_external_packet_permissions_v1'])
  await f.as('member',async()=>{
   await expect(f.db.query('SELECT public.ue_external_packet_current_source_v1($1::uuid)',[f.b.requestId])).rejects.toMatchObject({code:'42501'})
  }).catch(e=>{if((e as {code?:string}).code!=='25P02')throw e})
 }finally{await f.db.close()}
})
it('records own consent with its canonical audit atomically and recovers one immutable operation',async()=>{
 const f=await fixture();try{
  const op=randomUUID(),payload={agreeExactPurpose:true,acknowledgePrivilegedContent:false,acknowledgeMedicalOrThirdPartyContent:false}
  const first=await f.append('member','member_consented',payload,op),second=await f.append('member','member_consented',payload,op)
  expect(first.recordedNow).toBe(true);expect(second).toMatchObject({eventId:first.eventId,recordedNow:false})
  expect((await f.db.query('SELECT id FROM audit_logs')).rows).toHaveLength(1)
  await expect(f.append('issuer','member_consented',payload)).rejects.toMatchObject({code:'42501'})
  await expect(f.append('member','member_consented',{...payload,acknowledgePrivilegedContent:true},op)).rejects.toMatchObject({code:'23514'})
  for(const verb of['SELECT * FROM','DELETE FROM'])await expect(f.as('member',()=>f.db.query(verb+' ue_external_packet_events'))).rejects.toMatchObject({code:'42501'})
 }finally{await f.db.close()}
})
it('rolls back an actual append and all audit state when the canonical audit write fails',async()=>{
 const f=await fixture();try{
  await f.db.exec(`CREATE FUNCTION fixture_audit_fault() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'CONTROLLED_AUDIT_FAILURE';END$$;
   CREATE TRIGGER fixture_fault BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION fixture_audit_fault();`)
  await expect(f.append('member','member_consented',{agreeExactPurpose:true,acknowledgePrivilegedContent:false,acknowledgeMedicalOrThirdPartyContent:false})).rejects.toThrow('CONTROLLED_AUDIT_FAILURE')
  expect((await f.db.query('SELECT id FROM ue_external_packet_events')).rows).toEqual([])
  expect((await f.db.query('SELECT id FROM audit_logs')).rows).toEqual([])
 }finally{await f.db.close()}
})
it('refuses source/standing/institution drift and keeps withdrawal terminal without activating the pending legacy authority',async()=>{
 const f=await fixture();try{
  await f.append('member','member_consented',{agreeExactPurpose:true,acknowledgePrivilegedContent:false,acknowledgeMedicalOrThirdPartyContent:false})
  const grant={...f.f.grant,consentRecordId:(await f.db.query<{id:string}>('SELECT id FROM ue_external_packet_events')).rows[0].id}
  for(const [setting,value] of[['fixture.fingerprint','0'.repeat(64)],['fixture.live','false'],['fixture.institution','false']]){
   await f.db.query('SELECT set_config($1,$2,false)',[setting,value])
   await expect(f.append('issuer','grant_issued',{grant},grant.operationId,randomUUID(),grant.issuedAt)).rejects.toMatchObject({code:'42501'})
   await f.db.query('SELECT set_config($1,$2,false)',[setting,setting==='fixture.fingerprint'?f.b.liveSourceFingerprintSha256:'true'])
  }
  await f.append('member','member_withdrew',{reason:'Actual controlled withdrawal reference'})
  await expect(f.append('issuer','grant_issued',{grant},grant.operationId,randomUUID(),grant.issuedAt)).rejects.toMatchObject({code:'42501'})
  expect((await f.db.query<{status:string}>('SELECT status FROM representation_authorities')).rows[0].status).toBe('pending')
 }finally{await f.db.close()}
})
