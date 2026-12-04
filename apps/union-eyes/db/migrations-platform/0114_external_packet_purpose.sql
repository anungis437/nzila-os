-- Prospective unregistered exact external packet purpose; legacy external document grants confer no packet authority.
CREATE UNIQUE INDEX ue_packet_external_source_org_id ON public.grievance_handoff_packets(organization_id,id);
CREATE UNIQUE INDEX ue_packet_external_attestation_org_id ON public.grievance_representation_records(organization_id,id);
CREATE TABLE public.ue_external_packet_requests(
 id uuid PRIMARY KEY,organization_id uuid NOT NULL REFERENCES public.organizations(id),grievance_id uuid NOT NULL,
 packet_id uuid NOT NULL,attestation_record_id uuid NOT NULL,representative_organization_id uuid NOT NULL REFERENCES public.organizations(id),
 representative_user_id text NOT NULL,represented_member_user_id text NOT NULL,issuer_user_id text NOT NULL,operation_id uuid NOT NULL,
 binding jsonb NOT NULL,binding_sha256 text NOT NULL,created_at timestamptz NOT NULL,expires_at timestamptz NOT NULL,
 CONSTRAINT ue_external_packet_request_case_fk FOREIGN KEY(organization_id,grievance_id) REFERENCES public.grievances(organization_id,id),
 CONSTRAINT ue_external_packet_request_source_fk FOREIGN KEY(organization_id,packet_id) REFERENCES public.grievance_handoff_packets(organization_id,id),
 CONSTRAINT ue_external_packet_request_attestation_fk FOREIGN KEY(organization_id,attestation_record_id) REFERENCES public.grievance_representation_records(organization_id,id),
 CONSTRAINT ue_external_packet_request_distinct_org CHECK(organization_id<>representative_organization_id),
 CONSTRAINT ue_external_packet_request_principals CHECK(length(btrim(representative_user_id)) BETWEEN 1 AND 255 AND length(btrim(represented_member_user_id)) BETWEEN 1 AND 255 AND length(btrim(issuer_user_id)) BETWEEN 1 AND 255 AND representative_user_id<>represented_member_user_id AND representative_user_id<>issuer_user_id AND issuer_user_id<>represented_member_user_id AND representative_user_id=btrim(representative_user_id) AND represented_member_user_id=btrim(represented_member_user_id) AND issuer_user_id=btrim(issuer_user_id)),
 CONSTRAINT ue_external_packet_request_term CHECK(isfinite(created_at) AND isfinite(expires_at) AND expires_at>created_at),
 CONSTRAINT ue_external_packet_request_digest CHECK(binding_sha256 ~ '^[a-f0-9]{64}$'),
 CONSTRAINT ue_external_packet_request_binding CHECK(coalesce((jsonb_typeof(binding)='object' AND octet_length(binding::text)<=65536 AND binding->>'version'='ue-external-packet-binding/1' AND binding->>'purpose'='national_lro_handoff' AND binding->>'requestId'=id::text AND binding->>'organizationId'=organization_id::text AND binding->>'caseKind'='grievance' AND binding->>'caseId'=grievance_id::text AND binding->>'packetId'=packet_id::text AND binding->>'attestationRecordId'=attestation_record_id::text AND binding->>'representativeOrganizationId'=representative_organization_id::text AND binding->>'representativeUserId'=representative_user_id AND binding->>'representedMemberUserId'=represented_member_user_id AND binding->>'issuerUserId'=issuer_user_id),false))
);
CREATE UNIQUE INDEX ue_external_packet_request_org_id ON public.ue_external_packet_requests(organization_id,id);
CREATE UNIQUE INDEX ue_external_packet_request_operation ON public.ue_external_packet_requests(organization_id,issuer_user_id,operation_id);
CREATE INDEX ue_external_packet_request_recipient ON public.ue_external_packet_requests(representative_organization_id,representative_user_id,created_at);
CREATE INDEX ue_external_packet_request_case ON public.ue_external_packet_requests(organization_id,grievance_id,created_at);
CREATE TABLE public.ue_external_packet_events(
 id uuid PRIMARY KEY,organization_id uuid NOT NULL REFERENCES public.organizations(id),request_id uuid NOT NULL,
 event_kind text NOT NULL,operation_id uuid NOT NULL,recorded_by text NOT NULL,recorded_at timestamptz NOT NULL,payload jsonb NOT NULL,
 CONSTRAINT ue_external_packet_event_request_fk FOREIGN KEY(organization_id,request_id) REFERENCES public.ue_external_packet_requests(organization_id,id),
 CONSTRAINT ue_external_packet_event_kind CHECK(event_kind IN('member_consented','grant_issued','member_withdrew','grant_revoked','approval_cast','archive_released','recipient_acknowledged')),
 CONSTRAINT ue_external_packet_event_actor CHECK(length(btrim(recorded_by)) BETWEEN 1 AND 255 AND isfinite(recorded_at)),
 CONSTRAINT ue_external_packet_event_payload CHECK(jsonb_typeof(payload)='object' AND octet_length(payload::text)<=16384)
);
CREATE UNIQUE INDEX ue_external_packet_event_operation ON public.ue_external_packet_events(organization_id,recorded_by,operation_id);
CREATE UNIQUE INDEX ue_external_packet_event_once ON public.ue_external_packet_events(organization_id,request_id,event_kind) WHERE event_kind IN('member_consented','grant_issued','member_withdrew','grant_revoked','recipient_acknowledged');
CREATE INDEX ue_external_packet_event_request ON public.ue_external_packet_events(organization_id,request_id,recorded_at);
-- Runtime/system have no raw table path. The constructor owner below is NOLOGIN, without role edges.
REVOKE ALL ON public.ue_external_packet_requests,public.ue_external_packet_events FROM PUBLIC,union_eyes_runtime,union_eyes_system;
ALTER TABLE public.ue_external_packet_requests OWNER TO ue_v2_owner;
ALTER TABLE public.ue_external_packet_events OWNER TO ue_v2_owner;
