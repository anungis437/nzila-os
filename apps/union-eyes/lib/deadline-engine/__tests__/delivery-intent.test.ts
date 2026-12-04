import {createHash} from 'node:crypto'
import {describe,expect,it} from 'vitest'
import {DEADLINE_EMAIL_RETRY_WINDOW_MS,deadlineCapabilityHash,deadlineDeliveryRetryAllowed,sealDeadlineDeliveryIntent,verifyDeadlineDeliveryIntent,type ReminderIntentRow} from '../delivery-intent'
const key='controlled-deadline-seal-key-0000000000000000',createdAt='2026-11-29T12:00:00.123Z',cap='controlled-issued-authority-capability',email='member@example.test'
const row:ReminderIntentRow={id:'11111111-1111-4111-8111-111111111111',organization_id:'22222222-2222-4222-8222-222222222222',source_table:'claim_deadlines',source_deadline_id:'33333333-3333-4333-8333-333333333333',recipient_user_id:'controlled-member',recipient_role:'grievor',recipient_email_hash:createHash('sha256').update(email).digest('hex'),authority_capability:cap,first_dispatch_at:createdAt}
const input={purpose:'deadline_reminder_email_v1' as const,version:1 as const,reminderId:row.id,organizationId:row.organization_id,sourceTable:'claim_deadlines' as const,sourceDeadlineId:row.source_deadline_id,caseId:'44444444-4444-4444-8444-444444444444',dueAt:'2026-11-28T23:59:00.000Z',recipientUserId:row.recipient_user_id!,recipientRole:row.recipient_role,recipientEmailHash:row.recipient_email_hash,authorityCapabilityHash:deadlineCapabilityHash(cap),createdAt,expiresAt:new Date(Date.parse(createdAt)+DEADLINE_EMAIL_RETRY_WINDOW_MS).toISOString(),provider:'resend' as const,mail:{from:'sender@example.test',to:email,subject:'Controlled reminder',html:'<p>Controlled fixture</p>',text:'Controlled fixture'}}
describe('durable exact deadline envelope',()=>{
  it('retains stable provider identity and exact bytes after serialization',()=>{
    const intent=sealDeadlineDeliveryIntent(input,key);expect(verifyDeadlineDeliveryIntent(JSON.parse(JSON.stringify(intent)),row,key)).toEqual(intent);expect(sealDeadlineDeliveryIntent(input,key)).toEqual(intent)
  })
  it.each(['claim_deadlines','grievance_deadlines'] as const)('binds the real %s source namespace into the sealed provider key',sourceTable=>{
    const intent=sealDeadlineDeliveryIntent({...input,sourceTable},key);expect(verifyDeadlineDeliveryIntent(intent,{...row,source_table:sourceTable},key)).toEqual(intent)
    const other=sealDeadlineDeliveryIntent({...input,sourceTable:sourceTable==='claim_deadlines'?'grievance_deadlines':'claim_deadlines'},key);expect(intent.idempotencyKey).not.toBe(other.idempotencyKey)
  })
  it.each(['organization_id','source_table','source_deadline_id','recipient_user_id','recipient_role','recipient_email_hash','authority_capability','first_dispatch_at'] as const)('refuses changed durable binding %s',field=>{
    expect(()=>verifyDeadlineDeliveryIntent(sealDeadlineDeliveryIntent(input,key),{...row,[field]:'changed'},key)).toThrow()
  })
  it('refuses destination, body, case, key or seal tampering',()=>{
    const intent=sealDeadlineDeliveryIntent(input,key)
    for(const changed of [{...intent,caseId:row.id},{...intent,idempotencyKey:intent.idempotencyKey+'x'},{...intent,mail:{...intent.mail,text:'changed'}},{...intent,mail:{...intent.mail,to:'other@example.test'}},{...intent,seal:'0'.repeat(64)}])expect(()=>verifyDeadlineDeliveryIntent(changed,row,key)).toThrow()
  })
  it('uses a strict bounded interval and refuses invalid or earlier clocks',()=>{
    const intent=sealDeadlineDeliveryIntent(input,key);expect(deadlineDeliveryRetryAllowed(intent,new Date(createdAt))).toBe(true);expect(deadlineDeliveryRetryAllowed(intent,new Date(Date.parse(intent.expiresAt)-1))).toBe(true)
    for(const now of [new Date(intent.expiresAt),new Date(Date.parse(createdAt)-1),new Date('invalid')])expect(deadlineDeliveryRetryAllowed(intent,now)).toBe(false)
  })
})
