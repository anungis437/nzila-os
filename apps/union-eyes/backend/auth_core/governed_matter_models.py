"""Canonical source for governed matters (migrations-platform 0121).

Typed confidential matters, their append-only act log and party register. No account, case, office, voting or
finance authority is conferred here. The physical organization FKs are owned by the companion Drizzle declaration;
UUID fields avoid inventing Django FK names, implicit indexes or cascading deletion.
"""
from django.db import models
from django.db.models.expressions import RawSQL

from .member_lifecycle_models import CanonicalLifecycleUniqueIndex, PostgresLifecycleIndex

GOVERNED_MATTER_MODEL_VERSION = "ue-governed-matter-source/1"


def _check(name, sql):
    return models.CheckConstraint(name=name, condition=RawSQL(sql, (), output_field=models.BooleanField()))


def _transaction_timestamp():
    return models.Func(function="transaction_timestamp", output_field=models.DateTimeField())


class GovernedMatters(models.Model):
    id = models.UUIDField(primary_key=True)
    organization_id = models.UUIDField()
    matter_type = models.TextField()
    subject_member_user_id = models.TextField(null=True, blank=True)
    title = models.TextField()
    opened_by = models.TextField()
    opened_at = models.DateTimeField(db_default=_transaction_timestamp())
    operation_id = models.UUIDField()

    class Meta:
        app_label = "auth_core"
        db_table = "ue_governed_matters"
        constraints = [
            _check('ue_governed_matter_type', "matter_type ~ '^[a-z][a-z0-9_]{2,62}$'"),
            _check('ue_governed_matter_subject', 'subject_member_user_id IS NULL OR length(btrim(subject_member_user_id)) BETWEEN 1 AND 255'),
            _check('ue_governed_matter_title', 'length(btrim(title)) BETWEEN 3 AND 200'),
        ]
        indexes = [
            CanonicalLifecycleUniqueIndex(fields=['organization_id', 'operation_id'], name='ue_governed_matter_operation'),
            PostgresLifecycleIndex(fields=['organization_id', 'matter_type', 'opened_at'], name='ue_governed_matter_type_scope'),
        ]


class GovernedMatterActs(models.Model):
    id = models.UUIDField(primary_key=True)
    organization_id = models.UUIDField()
    matter_id = models.UUIDField()
    revision = models.IntegerField()
    act = models.TextField()
    payload = models.JSONField()
    evidence_ref = models.TextField(null=True, blank=True)
    decision_mandate_id = models.UUIDField(null=True, blank=True)
    recorded_by = models.TextField()
    recorded_at = models.DateTimeField(db_default=_transaction_timestamp())
    operation_id = models.UUIDField()

    class Meta:
        app_label = "auth_core"
        db_table = "ue_governed_matter_acts"
        constraints = [
            _check('ue_governed_act_revision_positive', 'revision>0'),
            _check('ue_governed_act_name', "act ~ '^[a-z][a-z0-9_]{2,62}$'"),
            _check('ue_governed_act_payload', "jsonb_typeof(payload)='object' AND octet_length(payload::text)<=32768"),
            _check('ue_governed_act_evidence', 'evidence_ref IS NULL OR length(btrim(evidence_ref)) BETWEEN 1 AND 200'),
        ]
        indexes = [
            CanonicalLifecycleUniqueIndex(fields=['matter_id', 'revision'], name='ue_governed_act_revision'),
            CanonicalLifecycleUniqueIndex(fields=['organization_id', 'operation_id'], name='ue_governed_act_operation'),
        ]


class GovernedMatterParties(models.Model):
    id = models.UUIDField(primary_key=True)
    organization_id = models.UUIDField()
    matter_id = models.UUIDField()
    revision = models.IntegerField()
    principal_user_id = models.TextField()
    party_role = models.TextField()
    action = models.TextField()
    recorded_by = models.TextField()
    recorded_at = models.DateTimeField(db_default=_transaction_timestamp())
    operation_id = models.UUIDField()

    class Meta:
        app_label = "auth_core"
        db_table = "ue_governed_matter_parties"
        constraints = [
            _check('ue_governed_party_revision_positive', 'revision>0'),
            _check('ue_governed_party_principal', 'length(btrim(principal_user_id)) BETWEEN 1 AND 255'),
            _check('ue_governed_party_role', "party_role IN('handler','body_member','subject','representative','observer')"),
            _check('ue_governed_party_action', "action IN('granted','revoked')"),
        ]
        indexes = [
            CanonicalLifecycleUniqueIndex(fields=['matter_id', 'revision'], name='ue_governed_party_revision'),
            CanonicalLifecycleUniqueIndex(fields=['organization_id', 'operation_id'], name='ue_governed_party_operation'),
            PostgresLifecycleIndex(fields=['organization_id', 'principal_user_id', 'matter_id', 'revision'], name='ue_governed_party_scope'),
        ]
