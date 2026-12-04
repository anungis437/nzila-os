import { describe,expect,it } from 'vitest'
import type {ColumnTableReport} from './runtime-column-security'
import { deadlineFixtureRefusal,deadlineNativeReportComplete,deadlineSystemReportComplete,deadlineAuditObservationsComplete } from './runtime-deadline-fixtures'

describe('native deadline fixture exact refusal attribution',()=>{
  it('credits only the exact declared source guard code and message, including a real nested driver cause',()=>{
    const refusal={code:'23514',message:'CASE_DEADLINE_DATE_DECISION_REQUIRED'}
    expect(deadlineFixtureRefusal(refusal,'23514','CASE_DEADLINE_DATE_DECISION_REQUIRED')).toBe(true)
    expect(deadlineFixtureRefusal(new Error('query failed',{cause:refusal}),'23514','CASE_DEADLINE_DATE_DECISION_REQUIRED')).toBe(true)
  })
  it('does not turn a check refusal from another guard into the expected date-decision refusal',()=>{
    expect(deadlineFixtureRefusal({code:'23514',message:'CASE_DEADLINE_PARENT_IMMUTABLE'},'23514','CASE_DEADLINE_DATE_DECISION_REQUIRED')).toBe(false)
    expect(deadlineFixtureRefusal({code:'23514',message:'CASE_DEADLINE_DATE_DECISION_REQUIRED extra'},'23514','CASE_DEADLINE_DATE_DECISION_REQUIRED')).toBe(false)
  })
  it('does not credit a matching text with the wrong SQLSTATE or a setup/connection failure',()=>{
    for(const code of ['42501','23503','42703','08006'])
      expect(deadlineFixtureRefusal({code,message:'CASE_DEADLINE_DATE_DECISION_REQUIRED'},'23514','CASE_DEADLINE_DATE_DECISION_REQUIRED')).toBe(false)
    for(const error of [null,undefined,{},new Error('CASE_DEADLINE_DATE_DECISION_REQUIRED')])
      expect(deadlineFixtureRefusal(error,'23514','CASE_DEADLINE_DATE_DECISION_REQUIRED')).toBe(false)
  })
  it('keeps an ACL refusal separate from a source guard check rather than accepting arbitrary database errors',()=>{
    expect(deadlineFixtureRefusal({code:'42501',message:'permission denied'},'42501')).toBe(true)
    for(const code of ['23514','23503','08006'])expect(deadlineFixtureRefusal({code},'42501')).toBe(false)
  })
})

// Deliberately fabricated protocol examples below test only structural rejection. No
// example is a native proof, admitted source, authenticated actor or provider receipt.
function example(table:string):ColumnTableReport {
  const cases=[`${table}:SOURCE_PHASE:${table==='grievance_deadlines'?'FORMAL_AFTER_GENUINE_ESCALATION':'PRIMARY_BEFORE_FORMALIZATION'}`,
    `${table}:OWN_SOURCE_COMMAND_ROWS_VERIFIED`,`${table}:ORIGINAL_SOURCE_AND_AUDIT_ROWS_PRESERVED`]
  if(['claim_deadlines','grievance_deadlines'].includes(table))cases.push(`${table}:BOTH_FRESH_SOURCE_COMMAND_COMPLETIONS_AND_COUPLED_AUDIT_ROLLED_BACK`)
  for(const actor of ['MEMBER','ORG_ADMIN','PLATFORM_ADMIN'])for(const party of ['ORG_A','ORG_B']) {
    const prefix=`${table}:${actor}:${party}:`
    cases.push(...(table==='deadline_reminder_executions'
      ?['SOURCE_DENIES_RUNTIME_READ_AND_ALL_INVALID_CONTEXTS']
      :['OWN_READ_AND_FOREIGN_ISOLATION_VERIFIED','ALL_MISSING_AND_FOREIGN_CONTEXTS_DENIED','ROW_SECURITY_OFF_BYPASS_DENIED_42501']).map(name=>prefix+name))
    cases.push(prefix+'SYSTEM_AND_OWNER_ROLE_ESCALATION_DENIED_42501',prefix+'EXACT_RAW_BYPASS_REFUSED_WITHOUT_RESIDUE')
    if(['claim_deadlines','grievance_deadlines'].includes(table))cases.push(prefix+'ACTUAL_FOREIGN_PARENT_SUBSTITUTION_REFUSED_23514')
    if(table==='claim_deadlines')cases.push(prefix+'ACTUAL_FOREIGN_ORGANIZATION_SUBSTITUTION_REFUSED_23514')
  }
  return {table,status:'PASS',cases}
}
const runtimeTables=['claim_deadlines','grievance_deadlines','deadline_reassignment_convergence','deadline_reminders','deadline_reminder_executions']
describe('native deadline report protocol structural controls; not runtime evidence',()=>{
  it('recognizes the declared five table protocols and rejects every individually absent observation',()=>{
    for(const table of runtimeTables){const report=example(table);expect(deadlineNativeReportComplete(report)).toBe(true)
      for(let index=0;index<report.cases.length;index++)expect(deadlineNativeReportComplete({...report,cases:report.cases.filter((_value,at)=>at!==index)})).toBe(false)}
  })
  it('rejects duplicated and unknown observations, unknown tables and unsupported phases',()=>{
    for(const table of runtimeTables){const report=example(table)
      expect(deadlineNativeReportComplete({...report,cases:[...report.cases,report.cases[0]]})).toBe(false)
      expect(deadlineNativeReportComplete({...report,cases:[...report.cases,table+':UNOBSERVED_PROVIDER_SUCCESS']})).toBe(false)
      expect(deadlineNativeReportComplete({...report,table:'unregistered_deadline_table'})).toBe(false)
      expect(deadlineNativeReportComplete({...report,cases:report.cases.map(value=>value.replace('PRIMARY_BEFORE_FORMALIZATION','FINAL_UNCHANGING_AUTHORITY').replace('FORMAL_AFTER_GENUINE_ESCALATION','FINAL_UNCHANGING_AUTHORITY'))})).toBe(false)}
  })
  it('rejects FAIL or any explicit failure field, including an undefined failed-proof field',()=>{
    const report=example('claim_deadlines')
    expect(deadlineNativeReportComplete({...report,status:'FAIL'})).toBe(false)
    expect(deadlineNativeReportComplete({...report,failure:'blocked'})).toBe(false)
    expect(deadlineNativeReportComplete({...report,failedProof:undefined})).toBe(false)
  })
  it('cannot substitute a different SQLSTATE or omit a required actor/party lane or real command audit witness',()=>{
    const report=example('claim_deadlines')
    for(const token of ['MEMBER:ORG_A:','ORG_ADMIN:ORG_B:','PLATFORM_ADMIN:ORG_A:','BOTH_FRESH_SOURCE_COMMAND_COMPLETIONS_AND_COUPLED_AUDIT_ROLLED_BACK'])
      expect(deadlineNativeReportComplete({...report,cases:report.cases.filter(value=>!value.includes(token))})).toBe(false)
    expect(deadlineNativeReportComplete({...report,cases:report.cases.map(value=>value.replace('REFUSED_23514','REFUSED_42501'))})).toBe(false)
  })
  it('keeps source-denied execution reads distinct from ordinary tenant-readable reminder rows',()=>{
    const report=example('deadline_reminder_executions')
    expect(deadlineNativeReportComplete({...report,cases:report.cases.map(value=>value.replace('SOURCE_DENIES_RUNTIME_READ_AND_ALL_INVALID_CONTEXTS','OWN_READ_AND_FOREIGN_ISOLATION_VERIFIED'))})).toBe(false)
    expect(deadlineNativeReportComplete({...report,table:'deadline_reminders'})).toBe(false)
  })
  it('requires every exact SYSTEM source-call, rollback, non-delivery and escalation observation and no others',()=>{
    const cases=['SOURCE_PHASE:FORMAL_SYSTEM_COMPONENT_AFTER_GENUINE_ESCALATION','SOURCE_UNAUTHORIZED_SYSTEM_OPERATIONS_DENIED_42501',
      'GENUINE_NOINHERIT_SYSTEM_ROLE_NO_SUPERUSER_NO_BYPASSRLS','ACTUAL_SOURCE_CALLER_COUPLED_FIELDS_AND_AUDIT',
      'ACTUAL_AUDIT_INSERT_OBSERVED_WITHOUT_SYSTEM_READ',
      'SYSTEM_MUTATIONS_ROLLED_BACK_WITH_EXACT_ROW_SNAPSHOT','NO_PROVIDER_SUCCESS_OR_DELIVERY_CLAIM','ORDINARY_LOGIN_CANNOT_ESCALATE_TO_SYSTEM_OR_OWNER']
    for(const table of ['deadline_reassignment_convergence','deadline_reminders','deadline_reminder_executions']){
      const report:ColumnTableReport={table,status:'PASS',cases};expect(deadlineSystemReportComplete(report)).toBe(true)
      for(const item of cases)expect(deadlineSystemReportComplete({...report,cases:cases.filter(value=>value!==item)})).toBe(false)
      expect(deadlineSystemReportComplete({...report,cases:[...cases,cases[0]]})).toBe(false)
      expect(deadlineSystemReportComplete({...report,failure:'blocked'})).toBe(false)
      expect(deadlineSystemReportComplete({...report,status:'FAIL'})).toBe(false)
    }
    expect(deadlineSystemReportComplete({table:'claim_deadlines',status:'PASS',cases})).toBe(false)
  })
})

// Metadata parsing controls only: native insertion/transaction/rollback evidence is produced separately.
describe('deadline owned audit INSERT observation boundary',()=>{
  const expected={organizationId:'00000000-0000-4000-8000-000000000001',sourceDeadlineId:'00000000-0000-4000-8000-000000000002',eventType:'reminder.dead_lettered',transactionId:'12345'}
  const event={id:'00000000-0000-4000-8000-000000000003',...expected}
  it('requires a nonempty actual-shaped event set before crediting an audit append',()=>{
    expect(deadlineAuditObservationsComplete([event],expected)).toBe(true)
    for(const value of [null,{},[],[null],[{...event,id:'invalid'}]])
      expect(deadlineAuditObservationsComplete(value,expected)).toBe(false)
  })
  it('refuses foreign organization, deadline or event metadata',()=>{
    for(const patch of [{organizationId:'00000000-0000-4000-8000-000000000004'},
      {sourceDeadlineId:'00000000-0000-4000-8000-000000000004'},{eventType:'reminder.sent'}])
      expect(deadlineAuditObservationsComplete([{...event,...patch}],expected)).toBe(false)
  })
  it('refuses another transaction and unexpected metadata fields',()=>{
    expect(deadlineAuditObservationsComplete([{...event,transactionId:'12346'}],expected)).toBe(false)
    expect(deadlineAuditObservationsComplete([{...event,authority:'invented'}],expected)).toBe(false)
    const {transactionId:omitted,...missing}=event
    expect(omitted).toBe('12345')
    expect(deadlineAuditObservationsComplete([missing],expected)).toBe(false)
  })
  it('refuses duplicate audit identities while allowing distinct matching events',()=>{
    expect(deadlineAuditObservationsComplete([event,event],expected)).toBe(false)
    expect(deadlineAuditObservationsComplete([event,{...event,id:'00000000-0000-4000-8000-000000000004'}],expected)).toBe(true)
  })
})
