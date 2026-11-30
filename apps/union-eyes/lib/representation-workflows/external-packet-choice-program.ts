/** Real source choices for a current source issuer. Names are directory
 * display facts only; office power comes from the existing audited/adopted
 * mandate chain plus canonical live standing, never a name or title. */
import {EXTERNAL_PACKET_OWNER} from './external-packet-owner'
import {EXTERNAL_PACKET_POWER} from './external-packet-contract'
export const EXTERNAL_PACKET_CHOICES_BODY=`
DECLARE org uuid:=nullif(current_setting('app.current_org_id',true),'')::uuid;actor text:=nullif(current_setting('app.current_user_id',true),'');
 candidates text[];packets jsonb;recipients jsonb;authorizers jsonb;result jsonb;power text;
 prior_org text:=current_setting('ue.external_packet_org',true);prior_case text:=current_setting('ue.external_packet_case',true);
BEGIN
 IF org IS NULL OR actor IS NULL OR public.ue_external_packet_current_actor_v1() IS NOT TRUE
  OR source_case IS NULL OR risk NOT IN('low','medium','high','critical') OR threshold<1
  OR (risk IN('high','critical') AND threshold<2) OR threshold>100 OR isfinite(until_at) IS NOT TRUE OR until_at<=clock_timestamp()
  THEN RETURN NULL;END IF;
 power:='${EXTERNAL_PACKET_POWER}:'||risk||':'||threshold::text;
 PERFORM set_config('ue.external_packet_org',org::text,true);PERFORM set_config('ue.external_packet_case',source_case::text,true);
 SELECT coalesce(array_agg(DISTINCT principal_user_id),'{}'::text[]) INTO candidates FROM public.ue_authority_mandates
  WHERE organization_id=org AND kind='executive_office' AND status='active' AND revoked_at IS NULL
   AND principal_user_id<>actor AND power=ANY(powers) AND scope->'resourceIds'=jsonb_build_array(source_case::text);
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||principal,0))
  FROM(SELECT DISTINCT principal FROM unnest(candidates||ARRAY[actor]) principal ORDER BY principal) people;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||source_case::text,0));
 IF public.ue_external_packet_actual_export_v1(org,source_case) IS NOT TRUE THEN
  PERFORM set_config('ue.external_packet_org',coalesce(prior_org,''),true);PERFORM set_config('ue.external_packet_case',coalesce(prior_case,''),true);RETURN NULL;END IF;
 IF EXISTS(SELECT FROM public.ue_authority_mandates WHERE organization_id=org AND kind='executive_office' AND status='active'
  AND revoked_at IS NULL AND principal_user_id<>actor AND power=ANY(powers) AND scope->'resourceIds'=jsonb_build_array(source_case::text)
  AND NOT(principal_user_id=ANY(candidates))) THEN RAISE EXCEPTION 'PACKET_CHOICE_AUTHORITY_CHANGED' USING ERRCODE='40001';END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('packetId',p.id,'packetSha256',p.packet_sha256,'recipientUserId',p.recipient_user_id,
  'assembledAt',p.assembled_at,'handoffRecordId',p.handoff_record_id,'attestationRecordId',s.id,'recordedBy',s.recorded_by,'attestation',s.payload)
  ORDER BY p.assembled_at DESC,p.id),'[]'::jsonb) INTO packets
 FROM public.grievance_handoff_packets p JOIN public.grievance_representation_records s ON s.organization_id=p.organization_id
  AND s.grievance_id=p.grievance_id AND s.case_kind='grievance' AND s.record_kind='packet_executive_attestation'
  AND s.parent_record_id=p.handoff_record_id AND (s.payload->>'packetId')=p.id::text
 WHERE p.organization_id=org AND p.grievance_id=source_case AND p.case_kind='grievance' AND p.handoff_record_id IS NOT NULL
  AND (p.manifest->'contentPolicy'->>'mode')='internal' AND (p.manifest->'contentPolicy'->>'purpose')='final_level_handoff';
 SELECT coalesce(jsonb_agg(jsonb_build_object('authorityId',a.id,'recipientUserId',a.representative_user_id,
  'recipientOrganizationId',a.representative_organization_id,'source',a.source,'effectiveAt',a.effective_at,'expiresAt',a.expires_at)
  ORDER BY a.created_at DESC,a.id),'[]'::jsonb) INTO recipients FROM public.representation_authorities a
 WHERE a.organization_id=org AND a.matter_type::text='grievance' AND a.matter_id=source_case AND a.created_by=actor
  AND a.status::text='pending' AND a.revoked_at IS NULL AND a.superseded_by_authority_id IS NULL
  AND a.scope=ARRAY['national_lro_handoff']::text[] AND a.metadata ? 'externalPacketRecipientClaim'
  AND a.effective_at<=clock_timestamp() AND a.expires_at>=until_at;
 SELECT coalesce(jsonb_agg(jsonb_build_object('userId',person,'name',coalesce((SELECT max(name) FROM public.organization_members directory
  WHERE directory.organization_id=org AND directory.user_id=person AND directory.deleted_at IS NULL HAVING count(*)=1),person)) ORDER BY person),'[]'::jsonb)
 INTO authorizers FROM unnest(candidates) person
 WHERE public.ue_external_packet_prepare_authorizer_v1(source_case,person) IS TRUE
  AND public.ue_external_packet_office_valid_v1(org,source_case,person,power,clock_timestamp(),until_at) IS TRUE;
 result:=jsonb_build_object('organizationId',org,'caseId',source_case,'riskClass',risk,'requiredApprovals',threshold,'expiresAt',until_at,
  'packets',packets,'recipients',recipients,'authorizers',authorizers);
 PERFORM set_config('ue.external_packet_org',coalesce(prior_org,''),true);PERFORM set_config('ue.external_packet_case',coalesce(prior_case,''),true);RETURN result;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.external_packet_org',coalesce(prior_org,''),true);PERFORM set_config('ue.external_packet_case',coalesce(prior_case,''),true);RAISE;END;`
export const EXTERNAL_PACKET_CHOICES_FUNCTION={schema:'public',name:'ue_external_packet_prepare_choices_v1',args:'source_case uuid, risk text, threshold integer, until_at timestamptz',
 returns:'jsonb',body:EXTERNAL_PACKET_CHOICES_BODY,owner:EXTERNAL_PACKET_OWNER,securityDefiner:true,volatility:'v',searchPath:['pg_catalog'],callers:['union_eyes_runtime']} as const
