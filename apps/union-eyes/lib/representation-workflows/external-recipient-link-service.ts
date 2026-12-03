/** Application sharing-code validation and documentary recipient recording.
 * Receipts are recoverable even after code expiry; recording stays pending and
 * creates no case/file grant. Consent and institution/release are separate. */
import {z} from 'zod'
import {ApiError} from '@/lib/api/errors'
import {bindSessionActor,isUuid} from '@/lib/authority/store/executor'
import {drizzleExecutor} from '@/lib/authority/store/route-adapter'
import {withRLSContext,type RLSTx} from '@/lib/db/with-rls-context'
import type {RepresentationActor} from './service'
import {parseExternalRecipientSharingCode,verifyExternalRecipientSharingCode,externalRecipientCodeTerminalId} from './external-recipient-code'
import {ExternalRecipientLinkCommandSchema,ExternalRecipientLinkContextSchema,ExternalRecipientLinkSourceSchema} from './external-recipient-link-contract'
import {auditExternalRecipientCodeIn} from './external-recipient-service'
const readResult=z.object({receiptId:z.string().uuid(),source:ExternalRecipientLinkSourceSchema,
 status:z.enum(['pending','active','revoked','expired','superseded'])}).strict()
const writeResult=z.object({receiptId:z.string().uuid(),source:ExternalRecipientLinkSourceSchema,recordedNow:z.boolean()}).strict()
const listResult=z.object({organizationId:z.string().uuid(),caseId:z.string().uuid(),intents:z.array(z.object({receiptId:z.string().uuid(),
 operationId:z.string().uuid(),recordedAt:z.string().datetime({offset:true})}).strict()).max(100),hasMore:z.boolean()}).strict()
const unavailable=()=>ApiError.forbidden('The current case or recipient sharing intent is unavailable.')
async function actorIn(tx:RLSTx,actor:RepresentationActor,caseId:string){
 if(!isUuid(caseId)||!isUuid(actor.organizationId))throw unavailable()
 const exec=drizzleExecutor(tx);await bindSessionActor(exec,actor.userId)
 if((await exec.query<{org:string|null}>("SELECT nullif(current_setting('app.current_org_id',true),'') org")).rows[0]?.org!==actor.organizationId)throw unavailable()
 return exec
}
function boundSource(source:z.infer<typeof ExternalRecipientLinkSourceSchema>,actor:RepresentationActor,caseId:string,receiptId:string,operationId:string){
 if(source.sourceOrganizationId!==actor.organizationId||source.caseId!==caseId||source.operationId!==operationId
  ||source.representationAuthorityId!==receiptId||receiptId!==externalRecipientCodeTerminalId(source.codeId))
  throw Error('Recipient link receipt does not match the requested source intent')
}
async function readInternalIn(tx:RLSTx,actor:RepresentationActor,caseId:string,operationId:string){
 const exec=await actorIn(tx,actor,caseId)
 const value=(await exec.query<{value:unknown}>('SELECT public.ue_external_recipient_link_read_v1($1::uuid,$2::uuid) value',[caseId,operationId])).rows[0]?.value
 if(!value)return null
 const result=readResult.parse(value);boundSource(result.source,actor,caseId,result.receiptId,operationId);return result
}
function present(result:z.infer<typeof readResult>){
 const s=result.source
 return{receiptId:result.receiptId,operationId:s.operationId,codeId:s.codeId,organizationId:s.sourceOrganizationId,caseId:s.caseId,representationAuthorityId:s.representationAuthorityId,
  recipient:{userId:s.recipientUserId,organizationId:s.codeOrganizationId},representedMemberUserId:s.representedMemberUserId,
  source:s.authoritySource,effectiveAt:s.authorityEffectiveAt,expiresAt:s.authorityExpiresAt,status:result.status,
  accessGrantedByThisIntent:false as const}
}
export async function readExternalRecipientContextIn(tx:RLSTx,actor:RepresentationActor,caseId:string){
 if(!isUuid(caseId))throw unavailable();caseId=caseId.toLowerCase()
 const exec=await actorIn(tx,actor,caseId)
 if((await exec.query<{allowed:boolean}>('SELECT public.ue_external_recipient_context_v1($1::uuid) allowed',[caseId])).rows[0]?.allowed!==true)throw unavailable()
 return{canNameRecipient:true as const,organizationId:actor.organizationId,caseId}
}
export async function listExternalRecipientLinksIn(tx:RLSTx,actor:RepresentationActor,caseId:string){
 if(!isUuid(caseId))throw unavailable();caseId=caseId.toLowerCase()
 const exec=await actorIn(tx,actor,caseId),value=(await exec.query<{value:unknown}>('SELECT public.ue_external_recipient_link_list_v1($1::uuid) value',[caseId])).rows[0]?.value
 if(!value)throw unavailable()
 const result=listResult.parse(value)
 if(result.organizationId!==actor.organizationId||result.caseId!==caseId)throw Error('Recipient intent list source mismatch')
 return result
}
export async function readExternalRecipientLinkIn(tx:RLSTx,actor:RepresentationActor,caseId:string,operationId:string){
 if(!isUuid(caseId))throw unavailable();caseId=caseId.toLowerCase()
 if(!isUuid(operationId))throw unavailable()
 operationId=operationId.toLowerCase()
 const result=await readInternalIn(tx,actor,caseId,operationId)
 if(!result)throw unavailable()
 return present(result)
}
export async function recordExternalRecipientLinkIn(tx:RLSTx,actor:RepresentationActor,caseId:string,input:unknown){
 if(!isUuid(caseId))throw unavailable();caseId=caseId.toLowerCase()
 const command=ExternalRecipientLinkCommandSchema.parse(input),exec=await actorIn(tx,actor,caseId)
 const code=parseExternalRecipientSharingCode(command.token)
 const same=(source:z.infer<typeof ExternalRecipientLinkSourceSchema>)=>{
  if(source.codeId!==code.codeId||source.tokenSha256!==code.tokenSha256||source.authoritySource!==command.source
   ||Date.parse(source.authorityEffectiveAt)!==Date.parse(command.effectiveAt)||Date.parse(source.authorityExpiresAt)!==Date.parse(command.expiresAt))
   throw ApiError.conflict('This operation has different immutable recipient or source details. Recover its original receipt.')
 }
 // A real accepted operation remains recoverable after its code/key expires.
 // This does not re-certify the old person/authority: the source-owned reader
 // proves the ACTUAL recorder's current case export before returning history.
 const existing=await readInternalIn(tx,actor,caseId,command.operationId)
 if(existing){same(existing.source);return{accepted:true as const,receiptId:existing.receiptId,operationId:command.operationId,replay:true}}
 const value=(await exec.query<{value:unknown}>('SELECT public.ue_external_recipient_preview_v1($1::uuid,$2::uuid,$3::text) value',[caseId,code.codeId,code.tokenSha256])).rows[0]?.value
 if(!value)throw unavailable()
 const context=ExternalRecipientLinkContextSchema.parse(value)
 if(context.organizationId!==actor.organizationId||context.actorUserId!==actor.userId||context.caseId!==caseId
  ||context.code.codeId!==code.codeId||context.recipientUserId!==context.code.recipientUserId
  ||context.recipientOrganizationId!==context.code.organizationId)throw Error('Recipient code preview identity mismatch')
 if(context.terminal!==null)throw ApiError.conflict('This code already has an immutable outcome. Recover the original operation or request a new code.')
 const at=(await exec.query<{at:string}>('SELECT clock_timestamp()::text at')).rows[0]?.at
 if(!at)throw Error('Recipient code server clock is unavailable')
 verifyExternalRecipientSharingCode(command.token,context.code,new Date(at))
 const saved=(await exec.query<{value:unknown}>(`SELECT public.ue_external_recipient_link_v1($1::uuid,$2::uuid,$3::text,$4::uuid,$5::text,$6::timestamptz,$7::timestamptz) value`,
 [caseId,code.codeId,code.tokenSha256,command.operationId,command.source,new Date(command.effectiveAt).toISOString(),new Date(command.expiresAt).toISOString()])).rows[0]?.value
 if(!saved)throw unavailable()
 const result=writeResult.parse(saved);boundSource(result.source,actor,caseId,result.receiptId,command.operationId);same(result.source)
 if(result.source.recipientUserId!==context.recipientUserId||result.source.codeOrganizationId!==context.recipientOrganizationId
  ||result.source.representedMemberUserId!==context.representedMemberUserId||result.source.representedDirectoryId!==context.representedDirectoryId
  ||result.source.identityLineageSha256!==context.identityLineageSha256)throw Error('Recipient claim source changed before recording')
 if(result.recordedNow)await auditExternalRecipientCodeIn(tx,actor,result.receiptId,result.source)
 return{accepted:true as const,receiptId:result.receiptId,operationId:command.operationId,replay:!result.recordedNow}
}
export const readExternalRecipientLink=(actor:RepresentationActor,caseId:string,operationId:string)=>withRLSContext({organizationId:actor.organizationId},tx=>readExternalRecipientLinkIn(tx,actor,caseId,operationId))
export const readExternalRecipientContext=(actor:RepresentationActor,caseId:string)=>withRLSContext({organizationId:actor.organizationId},tx=>readExternalRecipientContextIn(tx,actor,caseId))
export const listExternalRecipientLinks=(actor:RepresentationActor,caseId:string)=>withRLSContext({organizationId:actor.organizationId},tx=>listExternalRecipientLinksIn(tx,actor,caseId))
export const recordExternalRecipientLink=(actor:RepresentationActor,caseId:string,input:unknown)=>withRLSContext({organizationId:actor.organizationId},tx=>recordExternalRecipientLinkIn(tx,actor,caseId,input))
