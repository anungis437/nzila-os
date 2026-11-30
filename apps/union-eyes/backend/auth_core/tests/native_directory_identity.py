"""Actual restricted ORM receipts; invoked only by the owned native test.

The bearer stays in this process environment, is resolved by the production
canonical bridge and is never written to an artifact or printed.
"""
import ast
import hashlib
import json
import os
import sys
from pathlib import Path
from unittest.mock import patch
from urllib.parse import unquote, urlparse
from uuid import uuid4

BACKEND = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(BACKEND))


def database(value):
    parsed = urlparse(value)
    if parsed.scheme not in ("postgres", "postgresql") or parsed.hostname not in ("127.0.0.1", "localhost", "::1"):
        raise ValueError("Owned loopback PostgreSQL required")
    if not parsed.path.startswith("/ue_native_"):
        raise ValueError("Owned native database required")
    return {"ENGINE": "django.db.backends.postgresql", "NAME": unquote(parsed.path[1:]),
            "USER": unquote(parsed.username), "PASSWORD": unquote(parsed.password),
            "HOST": parsed.hostname, "PORT": parsed.port, "CONN_MAX_AGE": 0}


def main():
    # No operator or system authority reaches the ORM process.
    if any(key in os.environ for key in ("UE_NATIVE_OPERATOR_URL", "UE_AUTHORITY_COMBINED_URL", "SYSTEM_DATABASE_URL", "AUTH_SYSTEM_DATABASE_URL")):
        raise AssertionError("Operator/system environment must be absent")
    bearer = os.environ.pop("UE_DIRECTORY_NATIVE_BEARER")
    organization = os.environ.pop("UE_DIRECTORY_NATIVE_ORG")
    scenario = os.environ.pop("UE_DIRECTORY_NATIVE_SCENARIO")
    prefix = os.environ.pop("UE_DIRECTORY_NATIVE_PREFIX")
    tree = ast.parse((BACKEND / "config/settings.py").read_text())
    installed = next(ast.literal_eval(n.value) for n in tree.body if isinstance(n, ast.Assign)
                     and any(isinstance(t, ast.Name) and t.id == "INSTALLED_APPS" for t in n.targets))
    from django.conf import settings
    settings.configure(INSTALLED_APPS=installed, DATABASES={
        "default": database(os.environ.pop("UE_DIRECTORY_NATIVE_RUNTIME_URL")),
        "ue_auth": database(os.environ.pop("UE_DIRECTORY_NATIVE_AUTH_URL"))},
        SECRET_KEY="owned-native-not-an-app-secret", USE_TZ=True,
        DEFAULT_AUTO_FIELD="django.db.models.BigAutoField")
    import django
    django.setup()
    from django.db import DatabaseError, NotSupportedError, connections, transaction
    from django.db.models.signals import post_save, pre_save
    from auth_core.canonical_context import bind_connection, resolve_actor, revoke_bridge
    from auth_core.directory_identity import DirectoryIdentityQuerySet
    from auth_core.models import OrganizationMembers
    actor = resolve_actor(bearer, organization)
    del bearer
    checks = []

    def row(user, **kwargs):
        return OrganizationMembers(organization_id=organization, user_id=user,
                                   role="member", name="Synthetic directory fact", email="native@example.test", **kwargs)

    def assert_receipt(obj, supplied):
        assert obj.id != supplied, "Server-minted identity must replace a supplied UUID"
        actual = OrganizationMembers.objects.get(pk=obj.pk)
        assert (str(actual.organization_id), actual.user_id) == (str(obj.organization_id), obj.user_id), "Receipt must bind exact organization/user"
        assert not OrganizationMembers.objects.filter(pk=supplied).exists(), "Supplied UUID must not persist"
        assert obj._state.adding is False and obj._state.db == "default", "Object must carry committed ORM state"

    try:
        with transaction.atomic():
            bind_connection("default", "union_eyes_runtime", actor)
            with connections["default"].cursor() as cursor:
                cursor.execute("SELECT current_user, session_user, (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=session_user)")
                role, login, bypass = cursor.fetchone()
                assert role == "union_eyes_runtime" and login != role and bypass is False
            checks.append("real_restricted_login_and_live_canonical_bridge")
            if scenario == "self":
                supplied = uuid4()
                obj = row(actor.user_id, id=supplied)
                obj.save()
                assert_receipt(obj, supplied)
                checks.append("ordinary_save_returns_server_uuid")
                updated, created = OrganizationMembers.objects.update_or_create(
                    organization_id=organization, user_id=actor.user_id,
                    defaults={"name": "Updated own directory name"})
                assert created is False and updated.pk == obj.pk
                checks.append("update_or_create_existing_identity")
                with transaction.atomic():
                    try:
                        OrganizationMembers.objects.create(organization_id=organization,
                            user_id=prefix + "other", role="member", name="Must refuse", email="native@example.test")
                    except DatabaseError as error:
                        assert "DIRECTORY_PERSON_CANONICAL_ACTOR_REQUIRED" in str(error)
                    else:
                        raise AssertionError("Member bound another person")
                with transaction.atomic():
                    try:
                        OrganizationMembers.objects.filter(pk=obj.pk).update(user_id=prefix + "retarget")
                    except DatabaseError as error:
                        assert "DIRECTORY_PERSON_IDENTITY_IMMUTABLE" in str(error)
                    else:
                        raise AssertionError("Directory identity retargeted")
                checks.append("other_person_and_retarget_denied")
            elif scenario == "bulk":
                signals = []
                def emitted(**kwargs):
                    signals.append(True)
                pre_save.connect(emitted, sender=OrganizationMembers, weak=False)
                post_save.connect(emitted, sender=OrganizationMembers, weak=False)
                try:
                    supplied = [uuid4(), uuid4()]
                    objs = [row(prefix + str(i), id=supplied[i], status=status)
                            for i, status in enumerate(("pending", "retired"))]
                    returned = OrganizationMembers.objects.bulk_create(objs, batch_size=1)
                    assert returned == objs and not signals
                    for obj, chosen in zip(objs, supplied):
                        assert_receipt(obj, chosen)
                    checks.append("business_only_pending_retired_batch_returns_real_ids_without_signals")
                    upsert = row(objs[0].user_id, id=uuid4())
                    upsert.name = "Updated through actual ON CONFLICT"
                    OrganizationMembers.objects.bulk_create([upsert], update_conflicts=True,
                        update_fields=["name"], unique_fields=["organization", "user_id"])
                    assert upsert.pk == objs[0].pk and OrganizationMembers.objects.get(pk=upsert.pk).name == upsert.name
                    checks.append("on_conflict_returns_existing_database_identity")
                    new, created = OrganizationMembers.objects.update_or_create(
                        organization_id=organization, user_id=prefix + "upsert-new",
                        defaults={"role": "member", "name": "New business fact", "email": "native@example.test"})
                    assert created and OrganizationMembers.objects.get(pk=new.pk).user_id == new.user_id
                    checks.append("update_or_create_new_returns_database_identity")
                finally:
                    pre_save.disconnect(emitted, sender=OrganizationMembers)
                    post_save.disconnect(emitted, sender=OrganizationMembers)
            elif scenario == "failure":
                called = []
                def forbidden(*args):
                    called.append(True)
                    raise AssertionError("No SQL allowed for ambiguous conflict mode")
                with connections["default"].execute_wrapper(forbidden):
                    try:
                        OrganizationMembers.objects.bulk_create([row(prefix + "ignore")], ignore_conflicts=True)
                    except NotSupportedError:
                        pass
                    else:
                        raise AssertionError("Ambiguous conflict mode accepted")
                assert not called
                checks.append("ignore_conflicts_refuses_before_sql")
                original = DirectoryIdentityQuerySet._batched_insert
                def incomplete(queryset, *args, **kwargs):
                    actual = original(queryset, *args, **kwargs)
                    return actual[:-1]
                def misordered(queryset, *args, **kwargs):
                    return list(reversed(original(queryset, *args, **kwargs)))
                # Each injected transport defect occurs AFTER genuine SQL INSERT.
                # The savepoint must remove all rows, not merely reject the result.
                for label, replacement in (("short", incomplete), ("order", misordered)):
                    try:
                        with transaction.atomic():
                            with patch.object(DirectoryIdentityQuerySet, "_batched_insert", replacement):
                                OrganizationMembers.objects.bulk_create([row(prefix + label + str(i)) for i in range(2)])
                    except DatabaseError as error:
                        assert ("incomplete" if label == "short" else "tuple differs") in str(error)
                    else:
                        raise AssertionError("Corrupt receipt accepted")
                    assert not OrganizationMembers.objects.filter(user_id__startswith=prefix + label).exists()
                    checks.append("actual_insert_" + label + "_receipt_rolls_back")
            else:
                raise AssertionError("Unknown bounded native scenario")
    finally:
        revoke_bridge(actor)
        connections.close_all()
    print(json.dumps({"scenario": scenario, "checks": checks, "count": len(checks)}))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # No connection URL, bearer, query parameters or framework tracebacks.
        import traceback
        frames = traceback.extract_tb(error.__traceback__)
        print(json.dumps({"failed": type(error).__name__,
                          "sourceLine": frames[-1].lineno if frames else None,
                          "messageSha256": hashlib.sha256(str(error).encode()).hexdigest()}))
        sys.exit(1)
