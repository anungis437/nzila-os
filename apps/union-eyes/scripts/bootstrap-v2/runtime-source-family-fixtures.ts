/** Chronological source-command components. Every returned row keeps its original matrix identity. */
import assert from 'node:assert/strict'
import type { WorkflowRuntimeInput } from './runtime-workflow-fixtures'
import type { ColumnTableReport } from './runtime-column-security'
import type { SystemMutationContract } from './system-mutation-contracts'
import { failureSummary, SYNTHETIC_CORRESPONDENCE_KEY } from './runtime-guarded-case-fixtures'
import { MEMBER_RUNTIME_TABLES, prepareMemberRuntimeFixtures, memberRuntimeReportComplete } from './runtime-member-fixtures'
import { OPERATIONAL_RUNTIME_TABLES, prepareOperationalRuntimeFixtures, operationalRuntimeReportComplete } from './runtime-operational-fixtures'
import { SENSITIVE_RUNTIME_TABLES, prepareSensitiveRuntimeFixtures, sensitiveRuntimeReportComplete } from './runtime-sensitive-fixtures'
import { PROCEDURE_RUNTIME_TABLES, prepareProcedureRuntimeFixtures, procedureRuntimeReportComplete } from './runtime-procedure-fixtures'
import { DOCUMENT_RUNTIME_TABLES, prepareDocumentRuntimeFixtures, documentNativeReportComplete, documentSystemReportComplete } from './runtime-document-fixtures'
import { DEADLINE_RUNTIME_TABLES, prepareDeadlineRuntimeFixtures, deadlineNativeReportComplete, deadlineSystemReportComplete } from './runtime-deadline-fixtures'
import { EXTERNAL_PACKET_RUNTIME_TABLES, prepareExternalPacketRuntimeFixtures, externalPacketRuntimeReportComplete } from './runtime-external-packet-fixtures'
import { ARBITRATION_RUNTIME_TABLES, prepareArbitrationRuntimeFixtures, arbitrationRuntimeReportComplete } from './runtime-arbitration-fixtures'

export const SOURCE_FAMILY_RUNTIME_TABLES = [...MEMBER_RUNTIME_TABLES,...OPERATIONAL_RUNTIME_TABLES,
  ...SENSITIVE_RUNTIME_TABLES,...PROCEDURE_RUNTIME_TABLES,...DOCUMENT_RUNTIME_TABLES,
  ...DEADLINE_RUNTIME_TABLES,...EXTERNAL_PACKET_RUNTIME_TABLES,...ARBITRATION_RUNTIME_TABLES] as const
export const SOURCE_FAMILY_SYSTEM_TABLES = ['document_intakes','deadline_reminders',
  'deadline_reminder_executions','deadline_reassignment_convergence'] as const
export const isSourceFamilyRuntimeTable = (table:string) => SOURCE_FAMILY_RUNTIME_TABLES.some(value=>value===table)
export const isSourceFamilySystemTable = (table:string) => SOURCE_FAMILY_SYSTEM_TABLES.some(value=>value===table)
export function sourceFamilyRuntimeReportComplete(report:ColumnTableReport):boolean {
  if(Object.hasOwn(report,'failure')||Object.hasOwn(report,'failedProof'))return false
  return [memberRuntimeReportComplete,operationalRuntimeReportComplete,sensitiveRuntimeReportComplete,
    procedureRuntimeReportComplete,documentNativeReportComplete,deadlineNativeReportComplete,
    externalPacketRuntimeReportComplete,arbitrationRuntimeReportComplete].some(complete=>complete(report))
}

export function sourceFamilySystemReportComplete(report:ColumnTableReport):boolean {
  return documentSystemReportComplete(report)||deadlineSystemReportComplete(report)
}

type Rows = Partial<Record<string,[Record<string,unknown>,Record<string,unknown>]>>
export interface SourceFamilyRuntimeQualification {
  reports:ReadonlyMap<string,ColumnTableReport>
  systemReports:ReadonlyMap<string,ColumnTableReport>
  seedRows:Rows
  provenance:Record<string,unknown>
  end():Promise<void>
}

/** Preparation uses real profile/session factories supplied by the existing owned native harness. */
export async function prepareSourceFamilyRuntimeFixtures(input:WorkflowRuntimeInput,
  systemContracts?:readonly SystemMutationContract[]):Promise<SourceFamilyRuntimeQualification> {
  assert.equal(new Set(SOURCE_FAMILY_RUNTIME_TABLES).size,SOURCE_FAMILY_RUNTIME_TABLES.length,
    'SOURCE_FAMILY_DUPLICATE_TABLE_FORBIDDEN')
  const reports=new Map<string,ColumnTableReport>(),systemReports=new Map<string,ColumnTableReport>()
  const provenance:Record<string,unknown>={qualification:'CHRONOLOGICAL_NATIVE_COMPONENTS_NOT_A_SINGLE_FINAL_AUTHORIZATION_STATE'}
  const seedRows:Rows={},disposers:(()=>Promise<void>)[]=[]
  let ended=false,stage='PRIMARY_PREPARATION'
  const observe=()=>{
    const snapshot=(values:ReadonlyMap<string,ColumnTableReport>)=>[...values.values()].map(report=>({
      table:report.table,status:report.status,cases:[...report.cases],
      ...(typeof report.failure==='string'?{failure:report.failure}:{}),
    }))
    provenance.lastStage=stage
    provenance.observedRuntimeReports=snapshot(reports)
    provenance.observedSystemReports=snapshot(systemReports)
  }
  const end=async()=>{
    if(ended)return;ended=true
    const results=await Promise.allSettled(disposers.reverse().map(dispose=>dispose()))
    const failures=results.flatMap(result=>result.status==='rejected'?[result.reason]:[])
    if(failures.length)throw new AggregateError(failures,'Source fixture connection cleanup failed')
  }
  const own=<T extends {end():Promise<void>}>(value:T):T=>{disposers.push(()=>value.end());return value}
  const merge=(rows:Rows)=>{
    for(const [table,pair]of Object.entries(rows)){
      assert(pair,'SOURCE_FAMILY_COMMAND_ROW_PAIR_REQUIRED')
      assert(!seedRows[table],'SOURCE_FAMILY_SEED_REPLACEMENT_FORBIDDEN')
      seedRows[table]=pair
    }
  }
  const record=async(table:string,operation:()=>Promise<ColumnTableReport>)=>{
    assert(!reports.has(table),'SOURCE_FAMILY_REPEAT_QUALIFICATION_FORBIDDEN')
    stage=`RUNTIME:${table}`
    const report=await operation();assert.equal(report.table,table,'SOURCE_FAMILY_REPORT_IDENTITY_CHANGED')
    if(report.status==='PASS')assert(sourceFamilyRuntimeReportComplete(report),'SOURCE_FAMILY_INCOMPLETE_POSITIVE_REPORT')
    reports.set(table,report)
  }
  const system=async(table:string,operation:(contract:SystemMutationContract)=>Promise<ColumnTableReport>)=>{
    if(!systemContracts)return
    const contract=systemContracts.find(value=>value.table===table)
    assert(contract,'SOURCE_FAMILY_SYSTEM_CALLER_CONTRACT_REQUIRED')
    assert(!systemReports.has(table),'SOURCE_FAMILY_REPEAT_SYSTEM_QUALIFICATION_FORBIDDEN')
    stage=`SYSTEM:${table}`
    const report=await operation(contract);assert.equal(report.table,table)
    if(report.status==='PASS')assert(sourceFamilySystemReportComplete(report),'SOURCE_FAMILY_INCOMPLETE_SYSTEM_REPORT')
    systemReports.set(table,report)
  }
  const priorEvidenceKey=process.env.EVIDENCE_SEAL_KEY
  process.env.EVIDENCE_SEAL_KEY=SYNTHETIC_CORRESPONDENCE_KEY
  try {
    const member=own(await prepareMemberRuntimeFixtures(input))
    const operational=own(await prepareOperationalRuntimeFixtures(input))
    const sensitive=own(await prepareSensitiveRuntimeFixtures(input))
    const procedure=own(await prepareProcedureRuntimeFixtures(input))
    const documents=own(await prepareDocumentRuntimeFixtures(input))
    // Deadline preparation creates genuine primary dates and scheduler/worker history before archival.
    stage='PRIMARY_DEADLINE_PREPARATION'
    const deadlines=own(await prepareDeadlineRuntimeFixtures(input))
    for(const table of MEMBER_RUNTIME_TABLES)await record(table,()=>member.qualifyTable(table))
    for(const table of OPERATIONAL_RUNTIME_TABLES)await record(table,()=>operational.qualifyTable(table))
    for(const table of SENSITIVE_RUNTIME_TABLES)await record(table,()=>sensitive.qualifyTable(table))
    for(const table of DOCUMENT_RUNTIME_TABLES)await record(table,()=>documents.qualifyTable(table))
    for(const table of PROCEDURE_RUNTIME_TABLES)if(table.startsWith('grievance_procedur'))
      await record(table,()=>procedure.qualifyTable(table))
    for(const table of DEADLINE_RUNTIME_TABLES)if(table!=='grievance_deadlines')
      await record(table,()=>deadlines.qualifyTable(table))
    await system('document_intakes',contract=>documents.qualifySystemTable('document_intakes',contract))
    // A failed primary observation cannot authorize advancing its source case into a different phase.
    assert([...reports.values(),...systemReports.values()].every(report=>report.status==='PASS'),
      'SOURCE_FAMILY_PRIMARY_PHASE_NOT_QUALIFIED')
    stage='ORIGINAL_PRIMARY_FORMAL_ESCALATION'
    await procedure.formalize()
    for(const table of PROCEDURE_RUNTIME_TABLES)if(!reports.has(table))
      await record(table,()=>procedure.qualifyTable(table))
    await record('grievance_deadlines',()=>deadlines.qualifyTable('grievance_deadlines'))
    stage='EXTERNAL_PACKET_PREPARATION'
    const packets=own(await prepareExternalPacketRuntimeFixtures(input,procedure.sourceForCase))
    for(const table of EXTERNAL_PACKET_RUNTIME_TABLES)await record(table,()=>packets.qualifyTable(table))
    stage='ARBITRATION_PREPARATION'
    const arbitration=own(await prepareArbitrationRuntimeFixtures(input,procedure.sourceForCase))
    for(const table of ARBITRATION_RUNTIME_TABLES)await record(table,()=>arbitration.qualifyTable(table))
    for(const table of SOURCE_FAMILY_SYSTEM_TABLES)if(table!=='document_intakes')
      await system(table,contract=>deadlines.qualifySystemTable(table,contract))
    for(const value of [member,operational,sensitive,procedure,documents,deadlines,packets,arbitration])merge(value.seedRows)
    provenance.procedureCommands=procedure.provenance()
    const formal=new Set<string>(['grievances','grievance_group_participants','grievance_representation_records',
      'grievance_deadlines',...EXTERNAL_PACKET_RUNTIME_TABLES,...ARBITRATION_RUNTIME_TABLES])
    const fields=['id','incident_id','organization_id','source_organization_id','destination_organization_id',
      'claim_id','grievance_id','document_id','version_id','member_user_id','operation_id']
    provenance.observedRowPairs=Object.entries(seedRows).map(([table,pair])=>({table,
      phase:formal.has(table)?'FORMAL_AFTER_ORIGINAL_ESCALATION':'PRIMARY_BEFORE_ORIGINAL_ESCALATION',
      rows:pair?.map(row=>Object.fromEntries(fields.filter(field=>field in row).map(field=>[field,row[field]])))}))
    assert.equal(reports.size,SOURCE_FAMILY_RUNTIME_TABLES.length,'SOURCE_FAMILY_DENOMINATOR_CHANGED')
    observe()
    return{reports,systemReports,seedRows,provenance,end}
  } catch(error) {
    observe()
    // Preserve every actual observation already made; unexecuted rows remain explicit failures.
    const failure=`${stage}:${failureSummary(error,['SOURCE_FAMILY_PRIMARY_PHASE_NOT_QUALIFIED'])}`
    for(const table of SOURCE_FAMILY_RUNTIME_TABLES)if(!reports.has(table))
      reports.set(table,{table,status:'FAIL',cases:[],failure})
    if(systemContracts)for(const table of SOURCE_FAMILY_SYSTEM_TABLES)if(!systemReports.has(table))
      systemReports.set(table,{table,status:'FAIL',cases:[],failure})
    try{await end()}catch(cleanup){throw new AggregateError([error,cleanup],'Source fixture preparation and cleanup failed',{cause:error})}
    return{reports,systemReports,seedRows,provenance,end}
  } finally {
    if(priorEvidenceKey===undefined)delete process.env.EVIDENCE_SEAL_KEY
    else process.env.EVIDENCE_SEAL_KEY=priorEvidenceKey
  }
}
