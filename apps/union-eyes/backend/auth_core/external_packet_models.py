"""Canonical-current external packet declarations (prospective0114).

Two immutable stores confer no membership or case/file authority. Seven named
physical FKs are declared by the companion Drizzle source; explicit UUID fields
avoid creating different implicit indexes, cascading deletion or deferral.
Source integration imports these models separately after their reviewed freeze.
"""
from django.db import models
from django.db.models import Q
from django.db.models.expressions import RawSQL
from .member_lifecycle_models import PostgresLifecycleIndex, CanonicalLifecycleUniqueIndex

EXTERNAL_PACKET_MODEL_VERSION = "ue-external-packet-source/1"

class ExternalPacketRequests(models.Model):
    id = models.UUIDField(primary_key=True)
    organization_id = models.UUIDField()
    grievance_id = models.UUIDField()
    packet_id = models.UUIDField()
    attestation_record_id = models.UUIDField()
    representative_organization_id = models.UUIDField()
    representative_user_id = models.TextField()
    represented_member_user_id = models.TextField()
    issuer_user_id = models.TextField()
    operation_id = models.UUIDField()
    binding = models.JSONField()
    binding_sha256 = models.TextField()
    created_at = models.DateTimeField()
    expires_at = models.DateTimeField()

    class Meta:
        app_label = "auth_core"
        db_table = "ue_external_packet_requests"
        constraints = [
            models.CheckConstraint(name='ue_external_packet_request_distinct_org',condition=RawSQL('organization_id<>representative_organization_id',(),output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_external_packet_request_principals',condition=RawSQL('length(btrim(representative_user_id))>=1 AND length(btrim(representative_user_id))<=255 AND length(btrim(represented_member_user_id))>=1 AND length(btrim(represented_member_user_id))<=255 AND length(btrim(issuer_user_id))>=1 AND length(btrim(issuer_user_id))<=255 AND representative_user_id<>represented_member_user_id AND representative_user_id<>issuer_user_id AND issuer_user_id<>represented_member_user_id AND representative_user_id=btrim(representative_user_id) AND represented_member_user_id=btrim(represented_member_user_id) AND issuer_user_id=btrim(issuer_user_id)',(),output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_external_packet_request_term',condition=RawSQL('isfinite(created_at) AND isfinite(expires_at) AND expires_at>created_at',(),output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_external_packet_request_digest',condition=RawSQL("binding_sha256 ~ '^[a-f0-9]{64}$'",(),output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_external_packet_request_binding',condition=RawSQL("coalesce((jsonb_typeof(binding)='object' AND octet_length(binding::text)<=65536 AND binding->>'version'='ue-external-packet-binding/1' AND binding->>'purpose'='national_lro_handoff' AND binding->>'requestId'=id::text AND binding->>'organizationId'=organization_id::text AND binding->>'caseKind'='grievance' AND binding->>'caseId'=grievance_id::text AND binding->>'packetId'=packet_id::text AND binding->>'attestationRecordId'=attestation_record_id::text AND binding->>'representativeOrganizationId'=representative_organization_id::text AND binding->>'representativeUserId'=representative_user_id AND binding->>'representedMemberUserId'=represented_member_user_id AND binding->>'issuerUserId'=issuer_user_id),false)",(),output_field=models.BooleanField())),
        ]
        indexes = [
            CanonicalLifecycleUniqueIndex(fields=['organization_id','id'],name='ue_external_packet_request_org_id'),
            CanonicalLifecycleUniqueIndex(fields=['organization_id','issuer_user_id','operation_id'],name='ue_external_packet_request_operation'),
            PostgresLifecycleIndex(fields=['representative_organization_id','representative_user_id','created_at'],name='ue_external_packet_request_recipient'),
            PostgresLifecycleIndex(fields=['organization_id','grievance_id','created_at'],name='ue_external_packet_request_case'),
        ]

class ExternalPacketEvents(models.Model):
    id = models.UUIDField(primary_key=True)
    organization_id = models.UUIDField()
    request_id = models.UUIDField()
    event_kind = models.TextField()
    operation_id = models.UUIDField()
    recorded_by = models.TextField()
    recorded_at = models.DateTimeField()
    payload = models.JSONField()

    class Meta:
        app_label = "auth_core"
        db_table = "ue_external_packet_events"
        constraints = [
            models.CheckConstraint(name='ue_external_packet_event_kind',condition=RawSQL("event_kind IN('member_consented','grant_issued','member_withdrew','grant_revoked','approval_cast','archive_released','recipient_acknowledged')",(),output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_external_packet_event_actor',condition=RawSQL('length(btrim(recorded_by))>=1 AND length(btrim(recorded_by))<=255 AND isfinite(recorded_at)',(),output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_external_packet_event_payload',condition=RawSQL("jsonb_typeof(payload)='object' AND octet_length(payload::text)<=16384",(),output_field=models.BooleanField())),
            models.UniqueConstraint(fields=['organization_id','request_id','event_kind'],name='ue_external_packet_event_once',condition=Q(RawSQL("event_kind=ANY(ARRAY['member_consented'::text,'grant_issued'::text,'member_withdrew'::text,'grant_revoked'::text,'recipient_acknowledged'::text])",(),output_field=models.BooleanField()))),
        ]
        indexes = [
            CanonicalLifecycleUniqueIndex(fields=['organization_id','recorded_by','operation_id'],name='ue_external_packet_event_operation'),
            PostgresLifecycleIndex(fields=['organization_id','request_id','recorded_at'],name='ue_external_packet_event_request'),
        ]

