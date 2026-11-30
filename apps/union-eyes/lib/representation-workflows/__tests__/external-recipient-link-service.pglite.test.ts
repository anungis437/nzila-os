/** Real canonical SQL/ledger/constructor behind production service calls.
 * Only transaction adapter/audit transport are explicit component ports;
 * assignment setup and schema remain fixture-only, not native qualification. */
import {randomUUID} from 'node:crypto'
import {beforeAll,afterAll,it,expect,vi} from 'vitest'
import type {RLSTx} from '@/lib/db/with-rls-context'
import {externalRecipientLinkFixture} from '@/db/auth/external-recipient-link-testkit'
import {externalRecipientSharingCode} from '../external-recipient-code'
const state=vi.hoisted(()=>({failAudit:false}))
vi.mock('@/lib/db/with-rls-context',()=>({withRLSContext:()=>{throw Error('This test uses its explicit canonical SQL fixture transaction')}}))
vi.mock('@/lib/authority/store/route-adapter',()=>({drizzleExecutor:(tx:unknown)=>tx}))
vi.mock('@/lib/audit/atomic-audit',()=>({persistAtomicAudit:async(tx:{query:(sql:string,values:unknown[])=>Promise<unknown>},v:{organizationId:string;userId:string;resourceType:string;resourceId:string;action:string;details:unknown})=>{
 if(state.failAudit)throw Error('controlled canonical audit port failure')
 await tx.query(`INSERT INTO public.audit_logs(id,audit_id,created_at,updated_at,organization_id,user_id,resource_type,resource_id,action,details)
  VALUES(gen_random_uuid(),gen_random_uuid(),clock_timestamp(),clock_timestamp(),$1::uuid,$2,$3,$4,$5,$6::jsonb)`,[v.organizationId,v.userId,v.resourceType,v.resourceId,v.action,JSON.stringify(v.details)])
}}))
import {recordExternalRecipientLinkIn,readExternalRecipientLinkIn,readExternalRecipientContextIn,listExternalRecipientLinksIn} from '../external-recipient-link-service'
import {listExternalRecipientCodesIn} from '../external-recipient-service'
let priorKey:string|undefined
beforeAll(()=>{priorKey=process.env.EVIDENCE_SEAL_KEY;process.env.EVIDENCE_SEAL_KEY='controlled-recipient-link-signing-key-00001'})
afterAll(()=>{if(priorKey===undefined)delete process.env.EVIDENCE_SEAL_KEY;else process.env.EVIDENCE_SEAL_KEY=priorKey})
const command=(f:Awaited<ReturnType<typeof externalRecipientLinkFixture>>)=>({operationId:f.operationId,token:f.token.token,
 source:f.source,effectiveAt:f.effectiveAt,expiresAt:f.expiresAt})
it('recovers an unknown acknowledgement through independent readback and preserves one exact pending record',async()=>{
 const f=await externalRecipientLinkFixture(),actor={organizationId:f.org,userId:f.actor};try{
  const input=command(f)
  // The actual transaction commits; the caller loses its response. No second
  // mint/stage or invented success is used to recover the operation.
  await f.as(f.actor,f.org,tx=>recordExternalRecipientLinkIn(tx as unknown as RLSTx,actor,f.caseId,input))
  const read=await f.as(f.actor,f.org,tx=>readExternalRecipientLinkIn(tx as unknown as RLSTx,actor,f.caseId,input.operationId))
  expect(read).toMatchObject({operationId:input.operationId,status:'pending',accessGrantedByThisIntent:false,
   recipient:{userId:f.recipient,organizationId:f.foreign},representedMemberUserId:f.member})
  expect(JSON.stringify(read)).not.toContain(f.token.token);expect(JSON.stringify(read)).not.toContain(f.token.tokenSha256)
  const replay=await f.as(f.actor,f.org,tx=>recordExternalRecipientLinkIn(tx as unknown as RLSTx,actor,f.caseId,input))
  expect(replay).toMatchObject({accepted:true,receiptId:read.receiptId,replay:true})
  expect((await f.db.query('SELECT id FROM representation_authorities')).rows).toHaveLength(1)
  const list=await f.as(f.actor,f.org,tx=>listExternalRecipientLinksIn(tx as unknown as RLSTx,actor,f.caseId))
  expect(list.intents.map(row=>row.operationId)).toEqual([input.operationId])
  const ownCodes=await f.as(f.recipient,f.foreign,tx=>listExternalRecipientCodesIn(tx as unknown as RLSTx,{organizationId:f.foreign,userId:f.recipient}))
  expect(ownCodes.codes.map(row=>row.codeId)).toEqual([f.codeId]);expect(JSON.stringify(ownCodes)).not.toContain(f.token.token)
  const sourceActorCodes=await f.as(f.actor,f.org,tx=>listExternalRecipientCodesIn(tx as unknown as RLSTx,actor));expect(sourceActorCodes.codes).toEqual([])
  const different=externalRecipientSharingCode({codeId:randomUUID(),organizationId:f.foreign,recipientUserId:f.recipient})
  await expect(f.as(f.actor,f.org,tx=>recordExternalRecipientLinkIn(tx as unknown as RLSTx,actor,f.caseId,{...input,token:different.token}))).rejects.toThrow('different immutable')
 }finally{await f.db.close()}
})
it('derives UI admission from actual current case export and refuses primary-only namespaces or unrelated private lists',async()=>{
 const f=await externalRecipientLinkFixture(),actor={organizationId:f.org,userId:f.actor};try{
  expect(await f.as(f.actor,f.org,tx=>readExternalRecipientContextIn(tx as unknown as RLSTx,actor,f.caseId))).toMatchObject({canNameRecipient:true,caseId:f.caseId})
  await expect(f.as(f.actor,f.org,tx=>readExternalRecipientContextIn(tx as unknown as RLSTx,actor,f.primaryOnlyCaseId))).rejects.toThrow('unavailable')
  await expect(f.as('unrelated',f.org,tx=>listExternalRecipientLinksIn(tx as unknown as RLSTx,{...actor,userId:'unrelated'},f.caseId))).rejects.toThrow('unavailable')
 }finally{await f.db.close()}
})
it('rolls back actual constructor writes on audit failure and rejects claimed actor/organization or unrelated source authority',async()=>{
 const f=await externalRecipientLinkFixture(),actor={organizationId:f.org,userId:f.actor};try{
  state.failAudit=true
  try{await expect(f.as(f.actor,f.org,tx=>recordExternalRecipientLinkIn(tx as unknown as RLSTx,actor,f.caseId,command(f)))).rejects.toThrow('controlled canonical audit port failure')}
  finally{state.failAudit=false}
  expect((await f.db.query('SELECT id FROM representation_authorities')).rows).toEqual([])
  await expect(f.as('unrelated',f.org,tx=>recordExternalRecipientLinkIn(tx as unknown as RLSTx,{...actor,userId:'unrelated'},f.caseId,command(f)))).rejects.toThrow('unavailable')
  await expect(f.as(f.actor,f.org,tx=>recordExternalRecipientLinkIn(tx as unknown as RLSTx,{...actor,userId:'unrelated'},f.caseId,command(f)))).rejects.toThrow('ACTOR_NOT_SESSION')
  await expect(f.as(f.actor,f.org,tx=>recordExternalRecipientLinkIn(tx as unknown as RLSTx,{...actor,organizationId:f.foreign},f.caseId,command(f)))).rejects.toThrow('unavailable')
  expect((await f.as(f.actor,f.org,tx=>recordExternalRecipientLinkIn(tx as unknown as RLSTx,actor,f.caseId,command(f)))).replay).toBe(false)
 }finally{await f.db.close()}
})
it('preserves the original staff receipt after source drift or key rotation instead of silently retargeting or recertifying it',async()=>{
 const f=await externalRecipientLinkFixture(),actor={organizationId:f.org,userId:f.actor},key=process.env.EVIDENCE_SEAL_KEY;try{
  const input=command(f),saved=await f.as(f.actor,f.org,tx=>recordExternalRecipientLinkIn(tx as unknown as RLSTx,actor,f.caseId,input))
  await f.seed(()=>f.db.query('UPDATE grievances SET represented_member_user_id=$1 WHERE id=$2',['unresolved:changed-source',f.caseId]))
  process.env.EVIDENCE_SEAL_KEY='controlled-rotated-key-not-an-old-code-authority-0001'
  const replay=await f.as(f.actor,f.org,tx=>recordExternalRecipientLinkIn(tx as unknown as RLSTx,actor,f.caseId,input))
  expect(replay).toMatchObject({receiptId:saved.receiptId,replay:true})
  const receipt=await f.as(f.actor,f.org,tx=>readExternalRecipientLinkIn(tx as unknown as RLSTx,actor,f.caseId,input.operationId))
  expect(receipt.representedMemberUserId).toBe(f.member);expect(receipt.status).toBe('pending');expect(receipt.accessGrantedByThisIntent).toBe(false)
 }finally{process.env.EVIDENCE_SEAL_KEY=key;await f.db.close()}
})
