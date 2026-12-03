/** Replanning must not replace a frozen, possibly accepted provider envelope with a fresh identity. */
import {sql} from 'drizzle-orm'
import type {RLSTx} from '@/lib/db/with-rls-context'
import type {RecipientSnapshot} from './types'
export interface FrozenReminderPlan {id:string;recipient_user_id:string|null;recipient_role:string;recipient_email_hash:string;offset_days:number;reminder_kind:string;scheduled_for:Date|string;timezone:string;due_at:string}
export async function frozenReminderPlansIn(tx:RLSTx,input:{organizationId:string;sourceTable:string;sourceDeadlineId:string}):Promise<FrozenReminderPlan[]>{
 return await tx.execute(sql`SELECT id,recipient_user_id,recipient_role,recipient_email_hash,offset_days,reminder_kind,scheduled_for,timezone,delivery_intent->>'dueAt' AS due_at FROM deadline_reminders
   WHERE organization_id=${input.organizationId}::uuid AND source_table=${input.sourceTable} AND source_deadline_id=${input.sourceDeadlineId}::uuid
     AND (status IN('pending','claimed','failed','dead_letter') OR(status='sent' AND sent_at>clock_timestamp()-interval '24 hours')) AND first_dispatch_at IS NOT NULL AND delivery_intent IS NOT NULL FOR UPDATE`) as unknown as FrozenReminderPlan[]
}
export function sameFrozenReminderPlan(old:FrozenReminderPlan,planned:{recipient:RecipientSnapshot;offsetDays:number;scheduledFor:Date},kind:string,timeZone:string,emailHash:string,dueAt:Date){
 return old.due_at===dueAt.toISOString()&&old.recipient_user_id===planned.recipient.userId&&old.recipient_role===planned.recipient.role&&old.recipient_email_hash===emailHash&&old.offset_days===planned.offsetDays&&old.reminder_kind===kind&&old.timezone===timeZone
   &&(kind==='overdue'||new Date(old.scheduled_for).getTime()===planned.scheduledFor.getTime())
}

export async function lockReminderPlanAuditIn(tx:RLSTx,organizationId:string){await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`audit_logs:${organizationId}`},0))`)}
