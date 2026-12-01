/** Real source commands over invented QA policy. No clause, institution or CBA applicability is certified. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { createRuleSource, createRuleSetDraft, transitionRuleSet, type StoredRuleSet } from '../../lib/procedural-rules/store'
import { recordProcedureBindingIn, recordProceduralFactIn, computeGrievanceDeadlineIn,
  resolveProceduralException, currentBinding, type ProcedureBindingInput } from '../../lib/procedural-rules/grievance-procedure'
import { addGroupParticipant, withdrawGroupParticipant, recordRepresentation } from '../../lib/representation-workflows/service'
import { ensureCaseAuthorityScope } from '../../lib/authority/store/case-scope'
import { requestIssuanceApproval, issueMandate, acceptInstrument, assignCase } from '../../lib/authority/store/lifecycle'
import { activeMembershipSource } from '../../lib/authority/store/active-membership-source'
import { getCaseActor } from '../../lib/cases/case-authorization'
import { decideCase } from '../../lib/authority/store/route-adapter'
import { adoptGuardedIssuanceRule, voteGuardedApproval, openGuardedSessionHarness,
  SYNTHETIC_CORRESPONDENCE_KEY, readFixtureHistory, assertFixtureHistory, exactDenied, failureSummary,
  GUARDED_CASE_ACTOR_CLASSES, GUARDED_CASE_PARTIES, type GuardedActor, type GuardedCaseParty } from './runtime-guarded-case-fixtures'
import type { WorkflowRuntimeInput } from './runtime-workflow-fixtures'
import type { ColumnTableReport } from './runtime-column-security'
import type { SqlExecutor } from '../../lib/authority/store/executor'
import { z } from 'zod'

export const PROCEDURE_RUNTIME_TABLES = ['grievances','grievance_procedure_bindings','grievance_procedural_facts',
  'grievance_procedural_exceptions','grievance_group_participants','grievance_representation_records'] as const
export type ProcedureRuntimeTable = (typeof PROCEDURE_RUNTIME_TABLES)[number]
export const NATIVE_DECISION_AUTHORITY_SOURCE='Synthetic native fixture adjudication authority; no institutional adoption'
const REFERRAL_CLOCK='native_referral',REFERRAL_EVENT='native_referral_trigger',FINAL_STAGE='native_final'
const EXECUTIVE_POWERS=['read','read_internal','transition','export_sealed_evidence','approve',
  'external_packet.authorize:low:1','case.determine','case.parent','case.represent'] as const
const HISTORY=[...PROCEDURE_RUNTIME_TABLES,'procedural_rule_sources','procedural_rule_sets','procedural_rule_lifecycle_events',
  'grievance_events','claims','claim_updates','claim_status_transitions','case_authority_scopes',
  'ue_authority_issuance_rules','ue_authority_mandates','ue_authority_approval_requests','ue_authority_approval_decisions',
  'ue_authority_acceptances','ue_authority_events','ue_authority_resource_relationships','claim_deadlines','grievance_deadlines','deadline_reminders',
  'deadline_reminder_executions','deadline_audit_events','notification_queue','notification_delivery_log','audit_logs']
type Row=Record<string,unknown>
const deps={memberships:activeMembershipSource}
const q=(table:ProcedureRuntimeTable)=>`public."${table}"`

export interface NativeProcedureCaseSource {
  caseId:string;bindingId:string;ruleSetId:string;ruleSetVersion:number;sourceId:string;regime:string;procedureRoute:string
  referralClockKey:string;referralTriggerEvent:string;matterCategory:string;authoritySourceInstrument:string
  executiveIssuanceRuleId:string;executiveMandateIds:readonly[string,string,string]
  executiveAssignmentIds:readonly[string,string,string]
  issuer:GuardedActor;internalRecipient:GuardedActor;approver:GuardedActor;member:GuardedActor
  sourceInstrument:{reference:string;sha256:string};issuerMandateId:string;authorizerMandateId:string;issuanceRuleId:string
}

/** Only exact installed parent/immutable guards can explain a raw reparent refusal. */
export function procedureParentMutationRefused(table:ProcedureRuntimeTable,error:unknown):boolean {
  if(exactDenied(error))return true
  if(!error||typeof error!=='object')return false
  const cause=Reflect.get(error,'cause');if(cause)return procedureParentMutationRefused(table,cause)
  if(Reflect.get(error,'code')!=='23514')return false
  const expected:Record<ProcedureRuntimeTable,readonly string[]>={
    grievances:[],
    grievance_procedure_bindings:['grievance_procedure_bindings: only the closing columns may be set'],
    grievance_procedural_facts:['grievance_procedural_facts: only the closing columns may be set'],
    grievance_procedural_exceptions:['grievance_procedural_exceptions: only the resolution may be recorded'],
    grievance_group_participants:['grievance_group_participants: only a withdrawal may be recorded'],
    grievance_representation_records:['grievance_representation_records: rows are append-only'],
  }
  return expected[table].includes(Reflect.get(error,'message'))
}

export function procedureRuntimeReportComplete(report:ColumnTableReport){
  if(Object.hasOwn(report,'failure')||Object.hasOwn(report,'failedProof'))return false
  if(report.status!=='PASS'||!PROCEDURE_RUNTIME_TABLES.some(table=>table===report.table))return false
  const primary=['grievance_procedure_bindings','grievance_procedural_facts','grievance_procedural_exceptions'].includes(report.table)
  const required=[primary?'PRIMARY_BEFORE_ORIGINAL_ESCALATION_VERIFIED':'FORMAL_AFTER_ORIGINAL_ESCALATION_VERIFIED','REAL_SOURCE_ROWS_AND_PARENT_SHAPE_VERIFIED',
    'AUTHORIZED_SOURCE_OPERATION_AND_AUDIT_ROLLED_BACK','ORIGINAL_HISTORY_BYTES_PRESERVED',
    ...GUARDED_CASE_ACTOR_CLASSES.flatMap(actor=>GUARDED_CASE_PARTIES.flatMap(party=>[
      `${actor}:${party}:LIVE_TENANT_READ_AND_FOREIGN_ISOLATION_VERIFIED`,
      `${actor}:${party}:MISSING_AND_FORGED_CONTEXT_DENIED`,
      `${actor}:${party}:RLS_OWNER_AND_SYSTEM_BYPASS_DENIED`,
      `${actor}:${party}:RAW_PARENT_AND_IDENTITY_MUTATIONS_DENIED`,
    ]))].map(name=>`${report.table}:${name}`)
  return report.cases.length===required.length&&required.every(name=>report.cases.filter(value=>value===name).length===1)
}

export async function prepareProcedureRuntimeFixtures(input:WorkflowRuntimeInput){
  const parties=input.guarded.parties
  assert(parties&&parties.length===2,'PROCEDURE_GENUINE_PARTIES_REQUIRED')
  const harness=openGuardedSessionHarness(input)
  const rules:[StoredRuleSet|undefined,StoredRuleSet|undefined]=[undefined,undefined]
  const bindings:[ProcedureBindingInput|undefined,ProcedureBindingInput|undefined]=[undefined,undefined]
  const sourceCases=new Map<string,NativeProcedureCaseSource>()
  const ids:[Partial<Record<ProcedureRuntimeTable,string>>,Partial<Record<ProcedureRuntimeTable,string>>]=[{},{}]
  const groupCases:[string,string]=['','']
  const groupSupervisoryMandates:[string,string]=['','']
  const seedRows:Partial<Record<ProcedureRuntimeTable,[Row,Row]>>={}
  const day=new Date().toISOString().slice(0,10)
  let primaryPrepared:Promise<void>|undefined,formalPrepared:Promise<void>|undefined,ended=false
  const end=async()=>{if(!ended){ended=true;await harness.end()}}
  const evidenceScope=async<T>(operation:()=>Promise<T>):Promise<T>=>{
    const prior=process.env.EVIDENCE_SEAL_KEY,priorNar=process.env.NAR_SIGNING_SECRET
    process.env.EVIDENCE_SEAL_KEY=SYNTHETIC_CORRESPONDENCE_KEY
    // Original canonical decision proofs sign, persist and verify with this same owned synthetic key.
    process.env.NAR_SIGNING_SECRET=SYNTHETIC_CORRESPONDENCE_KEY
    try{return await operation()}finally{
      if(prior===undefined)delete process.env.EVIDENCE_SEAL_KEY;else process.env.EVIDENCE_SEAL_KEY=prior
      if(priorNar===undefined)delete process.env.NAR_SIGNING_SECRET;else process.env.NAR_SIGNING_SECRET=priorNar
    }
  }
  const history=()=>readFixtureHistory(input.operator,HISTORY)
  const unchanged=(before:Awaited<ReturnType<typeof history>>)=>assertFixtureHistory(input.operator,HISTORY,before,'PROCEDURE_NATIVE_HISTORY_CHANGED')

  const issueScoped=async(party:GuardedCaseParty,caseId:string,holderIndex:number,powers:readonly string[],kind:'executive_office'|'supervisory')=>{
    const holder=kind==='supervisory'?party.party.officer:party.party.executives[holderIndex]
    const issuer=party.party.executives[(holderIndex+1)%3],approver=party.party.executives[(holderIndex+2)%3]
    const id=randomUUID(),command={id,instrumentId:id,organizationId:party.party.organizationId,
      issuerUserId:issuer.userId,holderUserId:holder.userId,kind,powers,scope:{resourceIds:[caseId]},
      sourceInstrument:NATIVE_DECISION_AUTHORITY_SOURCE,effectiveAt:new Date(Date.now()-60000),expiresAt:new Date(Date.now()+86400000)}
    const request=await harness.within(issuer,(_tx,exec)=>requestIssuanceApproval(exec,deps,{...command,namedApproverIds:[approver.userId]}))
    await voteGuardedApproval(harness.within,party.party,request,[approver])
    await harness.within(issuer,(_tx,exec)=>issueMandate(exec,deps,{...command,approvalRequestId:request}))
    await harness.within(holder,(_tx,exec)=>acceptInstrument(exec,{organizationId:party.party.organizationId,
      instrumentType:'mandate',instrumentId:id,holderUserId:holder.userId}))
    return id
  }
  const requireNoProviders=()=>{
    for(const name of ['REDIS_URL','UPSTASH_REDIS_REST_URL','UPSTASH_REDIS_REST_TOKEN','RESEND_API_KEY'])
      assert(!process.env[name],'NATIVE_ROUTE_PROVIDER_CREDENTIALS_MUST_BE_ABSENT')
  }
  const requireResponse=async(response:Response,stage:string)=>{
    assert.equal(response.status,200,`PROCEDURE_ORIGINAL_COMMAND_REFUSED:${stage}`)
    const body:unknown=await response.json()
    assert(body&&typeof body==='object'&&Reflect.get(body,'success')===true,`PROCEDURE_ORIGINAL_COMMAND_RECEIPT_REQUIRED:${stage}`)
    return body
  }
  const moduleAccess=async(party:GuardedCaseParty)=>{
    const contracts=(await input.operator.query<{id:string}>(
      "SELECT id::text FROM commercial_contracts WHERE organization_id=$1 AND status='active' AND effective_date<=now() AND expiration_date>now() ORDER BY id",
      [party.party.organizationId])).rows
    assert.equal(contracts.length,1,'PROCEDURE_SOURCE_OPERATIONAL_CONTRACT_REQUIRED')
    const line=randomUUID()
    // Existing neutral module-admission QA metadata only. No amount, billing operation, financial feature or default grant.
    await input.operator.query(`INSERT INTO contract_line_items(id,contract_id,line_type,feature_key,description,effective_date,expiration_date)
      VALUES($1,$2,'feature_access','grievance_case_suite','Owned native case-module metadata',now()-interval '1 day',now()+interval '1 day')`,[line,contracts[0].id])
    await input.operator.query(`INSERT INTO org_entitlements(organization_id,contract_line_item_id,feature_key,status,expires_at,current_usage)
      VALUES($1,$2,'grievance_case_suite','active',now()+interval '1 day',0)`,[party.party.organizationId,line])
  }
  const preparePrimary=()=>primaryPrepared??=(async()=>{
    requireNoProviders()
    for(const [index,party]of parties.entries()){
      await moduleAccess(party)
      const source=await harness.withinRequest(party.party.handler,()=>createRuleSource(party.party.organizationId,party.party.handler.userId,{
        kind:'policy',title:'Synthetic native procedural policy; invented',edition:'native-fixture-v1',language:'en',
        reference:NATIVE_DECISION_AUTHORITY_SOURCE,effectiveFrom:day,effectiveTo:null,supersedesSourceId:null,
      }))
      const regime=`native-source-${randomUUID()}`
      const draft=await harness.withinRequest(party.party.handler,()=>createRuleSetDraft(party.party.organizationId,party.party.handler.userId,{
        ruleKey:regime,origin:'human_authored',sourceId:source.id,effectiveFrom:day,effectiveTo:null,
        applicability:{regime,procedureRoute:'individual',employerIds:'*',bargainingGroups:'*',classifications:'*'},
        definition:{stages:[{key:FINAL_STAGE,level:1,label:'Synthetic final stage',waivable:false,isFinal:true}],transitions:[],
          clocks:[{key:REFERRAL_CLOCK,kind:'referral_limit',stageKey:FINAL_STAGE,triggerEvent:REFERRAL_EVENT,receiptMode:'occurrence',days:30,
            calendar:{mode:'calendar_days',weekendDays:[0,6],holidays:'not_applicable',rollForward:'none'},holidayCalendarKey:null,pausable:false,
            extension:{permitted:false,mutualAgreementRequired:true,parentParticipationRequired:false,maxTotalCalendarDays:null},sourceClause:'Synthetic native referral clock; no institutional deadline'}],
          requiredDeterminations:[],distinctDecisionMakerPerLevel:false,
          workflow:{statusStages:{draft:FINAL_STAGE,filed:FINAL_STAGE,arbitration:FINAL_STAGE},statusClocks:{draft:[],filed:[],arbitration:[REFERRAL_CLOCK]},
            adjudication:{sourceClause:'Synthetic native referral mechanics',eligibleCategories:['native_referral_eligible'],referralClockKey:REFERRAL_CLOCK,
              determinationAuthority:{power:'case.determine',sourceInstrument:NATIVE_DECISION_AUTHORITY_SOURCE},
              parentApproval:{power:'case.parent',sourceInstrument:NATIVE_DECISION_AUTHORITY_SOURCE,partyRef:'native_parent_fixture',recordingMode:'approved_delegated_signatory'},
              representationAuthority:{power:'case.represent',sourceInstrument:NATIVE_DECISION_AUTHORITY_SOURCE}}}},
      }))
      for(const status of ['reviewed','adopted']as const)await harness.withinRequest(party.party.executives[1],()=>
        transitionRuleSet(party.party.organizationId,{userId:party.party.executives[1].userId,kind:'human'},draft.id,status,'Synthetic native source lifecycle only'))
      rules[index]=draft
      const binding:ProcedureBindingInput={agreementId:null,regime,procedureRoute:'individual',employerRef:null,bargainingGroup:null,
        classification:null,matterCategory:'native_referral_eligible',referenceDay:day,determinations:{}}
      bindings[index]=binding
      await harness.withinRequest(party.party.handler,async tx=>{
        const actor=await getCaseActor()
        const recorded=await recordProcedureBindingIn(tx,{...actor,caseKind:'claim'},party.caseId,binding)
        ids[index].grievance_procedure_bindings=recorded.bindingId
        const missing=await computeGrievanceDeadlineIn(tx,{...actor,caseKind:'claim'},party.caseId,REFERRAL_CLOCK)
        assert.equal(missing.status,'exception','PROCEDURE_REAL_MISSING_TRIGGER_EXCEPTION_REQUIRED')
        // Preserve a real open missing-trigger exception for the primary resolution/rollback proof.
        const fact=await recordProceduralFactIn(tx,{...actor,caseKind:'claim'},party.caseId,'level_hearing',{
          stageKey:FINAL_STAGE,employerDecisionMakerRef:'Synthetic native initial hearing actor',heardOnDay:day,
        })
        ids[index].grievance_procedural_facts=fact.factId
      })
      const exceptions=(await input.operator.query<{id:string}>(
        "SELECT id::text FROM grievance_procedural_exceptions WHERE organization_id=$1 AND case_kind='claim' AND claim_id=$2 AND clock_key=$3 AND status='open' ORDER BY raised_at,id",
        [party.party.organizationId,party.caseId,REFERRAL_CLOCK])).rows
      assert.equal(exceptions.length,1,'PROCEDURE_EXACT_OPEN_EXCEPTION_ROW_REQUIRED')
      ids[index].grievance_procedural_exceptions=exceptions[0].id
    }
  })()
  const createGroup=async(index:number)=>{
    const party=parties[index]
    const {POST:createGroupIntake}=await import('../../app/api/grievances/route')
    const body=await evidenceScope(()=>harness.withinRequest(party.party.member,async()=>requireResponse(await createGroupIntake(
      new NextRequest('http://127.0.0.1/api/grievances',{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({type:'group',title:'Synthetic native group intake',description:'Synthetic native group intake; no institution rules are certified',createOfficialCase:false})}),
      {params:Promise.resolve({})}), 'member_group_intake')))
    const group=z.object({success:z.literal(true),data:z.object({id:z.string().uuid()}).passthrough()}).passthrough().parse(body).data.id
    groupCases[index]=group
    await harness.within(party.party.member,(_tx,exec)=>ensureCaseAuthorityScope(exec,deps,{
      organizationId:party.party.organizationId,actorUserId:party.party.member.userId,caseId:group,
    }))
    // A second, exact resource-scoped supervisory mandate follows the existing approval/acceptance protocol.
    groupSupervisoryMandates[index]=await issueScoped(party,group,0,['read','assign'],'supervisory')
    await harness.within(party.party.officer,(_tx,exec)=>assignCase(exec,deps,{
      organizationId:party.party.organizationId,issuerUserId:party.party.officer.userId,caseId:group,
      assigneeUserId:party.party.handler.userId,effectiveAt:new Date(Date.now()-60000),
    }))
    for(const member of [party.party.member,party.party.classes[0]]){
      const row=await harness.withinRequest(party.party.handler,async()=>addGroupParticipant(await getCaseActor(),group,{
        memberUserId:member.userId,employerPortionRef:'synthetic-native-common-portion',consentForm:'written_signature',
        consentEvidenceRef:'Synthetic native consent record only',consentedAt:new Date().toISOString(),
      }))
      ids[index].grievance_group_participants??=row.participantId
    }
  }
  const formalize=()=>formalPrepared??=(async()=>{
    await preparePrimary()
    const {POST:escalatePrimary}=await import('../../app/api/cases/[caseId]/escalate/route')
    for(const [index,party]of parties.entries()){
      // Only after primary observations: the real trigger recalculates and supersedes the open exception.
      await harness.withinRequest(party.party.handler,async tx=>recordProceduralFactIn(tx,
        {...await getCaseActor(),caseKind:'claim'},party.caseId,'trigger',{
          event:REFERRAL_EVENT,occurredAt:new Date().toISOString(),evidenceRef:'Synthetic native trigger observation',
        }))
      await evidenceScope(()=>harness.withinRequest(party.party.handler,async()=>requireResponse(await escalatePrimary(
        new NextRequest(`http://127.0.0.1/api/cases/${party.caseId}/escalate`,{method:'POST',headers:{'content-type':'application/json'},
          body:JSON.stringify({prepareForFiling:true,notes:'Synthetic native governed continuation; no settlement or institution policy claim'})}),
        {params:Promise.resolve({caseId:party.caseId})}), 'primary_formal_escalation')))
      const formal=(await input.operator.query<{id:string;organization_id:string;represented_member_user_id:string;mirror:string;metadata:Record<string,unknown>}>(
        `SELECT g.id::text,g.organization_id::text,g.represented_member_user_id,s.grievance_mirror_id::text AS mirror,c.metadata
         FROM grievances g JOIN claims c ON c.claim_id=g.id AND c.organization_id=g.organization_id
         JOIN case_authority_scopes s ON s.case_id=c.claim_id AND s.organization_id=c.organization_id WHERE g.id=$1`,[party.caseId])).rows
      assert.equal(formal.length,1,'PROCEDURE_GENUINE_FORMAL_MIRROR_REQUIRED')
      assert.equal(formal[0].organization_id,party.party.organizationId)
      assert.equal(formal[0].represented_member_user_id,party.party.member.userId)
      assert.equal(formal[0].mirror,party.caseId)
      assert.equal(formal[0].metadata.escalatedGrievanceId,party.caseId)
      assert.equal(formal[0].metadata.escalationKernelIdentity,party.caseId)
      ids[index].grievances=party.caseId
      const rule=rules[index];assert(rule,'PROCEDURE_REAL_ADOPTED_SOURCE_REQUIRED')
      const binding=await harness.withinRequest(party.party.handler,async tx=>currentBinding(tx,{...await getCaseActor(),caseKind:'grievance'},party.caseId))
      assert(binding,'PROCEDURE_TRANSFERRED_FORMAL_BINDING_REQUIRED')
      // Office titles and mandates are not primary-handler relationships. Use the ordinary governed assignment command.
      const assignmentIds:string[]=[]
      for(const executive of party.party.executives){
        assignmentIds.push(await harness.within(party.party.officer,(_tx,exec)=>assignCase(exec,deps,{
          organizationId:party.party.organizationId,issuerUserId:party.party.officer.userId,caseId:party.caseId,
          assigneeUserId:executive.userId,relation:'assignee',permissions:[],effectiveAt:new Date(Date.now()-60000),
          auditDetails:{purpose:'Synthetic native case-command mechanics; no institutional adoption'},
        })))
        await harness.withinRequest(executive,async tx=>{
          for(const action of ['case:read_internal','case:transition','case:export_sealed_evidence']as const)
            assert.equal((await decideCase(tx,{...executive,caseId:party.caseId,action})).effect,'allow',
              'PROCEDURE_SOURCE_ASSIGNEE_AUTHORITY_REQUIRED')
        })
      }
      assert.equal(assignmentIds.length,3)
      const issuance=await adoptGuardedIssuanceRule(harness.within,party.party,{domain:'executive_office',operation:'issue',
        issuerCapacities:['executive'],allowedPowers:EXECUTIVE_POWERS,maxTermDays:365,requiresAcceptance:true,requiredIndependentApprovals:1})
      const m0=await issueScoped(party,party.caseId,0,['read','read_internal','transition','export_sealed_evidence','case.determine'],'executive_office')
      const m1=await issueScoped(party,party.caseId,1,['read_internal','transition','approve','external_packet.authorize:low:1','case.parent'],'executive_office')
      const m2=await issueScoped(party,party.caseId,2,['read_internal','transition','case.represent'],'executive_office')
      sourceCases.set(party.caseId,{caseId:party.caseId,bindingId:binding.id,ruleSetId:rule.id,ruleSetVersion:rule.version,sourceId:rule.source.id,
        regime:rule.applicability.regime,procedureRoute:rule.applicability.procedureRoute,referralClockKey:REFERRAL_CLOCK,
        referralTriggerEvent:REFERRAL_EVENT,matterCategory:'native_referral_eligible',authoritySourceInstrument:NATIVE_DECISION_AUTHORITY_SOURCE,
        executiveIssuanceRuleId:issuance.ruleId,executiveMandateIds:[m0,m1,m2],
        executiveAssignmentIds:[assignmentIds[0],assignmentIds[1],assignmentIds[2]],issuer:party.party.executives[0],
        internalRecipient:party.party.handler,approver:party.party.executives[1],member:party.party.member,
        sourceInstrument:{reference:rule.source.reference,sha256:rule.contentDigest},issuerMandateId:m0,authorizerMandateId:m1,issuanceRuleId:issuance.ruleId})
      await createGroup(index)
      const record=await harness.withinRequest(party.party.handler,async()=>recordRepresentation(await getCaseActor(),party.caseId,
        'employer_initiated_filing',{employerRef:'synthetic-native-employer-reference',employerCaseRef:`native-${randomUUID()}`,
          receivedOnDay:day,form:'written',employerAcknowledgementRef:null,summary:'Synthetic native documentary record, not an employer acknowledgement'},null))
      ids[index].grievance_representation_records=record.recordId
    }
  })()
  const sourceForCase=async(caseId:string):Promise<NativeProcedureCaseSource>=>{
    await formalize();const value=sourceCases.get(caseId);assert(value,'PROCEDURE_EXACT_SOURCE_CASE_REQUIRED');return value
  }
  const observe=async(table:ProcedureRuntimeTable)=>{
    if(seedRows[table])return
    const pair:Row[]=[]
    for(const index of [0,1]){
      const rows=(await input.operator.query<{row:Row;ue_v2_ctid:string}>(
        `SELECT to_jsonb(t) AS row,ctid::text AS ue_v2_ctid FROM ${q(table)} t WHERE id=$1`,[ids[index][table]])).rows
      assert.equal(rows.length,1,`PROCEDURE_SOURCE_COMMAND_ROW_REQUIRED:${table}`)
      pair.push({...rows[0].row,ue_v2_ctid:rows[0].ue_v2_ctid})
    }
    seedRows[table]=[pair[0],pair[1]]
  }
  const visible=async(table:ProcedureRuntimeTable,exec:SqlExecutor)=>(await exec.query<{id:string}>(
    `SELECT id::text FROM ${q(table)} WHERE id=ANY($1::uuid[])`,[[ids[0][table],ids[1][table]]])).rows.map(row=>row.id)
  const positive=async(table:ProcedureRuntimeTable,index:number)=>{
    const party=parties[index]
    return evidenceScope(()=>harness.withinRequest(party.party.handler,async tx=>{
      const actor=await getCaseActor()
      if(table==='grievance_procedure_bindings')return recordProcedureBindingIn(tx,{...actor,caseKind:'claim'},party.caseId,bindings[index]!)
      if(table==='grievance_procedural_facts')return recordProceduralFactIn(tx,{...actor,caseKind:'claim'},party.caseId,'level_hearing',{
        stageKey:FINAL_STAGE,employerDecisionMakerRef:'Synthetic native hearing actor',heardOnDay:day,
      })
      if(table==='grievance_procedural_exceptions')return resolveProceduralException({...actor,caseKind:'claim'},party.caseId,
        ids[index][table]!,'Synthetic native explicit human resolution; no deadline is silently changed')
      if(table==='grievance_group_participants')return withdrawGroupParticipant(actor,groupCases[index],ids[index][table]!,{
        reason:'Synthetic native controlled withdrawal and rollback',evidenceRef:'Synthetic native withdrawal reference',
      })
      if(table==='grievance_representation_records')return recordRepresentation(actor,party.caseId,'employer_initiated_filing',{
        employerRef:'synthetic-native-employer-reference',employerCaseRef:`native-${randomUUID()}`,receivedOnDay:day,form:'written',
        employerAcknowledgementRef:null,summary:'Synthetic native documentary append rolled back with its audit'},null)
      const {PATCH:changeFormalStatus}=await import('../../app/api/grievances/[id]/status/route')
      const response=await changeFormalStatus(new NextRequest(`http://127.0.0.1/api/grievances/${party.caseId}/status`,{
        method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({status:'filed',notes:'Synthetic native transition and rollback',dispositionBasis:'ordinary'}),
      }),{params:Promise.resolve({id:party.caseId})})
      return requireResponse(response,'formal_status_and_audit_rollback')
    },{rollback:true}))
  }
  const qualifyTable=async(table:ProcedureRuntimeTable):Promise<ColumnTableReport>=>{
    const cases:string[]=[]
    const mark=(name:string)=>{const value=`${table}:${name}`;assert(!cases.includes(value));cases.push(value)}
    const primary=['grievance_procedure_bindings','grievance_procedural_facts','grievance_procedural_exceptions'].includes(table)
    try{
      if(primary){await preparePrimary();const count=(await input.operator.query<{count:string}>('SELECT count(*)::text AS count FROM grievances WHERE id=ANY($1::uuid[])',[parties.map(p=>p.caseId)])).rows[0].count
        assert.equal(count,'0','PROCEDURE_PRIMARY_PHASE_REQUIRED');mark('PRIMARY_BEFORE_ORIGINAL_ESCALATION_VERIFIED')}
      else{await formalize();mark('FORMAL_AFTER_ORIGINAL_ESCALATION_VERIFIED')}
      await observe(table);mark('REAL_SOURCE_ROWS_AND_PARENT_SHAPE_VERIFIED')
      const before=await history()
      for(const [index,party]of parties.entries()){
        for(const [classIndex,actor]of party.party.classes.entries()){
          const actorClass=GUARDED_CASE_ACTOR_CLASSES[classIndex],label=`${actorClass}:${GUARDED_CASE_PARTIES[index]}`
          await harness.within(actor,async(_tx,exec)=>{const rows=await visible(table,exec);assert(rows.includes(ids[index][table]!));assert(!rows.includes(ids[1-index][table]!))},{actorClass})
          mark(`${label}:LIVE_TENANT_READ_AND_FOREIGN_ISOLATION_VERIFIED`)
          for(const missing of ['user','org','bearer']as const)await harness.within(actor,async(_tx,exec)=>assert.equal((await visible(table,exec)).length,0),{actorClass,missing})
          await harness.within(actor,async(_tx,exec)=>assert.equal((await visible(table,exec)).length,0),{actorClass,foreignOrg:parties[1-index].party.organizationId})
          mark(`${label}:MISSING_AND_FORGED_CONTEXT_DENIED`)
          await assert.rejects(harness.within(actor,async(_tx,exec)=>{await exec.query('SET LOCAL row_security=off',[]);await exec.query(`SELECT id FROM ${q(table)}`,[])},{actorClass}),exactDenied)
          for(const role of ['ue_v2_owner','union_eyes_system'])await assert.rejects(harness.within(actor,(_tx,exec)=>exec.query(`SET LOCAL ROLE "${role}"`,[]),{actorClass}),exactDenied)
          await unchanged(before);mark(`${label}:RLS_OWNER_AND_SYSTEM_BYPASS_DENIED`)
          const columns=primary?['organization_id','claim_id']:table==='grievances'?['organization_id','created_by','grievant_id','represented_member_user_id','source_system','external_case_id']:
            ['organization_id','grievance_id']
          for(const column of columns){
            const foreign=column==='organization_id'?parties[1-index].party.organizationId:
              ['created_by','grievant_id','represented_member_user_id'].includes(column)?party.party.classes[0].userId:
              ['source_system','external_case_id'].includes(column)?'synthetic-refused-identity-change':
              table==='grievance_group_participants'?groupCases[1-index]:parties[1-index].caseId
            let refused=false
            try {
              await harness.within(actor,async(_tx,exec)=>{
                const result=await exec.query(`UPDATE ${q(table)} SET "${column}"=$1 WHERE id=$2 RETURNING id`,[foreign,ids[index][table]])
                assert.equal(result.rows.length,0,'PROCEDURE_RAW_FOREIGN_PARENT_WRITE_OCCURRED')
                refused=true
              },{actorClass,rollback:true})
            } catch(error){assert(procedureParentMutationRefused(table,error),'PROCEDURE_UNREVIEWED_PARENT_REFUSAL');refused=true}
            assert(refused);await unchanged(before)
          }
          mark(`${label}:RAW_PARENT_AND_IDENTITY_MUTATIONS_DENIED`)

        }
        await positive(table,index);await unchanged(before)
      }
      mark('AUTHORIZED_SOURCE_OPERATION_AND_AUDIT_ROLLED_BACK');await unchanged(before);mark('ORIGINAL_HISTORY_BYTES_PRESERVED')
      const report:ColumnTableReport={table,status:'PASS',cases};assert(procedureRuntimeReportComplete(report));return report
    }catch(error){return{table,status:'FAIL',cases,failure:failureSummary(error,['PROCEDURE_PRIMARY_PHASE_REQUIRED','PROCEDURE_ORIGINAL_COMMAND_REFUSED','PROCEDURE_GENUINE_FORMAL_MIRROR_REQUIRED'])}}
  }
  const provenance=()=>({
    qualification:'SYNTHETIC_NATIVE_MECHANICS_NOT_INSTITUTIONAL_ADOPTION',
    cases:[...sourceCases.values()].map(value=>({caseId:value.caseId,bindingId:value.bindingId,
      ruleSetId:value.ruleSetId,ruleSetVersion:value.ruleSetVersion,sourceId:value.sourceId,
      sourceInstrument:value.sourceInstrument,executiveIssuanceRuleId:value.executiveIssuanceRuleId,
      executiveMandateIds:value.executiveMandateIds,executiveAssignmentIds:value.executiveAssignmentIds})),
    groupCases:groupCases.map((caseId,index)=>({caseId,supervisoryMandateId:groupSupervisoryMandates[index],
      organizationId:parties[index].party.organizationId})),
  })
  return{preparePrimary,formalize,sourceForCase,qualifyTable,seedRows,provenance,end}
}
