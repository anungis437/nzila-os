import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import {
  TABLE_GEOMETRY_VERSION, tableGeometryCatalogQuery, tableGeometrySourceIdentity, tableGeometryViolations,
  projectManagedTableGeometry, type TableGeometry, type TableGeometrySourceArtifact,
  type IndependentPredecessorGeometry, type ManagedGeometrySourceInputs, type ManagedInstalledProfileRecipe,
} from '../../../../tooling/scripts/lib/union-eyes-table-geometry'
import {
  COMPANION_SOURCE_CONTEXT_VERSION, completeCompanionContextInputs, createManagedCompanionSourceContext,
  assertCompleteCompanionGeometrySource, scopeCompleteCompanionSourceContext, completeCompanionGeometryViolations,
  attachInstalledCompanionSourceProof, selectInstalledCompanionSource, installedCompanionSourceContext,
  revalidateInstalledCompanionSource, type CompleteCompanionSourceContext, type InstalledCompanionSourceProof,
} from '../../../../tooling/scripts/lib/union-eyes-companion-source-context'
import { CURRENT_POLICY_SOURCE_VERSION, policySourceInputs } from '../../../../tooling/scripts/lib/union-eyes-policy-source-contract'
import {
  CATALOG_INSTALLED_PROFILE_QUERY, CATALOG_INSTALLED_TARGET_QUERY, CATALOG_INSTALLED_PROFILE_CATALOG_QUERY,
  catalogInstalledProfileViolations, compileCatalogInstalledProfileSql,
} from '../auth/catalog-installed-profile-source'
import {
  bindCanonicalManagedForwardSource, assertCanonicalManagedForwardExecution, rebindCanonicalManagedForwardTransaction, assertCanonicalManagedForwardCleanup,
  type ManagedForwardSourceContext, type ManagedForwardExecutionContext,
} from '../../../../tooling/scripts/lib/union-eyes-current-admission-source'
import { managedCatalogMetadataReadStatement, isolatedForwardPurposeRoleSource, planCanonicalForwardUpgrade } from '../../../../tooling/scripts/lib/ue-v2-forward-upgrade'
import { projectCurrentCompilerSecurity } from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import { executeForwardUpgrade, type ForwardUpgradeBundle } from '../../../../tooling/scripts/lib/ue-v2-forward-upgrade-runtime'
import type pg from 'pg'

const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const bytes = (value: unknown) => JSON.stringify(value, null, 2) + '\n'
const scope = ['public.profile_a', 'public.profile_b']
const programmes = scope.map(name => `CREATE TABLE ${name}(id uuid PRIMARY KEY,new_value text,legacy_value text);`)
const target = { databaseOid: '123', serverStarted: '2026-11-30 10:00:00.000001', serverVersion: 160012, backendPid: 42, transactionStarted: '2026-11-30 11:00:00.000002' }

function row(table: string, fresh: boolean): TableGeometry {
  const columns = [
    { name: 'id', ordinal: 1, dropped: false, type: { schema: 'pg_catalog', name: 'uuid' }, notNull: true, default: null },
    { name: 'legacy_value', ordinal: 2, dropped: false, type: { schema: 'pg_catalog', name: 'text' }, notNull: false, default: null },
  ]
  if (fresh) {
    columns[1].ordinal = 3
    columns.splice(1, 0, { name: 'new_value', ordinal: 2, dropped: false, type: { schema: 'pg_catalog', name: 'text' }, notNull: false, default: null })
  }
  return { schema: 'public', table, kind: 'r', persistence: 'p', partition: false, partitionBound: null, parents: [],
    databaseCollation: { encoding: 'UTF8', provider: 'c', collate: 'C', ctype: 'C' }, columns,
    constraints: [{ name: `${table}_pkey`, kind: 'p', columns: ['id'], validated: true, deferrable: false, deferred: false, nullsNotDistinct: false }],
    indexes: [{ name: `public.${table}_pkey`, method: 'btree', primary: true, unique: true, keys: [{ column: 'id', include: false }], predicate: null, options: [] },
      ...(!fresh ? [{ name: `public.${table}_legacy_lookup`, method: 'btree', primary: false, unique: false, keys: [{ column: 'legacy_value', include: false }], predicate: 'legacy_value IS NOT NULL', options: [] }] : [])],
  }
}
function metadataPrivileges(): Record<string, unknown>[] {
  return [{ ledger_namespace_present: true, ledger_present: true, application_receipt_read: false, application_ledger_read: false,
    ledger_shape: { owner: 'uev2admin', kind: 'r', rls: false, force: false, acl: null, columns: ['id:integer', 'hash:text', 'created_at:bigint'] },
    namespace_acl: [
      { grantee: 'uev2admin', grantor: 'uev2admin', privilege: 'CREATE', grantable: false },
      { grantee: 'uev2admin', grantor: 'uev2admin', privilege: 'USAGE', grantable: false },
      { grantee: 'ue_v2_owner', grantor: 'uev2admin', privilege: 'USAGE', grantable: false },
    ],
    ledger_column_acl: ['id', 'hash', 'created_at'].map(column => ({ column, grantee: 'ue_v2_owner', grantor: 'uev2admin', privilege: 'SELECT', grantable: false })),
  }]
}
async function fixture() {
  const fresh: TableGeometrySourceArtifact = { version: TABLE_GEOMETRY_VERSION, postgresMajor: 16,
    ...await tableGeometrySourceIdentity(programmes, scope), tables: [row('profile_a', true), row('profile_b', true)] }
  const baseline = { manifestSha256: 'b'.repeat(64), sourcePlanDigest: 'c'.repeat(64), schemaSqlSha256: 'd'.repeat(64), restoreSqlSha256: 'e'.repeat(64) }
  const predecessor: IndependentPredecessorGeometry = { version: 'UE_INDEPENDENT_PREDECESSOR_TABLE_GEOMETRY_PG16/1', postgresMajor: 16,
    sourceBaselineManifestSha256: baseline.manifestSha256, sourcePlanDigest: baseline.sourcePlanDigest, schemaSqlSha256: baseline.schemaSqlSha256,
    restoreSqlSha256: baseline.restoreSqlSha256, querySha256: sha(tableGeometryCatalogQuery(scope)), scope,
    tables: [row('profile_a', false), row('profile_b', false)],
    managedMetadataSource: { prefixSqlSha256: 'f'.repeat(64), querySha256: sha(CATALOG_INSTALLED_PROFILE_CATALOG_QUERY), privileges: metadataPrivileges() },
  }
  const inputs: ManagedGeometrySourceInputs = { predecessor, predecessorSha256: sha(bytes(predecessor)), baseline,
    before: scope.flatMap(id => [{ kind: 'relation', id }, { kind: 'index', id: `${id}_legacy_lookup` }]),
    statements: scope.map(id => ({ phase: 'nullable-column', object: `${id}.new_value`, sql: `ALTER TABLE ${id} ADD COLUMN new_value text` })),
  }
  const profile = projectManagedTableGeometry(fresh, inputs)
  const tables = scope.map(name => ({ name, columns: [{ name: 'id', type: 'uuid', notNull: true }, { name: 'new_value', type: 'text', notNull: false }, { name: 'legacy_value', type: 'text', notNull: false }] }))
  const policies = await policySourceInputs(programmes, scope, tables)
  const policyArtifactBytes = bytes({ version: CURRENT_POLICY_SOURCE_VERSION, postgresMajor: 16, sourceSha256: policies.sourceSha256, schemaTypesSha256: policies.schemaTypesSha256, policies: [] })
  const context: CompleteCompanionSourceContext = { version: COMPANION_SOURCE_CONTEXT_VERSION, sourcePlanDigest: 'a'.repeat(64), programmes, physicalProgrammes: programmes, tables,
    policyArtifactBytes, policyArtifactSha256: sha(policyArtifactBytes), geometryArtifactBytes: bytes(fresh), geometryArtifactSha256: sha(bytes(fresh)),
    ownerTopology: { databaseOwner: 'ue_v2_owner', schemaOwner: 'pg_database_owner', ownerPublicCreate: true, acl: [] },
  }
  const recipe: ManagedInstalledProfileRecipe = { version: 'UE_SOURCE_MANAGED_INSTALLED_PROFILE_PG16/1', postgresMajor: 16,
    currentInputs: await completeCompanionContextInputs({ tables }, programmes, programmes, scope),
    freshGeometryArtifactSha256: context.geometryArtifactSha256, predecessorGeometryArtifactSha256: inputs.predecessorSha256,
    geometryInputs: { baseline, before: inputs.before, statements: inputs.statements.map(({ phase, object, sql }) => ({ phase, object, sqlSha256: sha(sql!) })) },
    managedGeometryArtifactSha256: sha(bytes(profile)), originalMetadata: { receiptDigest: '1'.repeat(64), metadataDigest: '2'.repeat(64), metadataSourceSha256: '3'.repeat(64), ledgerRows: 40 },
    metadataPrivileges: metadataPrivileges(),
  }
  const proof: InstalledCompanionSourceProof = { sourcePlanDigest: context.sourcePlanDigest, freshReceiptDigest: '4'.repeat(64), managed: {
    recipeArtifactBytes: bytes(recipe), recipeArtifactSha256: sha(bytes(recipe)), predecessorArtifactBytes: bytes(predecessor), predecessorArtifactSha256: inputs.predecessorSha256,
    approvedOriginalSource: { ...baseline, receiptDigest: recipe.originalMetadata.receiptDigest, metadataSourceSha256: recipe.originalMetadata.metadataSourceSha256, ledgerRows: 40 },
  } }
  const packaged = await attachInstalledCompanionSourceProof(context, proof)
  return { fresh, predecessor, inputs, profile, context, recipe, proof, packaged }
}
function executor(proof: Record<string, unknown>) {
  return vi.fn(async (sql: string): Promise<Record<string, unknown>[]> => {
    if (sql === CATALOG_INSTALLED_PROFILE_QUERY) return [{ proof: structuredClone(proof) }]
    if (sql === CATALOG_INSTALLED_TARGET_QUERY) return [{ target: structuredClone(target) }]
    throw Error('Unplanned installed-source inspection read')
  })
}
const managedProof = () => ({ version: 'UE_FIXED_INSTALLED_SOURCE_PROOF/1', target, receiptRows: 1, receiptDigest: '1'.repeat(64), ledgerPresent: true, ledgerRows: 40, metadataDigest: '2'.repeat(64) })

it('projects one complete managed profile from source slots, exact ADD order and independently declared retained indexes', async () => {
  const f = await fixture()
  for (const table of f.profile.tables) {
    expect(table.columns.map(column => [column.name, column.ordinal])).toEqual([['id', 1], ['legacy_value', 2], ['new_value', 3]])
    expect(table.indexes).toHaveLength(2)
  }
  expect(tableGeometryViolations(f.profile.tables, structuredClone(f.profile.tables), scope)).toEqual([])
  expect(tableGeometryViolations(f.profile.tables, f.fresh.tables, scope)).not.toEqual([])
})
it('retains strict ordinal/index/type/default/nullability/collation/dropped-slot comparisons', async () => {
  const f = await fixture()
  const mutations: Array<(row: TableGeometry) => void> = [
    row => { row.columns[1].ordinal = 77 }, row => { row.indexes.pop() },
    row => { row.indexes.push({ name: 'public.unregistered_index', method: 'btree' }) },
    row => { row.columns[2].notNull = true }, row => { row.columns[2].type = { schema: 'pg_catalog', name: 'int8' } },
    row => { row.databaseCollation.collate = 'different' }, row => { row.columns[1].dropped = true },
    row => { row.indexes[0].predicate = 'false' }, row => { row.columns[2].default = "'invented'" },
  ]
  for (const mutate of mutations) {
    const actual = structuredClone(f.profile.tables); mutate(actual[0])
    expect(tableGeometryViolations(f.profile.tables, actual, scope)).not.toEqual([])
  }
})
it('rejects unknown predecessor provenance, missing old geometry, duplicate ADD order and unregistered retention', async () => {
  const f = await fixture()
  const wrong = structuredClone(f.inputs); wrong.baseline.schemaSqlSha256 = '0'.repeat(64)
  expect(() => projectManagedTableGeometry(f.fresh, wrong)).toThrow('PROVENANCE_DRIFT')
  const absent = structuredClone(f.inputs); absent.predecessor.tables.pop()
  expect(() => projectManagedTableGeometry(f.fresh, absent)).toThrow('COMPLETE_PROFILE_REQUIRED')
  const duplicate = structuredClone(f.inputs); duplicate.statements = [...duplicate.statements, duplicate.statements[0]]
  expect(() => projectManagedTableGeometry(f.fresh, duplicate)).toThrow('DUPLICATE_COLUMN_ADDITION')
  const unregistered = structuredClone(f.inputs); unregistered.before = unregistered.before.filter(value => value.kind !== 'index')
  expect(() => projectManagedTableGeometry(f.fresh, unregistered)).toThrow('RETAINED_OBJECT_NOT_SOURCE_DECLARED')
})
it('keeps managed scopes rooted in the whole profile and rejects serialized mode/profile clones', async () => {
  const f = await fixture(), selected = await createManagedCompanionSourceContext(f.context, f.inputs)
  const scoped = await scopeCompleteCompanionSourceContext(selected, ['public.profile_a'])
  expect(JSON.parse(scoped.geometryArtifactBytes).tables).toHaveLength(1)
  await expect(assertCompleteCompanionGeometrySource(structuredClone(selected))).rejects.toThrow('OPAQUE_MANAGED_GEOMETRY_SOURCE_REQUIRED')
  await expect(scopeCompleteCompanionSourceContext(selected, ['public.unregistered'])).rejects.toThrow('OUTSIDE_COMPLETE_SOURCE')
})
it('selects managed source only through exact original receipt/all40 metadata and the same DB/transaction', async () => {
  const f = await fixture(), execute = executor(managedProof())
  const selection = await selectInstalledCompanionSource(f.packaged, execute)
  expect(selection.mode).toBe('MANAGED_CURRENT')
  const context = installedCompanionSourceContext(selection)
  expect(context.geometryArtifactSha256).toBe(f.recipe.managedGeometryArtifactSha256)
  await revalidateInstalledCompanionSource(selection, execute)
  expect(() => installedCompanionSourceContext(structuredClone(selection))).toThrow('OPAQUE_INSTALLED_SOURCE_SELECTION_REQUIRED')
  const mixed = structuredClone(f.profile.tables); mixed[1] = f.fresh.tables[1]
  expect(await completeCompanionGeometryViolations(context, scope, async () => mixed as unknown as Record<string, unknown>[])).not.toEqual([])
})
it('refuses missing/forged receipts, unknown or changed history and fresh/managed metadata mixtures', async () => {
  const f = await fixture()
  const changes: Array<Record<string, unknown>> = [
    { receiptRows: 0 }, { receiptRows: 2 }, { receiptDigest: '9'.repeat(64) }, { ledgerRows: 39 },
    { metadataDigest: '8'.repeat(64) }, { ledgerPresent: false }, { receiptDigest: f.proof.freshReceiptDigest },
    { target: { ...target, databaseOid: '999' } },
  ]
  for (const change of changes) await expect(selectInstalledCompanionSource(f.packaged, executor({ ...managedProof(), ...change }))).rejects.toThrow()
  const fresh = await selectInstalledCompanionSource(f.packaged, executor({ ...managedProof(), receiptDigest: f.proof.freshReceiptDigest, ledgerPresent: false, ledgerRows: null, metadataDigest: null }))
  expect(fresh.mode).toBe('FRESH_CURRENT')
})
it('rejects metadata/transaction or executor changes after provisional selection', async () => {
  const f = await fixture(), proof = managedProof(), execute = executor(proof)
  const selected = await selectInstalledCompanionSource(f.packaged, execute)
  proof.metadataDigest = '7'.repeat(64)
  await expect(revalidateInstalledCompanionSource(selected, execute)).rejects.toThrow('METADATA_OR_TRANSACTION_CHANGED')
  await expect(revalidateInstalledCompanionSource(selected, executor(managedProof()))).rejects.toThrow('EXECUTOR_CHANGED')
})
it('rejects rehashed recipe/source changes before reading any installed metadata', async () => {
  const f = await fixture(), recipe = structuredClone(f.recipe), proof = structuredClone(f.proof)
  recipe.geometryInputs.statements = [...recipe.geometryInputs.statements].reverse()
  proof.managed!.recipeArtifactBytes = bytes(recipe)
  proof.managed!.recipeArtifactSha256 = sha(bytes(recipe))
  await expect(attachInstalledCompanionSourceProof(f.context, proof)).rejects.toThrow('WHOLE_PROFILE_RECIPE_DRIFT')
  const wrongSource = structuredClone(f.proof)
  wrongSource.managed!.approvedOriginalSource.metadataSourceSha256 = '0'.repeat(64)
  await expect(attachInstalledCompanionSourceProof(f.context, wrongSource)).rejects.toThrow('RECIPE_SOURCE_DRIFT')
})
it('keeps raw receipt/history reads denied and bounds the original owner bridge to exactly three SELECT columns', () => {
  expect(catalogInstalledProfileViolations(metadataPrivileges())).toEqual([])
  for (const mutation of ['application_receipt_read', 'application_ledger_read']) {
    const rows = metadataPrivileges(); rows[0][mutation] = true
    expect(catalogInstalledProfileViolations(rows)).not.toEqual([])
  }
  const sql = compileCatalogInstalledProfileSql()
  expect(sql).toContain('SECURITY DEFINER SET search_path=pg_catalog')
  expect(sql).toContain('FROM PUBLIC,union_eyes_runtime,union_eyes_system')
  expect(sql).toContain('TO union_eyes_runtime')
  const before = [{ kind: 'schema', id: 'drizzle', definition: { owner: 'uev2admin', acl: null } }]
  const target = [{ kind: 'function', id: 'ue_catalog_installed_profile_v1(timestamp with time zone)', definition: {} }]
  const statement = managedCatalogMetadataReadStatement(before, target)!
  expect(statement.sql).toContain('SELECT ("id","hash","created_at")')
  expect(statement.sql).not.toMatch(/\bALL\b|union_eyes_runtime|union_eyes_system|PUBLIC/)
})
it('rejects namespace widening, table grants, owner INSERT/grant-option and extra metadata columns', () => {
  const mutations: Array<(row: Record<string, unknown>) => void> = [
    row => { if (Array.isArray(row.namespace_acl)) row.namespace_acl.push({ grantee: 'PUBLIC', grantor: 'uev2admin', privilege: 'USAGE', grantable: false }) },
    row => { if (Array.isArray(row.namespace_acl)) row.namespace_acl.push({ grantee: 'ue_v2_owner', grantor: 'uev2admin', privilege: 'CREATE', grantable: false }) },
    row => { if (Array.isArray(row.ledger_column_acl)) row.ledger_column_acl.push({ column: 'id', grantee: 'ue_v2_owner', grantor: 'uev2admin', privilege: 'INSERT', grantable: false }) },
    row => { if (Array.isArray(row.ledger_column_acl)) row.ledger_column_acl[0].grantable = true },
    row => { if (row.ledger_shape && typeof row.ledger_shape === 'object') Object.assign(row.ledger_shape, { acl: '{ue_v2_owner=r/uev2admin}' }) },
    row => { if (row.ledger_shape && typeof row.ledger_shape === 'object') Object.assign(row.ledger_shape, { columns: ['id:integer', 'hash:text', 'created_at:bigint', 'extra:text'] }) },
  ]
  for (const mutate of mutations) {
    const rows = metadataPrivileges(); mutate(rows[0])
    expect(catalogInstalledProfileViolations(rows)).not.toEqual([])
  }
})
it('rejects forged source/execution witnesses before any database operation or DDL', async () => {
  const query = vi.fn(async () => ({ rows: [] }))
  // Only object identity is tested: a real driver is neither opened nor simulated as successful authorization.
  const client = { query } as unknown as pg.Client
  const source: ManagedForwardSourceContext = { version: 'UE_SOURCE_AUTHORIZED_MANAGED_FORWARD/1', sourcePlanDigest: 'a'.repeat(64), sourceBundleDigest: 'b'.repeat(64), geometryProfileDigest: 'c'.repeat(64), provenanceDigest: 'd'.repeat(64) }
  const bundle: ForwardUpgradeBundle = { version: 1, applicationSourceSha: 'a'.repeat(40), catalogSourceSha: 'a'.repeat(40), sourcePlanDigest: source.sourcePlanDigest, catalogQueries: [], before: [], target: [], statements: [] }
  await expect(bindCanonicalManagedForwardSource(source, { catalog: client, receipt: client, ledger: client }, bundle)).rejects.toThrow('OPAQUE_MANAGED_FORWARD_SOURCE_REQUIRED')
  const bound: ManagedForwardExecutionContext = { version: 'UE_BOUND_MANAGED_FORWARD_EXECUTION/1', sourcePlanDigest: source.sourcePlanDigest, sourceBundleDigest: source.sourceBundleDigest, geometryProfileDigest: source.geometryProfileDigest,
    target: { database: 'synthetic_owned_fixture', databaseOid: '123', serverStarted: target.serverStarted, serverVersion: target.serverVersion, transactionId: '1' } }
  await expect(assertCanonicalManagedForwardExecution(bound, client, bundle, 'FINAL')).rejects.toThrow('OPAQUE_MANAGED_FORWARD_EXECUTION_REQUIRED')
  await expect(executeForwardUpgrade(client, { ...bundle, statements: [{ phase: 'managed-catalog-metadata-read', object: 'drizzle.__drizzle_migrations', role: 'uev2admin', sql: 'GRANT SELECT ON drizzle.__drizzle_migrations TO union_eyes_runtime' }] })).rejects.toThrow('REQUIRES_SOURCE_AUTHORIZATION')
  expect(query).not.toHaveBeenCalled()
})
it('registers the metadata purpose as a real additive source programme with exact function identity', async () => {
  expect(compileCatalogInstalledProfileSql()).not.toContain('CREATE OR REPLACE')
  const projected = await projectCurrentCompilerSecurity([compileCatalogInstalledProfileSql()])
  expect(projected.functions).toHaveLength(1)
  expect(projected.functions[0]).toMatchObject({ signature: 'public.ue_catalog_installed_profile_v1(timestamp with time zone)', owner: 'ue_v2_owner', definer: true })
})
const closedRole = (id: string) => ({ kind: 'role', id, definition: { login: false, inherit: false, superuser: false, bypassrls: false, createdb: false, createrole: false } })
it('bounds isolated role creation to the two source-owned nonlogin purpose families and exact attributes', () => {
  for (const name of ['ue_external_read_reader', 'ue_external_packet_reader']) {
    const source = isolatedForwardPurposeRoleSource(closedRole(name))
    expect(source.createSql).toMatch(/NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION$/)
    expect(Object.isFrozen(source)).toBe(true)
    expect(Object.isFrozen(source.createNamespaces)).toBe(true)
  }
  expect(isolatedForwardPurposeRoleSource(closedRole('ue_external_packet_reader')).createNamespaces).toEqual(['public'])
  expect(() => isolatedForwardPurposeRoleSource(closedRole('unregistered_reader'))).toThrow('PRIVATE_ROLE_SOURCE_REQUIRED')
  for (const field of ['login', 'inherit', 'superuser', 'bypassrls', 'createdb', 'createrole', 'replication'])
    expect(() => isolatedForwardPurposeRoleSource({ ...closedRole('ue_external_packet_reader'), definition: { ...closedRole('ue_external_packet_reader').definition, [field]: true } })).toThrow('ATTRIBUTES_REFUSED')
})
it('refuses creating a new isolated purpose role without a real managed source witness before any DB work', async () => {
  const query = vi.fn(async () => ({ rows: [] })), client = { query } as unknown as pg.Client
  const bundle: ForwardUpgradeBundle = { version: 1, applicationSourceSha: 'a'.repeat(40), catalogSourceSha: 'a'.repeat(40), sourcePlanDigest: 'a'.repeat(64), catalogQueries: [], before: [], target: [closedRole('ue_external_packet_reader')], statements: [] }
  await expect(executeForwardUpgrade(client, bundle)).rejects.toThrow('NEW_PRIVATE_ROLE_REQUIRES_MANAGED_SOURCE')
  expect(query).not.toHaveBeenCalled()
})
it('attaches new triggers before handing new functions to either isolated source owner', async () => {
  for (const owner of ['ue_external_read_reader', 'ue_external_packet_reader']) {
    const before = [{ kind: 'relation', id: 'public.fixture_table', definition: { owner: 'ue_v2_owner', kind: 'r', rls: true, force: true, acl: null } }]
    const target = [...before, closedRole(owner),
      { kind: 'function', id: 'fixture_guard()', definition: { owner } },
      { kind: 'trigger', id: 'fixture_table.fixture_guard_trigger', definition: {} },
    ]
    const dump = `-- Name: fixture_guard(); Type: FUNCTION; Schema: public; Owner: ${owner}
CREATE FUNCTION public.fixture_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
ALTER FUNCTION public.fixture_guard() OWNER TO ${owner};
-- Name: fixture_table fixture_guard_trigger; Type: TRIGGER; Schema: public; Owner: ue_v2_owner
CREATE TRIGGER fixture_guard_trigger AFTER INSERT ON public.fixture_table FOR EACH ROW EXECUTE FUNCTION public.fixture_guard();`
    const statements = await planCanonicalForwardUpgrade({ before, after: target, dump })
    const attach = statements.findIndex(statement => statement.phase === 'trigger')
    const handoff = statements.findIndex(statement => statement.phase === 'isolated-owner-handoff')
    expect(attach).toBeGreaterThan(-1)
    expect(handoff).toBeGreaterThan(attach)
  }
})

it('rejects serialized rebind and cleanup identities before any proof read or privilege change',async()=>{
 const query=vi.fn(async()=>({rows:[]})),client={query} as unknown as pg.Client
 const context={version:'UE_BOUND_MANAGED_FORWARD_EXECUTION/1'} as ManagedForwardExecutionContext
 await expect(rebindCanonicalManagedForwardTransaction(context,client,{} as ForwardUpgradeBundle)).rejects.toThrow('OPAQUE_MANAGED_INITIAL_EXECUTION_REQUIRED')
 await expect(assertCanonicalManagedForwardCleanup(context,client,{} as ForwardUpgradeBundle)).rejects.toThrow('VERIFIED_WRITE_TRANSACTION_REQUIRED')
 expect(query).not.toHaveBeenCalled()
})
