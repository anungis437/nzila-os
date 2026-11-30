"""Offline0114 declaration parity, with database connections forbidden."""
import re
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[2]))
import django
from django.apps import apps
from django.conf import settings
if not settings.configured:
    settings.configure(INSTALLED_APPS=[],DATABASES={'default':{'ENGINE':'django.db.backends.postgresql','NAME':'offline_no_connection','HOST':'127.0.0.1','PORT':'1'}},SECRET_KEY='offline-declaration-only',USE_TZ=True)
if not apps.ready:django.setup()
from django.db import connection
from django.db.backends.base.base import BaseDatabaseWrapper
from auth_core.external_packet_models import ExternalPacketRequests,ExternalPacketEvents
MODELS=[ExternalPacketRequests,ExternalPacketEvents]
SQL=(Path(__file__).resolve().parents[3]/'db/migrations-platform/0114_external_packet_purpose.sql').read_text()

def checks(source):
    result={}
    for match in re.finditer(r'CONSTRAINT (\w+) CHECK\(',source):
        start=match.end();index=start;depth=1;quoted=False
        while depth:
            char=source[index]
            if char=="'":
                if quoted and index+1<len(source) and source[index+1]=="'":index+=2;continue
                quoted=not quoted
            if not quoted:
                if char=='(':depth+=1
                elif char==')':depth-=1
            index+=1
        result[match[1]]=source[start:index-1]
    return result

class ExternalPacketDeclarationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.no_connect=patch.object(BaseDatabaseWrapper,'connect',side_effect=AssertionError('OFFLINE_DECLARATION_CANNOT_CONNECT'))
        cls.no_connect.start()
        with connection.schema_editor(collect_sql=True,atomic=False) as editor:
            for model in MODELS:editor.create_model(model)
        cls.ddl='\n'.join(editor.collected_sql)

    @classmethod
    def tearDownClass(cls):cls.no_connect.stop();super().tearDownClass()

    def test_exact_two_model_columns_checks_and_no_implicit_defaults_or_foreign_indexes(self):
        normalize=lambda value:re.sub(r'\s+',' ',value).strip()
        expected=checks(SQL)
        actual={c.name:c.condition.sql for model in MODELS for c in model._meta.constraints if hasattr(c.condition,'sql')}
        self.assertEqual(len(actual),8)
        self.assertEqual({key:normalize(value) for key,value in actual.items()},{key:normalize(value) for key,value in expected.items()})
        for model in MODELS:
            block=SQL.split('CREATE TABLE public.'+model._meta.db_table+'(',1)[1].split('\n);',1)[0]
            expected_columns=re.findall(r'(?:^|,)\s*(\w+) (?:uuid|text|jsonb|timestamptz)\b',block)
            self.assertEqual([field.column for field in model._meta.local_fields],expected_columns)
            self.assertTrue(all(not f.has_default() and f.remote_field is None and not f.null for f in model._meta.local_fields))
            self.assertFalse([error for error in model.check() if error.is_serious()])
        self.assertEqual(self.ddl.count('CREATE TABLE'),2)

    def test_all_seven_new_table_indexes_match_exact_names_uniqueness_columns_and_partial_predicate(self):
        expected={name:(bool(unique),table,tuple(x.strip() for x in fields.split(',')),normalize_predicate(predicate))
            for unique,name,table,fields,predicate in re.findall(r'CREATE (UNIQUE )?INDEX (\w+) ON public\.(ue_external_packet_\w+)\(([^)]+)\)(?: WHERE ([^;]+))?;',SQL)}
        actual={}
        for statement in self.ddl.split(';'):
            m=re.search(r'CREATE (UNIQUE )?INDEX "([^"]+)" ON "([^"]+)" \(([^)]+)\)(?: WHERE (.*))?',statement)
            if m:actual[m[2]]=(bool(m[1]),m[3],tuple(x.strip().replace('"','') for x in m[4].split(',')),normalize_predicate(m[5] or ''))
        self.assertEqual(len(expected),7);self.assertEqual(actual,expected)
        for model in MODELS:
            for index in model._meta.indexes:
                _,args,kwargs=index.deconstruct();self.assertEqual(type(index)(*args,**kwargs).deconstruct(),index.deconstruct())

def normalize_predicate(value):
    return re.sub(r'[\s"()]','',value).lower()

if __name__=='__main__':unittest.main()
