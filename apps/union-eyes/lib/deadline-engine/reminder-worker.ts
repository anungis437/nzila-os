import {sqlIn} from '@/lib/db/sql-in'
/** Durable deadline delivery: commit the claimed/frozen intent BEFORE external I/O. Each dispatch revalidates live
 * source/recipient authority under its writer locks through provider callback and final settlement. Stable provider
 * keys support bounded replay; uncertain outcomes outside that contract require reconciliation, never a fresh key. */
import {AuthorityStoreError} from '@/lib/authority/store/executor'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { withSystemContext,type RLSTx } from '@/lib/db/with-rls-context'
import { correspondenceEmailKey } from '@/lib/correspondence/email-intent'
import { writeDeadlineAuditEvent } from './audit'
import { sweepPendingAssignmentConvergence } from './assignment-sync'
import { buildDeadlineMail,submitDeadlineIntent,type FrozenDeadlineDeliveryOutcome } from './email-adapter'
import { issueDeadlineReminderCapability,readDeadlineReminderContext } from './recipient-authority'
import { DEADLINE_EMAIL_RETRY_WINDOW_MS,deadlineCapabilityHash,deadlineDeliveryRetryAllowed,sealDeadlineDeliveryIntent,verifyDeadlineDeliveryIntent,type DeadlineDeliveryIntent,type ReminderIntentRow } from './delivery-intent'
import type { WorkerRunResult } from './types'
interface ClaimedReminderRow extends ReminderIntentRow {
  recipient_email:string;recipient_locale:string;message_subject:string;reminder_kind:string;offset_days:number;
  scheduled_for:Date|string;timezone:string;attempt_count:number;max_attempts:number;delivery_intent:unknown;
  status:string;lease_owner:string|null;lease_expires_at:Date|string|null
}
export interface RunReminderWorkerConfig {
  workerInstance?:string;maxBatch?:number;leaseMs?:number;now?:()=>Date;
  claimUrlBuilder?:(row:ClaimedReminderRow,caseId:string|null)=>string;
  /** Server-owned transport seam. Production always uses documented Resend deduplication; no HTTP body selects it. */
  delivery?:{submit:(intent:DeadlineDeliveryIntent)=>Promise<FrozenDeadlineDeliveryOutcome>;supportsIdempotency:boolean};
  afterSubmission?:(intent:DeadlineDeliveryIntent,outcome:FrozenDeadlineDeliveryOutcome)=>Promise<void>;
}
const rows=async<T>(tx:RLSTx,statement:ReturnType<typeof sql>):Promise<T[]>=>{const result=await tx.execute(statement) as unknown;return Array.isArray(result)?result as T[]:(result as {rows?:T[]}).rows??[]}
export async function runDeadlineReminderWorker(config:RunReminderWorkerConfig={}):Promise<WorkerRunResult> {
  const runId=randomUUID(),worker=config.workerInstance??`deadline-worker-${runId.slice(0,8)}`,clock=config.now??(()=>new Date()),started=clock(),maxBatch=Math.min(25,Math.max(1,config.maxBatch??5)),leaseMs=config.leaseMs??60000
  const key=correspondenceEmailKey(),delivery=config.delivery??{submit:submitDeadlineIntent,supportsIdempotency:true}
  const counters={examined:0,claimed:0,sent:0,transientFailures:0,permanentFailures:0,deadLettered:0,leasesRecovered:0,cancelledSkipped:0}
  const audit=(tx:RLSTx,row:Pick<ClaimedReminderRow,'id'|'source_table'|'source_deadline_id'|'organization_id'>,eventType:Parameters<typeof writeDeadlineAuditEvent>[0]['eventType'],metadata:Record<string,string|number|boolean|null>={})=>writeDeadlineAuditEvent({organizationId:row.organization_id,sourceTable:row.source_table as 'claim_deadlines'|'grievance_deadlines',sourceDeadlineId:row.source_deadline_id,reminderId:row.id,eventType,actorType:'worker',actorId:worker,correlationId:runId,metadata},tx)
  const lockAudit=(tx:RLSTx,organizationId:string)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`audit_logs:${organizationId}`},0))`)
  async function execution(tx:RLSTx,row:ClaimedReminderRow,outcome:string,code:string|null,duration=0,providerId:string|null=null){
    await tx.execute(sql`INSERT INTO deadline_reminder_executions(reminder_id,attempt_number,outcome,provider,provider_message_id,error_code,error_message,duration_ms,worker_instance,correlation_id)
      VALUES(${row.id}::uuid,${row.attempt_count},${outcome},${providerId?'resend':null},${providerId},${code},${code},${duration},${worker},${runId})`)
  }
  async function stop(tx:RLSTx,row:ClaimedReminderRow,reason:string,review=false){
    await execution(tx,row,review?'permanent_failure':'skipped_cancelled',reason)
    await tx.execute(sql`UPDATE deadline_reminders SET status=${review?'failed':'cancelled'},cancelled_reason=${review?null:reason},last_error_code=${reason},last_error_message=${reason},lease_owner=NULL,lease_expires_at=NULL
      WHERE id=${row.id}::uuid AND organization_id=${row.organization_id}::uuid AND status='claimed' AND lease_owner=${worker} AND attempt_count=${row.attempt_count}`)
    await audit(tx,row,review?'reminder.failed_permanent':'reminder.superseded_at_dispatch',{reason,attempt_number:row.attempt_count,reconciliation_required:review})
    if(review)counters.permanentFailures++;else counters.cancelledSkipped++
  }
  await withSystemContext(()=>sweepPendingAssignmentConvergence({type:'worker',id:worker},{maxTasks:25}))
  // Phase1 commits real claim/start and the exact provider envelope before any send. Recovery never invents another key.
  const selected=await withSystemContext(async tx=>{
    const dueOrganizations=await rows<{organization_id:string}>(tx,sql`SELECT organization_id FROM deadline_reminders WHERE (status='pending' AND scheduled_for<=clock_timestamp()) OR (status='claimed' AND lease_expires_at<=clock_timestamp()) GROUP BY organization_id ORDER BY min(coalesce(lease_expires_at,scheduled_for)),organization_id LIMIT 25`)
    const organizations=dueOrganizations.map(row=>row.organization_id).sort()
    if(!organizations.length)return []
    // Canonical source writers append audit before retiring queue rows. Acquire those existing partition locks first,
    // so this short claim-only transaction cannot hold a reminder row while waiting behind its writer's audit lock.
    for(const organizationId of organizations)await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`audit_logs:${organizationId}`},0))`)
    const recovered=await rows<ClaimedReminderRow>(tx,sql`WITH expired AS(SELECT id FROM deadline_reminders WHERE ${sqlIn(sql`organization_id`, organizations)} AND status='claimed' AND lease_expires_at<=clock_timestamp() ORDER BY lease_expires_at,id FOR UPDATE SKIP LOCKED LIMIT 200)
      UPDATE deadline_reminders r SET status='pending',lease_owner=NULL,lease_expires_at=NULL FROM expired WHERE r.id=expired.id RETURNING r.*`)
    counters.leasesRecovered=recovered.length;for(const row of recovered)await audit(tx,row,'reminder.lease_recovered')
    const selected=await rows<ClaimedReminderRow>(tx,sql`WITH due AS(SELECT id FROM deadline_reminders WHERE ${sqlIn(sql`organization_id`, organizations)} AND status='pending' AND scheduled_for<=clock_timestamp() ORDER BY scheduled_for,id FOR UPDATE SKIP LOCKED LIMIT ${maxBatch})
      UPDATE deadline_reminders r SET status='claimed',lease_owner=${worker},lease_expires_at=clock_timestamp()+(${leaseMs}::text||' milliseconds')::interval,attempt_count=attempt_count+1 FROM due WHERE r.id=due.id RETURNING r.*`)
    counters.examined=selected.length;counters.claimed=selected.length;
    for(const row of selected)await audit(tx,row,'reminder.claimed',{attempt_number:row.attempt_count,phase:'lease_committed'})
    return selected
  })
  const claimed:ClaimedReminderRow[]=[]
  // Claim-row locks are released before acquiring the verifier's principal/resource locks. Freeze is a separate
  // committed phase so it cannot invert the source writers' lock order or lose its provider bytes after a crash.
  for(const snapshot of selected){
    // Legacy capability admission is planning only. Commit its case/source locks and exact audit receipt before
    // any dispatch verifier acquires recipient-principal locks in the following transaction.
    const admitted=await withSystemContext(async tx=>{
      const [current]=await rows<ClaimedReminderRow>(tx,sql`SELECT * FROM deadline_reminders WHERE id=${snapshot.id}::uuid AND organization_id=${snapshot.organization_id}::uuid AND status='claimed' AND lease_owner=${worker} AND attempt_count=${snapshot.attempt_count}`)
      if(!current)return false
      if(current.authority_capability)return true
      try{await issueDeadlineReminderCapability(tx,{reminderId:current.id});return true}catch(error){
        if(!(error instanceof AuthorityStoreError)||error.code!=='DENIED')throw error
        const [reread]=await rows<ClaimedReminderRow>(tx,sql`SELECT * FROM deadline_reminders WHERE id=${snapshot.id}::uuid AND organization_id=${snapshot.organization_id}::uuid AND status='claimed' AND lease_owner=${worker} AND attempt_count=${snapshot.attempt_count}`)
        if(!reread)return false
        if(reread.authority_capability)return true
        await lockAudit(tx,snapshot.organization_id)
        const [denied]=await rows<ClaimedReminderRow>(tx,sql`SELECT * FROM deadline_reminders WHERE id=${snapshot.id}::uuid AND organization_id=${snapshot.organization_id}::uuid AND status='claimed' AND lease_owner=${worker} AND attempt_count=${snapshot.attempt_count} FOR UPDATE`)
        if(denied&&!denied.authority_capability)await stop(tx,denied,'DEADLINE_SOURCE_OR_RECIPIENT_REVOKED')
        return false
      }
    })
    if(!admitted)continue
    const frozen=await withSystemContext(async tx=>{
      const [current]=await rows<ClaimedReminderRow>(tx,sql`SELECT * FROM deadline_reminders WHERE id=${snapshot.id}::uuid AND organization_id=${snapshot.organization_id}::uuid AND status='claimed' AND lease_owner=${worker} AND attempt_count=${snapshot.attempt_count}`)
      const capability=current?.authority_capability
      if(!capability)return null
      const context=await readDeadlineReminderContext(tx,{reminderId:snapshot.id,capability})
      await lockAudit(tx,snapshot.organization_id)
      const [row]=await rows<ClaimedReminderRow>(tx,sql`SELECT * FROM deadline_reminders WHERE id=${snapshot.id}::uuid AND organization_id=${snapshot.organization_id}::uuid AND status='claimed' AND lease_owner=${worker} AND attempt_count=${snapshot.attempt_count} FOR UPDATE`)
      if(!row)return null

      if(!row.authority_capability){await stop(tx,row,'REMINDER_CAPABILITY_REQUIRED',true);return null}
      if(!context.allowed||!context.recipientEmail||!context.caseId||!context.dueAt){await stop(tx,row,context.reason??'DEADLINE_AUTHORITY_REVOKED');return null}
      if(!row.delivery_intent){
        const [server]=await rows<{started_at:Date|string}>(tx,sql`SELECT date_trunc('milliseconds',clock_timestamp()) AS started_at`)
        const first=new Date(server.started_at),due=new Date(context.dueAt)
        const input={purpose:'deadline_reminder_email_v1' as const,version:1 as const,reminderId:row.id,organizationId:row.organization_id,sourceTable:row.source_table as 'claim_deadlines'|'grievance_deadlines',sourceDeadlineId:row.source_deadline_id,caseId:context.caseId,dueAt:due.toISOString(),
          recipientUserId:row.recipient_user_id!,recipientRole:row.recipient_role,recipientEmailHash:row.recipient_email_hash,authorityCapabilityHash:deadlineCapabilityHash(row.authority_capability),createdAt:first.toISOString(),expiresAt:new Date(first.getTime()+DEADLINE_EMAIL_RETRY_WINDOW_MS).toISOString(),provider:'resend' as const,
          mail:buildDeadlineMail({recipientEmail:context.recipientEmail,recipientLocale:context.recipientLocale??row.recipient_locale,subject:row.message_subject,correlationId:runId,daysToDeadline:Math.round((due.getTime()-first.getTime())/86400000),deadlineKind:'deadline',claimUrl:config.claimUrlBuilder?.(row,context.caseId)??`${process.env.NEXT_PUBLIC_APP_URL??'https://unioneyes.app'}/dashboard/${row.source_table==='claim_deadlines'?'claims':'grievances'}/${context.caseId}`,organizationId:row.organization_id})}
        const intent=sealDeadlineDeliveryIntent(input,key)
        await tx.execute(sql`UPDATE deadline_reminders SET first_dispatch_at=${first.toISOString()}::timestamptz,delivery_intent=${JSON.stringify(intent)}::jsonb
          WHERE id=${row.id}::uuid AND organization_id=${row.organization_id}::uuid AND status='claimed' AND lease_owner=${worker} AND first_dispatch_at IS NULL AND delivery_intent IS NULL`)
        row.first_dispatch_at=first;row.delivery_intent=intent
      }
      let intent:DeadlineDeliveryIntent
      try{intent=verifyDeadlineDeliveryIntent(row.delivery_intent,row,key)}catch{await stop(tx,row,'INVALID_FROZEN_DEADLINE_INTENT',true);return null}
      if(row.attempt_count>row.max_attempts){await stop(tx,row,'ATTEMPT_LIMIT_RECONCILE',true);return null}
      if(!deadlineDeliveryRetryAllowed(intent,clock())){await stop(tx,row,'PROVIDER_WINDOW_EXPIRED_RECONCILE',true);return null}
      if(!delivery.supportsIdempotency&&row.attempt_count>1){await stop(tx,row,'NONDEDUPLICATING_PROVIDER_RECONCILE',true);return null}
      await audit(tx,row,'reminder.claimed',{attempt_number:row.attempt_count,intent_hash:deadlineCapabilityHash(intent.seal)})
      return row
    })
    if(frozen)claimed.push(frozen)
  }
  // Phase2 holds the live verifier's resource/principal/source locks through the bounded provider callback AND outcome.
  for(const snapshot of claimed){
    await withSystemContext(async tx=>{
      const context=await readDeadlineReminderContext(tx,{reminderId:snapshot.id,capability:snapshot.authority_capability!})
      await lockAudit(tx,snapshot.organization_id)
      const [row]=await rows<ClaimedReminderRow>(tx,sql`SELECT * FROM deadline_reminders WHERE id=${snapshot.id}::uuid AND organization_id=${snapshot.organization_id}::uuid AND status='claimed' AND lease_owner=${worker} AND attempt_count=${snapshot.attempt_count} FOR UPDATE`)
      if(!row)return
      if(!context.allowed||!context.recipientEmail){await stop(tx,row,context.reason??'DEADLINE_AUTHORITY_REVOKED');return}
      let intent:DeadlineDeliveryIntent
      try{intent=verifyDeadlineDeliveryIntent(row.delivery_intent,row,key)}catch{await stop(tx,row,'INVALID_FROZEN_DEADLINE_INTENT',true);return}
      if(!deadlineDeliveryRetryAllowed(intent,clock())){await stop(tx,row,'PROVIDER_WINDOW_EXPIRED_RECONCILE',true);return}
      if(intent.mail.to!==context.recipientEmail||intent.caseId!==context.caseId||intent.dueAt!==context.dueAt){await stop(tx,row,'RECIPIENT_OR_PARENT_CHANGED');return}
      const began=Date.now();let outcome:FrozenDeadlineDeliveryOutcome
      try{outcome=await delivery.submit(intent)}catch{outcome={kind:'uncertain',provider:'resend',code:'OUTCOME_UNKNOWN',message:'Provider acceptance could not be confirmed'}}
      await config.afterSubmission?.(intent,outcome) // An actual crash here leaves the COMMITTED first-phase intent for safe recovery.
      if(outcome.kind==='sent'){
        await execution(tx,row,'sent',null,Date.now()-began,outcome.providerMessageId)
        await tx.execute(sql`UPDATE deadline_reminders SET status='sent',sent_at=clock_timestamp(),provider='resend',provider_message_id=${outcome.providerMessageId},last_error_code=NULL,last_error_message=NULL,lease_owner=NULL,lease_expires_at=NULL
          WHERE id=${row.id}::uuid AND organization_id=${row.organization_id}::uuid AND status='claimed' AND lease_owner=${worker} AND attempt_count=${row.attempt_count}`)
        await audit(tx,row,'reminder.sent',{attempt_number:row.attempt_count,provider_message_id:outcome.providerMessageId});counters.sent++;return
      }
      const uncertain=outcome.kind==='uncertain',transient=outcome.kind==='transient_failure'||uncertain
      const code=uncertain?'OUTCOME_UNKNOWN':outcome.kind==='disabled'?'EMAIL_DISABLED':outcome.code??'PROVIDER_REJECTED'
      const retry=transient&&delivery.supportsIdempotency&&deadlineDeliveryRetryAllowed(intent,clock())&&row.attempt_count<row.max_attempts
      await execution(tx,row,transient?'transient_failure':'permanent_failure',code,Date.now()-began)
      const review=uncertain&&!retry
      await tx.execute(sql`UPDATE deadline_reminders SET status=${retry?'pending':review?'failed':'dead_letter'},last_error_code=${review?'OUTCOME_UNKNOWN_RECONCILE':code},last_error_message=${review?'Provider acceptance requires reconciliation':code},lease_owner=NULL,lease_expires_at=NULL,dead_lettered_at=${!retry&&!review?sql`clock_timestamp()`:sql`NULL`}
        WHERE id=${row.id}::uuid AND organization_id=${row.organization_id}::uuid AND status='claimed' AND lease_owner=${worker} AND attempt_count=${row.attempt_count}`)
      await audit(tx,row,retry?'reminder.failed_transient':review?'reminder.failed_permanent':'reminder.dead_lettered',{attempt_number:row.attempt_count,reason:code,will_retry:retry,reconciliation_required:review})
      if(transient)counters.transientFailures++;else counters.permanentFailures++;if(!retry&&!review)counters.deadLettered++
    })
  }
  const finished=clock();return {runId,workerInstance:worker,correlationId:runId,startedAt:started.toISOString(),finishedAt:finished.toISOString(),durationMs:finished.getTime()-started.getTime(),...counters}
}
