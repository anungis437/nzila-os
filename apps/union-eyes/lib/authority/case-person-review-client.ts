import {z} from 'zod'
import {envelopeData} from '@/lib/client/api-envelope'
import {casePersonReviewReceiptSchema,casePersonReviewInput,type CasePersonReviewInput,type CasePersonReviewRecord} from './case-person-review-contract'
const phase=z.enum(['proposed','verified','finalized','rejected','withdrawn'])
const record=z.object({id:z.uuid(),actorUserId:z.string(),recordedAt:z.string().datetime({offset:true}),receipt:casePersonReviewReceiptSchema}).refine(value=>
 value.receipt.caseId===value.receipt.sourceSnapshot.caseId&&value.receipt.caseKind===value.receipt.sourceSnapshot.caseKind
 &&value.receipt.phase===value.receipt.request.phase&&value.receipt.proposalId===value.receipt.request.proposalId
 &&(value.receipt.phase!=='proposed'||value.id===value.receipt.proposalId),'Receipt source/phase tuple mismatch')
const caseView=z.object({caseId:z.uuid(),caseKind:z.literal('grievance'),actorUserId:z.string().min(1),sourceFingerprint:z.string().regex(/^[a-f0-9]{64}$/),personVersion:z.number().int().nonnegative(),canPropose:z.literal(true),records:z.array(record)})
const queue=z.object({page:z.number().int().positive(),hasNext:z.boolean(),records:z.array(record.safeExtend({progress:phase,profile:z.object({name:z.string(),email:z.string(),status:z.string()}).nullable()}))})
const profiles=z.object({profiles:z.array(z.object({directoryId:z.uuid(),name:z.string(),email:z.string()}))})
export type CasePersonView=z.infer<typeof caseView>
export type CasePersonQueue=z.infer<typeof queue>
export class CasePersonClientError extends Error{constructor(public readonly status:number,public readonly code:string){super(code)}}
const base=(id:string)=>'/api/grievances/'+encodeURIComponent(z.uuid().parse(id))+'/person-identity-reviews'
async function read<T>(url:string,organizationId:string,schema:z.ZodType<T>,signal?:AbortSignal):Promise<T>{
 const response=await fetch(url,{headers:{'x-organization-id':z.uuid().parse(organizationId)},signal,cache:'no-store'})
 if(!response.ok)throw new CasePersonClientError(response.status,'identity_review_read_failed')
 const json=await response.json(),parsed=schema.safeParse(envelopeData(json))
 if(!parsed.success)throw new CasePersonClientError(502,'identity_review_invalid_readback')
 return parsed.data
}
const bound=(value:CasePersonReviewRecord,org:string,id?:string)=>value.receipt.sourceSnapshot.organizationId===org.toLowerCase()
 &&(!id||value.receipt.caseId===id.toLowerCase())
export const readCasePersonView=async(org:string,id:string,signal?:AbortSignal)=>{
 const value=await read(base(id),org,caseView,signal)
 if(value.caseId.toLowerCase()!==id.toLowerCase()||value.records.some(r=>!bound(r,org,id)))throw new CasePersonClientError(502,'identity_review_scope_mismatch')
 return value
}
export const readCasePersonQueue=async(org:string,page=1,signal?:AbortSignal)=>{
 const value=await read('/api/admin/member-identity-reviews?page='+page,org,queue,signal)
 if(value.page!==page||value.records.some(r=>!bound(r,org)))throw new CasePersonClientError(502,'identity_review_scope_mismatch')
 return value
}
export const searchCasePersonProfiles=(org:string,id:string,search:string,signal?:AbortSignal)=>read(base(id)+'?search='+encodeURIComponent(search),org,profiles,signal)
export interface PendingCasePersonCommand {organizationId:string;caseId:string;input:CasePersonReviewInput;acceptedRecordId?:string}
const equal=(left:unknown,right:unknown):boolean=>{
 if(left===right)return true
 if(!left||!right||typeof left!=='object'||typeof right!=='object'||Array.isArray(left)||Array.isArray(right))return false
 const a=left as Record<string,unknown>,b=right as Record<string,unknown>,keys=Object.keys(a)
 return keys.length===Object.keys(b).length&&keys.every(k=>Object.prototype.hasOwnProperty.call(b,k)&&equal(a[k],b[k]))
}
/** Retain the SAME intent across lost/invalid acknowledgements. The caller must independently
 * reload the authoritative case/queue record; this helper never reports an unverified write saved. */
export async function submitCasePersonCommand(pending:PendingCasePersonCommand,signal?:AbortSignal):Promise<{pending:PendingCasePersonCommand;record:CasePersonReviewRecord|null;verified:boolean}>{
 const input=casePersonReviewInput.parse(pending.input),parsedId=z.uuid().parse(pending.caseId)
 let acknowledged=pending
 try{
  const response=await fetch(base(parsedId),{method:'POST',headers:{'content-type':'application/json','x-organization-id':z.uuid().parse(pending.organizationId)},body:JSON.stringify(input),signal})
  if(!response.ok){if(response.status>=400&&response.status<500)throw new CasePersonClientError(response.status,'identity_review_refused')}
  else { const json=await response.json(),receipt=z.object({record,replay:z.boolean()}).safeParse(envelopeData(json))
  if(receipt.success&&bound(receipt.data.record,pending.organizationId,parsedId)&&equal(receipt.data.record.receipt.request,input))acknowledged={...pending,acceptedRecordId:receipt.data.record.id}
  }
 }catch(error){if(error instanceof CasePersonClientError)throw error;if(signal?.aborted)throw error;}
 try{
  // Membership administrators intentionally cannot use the case-assignment read. Their
  // separate queue contains immutable proposal data; exact action receipt needs its own
  // bounded readback route, never an inferred status or a fabricated actor acknowledgement.
  const response=await read(base(parsedId)+'/receipts/'+encodeURIComponent(input.proposalId)+'?phase='+input.phase,pending.organizationId,z.object({record:record.nullable()}),signal)
  const found=response.record
  const verified=!!found&&bound(found,pending.organizationId,parsedId)&&equal(found.receipt.request,input)&&(!acknowledged.acceptedRecordId||acknowledged.acceptedRecordId===found.id)
  return{pending:verified?{...acknowledged,acceptedRecordId:found!.id}:acknowledged,record:verified?found:null,verified}
 }catch(error){if(signal?.aborted)throw error;return{pending:acknowledged,record:null,verified:false}}
}
