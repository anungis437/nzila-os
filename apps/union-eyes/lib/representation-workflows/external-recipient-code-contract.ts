/** Browser-safe wire contracts. A sharing code confers no authority. */
import {z} from 'zod'
import {isPrincipalId} from '@/lib/authority/store/executor'
export const EXTERNAL_RECIPIENT_CODE_OPERATION='ue.external-packet.recipient-code/1' as const
export const EXTERNAL_RECIPIENT_CODE_TTL_SECONDS=900
const uuid=z.string().uuid().transform(value=>value.toLowerCase()),digest=z.string().regex(/^[a-f0-9]{64}$/)
const codeUuid=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i).transform(value=>value.toLowerCase())
const principal=z.string().refine(isPrincipalId)
const instant=z.string().datetime({offset:true}).refine(v=>Number.isFinite(Date.parse(v)))
export const ExternalRecipientCodeCommandSchema=z.object({operationId:codeUuid}).strict()
export const ExternalRecipientCodeTokenSchema=z.string().regex(/^uep1\.[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$/)
export const ExternalRecipientCodeSourceSchema=z.object({version:z.literal(1),phase:z.literal('created'),codeId:codeUuid,
 organizationId:uuid,recipientUserId:principal,tokenSha256:digest,createdAt:instant,expiresAt:instant}).strict().superRefine((v,c)=>{
 if(Date.parse(v.expiresAt)-Date.parse(v.createdAt)!==EXTERNAL_RECIPIENT_CODE_TTL_SECONDS*1000)
  c.addIssue({code:'custom',message:'The sharing code term must equal the server term'})
})
export const ExternalRecipientCodeRevocationSchema=z.object({version:z.literal(1),phase:z.literal('revoked'),codeId:uuid,
 codeOrganizationId:uuid,recipientUserId:principal,tokenSha256:digest,recordedAt:instant,
 sourceOrganizationId:z.null(),caseId:z.null(),representationAuthorityId:z.null()}).strict()
export type ExternalRecipientCodeSource=z.infer<typeof ExternalRecipientCodeSourceSchema>
export type ExternalRecipientCodeRevocation=z.infer<typeof ExternalRecipientCodeRevocationSchema>
export const ExternalRecipientCodeIdentitySchema=z.object({organizationId:uuid,recipientUserId:principal,codeId:codeUuid}).strict()
