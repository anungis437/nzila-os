/** Existing bounded workflows only. No institution controller, clinical programme or deletion authority is invented. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { submitIncident } from '../../lib/health-safety/incident-intake'
import { proposeCommitteeContext, handleCommitteeContext, handleIntakeFollowup } from '../../lib/health-safety/workflows'
import { requestSupportAccess, decideSupportAccess } from '../../lib/support-access/support-access-service'
import { createTenantExitRequestIn, prepareTenantExitArtifactIn, cancelTenantExitRequestIn } from '../../lib/tenant-exit/service'
import { decideCase } from '../../lib/authority/store/route-adapter'
import { openInstitutionExitIn, assessInstitutionExitIn, cancelInstitutionExitIn } from '../../lib/institution-exit/service'
import type { WorkflowRuntimeInput } from './runtime-workflow-fixtures'
import type { ColumnTableReport } from './runtime-column-security'
import type { SqlExecutor } from '../../lib/authority/store/executor'
import {
  openGuardedSessionHarness, readFixtureHistory, assertFixtureHistory, exactDenied, failureSummary,
  GUARDED_CASE_ACTOR_CLASSES, GUARDED_CASE_PARTIES, SYNTHETIC_CORRESPONDENCE_KEY,
} from './runtime-guarded-case-fixtures'

export const SENSITIVE_RUNTIME_TABLES = [
  'workplace_incidents','ue_health_safety_incident_bindings','ue_hs_intake_followups','ue_hs_committee_case_contexts',
  'ue_support_access_grants','ue_tenant_exit_requests','ue_tenant_exit_artifacts',
  'ue_institution_exit_requests','ue_institution_exit_receipts',
] as const
export type SensitiveRuntimeTable = (typeof SENSITIVE_RUNTIME_TABLES)[number]
type Row = Record<string, unknown>
const HISTORY = [...SENSITIVE_RUNTIME_TABLES,'audit_logs']
const q = (table:SensitiveRuntimeTable) => `public."${table}"`
const key = (table:SensitiveRuntimeTable) => table==='ue_health_safety_incident_bindings'?'incident_id':'id'
const hsReport = () => ({incidentType:'injury',severity:'minor',incidentDate:new Date().toISOString(),
  locationDescription:'Synthetic owned native location',description:'Synthetic owned native narrative; no real clinical record',
  whatHappened:'Synthetic witness narrative',reportedByName:'Synthetic source actor'})

export function sensitiveRuntimeReportComplete(report:ColumnTableReport) {
  if(Object.hasOwn(report,'failure')||Object.hasOwn(report,'failedProof'))return false
  if(report.status!=='PASS'||!SENSITIVE_RUNTIME_TABLES.some(table=>table===report.table))return false
  const required=['PRIMARY_PRE_FORMAL_PHASE_VERIFIED','REAL_SOURCE_OPERATION_ROWS_VERIFIED','AUTHORIZED_WRITER_READBACK_VERIFIED',
    'SOURCE_POSITIVE_AND_AUDIT_ROLLED_BACK','ORIGINAL_HISTORY_BYTES_PRESERVED',
    ...GUARDED_CASE_ACTOR_CLASSES.flatMap(actor=>GUARDED_CASE_PARTIES.flatMap(party=>[
      `${actor}:${party}:SOURCE_READ_DECISION_AND_FOREIGN_ISOLATION_VERIFIED`,
      `${actor}:${party}:MISSING_AND_FORGED_CONTEXT_DENIED`,
      `${actor}:${party}:RAW_DELETE_DENIED_WITHOUT_RESIDUE`,
      `${actor}:${party}:RLS_BYPASS_OWNER_AND_SYSTEM_ROLE_DENIED`,
    ]))].map(name=>`${report.table}:${name}`)
  return report.cases.length===required.length&&required.every(name=>report.cases.filter(value=>value===name).length===1)
}

export async function prepareSensitiveRuntimeFixtures(input:WorkflowRuntimeInput) {
  const parties=input.guarded.parties
  assert(parties&&parties.length===2,'SENSITIVE_GENUINE_PARTIES_REQUIRED')
  const harness=openGuardedSessionHarness(input)
  const ids:[Partial<Record<SensitiveRuntimeTable,string>>,Partial<Record<SensitiveRuntimeTable,string>>]=[{},{}]
  const seedRows:Partial<Record<SensitiveRuntimeTable,[Row,Row]>>={}
  let prepared:Promise<void>|undefined
  let ended=false
  const end=async()=>{if(!ended){ended=true;await harness.end()}}
  const history=()=>readFixtureHistory(input.operator,HISTORY)
  const unchanged=(before:Awaited<ReturnType<typeof history>>)=>assertFixtureHistory(input.operator,HISTORY,before,'SENSITIVE_NATIVE_HISTORY_CHANGED')
  const evidenceScope=async<T>(operation:()=>Promise<T>):Promise<T>=>{
    const prior=process.env.EVIDENCE_SEAL_KEY
    process.env.EVIDENCE_SEAL_KEY=SYNTHETIC_CORRESPONDENCE_KEY
    try{return await operation()}finally{if(prior===undefined)delete process.env.EVIDENCE_SEAL_KEY;else process.env.EVIDENCE_SEAL_KEY=prior}
  }
  const requirePrimary=async()=>{
    const rows=await input.operator.query<{count:string}>('SELECT count(*)::text AS count FROM grievances WHERE id=ANY($1::uuid[])',[parties.map(party=>party.caseId)])
    assert.equal(rows.rows[0].count,'0','SENSITIVE_PRIMARY_PRE_FORMAL_PHASE_REQUIRED')
  }
  const tenantMemberRefusal=async(index:number)=>{
    const before=await history(),party=parties[index],actor=party.party.member
    await evidenceScope(()=>harness.withinRequest(actor,async tx=>{
      assert.equal((await decideCase(tx,{...actor,caseId:party.caseId,action:'case:export_sealed_evidence'})).effect,'deny',
        'SENSITIVE_REPRESENTED_MEMBER_EXPORT_MUST_REMAIN_DENIED')
      const request=await createTenantExitRequestIn(tx,actor,{operationId:randomUUID(),reason:'Synthetic native denied selected-case intent only',cases:[{kind:'claim',id:party.caseId}]})
      const refused=await prepareTenantExitArtifactIn(tx,actor,request.id)
      assert.equal(refused.status,'blocked')
      assert.equal(refused.blockReason,'no_selected_case_export_authority')
      assert.equal(refused.artifact,null)
    },{rollback:true}))
    await unchanged(before)
  }
  const tenantRequest=async(index:number,rollback=false)=>evidenceScope(()=>harness.withinRequest(parties[index].party.handler,async tx=>{
    const party=parties[index],actor=party.party.handler
    // The existing independently issued assignee relationship supplies case authority; title or represented identity does not.
    for(const action of ['case:export_sealed_evidence','case:read_internal'] as const)
      assert.equal((await decideCase(tx,{...actor,caseId:party.caseId,action})).effect,'allow',
        'SENSITIVE_ACTUAL_PRIMARY_HANDLER_EXPORT_AUTHORITY_REQUIRED')
    const request=await createTenantExitRequestIn(tx,actor,{operationId:randomUUID(),reason:'Synthetic native selected-case intent only',cases:[{kind:'claim',id:party.caseId}]})
    const prepared=await prepareTenantExitArtifactIn(tx,actor,request.id)
    assert(prepared.artifact&&prepared.artifact.state==='stored_verified',
      'SENSITIVE_ACTUAL_EXIT_ARTIFACT_REQUIRED:'+prepared.blockReason)
    assert.equal(prepared.artifact.downloadRequiresCurrentCaseAuthority,true)
    return {requestId:request.id,artifactId:prepared.artifact.id}
  },{rollback}))
  const institutionRequest=async(index:number,rollback=false)=>evidenceScope(()=>harness.withinRequest(parties[index].party.member,async tx=>{
    const actor=parties[index].party.member
    const opened=await openInstitutionExitIn(tx,actor,{operationId:randomUUID(),targetOrganizationId:actor.organizationId,
      reason:'Synthetic native metadata protocol; no controller authority',declaredObjects:[]})
    const assessed=await assessInstitutionExitIn(tx,actor,opened.id,{operationId:randomUUID()})
    assert.equal(assessed.organizationComplete,false)
    assert.equal(assessed.controllerAuthority,'not_adopted')
    assert.equal(assessed.liveDeletion,'disabled')
    assert.equal(assessed.externalTransferVerified,false)
    assert.equal(assessed.receipts.length,1)
    return {requestId:opened.id,receiptId:assessed.receipts[0].id}
  },{rollback}))
  const boundIncident=(index:number,rollback=false)=>harness.withinRequest(parties[index].party.handler,async()=>{
    const party=parties[index]
    const result=await submitIncident(party.party.handler,{...hsReport(),caseBinding:{kind:'claim',id:party.caseId}})
    assert.equal(result.receipt.submitted,true);assert.equal(result.receipt.caseBound,true)
    return result.receipt.id
  },{rollback})
  const unboundIncident=(index:number,rollback=false)=>harness.withinRequest(parties[index].party.member,async()=>{
    const result=await submitIncident(parties[index].party.member,hsReport())
    assert.equal(result.receipt.caseBound,false)
    assert(result.receipt.followup,'SENSITIVE_ACTUAL_FOLLOWUP_REQUIRED')
    assert.equal(result.receipt.followup.authorityState,'authority_pending')
    return {incidentId:result.receipt.id,followupId:result.receipt.followup.id}
  },{rollback})
  const supportRequest=(index:number,rollback=false)=>harness.withinRequest(parties[index].party.classes[1],()=>requestSupportAccess({
    organizationId:parties[index].party.organizationId,requestedBy:parties[index].party.classes[1].userId,
    granteeUserId:parties[index].party.classes[2].userId,reason:'Synthetic native support request; no data access conferred',
    durationMinutes:10,purpose:'operational_diagnostics',
  }),{actorClass:'ORG_ADMIN',rollback})
  const prepare=()=>prepared??=(async()=>{
    await requirePrimary()
    for(const [index,party]of parties.entries()){
      const incidentId=await boundIncident(index)
      ids[index].workplace_incidents=incidentId
      ids[index].ue_health_safety_incident_bindings=incidentId
      const unbound=await unboundIncident(index)
      ids[index].ue_hs_intake_followups=unbound.followupId
      // Source-created inert committee metadata is a prerequisite, never case authority.
      const committees=(await input.operator.query<{id:string}>(
        'SELECT id::text FROM joint_hs_committees WHERE organization_id=$1 AND is_active IS TRUE ORDER BY id',[party.party.organizationId])).rows
      assert.equal(committees.length,1,'SENSITIVE_SOURCE_COMMITTEE_METADATA_REQUIRED')
      const context=await harness.withinRequest(party.party.handler,()=>proposeCommitteeContext(party.party.handler,{
        committeeId:committees[0].id,caseBinding:{kind:'claim',id:party.caseId},sourceInstrument:'Synthetic native source-context reference; no institutional mandate',
      }))
      ids[index].ue_hs_committee_case_contexts=context.data.id
      ids[index].ue_support_access_grants=(await supportRequest(index)).id
      await tenantMemberRefusal(index)
      const tenant=await tenantRequest(index)
      ids[index].ue_tenant_exit_requests=tenant.requestId;ids[index].ue_tenant_exit_artifacts=tenant.artifactId
      const institution=await institutionRequest(index)
      ids[index].ue_institution_exit_requests=institution.requestId;ids[index].ue_institution_exit_receipts=institution.receiptId
    }
    for(const table of SENSITIVE_RUNTIME_TABLES){
      const pair:Row[]=[]
      for(const index of [0,1]){
        const actual=(await input.operator.query<{row:Row;ue_v2_ctid:string}>(
          `SELECT to_jsonb(t) AS row,ctid::text AS ue_v2_ctid FROM ${q(table)} t WHERE "${key(table)}"=$1`,[ids[index][table]])).rows
        assert.equal(actual.length,1,`SENSITIVE_REAL_COMMAND_ROW_REQUIRED:${table}`)
        pair.push({...actual[0].row,ue_v2_ctid:actual[0].ue_v2_ctid})
      }
      seedRows[table]=[pair[0],pair[1]]
    }
  })()
  const visible=async(table:SensitiveRuntimeTable,exec:SqlExecutor)=>(await exec.query<{id:string}>(
    `SELECT "${key(table)}"::text AS id FROM ${q(table)} WHERE "${key(table)}"=ANY($1::uuid[])`,[[ids[0][table],ids[1][table]]])).rows.map(row=>row.id)
  const writer=(table:SensitiveRuntimeTable,index:number)=>{
    if(table.startsWith('ue_tenant_exit_'))return parties[index].party.handler
    if(table.startsWith('ue_institution_exit_'))return parties[index].party.member
    if(table==='ue_hs_intake_followups'||table==='ue_support_access_grants')return parties[index].party.classes[1]
    return parties[index].party.handler
  }
  const positive=async(table:SensitiveRuntimeTable,index:number)=>{
    const party=parties[index]
    if(table==='workplace_incidents'||table==='ue_health_safety_incident_bindings')return boundIncident(index,true)
    if(table==='ue_hs_intake_followups')return harness.withinRequest(party.party.classes[1],()=>
      handleIntakeFollowup(party.party.classes[1],ids[index][table]!,{action:'take_ownership',expectedVersion:1}),{actorClass:'ORG_ADMIN',rollback:true})
    if(table==='ue_hs_committee_case_contexts')return harness.withinRequest(party.party.handler,()=>
      handleCommitteeContext(party.party.handler,ids[index][table]!,{action:'review',expectedVersion:1}),{rollback:true})
    if(table==='ue_support_access_grants')return harness.withinRequest(party.party.executives[0],()=>decideSupportAccess({
      organizationId:party.party.organizationId,grantId:ids[index][table]!,decidedBy:party.party.executives[0].userId,decision:'approve',
    }),{rollback:true})
    if(table==='ue_tenant_exit_artifacts')return tenantRequest(index,true)
    if(table==='ue_tenant_exit_requests')return evidenceScope(()=>harness.withinRequest(party.party.handler,tx=>
      cancelTenantExitRequestIn(tx,party.party.handler,ids[index][table]!),{rollback:true}))
    if(table==='ue_institution_exit_receipts')return evidenceScope(()=>harness.withinRequest(party.party.member,tx=>
      assessInstitutionExitIn(tx,party.party.member,ids[index].ue_institution_exit_requests!,{operationId:randomUUID()}),{rollback:true}))
    return evidenceScope(()=>harness.withinRequest(party.party.member,tx=>cancelInstitutionExitIn(tx,party.party.member,ids[index][table]!),{rollback:true}))
  }
  const qualifyTable=async(table:SensitiveRuntimeTable):Promise<ColumnTableReport>=>{
    const cases:string[]=[]
    const mark=(name:string)=>{const value=`${table}:${name}`;assert(!cases.includes(value));cases.push(value)}
    try{
      await requirePrimary();mark('PRIMARY_PRE_FORMAL_PHASE_VERIFIED')
      await prepare();mark('REAL_SOURCE_OPERATION_ROWS_VERIFIED')
      const before=await history()
      for(const [index,party]of parties.entries()){
        await harness.withinRequest(writer(table,index),async(_tx,exec)=>{
          const rows=await visible(table,exec)
          assert(rows.includes(ids[index][table]!));assert(!rows.includes(ids[1-index][table]!))
        })
        for(const [classIndex,actor]of party.party.classes.entries()){
          const actorClass=GUARDED_CASE_ACTOR_CLASSES[classIndex],label=`${actorClass}:${GUARDED_CASE_PARTIES[index]}`
          await harness.within(actor,async(_tx,exec)=>{
            const rows=await visible(table,exec)
            const classRead=(table==='ue_hs_intake_followups'||table==='ue_support_access_grants')&&actorClass==='ORG_ADMIN'
            // Classes are not the requester or accepted handler. A platform/member title grants no case/clinical/private exit right.
            assert.equal(rows.includes(ids[index][table]!),classRead)
            assert(!rows.includes(ids[1-index][table]!))
          },{actorClass})
          mark(`${label}:SOURCE_READ_DECISION_AND_FOREIGN_ISOLATION_VERIFIED`)
          for(const missing of ['user','org','bearer']as const)
            await harness.within(actor,async(_tx,exec)=>assert.equal((await visible(table,exec)).length,0),{actorClass,missing})
          await harness.within(actor,async(_tx,exec)=>assert.equal((await visible(table,exec)).length,0),{actorClass,foreignOrg:parties[1-index].party.organizationId})
          mark(`${label}:MISSING_AND_FORGED_CONTEXT_DENIED`)
          if(table==='workplace_incidents'){
            // The source restrictive DELETE USING false may hide all rows without raising a privilege error.
            try{
              await harness.within(actor,async(_tx,exec)=>{
                const deleted=await exec.query<{id:string}>(
                  `DELETE FROM ${q(table)} WHERE "${key(table)}"=$1 RETURNING id::text AS id`,[ids[index][table]])
                assert.equal(deleted.rows.length,0,'SENSITIVE_WORKPLACE_RAW_DELETE_MUST_AFFECT_ZERO_ROWS')
              },{actorClass,rollback:true})
            }catch(error){if(!exactDenied(error))throw error}
          }else await assert.rejects(harness.within(actor,(_tx,exec)=>exec.query(`DELETE FROM ${q(table)} WHERE "${key(table)}"=$1`,[ids[index][table]]),{actorClass}),exactDenied)
          await unchanged(before);mark(`${label}:RAW_DELETE_DENIED_WITHOUT_RESIDUE`)
          await assert.rejects(harness.within(actor,async(_tx,exec)=>{
            await exec.query('SET LOCAL row_security=off',[]);await exec.query(`SELECT "${key(table)}" FROM ${q(table)}`,[])
          },{actorClass}),exactDenied)
          for(const role of ['ue_v2_owner','union_eyes_system'])await assert.rejects(harness.within(actor,(_tx,exec)=>
            exec.query(`SET LOCAL ROLE "${role}"`,[]),{actorClass}),exactDenied)
          await unchanged(before);mark(`${label}:RLS_BYPASS_OWNER_AND_SYSTEM_ROLE_DENIED`)
        }
        await positive(table,index)
        await unchanged(before)
      }
      mark('AUTHORIZED_WRITER_READBACK_VERIFIED');mark('SOURCE_POSITIVE_AND_AUDIT_ROLLED_BACK')
      await unchanged(before);mark('ORIGINAL_HISTORY_BYTES_PRESERVED')
      const report:ColumnTableReport={table,status:'PASS',cases};assert(sensitiveRuntimeReportComplete(report));return report
    }catch(error){return{table,status:'FAIL',cases,failure:failureSummary(error,['SENSITIVE_PRIMARY_PRE_FORMAL_PHASE_REQUIRED','SENSITIVE_SOURCE_COMMITTEE_METADATA_REQUIRED','SENSITIVE_ACTUAL_EXIT_ARTIFACT_REQUIRED'])}}
  }
  return{qualifyTable,seedRows,end}
}
