/** Native source mechanics only. Actual sessions/case mandates and the shipped commands
 * produce the rows; no provider admission, institution policy or delivery success is claimed. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { sql } from 'drizzle-orm'
import { decideCase, drizzleExecutor } from '../../lib/authority/store/route-adapter'
import * as schema from '../../db/schema'
import { systemContextStorage } from '../../db/system-context-storage'
import { getCaseActor } from '../../lib/cases/case-authorization'
import { createCaseDeadline, changeCaseDeadline } from '../../lib/cases/case-deadlines'
import { enqueueAssignmentDeadlineConvergenceIn } from '../../lib/cases/assignment-deadline-convergence'
import { scheduleGrievanceDeadlineReminders } from '../../lib/deadline-engine/reminder-scheduler'
import { processAssignmentConvergence } from '../../lib/deadline-engine/assignment-sync'
import { runDeadlineReminderWorker } from '../../lib/deadline-engine/reminder-worker'
import type { RLSTx } from '../../lib/db/with-rls-context'
import type { WorkflowRuntimeInput } from './runtime-workflow-fixtures'
import type { ColumnTableReport } from './runtime-column-security'
import type { SystemMutationContract } from './system-mutation-contracts'
import type { SqlExecutor } from '../../lib/authority/store/executor'
import {
  openGuardedSessionHarness, exactDenied, failureSummary,
  readFixtureHistory, assertFixtureHistory,
  GUARDED_CASE_ACTOR_CLASSES, GUARDED_CASE_PARTIES, SYNTHETIC_CORRESPONDENCE_KEY,
  type GuardedCaseParty,
} from './runtime-guarded-case-fixtures'
import { assertRestrictedRuntimeTransaction } from './runtime-session-proof'

export const DEADLINE_RUNTIME_TABLES = [
  'claim_deadlines', 'grievance_deadlines', 'deadline_reassignment_convergence',
  'deadline_reminders', 'deadline_reminder_executions',
] as const
export type DeadlineRuntimeTable = (typeof DEADLINE_RUNTIME_TABLES)[number]
type Row = Record<string, unknown>
type SourceTable = 'claim_deadlines' | 'grievance_deadlines'
export interface DeadlineRuntimeQualification {
  qualifyTable(table: DeadlineRuntimeTable): Promise<ColumnTableReport>
  qualifySystemTable(table: DeadlineRuntimeTable, contract: SystemMutationContract): Promise<ColumnTableReport>
  seedRows: Partial<Record<DeadlineRuntimeTable, [Row, Row]>>
  end(): Promise<void>
}
const HISTORY_TABLES = [...DEADLINE_RUNTIME_TABLES, 'deadline_audit_events', 'audit_logs']
const SYSTEM_TABLES = ['deadline_reassignment_convergence','deadline_reminders','deadline_reminder_executions'] as const
const SOURCE_CALLERS = {
  deadline_reassignment_convergence: 'lib/deadline-engine/assignment-sync.ts',
  deadline_reminders: 'lib/deadline-engine/reminder-worker.ts',
  deadline_reminder_executions: 'lib/deadline-engine/reminder-worker.ts',
} as const
const q = (name: DeadlineRuntimeTable) => `public."${name}"`
class DeadlineRollback<T> extends Error { constructor(readonly value: T) { super('Native deadline component rollback') } }

/** A guard refusal is credited only for its actual exact code AND message. */
export function deadlineFixtureRefusal(error: unknown, code: string, message?: string): boolean {
  if (!error || typeof error !== 'object') return false
  const value = error as { code?: unknown; message?: unknown; cause?: unknown }
  if (value.code === code && (message === undefined || value.message === message)) return true
  return deadlineFixtureRefusal(value.cause, code, message)
}

/** Validates only metadata observed by the owned AFTER INSERT trigger; this never substitutes for an audit INSERT. */
export function deadlineAuditObservationsComplete(value:unknown,expected:{organizationId:string;sourceDeadlineId:string;eventType:string;transactionId:string}):boolean {
  if(!Array.isArray(value)||value.length===0)return false
  const ids=new Set<string>(),uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
  return value.every(row=>{
    if(!row||typeof row!=='object'||Array.isArray(row))return false
    const actual=row as Record<string,unknown>
    if(Object.keys(actual).sort().join(',')!=='eventType,id,organizationId,sourceDeadlineId,transactionId'
      ||typeof actual.id!=='string'||!uuid.test(actual.id)||ids.has(actual.id))return false
    ids.add(actual.id)
    return actual.organizationId===expected.organizationId&&actual.sourceDeadlineId===expected.sourceDeadlineId
      &&actual.eventType===expected.eventType&&actual.transactionId===expected.transactionId
  })
}

/** Structural closure only: synthetic control reports are never native execution evidence. */
export function deadlineNativeReportComplete(report:ColumnTableReport):boolean {
  const table=DEADLINE_RUNTIME_TABLES.find(name=>name===report.table)
  if(!table || report.status!=='PASS' || Object.hasOwn(report,'failure') || Object.hasOwn(report,'failedProof')
    || !Array.isArray(report.cases) || report.cases.some(value=>typeof value!=='string'))return false
  const required=[`${table}:SOURCE_PHASE:${table==='grievance_deadlines'?'FORMAL_AFTER_GENUINE_ESCALATION':'PRIMARY_BEFORE_FORMALIZATION'}`,
    `${table}:OWN_SOURCE_COMMAND_ROWS_VERIFIED`,`${table}:ORIGINAL_SOURCE_AND_AUDIT_ROWS_PRESERVED`]
  if(table==='claim_deadlines'||table==='grievance_deadlines')required.push(`${table}:BOTH_FRESH_SOURCE_COMMAND_COMPLETIONS_AND_COUPLED_AUDIT_ROLLED_BACK`)
  for(const actor of GUARDED_CASE_ACTOR_CLASSES)for(const party of GUARDED_CASE_PARTIES) {
    const prefix=`${table}:${actor}:${party}:`
    const observations=table==='deadline_reminder_executions'
      ?['SOURCE_DENIES_RUNTIME_READ_AND_ALL_INVALID_CONTEXTS']
      :['OWN_READ_AND_FOREIGN_ISOLATION_VERIFIED','ALL_MISSING_AND_FOREIGN_CONTEXTS_DENIED','ROW_SECURITY_OFF_BYPASS_DENIED_42501']
    observations.push('SYSTEM_AND_OWNER_ROLE_ESCALATION_DENIED_42501','EXACT_RAW_BYPASS_REFUSED_WITHOUT_RESIDUE')
    if(table==='claim_deadlines'||table==='grievance_deadlines')observations.push('ACTUAL_FOREIGN_PARENT_SUBSTITUTION_REFUSED_23514')
    if(table==='claim_deadlines')observations.push('ACTUAL_FOREIGN_ORGANIZATION_SUBSTITUTION_REFUSED_23514')
    required.push(...observations.map(name=>prefix+name))
  }
  const observed=new Set(report.cases)
  return observed.size===report.cases.length && observed.size===required.length && required.every(name=>observed.has(name))
}
export function deadlineSystemReportComplete(report:ColumnTableReport):boolean {
  if(!SYSTEM_TABLES.some(name=>name===report.table) || report.status!=='PASS'
    || Object.hasOwn(report,'failure') || Object.hasOwn(report,'failedProof') || !Array.isArray(report.cases))return false
  const required=['SOURCE_PHASE:FORMAL_SYSTEM_COMPONENT_AFTER_GENUINE_ESCALATION','SOURCE_UNAUTHORIZED_SYSTEM_OPERATIONS_DENIED_42501',
    'GENUINE_NOINHERIT_SYSTEM_ROLE_NO_SUPERUSER_NO_BYPASSRLS','ACTUAL_SOURCE_CALLER_COUPLED_FIELDS_AND_AUDIT',
    'ACTUAL_AUDIT_INSERT_OBSERVED_WITHOUT_SYSTEM_READ',
    'SYSTEM_MUTATIONS_ROLLED_BACK_WITH_EXACT_ROW_SNAPSHOT','NO_PROVIDER_SUCCESS_OR_DELIVERY_CLAIM','ORDINARY_LOGIN_CANNOT_ESCALATE_TO_SYSTEM_OR_OWNER']
  const observed=new Set(report.cases)
  return observed.size===report.cases.length && observed.size===required.length && required.every(name=>observed.has(name))
}

export async function prepareDeadlineRuntimeFixtures(input: WorkflowRuntimeInput): Promise<DeadlineRuntimeQualification> {
  const parties = input.guarded.parties
  assert(parties && parties.length === 2, 'DEADLINE_GENUINE_GUARDED_PARTIES_REQUIRED')
  assert.notEqual(parties[0].party.organizationId, parties[1].party.organizationId)
  assert(input.plan.authExecution, 'DEADLINE_CANONICAL_AUTH_REQUIRED')
  for (const name of DEADLINE_RUNTIME_TABLES) {
    const table = input.plan.tables.find(row => row.name === name)
    const expected=name==='grievance_deadlines'||name==='deadline_reminder_executions'?'PARENT_OWNED_RLS_REQUIRED':'TENANT_RLS_REQUIRED'
    assert.equal(table?.authority?.classification,expected,`DEADLINE_SOURCE_REQUIRED:${name}`)
    assert.equal(table?.source,name==='claim_deadlines'||name==='grievance_deadlines'?'apps/union-eyes/backend/grievances/models.py':'apps/union-eyes/db/schema/deadline-engine-schema.ts',`DEADLINE_DECLARATION_SOURCE_REQUIRED:${name}`)
  }
  // Native fixture ownership is established by the same existing restricted harness.
  const sessions = openGuardedSessionHarness(input)
  for (const client of [input.operator,input.runtime,input.system]) {
    assert.equal(client.database, sessions.databaseName)
    assert.equal(client.host, input.operator.host)
    assert.equal(client.port, input.operator.port)
  }
  assert.notEqual(input.system.user, input.operator.user)
  assert.notEqual(input.system.user, input.runtime.user)
  const systemConnection = postgres({ host:input.system.host, port:input.system.port,
    database:input.system.database, username:input.system.user, password:input.system.password,
    max:1, prepare:false, onnotice:()=>{} })
  const system = drizzle(systemConnection, {schema})
  let ended = false
  const end = async () => {
    if(ended)return
    ended=true
    const results=await Promise.allSettled([sessions.end(),systemConnection.end({timeout:5})])
    const failures=results.flatMap(result=>result.status==='rejected'?[result.reason]:[])
    if(failures.length)throw new AggregateError(failures,'Deadline native fixture connection cleanup failed')
  }
  const seedRows: Partial<Record<DeadlineRuntimeTable,[Row,Row]>> = {}
  const ids: [Record<DeadlineRuntimeTable,string[]>,Record<DeadlineRuntimeTable,string[]>] = [emptyIds(),emptyIds()]
  const primaryDue = new Date(Date.now()-2*86400000).toISOString().slice(0,10)
  const readRows = async (table:DeadlineRuntimeTable, rowIds:readonly string[]) =>
    (await input.operator.query<Row>(`SELECT to_jsonb(t) AS row,ctid::text AS ue_v2_ctid FROM ${q(table)} t WHERE id=ANY($1::uuid[]) ORDER BY id`,[rowIds])).rows
      .map(value => { assert(value.row && typeof value.row==='object' && !Array.isArray(value.row)); return {...value.row,ue_v2_ctid:value.ue_v2_ctid} })
  const observePair = async (table:DeadlineRuntimeTable) => {
    const left=await readRows(table,ids[0][table]),right=await readRows(table,ids[1][table])
    assert(left.length>0 && right.length>0,`DEADLINE_BOTH_COMMAND_ROWS_REQUIRED:${table}`)
    seedRows[table]=[left[0],right[0]]
  }
  const history = () => readFixtureHistory(input.operator,HISTORY_TABLES)
  const unchanged = (before:Awaited<ReturnType<typeof history>>) => assertFixtureHistory(input.operator,HISTORY_TABLES,before,'DEADLINE_HISTORY_CHANGED')
  const nativeSystem = async <T>(operation:(tx:RLSTx)=>Promise<T>, rollback=false):Promise<T> => {
    assert(!process.env.RESEND_API_KEY,'NATIVE_DEADLINE_PROVIDER_CREDENTIALS_MUST_BE_ABSENT')
    const priorKey=process.env.EVIDENCE_SEAL_KEY
    process.env.EVIDENCE_SEAL_KEY=SYNTHETIC_CORRESPONDENCE_KEY
    try {
      return await system.transaction(async tx => {
        await tx.execute(sql`SET LOCAL search_path=pg_catalog,public,pg_temp`)
        await tx.execute(sql`SET LOCAL ROLE union_eyes_system`)
        await tx.execute(sql`SELECT set_config('app.current_user_id','',true),set_config('app.current_org_id','',true),set_config('app.current_session_token','',true)`)
        await assertRestrictedRuntimeTransaction(drizzleExecutor(tx),'union_eyes_system',sessions.databaseName)
        const live=(await tx.execute<{login:string}>(sql`SELECT session_user AS login`))[0]
        assert.equal(live.login,input.system.user,'DEADLINE_REAL_SYSTEM_LOGIN_REQUIRED')
        const value=await systemContextStorage.run(tx,()=>operation(tx))
        await tx.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`)
        if(rollback)throw new DeadlineRollback(value)
        return value
      })
    } catch(error) { if(rollback && error instanceof DeadlineRollback)return error.value; throw error }
    finally { if(priorKey===undefined)delete process.env.EVIDENCE_SEAL_KEY;else process.env.EVIDENCE_SEAL_KEY=priorKey }
  }

  const create = async (party:GuardedCaseParty,source:SourceTable,dueDay:string,rollback=false) =>
    sessions.withinRequest(party.party.handler, async (tx) => {
      const actor=await getCaseActor()
      assert.equal(actor.userId,party.party.handler.userId);assert.equal(actor.organizationId,party.party.organizationId)
      const created=await createCaseDeadline(tx,{...actor,caseKind:source==='claim_deadlines'?'claim':'grievance'},party.caseId,
        {id:randomUUID(),title:'Native manually confirmed deadline; no legal calculation claimed',dueDay})
      assert(created.created)
      return created.deadline
    },{rollback})
  const sourceReminders = async (index:number,deadlineId:string,kind:'upcoming'|'overdue') =>
    sessions.withinRequest(parties[index].party.handler,async tx => {
      const due=(await input.operator.query<{due_date:Date|string}>('SELECT due_date FROM claim_deadlines WHERE id=$1',[deadlineId])).rows[0]
      assert(due,'DEADLINE_ACTUAL_PRIMARY_ROW_REQUIRED')
      const scheduled=await scheduleGrievanceDeadlineReminders({sourceTable:'claim_deadlines',sourceDeadlineId:deadlineId,
        grievanceId:parties[index].caseId,organizationId:parties[index].party.organizationId,dueDate:new Date(due.due_date),
        reminderOffsetsInDays:[0],reminderKind:kind,actor:{type:'user',id:parties[index].party.handler.userId}},tx)
      assert(scheduled.scheduled.length>0,'DEADLINE_VERIFIED_RECIPIENT_AND_CAPABILITY_REQUIRED')
      return scheduled.scheduled.map(row=>row.id)
    })
  const changeAndRollback = async (party:GuardedCaseParty,source:SourceTable,id:string) => {
    const before=await history()
    await sessions.withinRequest(party.party.handler,async(tx,exec)=>{
      const actor=await getCaseActor()
      assert.equal(actor.userId,party.party.handler.userId);assert.equal(actor.organizationId,party.party.organizationId)
      const row=(await exec.query<{version:string;status:string}>(`SELECT updated_at::text AS version,status FROM ${q(source)} WHERE id=$1`,[id])).rows[0]
      assert(row && row.status==='pending')
      const counts=async()=> (await exec.query<{deadline:string;canonical:string}>(`SELECT
        (SELECT count(*)::text FROM deadline_audit_events WHERE source_table=$1 AND source_deadline_id=$2 AND event_type='deadline.completed') AS deadline,
        (SELECT count(*)::text FROM audit_logs WHERE organization_id=$3 AND resource_id=$2::text AND action='deadline.deadline.completed') AS canonical`,[source,id,party.party.organizationId])).rows[0]
      const previous=await counts()
      const changed=await changeCaseDeadline(tx,{...actor,caseKind:source==='claim_deadlines'?'claim':'grievance'},party.caseId,{id,version:row.version,action:'complete'})
      assert.equal(changed.deadline.status,'completed')
      const saved=(await exec.query<{status:string}>(`SELECT status FROM ${q(source)} WHERE id=$1`,[id])).rows[0]
      assert.equal(saved.status,'completed')
      const current=await counts()
      assert(BigInt(current.deadline)>BigInt(previous.deadline),'DEADLINE_COMPLETION_EVENT_REQUIRED')
      assert(BigInt(current.canonical)>BigInt(previous.canonical),'DEADLINE_COMPLETION_CANONICAL_AUDIT_REQUIRED')
    },{rollback:true})
    await unchanged(before)
  }
  const ensureFormal = async () => {
    if(seedRows.grievance_deadlines)return
    // Composer first uses its genuine escalation command. An absent mirror is not synthesized here.
    for(const [index,party] of parties.entries()) {
      const formal=(await input.operator.query<{id:string;organization_id:string}>('SELECT id::text,organization_id::text FROM grievances WHERE id=$1',[party.caseId])).rows
      assert.equal(formal.length,1,'DEADLINE_SOURCE_CREATED_FORMAL_MIRROR_REQUIRED')
      assert.equal(formal[0].organization_id,party.party.organizationId)
      const created=await create(party,'grievance_deadlines',new Date(Date.now()+14*86400000).toISOString().slice(0,10))
      ids[index].grievance_deadlines.push(created.id)
    }
    await observePair('grievance_deadlines')
  }
  const createConvergence = (party:GuardedCaseParty,caseKind:'claim'|'grievance') =>
    sessions.within(party.party.officer,async tx=>{
      const decision=await decideCase(tx,{...party.party.officer,caseId:party.caseId,action:'case:assign'})
      assert.equal(decision.effect,'allow','DEADLINE_ACTUAL_ASSIGNMENT_AUTHORITY_REQUIRED')
      // Explicit reconciliation of the current accepted owner. No mandate or assignment is manufactured.
      return enqueueAssignmentDeadlineConvergenceIn(tx,{organizationId:party.party.organizationId,
        caseId:party.caseId,caseKind,issuerUserId:party.party.officer.userId,
        previousUserId:party.party.handler.userId,newUserId:party.party.handler.userId})
    })
  const actualWorker = () => runDeadlineReminderWorker({workerInstance:'native-deadline-source-component',maxBatch:25})
  const visible = async (exec:SqlExecutor,table:DeadlineRuntimeTable,rowIds:string[]) =>
    (await exec.query<{id:string}>(`SELECT id::text FROM ${q(table)} WHERE id=ANY($1::uuid[])`,[rowIds])).rows.map(row=>row.id)
  const ownRawBypass = (table:DeadlineRuntimeTable) => {
    if(table==='claim_deadlines'||table==='grievance_deadlines')return {text:`UPDATE ${q(table)} SET due_date=due_date+interval '1 day' WHERE id=$1`,code:'23514',message:'CASE_DEADLINE_DATE_DECISION_REQUIRED'}
    if(table==='deadline_reminders')return {text:`UPDATE ${q(table)} SET source_table='unresolved_source' WHERE id=$1`,code:'23514',message:'CASE_REMINDER_SOURCE_IMMUTABLE'}
    if(table==='deadline_reassignment_convergence')return {text:`UPDATE ${q(table)} SET status='converged',converged_at=now() WHERE id=$1`,code:'42501'}
    return {text:`UPDATE ${q(table)} SET outcome='sent' WHERE id=$1`,code:'42501'}
  }
  const qualifyTable = async (table:DeadlineRuntimeTable):Promise<ColumnTableReport> => {
    const cases:string[]=[];let stage='SOURCE_ROWS'
    const mark=(name:string)=>{const key=`${table}:${name}`;assert(!cases.includes(key));cases.push(key)}
    try {
      if(table==='grievance_deadlines')await ensureFormal()
      else {
        const formal=(await input.operator.query<{count:string}>('SELECT count(*)::text AS count FROM grievances WHERE id=ANY($1::uuid[])',[parties.map(party=>party.caseId)])).rows[0]
        assert.equal(formal.count,'0','DEADLINE_PRIMARY_PROOFS_MUST_PRECEDE_FORMALIZATION')
      }
      mark(table==='grievance_deadlines'?'SOURCE_PHASE:FORMAL_AFTER_GENUINE_ESCALATION':'SOURCE_PHASE:PRIMARY_BEFORE_FORMALIZATION')
      await observePair(table);mark('OWN_SOURCE_COMMAND_ROWS_VERIFIED')
      const before=await history()
      for(const [index,party] of parties.entries()) {
        for(const [actorIndex,actor] of party.party.classes.entries()) {
          const actorClass=GUARDED_CASE_ACTOR_CLASSES[actorIndex],partyName=GUARDED_CASE_PARTIES[index]
          stage=`${actorClass}:${partyName}`
          const all=[...ids[0][table],...ids[1][table]]
          if(table==='deadline_reminder_executions') {
            await assert.rejects(sessions.within(actor,(_tx,exec)=>visible(exec,table,all),{actorClass}),exactDenied)
            for(const options of [{missing:'user' as const},{missing:'org' as const},{missing:'bearer' as const},{foreignOrg:parties[1-index].party.organizationId}])
              await assert.rejects(sessions.within(actor,(_tx,exec)=>visible(exec,table,all),{actorClass,...options}),exactDenied)
            mark(`${actorClass}:${partyName}:SOURCE_DENIES_RUNTIME_READ_AND_ALL_INVALID_CONTEXTS`)
          } else {
            await sessions.within(actor,async (_tx,exec)=>{
              const found=await visible(exec,table,all)
              assert(ids[index][table].every(id=>found.includes(id)))
              assert(!ids[1-index][table].some(id=>found.includes(id)))
            },{actorClass})
            mark(`${actorClass}:${partyName}:OWN_READ_AND_FOREIGN_ISOLATION_VERIFIED`)
            for(const missing of ['user','org','bearer'] as const)
              await sessions.within(actor,async(_tx,exec)=>assert.equal((await visible(exec,table,all)).length,0),{actorClass,missing})
            await sessions.within(actor,async(_tx,exec)=>assert.equal((await visible(exec,table,all)).length,0),{actorClass,foreignOrg:parties[1-index].party.organizationId})
            mark(`${actorClass}:${partyName}:ALL_MISSING_AND_FOREIGN_CONTEXTS_DENIED`)
            await assert.rejects(sessions.within(actor,async(_tx,exec)=>{
              await exec.query('SET LOCAL row_security=off')
              return visible(exec,table,all)
            },{actorClass}),exactDenied)
            await unchanged(before)
            mark(`${actorClass}:${partyName}:ROW_SECURITY_OFF_BYPASS_DENIED_42501`)
          }
          for(const role of ['union_eyes_system','ue_v2_owner'])
            await assert.rejects(sessions.within(actor,(_tx,exec)=>exec.query(`SET LOCAL ROLE ${role}`),{actorClass}),exactDenied)
          await unchanged(before)
          mark(`${actorClass}:${partyName}:SYSTEM_AND_OWNER_ROLE_ESCALATION_DENIED_42501`)
          const bypass=ownRawBypass(table)
          await assert.rejects(sessions.within(actor,(_tx,exec)=>exec.query(bypass.text,[ids[index][table][0]]),{actorClass}),
            error=>deadlineFixtureRefusal(error,bypass.code,bypass.message))
          await unchanged(before)
          mark(`${actorClass}:${partyName}:EXACT_RAW_BYPASS_REFUSED_WITHOUT_RESIDUE`)
          if(table==='claim_deadlines'||table==='grievance_deadlines') {
            const parentColumn=table==='claim_deadlines'?'claim_id':'grievance_id'
            await assert.rejects(sessions.within(actor,(_tx,exec)=>exec.query(`UPDATE ${q(table)} SET ${parentColumn}=$1 WHERE id=$2`,
              [parties[1-index].caseId,ids[index][table][0]]),{actorClass}),
              error=>deadlineFixtureRefusal(error,'23514','CASE_DEADLINE_PARENT_IMMUTABLE'))
            await unchanged(before)
            mark(`${actorClass}:${partyName}:ACTUAL_FOREIGN_PARENT_SUBSTITUTION_REFUSED_23514`)
            if(table==='claim_deadlines') {
              await assert.rejects(sessions.within(actor,(_tx,exec)=>exec.query(`UPDATE ${q(table)} SET organization_id=$1 WHERE id=$2`,
                [parties[1-index].party.organizationId,ids[index][table][0]]),{actorClass}),
                error=>deadlineFixtureRefusal(error,'23514','CASE_DEADLINE_PARENT_IMMUTABLE'))
              await unchanged(before)
              mark(`${actorClass}:${partyName}:ACTUAL_FOREIGN_ORGANIZATION_SUBSTITUTION_REFUSED_23514`)
            }
          }
        }
      }
      if(table==='claim_deadlines'||table==='grievance_deadlines') {
        stage='SOURCE_MUTATION_ROLLBACK'
        for(const [index,party] of parties.entries())await changeAndRollback(party,table,ids[index][table][0])
        mark('BOTH_FRESH_SOURCE_COMMAND_COMPLETIONS_AND_COUPLED_AUDIT_ROLLED_BACK')
      }
      await unchanged(before);mark('ORIGINAL_SOURCE_AND_AUDIT_ROWS_PRESERVED')
      const report:ColumnTableReport={table,status:'PASS',cases}
      assert(deadlineNativeReportComplete(report),'DEADLINE_COMPLETE_RUNTIME_OBSERVATIONS_REQUIRED')
      return report
    } catch(error) {return {table,status:'FAIL',cases,failure:`${stage}:${failureSummary(error,['DEADLINE_SOURCE_CREATED_FORMAL_MIRROR_REQUIRED','DEADLINE_VERIFIED_RECIPIENT_AND_CAPABILITY_REQUIRED'])}`}}
  }
  const withAuditObservation=async<T>(organizationId:string,sourceDeadlineId:string,eventType:'reminder.recipients_refreshed'|'reminder.dead_lettered',operation:(nonce:string)=>Promise<T>):Promise<T>=>{
    const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
    assert(uuid.test(organizationId)&&uuid.test(sourceDeadlineId))
    const nonce=randomUUID(),name='ue_native_deadline_audit_observer'
    const absent=(await input.operator.query<{function_absent:boolean;trigger_absent:boolean}>(`SELECT to_regprocedure('public.${name}()') IS NULL AS function_absent,
      NOT EXISTS(SELECT FROM pg_catalog.pg_trigger WHERE tgname=$1 AND tgrelid='public.deadline_audit_events'::regclass) AS trigger_absent`,[name])).rows[0]
    assert(absent.function_absent&&absent.trigger_absent,'DEADLINE_QA_OBSERVER_MUST_BE_NEW_AND_OWNED')
    let createdFunction=false,createdTrigger=false,outcome:{ok:true;value:T}|{ok:false;error:unknown}
    try{
      // INVOKER sees only the actual NEW row. No source privilege, SECURITY DEFINER, or stored audit data is changed.
      await input.operator.query(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $observe$
        BEGIN
          IF NEW.organization_id='${organizationId}'::uuid AND NEW.source_table='grievance_deadlines'
            AND NEW.source_deadline_id='${sourceDeadlineId}'::uuid AND NEW.event_type='${eventType}'
            AND current_setting('ue.native.deadline.audit_nonce',true)='${nonce}' THEN
            PERFORM set_config('ue.native.deadline.audit_observed',
              (coalesce(nullif(current_setting('ue.native.deadline.audit_observed',true),''),'[]')::jsonb||
                jsonb_build_array(jsonb_build_object('id',NEW.id::text,'organizationId',NEW.organization_id::text,
                  'sourceDeadlineId',NEW.source_deadline_id::text,'eventType',NEW.event_type,'transactionId',txid_current()::text)))::text,true);
          END IF;
          RETURN NEW;
        END $observe$`);createdFunction=true
      await input.operator.query(`CREATE TRIGGER ${name} AFTER INSERT ON public.deadline_audit_events FOR EACH ROW EXECUTE FUNCTION public.${name}()`);createdTrigger=true
      outcome={ok:true,value:await operation(nonce)}
    }catch(error){outcome={ok:false,error}}
    const failures:unknown[]=[]
    if(createdTrigger)try{await input.operator.query(`DROP TRIGGER ${name} ON public.deadline_audit_events`)}catch(error){failures.push(error)}
    if(createdFunction)try{await input.operator.query(`DROP FUNCTION public.${name}()`)}catch(error){failures.push(error)}
    try{
      const remaining=(await input.operator.query<{function_absent:boolean;trigger_absent:boolean}>(`SELECT to_regprocedure('public.${name}()') IS NULL AS function_absent,
        NOT EXISTS(SELECT FROM pg_catalog.pg_trigger WHERE tgname=$1 AND tgrelid='public.deadline_audit_events'::regclass) AS trigger_absent`,[name])).rows[0]
      assert(remaining.function_absent&&remaining.trigger_absent,'DEADLINE_QA_OBSERVER_CLEANUP_REQUIRED')
    }catch(error){failures.push(error)}
    if(failures.length)throw new AggregateError(outcome.ok?failures:[outcome.error,...failures],'DEADLINE_QA_OBSERVER_CLEANUP_FAILED')
    if(!outcome.ok)throw outcome.error
    return outcome.value
  }
  const qualifySystemTable = async (table:DeadlineRuntimeTable,contract:SystemMutationContract):Promise<ColumnTableReport> => {
    const cases:string[]=[]
    try {
      assert(SYSTEM_TABLES.some(value=>value===table),'DEADLINE_SYSTEM_TABLE_REQUIRED')
      const name=table as typeof SYSTEM_TABLES[number]
      assert.equal(contract.table,table);assert.equal(contract.caller,SOURCE_CALLERS[name])
      await ensureFormal()
      cases.push('SOURCE_PHASE:FORMAL_SYSTEM_COMPONENT_AFTER_GENUINE_ESCALATION')
      const probe=table==='deadline_reassignment_convergence'?null:await create(parties[0],'grievance_deadlines',primaryDue)
      const pendingTask=table==='deadline_reassignment_convergence'?await createConvergence(parties[0],'grievance'):null
      const before=await history()
      const organizationId=parties[0].party.organizationId
      let sourceDeadlineId:string
      if(table==='deadline_reassignment_convergence')sourceDeadlineId=ids[0].grievance_deadlines[0]
      else {assert(probe);sourceDeadlineId=probe.id}
      const eventType=table==='deadline_reassignment_convergence'?'reminder.recipients_refreshed':'reminder.dead_lettered'
      await withAuditObservation(organizationId,sourceDeadlineId,eventType,nonce=>nativeSystem(async tx=>{
        await tx.execute(sql`SELECT set_config('ue.native.deadline.audit_nonce',${nonce},true),set_config('ue.native.deadline.audit_observed','[]',true)`)
        const transactionId=(await tx.execute<{id:string}>(sql`SELECT txid_current()::text AS id`))[0].id
        const assertAuditObserved=async()=>{
          const observed=(await tx.execute<{value:string}>(sql`SELECT current_setting('ue.native.deadline.audit_observed',true) AS value`))[0].value
          assert(deadlineAuditObservationsComplete(JSON.parse(observed),{organizationId,sourceDeadlineId,eventType,transactionId}),
            'DEADLINE_ACTUAL_SOURCE_AUDIT_INSERT_METADATA_REQUIRED')
        }
        if(table==='deadline_reassignment_convergence') {
          assert(pendingTask)
          const initial=(await tx.execute<{status:string;attempt_count:number;converged_at:Date|null}>(sql`SELECT status,attempt_count,converged_at FROM deadline_reassignment_convergence WHERE id=${pendingTask}::uuid`))[0]
          assert.deepEqual(initial,{status:'pending',attempt_count:0,converged_at:null})
          const result=await processAssignmentConvergence(pendingTask,{type:'worker',id:'native-deadline-source-component'})
          assert(result.converged && result.refreshedDeadlineIds.includes(ids[0].grievance_deadlines[0]))
          const settled=(await tx.execute<{status:string;attempt_count:number;converged_at:Date|null;last_attempted_at:Date|null;last_error:string|null}>(sql`SELECT status,attempt_count,converged_at,last_attempted_at,last_error FROM deadline_reassignment_convergence WHERE id=${pendingTask}::uuid`))[0]
          assert.equal(settled.status,'converged');assert.equal(settled.attempt_count,1)
          assert(settled.converged_at && settled.last_attempted_at);assert.equal(settled.last_error,null)
          await assertAuditObserved()
        } else {
          assert(probe)
          const party=parties[0],id=probe.id
          const due=(await tx.execute<{due_date:Date|string}>(sql`SELECT due_date FROM grievance_deadlines WHERE id=${id}::uuid`))[0]
          assert(due)
          const scheduled=await scheduleGrievanceDeadlineReminders({sourceTable:'grievance_deadlines',sourceDeadlineId:id,
            grievanceId:party.caseId,organizationId:party.party.organizationId,dueDate:new Date(due.due_date),reminderOffsetsInDays:[0],
            reminderKind:'overdue',actor:{type:'worker',id:'native-deadline-source-component'}},tx)
          assert(scheduled.scheduled.length>0)
          const result=await actualWorker()
          assert(result.claimed>0 && result.sent===0 && result.permanentFailures>0)
          const observed=(await tx.execute<{outcome:string;error_code:string;provider:string|null;provider_message_id:string|null}>(sql`
            SELECT e.outcome,e.error_code,e.provider,e.provider_message_id FROM deadline_reminder_executions e
            JOIN deadline_reminders r ON r.id=e.reminder_id WHERE r.source_deadline_id=${id}::uuid`))
          assert(observed.some(row=>row.outcome==='permanent_failure'&&row.error_code==='EMAIL_DISABLED'&&row.provider===null&&row.provider_message_id===null))
          await assertAuditObserved()
        }
      },true))
      await unchanged(before)
      // The genuine SYSTEM principal must still be unable to read stored audit rows. Use a separate failed TX.
      await assert.rejects(nativeSystem(tx=>tx.execute(sql`SELECT id FROM public.deadline_audit_events
        WHERE organization_id=${organizationId}::uuid AND source_deadline_id=${sourceDeadlineId}::uuid LIMIT 1`),true),exactDenied)
      await unchanged(before)
      cases.push('ACTUAL_AUDIT_INSERT_OBSERVED_WITHOUT_SYSTEM_READ')
      const relation=sql.raw(q(table)),ownId=ids[0][table][0]
      const deniedStatements=table==='deadline_reassignment_convergence'
        ?[sql`INSERT INTO ${relation}(id) VALUES(${randomUUID()}::uuid)`,sql`DELETE FROM ${relation} WHERE id=${ownId}::uuid`]
        :table==='deadline_reminder_executions'
          ?[sql`UPDATE ${relation} SET outcome='sent' WHERE id=${ownId}::uuid`,sql`DELETE FROM ${relation} WHERE id=${ownId}::uuid`]
          :[sql`DELETE FROM ${relation} WHERE id=${ownId}::uuid`]
      for(const statement of deniedStatements)
        await assert.rejects(nativeSystem(tx=>tx.execute(statement),true),exactDenied)
      await unchanged(before)
      cases.push('SOURCE_UNAUTHORIZED_SYSTEM_OPERATIONS_DENIED_42501')
      cases.push('GENUINE_NOINHERIT_SYSTEM_ROLE_NO_SUPERUSER_NO_BYPASSRLS' ,'ACTUAL_SOURCE_CALLER_COUPLED_FIELDS_AND_AUDIT','SYSTEM_MUTATIONS_ROLLED_BACK_WITH_EXACT_ROW_SNAPSHOT','NO_PROVIDER_SUCCESS_OR_DELIVERY_CLAIM')
      // The ordinary restricted LOGIN must still have no ability to SET ROLE into SYSTEM or owner.
      for(const role of ['union_eyes_system','ue_v2_owner'])await assert.rejects(sessions.within(parties[0].party.member,(_tx,exec)=>exec.query(`SET LOCAL ROLE ${role}`)),exactDenied)
      cases.push('ORDINARY_LOGIN_CANNOT_ESCALATE_TO_SYSTEM_OR_OWNER')
      const report:ColumnTableReport={table,status:'PASS',cases}
      assert(deadlineSystemReportComplete(report),'DEADLINE_COMPLETE_SYSTEM_OBSERVATIONS_REQUIRED')
      return report
    } catch(error) {return {table,status:'FAIL',cases,failure:failureSummary(error)}}
  }
  try {
    // Must precede the composer's formal escalation: no archived primary phase is rewritten.
    for(const [index,party] of parties.entries()) {
      const created=await create(party,'claim_deadlines',primaryDue)
      ids[index].claim_deadlines.push(created.id)
      ids[index].deadline_reminders.push(...await sourceReminders(index,created.id,'overdue'))
    }
    // The actual worker records EMAIL_DISABLED, never a delivery success or invented provider receipt.
    await nativeSystem(async()=>{ const result=await actualWorker();assert(result.claimed>0 && result.sent===0 && result.permanentFailures>0) })
    for(const [index,party] of parties.entries()) {
      const task=await createConvergence(party,'claim')
      ids[index].deadline_reassignment_convergence.push(task)
    }
    for(const index of [0,1]) {
      const observedReminders=(await input.operator.query<{id:string}>('SELECT id::text FROM deadline_reminders WHERE source_table=$1 AND source_deadline_id=ANY($2::uuid[])',['claim_deadlines',ids[index].claim_deadlines])).rows
      ids[index].deadline_reminders=observedReminders.map(row=>row.id)
      const rows=(await input.operator.query<{id:string}>(`SELECT e.id::text FROM deadline_reminder_executions e JOIN deadline_reminders r ON r.id=e.reminder_id WHERE r.id=ANY($1::uuid[]) AND e.outcome='permanent_failure' AND e.error_code='EMAIL_DISABLED' AND e.provider IS NULL AND e.provider_message_id IS NULL`,[ids[index].deadline_reminders])).rows
      assert(rows.length>0,'DEADLINE_ACTUAL_DISABLED_WORKER_EXECUTION_REQUIRED')
      ids[index].deadline_reminder_executions.push(...rows.map(row=>row.id))
    }
    for(const table of DEADLINE_RUNTIME_TABLES)if(table!=='grievance_deadlines')await observePair(table)
    return {qualifyTable,qualifySystemTable,seedRows,end}
  } catch(error) {try {await end()}catch(cleanupError){throw new AggregateError([error,cleanupError],'Deadline fixture preparation and cleanup failed',{cause:error})}throw error}
}
function emptyIds():Record<DeadlineRuntimeTable,string[]> {
  return {claim_deadlines:[],grievance_deadlines:[],deadline_reassignment_convergence:[],deadline_reminders:[],deadline_reminder_executions:[]}
}
