/**
 * ARTIFACT TYPE: Contract test
 * DOCTRINE_VERSION: 1.0.0
 *
 * PR #752 round 9: proves the domain-partitioned
 * db/rls-storage-authority/*.ts modules compose correctly into the
 * canonical storageAuthorityManifest, and that the compatibility facade
 * (db/rls-storage-authority-manifest.ts) is a pure re-export with no
 * copied registry data of its own.
 */
import { describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { storageAuthorityManifest as fromFacade } from '../rls-storage-authority-manifest'
import { storageAuthorityManifest as fromIndex } from '../rls-storage-authority'

const APP_ROOT = resolve(__dirname, '..', '..')
const REGISTRY_DIR = resolve(APP_ROOT, 'db', 'rls-storage-authority')
const FACADE_PATH = resolve(APP_ROOT, 'db', 'rls-storage-authority-manifest.ts')
const HARD_CAP = 8000

// Independently captured from the composed registry at main 30a11767d8b8c61f191faeb8429724884b77faa4.
// Pin the historical key set, rather than updating a total to whichever number the current registry reports.
const BASELINE_TABLE_KEYS_SHA256 = 'e93c7776732079b01f306fc67b9a4af4d70829cc4c84b3fc31d7e65e1f6fc1d3'
const ENTERPRISE_TABLES = [
  'grievance_group_participants',
  'grievance_handoff_packets',
  'grievance_procedural_exceptions',
  'grievance_procedural_facts',
  'grievance_procedure_bindings',
  'grievance_representation_records',
  'procedural_holiday_calendars',
  'procedural_rule_lifecycle_events',
  'procedural_rule_sets',
  'procedural_rule_sources',
  'ue_external_packet_events',
  'ue_external_packet_requests',
  'ue_governance_instrument_versions',
  'ue_governance_trusteeships',
  'ue_governed_matter_acts',
  'ue_governed_matter_parties',
  'ue_governed_matters',
  'ue_health_safety_incident_bindings',
  'ue_hs_committee_case_contexts',
  'ue_hs_intake_followups',
  'ue_imported_document_evidence',
  'ue_ingestion_batch_manifests',
  'ue_ingestion_person_crosswalk',
  'ue_ingestion_person_resolutions',
  'ue_ingestion_quarantined_records',
  'ue_ingestion_record_provenance',
  'ue_ingestion_source_manifests',
  'ue_institution_exit_receipts',
  'ue_institution_exit_requests',
  'ue_integration_identity_links',
  'ue_integration_inbound_deliveries',
  'ue_integration_inbound_receipts',
  'ue_integration_mapping_adoptions',
  'ue_integration_mapping_versions',
  'ue_integration_outbox',
  'ue_integration_quarantine_resolutions',
  'ue_integration_source_credentials',
  'ue_integration_sources',
  'ue_member_identity_review_events',
  'ue_member_lifecycle_events',
  'ue_member_transfer_events',
  'ue_operational_incidents',
  'ue_support_access_grants',
  'ue_tenant_exit_artifacts',
  'ue_tenant_exit_requests',
]

describe('rls-storage-authority registry composition (PR #752 round 9)', () => {
  it('the facade re-exports the exact same composed array as the index module', () => {
    expect(fromFacade.length).toBe(fromIndex.length)
    expect(fromFacade).toEqual(fromIndex)
  })

  it('the facade contains no registry data of its own — pure re-export only', () => {
    const src = readFileSync(FACADE_PATH, 'utf8')
    expect(src).not.toMatch(/table:\s*['"]/)
    expect(src).toMatch(/export \* from ['"]\.\/rls-storage-authority['"]/)
  })

  it('composition is deterministic across repeated imports (fresh module registry)', async () => {
    vi.resetModules()
    const first = await import('../rls-storage-authority')
    vi.resetModules()
    const second = await import('../rls-storage-authority')
    expect(first.storageAuthorityManifest).toEqual(second.storageAuthorityManifest)
  })

  it('includes the four governed case-scope relations and every table key is unique', () => {
    expect(fromIndex.filter(entry => ['case_territories','case_authority_scopes','case_scope_proposals','case_respondents'].includes(entry.table)).map(entry => entry.table).sort()).toEqual(['case_authority_scopes','case_respondents','case_scope_proposals','case_territories'])
    const seen = new Map<string, number>()
    for (const entry of fromIndex) seen.set(entry.table, (seen.get(entry.table) ?? 0) + 1)
    const duplicates = [...seen.entries()].filter(([, count]) => count > 1).map(([table]) => table)
    expect(duplicates).toEqual([])
  })

  it('preserves the exact historical table set and adds every declared enterprise relation', () => {
    const currentKeys = fromIndex.map(entry => entry.table).sort()
    const additions = new Set(ENTERPRISE_TABLES)
    expect(currentKeys.filter(table => additions.has(table))).toEqual(ENTERPRISE_TABLES)
    const historicalKeys = currentKeys.filter(table => !additions.has(table))
    expect(createHash('sha256').update(JSON.stringify(historicalKeys)).digest('hex')).toBe(BASELINE_TABLE_KEYS_SHA256)
  })

  it('every domain module (and the facade) stays comfortably under the 8000-line hard cap', () => {
    const files = readdirSync(REGISTRY_DIR)
      .filter((f) => f.endsWith('.ts'))
      .map((f) => resolve(REGISTRY_DIR, f))
    files.push(FACADE_PATH)

    const oversized: Array<{ file: string; lines: number }> = []
    for (const file of files) {
      const lines = readFileSync(file, 'utf8').split('\n').length
      if (lines > HARD_CAP) oversized.push({ file, lines })
    }
    expect(oversized, JSON.stringify(oversized)).toEqual([])
  })

  it('semantic module ordering does not change composed authority meaning (order-independent lookup)', () => {
    // The registry is consumed as a Map keyed by `table` everywhere
    // downstream (rls-verify.ts, the census, the convergence report, the
    // dry-run generator) — never by array position. Reversing the
    // composition order must produce the SAME Map contents.
    const forward = new Map(fromIndex.map((e) => [e.table, e]))
    const reversed = new Map([...fromIndex].reverse().map((e) => [e.table, e]))
    expect(reversed.size).toBe(forward.size)
    for (const [table, entry] of forward) {
      expect(reversed.get(table)).toEqual(entry)
    }
  })
})
