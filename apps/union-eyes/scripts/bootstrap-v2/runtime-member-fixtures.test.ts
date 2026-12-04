import { describe, expect, it } from 'vitest'
import { memberRuntimeReportComplete } from './runtime-member-fixtures'
import type { ColumnTableReport } from './runtime-column-security'

// These are independent protocol controls only. They do not execute a native fixture or prove its rows.
const observations = (table: string): string[] => [
  'PRIMARY_BEFORE_ORIGINAL_ESCALATION_VERIFIED', 'REAL_ADMIN_COMMAND_ROWS_AND_AUDIT_VERIFIED',
  'ACTUAL_SUBJECT_ACCESS_VERIFIED', 'SOURCE_COMMAND_AND_AUDIT_ROLLED_BACK', 'ORIGINAL_HISTORY_BYTES_PRESERVED',
  ...(table === 'member_history_events' ? [
    'HISTORY_SERVICE_SELF_ADMIN_AND_UNRELATED_READ_BOUNDARIES_VERIFIED', 'HISTORY_SERVICE_HIDDEN_EVENT_FILTER_VERIFIED',
  ] : []),
  ...['MEMBER', 'ORG_ADMIN', 'PLATFORM_ADMIN'].flatMap(actor => ['ORG_A', 'ORG_B'].flatMap(party => [
    `${actor}:${party}:LIVE_SOURCE_READ_DECISION_VERIFIED`, `${actor}:${party}:FOREIGN_AND_ALL_MISSING_CONTEXTS_DENIED`,
    `${actor}:${party}:RAW_DELETION_DENIED_WITHOUT_RESIDUE`, `${actor}:${party}:RLS_BYPASS_AND_SYSTEM_ROLE_DENIED`,
  ])),
].map(name => `${table}:${name}`)
const report = (table = 'member_history_events'): ColumnTableReport => ({ table, status: 'PASS', cases: observations(table) })

describe('member native report protocol (structural controls, not native evidence)', () => {
  it('requires both service authority and hidden-event observations in addition to tenant SQL reads', () => {
    expect(memberRuntimeReportComplete(report())).toBe(true)
    for (const marker of ['HISTORY_SERVICE_SELF_ADMIN_AND_UNRELATED_READ_BOUNDARIES_VERIFIED', 'HISTORY_SERVICE_HIDDEN_EVENT_FILTER_VERIFIED']) {
      const value = report()
      value.cases = value.cases.filter(item => item !== `${value.table}:${marker}`)
      expect(memberRuntimeReportComplete(value)).toBe(false)
    }
  })
  it('rejects a missing read decision for every real class and tenant', () => {
    for (const actor of ['MEMBER', 'ORG_ADMIN', 'PLATFORM_ADMIN']) for (const party of ['ORG_A', 'ORG_B']) {
      const value = report()
      value.cases = value.cases.filter(item => item !== `${value.table}:${actor}:${party}:LIVE_SOURCE_READ_DECISION_VERIFIED`)
      expect(memberRuntimeReportComplete(value)).toBe(false)
    }
  })
  it('retains every foreign, missing-context, deletion, bypass and role-denial requirement', () => {
    for (const marker of observations('member_history_events').filter(item => /FOREIGN_AND|RAW_DELETION|RLS_BYPASS/.test(item))) {
      const value = report()
      value.cases = value.cases.filter(item => item !== marker)
      expect(memberRuntimeReportComplete(value)).toBe(false)
    }
  })
  it('retains actual command audit rollback and original-history observations', () => {
    for (const marker of ['REAL_ADMIN_COMMAND_ROWS_AND_AUDIT_VERIFIED', 'SOURCE_COMMAND_AND_AUDIT_ROLLED_BACK', 'ORIGINAL_HISTORY_BYTES_PRESERVED']) {
      const value = report()
      value.cases = value.cases.filter(item => item !== `${value.table}:${marker}`)
      expect(memberRuntimeReportComplete(value)).toBe(false)
    }
  })
  it('rejects duplicate, invented and wrong-table observations', () => {
    for (const replacement of [observations('member_history_events')[0], 'invented', 'ue_member_lifecycle_events:HISTORY_SERVICE_HIDDEN_EVENT_FILTER_VERIFIED']) {
      const value = report()
      value.cases[value.cases.length - 1] = replacement
      expect(memberRuntimeReportComplete(value)).toBe(false)
    }
    const extra = report(); extra.cases.push('invented')
    expect(memberRuntimeReportComplete(extra)).toBe(false)
  })
  it('rejects failed or failure-bearing reports even with every marker', () => {
    expect(memberRuntimeReportComplete({ ...report(), status: 'FAIL' })).toBe(false)
    expect(memberRuntimeReportComplete({ ...report(), failure: 'actual refusal' })).toBe(false)
    expect(memberRuntimeReportComplete({ ...report(), failedProof: 'actual refusal' })).toBe(false)
  })
  it('keeps the three other source table protocols exact without history service substitutions', () => {
    for (const table of ['ue_member_lifecycle_events', 'ue_member_transfer_events', 'ue_member_identity_review_events']) {
      expect(memberRuntimeReportComplete(report(table))).toBe(true)
      const value = report(table)
      value.cases.push(`${table}:HISTORY_SERVICE_HIDDEN_EVENT_FILTER_VERIFIED`)
      expect(memberRuntimeReportComplete(value)).toBe(false)
    }
    expect(memberRuntimeReportComplete(report('unknown'))).toBe(false)
  })
})
