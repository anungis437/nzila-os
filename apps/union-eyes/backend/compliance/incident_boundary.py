"""Metadata-only alternate reader of the same governed incident boundary."""
from django.conf import settings
from django.db import connections
from rest_framework.exceptions import APIException, PermissionDenied


class IncidentCapabilityUnavailable(APIException):
    status_code = 501
    default_code = "incident_capability_unavailable"
    default_detail = "Use the governed Union Eyes incident workflow for attributed intake, corrections and retained archive."


def canonical_incident_actor(request):
    if not settings.UE_CANONICAL_BOOTSTRAP_V2:
        raise IncidentCapabilityUnavailable("Governed incident authority requires the canonical execution context.")
    raw = getattr(request, "_request", request)
    actor = getattr(raw, "_ue_canonical_actor", None)
    if actor is None or not actor.organization_id:
        raise PermissionDenied("A verified canonical organization session is required.")
    return actor


def scoped_incidents(request, queryset):
    actor = canonical_incident_actor(request)
    with connections["default"].cursor() as cursor:
        cursor.execute("SELECT to_regprocedure('public.ue_hs_incident_authorized(uuid,uuid,text)') IS NOT NULL")
        if cursor.fetchone()[0] is not True:
            raise IncidentCapabilityUnavailable("Governed health and safety incident storage is unavailable.")
    # The SQL predicate independently re-verifies the live principal, case assignment,
    # classification, current recusals/adversity and typed binding. Organization alone grants nothing.
    return queryset.filter(organization_id=actor.organization_id).exclude(status="archived").extra(
        where=["public.ue_hs_incident_authorized(organization_id,id,%s)"],
        params=["case:read_third_party_restricted"],
    )
