"""Offline0114 declaration parity, with database connections forbidden."""
import re
import sqlparse
from sqlparse import tokens as sql_tokens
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
        normalize=normalize_check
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

    def test_lossless_range_comparison_preserves_bounds_columns_and_boolean_operators(self):
        expected="length(btrim(recorded_by)) BETWEEN 1 AND 255 AND isfinite(recorded_at)"
        equivalent="length(btrim(recorded_by))>=1 AND length(btrim(recorded_by))<=255 AND isfinite(recorded_at)"
        self.assertEqual(normalize_check(expected),normalize_check(equivalent))
        for changed in [equivalent.replace('>=1','>=0'),equivalent.replace('<=255','<255'),
                        equivalent.replace('recorded_by','different_actor'),equivalent.replace('AND','OR',1),
                        equivalent+" OR true"]:
            with self.subTest(changed=changed):self.assertNotEqual(normalize_check(expected),normalize_check(changed))

    def test_lossless_text_list_comparison_preserves_literals_casts_and_trailing_conditions(self):
        expected="event_kind IN('member_consented','grant_issued')"
        equivalent="((event_kind=ANY(ARRAY['member_consented'::text,'grant_issued'::text])))"
        self.assertEqual(normalize_predicate(expected),normalize_predicate(equivalent))
        for changed in [equivalent.replace('grant_issued','grant_revoked'),equivalent.replace('grant_issued','grant_ issued'),
                        equivalent.replace('::text','::uuid'),equivalent.replace('event_kind','other_kind'),
                        equivalent+" OR true", "event_kind IN('member_consented',NULL)"]:
            with self.subTest(changed=changed):self.assertNotEqual(normalize_predicate(expected),normalize_predicate(changed))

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

def expression_tokens(value):
    # Only whitespace and redundant lower-case identifier quoting are formatting.
    # String literals retain every byte, including embedded whitespace and quotes.
    result=[]
    for kind,text in sqlparse.lexer.tokenize(value):
        if kind in sql_tokens.Whitespace:
            continue
        if kind in sql_tokens.String.Symbol and re.fullmatch(r'"[a-z_][a-z_0-9]*"',text):
            text=text[1:-1]
        elif kind in sql_tokens.Keyword:
            text=text.upper()
        result.append(text)
    while len(result)>=2 and result[0]=='(' and result[-1]==')':
        depth=0
        for i,token in enumerate(result):
            if token=='(':depth+=1
            elif token==')':depth-=1
            if depth==0 and i<len(result)-1:break
        else:
            result=result[1:-1]
            continue
        break
    return result


def normalize_check(value):
    tokens=expression_tokens(value)
    result=[]
    i=0
    while i<len(tokens):
        # This rewrite is limited to immutable length(btrim(column)) and integer
        # literal inclusive bounds. Do not generalize it to volatile expressions.
        window=tokens[i:i+11]
        if (len(window)==11 and window[:4]==['length','(','btrim','(']
                and re.fullmatch(r'[a-z_][a-z_0-9]*',window[4])
                and window[5:8]==[')',')','BETWEEN']
                and re.fullmatch(r'[0-9]+',window[8]) and window[9]=='AND'
                and re.fullmatch(r'[0-9]+',window[10])):
            operand=window[:7]
            result.extend([*operand,'>=',window[8],'AND',*operand,'<=',window[10]])
            i+=11
        else:
            result.append(tokens[i]);i+=1
    return tuple(result)


def text_members(tokens):
    result=[]
    i=0
    while i<len(tokens):
        literal=tokens[i]
        if not re.fullmatch(r"'(?:[^']|'')*'",literal):return None
        result.append(literal);i+=1
        if tokens[i:i+2]==['::','text']:i+=2
        if i==len(tokens):return tuple(result)
        if tokens[i]!=',':return None
        i+=1
    return None


def normalize_predicate(value):
    tokens=expression_tokens(value)
    members=None
    if tokens[:3]==['event_kind','IN','('] and tokens[-1:]==[')']:
        members=text_members(tokens[3:-1])
    elif (tokens[:6]==['event_kind','=','ANY','(','ARRAY','[']
            and tokens[-2:]==[']',')']):
        members=text_members(tokens[6:-2])
    # Both forms compare the same text column to the same ordered, non-null
    # literal list. Unknown casts, expressions and trailing conditions stay distinct.
    if members is not None:return ('event_kind_text_members',members)
    return tuple(tokens)

if __name__=='__main__':unittest.main()
