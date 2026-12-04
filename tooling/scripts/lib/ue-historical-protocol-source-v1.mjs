/** Fixed source projection for disposable migration-protocol qualification only.
 * No observed target privileges, policies or data can supply expected authority. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const sha = value => createHash('sha256').update(value).digest('hex')
const definitionSha256 = '63703163647782bcbed24e4d7b5df822dd779c5c50bcaafdfe760f18354dd5fc'
const issued = new WeakSet()
const freeze = value => {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value) }
  return value
}
const withoutLocations = value => Array.isArray(value) ? value.map(withoutLocations) : value && typeof value === 'object'
  ? Object.fromEntries(Object.entries(value).filter(([name]) => name !== 'location').map(([name,item]) => [name,withoutLocations(item)])) : value
export function assertHistoricalProtocolSource(profile) {
  assert.ok(issued.has(profile), 'Historical protocol profile must be independently compiled from pinned source')
  return profile
}
export async function compileHistoricalProtocolSource(repoRoot) {
  const bytes = fs.readFileSync(new URL('./ue-historical-protocol-definition-v1.json', import.meta.url))
  assert.equal(sha(bytes), definitionSha256, 'Historical protocol definition bytes differ')
  const definition = JSON.parse(bytes)
  assert.equal(definition.version, 'UE_HISTORICAL_MIGRATION_PROTOCOL_SOURCE/1')
  const read = record => {
    assert.ok(!path.isAbsolute(record.path) && !record.path.split('/').includes('..'))
    const value = fs.readFileSync(path.join(repoRoot, record.path))
    assert.equal(sha(value), record.sha256, 'Historical published source bytes differ: ' + record.path)
    return value
  }
  const base = JSON.parse(read(definition.base))
  assert.equal(base.digest, sha(JSON.stringify(base.payload)), 'Historical 953 payload digest differs')
  assert.equal(base.payload.entries.length, definition.base.entries)
  assert.equal(new Set(base.payload.entries.map(row => row.table)).size, 953)
  read(definition.oracleBase)
  read(definition.sqlParser)
  for (const prefix of definition.prefix) {
    const journal = JSON.parse(fs.readFileSync(path.join(repoRoot, 'apps/union-eyes/db', prefix.directory, 'meta/_journal.json')))
    const end = journal.entries.findIndex(entry => entry.tag === prefix.through)
    assert.ok(end >= 0, 'Historical source boundary is absent')
    assert.deepEqual(journal.entries.slice(0,end+1).map(entry => entry.tag), prefix.entries.map(entry => entry.tag), 'Historical ordered source prefix differs')
    for (const entry of prefix.entries) read(entry)
  }
  const { parseSql } = await import(pathToFileURL(path.join(repoRoot, definition.sqlParser.path)))
  const parse = async text => {
    const parsed = await parseSql(text)
    assert.equal(parsed.ok, true, 'Pinned historical SQL must parse with shipped census')
    return parsed.statements
  }
  const programs = new Map()
  for (const effect of definition.effects) programs.set(effect.path, { bytes: read(effect), source: effect })
  const effect = suffix => [...programs.values()].find(row => row.source.path.endsWith(suffix))
  const boundary = effect('0061_case_scope_persistence_boundary.sql')
  const boundaryAst = await parse(boundary.bytes.toString())
  assert.equal(boundaryAst.length, 1)
  const body = boundaryAst[0].DoStmt?.args?.find(row => row.DefElem?.defname === 'as')?.DefElem?.arg?.String?.sval
  assert.equal(typeof body, 'string')
  const names = body.match(/FOREACH table_name IN ARRAY ARRAY\[([^\]]+)\] LOOP/)
  assert.ok(names, 'Pinned literal boundary producer is required')
  const literals = names[1].match(/'[a-z_][a-z0-9_]*'/g)
  assert.equal(literals?.join(','), names[1])
  const deniedTables = literals.map(name => name.slice(1,-1))
  for (const program of ['ALTER TABLE %s ENABLE ROW LEVEL SECURITY', 'ALTER TABLE %s FORCE ROW LEVEL SECURITY',
    'REVOKE ALL ON TABLE %s FROM PUBLIC,union_eyes_runtime,union_eyes_system'])
    assert.ok(body.includes("EXECUTE format('" + program + "',target)"), 'Pinned bounded source producer changed')
  // The published source is a fixed literal producer, not arbitrary PL/pgSQL evaluation.
  // Parse its expanded deny atoms through the same SQL census as released SQL.
  for (const table of deniedTables) await parse(`REVOKE ALL ON TABLE public.${table} FROM PUBLIC,union_eyes_runtime,union_eyes_system`)
  const history = effect('0077_member_history_integrity_rls_closure.sql')
  const historyNodes = await parse(history.bytes.toString())
  const historyRevokes = historyNodes.map(node => node.GrantStmt).filter(node => node && !node.is_grant)
  assert.equal(historyRevokes.length, 1)
  const revoke = historyRevokes[0]
  assert.equal(revoke.objtype, 'OBJECT_TABLE')
  assert.deepEqual(revoke.objects.map(row => row.RangeVar && [row.RangeVar.schemaname,row.RangeVar.relname]), [['public','member_history_events']])
  const historyRoles = revoke.grantees.map(row => row.RoleSpec.rolename).sort()
  assert.deepEqual(historyRoles, ['union_eyes_runtime','union_eyes_system'])
  const revokedPrivileges = revoke.privileges.map(row => row.AccessPriv.priv_name.toUpperCase())
  assert.deepEqual(revokedPrivileges, ['UPDATE','DELETE','TRUNCATE'])
  const report = effect('0088_gate0_checkout_and_payroll_integrity.sql')
  const reportNodes = await parse(report.bytes.toString())
  const columnNodes = reportNodes.map(node => node.GrantStmt).filter(node => node?.is_grant && node.objects?.some(row => row.RangeVar?.schemaname === 'public' && row.RangeVar?.relname === 'report_field_grants') && node.privileges?.some(row => row.AccessPriv?.cols))
  assert.equal(columnNodes.length, 1)
  const columnGrant = columnNodes[0]
  assert.deepEqual(columnGrant.grantees.map(row => row.RoleSpec.rolename), ['union_eyes_runtime'])
  assert.equal(columnGrant.privileges.length, 1)
  const atom = columnGrant.privileges[0].AccessPriv
  assert.equal(atom.priv_name, 'update')
  const approved = { schema: 'public', table: 'report_field_grants', role: 'union_eyes_runtime', privilege: 'UPDATE', columns: atom.cols.map(row => row.String.sval).sort() }
  assert.deepEqual(approved.columns, ['revoked_at','revoked_by'])
  const table = reportNodes.map(node => node.CreateStmt).find(node => node?.relation?.relname === approved.table)
  assert.ok(table)
  const columns = table.tableElts.filter(row => row.ColumnDef && approved.columns.includes(row.ColumnDef.colname)).map(row => ({ name: row.ColumnDef.colname, type: row.ColumnDef.typeName.names.map(value => value.String.sval).join('.'), notNull: Boolean(row.ColumnDef.constraints?.some(value => value.Constraint?.contype === 'CONSTR_NOTNULL')) })).sort((a,b) => a.name.localeCompare(b.name))
  assert.equal(columns.length, 2)
  const payload = structuredClone(base.payload)
  const manifest = new Map(payload.entries.map(row => [row.table,row]))
  const delta = []
  for (const table of deniedTables) {
    const row = manifest.get(table); assert.ok(row)
    delta.push({ table, before: structuredClone(row), source: boundary.source })
    row.runtime = []; row.system = []; row.classification = 'HISTORICAL_SOURCE_DENY_ALL'
  }
  const historyRow = manifest.get('member_history_events'); assert.ok(historyRow)
  delta.push({ table: historyRow.table, before: structuredClone(historyRow), source: history.source })
  for (const side of ['runtime','system']) historyRow[side] = historyRow[side].filter(privilege => !revokedPrivileges.includes(privilege))
  for (const table of definition.sourceDeclaredExtrasClosed) {
    assert.ok(!manifest.has(table), 'Source-declared extra unexpectedly exists in 953')
    payload.entries.push({ table, classification: 'HISTORICAL_SOURCE_EXTRA_CLOSED', runtime: [], system: [] })
  }
  assert.ok(!payload.approvedColumnGrants.some(row => row.schema === approved.schema && row.table === approved.table && row.role === approved.role && row.privilege === approved.privilege))
  payload.approvedColumnGrants.push(approved)
  const reportPolicies = reportNodes.map(node => node.CreatePolicyStmt).filter(node => node?.table?.schemaname === 'public' && node?.table?.relname === 'report_field_grants').map(node => withoutLocations(node))
  assert.equal(reportPolicies.length, 4)
  const seedFile = definition.prefix.flatMap(row => row.entries).find(row => row.tag === '0076_enhanced_rbac_catalog')
  assert.ok(seedFile)
  const seedStatements = await parse(read(seedFile).toString())
  const seed = seedStatements.map(row => row.InsertStmt).filter(row => row?.relation?.schemaname === 'public' && row?.relation?.relname === 'role_definitions')
  assert.equal(seed.length, 1)
  const seedColumns = seed[0].cols.map(row => row.ResTarget.name)
  assert.deepEqual(seedColumns, ['role_code','role_name','role_level','permissions','is_system_role','is_active'])
  const literal = node => {
    if (node.A_Const) {
      const atom = node.A_Const
      if (atom.sval) return atom.sval.sval
      if (atom.ival) return atom.ival.ival
      if (atom.boolval) return atom.boolval.boolval
    }
    if (node.TypeCast?.typeName?.names?.map(row => row.String.sval).join('.') === 'jsonb') return JSON.parse(literal(node.TypeCast.arg))
    throw new Error('Historical released role seed must contain source literals only')
  }
  const releasedRoleSeed = seed[0].selectStmt.SelectStmt.valuesLists.map(row => {
    assert.equal(row.List.items.length, seedColumns.length)
    return Object.fromEntries(seedColumns.map((name,index) => [name,literal(row.List.items[index])]))
  }).sort((a,b) => a.role_code.localeCompare(b.role_code))
  assert.equal(releasedRoleSeed.length, 11)
  const profile = { version: definition.version, definitionSha256, publication: definition.publication,
    contract: { payload, digest: sha(JSON.stringify(payload)) }, deniedTables, extrasClosed: definition.sourceDeclaredExtrasClosed,
    approvedReleasedColumnGrant: approved, releasedColumnShapes: columns, reportPolicies, releasedRoleSeed,
    sourceDelta: delta.map(row => ({ ...row, after: structuredClone(manifest.get(row.table)) })),
    sourcePrefix: definition.prefix, outOfContext: definition.outOfContext,
    cohort: definition.cohort, originalCohortQualification: 'NOT_EXECUTED', targetObservationsUsed: false }
  issued.add(profile)
  return freeze(profile)
}

/** Reuse the shipped exact privilege planner; this function produces no SQL side effects. */
export async function planHistoricalProtocolPrivileges(profile, presentTables, repoRoot) {
  assertHistoricalProtocolSource(profile)
  const { planExactPublicPrivileges } = await import(pathToFileURL(path.join(repoRoot, 'tooling/scripts/lib/union-eyes-catalog-authority.mjs')))
  const statements = planExactPublicPrivileges(profile.contract, presentTables)
  // The table-level reset also removes these released column ACLs. Reissue the
  // source-derived0088 grant after the reset and table grants; table UPDATE is
  // not a replacement for the independently required explicit column metadata.
  const grant = profile.approvedReleasedColumnGrant
  const identifier = value => {
    assert.match(value, /^[a-z_][a-z0-9_]*$/, 'Source column grant identifier is invalid')
    return '"' + value + '"'
  }
  assert.equal(grant.schema, 'public')
  assert.equal(grant.role, 'union_eyes_runtime')
  assert.equal(grant.privilege, 'UPDATE')
  assert.deepEqual(grant.columns, ['revoked_at', 'revoked_by'])
  if (presentTables.includes(grant.table)) statements.push(
    `GRANT ${grant.privilege} (${grant.columns.map(identifier).join(',')}) ON TABLE ${identifier(grant.schema)}.${identifier(grant.table)} TO ${identifier(grant.role)}`,
  )
  return { profile, statements, executed:false }
}
