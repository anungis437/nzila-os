/** Authenticated recipient-owned identity sharing, never an external access
 * grant. Every SQL mutation and its mandatory audit use the SAME transaction. */
import {z} from 'zod'
import {ApiError} from '@/lib/api/errors'
import {persistAtomicAudit} from '@/lib/audit/atomic-audit'
import {bindSessionActor,isUuid} from '@/lib/authority/store/executor'
import {drizzleExecutor} from '@/lib/authority/store/route-adapter'
import {withRLSContext,type RLSTx} from '@/lib/db/with-rls-context'
import type {RepresentationActor} from './service'
import {ExternalRecipientCodeCommandSchema,ExternalRecipientCodeSourceSchema,ExternalRecipientCodeRevocationSchema,
 externalRecipientSharingCode,externalRecipientCodeTerminalId,verifyExternalRecipientSharingCode} from './external-recipient-code'
const minted=z.object({source:ExternalRecipientCodeSourceSchema,receiptId:z.string().uuid(),recordedNow:z.boolean()}).strict()
const viewed=z.object({source:ExternalRecipientCodeSourceSchema,phase:z.enum(['available','expired','revoked','consumed'])}).strict()
const revoked=z.object({codeId:z.string().uuid(),phase:z.enum(['revoked','consumed']),recordedNow:z.boolean(),
 receiptId:z.string().uuid().nullable(),source:ExternalRecipientCodeRevocationSchema.nullable()}).strict()
const codeList=z.object({organizationId:z.string().uuid(),recipientUserId:z.string(),codes:z.array(z.object({codeId:z.string().uuid(),
 createdAt:z.string().datetime({offset:true}),expiresAt:z.string().datetime({offset:true})}).strict()).max(100),hasMore:z.boolean()}).strict()
const unavailable=()=>ApiError.forbidden('This recipient sharing code is unavailable.')
async function actorIn(tx:RLSTx,actor:RepresentationActor){
 const exec=drizzleExecutor(tx);await bindSessionActor(exec,actor.userId)
 if(!isUuid(actor.organizationId)||(await exec.query<{org:string|null}>("SELECT nullif(current_setting('app.current_org_id',true),'') org")).rows[0]?.org!==actor.organizationId)
  throw unavailable()
 return exec
}
export async function auditExternalRecipientCodeIn(tx:RLSTx,actor:RepresentationActor,id:string,source:{codeId:string;phase:string}){
 const exec=drizzleExecutor(tx)
 const row=(await exec.query<{hash:string}>("SELECT encode(sha256(convert_to($1::jsonb::text,'UTF8')),'hex') hash",[JSON.stringify(source)])).rows[0]
 if(!row||!/^[a-f0-9]{64}$/.test(row.hash))throw Error('Recipient code audit source is unavailable')
 await persistAtomicAudit(tx,{organizationId:actor.organizationId,userId:actor.userId,
  action:'external_recipient_code.'+source.phase,resourceType:'external_recipient_code',resourceId:id,
  details:{codeId:source.codeId,requestHash:row.hash}})
}
export async function createExternalRecipientCodeIn(tx:RLSTx,actor:RepresentationActor,input:unknown){
 const {operationId}=ExternalRecipientCodeCommandSchema.parse(input),exec=await actorIn(tx,actor)
 const generated=externalRecipientSharingCode({codeId:operationId,organizationId:actor.organizationId,recipientUserId:actor.userId})
 const value=(await exec.query<{value:unknown}>('SELECT public.ue_external_recipient_code_create_v1($1::uuid,$2::text) value',[operationId,generated.tokenSha256])).rows[0]?.value
 if(!value)throw unavailable()
 const result=minted.parse(value),source=result.source
 if(result.receiptId!==operationId||source.codeId!==operationId||source.organizationId!==actor.organizationId
  ||source.recipientUserId!==actor.userId||source.tokenSha256!==generated.tokenSha256)throw Error('Recipient code response identity mismatch')
 if(result.recordedNow)await auditExternalRecipientCodeIn(tx,actor,result.receiptId,source)
 // A committed intent is not an independent readback or an available code.
 // Only the separate current-state GET returns a still-usable secret; replaying
 // a revoked/consumed operation cannot present it as a fresh invitation.
 return{accepted:true as const,codeId:source.codeId,createdAt:source.createdAt,expiresAt:source.expiresAt,replay:!result.recordedNow}
}
export async function readExternalRecipientCodeIn(tx:RLSTx,actor:RepresentationActor,codeId:string){
 if(!isUuid(codeId))throw unavailable()
 codeId=codeId.toLowerCase()
 const exec=await actorIn(tx,actor),value=(await exec.query<{value:unknown}>('SELECT public.ue_external_recipient_code_read_v1($1::uuid) value',[codeId])).rows[0]?.value
 if(!value)throw unavailable()
 const result=viewed.parse(value),source=result.source
 if(source.codeId!==codeId||source.organizationId!==actor.organizationId||source.recipientUserId!==actor.userId)
  throw Error('Recipient code readback identity mismatch')
 let token:string|null=null
 if(result.phase==='available'){
  const generated=externalRecipientSharingCode(source),at=(await exec.query<{now:string}>('SELECT clock_timestamp()::text now')).rows[0]?.now
  if(!at)throw Error('Recipient code server clock is unavailable')
  verifyExternalRecipientSharingCode(generated.token,source,new Date(at));token=generated.token
 }
 return{codeId,organizationId:source.organizationId,recipientUserId:source.recipientUserId,
  phase:result.phase,createdAt:source.createdAt,expiresAt:source.expiresAt,token}
}
export async function listExternalRecipientCodesIn(tx:RLSTx,actor:RepresentationActor){
 const exec=await actorIn(tx,actor),value=(await exec.query<{value:unknown}>('SELECT public.ue_external_recipient_code_list_v1() value')).rows[0]?.value
 if(!value)throw unavailable()
 const result=codeList.parse(value)
 if(result.organizationId!==actor.organizationId||result.recipientUserId!==actor.userId)throw Error('Recipient code list identity mismatch')
 return result
}
export async function revokeExternalRecipientCodeIn(tx:RLSTx,actor:RepresentationActor,input:unknown){
 const {operationId}=ExternalRecipientCodeCommandSchema.parse(input),exec=await actorIn(tx,actor)
 const value=(await exec.query<{value:unknown}>('SELECT public.ue_external_recipient_code_revoke_v1($1::uuid) value',[operationId])).rows[0]?.value
 if(!value)throw unavailable()
 const result=revoked.parse(value)
 if(result.codeId!==operationId)throw Error('Recipient code revocation identity mismatch')
 if(result.phase==='revoked'){
  const source=result.source
  if(!source||result.receiptId!==externalRecipientCodeTerminalId(operationId)||source.phase!=='revoked'||source.codeId!==operationId
   ||source.codeOrganizationId!==actor.organizationId||source.recipientUserId!==actor.userId)throw Error('Recipient code revocation receipt mismatch')
  if(result.recordedNow)await auditExternalRecipientCodeIn(tx,actor,result.receiptId,source)
 }else if(result.source!==null||result.receiptId!==null||result.recordedNow)throw Error('Recipient code consumption disclosed another source')
 return{codeId:operationId,phase:result.phase,replay:!result.recordedNow}
}
export const createExternalRecipientCode=(actor:RepresentationActor,input:unknown)=>withRLSContext({organizationId:actor.organizationId},tx=>createExternalRecipientCodeIn(tx,actor,input))
export const readExternalRecipientCode=(actor:RepresentationActor,codeId:string)=>withRLSContext({organizationId:actor.organizationId},tx=>readExternalRecipientCodeIn(tx,actor,codeId))
export const listExternalRecipientCodes=(actor:RepresentationActor)=>withRLSContext({organizationId:actor.organizationId},tx=>listExternalRecipientCodesIn(tx,actor))
export const revokeExternalRecipientCode=(actor:RepresentationActor,input:unknown)=>withRLSContext({organizationId:actor.organizationId},tx=>revokeExternalRecipientCodeIn(tx,actor,input))
