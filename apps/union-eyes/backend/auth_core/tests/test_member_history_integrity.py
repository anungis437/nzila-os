"""Unsupported ORM/admin ingress cannot reveal or mutate canonical member history."""
from django.contrib.admin.sites import AdminSite
from django.test import SimpleTestCase
from auth_core.admin import MemberHistoryEventsAdmin
from auth_core.models import MemberHistoryEvents
from auth_core.serializers import MemberHistoryEventsSerializer
from auth_core.views import MemberHistoryEventsViewSet


class MemberHistoryIngressTest(SimpleTestCase):
    def test_generic_api_denies_even_an_authenticated_django_user(self):
        view = MemberHistoryEventsViewSet()
        self.assertFalse(view.get_permissions()[0].has_permission(object(), view))
        self.assertEqual(view.get_queryset().query.is_empty(), True)
        self.assertNotIn('post', view.http_method_names)
        self.assertNotIn('patch', view.http_method_names)
        self.assertNotIn('delete', view.http_method_names)

    def test_generic_admin_has_no_read_or_write_authority(self):
        admin = MemberHistoryEventsAdmin(MemberHistoryEvents, AdminSite())
        for check in [admin.has_module_permission, admin.has_view_permission, admin.has_add_permission,
                      admin.has_change_permission, admin.has_delete_permission]:
            self.assertFalse(check(object()))

    def test_serializer_cannot_create_an_actor_identity_or_correction(self):
        serializer = MemberHistoryEventsSerializer()
        for field in serializer.fields.values():
            self.assertTrue(field.read_only)
