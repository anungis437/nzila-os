/** A recipient sharing code identifies one current portal principal. It confers
 * no representation, case, document, office, consent or release authority. */
import {createHash,createHmac,timingSafeEqual} from 'node:crypto'
import {z} from 'zod'
import {packetLifecycleKey} from './packet-lifecycle-seal'
import {ExternalRecipientCodeIdentitySchema,ExternalRecipientCodeTokenSchema,ExternalRecipientCodeSourceSchema} from './external-recipient-code-contract'
export * from './external-recipient-code-contract'

const hash=(value:string)=>createHash('sha256').update(value,'utf8').digest('hex')
function secretFor(input:{organizationId:string;recipientUserId:string;codeId:string},key:string){
 if(Buffer.byteLength(key,'utf8')<32)throw Error('Recipient sharing signing is not configured')
 const identity=ExternalRecipientCodeIdentitySchema.parse({organizationId:input.organizationId,recipientUserId:input.recipientUserId,codeId:input.codeId})
 return createHmac('sha256',key).update('ue-external-packet-recipient-code/1\n')
  .update(JSON.stringify([identity.organizationId,identity.recipientUserId,identity.codeId]))
  .digest('base64url')
}
/** Recreating a response after an unknown acknowledgement yields the SAME code.
 * No cleartext token or reversible secret is stored in the request ledger. */
export function externalRecipientSharingCode(input:{organizationId:string;recipientUserId:string;codeId:string},key=packetLifecycleKey()){
 const identity=ExternalRecipientCodeIdentitySchema.parse({organizationId:input.organizationId,recipientUserId:input.recipientUserId,codeId:input.codeId})
 const token=ExternalRecipientCodeTokenSchema.parse('uep1.'+identity.codeId+'.'+secretFor(identity,key))
 return{token,tokenSha256:hash(token)}
}
export function parseExternalRecipientSharingCode(input:unknown){
 const token=ExternalRecipientCodeTokenSchema.parse(input)
 return{codeId:token.split('.')[1],tokenSha256:hash(token)}
}
/** A SQL row is not sufficient proof that an application-issued secret belongs
 * to it. Validate the server-derived secret and exact persisted hash together. */
export function verifyExternalRecipientSharingCode(input:unknown,source:unknown,now:Date,key=packetLifecycleKey()){
 const parsed=ExternalRecipientCodeSourceSchema.parse(source),token=ExternalRecipientCodeTokenSchema.parse(input)
 const expected=externalRecipientSharingCode(parsed,key)
 if(!Number.isFinite(now.getTime())||Date.parse(parsed.createdAt)>now.getTime()||Date.parse(parsed.expiresAt)<=now.getTime()
  ||!timingSafeEqual(Buffer.from(expected.token),Buffer.from(token))||expected.tokenSha256!==parsed.tokenSha256)
  throw Error('Recipient sharing code is unavailable')
 return parsed
}
/** Revocation and consumption share ONE global primary key, including when
 * two source organizations race. Per-organization idempotency alone cannot
 * enforce single use across those organizations. This UUID grants no power. */
export function externalRecipientCodeTerminalId(codeId:string){
 const bytes=createHash('sha256').update('ue-external-packet-recipient-terminal/1\n'+z.string().uuid().parse(codeId).toLowerCase()).digest().subarray(0,16)
 bytes[6]=(bytes[6]&15)|0x80;bytes[8]=(bytes[8]&63)|0x80
 const value=bytes.toString('hex');return[value.slice(0,8),value.slice(8,12),value.slice(12,16),value.slice(16,20),value.slice(20)].join('-')
}
