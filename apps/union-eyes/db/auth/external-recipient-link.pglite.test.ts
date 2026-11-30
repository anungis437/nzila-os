/** Actual canonical SQL + ledger/pending construction with explicitly declared pre-existing assignments. No native/active grant proof. */
import {expect,it} from 'vitest'
import {randomUUID} from 'node:crypto'
import {externalRecipientLinkFixture as fixture} from './external-recipient-link-testkit'
import {externalRecipientCodeTerminalId} from '../../lib/representation-workflows/external-recipient-code'

it('consumes one actual recipient-owned code into only a pending source-bound record and recovers its same operation without any grants',async()=>{
 const f=await fixture();try{
  const value=await f.claim();expect(value).toMatchObject({receiptId:externalRecipientCodeTerminalId(f.codeId),recordedNow:true,
   source:{phase:'consumed',recipientUserId:f.recipient,representedMemberUserId:f.member,representedDirectoryId:f.directoryId}})
  expect((await f.claim())?.recordedNow).toBe(false)
  const record=(await f.db.query<{status:string;scope:string[];represented_person_id:string}>('SELECT status,scope,represented_person_id FROM representation_authorities WHERE id=$1',[value!.receiptId])).rows[0]
  expect(record).toEqual({status:'pending',scope:['national_lro_handoff'],represented_person_id:f.directoryId})
  const read=await f.as(f.recipient,f.foreign,async tx=>(await tx.query<{value:unknown}>('SELECT ue_external_recipient_code_read_v1($1) value',[f.codeId])).rows[0].value)
  expect(read).toMatchObject({phase:'consumed'});expect(JSON.stringify(read)).not.toContain(f.caseId)
  expect(JSON.stringify(read)).not.toContain(f.org)
  const receipt=await f.as(f.actor,f.org,async tx=>(await tx.query<{value:{receiptId:string;status:string}}>('SELECT ue_external_recipient_link_read_v1($1,$2) value',[f.caseId,f.operationId])).rows[0].value)
  expect(receipt).toMatchObject({receiptId:value!.receiptId,status:'pending'})
  expect(await f.as('unrelated',f.org,async tx=>(await tx.query<{value:unknown}>('SELECT ue_external_recipient_link_read_v1($1,$2) value',[f.caseId,f.operationId])).rows[0].value)).toBeNull()
 }finally{await f.db.close()}
})
it('keeps retirement facts separate from portal standing and preserves an own receipt after represented-person source becomes unresolved',async()=>{
 const f=await fixture();try{
  await f.db.query("UPDATE organization_members SET status='retired' WHERE id=$1",[f.directoryId])
  const saved=await f.claim();expect(saved).not.toBeNull()
  // Explicit controlled source-drift injection. This is not a governed
  // reconciliation or a historical-case authority qualification.
  await f.seed(()=>f.db.query('UPDATE grievances SET represented_member_user_id=$1 WHERE id=$2',['unresolved:source-person',f.caseId]))
  const receipt=await f.as(f.actor,f.org,async tx=>(await tx.query<{value:{receiptId:string;status:string;source:{representedMemberUserId:string}}}>('SELECT ue_external_recipient_link_read_v1($1,$2) value',[f.caseId,f.operationId])).rows[0].value)
  expect(receipt).toMatchObject({receiptId:saved!.receiptId,status:'pending',source:{representedMemberUserId:f.member}})
  // The old pending record is preserved; it is not silently retargeted or
  // re-certified as current identity/representation by retrying the code.
  expect(await f.claim()).toBeNull()
 }finally{await f.db.close()}
})
it('rolls back pending record and one-use receipt together on missing audit, and denies unrelated source actors',async()=>{
 const f=await fixture();try{
  expect(await f.claim('unrelated')).toBeNull()
  await expect(f.claim(f.actor,false)).rejects.toThrow('RECIPIENT_CODE_MANDATORY_AUDIT_REQUIRED')
  expect((await f.db.query('SELECT id FROM representation_authorities')).rows).toEqual([])
  expect((await f.db.query("SELECT id FROM ue_authority_requests WHERE operation=$1 AND result->>'phase'='consumed'",['ue.external-packet.recipient-code/1'])).rows).toEqual([])
  expect((await f.claim())?.recordedNow).toBe(true)
 }finally{await f.db.close()}
})
it('prevents raw runtime retargeting or activation and keeps an already-consumed terminal outcome',async()=>{
 const f=await fixture();try{
  const value=await f.claim();expect(value).not.toBeNull()
  expect((await f.as(f.actor,f.org,tx=>tx.query("UPDATE representation_authorities SET status='active' WHERE id=$1 RETURNING id",[value!.receiptId]))).rows).toEqual([])
  expect((await f.as(f.actor,f.org,tx=>tx.query('UPDATE representation_authorities SET representative_user_id=$1 WHERE id=$2 RETURNING id',['unrelated',value!.receiptId]))).rows).toEqual([])
  expect((await f.as('unrelated',f.org,tx=>tx.query('SELECT id FROM representation_authorities'))).rows).toEqual([])
  // Independently visible retained row: the guard also refuses a privileged
  // transport trying to mutate it, rather than mistaking an RLS-hidden0row
  // statement for evidence that a trigger fired.
  await expect(f.db.query("UPDATE representation_authorities SET status='active' WHERE id=$1",[value!.receiptId])).rejects.toThrow('RECIPIENT_PENDING_RECORD_REQUIRES_GOVERNED_LIFECYCLE')
  expect((await f.db.query<{status:string;representative_user_id:string}>('SELECT status,representative_user_id FROM representation_authorities WHERE id=$1',[value!.receiptId])).rows[0]).toEqual({status:'pending',representative_user_id:f.recipient})
  // A later revoke is an honest already-consumed outcome, not a second terminal record.
  const result=await f.as(f.recipient,f.foreign,async tx=>(await tx.query<{value:{phase:string;recordedNow:boolean;source:unknown}}>('SELECT ue_external_recipient_code_revoke_v1($1) value',[f.codeId])).rows[0].value)
  expect(result).toMatchObject({phase:'consumed',recordedNow:false,source:null})
 }finally{await f.db.close()}
})
it('refuses consumption after the recipient commits its own audited revocation',async()=>{
 const f=await fixture();try{
  await f.as(f.recipient,f.foreign,async tx=>{
   const value=(await tx.query<{value:{receiptId:string;source:{codeId:string;phase:string};recordedNow:boolean}}>('SELECT ue_external_recipient_code_revoke_v1($1) value',[f.codeId])).rows[0].value
   expect(value.recordedNow).toBe(true);await f.audit(tx,f.recipient,f.foreign,value.receiptId,value.source)
  })
  expect(await f.claim()).toBeNull();expect((await f.db.query('SELECT id FROM representation_authorities')).rows).toEqual([])
 }finally{await f.db.close()}
})
it('preserves legacy NULL metadata while refusing a raw reserved pending marker before it can create a row',async()=>{
 const f=await fixture();try{
  const legacy=randomUUID(),sql=`INSERT INTO representation_authorities(id,organization_id,matter_type,matter_id,represented_person_id,
   representative_user_id,representative_organization_id,scope,source,status,effective_at,expires_at,created_by,created_at,updated_at,metadata)
   VALUES($1,$2,'grievance',$3,$4,$5,$6,ARRAY['legacy_recorded'],'Existing documentary reference','pending',clock_timestamp(),clock_timestamp()+interval '1 day',$7,clock_timestamp(),clock_timestamp(),$8)`
  await f.as(f.actor,f.org,tx=>tx.query(sql,[legacy,f.org,f.caseId,f.directoryId,f.recipient,f.foreign,f.actor,null]))
  expect((await f.as('unrelated',f.org,tx=>tx.query('SELECT id FROM representation_authorities WHERE id=$1',[legacy]))).rows).toHaveLength(1)
  await expect(f.as(f.actor,f.org,tx=>tx.query(sql,[randomUUID(),f.org,f.caseId,f.directoryId,f.recipient,f.foreign,f.actor,
   JSON.stringify({externalPacketRecipientClaim:null})]))).rejects.toThrow('RECIPIENT_PENDING_SOURCE_ACTOR_REQUIRED')
  expect((await f.db.query('SELECT id FROM representation_authorities')).rows).toHaveLength(1)
 }finally{await f.db.close()}
})
