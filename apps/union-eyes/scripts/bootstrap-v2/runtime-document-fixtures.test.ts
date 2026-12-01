/** Pure acceptance-boundary controls only; genuine PG16 service/role fixture execution is separately required. */
import {describe,it,expect} from 'vitest'
import {DOCUMENT_RUNTIME_TABLES,documentNativeRefusal,documentNativeReportComplete,documentSystemReportComplete} from './runtime-document-fixtures'
const cases=(table:string)=>[...['PHASE:PRIMARY_BEFORE_FORMALIZATION','SOURCE_SERVICE_GRAPH','BIDIRECTIONAL_TENANT_READ','INVALID_PARENT_OR_HASH_REFUSED','AUDIT_FAILURE_ROLLBACK'].map(name=>`${table}:${name}`),...['MEMBER','ORG_ADMIN','PLATFORM_ADMIN'].flatMap(actor=>['LIVE_SOURCE_CLASS_VERIFIED','OWN_READ_ALLOWED_FOREIGN_READ_DENIED','MISSING_USER_ORGANIZATION_AND_BEARER_READ_DENIED','FOREIGN_ORG_CONTEXT_READ_DENIED','ROW_SECURITY_BYPASS_DENIED','RUNTIME_SYSTEM_ESCALATION_DENIED','OWN_SOURCE_SERVICE_GRAPH_ROLLED_BACK','FIXTURE_MUTATIONS_ROLLED_BACK'].map(name=>`${actor}:${name}`))]
describe('source-specific document native refusal oracle',()=>{
 it('recognizes real42501 including a source-driver cause without treating it as a write success',()=>{expect(documentNativeRefusal('document_links',{code:'42501'})).toBe(true);expect(documentNativeRefusal('document_versions',{cause:{code:'42501'}})).toBe(true)})
 it('recognizes only the exact23514 parent marker for its two source-owned trigger targets',()=>{for(const table of ['document_links','document_versions'])expect(documentNativeRefusal(table,{code:'23514',message:'DOCUMENT_SOURCE_TENANT_PARENT_REQUIRED'})).toBe(true)})
 it('refuses unrelated CHECK unique parent marker code and table variants',()=>{for(const value of [{code:'23514',message:'some CHECK failed'},{code:'23505',message:'DOCUMENT_SOURCE_TENANT_PARENT_REQUIRED'},{code:'23000',message:'DOCUMENT_SOURCE_TENANT_PARENT_REQUIRED'},{code:'23514',message:'DOCUMENT_SOURCE_TENANT_PARENT_REQUIRED suffix'}])expect(documentNativeRefusal('document_links',value)).toBe(false);expect(documentNativeRefusal('document_intakes',{code:'23514',message:'DOCUMENT_SOURCE_TENANT_PARENT_REQUIRED'})).toBe(false)})
 it('does not combine an outer SQLSTATE with an unrelated inner message or loop forever',()=>{expect(documentNativeRefusal('document_links',{code:'23514',message:'different',cause:{message:'DOCUMENT_SOURCE_TENANT_PARENT_REQUIRED'}})).toBe(false);const loop:{cause?:unknown}={};loop.cause=loop;expect(documentNativeRefusal('document_links',loop)).toBe(false)})
})
describe('document native component report denominator',()=>{
 it('admits each exact declared report only with all source and real actor-context cases',()=>{for(const table of DOCUMENT_RUNTIME_TABLES)expect(documentNativeReportComplete({table,status:'PASS',cases:cases(table)})).toBe(true)})
 it('refuses missing duplicated and unknown cases without lowering its denominator',()=>{for(const table of DOCUMENT_RUNTIME_TABLES){const complete=cases(table);for(const list of [complete.slice(1),[...complete,complete[0]],[...complete,'unknown']])expect(documentNativeReportComplete({table,status:'PASS',cases:list})).toBe(false)}})
 it('refuses failure status and a failure field hidden on a PASS report',()=>{expect(documentNativeReportComplete({table:'document_links',status:'FAIL',cases:cases('document_links')})).toBe(false);expect(documentNativeReportComplete({table:'document_links',status:'PASS',cases:cases('document_links'),failure:'not qualified'})).toBe(false)})
 it('refuses generic actor tags without observed document source graph and audit rollback',()=>{expect(documentNativeReportComplete({table:'document_links',status:'PASS',cases:['MEMBER:FIXTURE_MUTATIONS_ROLLED_BACK','ORG_ADMIN:FIXTURE_MUTATIONS_ROLLED_BACK','PLATFORM_ADMIN:FIXTURE_MUTATIONS_ROLLED_BACK']})).toBe(false)})
})

const systemCases=()=>[
 'document_intakes:PHASE:PRIMARY_BEFORE_FORMALIZATION',
 'SYSTEM:ACTUAL_REAPER_COUPLED_FIELDS_AUDIT_AND_SAME_OWNED_TX_ROLLED_BACK',
 'SYSTEM:REAL_REAPER_AUDIT_FAILURE_ROLLS_BACK_STATUS_DATE_AND_AUDIT',
 'SYSTEM:UNDECLARED_INSERT_DENIED','SYSTEM:UNDECLARED_DELETE_DENIED',
 'SYSTEM:IDENTITY_MUTATION_SOURCE_GUARD_DENIED',
]
describe('document SYSTEM exact six-observation closure',()=>{
 it('admits only the complete declared intake reaper and denial protocol',()=>{
  expect(documentSystemReportComplete({table:'document_intakes',status:'PASS',cases:systemCases()})).toBe(true)
 })
 it('refuses each missing observation and an unknown replacement at the same count',()=>{
  const cases=systemCases()
  for(let i=0;i<cases.length;i++){
   expect(documentSystemReportComplete({table:'document_intakes',status:'PASS',cases:cases.filter((_,j)=>i!==j)})).toBe(false)
   expect(documentSystemReportComplete({table:'document_intakes',status:'PASS',cases:cases.map((x,j)=>i===j?'SYSTEM:UNOBSERVED':x)})).toBe(false)
  }
 })
 it('refuses duplicates even when they replace a required observation at the original denominator',()=>{
  const cases=systemCases()
  expect(documentSystemReportComplete({table:'document_intakes',status:'PASS',cases:[...cases,cases[0]]})).toBe(false)
  expect(documentSystemReportComplete({table:'document_intakes',status:'PASS',cases:cases.map((x,i)=>i===0?cases[1]:x)})).toBe(false)
 })
 it('refuses a failed observation status hidden failure or wrong table',()=>{
  const cases=systemCases()
  expect(documentSystemReportComplete({table:'document_intakes',status:'FAIL',cases})).toBe(false)
  expect(documentSystemReportComplete({table:'document_intakes',status:'PASS',cases,failure:'actual failure'})).toBe(false)
  expect(documentSystemReportComplete({table:'document_intakes',status:'PASS',cases,failedProof:'unreached reaper'})).toBe(false)
  expect(documentSystemReportComplete({table:'document_intakes',status:'PASS',cases:cases.map((x,i)=>i===1?x+':FAIL':x)})).toBe(false)
  expect(documentSystemReportComplete({table:'document_versions',status:'PASS',cases})).toBe(false)
 })
})
