/** Production service + real SQL ledger/audit transactions with explicit
 * current-self and audit transport ports, not a native session claim. */
import {randomUUID} from 'node:crypto'
import {beforeAll,afterAll,it,expect,vi} from 'vitest'
import type {PGlite} from '@electric-sql/pglite'
import type {RLSTx} from '@/lib/db/with-rls-context'
import {recipientCodeFixture} from './external-recipient-code-fixture'
import {externalRecipientSharingCode} from '../external-recipient-code'
const state=vi.hoisted(()=>({failAudit:false}))
vi.mock('@/lib/db/with-rls-context',()=>({withRLSContext:()=>{throw Error('This component suite uses its explicit transaction only')}}))
vi.mock('@/lib/authority/store/route-adapter',()=>({drizzleExecutor:(tx:unknown)=>tx}))
vi.mock('@/lib/audit/atomic-audit',()=>({persistAtomicAudit:async(tx:{query:(sql:string,values:unknown[])=>Promise<unknown>},value:{organizationId:string;userId:string;resourceType:string;resourceId:string;action:string;details:unknown})=>{
 if(state.failAudit)throw Error('controlled audit outage')
 await tx.query('INSERT INTO public.audit_logs(organization_id,user_id,resource_type,resource_id,action,details) VALUES($1::uuid,$2,$3,$4,$5,$6::jsonb)',
  [value.organizationId,value.userId,value.resourceType,value.resourceId,value.action,JSON.stringify(value.details)])
}}))
import {createExternalRecipientCodeIn,readExternalRecipientCodeIn,revokeExternalRecipientCodeIn} from '../external-recipient-service'
const actor={organizationId:randomUUID(),userId:'component:canonical-recipient'},key='controlled-service-recipient-key-at-least-32-bytes'
let db:PGlite,priorKey:string|undefined
beforeAll(async()=>{priorKey=process.env.EVIDENCE_SEAL_KEY;process.env.EVIDENCE_SEAL_KEY=key;db=await recipientCodeFixture()})
afterAll(async()=>{await db.close();if(priorKey===undefined)delete process.env.EVIDENCE_SEAL_KEY;else process.env.EVIDENCE_SEAL_KEY=priorKey})
async function transaction<T>(action:(tx:RLSTx)=>Promise<T>,who=actor.userId,org=actor.organizationId){
 await db.exec('BEGIN;SET LOCAL ROLE union_eyes_runtime')
 await db.query("SELECT set_config('app.current_user_id',$1,true),set_config('app.current_org_id',$2,true),set_config('fixture.recipient_verified','yes',true)",[who,org])
 try{const result=await action(db as unknown as RLSTx);await db.exec('COMMIT');return result}
 catch(error){await db.exec('ROLLBACK');throw error}
}
it('records one intent, independently reads the same code, then hides the secret after revocation and replay',async()=>{
 const operationId=randomUUID(),accepted=await transaction(tx=>createExternalRecipientCodeIn(tx,actor,{operationId}))
 expect(accepted).toMatchObject({accepted:true,codeId:operationId,replay:false});expect(accepted).not.toHaveProperty('token')
 const read=await transaction(tx=>readExternalRecipientCodeIn(tx,actor,operationId))
 expect(read.phase).toBe('available');expect(read.token).toBe(externalRecipientSharingCode({...actor,recipientUserId:actor.userId,codeId:operationId},key).token)
 expect((await transaction(tx=>createExternalRecipientCodeIn(tx,actor,{operationId}))).replay).toBe(true)
 expect((await transaction(tx=>revokeExternalRecipientCodeIn(tx,actor,{operationId}))).phase).toBe('revoked')
 expect(await transaction(tx=>readExternalRecipientCodeIn(tx,actor,operationId))).toMatchObject({phase:'revoked',token:null})
 expect((await transaction(tx=>revokeExternalRecipientCodeIn(tx,actor,{operationId}))).replay).toBe(true)
 // A replay is still the original accepted intent, never a new usable code.
 expect((await transaction(tx=>createExternalRecipientCodeIn(tx,actor,{operationId}))).replay).toBe(true)
 expect(await transaction(tx=>readExternalRecipientCodeIn(tx,actor,operationId))).toMatchObject({phase:'revoked',token:null})
 await db.exec('RESET ROLE');const rows=(await db.query<{result:unknown}>('SELECT result FROM public.ue_authority_requests WHERE id=$1::uuid',[operationId])).rows
 expect(JSON.stringify(rows)).not.toContain(read.token);expect(rows).toHaveLength(1)
})
it('rolls back the actual intent on audit outage and preserves actual actor/org binding',async()=>{
 const operationId=randomUUID();state.failAudit=true
 try{await expect(transaction(tx=>createExternalRecipientCodeIn(tx,actor,{operationId}))).rejects.toThrow('controlled audit outage')}
 finally{state.failAudit=false}
 await db.exec('RESET ROLE');expect((await db.query('SELECT id FROM ue_authority_requests WHERE id=$1::uuid',[operationId])).rows).toEqual([])
 await expect(transaction(tx=>createExternalRecipientCodeIn(tx,actor,{operationId}),'different:actor')).rejects.toThrow('ACTOR_NOT_SESSION')
 await expect(transaction(tx=>createExternalRecipientCodeIn(tx,actor,{operationId}),actor.userId,randomUUID())).rejects.toThrow('unavailable')
 expect((await transaction(tx=>createExternalRecipientCodeIn(tx,actor,{operationId}))).replay).toBe(false)
})
