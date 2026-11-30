const assert = require('node:assert/strict')
const { test } = require('node:test')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const source = process.env.ENTERPRISE_WORKFLOW_GUARD_SOURCE || path.join(__dirname, 'enterprise-workflow-guards.ts')

test('current workflow contracts cover complete source-owned families and select no absent family', async () => {
  const { ENTERPRISE_WORKFLOW_GUARDS: contracts, currentEnterpriseWorkflowGuards } = await import(pathToFileURL(source))
  assert.deepEqual(currentEnterpriseWorkflowGuards([]), [])
  const all = [...new Set(contracts.flatMap(contract => contract.tables))].map(name => ({ name }))
  assert.deepEqual(currentEnterpriseWorkflowGuards(all), contracts)
  const institutionRetention = contracts.filter(contract => contract.functions.some(fn => fn.name === 'ue_institution_exit_audit_retained'))
  assert.equal(institutionRetention.length, 1)
  assert.deepEqual(institutionRetention[0].tables, ['audit_logs'])
  assert.deepEqual(institutionRetention[0].triggers.map(trigger => [trigger.table_name, trigger.name, trigger.function_name, trigger.tgtype]), [
    ['audit_logs', 'ue_institution_exit_audit_retained', 'ue_institution_exit_audit_retained', 27],
  ])
  assert.deepEqual(institutionRetention[0].references, [{
    path: 'apps/union-eyes/db/migrations-platform/0119_institution_exit_metadata_protocol.sql',
    sha256: '6004988670fd2813150c11b65a4cbf6a1b4c7f1a89af7ac57bcb813b9481f968',
  }])
  for (const contract of contracts) {
    for (const reference of contract.references) assert.match(reference.sha256, /^[a-f0-9]{64}$/)
    // audit_logs and other retained relations belong to multiple independent
    // programmes. A single contract's scope may also select complete siblings
    // or expose an incomplete sibling, which must fail closed.
    const names = new Set(contract.tables)
    const overlaps = contracts.filter(candidate => candidate.tables.some(name => names.has(name)))
    const incomplete = overlaps.filter(candidate => candidate.tables.some(name => !names.has(name)))
    const fixture = contract.tables.map(name => ({ name }))
    if (incomplete.length) assert.throws(() => currentEnterpriseWorkflowGuards(fixture), /GUARD_RELATIONS_MISSING/)
    else assert.deepEqual(currentEnterpriseWorkflowGuards(fixture), overlaps)
    if (contract.tables.length > 1)
      assert.throws(() => currentEnterpriseWorkflowGuards([{ name: contract.tables[0] }]), /GUARD_RELATIONS_MISSING/)
  }
})

test('every workflow trigger binds a bounded invoker function with no application execute grant', async () => {
  const { ENTERPRISE_WORKFLOW_GUARDS: contracts } = await import(pathToFileURL(source))
  const identities = new Set()
  for (const contract of contracts) {
    const functions = new Set(contract.functions.map(fn => fn.name))
    for (const fn of contract.functions) {
      assert.equal(fn.returns, 'trigger')
      assert.equal(fn.args, '')
      assert.equal(fn.language, 'plpgsql')
      assert.equal(fn.volatility, 'v')
      assert.ok(['pg_catalog', 'pg_catalog,public'].includes(fn.path), `Unbounded trigger search path: ${fn.name}`)
      assert.equal(fn.callable, false)
      assert.ok(fn.body.length > 20)
    }
    for (const trigger of contract.triggers) {
      assert.ok(functions.has(trigger.function_name), trigger.function_name)
      assert.ok(contract.tables.includes(trigger.table_name))
      const identity = `${trigger.table_name}|${trigger.name}`
      assert.ok(!identities.has(identity), identity)
      identities.add(identity)
      assert.match(trigger.definition, /^CREATE (CONSTRAINT )?TRIGGER /)
      assert.equal(trigger.tgdeferrable, /^CREATE CONSTRAINT TRIGGER /.test(trigger.definition))
      assert.equal(trigger.tginitdeferred, /^CREATE CONSTRAINT TRIGGER /.test(trigger.definition))
      if (trigger.tgtype & 32) {
        assert.equal(trigger.tgtype, 34, 'retention truncation is a BEFORE STATEMENT trigger')
        assert.match(trigger.definition, /BEFORE TRUNCATE .*FOR EACH STATEMENT/)
      } else {
        assert.ok(trigger.tgtype & 1, 'non-truncation guards require row scope')
      }
    }
  }
})

test('inbound immutability, fencing, quarantine and signed inbox guards are retained', async () => {
  const { ENTERPRISE_WORKFLOW_GUARDS: contracts, currentEnterpriseWorkflowGuards } = await import(pathToFileURL(source))
  const selected = currentEnterpriseWorkflowGuards(contracts.filter(contract => contract.references.some(reference => reference.path.includes('inbound_'))).flatMap(contract => contract.tables.map(name => ({ name }))))
  const names = new Set(selected.flatMap(contract => contract.functions.map(fn => fn.name)))
  for (const required of ['ue_integration_source_guard','ue_integration_immutable_guard','ue_integration_receipt_guard','ue_integration_identity_link_guard','ue_integration_outbox_guard','ue_integration_decision_guard','ue_integration_quarantine_resolution_insert_guard','ue_integration_credential_guard','ue_integration_delivery_guard'])
    assert.ok(names.has(required), required)
})

test('imported person evidence reuses the owned ingestion guard for all three immutable relations', async () => {
  const { ENTERPRISE_WORKFLOW_GUARDS: contracts } = await import(pathToFileURL(source))
  const owner = contracts.find(contract => contract.functions.some(fn => fn.name === 'ue_ingestion_immutable_guard'))
  assert.ok(owner)
  assert.ok(owner.references.some(reference => reference.path.endsWith('/0098_import_person_identity.sql')))
  for (const table of ['ue_ingestion_person_crosswalk', 'ue_ingestion_person_resolutions', 'ue_ingestion_quarantined_records']) {
    assert.ok(owner.tables.includes(table))
    const trigger = owner.triggers.find(trigger => trigger.table_name === table)
    assert.equal(trigger?.function_name, 'ue_ingestion_immutable_guard')
    assert.equal(trigger?.tgtype, 27)
  }
})

test('primary/formal case source guards preserve released functions and own every versioned trigger', async () => {
  const fs = require('node:fs')
  const { createHash } = require('node:crypto')
  const { ENTERPRISE_WORKFLOW_GUARDS: contracts } = await import(pathToFileURL(source))
  const owner = contracts.find(contract => contract.references.some(reference => reference.path.endsWith('/0104_case_procedure_sources.sql')))
  assert.ok(owner)
  const root = path.resolve(__dirname, '../../../..')
  const reference = owner.references.find(reference => reference.path.endsWith('/0104_case_procedure_sources.sql'))
  const sql = fs.readFileSync(path.join(root, reference.path), 'utf8')
  assert.equal(createHash('sha256').update(sql).digest('hex'), reference.sha256)
  const owned = sql.split('-- BEGIN DEADLINE_REMINDER_AUTHORITY_PROGRAM')[0]
  const created = [...owned.matchAll(/CREATE TRIGGER (\w+) BEFORE ([^;]+?) ON public\.(\w+)\s+FOR EACH ROW EXECUTE FUNCTION public\.(\w+)\(\);/g)]
  assert.equal(created.length, 10)
  for (const [, name, , table, fn] of created) {
    const trigger = owner.triggers.find(trigger => trigger.table_name === table && trigger.name === name)
    assert.equal(trigger?.function_name, fn)
  }
  for (const name of ['procedure_case_parent_guard_v2','procedure_deadline_guard_v2','procedure_reminder_source_guard_v2','procedure_reassignment_guard_v2']) {
    assert.ok(owner.functions.some(fn => fn.name === name), name)
  }
  // Old released bodies remain source-owned for exact admission; the new migration never rewrites them.
  for (const name of ['procedural_grievance_same_org','representation_grievance_same_org','grievance_handoff_packet_guard']) {
    assert.ok(owner.functions.some(fn => fn.name === name), name)
    assert.ok(!new RegExp(`CREATE(?: OR REPLACE)? FUNCTION public\\.${name}\\(`).test(owned), name)
  }
})

test('append-only member history retains its exact source function and attachment independently', async () => {
  const fs = require('node:fs')
  const { createHash } = require('node:crypto')
  const { ENTERPRISE_WORKFLOW_GUARDS: contracts } = await import(pathToFileURL(source))
  const owner = contracts.find(contract => contract.references.some(reference => reference.path.endsWith('/0103_member_history_integrity.sql')))
  assert.ok(owner)
  assert.deepEqual(owner.tables, ['member_history_events'])
  assert.equal(owner.functions.length, 1)
  assert.equal(owner.triggers.length, 1)
  const reference = owner.references[0]
  const sql = fs.readFileSync(path.join(path.resolve(__dirname, '../../../..'), reference.path), 'utf8')
  assert.equal(createHash('sha256').update(sql).digest('hex'), reference.sha256)
  const declaration = sql.match(/CREATE FUNCTION public\.ue_member_history_integrity_guard\(\) RETURNS trigger\s+LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS \$history\$([\s\S]*?)\$history\$;/)
  assert.ok(declaration, 'independent exact source signature and body boundary')
  assert.equal(owner.functions[0].name, 'ue_member_history_integrity_guard')
  assert.equal(owner.functions[0].body, declaration[1])
  assert.deepEqual(owner.triggers.map(trigger => [trigger.table_name,trigger.name,trigger.function_name,trigger.tgtype]), [
    ['member_history_events','member_history_integrity','ue_member_history_integrity_guard',31],
  ])
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.ue_member_history_integrity_guard\(\) FROM PUBLIC, union_eyes_runtime, union_eyes_system;/)
})


test('whole intake/transcript source family retains originals, versioned attachments and deferred original genesis', async () => {
  const fs = require('node:fs')
  const { createHash } = require('node:crypto')
  const { ENTERPRISE_WORKFLOW_GUARDS: contracts } = await import(pathToFileURL(source))
  const owner = contracts.find(contract => contract.references.some(reference => reference.path.endsWith('/0105_member_submission_retention.sql')))
  assert.ok(owner)
  assert.deepEqual(owner.tables, ['document_intakes','document_links','document_transcript_publications','document_transcript_revisions','document_versions','documents'])
  assert.equal(owner.functions.length,10)
  assert.equal(owner.triggers.length,9)
  const root = path.resolve(__dirname,'../../../..')
  for (const reference of owner.references) assert.equal(createHash('sha256').update(fs.readFileSync(path.join(root,reference.path))).digest('hex'),reference.sha256)
  for (const name of ['ue_document_intakes_guard','document_intakes_matter_immutable','ue_document_transcript_revisions_guard','ue_document_transcript_publications_guard']) {
    const original = owner.functions.find(fn => fn.name===name)
    const versioned = owner.functions.find(fn => fn.name===name+'_v2')
    assert.ok(original)
    assert.equal(versioned?.body,original.body)
    assert.ok(owner.triggers.some(trigger => trigger.function_name===name+'_v2'))
    assert.ok(!owner.triggers.some(trigger => trigger.function_name===name))
  }
  assert.deepEqual(owner.triggers.filter(trigger => trigger.tgdeferrable).map(trigger=>[trigger.table_name,trigger.name,trigger.tginitdeferred]).sort(),[
    ['document_intakes','member_submission_intake_genesis',true],
    ['documents','member_submission_document_genesis',true],
  ])
})
