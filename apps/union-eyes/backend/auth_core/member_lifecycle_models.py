"""Canonical source for documentary member lifecycle stores (prospective0108).

No portal/case/office authority is conferred here. Four named physical organization
FKs remain owned by the companion Drizzle declaration; UUID fields avoid inventing
Django FK names, implicit indexes, cascading deletion or different deferral.
"""
from django.db import models
from django.contrib.postgres.fields import ArrayField
from django.db.models.expressions import RawSQL

MEMBER_LIFECYCLE_MODEL_VERSION = "ue-member-lifecycle-source/1"


class PostgresLifecycleIndex(models.Index):
    """These reviewed ASCII PostgreSQL index names fit its 63-byte limit."""
    max_name_length = 63


class CanonicalLifecycleUniqueIndex(PostgresLifecycleIndex):
    """Full UNIQUE INDEX, not a new UNIQUE constraint or a partial-index substitute.

    Use the locked Django PostgreSQL schema editor, retaining deconstruction and
    exact key order. The existing current-source collector owns the emitted DDL.
    """
    def create_sql(self, model, schema_editor, using="", **kwargs):
        if self.expressions or self.condition is not None or self.include or self.opclasses or using or any(order for _,order in self.fields_orders):
            raise ValueError("MEMBER_LIFECYCLE_FULL_UNIQUE_INDEX_REQUIRED")
        fields = [model._meta.get_field(name) for name,_ in self.fields_orders]
        if schema_editor.connection.vendor != "postgresql":
            raise ValueError("MEMBER_LIFECYCLE_POSTGRES_SOURCE_REQUIRED")
        statement = schema_editor._create_unique_sql(model, fields, name=self.name, **kwargs)
        if statement is None:
            raise ValueError("MEMBER_LIFECYCLE_FULL_UNIQUE_INDEX_REQUIRED")
        # Retain the editor's typed/quoted reference parts, using its PostgreSQL
        # full-index template instead of its default UNIQUE-constraint template.
        statement.template = schema_editor.sql_create_unique_index
        return statement


class MemberLifecycleEvents(models.Model):
    id = models.UUIDField(primary_key=True)
    organization_id = models.UUIDField()
    member_user_id = models.TextField()
    facet = models.TextField()
    value = models.TextField()
    revision = models.IntegerField()
    effective_from = models.DateTimeField()
    effective_until = models.DateTimeField(null=True, blank=True)
    review_state = models.TextField()
    evidence_ref = models.TextField()
    note = models.TextField(null=True, blank=True)
    recorded_by = models.TextField()
    recorded_at = models.DateTimeField(db_default=models.Func(function="transaction_timestamp", output_field=models.DateTimeField()))
    operation_id = models.UUIDField()

    class Meta:
        app_label = "auth_core"
        db_table = "ue_member_lifecycle_events"
        constraints = [
            models.CheckConstraint(name='ue_member_fact_revision_positive', condition=RawSQL('revision>0', (), output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_member_fact_review_state', condition=RawSQL("review_state IN('documented','requires_review')", (), output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_member_fact_source', condition=RawSQL('length(btrim(evidence_ref)) BETWEEN 1 AND 200', (), output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_member_fact_note', condition=RawSQL('length(note)<=2000', (), output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_member_fact_effective_range', condition=RawSQL('isfinite(effective_from) AND (effective_until IS NULL OR (isfinite(effective_until) AND effective_until>effective_from))', (), output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_member_fact_domain', condition=RawSQL("CASE facet WHEN 'represented_worker' THEN value IN('represented','not_represented','unknown')\n WHEN 'membership_card' THEN value IN('recorded','not_recorded','withdrawn','unknown')\n WHEN 'standing' THEN value IN('in_standing','exception_recorded','not_in_standing','unknown')\n WHEN 'representation_rights' THEN value IN('recorded','restricted','requires_review','unknown')\n WHEN 'democratic_rights' THEN value IN('recorded','restricted','requires_review','unknown')\n WHEN 'membership_status' THEN value IN('pending','active','on_leave','suspended','inactive','retired','unknown')\n WHEN 'membership_category' THEN value IN('regular','student','term','casual','workforce_adjusted','unknown') ELSE false END", (), output_field=models.BooleanField())),
        ]
        indexes = [
            CanonicalLifecycleUniqueIndex(fields=['organization_id', 'operation_id'], name='ue_member_fact_operation'),
            CanonicalLifecycleUniqueIndex(fields=['organization_id', 'member_user_id', 'facet', 'revision'], name='ue_member_fact_revision'),
            PostgresLifecycleIndex(fields=['organization_id', 'member_user_id', 'recorded_at', 'id'], name='ue_member_lifecycle_history'),
        ]

class MemberTransferEvents(models.Model):
    id = models.UUIDField(primary_key=True)
    transfer_id = models.UUIDField()
    source_organization_id = models.UUIDField()
    destination_organization_id = models.UUIDField()
    member_user_id = models.TextField()
    revision = models.IntegerField()
    action = models.TextField()
    effective_from = models.DateTimeField()
    evidence_ref = models.TextField()
    consent_evidence_ref = models.TextField()
    note = models.TextField(null=True, blank=True)
    recorded_by = models.TextField()
    recorded_at = models.DateTimeField(db_default=models.Func(function="transaction_timestamp", output_field=models.DateTimeField()))
    operation_id = models.UUIDField()

    class Meta:
        app_label = "auth_core"
        db_table = "ue_member_transfer_events"
        constraints = [
            models.CheckConstraint(name='ue_member_transfer_revision_positive', condition=RawSQL('revision>0', (), output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_member_transfer_action', condition=RawSQL("action IN('requested','destination_confirmed','source_reviewed','completed','disputed','appealed','resolved','cancelled')", (), output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_member_transfer_effective', condition=RawSQL('isfinite(effective_from)', (), output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_member_transfer_source', condition=RawSQL('length(btrim(evidence_ref)) BETWEEN 1 AND 200', (), output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_member_transfer_consent', condition=RawSQL('length(btrim(consent_evidence_ref)) BETWEEN 1 AND 200', (), output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_member_transfer_note', condition=RawSQL('length(note)<=2000', (), output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_member_transfer_distinct_orgs', condition=RawSQL('source_organization_id<>destination_organization_id', (), output_field=models.BooleanField())),
        ]
        indexes = [
            CanonicalLifecycleUniqueIndex(fields=['transfer_id', 'revision'], name='ue_member_transfer_revision'),
            CanonicalLifecycleUniqueIndex(fields=['source_organization_id', 'operation_id'], name='ue_member_transfer_operation'),
            PostgresLifecycleIndex(fields=['destination_organization_id', 'source_organization_id', 'transfer_id', 'revision'], name='ue_member_transfer_scope'),
        ]

class MemberIdentityReviewEvents(models.Model):
    id = models.UUIDField(primary_key=True)
    review_id = models.UUIDField()
    organization_id = models.UUIDField()
    revision = models.IntegerField()
    status = models.TextField()
    origin = models.TextField()
    source_system = models.TextField()
    external_member_id = models.TextField()
    review_digest = models.TextField()
    candidate_member_ids = ArrayField(models.UUIDField())
    selected_member_id = models.UUIDField(null=True, blank=True)
    evidence_ref = models.TextField()
    note = models.TextField(null=True, blank=True)
    recorded_by = models.TextField()
    recorded_at = models.DateTimeField(db_default=models.Func(function="transaction_timestamp", output_field=models.DateTimeField()))
    operation_id = models.UUIDField()

    class Meta:
        app_label = "auth_core"
        db_table = "ue_member_identity_review_events"
        constraints = [
            models.CheckConstraint(name='ue_member_identity_revision_positive', condition=RawSQL('revision>0', (), output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_member_identity_status', condition=RawSQL("status IN('opened','resolved','rejected')", (), output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_member_identity_origin', condition=RawSQL("origin IN('manual','import')", (), output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_member_identity_source', condition=RawSQL('length(btrim(source_system)) BETWEEN 1 AND 100', (), output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_member_identity_external', condition=RawSQL('length(btrim(external_member_id)) BETWEEN 1 AND 255', (), output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_member_identity_digest', condition=RawSQL("review_digest~'^[a-f0-9]{64}$'", (), output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_member_identity_candidates', condition=RawSQL('cardinality(candidate_member_ids) BETWEEN 0 AND 20', (), output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_member_identity_evidence', condition=RawSQL('length(btrim(evidence_ref)) BETWEEN 1 AND 200', (), output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_member_identity_note', condition=RawSQL('length(note)<=2000', (), output_field=models.BooleanField())),
            models.CheckConstraint(name='ue_member_identity_selected', condition=RawSQL("(status='resolved')=(selected_member_id IS NOT NULL)", (), output_field=models.BooleanField())),
        ]
        indexes = [
            CanonicalLifecycleUniqueIndex(fields=['review_id', 'revision'], name='ue_member_identity_revision'),
            CanonicalLifecycleUniqueIndex(fields=['organization_id', 'operation_id'], name='ue_member_identity_operation'),
            PostgresLifecycleIndex(fields=['organization_id', 'source_system', 'external_member_id', 'review_id', 'revision'], name='ue_member_identity_review_scope'),
        ]
