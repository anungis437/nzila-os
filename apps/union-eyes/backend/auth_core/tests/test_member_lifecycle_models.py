"""Offline three-model source parity. No settings secrets, migration replay or database connection."""
import re
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import django
from django.apps import apps
from django.conf import settings
if not settings.configured:
    settings.configure(INSTALLED_APPS=[], DATABASES={'default': {'ENGINE':'django.db.backends.postgresql','NAME':'source_only_no_connection','HOST':'127.0.0.1','PORT':'1'}},SECRET_KEY='offline-model-test-not-an-application-secret',USE_TZ=True)
if not apps.ready:
    django.setup()
from django.db import connection
from django.db.backends.base.base import BaseDatabaseWrapper
from django.db.models.fields import NOT_PROVIDED
from auth_core.member_lifecycle_models import (
    MemberLifecycleEvents,MemberTransferEvents,MemberIdentityReviewEvents,
    CanonicalLifecycleUniqueIndex,MEMBER_LIFECYCLE_MODEL_VERSION,
)

MODELS=[MemberLifecycleEvents,MemberTransferEvents,MemberIdentityReviewEvents]
ROOT=Path(__file__).resolve().parents[5]
SQL=(ROOT/'apps/union-eyes/db/migrations-platform/0108_member_lifecycle_facts.sql').read_text()

def checks(block):
    result={}
    for match in re.finditer(r'CONSTRAINT (\w+) CHECK\(',block):
        start=match.end();index=start;depth=1;quoted=False
        while depth:
            c=block[index]
            if c=="'":
                if quoted and index+1<len(block) and block[index+1]=="'":
                    index+=2;continue
                quoted=not quoted
            if not quoted:
                if c=='(':depth+=1
                if c==')':depth-=1
            index+=1
        result[match[1]]=block[start:index-1]
    return result

class MemberLifecycleModelSourceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.no_connection=patch.object(BaseDatabaseWrapper,'connect',side_effect=AssertionError('SOURCE_TEST_DATABASE_CONNECTION_FORBIDDEN'))
        cls.no_connection.start()
        with connection.schema_editor(collect_sql=True,atomic=False) as editor:
            for model in MODELS:editor.create_model(model)
        cls.ddl='\n'.join(editor.collected_sql)

    @classmethod
    def tearDownClass(cls):
        cls.no_connection.stop();super().tearDownClass()

    def test_exact_physical_columns_no_inherited_or_implicit_state(self):
        expected={
            'ue_member_lifecycle_events':'id organization_id member_user_id facet value revision effective_from effective_until review_state evidence_ref note recorded_by recorded_at operation_id'.split(),
            'ue_member_transfer_events':'id transfer_id source_organization_id destination_organization_id member_user_id revision action effective_from evidence_ref consent_evidence_ref note recorded_by recorded_at operation_id'.split(),
            'ue_member_identity_review_events':'id review_id organization_id revision status origin source_system external_member_id review_digest candidate_member_ids selected_member_id evidence_ref note recorded_by recorded_at operation_id'.split(),
        }
        self.assertEqual(MEMBER_LIFECYCLE_MODEL_VERSION,'ue-member-lifecycle-source/1')
        self.assertEqual(sum(len(m._meta.local_fields) for m in MODELS),44)
        for model in MODELS:
            self.assertEqual([f.column for f in model._meta.local_fields],expected[model._meta.db_table])
            self.assertEqual(model._meta.pk.name,'id')
            self.assertFalse(model._meta.get_field('id').has_default())
            self.assertTrue(all(f.remote_field is None for f in model._meta.local_fields))
            self.assertNotIn('created_at',expected[model._meta.db_table]);self.assertNotIn('updated_at',expected[model._meta.db_table])
            self.assertFalse([e for e in model.check() if e.is_serious()])
        self.assertEqual(MemberIdentityReviewEvents._meta.get_field('candidate_member_ids').db_type(connection),'uuid[]')

    def test_exact23_checks_from_independent_immutable_sql(self):
        expected=checks(SQL)
        actual={c.name:c.condition.sql for model in MODELS for c in model._meta.constraints}
        normalize=lambda s:re.sub(r'\s+',' ',s).strip()
        self.assertEqual(len(actual),23)
        self.assertEqual({n:normalize(s) for n,s in actual.items()},{n:normalize(s) for n,s in expected.items()})
        for name in expected:self.assertIn('CONSTRAINT "'+name+'" CHECK',self.ddl)

    def test_transaction_database_defaults_no_application_clock(self):
        for model in MODELS:
            f=model._meta.get_field('recorded_at')
            self.assertIs(f.default,NOT_PROVIDED)
            self.assertEqual(f.db_default.extra['function'],'transaction_timestamp')
        self.assertEqual(self.ddl.count('DEFAULT (transaction_timestamp())'),3)
        self.assertNotIn('DEFAULT CURRENT_TIMESTAMP',self.ddl)

    def test_all_nine_indexes_exact_name_uniqueness_order_method_and_no_predicate(self):
        expected={name:(table,bool(unique),tuple(c.split(',')),'btree',None) for unique,name,table,c in re.findall(r'CREATE (UNIQUE )?INDEX (\w+) ON public\.(\w+)\(([^;]+)\);',SQL)}
        actual={}
        for statement in self.ddl.split(';'):
            m=re.search(r'CREATE (UNIQUE )?INDEX "([^"]+)" ON "([^"]+)" \(([^)]+)\)',statement)
            if not m:continue
            self.assertNotRegex(statement,r'\b(WHERE|INCLUDE|NULLS|USING|DESC)\b')
            columns=tuple(x.strip().replace('"','') for x in m[4].split(','))
            actual[m[2]]=(m[3],bool(m[1]),columns,'btree',None)
        self.assertEqual(len(actual),9)
        self.assertEqual(actual,expected)
        self.assertNotIn('UNIQUE (',self.ddl) # retain standalone indexes; do not add different constraint objects

    def test_index_deconstruction_and_unsupported_shapes_fail_closed(self):
        for model in MODELS:
            for index in model._meta.indexes:
                path,args,kwargs=index.deconstruct()
                self.assertIn('auth_core.member_lifecycle_models.',path)
                rebuilt=type(index)(*args,**kwargs)
                self.assertEqual(rebuilt.deconstruct(),index.deconstruct())
        with connection.schema_editor(collect_sql=True,atomic=False) as editor:
            with self.assertRaisesRegex(ValueError,'FULL_UNIQUE_INDEX_REQUIRED'):
                CanonicalLifecycleUniqueIndex(fields=['-id'],name='refuse_desc').create_sql(MemberLifecycleEvents,editor)

if __name__=='__main__':unittest.main()
