/** Historical SQL is an independent regression oracle, never an executable installer input. */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseSql, type ParseNode } from '../lib/sql-census/parse'
import { folder, root, type V2Plan } from './source'

const workflowMigrations = [
  '0022_document_intake_and_transcription',
  '0023_signature_provider_acknowledgment',
  '0090_inbound_integration_execution',
  '0091_ingestion_provenance_and_manifests',
  '0092_inbound_signed_delivery',
  '0093_governance_instrument_versions',
  '0094_procedural_rules',
  '0095_representation_workflows',
  '0097_grievance_handoff_packets',
  '0098_import_person_identity',
  '0099_governance_trusteeships',
  '0100_support_access_grants',
  '0103_member_history_integrity',
  '0104_case_procedure_sources',
  '0105_member_submission_retention',
  '0108_member_lifecycle_facts',
  '0116_tenant_exit_selected_case_artifacts',
]

function expression(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(expression)
  if (node === null || typeof node !== 'object') return node
  const object = node as ParseNode
  if (object.ColumnRef) {
    // Drizzle qualifies a CHECK's own columns; the historical declaration uses local column names.
    return { ColumnRef: { fields: expression(object.ColumnRef.fields.slice(-1)) } }
  }
  return Object.fromEntries(Object.entries(object)
    .filter(([key]) => key !== 'location')
    .map(([key, value]) => [key, expression(value)]))
}

function checks(statements: ParseNode[]): Map<string, unknown> {
  const result = new Map<string, unknown>()
  function add(table: string, constraint: ParseNode, column?: string) {
    if (constraint.contype !== 'CONSTR_CHECK') return
    const name = constraint.conname || `${table}_${column}_check`
    const identity = `${table}.${name}`
    expect(result.has(identity), `multiple producers for ${identity}`).toBe(false)
    result.set(identity, expression(constraint.raw_expr))
  }
  for (const statement of statements) {
    const create = statement.CreateStmt
    if (create) {
      for (const entry of create.tableElts || []) {
        if (entry.Constraint) add(create.relation.relname, entry.Constraint)
        if (entry.ColumnDef) {
          for (const constraint of entry.ColumnDef.constraints || []) {
            add(create.relation.relname, constraint.Constraint, entry.ColumnDef.colname)
          }
        }
      }
    }
    const alter = statement.AlterTableStmt
    if (alter) {
      for (const entry of alter.cmds || []) {
        const constraint = entry.AlterTableCmd?.def?.Constraint
        if (constraint) add(alter.relation.relname, constraint)
      }
    }
  }
  return result
}

describe('current workflow CHECK constraints survive canonical source generation', () => {
  it('retains every registered workflow CHECK except the exact later packet and documentary-decision replacements', async () => {
    const plan = JSON.parse(readFileSync(path.join(folder, 'UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'), 'utf8')) as V2Plan
    const compiled = await parseSql(plan.statements.map(statement => statement.sql).join(';\n'))
    if (!compiled.ok) throw new Error(compiled.message)
    const actual = checks(compiled.statements)
    // 0112 explicitly drops and replaces these two historical 0095 checks;
    // its payload check is additional.0120 explicitly replaces only the same two checks
    // and adds its own payload check; every retained/current expression stays exact.
    const packetSql = readFileSync(path.join(root, 'apps/union-eyes/db/migrations-platform/0112_packet_lifecycle.sql'), 'utf8')
    const packetParsed = await parseSql(packetSql)
    if (!packetParsed.ok) throw new Error(packetParsed.message)
    const packetChecks = checks(packetParsed.statements)
    expect([...packetChecks.keys()].sort()).toEqual([
      'grievance_representation_records.grievance_representation_records_parent_ck',
      'grievance_representation_records.grievance_representation_records_record_kind_check',
      'grievance_representation_records.ue_packet_lifecycle_payload_ck',
    ])
    const decisionSql = readFileSync(path.join(root, 'apps/union-eyes/db/migrations-platform/0120_case_disposition_adjudicability.sql'), 'utf8')
    const decisionParsed = await parseSql(decisionSql)
    if (!decisionParsed.ok) throw new Error(decisionParsed.message)
    const decisionChecks = checks(decisionParsed.statements)
    expect([...decisionChecks.keys()].sort()).toEqual([
      'grievance_representation_records.grievance_representation_records_parent_ck',
      'grievance_representation_records.grievance_representation_records_record_kind_check',
      'grievance_representation_records.ue_case_decision_payload_ck',
      'grievance_representation_records.ue_case_decision_sequence_ck',
    ])
    const currentChecks = new Map([...packetChecks, ...decisionChecks])
    expect(currentChecks.size).toBe(5)
    const replacements = new Set([
      'grievance_representation_records.grievance_representation_records_parent_ck',
      'grievance_representation_records.grievance_representation_records_record_kind_check',
    ])
    const replaced: string[] = []
    const missing: string[] = []
    const changed: string[] = []
    let expectedCount = 0
    const files = [
      ...workflowMigrations.map(migration => path.join(root, 'apps/union-eyes/db/migrations-platform', `${migration}.sql`)),
      path.join(root, 'apps/union-eyes/db/migrations-cache/0019_deadline_reassignment_convergence.sql'),
    ]
    for (const file of files) {
      const sql = readFileSync(file, 'utf8')
      const parsed = await parseSql(sql)
      if (!parsed.ok) throw new Error(parsed.message)
      for (const [identity, expected] of checks(parsed.statements)) {
        expectedCount += 1
        if (!actual.has(identity)) missing.push(identity)
        else if (replacements.has(identity)) {
          expect(currentChecks.get(identity), identity).not.toEqual(expected)
          expect(actual.get(identity), identity).toEqual(currentChecks.get(identity))
          replaced.push(identity)
        } else if (JSON.stringify(actual.get(identity)) !== JSON.stringify(expected)) changed.push(identity)
      }
    }
    expect(expectedCount).toBe(200)
    expect(replaced.sort()).toEqual([...replacements].sort())
    for (const [identity, expected] of currentChecks) expect(actual.get(identity), identity).toEqual(expected)
    expect(missing).toEqual([])
    expect(changed).toEqual([])
  })

  it('retains the whole employer self-parent CHECK from the strict additive source family', async () => {
    const sql = readFileSync(path.join(root, 'apps/union-eyes/db/migrations-platform/0107_base_integrity_source_convergence.sql'), 'utf8')
    const declaration = sql.match(/ALTER TABLE public\.employers ADD CONSTRAINT employers_parent_not_self_ck CHECK\s*\([^;]*\);/)
    expect(declaration).not.toBeNull()
    const expected = await parseSql(declaration![0])
    if (!expected.ok) throw new Error(expected.message)
    expect([...checks(expected.statements).keys()]).toEqual(['employers.employers_parent_not_self_ck'])
    const plan = JSON.parse(readFileSync(path.join(folder, 'UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'), 'utf8')) as V2Plan
    const compiled = await parseSql(plan.statements.map(statement => statement.sql).join(';\n'))
    if (!compiled.ok) throw new Error(compiled.message)
    const actual = checks(compiled.statements)
    for (const [identity, condition] of checks(expected.statements)) expect(actual.get(identity), identity).toEqual(condition)
  })

  it('requires both imported identities to name their source system', async () => {
    const plan = JSON.parse(readFileSync(path.join(folder, 'UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'), 'utf8')) as V2Plan
    const compiled = await parseSql(plan.statements.map(statement => statement.sql).join(';\n'))
    if (!compiled.ok) throw new Error(compiled.message)
    const actual = checks(compiled.statements)
    const expected = await parseSql(`
      CREATE TABLE grievances (external_case_id text, source_system text,
        CONSTRAINT grievances_external_case_names_source CHECK (external_case_id IS NULL OR source_system IS NOT NULL));
      CREATE TABLE documents (external_document_id text, source_system text,
        CONSTRAINT documents_external_document_names_source CHECK (external_document_id IS NULL OR source_system IS NOT NULL));
    `)
    if (!expected.ok) throw new Error(expected.message)
    for (const [identity, condition] of checks(expected.statements)) {
      expect(actual.get(identity), identity).toEqual(condition)
    }
  })

  it('retains the original provider acknowledgment CHECK declared inside the historical DO block', async () => {
    const historical = readFileSync(path.join(root, 'apps/union-eyes/db/migrations-platform/0023_signature_provider_acknowledgment.sql'), 'utf8')
    const declaration = historical.match(/ALTER TABLE public\.signature_documents\s+ADD CONSTRAINT signature_documents_provider_ack_ck\s+CHECK\s*\([^;]*\);/)
    expect(declaration).not.toBeNull()
    const expected = await parseSql(declaration![0])
    if (!expected.ok) throw new Error(expected.message)
    const expectedChecks = checks(expected.statements)
    expect([...expectedChecks.keys()]).toEqual(['signature_documents.signature_documents_provider_ack_ck'])
    const plan = JSON.parse(readFileSync(path.join(folder, 'UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'), 'utf8')) as V2Plan
    const compiled = await parseSql(plan.statements.map(statement => statement.sql).join(';\n'))
    if (!compiled.ok) throw new Error(compiled.message)
    const actual = checks(compiled.statements)
    for (const [identity, condition] of expectedChecks) expect(actual.get(identity), identity).toEqual(condition)
  })

  it('retains the original whole intake matter key declared inside the historical DO block', async () => {
    const historical = readFileSync(path.join(root, 'apps/union-eyes/db/migrations-platform/0080_document_intake_matter_binding.sql'), 'utf8')
    const declaration = historical.match(/ALTER TABLE public\.document_intakes\s+ADD CONSTRAINT document_intakes_matter_ck CHECK\s*\([^;]*\);/)
    expect(declaration).not.toBeNull()
    const expected = await parseSql(declaration![0])
    if (!expected.ok) throw new Error(expected.message)
    const expectedChecks = checks(expected.statements)
    expect([...expectedChecks.keys()]).toEqual(['document_intakes.document_intakes_matter_ck'])
    const plan = JSON.parse(readFileSync(path.join(folder, 'UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'), 'utf8')) as V2Plan
    const compiled = await parseSql(plan.statements.map(statement => statement.sql).join(';\n'))
    if (!compiled.ok) throw new Error(compiled.message)
    const actual = checks(compiled.statements)
    for (const [identity, condition] of expectedChecks) expect(actual.get(identity), identity).toEqual(condition)
  })

  it('retains the whole external membership key declared inside the historical DO block', async () => {
    const historical = readFileSync(path.join(root, 'apps/union-eyes/db/migrations-platform/0089_member_external_identity.sql'), 'utf8')
    // This immutable migration declares the CHECK through a static ALTER inside PL/pgSQL.
    // Parse the exact bounded SQL declaration with PostgreSQL's parser; never execute the block.
    const declaration = historical.match(/ALTER TABLE public\.organization_members ADD CONSTRAINT organization_members_external_identity_whole CHECK\s*\([^;]*\);/)
    expect(declaration).not.toBeNull()
    const expected = await parseSql(declaration![0])
    if (!expected.ok) throw new Error(expected.message)
    const expectedChecks = checks(expected.statements)
    expect([...expectedChecks.keys()]).toEqual(['organization_members.organization_members_external_identity_whole'])
    const plan = JSON.parse(readFileSync(path.join(folder, 'UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'), 'utf8')) as V2Plan
    const compiled = await parseSql(plan.statements.map(statement => statement.sql).join(';\n'))
    if (!compiled.ok) throw new Error(compiled.message)
    const actual = checks(compiled.statements)
    for (const [identity, condition] of expectedChecks) expect(actual.get(identity), identity).toEqual(condition)
  })
  it('retains document tenant-mirror and the complete SCIM directory/configuration integrity family', async () => {
    const plan = JSON.parse(readFileSync(path.join(folder, 'UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'), 'utf8')) as V2Plan
    const compiled = await parseSql(plan.statements.map(statement => statement.sql).join(';\n'))
    if (!compiled.ok) throw new Error(compiled.message)
    const actual = checks(compiled.statements)
    const directory = await parseSql(readFileSync(path.join(root, 'apps/union-eyes/db/migrations-platform/0059_scim_provisioned_users.sql'), 'utf8'))
    if (!directory.ok) throw new Error(directory.message)
    const expected = new Map([...checks(directory.statements)].filter(([identity]) => identity.startsWith('scim_provisioned_users.')))
    expect(expected.size).toBe(9)
    for (const [file, table, name] of [
      ['0016_documents_org_id_mirror', 'documents', 'documents_org_id_mirrors_organization_id'],
      ['0048_sso_scim_shape', 'scim_configurations', 'scim_configurations_deprovision_check'],
    ]) {
      const historical = readFileSync(path.join(root, 'apps/union-eyes/db/migrations-platform', file + '.sql'), 'utf8')
      const declaration = historical.match(new RegExp('ALTER TABLE public\\.' + table + '\\s+ADD CONSTRAINT ' + name + '\\s+CHECK\\s*\\([^;]*\\);'))
      expect(declaration, name).not.toBeNull()
      const parsed = await parseSql(declaration![0])
      if (!parsed.ok) throw new Error(parsed.message)
      for (const [identity, condition] of checks(parsed.statements)) expected.set(identity, condition)
    }
    expect(expected.size).toBe(11)
    for (const [identity, condition] of expected) expect(actual.get(identity), identity).toEqual(condition)
  })

})
