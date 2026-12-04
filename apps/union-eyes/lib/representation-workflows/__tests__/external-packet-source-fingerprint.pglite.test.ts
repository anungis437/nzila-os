/** Controlled physical fingerprint SQL regression only. Actual actor/session,
 * source grants and prepare/lifecycle authority remain the native programme's proof. */
import {PGlite} from '@electric-sql/pglite'
import {expect,it} from 'vitest'
import {EXTERNAL_PACKET_SOURCE_FINGERPRINT_BODY,EXTERNAL_PACKET_SOURCE_FINGERPRINT_FUNCTION} from '../external-packet-program'
const org='11111111-1111-4111-8111-111111111111',foreign='22222222-2222-4222-8222-222222222222'
const own='33333333-3333-4333-8333-333333333333',other='44444444-4444-4444-8444-444444444444'
const columns:Record<string,string>={
 document_links:'id uuid,organization_id uuid,document_id uuid,linked_entity_id uuid,linked_entity_type text',
 grievances:'id uuid,organization_id uuid,cba_id uuid',
 case_authority_scopes:'id uuid,organization_id uuid,case_id uuid,marker text',
 claims:'claim_id uuid,organization_id uuid,member_id uuid,metadata jsonb',
 grievance_events:'id uuid,grievance_id uuid',grievance_deadlines:'id uuid,grievance_id uuid',
 grievance_procedure_bindings:'id uuid,organization_id uuid,case_kind text,grievance_id uuid,superseded_at timestamptz,regime text,procedure_route text,agreement_id uuid',
 grievance_procedural_facts:'id uuid,organization_id uuid,case_kind text,grievance_id uuid',
 grievance_procedural_exceptions:'id uuid,organization_id uuid,case_kind text,grievance_id uuid',
 procedural_rule_sets:'id uuid,organization_id uuid,regime text,procedure_route text,source_id uuid,definition jsonb',
 procedural_rule_sources:'id uuid,organization_id uuid',procedural_holiday_calendars:'id uuid,organization_id uuid,calendar_key text',
 collective_agreements:'id uuid,organization_id uuid',
 grievance_representation_records:'id uuid,organization_id uuid,grievance_id uuid,case_kind text,record_kind text',
 documents:'id uuid,organization_id uuid',document_versions:'id uuid,organization_id uuid,document_id uuid',
 document_intakes:'id uuid,organization_id uuid,accepted_document_id uuid,status text,object_state text',
 ue_imported_document_evidence:'id uuid,organization_id uuid,document_id uuid',
 ue_authority_workaid_matters:'id uuid,organization_id uuid,case_id uuid,marker text',
}
const install=(body:string)=>`CREATE OR REPLACE FUNCTION public.ue_external_packet_source_fingerprint_v1(${EXTERNAL_PACKET_SOURCE_FINGERPRINT_FUNCTION.args}) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $fingerprint$${body}$fingerprint$;`
async function fixture(){const db=new PGlite();try{
 for(const[table,definition]of Object.entries(columns))await db.exec(`CREATE TABLE public.${table}(${definition})`)
 await db.query('INSERT INTO grievances(id,organization_id) VALUES($1::uuid,$2::uuid),($3::uuid,$2::uuid)',[own,org,other])
 await db.query('INSERT INTO case_authority_scopes VALUES($1::uuid,$2::uuid,$1::uuid,$3)',[own,org,'original'])
 const fingerprint=async(organization=org,caseId=own)=>(await db.query<{value:string|null}>('SELECT public.ue_external_packet_source_fingerprint_v1($1::uuid,$2::uuid) value',[organization,caseId])).rows[0].value
 return{db,fingerprint}
 }catch(error){await db.close();throw error}}
it('reproduces the precise old parameter ambiguity, then executes the whole actual corrected fingerprint body',async()=>{
 const f=await fixture();try{
 const old=EXTERNAL_PACKET_SOURCE_FINGERPRINT_BODY.replaceAll('ue_external_packet_source_fingerprint_v1.case_id','case_id')
 expect(old).not.toBe(EXTERNAL_PACKET_SOURCE_FINGERPRINT_BODY)
 await f.db.exec(install(old))
 await expect(f.fingerprint()).rejects.toMatchObject({code:'42702',message:'column reference "case_id" is ambiguous'})
 // Same input names make CREATE OR REPLACE exercise the forward-compatible fix.
 await f.db.exec(install(EXTERNAL_PACKET_SOURCE_FINGERPRINT_BODY))
 expect(await f.fingerprint()).toMatch(/^[a-f0-9]{64}$/)
 }finally{await f.db.close()}
})
it('binds the fingerprint to the exact current organization and case while retaining source drift detection',async()=>{
 const f=await fixture();try{
 await f.db.exec(install(EXTERNAL_PACKET_SOURCE_FINGERPRINT_BODY))
 const first=await f.fingerprint();expect(first).toMatch(/^[a-f0-9]{64}$/)
 await f.db.query('INSERT INTO case_authority_scopes VALUES($1::uuid,$2::uuid,$3::uuid,$4)',[other,org,other,'other case'])
 await f.db.query('INSERT INTO ue_authority_workaid_matters VALUES($1::uuid,$2::uuid,$3::uuid,$4)',[other,foreign,own,'foreign organization'])
 expect(await f.fingerprint()).toBe(first)
 expect(await f.fingerprint(foreign,own)).toBeNull()
 await f.db.query('UPDATE case_authority_scopes SET marker=$1 WHERE organization_id=$2::uuid AND case_id=$3::uuid',['own source changed',org,own])
 expect(await f.fingerprint()).not.toBe(first)
 }finally{await f.db.close()}
})
