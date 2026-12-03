/** Immutable provider envelope on the existing reminder row. Bounded provider deduplication is not external exactly-once. */
import { createHash,createHmac,timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { canonicalPythonJson } from '@/lib/audit/canonical-audit-chain'
export const DEADLINE_EMAIL_RETRY_WINDOW_MS=23*60*60*1000
const id=z.string().uuid(),sha=z.string().regex(/^[a-f0-9]{64}$/)
const schema=z.object({purpose:z.literal('deadline_reminder_email_v1'),version:z.literal(1),reminderId:id,organizationId:id,
  sourceTable:z.enum(['claim_deadlines','grievance_deadlines']),sourceDeadlineId:id,caseId:id,dueAt:z.string().datetime(),
  recipientUserId:z.string().min(1).max(255),recipientRole:z.string().min(1).max(120),recipientEmailHash:sha,authorityCapabilityHash:sha,
  createdAt:z.string().datetime(),expiresAt:z.string().datetime(),provider:z.literal('resend'),idempotencyKey:z.string().min(1).max(256),
  mail:z.object({from:z.string().min(1).max(500),to:z.string().email().max(320),subject:z.string().min(1).max(600),html:z.string().min(1).max(12000),text:z.string().min(1).max(6000)}).strict(),seal:sha}).strict()
export type DeadlineDeliveryIntent=z.infer<typeof schema>
export interface ReminderIntentRow {id:string;organization_id:string;source_table:string;source_deadline_id:string;recipient_user_id:string|null;recipient_role:string;recipient_email_hash:string;authority_capability:string|null;first_dispatch_at:Date|string|null}
const digest=(value:string)=>createHash('sha256').update(value).digest('hex')
export function sealDeadlineDeliveryIntent(input:Omit<DeadlineDeliveryIntent,'seal'|'idempotencyKey'>,key:string):DeadlineDeliveryIntent {
  const unsigned={...input,idempotencyKey:`ue-deadline/${input.reminderId}/${digest(canonicalPythonJson(input)).slice(0,40)}`}
  return schema.parse({...unsigned,seal:createHmac('sha256',key).update('deadline-email/1\n'+canonicalPythonJson(unsigned)).digest('hex')})
}
export function verifyDeadlineDeliveryIntent(value:unknown,row:ReminderIntentRow,key:string):DeadlineDeliveryIntent {
  const input=schema.parse(value)
  if(!row.first_dispatch_at||!row.authority_capability||input.reminderId!==row.id||input.organizationId!==row.organization_id||input.sourceTable!==row.source_table||input.sourceDeadlineId!==row.source_deadline_id
    ||input.recipientUserId!==row.recipient_user_id||input.recipientRole!==row.recipient_role||input.recipientEmailHash!==row.recipient_email_hash||digest(input.mail.to.trim().toLowerCase())!==row.recipient_email_hash
    ||input.authorityCapabilityHash!==digest(row.authority_capability)||input.createdAt!==new Date(row.first_dispatch_at).toISOString()
    ||Date.parse(input.expiresAt)!==Date.parse(input.createdAt)+DEADLINE_EMAIL_RETRY_WINDOW_MS)throw new Error('Deadline provider intent binding changed')
  const {seal,idempotencyKey,...unsigned}=input;const expected=sealDeadlineDeliveryIntent(unsigned,key)
  if(idempotencyKey!==expected.idempotencyKey||!timingSafeEqual(Buffer.from(seal,'hex'),Buffer.from(expected.seal,'hex')))throw new Error('Deadline provider intent seal invalid')
  return input
}
export function deadlineDeliveryRetryAllowed(intent:DeadlineDeliveryIntent,now:Date){return Number.isFinite(now.getTime())&&now.getTime()>=Date.parse(intent.createdAt)&&now.getTime()<Date.parse(intent.expiresAt)}
export const deadlineCapabilityHash=digest
