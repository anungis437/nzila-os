/** Prospective source-owned external packet programme. Never an alternate-principal request/session API. */
import {CASE_AUTHORITY_READER_ROLE} from '@/db/auth/case-authority-reader-schema'
import {EXTERNAL_PACKET_OWNER} from './external-packet-owner'
export {EXTERNAL_PACKET_OWNER} from './external-packet-owner'
export const EXTERNAL_PACKET_STORE_TABLES=['ue_external_packet_requests','ue_external_packet_events'] as const
export const EXTERNAL_PACKET_SCOPE_BODY=`
DECLARE actual_actor text:=NULLIF(current_setting('app.current_user_id',true),'');
 actual_org uuid:=NULLIF(current_setting('app.current_org_id',true),'')::uuid; party text;
 prior_request text:=current_setting('ue.external_packet_request',true);
 prior_org text:=current_setting('ue.external_packet_org',true); q record; permitted boolean:=false; result jsonb;
BEGIN
 party:=public.ue_external_packet_current_party_v1(requested_request_id);
 IF actual_actor IS NULL OR actual_org IS NULL OR party IS NULL THEN RETURN NULL;END IF;
 PERFORM set_config('ue.external_packet_request',requested_request_id::text,true);
 SELECT * INTO q FROM public.ue_external_packet_requests WHERE id=requested_request_id;
 IF FOUND AND q.binding->>'purpose'='national_lro_handoff' AND q.binding->>'version'='ue-external-packet-binding/1'
   AND isfinite(q.created_at) AND isfinite(q.expires_at) AND q.created_at<=clock_timestamp() AND q.expires_at>clock_timestamp() THEN
  PERFORM set_config('ue.external_packet_org',q.organization_id::text,true);
  IF party='issuer' AND actual_org=q.organization_id AND actual_actor=q.issuer_user_id THEN
   -- Source construction/review uses the genuine request actor's existing primary disclosure boundary.
   permitted:=true; -- The canonical-owner party bridge already proved current fixed sealed-export authority.
  ELSIF party IN('member','approver') AND actual_org=q.organization_id THEN
   -- Private source planning/consent/approval context only. No recipient grant
   -- or archive permission arises from this party admission.
   permitted:=true;
  ELSIF party='recipient' AND actual_org=q.representative_organization_id AND actual_actor=q.representative_user_id THEN
   -- Minimal private scope admission for canonical fact readers. The caller separately validates the complete
   -- current institutional approval/source/classification and application seal before any projection or bytes.
   permitted:=EXISTS(SELECT FROM public.ue_external_packet_events c WHERE c.organization_id=q.organization_id AND c.request_id=q.id
     AND c.event_kind='member_consented' AND c.recorded_by=q.represented_member_user_id
     AND c.payload->>'bindingSha256'=q.binding_sha256 AND c.payload->>'agreeExactPurpose'='true')
    AND EXISTS(SELECT FROM public.ue_external_packet_events g WHERE g.organization_id=q.organization_id AND g.request_id=q.id
     AND g.event_kind='grant_issued' AND g.recorded_by=q.issuer_user_id
     AND g.payload->'grant'->>'purpose'='ue-external-packet-grant/1'
     AND g.payload->'grant'->>'requestId'=q.id::text AND g.payload->'grant'->>'bindingSha256'=q.binding_sha256
     AND g.payload->'grant'->>'representativeUserId'=actual_actor
     AND g.payload->'grant'->>'representativeOrganizationId'=actual_org::text
     AND g.payload->'grant'->>'seal' ~ '^[a-f0-9]{64}$')
    AND NOT EXISTS(SELECT FROM public.ue_external_packet_events withdrawn WHERE withdrawn.organization_id=q.organization_id
     AND withdrawn.request_id=q.id AND withdrawn.event_kind IN('member_withdrew','grant_revoked'));
  END IF;
  IF permitted THEN result:=q.binding;END IF;
 END IF;
 PERFORM set_config('ue.external_packet_request',COALESCE(prior_request,''),true);
 PERFORM set_config('ue.external_packet_org',COALESCE(prior_org,''),true);
 RETURN result;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.external_packet_request',COALESCE(prior_request,''),true);
 PERFORM set_config('ue.external_packet_org',COALESCE(prior_org,''),true);
 RAISE;
END;
`
export const EXTERNAL_PACKET_SCOPE_FUNCTION={schema:'public',name:'ue_external_packet_scope_v1',args:'requested_request_id uuid',
  returns:'jsonb',body:EXTERNAL_PACKET_SCOPE_BODY,owner:EXTERNAL_PACKET_OWNER,securityDefiner:true,volatility:'v',
  searchPath:['pg_catalog'],callers:[EXTERNAL_PACKET_OWNER,CASE_AUTHORITY_READER_ROLE]} as const
export const EXTERNAL_PACKET_STORE_POLICIES=[
  {table:'ue_external_packet_requests',name:'ue_external_packet_request_private_list',command:'SELECT',predicate:`(
   organization_id::text=NULLIF(current_setting('ue.external_packet_list_org',true),'')
    AND (issuer_user_id=NULLIF(current_setting('ue.external_packet_list_actor',true),'')
     OR represented_member_user_id=NULLIF(current_setting('ue.external_packet_list_actor',true),'')
     OR (binding->'approverUserIds') ? NULLIF(current_setting('ue.external_packet_list_actor',true),'')))
   OR (representative_organization_id::text=NULLIF(current_setting('ue.external_packet_list_org',true),'')
    AND representative_user_id=NULLIF(current_setting('ue.external_packet_list_actor',true),''))`},
  {table:'ue_external_packet_requests',name:'ue_external_packet_request_private_read',command:'SELECT',predicate:"id::text=NULLIF(current_setting('ue.external_packet_request',true),'')"},
  {table:'ue_external_packet_requests',name:'ue_external_packet_request_private_insert',command:'INSERT',predicate:"id::text=NULLIF(current_setting('ue.external_packet_request',true),'') AND organization_id::text=NULLIF(current_setting('ue.external_packet_org',true),'')"},
  {table:'ue_external_packet_events',name:'ue_external_packet_event_private_read',command:'SELECT',predicate:"request_id::text=NULLIF(current_setting('ue.external_packet_request',true),'') AND organization_id::text=NULLIF(current_setting('ue.external_packet_org',true),'')"},
  {table:'ue_external_packet_events',name:'ue_external_packet_event_private_insert',command:'INSERT',predicate:"request_id::text=NULLIF(current_setting('ue.external_packet_request',true),'') AND organization_id::text=NULLIF(current_setting('ue.external_packet_org',true),'')"},
] as const
/** Role preparation is a trusted installer operation only. Existing same-name roles require exact source attestation;
 * they are never silently adopted by this constructor. A disposable forward proof also owns its global-role cleanup. */
export function compileExternalPacketRolePreparationSql(){
  return `DO $ue_packet_role$ BEGIN
   IF EXISTS(SELECT FROM pg_roles WHERE rolname='${EXTERNAL_PACKET_OWNER}') THEN
    RAISE EXCEPTION 'EXTERNAL_PACKET_EXISTING_ROLE_REQUIRES_SOURCE_ATTESTATION' USING ERRCODE='42501';END IF;
   CREATE ROLE ${EXTERNAL_PACKET_OWNER} NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
  END $ue_packet_role$;
  GRANT USAGE ON SCHEMA public,user_management TO ${EXTERNAL_PACKET_OWNER};
  GRANT SELECT,INSERT ON public.ue_external_packet_requests,public.ue_external_packet_events TO ${EXTERNAL_PACKET_OWNER};
  REVOKE ALL ON public.ue_external_packet_requests,public.ue_external_packet_events FROM PUBLIC,union_eyes_runtime,union_eyes_system;
  -- Existing auth/case helper ACLs stay unchanged; only NEW purpose bridges are callable by this owner.`
}
export function compileExternalPacketStorePolicySql(){
 return EXTERNAL_PACKET_STORE_POLICIES.map(p=>`CREATE POLICY ${p.name} ON public.${p.table} FOR ${p.command} TO ${EXTERNAL_PACKET_OWNER}
  ${p.command==='SELECT'?'USING':'WITH CHECK'}(${p.predicate});`).join('\n')
}
export function compileExternalPacketScopeSql(){
 const f=EXTERNAL_PACKET_SCOPE_FUNCTION
 return `CREATE FUNCTION public.${f.name}(${f.args}) RETURNS ${f.returns} LANGUAGE plpgsql VOLATILE SECURITY DEFINER
 SET search_path=pg_catalog AS $ue_packet_scope$${f.body}$ue_packet_scope$;
 ALTER FUNCTION public.${f.name}(uuid) OWNER TO ${f.owner};
 REVOKE ALL ON FUNCTION public.${f.name}(uuid) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION public.${f.name}(uuid) TO ${CASE_AUTHORITY_READER_ROLE};`
}

/** PostgreSQL-native physical fingerprint, deliberately NOT the application packet canonicalization/hash.
 * Captured only after the real constructor preview verifies the signed source, then recomputed on release.
 * Only admitted intakes enter the projection; ordinary abandoned upload staging does not rewrite the source.
 */
export const EXTERNAL_PACKET_SOURCE_FINGERPRINT_BODY=`
DECLARE body jsonb; linked_ids uuid[];
BEGIN
 SELECT coalesce(array_agg(DISTINCT document_id),'{}'::uuid[]) INTO linked_ids FROM public.document_links
  WHERE organization_id=row_org AND linked_entity_id=ue_external_packet_source_fingerprint_v1.case_id AND linked_entity_type::text IN('case','grievance');
 SELECT jsonb_build_object(
  'case',(SELECT to_jsonb(g) FROM public.grievances g WHERE g.organization_id=row_org AND g.id=ue_external_packet_source_fingerprint_v1.case_id),
  'scope',(SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.id),'[]'::jsonb) FROM public.case_authority_scopes s WHERE s.organization_id=row_org AND s.case_id=ue_external_packet_source_fingerprint_v1.case_id),
  'primaryMirror',(SELECT jsonb_build_object('claimId',c.claim_id,'memberId',c.member_id,'metadata',c.metadata) FROM public.claims c WHERE c.organization_id=row_org AND c.claim_id=ue_external_packet_source_fingerprint_v1.case_id),
  'events',(SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.id),'[]'::jsonb) FROM public.grievance_events e WHERE e.grievance_id=ue_external_packet_source_fingerprint_v1.case_id),
  'deadlines',(SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.id),'[]'::jsonb) FROM public.grievance_deadlines d WHERE d.grievance_id=ue_external_packet_source_fingerprint_v1.case_id),
  'procedureBindings',(SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.id),'[]'::jsonb) FROM public.grievance_procedure_bindings b
    WHERE b.organization_id=row_org AND b.case_kind='grievance' AND b.grievance_id=ue_external_packet_source_fingerprint_v1.case_id),
  'procedureFacts',(SELECT coalesce(jsonb_agg(to_jsonb(f) ORDER BY f.id),'[]'::jsonb) FROM public.grievance_procedural_facts f
    WHERE f.organization_id=row_org AND f.case_kind='grievance' AND f.grievance_id=ue_external_packet_source_fingerprint_v1.case_id),
  'procedureExceptions',(SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.id),'[]'::jsonb) FROM public.grievance_procedural_exceptions e
    WHERE e.organization_id=row_org AND e.case_kind='grievance' AND e.grievance_id=ue_external_packet_source_fingerprint_v1.case_id),
  'procedureRules',(SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb) FROM public.procedural_rule_sets r
    WHERE r.organization_id=row_org AND EXISTS(SELECT FROM public.grievance_procedure_bindings b
      WHERE b.organization_id=row_org AND b.case_kind='grievance' AND b.grievance_id=ue_external_packet_source_fingerprint_v1.case_id AND b.superseded_at IS NULL
        AND b.regime=r.regime AND b.procedure_route=r.procedure_route)),
  'procedureSources',(SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.id),'[]'::jsonb) FROM public.procedural_rule_sources s
    WHERE s.organization_id=row_org AND EXISTS(SELECT FROM public.procedural_rule_sets r JOIN public.grievance_procedure_bindings b
      ON b.organization_id=r.organization_id AND b.regime=r.regime AND b.procedure_route=r.procedure_route
      WHERE r.source_id=s.id AND b.case_kind='grievance' AND b.grievance_id=ue_external_packet_source_fingerprint_v1.case_id AND b.superseded_at IS NULL)),
  'procedureCalendars',(SELECT coalesce(jsonb_agg(to_jsonb(h) ORDER BY h.id),'[]'::jsonb) FROM public.procedural_holiday_calendars h
    WHERE h.organization_id=row_org AND EXISTS(SELECT FROM public.procedural_rule_sets r JOIN public.grievance_procedure_bindings b
      ON b.organization_id=r.organization_id AND b.regime=r.regime AND b.procedure_route=r.procedure_route
      CROSS JOIN LATERAL jsonb_array_elements(r.definition->'clocks') clock
      WHERE b.case_kind='grievance' AND b.grievance_id=ue_external_packet_source_fingerprint_v1.case_id AND b.superseded_at IS NULL AND (clock->>'holidayCalendarKey')=h.calendar_key)),
  'agreement',(SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.id),'[]'::jsonb) FROM public.collective_agreements a WHERE a.organization_id=row_org AND
    (a.id=(SELECT g.cba_id FROM public.grievances g WHERE g.organization_id=row_org AND g.id=ue_external_packet_source_fingerprint_v1.case_id)
     OR a.id=(SELECT b.agreement_id FROM public.grievance_procedure_bindings b WHERE b.organization_id=row_org
       AND b.case_kind='grievance' AND b.grievance_id=ue_external_packet_source_fingerprint_v1.case_id AND b.superseded_at IS NULL))),
  'representation',(SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb) FROM public.grievance_representation_records r
    WHERE r.organization_id=row_org AND r.grievance_id=ue_external_packet_source_fingerprint_v1.case_id AND r.case_kind='grievance'
      AND r.record_kind NOT IN('packet_executive_attestation','packet_recipient_receipt')),
  'documents',(SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.id),'[]'::jsonb) FROM public.documents d WHERE d.organization_id=row_org AND d.id=ANY(linked_ids)),
  'links',(SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.id),'[]'::jsonb) FROM public.document_links l WHERE l.organization_id=row_org AND l.document_id=ANY(linked_ids)),
  'versions',(SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY v.id),'[]'::jsonb) FROM public.document_versions v WHERE v.organization_id=row_org AND v.document_id=ANY(linked_ids)),
  'acceptedIntakes',(SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.id),'[]'::jsonb) FROM public.document_intakes i
    WHERE i.organization_id=row_org AND i.accepted_document_id=ANY(linked_ids) AND i.status='accepted' AND i.object_state='attached'),
  'importEvidence',(SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.id),'[]'::jsonb) FROM public.ue_imported_document_evidence i WHERE i.organization_id=row_org AND i.document_id=ANY(linked_ids)),
  'counselControl',(SELECT coalesce(jsonb_agg(to_jsonb(w) ORDER BY w.id),'[]'::jsonb) FROM public.ue_authority_workaid_matters w WHERE w.organization_id=row_org AND w.case_id=ue_external_packet_source_fingerprint_v1.case_id)
 ) INTO body;
 IF body->'case' IS NULL OR body->'case'='null'::jsonb THEN RETURN NULL;END IF;
 RETURN encode(sha256(convert_to(body::text,'UTF8')),'hex');
END;
`
export const EXTERNAL_PACKET_SOURCE_FINGERPRINT_FUNCTION={schema:'public',name:'ue_external_packet_source_fingerprint_v1',
 args:'row_org uuid, case_id uuid',returns:'text',body:EXTERNAL_PACKET_SOURCE_FINGERPRINT_BODY,owner:EXTERNAL_PACKET_OWNER,
 securityDefiner:false,volatility:'v',searchPath:['pg_catalog'],callers:[EXTERNAL_PACKET_OWNER]} as const

/** Private tuple callback for the canonical-owner session bridge only. It reveals no content, contact details or storage keys. */
export const EXTERNAL_PACKET_BOUND_PARTIES_BODY=`
DECLARE q record;result jsonb;prior_request text:=current_setting('ue.external_packet_request',true);
 prior_org text:=current_setting('ue.external_packet_org',true); original_recipient text; original_lineage text; resources jsonb;
BEGIN
 PERFORM set_config('ue.external_packet_request',requested_request_id::text,true);
 SELECT id,organization_id,grievance_id,packet_id,attestation_record_id,issuer_user_id,representative_user_id,
   representative_organization_id,represented_member_user_id,created_at,expires_at,binding INTO q FROM public.ue_external_packet_requests WHERE id=requested_request_id;
 IF FOUND THEN
  PERFORM set_config('ue.external_packet_org',q.organization_id::text,true);
  SELECT recipient_user_id,content->'caseRecord'->>'identityLineageSha256' INTO original_recipient,original_lineage FROM public.grievance_handoff_packets
   WHERE organization_id=q.organization_id AND grievance_id=q.grievance_id AND id=q.packet_id AND case_kind='grievance';
  IF FOUND AND (q.binding->>'originalRecipientUserId') IS NOT DISTINCT FROM original_recipient THEN
   SELECT coalesce(jsonb_agg(document_id::text ORDER BY document_id),'[]'::jsonb) INTO resources
    FROM (SELECT DISTINCT document_id FROM public.document_links WHERE organization_id=q.organization_id
     AND linked_entity_id=q.grievance_id AND linked_entity_type::text IN('case','grievance')) links;
   result:=jsonb_build_object('requestId',q.id,'organizationId',q.organization_id,'caseId',q.grievance_id,'packetId',q.packet_id,
  'attestationRecordId',q.attestation_record_id,'issuerUserId',q.issuer_user_id,'representativeUserId',q.representative_user_id,
  'representativeOrganizationId',q.representative_organization_id,'representedMemberUserId',q.represented_member_user_id,
  'originalRecipientUserId',original_recipient,'approverUserIds',q.binding->'approverUserIds','purpose',q.binding->>'purpose',
  'originalIdentityLineage',original_lineage,
  'createdAt',q.created_at,'expiresAt',q.expires_at,'resourceIds',resources);
  END IF;
 END IF;
 PERFORM set_config('ue.external_packet_request',coalesce(prior_request,''),true);
 PERFORM set_config('ue.external_packet_org',coalesce(prior_org,''),true);RETURN result;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.external_packet_request',coalesce(prior_request,''),true);
 PERFORM set_config('ue.external_packet_org',coalesce(prior_org,''),true);RAISE;
END;
`
export const EXTERNAL_PACKET_BOUND_PARTIES_FUNCTION={schema:'public',name:'ue_external_packet_bound_parties_v1',args:'requested_request_id uuid',
 returns:'jsonb',body:EXTERNAL_PACKET_BOUND_PARTIES_BODY,owner:EXTERNAL_PACKET_OWNER,securityDefiner:true,volatility:'v',
 searchPath:['pg_catalog'],callers:[CASE_AUTHORITY_READER_ROLE]} as const
