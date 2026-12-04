"""Offline ORM state/control checks. Genuine restricted DML has separate native proof."""
import ast
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

BACKEND = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(BACKEND))
import django
from django.apps import apps
from django.conf import settings
if not settings.configured:
    tree = ast.parse((BACKEND / "config/settings.py").read_text())
    installed = next(ast.literal_eval(n.value) for n in tree.body if isinstance(n, ast.Assign)
                     and any(isinstance(t, ast.Name) and t.id == "INSTALLED_APPS" for t in n.targets))
    settings.configure(INSTALLED_APPS=installed, DATABASES={"default": {
        "ENGINE": "django.db.backends.postgresql", "NAME": "offline_no_connection",
        "HOST": "127.0.0.1", "PORT": "1"}}, SECRET_KEY="offline-not-an-app-secret",
        USE_TZ=True, DEFAULT_AUTO_FIELD="django.db.models.BigAutoField")
if not apps.ready:
    django.setup()
from django.db import models, NotSupportedError
from django.db.backends.base.base import BaseDatabaseWrapper
from django.db.migrations.state import ModelState, ProjectState
from django.db.migrations.autodetector import MigrationAutodetector
from django.db.migrations.graph import MigrationGraph
from auth_core.models import OrganizationMembers, Organizations, BaseModel
from auth_core.directory_identity import directory_primary_key, DirectoryIdentityQuerySet


class DirectoryIdentitySourceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.no_database = patch.object(BaseDatabaseWrapper, "connect", side_effect=AssertionError("OFFLINE_CONNECTION_FORBIDDEN"))
        cls.no_database.start()

    @classmethod
    def tearDownClass(cls):
        cls.no_database.stop()
        super().tearDownClass()

    def test_uuid_default_options_and_column_order_are_unchanged(self):
        before = BaseModel._meta.get_field("id")
        after = OrganizationMembers._meta.get_field("id")
        self.assertEqual(before.deconstruct(), after.deconstruct())
        self.assertEqual(after.get_internal_type(), "UUIDField")
        self.assertEqual(after.creation_counter, before.creation_counter)
        self.assertIs(OrganizationMembers._meta.local_fields[0], after)
        self.assertTrue(after.db_returning)
        self.assertIn(after, OrganizationMembers._meta.db_returning_fields)
        self.assertIs(OrganizationMembers.objects._queryset_class, DirectoryIdentityQuerySet)

    def test_migration_autodetector_sees_no_storage_or_manager_change(self):
        after = ProjectState.from_apps(apps)
        before = after.clone()
        model = before.models[("auth_core", "organizationmembers")]
        model.fields["id"] = BaseModel._meta.get_field("id").clone()
        model.managers = []
        self.assertEqual(ModelState.from_model(OrganizationMembers).managers, [])
        self.assertEqual(MigrationAutodetector(before, after).changes(graph=MigrationGraph()), {})

    def test_ambiguous_conflict_mode_refuses_before_any_connection(self):
        with self.assertRaisesRegex(NotSupportedError, "exact per-object identities"):
            OrganizationMembers.objects.bulk_create([OrganizationMembers()], ignore_conflicts=True)

    def test_invalid_batch_and_repeated_objects_refuse_before_any_connection(self):
        obj = OrganizationMembers()
        with self.assertRaisesRegex(ValueError, "positive integer"):
            OrganizationMembers.objects.bulk_create([obj], batch_size=0)
        with self.assertRaisesRegex(ValueError, "distinct object"):
            OrganizationMembers.objects.bulk_create([obj, obj])

    def test_wrong_model_refuses_without_partial_write(self):
        with self.assertRaisesRegex(TypeError, "different concrete model"):
            OrganizationMembers.objects.bulk_create([Organizations()])

    def test_primary_key_factory_refuses_unreviewed_storage_type(self):
        with self.assertRaisesRegex(TypeError, "UUID primary key"):
            directory_primary_key(models.IntegerField(primary_key=True))


if __name__ == "__main__":
    unittest.main(verbosity=2)
