import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { storageAuthorityManifest } from '@/db/rls-storage-authority'
import { compileSecurity } from '@/scripts/bootstrap-v2/security'
import type { V2Plan } from '@/scripts/bootstrap-v2/source'
import historical from './catalog-authority-contract.json'
import { canonicalCatalogContract } from './canonical-catalog-admission'
import { catalogContractDigest } from './catalog-admission-core.mjs'

const canonical = canonicalCatalogContract()

describe('packaged catalog authority contract', () => {
  it('preserves the independently pinned historical base and its payload digest', () => {
    expect(createHash('sha256').update(readFileSync(new URL('./catalog-authority-contract.json', import.meta.url))).digest('hex'))
      .toBe('04799e960c0feeaf12afb7462cf856eff4bd2d64762fbe46dc31b6d0e5fcb638')
    expect(historical.digest).toBe('caa8d7bef93aed9eac628be2aaf1a4d3dae23bf1679a32dd50f2222fa98b2750')
    expect(catalogContractDigest(historical.payload)).toBe(historical.digest)
    expect(catalogContractDigest(canonical.payload)).toBe(canonical.digest)
  })

  it('never packages member-writable global location tracking policy', () => {
    const location = canonical.payload.entries.find((entry) => entry.table === 'location_tracking_config')
    const source = storageAuthorityManifest.find((entry) => entry.table === 'location_tracking_config')
    expect(location?.classification).toBe('GLOBAL_REFERENCE_DATA')
    expect(location?.runtime).toEqual(['SELECT'])
    expect(location?.system).toEqual([])
    expect(source?.requiredRuntimePrivileges).toEqual(['SELECT'])
    expect(source?.requiredSystemPrivileges).toEqual([])
  })

  it('matches every current effective source rule and contains every historical-only table', () => {
    const root = path.resolve(import.meta.dirname, '../../../..')
    const plan = JSON.parse(readFileSync(path.join(root, 'docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'), 'utf8')) as V2Plan
    const rules = compileSecurity(plan).rules.filter(rule => !rule.table.includes('.'))
    const packaged = new Map(canonical.payload.entries.map(entry => [entry.table, entry]))
    const names = new Set([...rules.map(rule => rule.table), ...historical.payload.entries.map(entry => entry.table), 'ue_v2_bootstrap_receipt'])
    expect(packaged.size).toBe(canonical.payload.entries.length)
    expect([...packaged.keys()].sort()).toEqual([...names].sort())
    for (const rule of rules) expect(packaged.get(rule.table), rule.table).toEqual({
      table: rule.table, classification: rule.classification, runtime: rule.runtimePrivileges, system: rule.systemPrivileges,
    })
    const currentNames = new Set(rules.map(rule => rule.table))
    for (const entry of historical.payload.entries.filter(entry => !currentNames.has(entry.table)))
      expect(packaged.get(entry.table), entry.table).toEqual({ table: entry.table, classification: 'CONTAINED_NO_AUTHORITY', runtime: [], system: [] })
    expect(packaged.get('ue_v2_bootstrap_receipt')).toEqual({ table: 'ue_v2_bootstrap_receipt', classification: 'CONTAINED_NO_AUTHORITY', runtime: [], system: [] })
  })

  it('does not restore historical mutable membership history permissions', () => {
    expect(historical.payload.entries.find(entry => entry.table === 'member_history_events')?.runtime)
      .toEqual(['SELECT', 'INSERT', 'UPDATE', 'DELETE'])
    expect(canonical.payload.entries.find(entry => entry.table === 'member_history_events')?.runtime)
      .toEqual(['SELECT', 'INSERT'])
  })
})
