"""Test-only model facts under enforced database connection/query denial."""
import ast
import hashlib
import inspect
import json
import os
from pathlib import Path
import sys
import uuid

root = Path(os.environ['UE_PARITY_SOURCE_ROOT']).resolve()
backend = root / 'apps' / 'union-eyes' / 'backend'
lock = (backend / 'requirements.lock').read_bytes()
sys.path.insert(0, str(backend))
import django
from django.conf import settings
from django.db.backends.base.base import BaseDatabaseWrapper

expected = next(line.split('==')[1].split()[0] for line in lock.decode().splitlines() if line.lower().startswith('django=='))
if django.get_version() != expected:
    raise RuntimeError('PARITY_DJANGO_LOCK_VERSION_DIFFERS')
tree = ast.parse((backend / 'config/settings.py').read_text(encoding='utf-8'))
installed = next(ast.literal_eval(node.value) for node in tree.body if isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id == 'INSTALLED_APPS' for target in node.targets))
phase = 'collection'
attempts = {'collection': {'connect': 0, 'cursor': 0}, 'counterexample': {'connect': 0, 'cursor': 0}}

def deny_connection(*args, **kwargs):
    attempts[phase]['connect'] += 1
    raise RuntimeError('PARITY_MODEL_FACTS_DATABASE_CONNECTION_FORBIDDEN')

def deny_cursor(*args, **kwargs):
    attempts[phase]['cursor'] += 1
    raise RuntimeError('PARITY_MODEL_FACTS_DATABASE_QUERY_FORBIDDEN')

BaseDatabaseWrapper.connect = deny_connection
BaseDatabaseWrapper.ensure_connection = deny_connection
BaseDatabaseWrapper.cursor = deny_cursor
settings.configure(
    INSTALLED_APPS=installed,
    DATABASES={'default': {'ENGINE': 'django.db.backends.postgresql', 'NAME': 'parity_source_facts_only', 'HOST': '127.0.0.1', 'PORT': '1'}},
    SECRET_KEY='synthetic-parity-source-facts-only', USE_TZ=True,
    DEFAULT_AUTO_FIELD='django.db.models.BigAutoField', MIDDLEWARE=[],
)
django.setup()
from django.apps import apps
from django.db import connection
from django.db.models import NOT_PROVIDED
from core.management.commands.ue_physical_parity import COMPUTED, model_default

# Positive controls prove that even an accidental connection or cursor request
# is refused before any driver transport. They are counted separately from the
# actual source collection. No database credential is loaded by this process.
phase = 'counterexample'
refusals = {}
for name, operation, marker in [
    ('connect', connection.ensure_connection, 'PARITY_MODEL_FACTS_DATABASE_CONNECTION_FORBIDDEN'),
    ('cursor', connection.cursor, 'PARITY_MODEL_FACTS_DATABASE_QUERY_FORBIDDEN'),
]:
    try:
        operation()
    except RuntimeError as error:
        if str(error) != marker:
            raise
        refusals[name] = marker
    else:
        raise RuntimeError('PARITY_MODEL_FACTS_DATABASE_GUARD_DID_NOT_REFUSE')
phase = 'collection'
result = []
for model in apps.get_models(include_auto_created=True):
    meta = model._meta
    if meta.proxy or meta.abstract or not meta.managed:
        continue
    path = Path(inspect.getfile(model)).resolve()
    source = path.relative_to(root).as_posix() if path.is_relative_to(root) else f'python:{model.__module__}'
    columns = []
    for field in meta.local_fields:
        written = model_default(field)
        columns.append({
            'name': field.column, 'field': field.name, 'type': field.db_type(connection),
            'primaryKey': field.primary_key, 'hasClientDefault': field.has_default(),
            'clientDefault': field.default if field.has_default() and not callable(field.default) else None,
            'defaultKind': 'UUID4' if field.default is uuid.uuid4 else 'AUDIT_NOW' if getattr(field, 'auto_now', False) or getattr(field, 'auto_now_add', False) else 'CALLABLE' if field.has_default() and callable(field.default) else 'SCALAR' if field.has_default() else 'NONE',
            'defaultRepresentation': None if written is NOT_PROVIDED else 'computed' if written is COMPUTED else repr(written),
            'foreignKey': {'table': field.target_field.model._meta.db_table, 'column': field.target_field.column, 'onDelete': field.remote_field.on_delete.__name__, 'databaseSemantics': 'NO ACTION DEFERRABLE INITIALLY DEFERRED'} if field.is_relation and (field.many_to_one or field.one_to_one) and field.db_constraint else None,
        })
    result.append({'table': meta.db_table, 'app': meta.app_label, 'model': model.__name__, 'source': source, 'sourceDigest': hashlib.sha256(path.read_bytes()).hexdigest(), 'columns': columns})
if attempts['collection'] != {'connect': 0, 'cursor': 0}:
    raise RuntimeError('PARITY_MODEL_FACTS_SOURCE_COLLECTION_ATTEMPTED_DATABASE')
print('PARITY_MODEL_FACTS_JSON=' + json.dumps({
    'models': result, 'djangoVersion': django.get_version(),
    'lockDigest': hashlib.sha256(lock).hexdigest(),
    'databaseConnectionsDuringCollection': attempts['collection']['connect'],
    'databaseCursorRequestsDuringCollection': attempts['collection']['cursor'],
    'databaseGuardCounterexampleAttempts': attempts['counterexample'],
    'databaseGuardCounterexampleRefusals': refusals,
}, default=str, separators=(',', ':')))
