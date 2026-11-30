/** Controlled source-port fixture shared by PGlite and real PG component controls. This is not canonical-session or release qualification. */
export const O='11111111-1111-4111-8111-111111111111', C='22222222-2222-4222-8222-222222222222', B='33333333-3333-4333-8333-333333333333'
export const R='44444444-4444-4444-8444-444444444444', S='55555555-5555-4555-8555-555555555555', M='66666666-6666-4666-8666-666666666666', I='77777777-7777-4777-8777-777777777777'
export const F='88888888-8888-4888-8888-888888888888', X='99999999-9999-4999-8999-999999999999'
export const policy={disposition:{abandonmentClause:'Synthetic abandonment',beyondControlClause:'Synthetic exception',escalationClockKeys:['escalate'],reviewIndependent:true,reviewAuthority:{power:'case.review',sourceInstrument:'Synthetic institutional mandate'}},adjudication:{sourceClause:'Synthetic referral',eligibleCategories:['eligible'],referralClockKey:'referral',determinationAuthority:{power:'case.determine',sourceInstrument:'Synthetic institutional mandate'},parentApproval:{power:'case.parent',sourceInstrument:'Synthetic institutional mandate',partyRef:'synthetic-affiliated-parent',recordingMode:'approved_delegated_signatory'},representationAuthority:{power:'case.represent',sourceInstrument:'Synthetic institutional mandate'}}}
export const binding={procedureBindingId:B,ruleSetId:R,ruleSetVersion:1,ruleSourceId:S}

export const CASE_DECISION_GUARD_TEST_DDL = `SET check_function_bodies=on;
 CREATE SCHEMA user_management;
 CREATE TABLE organizations(id uuid PRIMARY KEY,settings jsonb,province_territory text,address jsonb);
 CREATE TABLE collective_agreements(id uuid,organization_id uuid,cba_number text,title text,jurisdiction text,language text,employer_id text,effective_date timestamptz,expiry_date timestamptz,document_hash text,raw_text text,version integer,structured_data jsonb);
 CREATE TABLE documents(id uuid,organization_id uuid,status text,privacy_label text,deleted_at timestamptz);
 CREATE TABLE document_versions(id uuid,document_id uuid,organization_id uuid,version_no integer,content_hash text,storage_key text);
 CREATE TABLE document_intakes(id uuid,organization_id uuid,accepted_document_id uuid,accepted_version_id uuid,content_hash text,storage_key text,status text,object_state text,size_bytes bigint,mime_type text,matter_type text,matter_id uuid,operation text,target_document_id uuid);
 CREATE TABLE document_links(document_id uuid,organization_id uuid,linked_entity_type text,linked_entity_id uuid);
 CREATE TABLE grievances(id uuid PRIMARY KEY,organization_id uuid,status text,cba_id uuid,employer_id text);
 CREATE TABLE arbitrations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid,grievance_id uuid,status text DEFAULT 'pending');
 CREATE TABLE grievance_representation_records(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid,grievance_id uuid,claim_id uuid,case_kind text DEFAULT 'grievance',record_kind text,parent_record_id uuid REFERENCES grievance_representation_records(id),actor_office text,payload jsonb,recorded_by text,recorded_at timestamptz DEFAULT now(),CONSTRAINT grievance_representation_records_record_kind_check CHECK(record_kind IN('abandonment','beyond_control_exception','handoff_receipt','packet_executive_attestation','packet_recipient_receipt')),CONSTRAINT grievance_representation_records_parent_ck CHECK((record_kind IN('handoff_receipt','packet_executive_attestation','packet_recipient_receipt'))=(parent_record_id IS NOT NULL)));
 CREATE TABLE grievance_procedure_bindings(id uuid,organization_id uuid,grievance_id uuid,claim_id uuid,case_kind text,superseded_at timestamptz,reference_day date,regime text,procedure_route text,employer_ref text,bargaining_group text,classification text,determinations jsonb,matter_category text);
 CREATE TABLE procedural_rule_sources(id uuid,organization_id uuid,effective_from date,effective_to date,source_kind text DEFAULT 'policy');
 CREATE TABLE procedural_rule_sets(id uuid,organization_id uuid,source_id uuid,version integer,status text,regime text,procedure_route text,effective_from date,effective_to date,applicability jsonb,definition jsonb);
 CREATE TABLE grievance_deadlines(id uuid,organization_id uuid,grievance_id uuid,superseded_at timestamptz,status text,due_date timestamptz,calculation_provenance jsonb,deadline_type text,created_at timestamptz DEFAULT now());
 CREATE TABLE ue_authority_mandates(id uuid,organization_id uuid,principal_user_id text,kind text,status text,revoked_at timestamptz,revoked_by text,source_instrument text,powers text[],scope jsonb,granted_by text,requires_acceptance boolean,effective_at timestamptz,expires_at timestamptz,created_at timestamptz,issuance_rule_id uuid,approval_request_id uuid);
 CREATE TABLE ue_authority_issuance_rules(id uuid,organization_id uuid,domain text,operation text,status text,requires_acceptance boolean,allowed_powers text[],approved_by text[],drafted_by text,source_instrument text,created_at timestamptz,activated_at timestamptz,max_term_days integer,required_independent_approvals integer);
 CREATE TABLE ue_authority_acceptances(organization_id uuid,instrument_type text,instrument_id uuid,accepted_by text,accepted_at timestamptz);
 CREATE TABLE ue_authority_approval_requests(id uuid,organization_id uuid,subject_type text,subject_id uuid,status text,required_approvals integer,decided_at timestamptz,proposed_by text,subject_author_id text);
 CREATE TABLE ue_authority_approval_decisions(organization_id uuid,approval_request_id uuid,decision text,approver_user_id text,authority_line_user_id text,delegation_id uuid);
 CREATE TABLE ue_authority_recusals(organization_id uuid,principal_user_id text,resource_type text,resource_id uuid,lifted_at timestamptz,declared_at timestamptz,lifted_by text);
 CREATE TABLE case_authority_scopes(id uuid,organization_id uuid,case_id uuid);
 CREATE TABLE case_respondents(organization_id uuid,scope_id uuid,respondent_user_id text,revoked_at timestamptz,recorded_at timestamptz,revoked_proposal_id uuid,revoked_by text);
 CREATE TABLE audit_logs(id uuid DEFAULT gen_random_uuid(),organization_id uuid,resource_type text,resource_id text,user_id text,action text,details jsonb,created_at timestamptz DEFAULT now());
 CREATE FUNCTION user_management.auth_business_org_authorized(uuid,text[]) RETURNS boolean LANGUAGE sql AS $$SELECT current_setting('test.session',true)='valid'$$;
 CREATE FUNCTION public.ue_case_domain_authorized(uuid,uuid,text) RETURNS boolean LANGUAGE sql AS $$SELECT current_setting('test.case',true)='allow'$$;
 CREATE FUNCTION user_management.ue_authority_membership_rows(uuid,text[]) RETURNS TABLE(user_id text,organization_id uuid,member_active boolean,user_active boolean,lifecycle_state text) LANGUAGE sql AS $$SELECT principal,$1,current_setting('test.membership',true)='active',true,'active' FROM unnest($2) principal$$;
 CREATE FUNCTION public.ue_case_domain_row_current(xid) RETURNS boolean LANGUAGE sql AS $$SELECT $1::text=pg_catalog.txid_current()::text$$;`
export interface CaseDecisionFixtureDb { exec(text: string): Promise<unknown>; query(text: string, parameters?: unknown[]): Promise<unknown> }
export async function seedCaseDecisionGuardFixture(db: CaseDecisionFixtureDb) {
 await db.exec(`TRUNCATE organizations,collective_agreements,documents,document_versions,document_intakes,document_links,grievances,arbitrations,grievance_representation_records,audit_logs,grievance_procedure_bindings,procedural_rule_sets,procedural_rule_sources,grievance_deadlines,ue_authority_mandates,ue_authority_issuance_rules,ue_authority_acceptances,ue_authority_approval_requests,ue_authority_approval_decisions,ue_authority_recusals,case_authority_scopes,case_respondents CASCADE;
 INSERT INTO organizations VALUES('${O}','{}','ON','{}');
 INSERT INTO grievances(id,organization_id,status) VALUES('${C}','${O}','filed');
 INSERT INTO grievance_procedure_bindings VALUES('${B}','${O}','${C}',NULL,'grievance',NULL,'2026-11-29','synthetic','individual','employer','group','class','{}','eligible');
 INSERT INTO procedural_rule_sources VALUES('${S}','${O}','2020-01-01',NULL);
 INSERT INTO ue_authority_issuance_rules VALUES('${I}','${O}','executive_office','issue','active',true,ARRAY['case.review','case.determine','case.parent','case.represent'],ARRAY['adopter-a','adopter-b'],'drafter','Synthetic adopted issuance source','2020-01-01','2020-01-02',NULL,0);
 INSERT INTO ue_authority_mandates VALUES('${M}','${O}','reviewer','executive_office','active',NULL,NULL,'Synthetic institutional mandate',ARRAY['case.review','case.determine','case.parent','case.represent'],'{"resourceIds":["${C}"]}','issuer',true,'2020-01-03','2099-01-01','2020-01-03','${I}',NULL);
 INSERT INTO ue_authority_acceptances VALUES('${O}','mandate','${M}','reviewer','2020-01-04');
 INSERT INTO ue_authority_approval_requests VALUES('${X}','${O}','rule_adoption','${I}','satisfied',2,'2020-01-02','drafter',NULL);
 INSERT INTO ue_authority_approval_decisions VALUES('${O}','${X}','approved','adopter-a','adopter-a',NULL),('${O}','${X}','approved','adopter-b','adopter-b',NULL);`)
 await db.query(`INSERT INTO procedural_rule_sets VALUES($1,$2,$3,1,'adopted','synthetic','individual','2020-01-01',NULL,$4,$5)`,[R,O,S,{regime:'synthetic',procedureRoute:'individual',employerIds:'*',bargainingGroups:'*',classifications:'*'},{requiredDeterminations:[],workflow:policy}])
}
