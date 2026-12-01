import {describe,it,expect} from 'vitest'
import {EXTERNAL_PACKET_RUNTIME_TABLES,externalPacketNativeFailure,externalPacketRuntimeRequiredCases,externalPacketRuntimeReportComplete} from './runtime-external-packet-fixtures'
import type {ColumnTableReport} from './runtime-column-security'
describe('native packet source fixture report and refusal contracts',()=>{
 it('recognizes only the exact SQLSTATE and optional source failure marker',()=>{
  expect(externalPacketNativeFailure({code:'42501'},'42501')).toBe(true)
  expect(externalPacketNativeFailure({cause:{code:'22012',message:'PACKET_NATIVE_AUDIT_FAULT'}},'22012','PACKET_NATIVE_AUDIT_FAULT')).toBe(true)
  expect(externalPacketNativeFailure({code:'23514',message:'PACKET_NATIVE_AUDIT_FAULT'},'22012','PACKET_NATIVE_AUDIT_FAULT')).toBe(false)
  expect(externalPacketNativeFailure({code:'22012',message:'unrelated fault'},'22012','PACKET_NATIVE_AUDIT_FAULT')).toBe(false)
 })
 for(const table of EXTERNAL_PACKET_RUNTIME_TABLES)it(`${table}: requires every declared formal-phase and context-boundary observation exactly once`,()=>{
  const report:ColumnTableReport={table,status:'PASS',cases:externalPacketRuntimeRequiredCases(table)}
  expect(new Set(report.cases).size).toBe(report.cases.length)
  expect(externalPacketRuntimeReportComplete(report)).toBe(true)
  expect(externalPacketRuntimeReportComplete({...report,cases:report.cases.slice(1)})).toBe(false)
  expect(externalPacketRuntimeReportComplete({...report,cases:[...report.cases,report.cases[0]]})).toBe(false)
  expect(externalPacketRuntimeReportComplete({...report,cases:report.cases.map((x,i)=>i===0?'fabricated:observation':x)})).toBe(false)
 })
 it('cannot promote failed or unknown reports through case counts',()=>{
  const table=EXTERNAL_PACKET_RUNTIME_TABLES[0],cases=externalPacketRuntimeRequiredCases(table)
  expect(externalPacketRuntimeReportComplete({table,status:'FAIL',cases})).toBe(false)
  expect(externalPacketRuntimeReportComplete({table,status:'PASS',cases,failure:'actual failure'})).toBe(false)
  expect(externalPacketRuntimeReportComplete({table:'unowned',status:'PASS',cases})).toBe(false)
 })
 it('retains each class missing-bearer, foreign-org, row-security and escalation boundaries',()=>{
  const cases=externalPacketRuntimeRequiredCases('ue_external_packet_events')
  for(const actor of ['MEMBER','ORG_ADMIN','PLATFORM_ADMIN'])for(const check of ['MISSING_USER_READ_DENIED','MISSING_ORG_READ_DENIED','MISSING_BEARER_READ_DENIED','FOREIGN_ORG_CONTEXT_READ_DENIED','ROW_SECURITY_BYPASS_DENIED','RUNTIME_SYSTEM_ESCALATION_DENIED','DENIED_HISTORY_UNCHANGED'])expect(cases).toContain(`${actor}:${check}`)
 })
})
