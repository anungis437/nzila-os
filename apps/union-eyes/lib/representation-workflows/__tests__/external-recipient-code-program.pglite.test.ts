/** Real request-ledger SQL/RLS/guard transactions with a declared current-self
 * transport port. This is not canonical session, cross-org authority or native
 * qualification. Consumption is still refused by the current constructor. */
import {PGlite} from '@electric-sql/pglite'
import {randomUUID} from 'node:crypto'
import {expect,it} from 'vitest'
import {recipientCodeFixture as fixture} from './external-recipient-code-fixture'
import {externalRecipientCodeTerminalId,externalRecipientSharingCode,EXTERNAL_RECIPIENT_CODE_OPERATION} from '../external-recipient-code'
const org=randomUUID(),user='declared:recipient',key='controlled-recipient-code-key-not-production-0001'
type Source={codeId:string;tokenSha256:string;phase:string}
type Mint={source:Source;receiptId:string;recordedNow:boolean}

async function begin(db:PGlite,who=user,organization=org,verified=true){
 await db.exec('BEGIN;SET LOCAL ROLE union_eyes_runtime')
 await db.query("SELECT set_config('app.current_user_id',$1,true),set_config('app.current_org_id',$2,true),set_config('fixture.recipient_verified',$3,true)",[who,organization,verified?'yes':'no'])
}
async function mint(db:PGlite,id:string){
 const code=externalRecipientSharingCode({codeId:id,organizationId:org,recipientUserId:user},key)
 return(await db.query<{value:Mint}>('SELECT public.ue_external_recipient_code_create_v1($1::uuid,$2) value',[id,code.tokenSha256])).rows[0].value
}
async function audit(db:PGlite,id:string,source:unknown,phase:string){
 await db.query(`INSERT INTO public.audit_logs(organization_id,user_id,resource_type,resource_id,action,details)
  VALUES($1::uuid,$2,'external_recipient_code',$3,$4,jsonb_build_object('codeId',$5::text,
   'requestHash',encode(sha256(convert_to($6::jsonb::text,'UTF8')),'hex')))`,[org,user,id,'external_recipient_code.'+phase,(source as Source).codeId,JSON.stringify(source)])
}
it('compiles every code function and shares the exact deterministic global terminal ID while private helpers stay private',async()=>{
 const db=await fixture();try{
  for(let n=0;n<5;n++){const id=randomUUID();expect((await db.query<{id:string}>('SELECT public.ue_external_recipient_terminal_id_v1($1::uuid)::text id',[id])).rows[0].id).toBe(externalRecipientCodeTerminalId(id))}
  await db.exec('SET ROLE union_eyes_runtime')
  await expect(db.query('SELECT public.ue_external_recipient_terminal_id_v1($1::uuid)',[randomUUID()])).rejects.toMatchObject({code:'42501'})
  await expect(db.query('SELECT * FROM public.ue_authority_requests')).rejects.toMatchObject({code:'42501'})
 }finally{await db.close()}
})
it('commits an exact self receipt with its audit, recovers the same intent, hides foreign identities and denies unverified transport',async()=>{
 const db=await fixture(),id=randomUUID();try{
  await begin(db);const first=await mint(db,id);expect(first.recordedNow).toBe(true);await audit(db,id,first.source,'created');await db.exec('COMMIT')
  await begin(db);const replay=await mint(db,id);expect(replay.recordedNow).toBe(false);expect(replay.source).toEqual(first.source)
  const read=(await db.query<{value:{source:Source;phase:string}}>('SELECT public.ue_external_recipient_code_read_v1($1::uuid) value',[id])).rows[0].value
  expect(read).toEqual({source:first.source,phase:'available'});await db.exec('COMMIT')
  for(const [who,organization,verified] of [['unrelated',org,true],[user,randomUUID(),true],[user,org,false]] as const){
   await begin(db,who,organization,verified)
   expect((await db.query<{value:unknown}>('SELECT public.ue_external_recipient_code_read_v1($1::uuid) value',[id])).rows[0].value).toBeNull()
   await db.exec('ROLLBACK')
  }
 }finally{await db.close()}
})
it('rolls back missing mandatory audit and immutable/raw writes without leaving a code receipt',async()=>{
 const db=await fixture(),id=randomUUID();try{
  await begin(db);await mint(db,id)
  await expect(db.exec('COMMIT')).rejects.toThrow('RECIPIENT_CODE_MANDATORY_AUDIT_REQUIRED');await db.exec('ROLLBACK;RESET ROLE')
  expect((await db.query('SELECT id FROM ue_authority_requests')).rows).toEqual([])
  await begin(db);const saved=await mint(db,id);await audit(db,id,saved.source,'created');await db.exec('COMMIT;RESET ROLE')
  await expect(db.query('UPDATE ue_authority_requests SET actor=$1 WHERE id=$2::uuid',['other',id])).rejects.toThrow('RECIPIENT_CODE_APPEND_ONLY')
  await expect(db.query('DELETE FROM ue_authority_requests WHERE id=$1::uuid',[id])).rejects.toThrow('RECIPIENT_CODE_APPEND_ONLY')
 }finally{await db.close()}
})
it('revokes only its own code once, recovers that outcome and preserves the ledger with an independently audited terminal receipt',async()=>{
 const db=await fixture(),id=randomUUID();try{
  await begin(db);const first=await mint(db,id);await audit(db,id,first.source,'created');await db.exec('COMMIT')
  await begin(db);const result=(await db.query<{value:{source:Source;receiptId:string;phase:string;recordedNow:boolean}}>('SELECT public.ue_external_recipient_code_revoke_v1($1::uuid) value',[id])).rows[0].value
  expect(result).toMatchObject({receiptId:externalRecipientCodeTerminalId(id),phase:'revoked',recordedNow:true})
  await audit(db,result.receiptId,result.source,'revoked');await db.exec('COMMIT')
  await begin(db);expect((await db.query<{value:{recordedNow:boolean}}>('SELECT public.ue_external_recipient_code_revoke_v1($1::uuid) value',[id])).rows[0].value.recordedNow).toBe(false)
  expect((await db.query<{value:{phase:string}}>('SELECT public.ue_external_recipient_code_read_v1($1::uuid) value',[id])).rows[0].value.phase).toBe('revoked');await db.exec('COMMIT;RESET ROLE')
  expect((await db.query('SELECT id FROM ue_authority_requests WHERE operation=$1',[EXTERNAL_RECIPIENT_CODE_OPERATION])).rows).toHaveLength(2)
 }finally{await db.close()}
})
