import { describe,it,expect } from 'vitest'
import { arbitrationFixtureRefusal,arbitrationRuntimeReportComplete } from './runtime-arbitration-fixtures'
import type { ColumnTableReport } from './runtime-column-security'
// Protocol-only examples. They do not qualify native rows or impersonate source authorities.
const report=():ColumnTableReport=>({table:'arbitrations',status:'PASS',cases:[
  'FORMAL_AFTER_ORIGINAL_ESCALATION_VERIFIED','SYNTHETIC_ADOPTED_POLICY_AND_ACCEPTED_SOURCE_MANDATES_VERIFIED',
  'MISSING_FINDING_APPROVAL_AND_REPRESENTATION_DENIED_WITHOUT_WRITES',
  'REAL_ORDERED_DECISIONS_AND_ORIGINAL_ARBITRATION_CREATE_AUDIT_VERIFIED','SOURCE_CREATED_SAME_ORGANIZATION_PARENT_ROWS_VERIFIED',
  'BOTH_CURRENT_CASEHOLDER_UNAUDITED_UPDATES_DENIED_23514','BOTH_AUTHORIZED_ORIGINAL_PATCH_AND_AUDIT_ROLLED_BACK','ALL_ORIGINAL_HISTORY_BYTES_PRESERVED',
  ...['MEMBER','ORG_ADMIN','PLATFORM_ADMIN'].flatMap(actor=>['ORG_A','ORG_B'].flatMap(party=>[
    `${actor}:${party}:LIVE_TENANT_READ_AND_FOREIGN_ISOLATION_VERIFIED`,`${actor}:${party}:MISSING_AND_FORGED_CONTEXT_DENIED`,
    `${actor}:${party}:ROW_SECURITY_AND_OWNER_SYSTEM_BYPASS_DENIED`,
    `${actor}:${party}:FOREIGN_PARENT_SUBSTITUTION_DENIED_BY_RLS_42501`,`${actor}:${party}:SAME_ORGANIZATION_PARENT_SUBSTITUTION_DENIED_23514`,
  ])),
].map(value=>`arbitrations:${value}`)})
describe('arbitration native report protocol (not native evidence)',()=>{
  it('requires the complete explicit source/actor/parent/audit observation set',()=>expect(arbitrationRuntimeReportComplete(report())).toBe(true))
  it('refuses missing accepted-source or rollback observations',()=>{
    for(const key of ['SYNTHETIC_ADOPTED_POLICY_AND_ACCEPTED_SOURCE_MANDATES_VERIFIED','SOURCE_CREATED_SAME_ORGANIZATION_PARENT_ROWS_VERIFIED','BOTH_AUTHORIZED_ORIGINAL_PATCH_AND_AUDIT_ROLLED_BACK']){
      const value=report();value.cases=value.cases.filter(item=>item!==`arbitrations:${key}`);expect(arbitrationRuntimeReportComplete(value)).toBe(false)
    }
  })
  it('requires both foreign-tenant RLS and same-organization immutable-parent witnesses for every actor and party',()=>{
    for(const key of report().cases.filter(item=>item.includes('PARENT_SUBSTITUTION'))){const value=report();value.cases=value.cases.filter(item=>item!==key);expect(arbitrationRuntimeReportComplete(value)).toBe(false)}
    const obsolete=report();obsolete.cases=obsolete.cases.map(item=>item.replace('FOREIGN_PARENT_SUBSTITUTION_DENIED_BY_RLS_42501','FOREIGN_PARENT_SUBSTITUTION_DENIED_23514'));expect(arbitrationRuntimeReportComplete(obsolete)).toBe(false)
  })
  it('refuses duplicate, extra and substituted evidence markers',()=>{
    const value=report();value.cases[0]=value.cases[1];expect(arbitrationRuntimeReportComplete(value)).toBe(false)
    const extra=report();extra.cases.push('arbitrations:UNOBSERVED');expect(arbitrationRuntimeReportComplete(extra)).toBe(false)
    const changed=report();changed.cases[0]='arbitrations:SETTLED_STATUS_BYPASS';expect(arbitrationRuntimeReportComplete(changed)).toBe(false)
  })
  it('refuses FAIL or a different table even with every marker',()=>{
    expect(arbitrationRuntimeReportComplete({...report(),status:'FAIL'})).toBe(false)
    expect(arbitrationRuntimeReportComplete({...report(),table:'grievances'})).toBe(false)
  })
})
describe('arbitration exact native guard refusal classifier',()=>{
  it('accepts only the exact SQLSTATE and parent marker including a real cause wrapper',()=>{
    const error={code:'23514',message:'CASE_DECISION_ARBITRATION_PARENT_IMMUTABLE'}
    expect(arbitrationFixtureRefusal(error,'23514',error.message)).toBe(true)
    expect(arbitrationFixtureRefusal({cause:error},'23514',error.message)).toBe(true)
  })
  it('refuses unrelated checks, permission denial and message substrings',()=>{
    for(const error of [{code:'42501',message:'CASE_DECISION_ARBITRATION_PARENT_IMMUTABLE'},{code:'23514',message:'UNRELATED_CHECK'},
      {code:'23514',message:'prefix CASE_DECISION_ARBITRATION_PARENT_IMMUTABLE suffix'},null])
      expect(arbitrationFixtureRefusal(error,'23514','CASE_DECISION_ARBITRATION_PARENT_IMMUTABLE')).toBe(false)
  })
})
