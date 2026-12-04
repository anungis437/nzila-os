/** Native source mechanics over an explicitly synthetic adopted non-CBA policy.
 * Uses actual canonical sessions, accepted mandates, original routes and mandatory audits.
 * This is neither password/MFA HTTP proof nor institution/provider/admitted-CBA qualification. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { z } from 'zod'
import { recordRepresentation } from '../../lib/representation-workflows/service'
import { getCaseActor } from '../../lib/cases/case-authorization'
import { selectedWorkflowRuleIn } from '../../lib/procedural-rules/grievance-procedure'
import type { SqlExecutor } from '../../lib/authority/store/executor'
import { openGuardedSessionHarness, readFixtureHistory, assertFixtureHistory, exactDenied, failureSummary,
  GUARDED_CASE_ACTOR_CLASSES, GUARDED_CASE_PARTIES } from './runtime-guarded-case-fixtures'
import type { WorkflowRuntimeInput } from './runtime-workflow-fixtures'
import type { ColumnTableReport } from './runtime-column-security'
import type { NativeProcedureCaseSource } from './runtime-procedure-fixtures'

export const ARBITRATION_RUNTIME_TABLES=['arbitrations'] as const
const HISTORY=['arbitrations','grievances','claims','grievance_events','grievance_representation_records',
  'grievance_procedure_bindings','grievance_procedural_facts','grievance_procedural_exceptions',
  'procedural_rule_sources','procedural_rule_sets','grievance_deadlines','deadline_reminders',
  'deadline_audit_events','ue_authority_mandates','ue_authority_events','audit_logs']
type Row=Record<string,unknown>
const witnesses=()=>[
  'FORMAL_AFTER_ORIGINAL_ESCALATION_VERIFIED','SYNTHETIC_ADOPTED_POLICY_AND_ACCEPTED_SOURCE_MANDATES_VERIFIED',
  'MISSING_FINDING_APPROVAL_AND_REPRESENTATION_DENIED_WITHOUT_WRITES',
  'REAL_ORDERED_DECISIONS_AND_ORIGINAL_ARBITRATION_CREATE_AUDIT_VERIFIED','SOURCE_CREATED_SAME_ORGANIZATION_PARENT_ROWS_VERIFIED',
  'BOTH_CURRENT_CASEHOLDER_UNAUDITED_UPDATES_DENIED_23514','BOTH_AUTHORIZED_ORIGINAL_PATCH_AND_AUDIT_ROLLED_BACK','ALL_ORIGINAL_HISTORY_BYTES_PRESERVED',
  ...GUARDED_CASE_ACTOR_CLASSES.flatMap(actor=>GUARDED_CASE_PARTIES.flatMap(party=>[
    `${actor}:${party}:LIVE_TENANT_READ_AND_FOREIGN_ISOLATION_VERIFIED`,
    `${actor}:${party}:MISSING_AND_FORGED_CONTEXT_DENIED`,
    `${actor}:${party}:ROW_SECURITY_AND_OWNER_SYSTEM_BYPASS_DENIED`,
    `${actor}:${party}:FOREIGN_PARENT_SUBSTITUTION_DENIED_BY_RLS_42501`,
    `${actor}:${party}:SAME_ORGANIZATION_PARENT_SUBSTITUTION_DENIED_23514`,
  ])),
].map(value=>`arbitrations:${value}`)
export function arbitrationRuntimeReportComplete(report:ColumnTableReport):boolean {
  const required=witnesses()
  return report.table==='arbitrations'&&report.status==='PASS'&&report.cases.length===required.length&&
    required.every(value=>report.cases.filter(actual=>actual===value).length===1)
}
export function arbitrationFixtureRefusal(error:unknown,code:string,message:string):boolean {
  if(!error||typeof error!=='object')return false
  return (Reflect.get(error,'code')===code&&Reflect.get(error,'message')===message)||
    arbitrationFixtureRefusal(Reflect.get(error,'cause'),code,message)
}
export async function prepareArbitrationRuntimeFixtures(input:WorkflowRuntimeInput,
  sourceForCase:(caseId:string)=>Promise<NativeProcedureCaseSource>){
  const parties=input.guarded.parties;assert(parties&&parties.length===2,'ARBITRATION_GENUINE_PARTIES_REQUIRED')
  const harness=openGuardedSessionHarness(input),ids:[string,string]=['',''],sameOrganizationParents:[string,string]=['','']
  const seedRows:Partial<Record<'arbitrations',[Row,Row]>>={}
  let prepared:Promise<void>|undefined,ended=false
  const cases:string[]=[]
  const mark=(value:string)=>{const key=`arbitrations:${value}`;assert(!cases.includes(key));cases.push(key)}
  const history=()=>readFixtureHistory(input.operator,HISTORY)
  const unchanged=(before:Awaited<ReturnType<typeof history>>)=>assertFixtureHistory(input.operator,HISTORY,before,'ARBITRATION_NATIVE_HISTORY_CHANGED')
  const end=async()=>{if(!ended){ended=true;await harness.end()}}
  const request=(method:'POST'|'PATCH',id:string,body:Record<string,unknown>)=>new NextRequest(
    `http://127.0.0.1/api/arbitrations${method==='PATCH'?`/${id}`:''}`,{
      method,headers:{'content-type':'application/json'},body:JSON.stringify(body),
    })
  const body=(caseId:string,number:string)=>({grievanceId:caseId,arbitrationNumber:number,
    boardName:'Synthetic native procedural mechanics',boardType:'grievance'})
  const routeRefused=async(index:number,expectedMessage:string)=>{
    const party=parties[index],before=await history()
    await harness.withinRequest(party.party.handler,async()=>{
      const {POST:createArbitration}=await import('../../app/api/arbitrations/route')
      const response=await createArbitration(request('POST','',body(party.caseId,`native-denied-${randomUUID()}`)),{params:Promise.resolve({})})
      assert.equal(response.status,409,'ARBITRATION_REQUIRED_SOURCE_DECISION_MUST_REFUSE')
      const denial=z.object({code:z.literal('CONFLICT'),message:z.string()}).passthrough().parse(await response.json())
      assert.equal(denial.message,expectedMessage,'ARBITRATION_EXACT_SOURCE_REFUSAL_REQUIRED')
    })
    await unchanged(before)
  }
  const prepare=()=>prepared??=(async()=>{
    const sources=await Promise.all(parties.map(party=>sourceForCase(party.caseId)))
    for(const [index,party]of parties.entries()){
      const source=sources[index]
      assert.equal(source.caseId,party.caseId)
      assert.equal(source.authoritySourceInstrument,'Synthetic native fixture adjudication authority; no institutional adoption')
      assert.equal(source.executiveMandateIds.length,3)
      assert.equal(new Set(source.executiveMandateIds).size,3)
      // Read the other parent produced by the original member group-intake command; no test parent is invented.
      const groupParents=(await input.operator.query<{id:string}>(`SELECT id::text FROM public.grievances
        WHERE organization_id=$1 AND represented_member_user_id=$2 AND created_by=$2 AND type='group'
          AND is_group_grievance IS TRUE AND status='draft' AND title='Synthetic native group intake' AND id<>$3`,
        [party.party.organizationId,party.party.member.userId,party.caseId])).rows
      assert.equal(groupParents.length,1,'ARBITRATION_SOURCE_CREATED_SAME_ORGANIZATION_PARENT_REQUIRED')
      sameOrganizationParents[index]=groupParents[0].id
      await harness.withinRequest(party.party.handler,async(tx,exec)=>{
        const formal=(await exec.query<{id:string}>(`SELECT b.id::text FROM grievance_procedure_bindings b
          JOIN grievances g ON g.id=b.grievance_id AND g.organization_id=b.organization_id
          WHERE b.id=$1 AND b.organization_id=$2 AND b.grievance_id=$3 AND b.case_kind='grievance'
            AND b.claim_id IS NULL AND b.superseded_at IS NULL`,[source.bindingId,party.party.organizationId,party.caseId])).rows
        assert.equal(formal.length,1,'ARBITRATION_EXACT_TYPED_FORMAL_BINDING_REQUIRED')
        const selected=await selectedWorkflowRuleIn(tx,{...await getCaseActor(),caseKind:'grievance'},party.caseId)
        assert(selected,'ARBITRATION_REAL_FORMAL_AND_ADOPTED_SOURCE_REQUIRED')
        assert.equal(selected.binding.id,source.bindingId);assert.equal(selected.ruleSet.id,source.ruleSetId)
        assert.equal(selected.ruleSet.version,source.ruleSetVersion);assert.equal(selected.ruleSet.source.id,source.sourceId)
        assert.equal(selected.ruleSet.source.kind,'policy');assert.equal(selected.ruleSet.status,'adopted')
        assert.equal(selected.binding.agreement_id,null)
      })
      await routeRefused(index,'A current affirmative adjudicability finding is required. A final non-adjudicable decision is retained separately.')
      const payload=(mandateId:string)=>({mandateId,evidenceRef:'Synthetic native source observation',note:'Invented QA procedure, no institutional or CBA determination'})
      const finding=await harness.withinRequest(party.party.executives[0],async()=>recordRepresentation(await getCaseActor(),party.caseId,
        'adjudicability_finding',{...payload(source.executiveMandateIds[0]),decision:'eligible'},null))
      await routeRefused(index,'Record every approval and representation required by the applicable adopted procedure.')
      const approval=await harness.withinRequest(party.party.executives[1],async()=>recordRepresentation(await getCaseActor(),party.caseId,
        'adjudication_approval',payload(source.executiveMandateIds[1]),finding.recordId))
      await routeRefused(index,'Record every approval and representation required by the applicable adopted procedure.')
      const representation=await harness.withinRequest(party.party.executives[2],async()=>recordRepresentation(await getCaseActor(),party.caseId,
        'adjudication_representation',payload(source.executiveMandateIds[2]),finding.recordId))
      const decisions=(await input.operator.query<{id:string;record_kind:string;parent_record_id:string|null;recorded_by:string;decision_sequence:string;payload:Row}>(
        `SELECT id::text,record_kind,parent_record_id::text,recorded_by,decision_sequence::text,payload
         FROM grievance_representation_records WHERE organization_id=$1 AND grievance_id=$2 AND id=ANY($3::uuid[])
         ORDER BY decision_sequence`,[party.party.organizationId,party.caseId,[finding.recordId,approval.recordId,representation.recordId]])).rows
      assert.equal(decisions.length,3)
      const kinds=['adjudicability_finding','adjudication_approval','adjudication_representation']
      for(const [decisionIndex,decision]of decisions.entries()){
        assert.equal(decision.record_kind,kinds[decisionIndex]);assert.equal(decision.recorded_by,party.party.executives[decisionIndex].userId)
        assert.equal(decision.parent_record_id,decisionIndex===0?null:finding.recordId)
        assert.equal(decision.payload.mandateId,source.executiveMandateIds[decisionIndex])
        assert.equal(decision.payload.procedureBindingId,source.bindingId);assert.equal(decision.payload.ruleSetId,source.ruleSetId)
        assert.equal(decision.payload.ruleSetVersion,source.ruleSetVersion);assert.equal(decision.payload.ruleSourceId,source.sourceId)
        assert(/^[1-9][0-9]*$/.test(decision.decision_sequence))
        if(decisionIndex>0)assert(BigInt(decision.decision_sequence)>BigInt(decisions[decisionIndex-1].decision_sequence))
      }
      const number=`native-${randomUUID()}`
      await harness.withinRequest(party.party.handler,async()=>{
        const {POST:createArbitration}=await import('../../app/api/arbitrations/route')
      const response=await createArbitration(request('POST','',body(party.caseId,number)),{params:Promise.resolve({})})
        assert.equal(response.status,200,'ARBITRATION_ORIGINAL_SOURCE_COMMAND_REQUIRED')
      })
      const saved=(await input.operator.query<{id:string;row:Row;ue_v2_ctid:string;audits:string;decisions:string}>(
        `SELECT a.id::text,to_jsonb(a) AS row,a.ctid::text AS ue_v2_ctid,
          (SELECT count(*)::text FROM audit_logs l WHERE l.organization_id=$2 AND l.resource_type='arbitrations'
            AND l.resource_id=a.id::text AND l.action='crud.arbitrations.create' AND l.user_id=$3) AS audits,
          (SELECT count(*)::text FROM grievance_representation_records d WHERE d.organization_id=$2 AND d.grievance_id=$1
            AND d.decision_sequence>0 AND d.record_kind IN('adjudicability_finding','adjudication_approval','adjudication_representation')
            AND d.payload->>'procedureBindingId'=$5 AND d.payload->>'ruleSetId'=$6) AS decisions
         FROM arbitrations a WHERE a.grievance_id=$1 AND a.organization_id=$2 AND a.arbitration_number=$4`,
        [party.caseId,party.party.organizationId,party.party.handler.userId,number,source.bindingId,source.ruleSetId])).rows
      assert.equal(saved.length,1);assert.equal(saved[0].audits,'1');assert.equal(saved[0].decisions,'3')
      assert.equal(saved[0].row.status,'pending');ids[index]=saved[0].id
    }
    mark('FORMAL_AFTER_ORIGINAL_ESCALATION_VERIFIED')
    mark('SYNTHETIC_ADOPTED_POLICY_AND_ACCEPTED_SOURCE_MANDATES_VERIFIED')
    mark('MISSING_FINDING_APPROVAL_AND_REPRESENTATION_DENIED_WITHOUT_WRITES')
    mark('REAL_ORDERED_DECISIONS_AND_ORIGINAL_ARBITRATION_CREATE_AUDIT_VERIFIED')
    mark('SOURCE_CREATED_SAME_ORGANIZATION_PARENT_ROWS_VERIFIED')
    const pair:Row[]=[]
    for(const id of ids){const [value]=(await input.operator.query<{row:Row;ue_v2_ctid:string}>(
      'SELECT to_jsonb(a) AS row,ctid::text AS ue_v2_ctid FROM arbitrations a WHERE id=$1',[id])).rows
      assert(value);pair.push({...value.row,ue_v2_ctid:value.ue_v2_ctid})}
    seedRows.arbitrations=[pair[0],pair[1]]
  })()
  const qualifyTable=async(table:'arbitrations'):Promise<ColumnTableReport>=>{
    let stage='SOURCE_PREPARATION'
    try{
      assert.equal(table,'arbitrations');await prepare();const before=await history()
      const visible=async(exec:SqlExecutor)=>(await exec.query<{id:string}>(
        'SELECT id::text FROM arbitrations WHERE id=ANY($1::uuid[])',[ids])).rows.map(row=>row.id)
      for(const[index,party]of parties.entries())for(const[actorIndex,actor]of party.party.classes.entries()){
        const actorClass=GUARDED_CASE_ACTOR_CLASSES[actorIndex],partyName=GUARDED_CASE_PARTIES[index]
        stage=`${actorClass}:${partyName}`
        await harness.within(actor,async(_tx,exec)=>assert.deepEqual(await visible(exec),[ids[index]]),{actorClass})
        mark(`${stage}:LIVE_TENANT_READ_AND_FOREIGN_ISOLATION_VERIFIED`)
        for(const missing of ['user','org','bearer']as const)await harness.within(actor,async(_tx,exec)=>assert.deepEqual(await visible(exec),[]),{actorClass,missing})
        await harness.within(actor,async(_tx,exec)=>assert.deepEqual(await visible(exec),[]),{actorClass,foreignOrg:parties[1-index].party.organizationId})
        mark(`${stage}:MISSING_AND_FORGED_CONTEXT_DENIED`)
        await assert.rejects(harness.within(actor,async(_tx,exec)=>{await exec.query('SET LOCAL row_security=off');return visible(exec)},{actorClass}),exactDenied)
        for(const role of ['union_eyes_system','ue_v2_owner'])await assert.rejects(harness.within(actor,(_tx,exec)=>exec.query(`SET LOCAL ROLE ${role}`),{actorClass}),exactDenied)
        await unchanged(before);mark(`${stage}:ROW_SECURITY_AND_OWNER_SYSTEM_BYPASS_DENIED`)
        const refuseParent=async(parentId:string,code:string,message:string)=>{
          await assert.rejects(harness.within(actor,(_tx,exec)=>exec.query('UPDATE arbitrations SET grievance_id=$1 WHERE id=$2',
            [parentId,ids[index]]),{actorClass,rollback:true}),error=>{
            if(arbitrationFixtureRefusal(error,code,message))return true
            throw error // Keep the actual PostgreSQL cause for safe source-failure attribution.
          })
          await unchanged(before)
        }
        // The foreign parent's RLS check runs before deferred command guards; test each independent layer.
        await refuseParent(parties[1-index].caseId,'42501','new row violates row-level security policy for table "arbitrations"')
        mark(`${stage}:FOREIGN_PARENT_SUBSTITUTION_DENIED_BY_RLS_42501`)
        await refuseParent(sameOrganizationParents[index],'23514','CASE_DECISION_ARBITRATION_PARENT_IMMUTABLE')
        mark(`${stage}:SAME_ORGANIZATION_PARENT_SUBSTITUTION_DENIED_23514`)
      }
      for(const[index,party]of parties.entries()){
        await assert.rejects(harness.within(party.party.handler,(_tx,exec)=>exec.query("UPDATE arbitrations SET location='Unaudited native bypass attempt' WHERE id=$1",[ids[index]])),
          error=>arbitrationFixtureRefusal(error,'23514','CASE_DECISION_ARBITRATION_ATOMIC_AUDIT_REQUIRED'))
        await unchanged(before)
      }
      mark('BOTH_CURRENT_CASEHOLDER_UNAUDITED_UPDATES_DENIED_23514')
      stage='ORIGINAL_PATCH_ROLLBACK'
      for(const[index,party]of parties.entries()){
        await harness.withinRequest(party.party.handler,async(_tx,exec)=>{
          const {PATCH:updateArbitration}=await import('../../app/api/arbitrations/[id]/route')
          const response=await updateArbitration(request('PATCH',ids[index],{location:'Synthetic source-authorized rollback probe'}),{params:Promise.resolve({id:ids[index]})})
          assert.equal(response.status,200,'ARBITRATION_ORIGINAL_UPDATE_REQUIRED')
          const saved=(await exec.query<{location:string;audits:string}>(`SELECT a.location,
            (SELECT count(*)::text FROM audit_logs l WHERE l.organization_id=$2 AND l.resource_type='arbitrations'
             AND l.resource_id=a.id::text AND l.action='crud.arbitrations.update' AND l.user_id=$3) AS audits
            FROM arbitrations a WHERE a.id=$1`,[ids[index],party.party.organizationId,party.party.handler.userId])).rows[0]
          assert.equal(saved.location,'Synthetic source-authorized rollback probe');assert(BigInt(saved.audits)>0n)
        },{rollback:true})
        await unchanged(before)
      }
      mark('BOTH_AUTHORIZED_ORIGINAL_PATCH_AND_AUDIT_ROLLED_BACK')
      await unchanged(before);mark('ALL_ORIGINAL_HISTORY_BYTES_PRESERVED')
      const report:ColumnTableReport={table,status:'PASS',cases};assert(arbitrationRuntimeReportComplete(report),'ARBITRATION_COMPLETE_OBSERVATIONS_REQUIRED');return report
    }catch(error){return{table,status:'FAIL',cases,failure:`${stage}:${failureSummary(error,['ARBITRATION_REAL_FORMAL_AND_ADOPTED_SOURCE_REQUIRED','ARBITRATION_REQUIRED_SOURCE_DECISION_MUST_REFUSE','ARBITRATION_ORIGINAL_SOURCE_COMMAND_REQUIRED'])}`}}
  }
  return{qualifyTable,seedRows,end}
}
