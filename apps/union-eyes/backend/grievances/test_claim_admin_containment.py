"""The retired model admin cannot replace the canonical case authority boundary."""
from types import SimpleNamespace
from django.contrib import admin
from django.test import RequestFactory, SimpleTestCase
from .models import Claims


class ClaimAdminContainmentTests(SimpleTestCase):
    def test_staff_and_superuser_titles_grant_no_generic_case_access_or_mutation(self):
        registered = admin.site._registry[Claims]
        for superuser in (False, True):
            request = RequestFactory().get('/admin/grievances/claims/')
            request.user = SimpleNamespace(is_active=True, is_staff=True, is_superuser=superuser,
                                           has_perm=lambda *args: True)
            self.assertFalse(registered.has_module_permission(request))
            self.assertFalse(registered.has_view_permission(request))
            self.assertFalse(registered.has_add_permission(request))
            self.assertFalse(registered.has_change_permission(request))
            self.assertFalse(registered.has_delete_permission(request))
            self.assertNotIn('delete_selected', registered.get_actions(request))
