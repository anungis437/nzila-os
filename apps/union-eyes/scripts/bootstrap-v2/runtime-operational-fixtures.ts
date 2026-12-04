/** Controlled in-app mechanics only; no monitor detection, provider delivery or clinical/legal decision. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { runControlledInAppAlertTest } from '../../services/observability/realtime-alerting-service'
import { createOperationalIncident } from '../../lib/operations/incident-control'
import { getCaseActor } from '../../lib/cases/case-authorization'
import type { WorkflowRuntimeInput } from './runtime-workflow-fixtures'
import type { ColumnTableReport } from './runtime-column-security'
import type { SqlExecutor } from '../../lib/authority/store/executor'
import {
  openGuardedSessionHarness, readFixtureHistory, assertFixtureHistory, exactDenied, failureSummary,
  GUARDED_CASE_ACTOR_CLASSES, GUARDED_CASE_PARTIES,
} from './runtime-guarded-case-fixtures'

export const OPERATIONAL_RUNTIME_TABLES = ['alert_rules','alert_executions','ue_operational_incidents'] as const
export type OperationalRuntimeTable = (typeof OPERATIONAL_RUNTIME_TABLES)[number]
type Row = Record<string, unknown>
const HISTORY = [...OPERATIONAL_RUNTIME_TABLES,'in_app_notifications','audit_logs']
const q = (table: OperationalRuntimeTable) => `public."${table}"`

export function operationalRuntimeReportComplete(report: ColumnTableReport) {
  if(Object.hasOwn(report,'failure')||Object.hasOwn(report,'failedProof'))return false
  if (report.status !== 'PASS' || !OPERATIONAL_RUNTIME_TABLES.some(table => table === report.table)) return false
  const required = ['PRIMARY_BEFORE_ORIGINAL_ESCALATION_VERIFIED','CONTROLLED_SOURCE_ROWS_VERIFIED','REAL_COMMAND_AND_AUDIT_ROLLED_BACK','ORIGINAL_HISTORY_BYTES_PRESERVED',
    ...GUARDED_CASE_ACTOR_CLASSES.flatMap(actor => GUARDED_CASE_PARTIES.flatMap(party => [
      `${actor}:${party}:SOURCE_READ_AND_FOREIGN_ISOLATION_VERIFIED`,
      `${actor}:${party}:MISSING_AND_FORGED_CONTEXT_DENIED`,
      `${actor}:${party}:RAW_DELETE_DENIED_WITHOUT_RESIDUE`,
      `${actor}:${party}:RLS_BYPASS_AND_SYSTEM_ROLE_DENIED`,
    ]))].map(name => `${report.table}:${name}`)
  return report.cases.length === required.length && required.every(name => report.cases.filter(value => value === name).length === 1)
}

export async function prepareOperationalRuntimeFixtures(input: WorkflowRuntimeInput) {
  const parties = input.guarded.parties
  assert(parties && parties.length === 2, 'OPERATIONAL_GENUINE_PARTIES_REQUIRED')
  const harness = openGuardedSessionHarness(input)
  const ids: [Partial<Record<OperationalRuntimeTable,string>>,Partial<Record<OperationalRuntimeTable,string>>] = [{},{}]
  const seedRows: Partial<Record<OperationalRuntimeTable,[Row,Row]>> = {}
  let prepared: Promise<void> | undefined
  let ended = false
  const history = () => readFixtureHistory(input.operator,HISTORY)
  const unchanged = (before:Awaited<ReturnType<typeof history>>) =>
    assertFixtureHistory(input.operator,HISTORY,before,'OPERATIONAL_NATIVE_HISTORY_CHANGED')
  const end = async () => { if(!ended){ended=true;await harness.end()} }
  const controlledAlert = (index:number,rollback=false) =>
    harness.withinRequest(parties[index].party.classes[1],async tx => {
      const actor=await getCaseActor()
      const result=await runControlledInAppAlertTest(tx,actor,randomUUID())
      assert.equal(result.providerDelivery,'not_attempted')
      assert.equal(result.monitorEvaluation,'not_executed')
      assert.equal(result.serviceHealth,'not_assessed')
      assert.equal(result.channel,'in_app')
      assert.equal(result.outcome,'in_app_persisted')
      assert(result.persisted>0)
      return result
    },{actorClass:'ORG_ADMIN',rollback})
  const controlledIncident = (index:number,rollback=false) =>
    harness.withinRequest(parties[index].party.classes[1],async tx => {
      const actor=await getCaseActor()
      const result=await createOperationalIncident(tx,actor,{clientRequestId:randomUUID(),kind:'operational',
        severity:'low',summary:'Synthetic native operational component; not a detected live incident'})
      assert.equal(result.duplicate,false)
      return result.incident
    },{actorClass:'ORG_ADMIN',rollback})
  const prepare = () => prepared ??= (async()=>{
    for(const [index,party] of parties.entries()){
      const alert=await controlledAlert(index)
      const rows=(await input.operator.query<{id:string;alert_rule_id:string;trigger_data:Record<string,unknown>}>(
        'SELECT id::text,alert_rule_id::text,trigger_data FROM alert_executions WHERE id=$1',[alert.id])).rows
      assert.equal(rows.length,1)
      assert.equal(rows[0].trigger_data.actorId,party.party.classes[1].userId)
      assert.equal(rows[0].trigger_data.organizationId,party.party.organizationId)
      ids[index].alert_executions=rows[0].id
      ids[index].alert_rules=rows[0].alert_rule_id
      ids[index].ue_operational_incidents=(await controlledIncident(index)).id
    }
    for(const table of OPERATIONAL_RUNTIME_TABLES){
      const pair:Row[]=[]
      for(const index of [0,1]){
        const rows=(await input.operator.query<{row:Row;ue_v2_ctid:string}>(
          `SELECT to_jsonb(t) AS row,ctid::text AS ue_v2_ctid FROM ${q(table)} t WHERE id=$1`,[ids[index][table]])).rows
        assert.equal(rows.length,1,`OPERATIONAL_REAL_ROW_REQUIRED:${table}`)
        pair.push({...rows[0].row,ue_v2_ctid:rows[0].ue_v2_ctid})
      }
      seedRows[table]=[pair[0],pair[1]]
    }
  })()
  const visible = async(table:OperationalRuntimeTable,exec:SqlExecutor) =>
    (await exec.query<{id:string}>(`SELECT id::text FROM ${q(table)} WHERE id=ANY($1::uuid[])`,
      [[ids[0][table],ids[1][table]]])).rows.map(row=>row.id)
  const qualifyTable = async(table:OperationalRuntimeTable):Promise<ColumnTableReport> => {
    const cases:string[]=[]
    const mark=(name:string)=>{const value=`${table}:${name}`;assert(!cases.includes(value));cases.push(value)}
    try{
      const mirrors = await input.operator.query<{count:string}>('SELECT count(*)::text AS count FROM grievances WHERE id=ANY($1::uuid[])',[parties.map(p=>p.caseId)])
      assert.equal(mirrors.rows[0].count,'0','NATIVE_PRIMARY_PHASE_REQUIRED')
      mark('PRIMARY_BEFORE_ORIGINAL_ESCALATION_VERIFIED')
      await prepare();mark('CONTROLLED_SOURCE_ROWS_VERIFIED')
      const before=await history()
      for(const [index,party] of parties.entries())for(const [classIndex,actor]of party.party.classes.entries()){
        const actorClass=GUARDED_CASE_ACTOR_CLASSES[classIndex],label=`${actorClass}:${GUARDED_CASE_PARTIES[index]}`
        await harness.within(actor,async(_tx,exec)=>{
          const rows=await visible(table,exec)
          // Alert metadata retains its source tenant-read contract; incident source policy additionally requires actual administration.
          assert.equal(rows.includes(ids[index][table]!),table!=='ue_operational_incidents'||actorClass==='ORG_ADMIN')
          assert(!rows.includes(ids[1-index][table]!))
        },{actorClass})
        mark(`${label}:SOURCE_READ_AND_FOREIGN_ISOLATION_VERIFIED`)
        for(const missing of ['user','org','bearer']as const)
          await harness.within(actor,async(_tx,exec)=>assert.equal((await visible(table,exec)).length,0),{actorClass,missing})
        await harness.within(actor,async(_tx,exec)=>assert.equal((await visible(table,exec)).length,0),
          {actorClass,foreignOrg:parties[1-index].party.organizationId})
        mark(`${label}:MISSING_AND_FORGED_CONTEXT_DENIED`)
        await assert.rejects(harness.within(actor,(_tx,exec)=>exec.query(`DELETE FROM ${q(table)} WHERE id=$1`,[ids[index][table]]),{actorClass}),exactDenied)
        await unchanged(before);mark(`${label}:RAW_DELETE_DENIED_WITHOUT_RESIDUE`)
        await assert.rejects(harness.within(actor,async(_tx,exec)=>{
          await exec.query('SET LOCAL row_security=off',[])
          await exec.query(`SELECT id FROM ${q(table)}`,[])
        },{actorClass}),exactDenied)
        await assert.rejects(harness.within(actor,(_tx,exec)=>exec.query('SET LOCAL ROLE union_eyes_system',[]),{actorClass}),exactDenied)
        await assert.rejects(harness.within(actor,(_tx,exec)=>exec.query('SET LOCAL ROLE ue_v2_owner',[]),{actorClass}),exactDenied)
        await unchanged(before);mark(`${label}:RLS_BYPASS_AND_SYSTEM_ROLE_DENIED`)
      }
      for(const index of [0,1]){
        if(table==='ue_operational_incidents')await controlledIncident(index,true)
        else await controlledAlert(index,true)
      }
      await unchanged(before);mark('REAL_COMMAND_AND_AUDIT_ROLLED_BACK')
      await unchanged(before);mark('ORIGINAL_HISTORY_BYTES_PRESERVED')
      const report:ColumnTableReport={table,status:'PASS',cases};assert(operationalRuntimeReportComplete(report));return report
    }catch(error){return{table,status:'FAIL',cases,failure:failureSummary(error,['OPERATIONAL_GENUINE_PARTIES_REQUIRED'])}}
  }
  return{qualifyTable,seedRows,end}
}
