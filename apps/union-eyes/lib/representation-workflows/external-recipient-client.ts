/** Browser transport for ONE immutable intent. An acknowledgement is never a
 * verified result; retries keep its code/operation/body and independently read. */
import {z} from 'zod'
import {envelopeData,isRecord} from '@/lib/client/api-envelope'
import {ExternalRecipientCodeTokenSchema,ExternalRecipientCodeCommandSchema} from './external-recipient-code-contract'
import {ExternalRecipientLinkCommandSchema,type ExternalRecipientLinkCommand} from './external-recipient-link-contract'
const uuid=z.string().uuid().transform(value=>value.toLowerCase()),instant=z.string().datetime({offset:true})
export const RecipientCodeViewSchema=z.object({codeId:uuid,organizationId:uuid,recipientUserId:z.string().min(1).max(255),
 phase:z.enum(['available','expired','revoked','consumed']),createdAt:instant,expiresAt:instant,
 token:ExternalRecipientCodeTokenSchema.nullable()}).strict().superRefine((v,c)=>{
 if(v.phase==='available'?v.token===null:v.token!==null)c.addIssue({code:'custom',message:'Code availability mismatch'})
 if(v.token&&v.token.split('.')[1]!==v.codeId)c.addIssue({code:'custom',message:'Code identity mismatch'})
 if(Date.parse(v.expiresAt)-Date.parse(v.createdAt)!==900000)c.addIssue({code:'custom',message:'Code term mismatch'})
})
export const RecipientLinkViewSchema=z.object({receiptId:uuid,operationId:uuid,codeId:uuid,organizationId:uuid,caseId:uuid,representationAuthorityId:uuid,
 recipient:z.object({userId:z.string().min(1).max(255),organizationId:uuid}).strict(),representedMemberUserId:z.string().min(1).max(255),
 source:z.string().min(1).max(2000),effectiveAt:instant,expiresAt:instant,status:z.enum(['pending','active','revoked','expired','superseded']),
 accessGrantedByThisIntent:z.literal(false)}).strict().superRefine((v,c)=>{
 if(v.receiptId!==v.representationAuthorityId||v.recipient.organizationId===v.organizationId)
  c.addIssue({code:'custom',message:'Recipient receipt tuple mismatch'})
})
const codeAccepted=z.object({accepted:z.literal(true),codeId:uuid,createdAt:instant,expiresAt:instant,replay:z.boolean()}).strict()
const codeRevoked=z.object({codeId:uuid,phase:z.enum(['revoked','consumed']),replay:z.boolean()}).strict()
const linkAccepted=z.object({accepted:z.literal(true),receiptId:uuid,operationId:uuid,replay:z.boolean()}).strict()
const context=z.object({canNameRecipient:z.literal(true),organizationId:uuid,caseId:uuid}).strict()
const ownCodes=z.object({organizationId:uuid,recipientUserId:z.string().min(1).max(255),codes:z.array(z.object({codeId:uuid,createdAt:instant,expiresAt:instant}).strict()).max(100),hasMore:z.boolean()}).strict()
const list=z.object({organizationId:uuid,caseId:uuid,intents:z.array(z.object({receiptId:uuid,operationId:uuid,recordedAt:instant}).strict()).max(100),hasMore:z.boolean()}).strict()
export type RecipientCodeView=z.infer<typeof RecipientCodeViewSchema>
export type RecipientLinkView=z.infer<typeof RecipientLinkViewSchema>
export class RecipientClientError extends Error{constructor(readonly status:number,readonly code:'request'|'invalid'|'unconfirmed'){super(code)}}
export type PendingRecipientCode=Readonly<{organizationId:string;actorUserId:string;operationId:string;kind:'create'|'revoke';attempted:boolean;accepted:boolean}>
export type PendingRecipientLink=Readonly<{organizationId:string;caseId:string;command:ExternalRecipientLinkCommand;attempted:boolean;accepted:boolean;acceptedReceiptId?:string}>
type Fetcher=typeof fetch
async function request<T>(url:string,schema:z.ZodType<T>,options:RequestInit={},fetcher:Fetcher=fetch):Promise<T>{
 const response=await fetcher(url,{...options,cache:'no-store',credentials:'same-origin',headers:{Accept:'application/json',...(options.body?{'Content-Type':'application/json'}:{}),...options.headers}})
 if(!response.ok)throw new RecipientClientError(response.status,'request')
 let body:unknown
 try{const source=await response.text();if(source.length>65536)throw Error('bounded response');body=JSON.parse(source)}catch{throw new RecipientClientError(response.status,'invalid')}
 if(!isRecord(body)||body.success!==true)throw new RecipientClientError(response.status,'invalid')
 const parsed=schema.safeParse(envelopeData(body));if(!parsed.success)throw new RecipientClientError(response.status,'invalid')
 return parsed.data
}
const codeUrl='/api/representation/recipient-code'
const linkUrl=(caseId:string)=>'/api/grievances/'+encodeURIComponent(uuid.parse(caseId))+'/external-recipients'
export async function readRecipientCode(scope:Pick<PendingRecipientCode,'organizationId'|'actorUserId'|'operationId'>,signal?:AbortSignal,fetcher:Fetcher=fetch){
 const codeId=uuid.parse(scope.operationId),orgId=uuid.parse(scope.organizationId)
 const view=await request(codeUrl+'?codeId='+encodeURIComponent(codeId),RecipientCodeViewSchema,{signal},fetcher)
 if(view.codeId!==codeId||view.organizationId!==orgId||view.recipientUserId!==scope.actorUserId)
  throw new RecipientClientError(200,'invalid');return view
}
export async function listRecipientCodes(scope:Pick<PendingRecipientCode,'organizationId'|'actorUserId'>,signal?:AbortSignal,fetcher:Fetcher=fetch){
 const value=await request(codeUrl,ownCodes,{signal},fetcher)
 if(value.organizationId!==uuid.parse(scope.organizationId)||value.recipientUserId!==scope.actorUserId)throw new RecipientClientError(200,'invalid');return value
}
export async function readRecipientLink(organizationId:string,caseId:string,operationId:string,signal?:AbortSignal,fetcher:Fetcher=fetch){
 organizationId=uuid.parse(organizationId);caseId=uuid.parse(caseId);operationId=uuid.parse(operationId)
 const view=await request(linkUrl(caseId)+'?operationId='+encodeURIComponent(operationId),RecipientLinkViewSchema,{signal},fetcher)
 if(view.organizationId!==organizationId||view.caseId!==caseId||view.operationId!==operationId)throw new RecipientClientError(200,'invalid');return view
}
export async function readRecipientContext(organizationId:string,caseId:string,signal?:AbortSignal,fetcher:Fetcher=fetch){
 organizationId=uuid.parse(organizationId);caseId=uuid.parse(caseId)
 const value=await request(linkUrl(caseId),context,{signal},fetcher)
 if(value.organizationId!==organizationId||value.caseId!==caseId)throw new RecipientClientError(200,'invalid');return value
}
export async function listRecipientLinks(organizationId:string,caseId:string,signal?:AbortSignal,fetcher:Fetcher=fetch){
 organizationId=uuid.parse(organizationId);caseId=uuid.parse(caseId)
 const value=await request(linkUrl(caseId)+'?list=1',list,{signal},fetcher)
 if(value.organizationId!==organizationId||value.caseId!==caseId)throw new RecipientClientError(200,'invalid');return value
}
const throttled=(error:unknown)=>error instanceof RecipientClientError&&[401,429].includes(error.status)
export async function submitRecipientCode(intent:PendingRecipientCode,signal?:AbortSignal,fetcher:Fetcher=fetch){
 const {operationId}=ExternalRecipientCodeCommandSchema.parse({operationId:intent.operationId})
 let pending={...intent,organizationId:uuid.parse(intent.organizationId),operationId},view:RecipientCodeView|null=null
 const read=async()=>{const value=await readRecipientCode(pending,signal,fetcher)
  if(pending.kind==='revoke'&&!['revoked','consumed','expired'].includes(value.phase))throw new RecipientClientError(200,'unconfirmed')
  return value}
 if(pending.attempted){try{view=await read();return{verified:true as const,pending,view}}catch(error){
  if(signal?.aborted||pending.accepted||throttled(error))return{verified:false as const,pending,view:null}
 }}
 pending={...pending,attempted:true}
 try{
  if(pending.kind==='create'){
   const accepted=await request(codeUrl,codeAccepted,{method:'POST',signal,body:JSON.stringify({operationId:pending.operationId})},fetcher)
   if(accepted.codeId!==pending.operationId)throw new RecipientClientError(200,'invalid')
  }else{
   const accepted=await request(codeUrl,codeRevoked,{method:'DELETE',signal,body:JSON.stringify({operationId:pending.operationId})},fetcher)
   if(accepted.codeId!==pending.operationId)throw new RecipientClientError(200,'invalid')
  }
  pending={...pending,accepted:true}
 }catch(error){if(signal?.aborted||throttled(error))return{verified:false as const,pending,view:null}}
 try{view=await read();return{verified:true as const,pending,view}}catch{return{verified:false as const,pending,view:null}}
}
export async function submitRecipientLink(intent:PendingRecipientLink,signal?:AbortSignal,fetcher:Fetcher=fetch){
 const command=ExternalRecipientLinkCommandSchema.parse(intent.command);let pending={...intent,organizationId:uuid.parse(intent.organizationId),caseId:uuid.parse(intent.caseId),command}
 const read=async()=>{const view=await readRecipientLink(pending.organizationId,pending.caseId,command.operationId,signal,fetcher)
  if(view.codeId!==command.token.split('.')[1]||(pending.acceptedReceiptId&&view.receiptId!==pending.acceptedReceiptId)
   ||view.source!==command.source||Date.parse(view.effectiveAt)!==Date.parse(command.effectiveAt)||Date.parse(view.expiresAt)!==Date.parse(command.expiresAt))
   throw new RecipientClientError(200,'invalid')
  return view}
 if(pending.attempted){try{return{verified:true as const,pending,view:await read()}}catch(error){
  if(signal?.aborted||pending.accepted||throttled(error))return{verified:false as const,pending,view:null}
 }}
 pending={...pending,attempted:true}
 try{
  const accepted=await request(linkUrl(pending.caseId),linkAccepted,{method:'POST',signal,body:JSON.stringify(command)},fetcher)
  if(accepted.operationId!==command.operationId)throw new RecipientClientError(200,'invalid')
  pending={...pending,accepted:true,acceptedReceiptId:accepted.receiptId}
 }catch(error){if(signal?.aborted||throttled(error))return{verified:false as const,pending,view:null}}
 try{return{verified:true as const,pending,view:await read()}}catch{return{verified:false as const,pending,view:null}}
}
