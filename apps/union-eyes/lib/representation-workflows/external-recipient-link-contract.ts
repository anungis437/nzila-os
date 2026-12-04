/** Recorded recipient identity claim; never a release/authority grant. */
import {z} from 'zod'
import {isPrincipalId} from '@/lib/authority/store/executor'
import {ExternalRecipientCodeTokenSchema,ExternalRecipientCodeSourceSchema} from './external-recipient-code-contract'
const uuid=z.string().uuid().transform(value=>value.toLowerCase()),principal=z.string().refine(isPrincipalId),digest=z.string().regex(/^[a-f0-9]{64}$/)
const instant=z.string().datetime({offset:true}).refine(v=>Number.isFinite(Date.parse(v)))
export const ExternalRecipientLinkCommandSchema=z.object({operationId:uuid,token:ExternalRecipientCodeTokenSchema,
 source:z.string().trim().min(1).max(2000).refine(v=>!/[\u0000-\u001f\u007f]/.test(v)),effectiveAt:instant,expiresAt:instant}).strict()
 .refine(v=>Date.parse(v.effectiveAt)<Date.parse(v.expiresAt),'The recorded authority term must end after it starts')
export const ExternalRecipientLinkSourceSchema=z.object({version:z.literal(1),phase:z.literal('consumed'),codeId:uuid,
 codeOrganizationId:uuid,recipientUserId:principal,tokenSha256:digest,recordedAt:instant,
 sourceOrganizationId:uuid,caseId:uuid,representationAuthorityId:uuid,operationId:uuid,
 representedMemberUserId:principal,representedDirectoryId:uuid,identityLineageSha256:digest.nullable(),
 authoritySource:z.string().min(1).max(2000),authorityEffectiveAt:instant,authorityExpiresAt:instant}).strict()
 .superRefine((v,c)=>{
  if(v.sourceOrganizationId===v.codeOrganizationId||Date.parse(v.authorityEffectiveAt)>=Date.parse(v.authorityExpiresAt))
   c.addIssue({code:'custom',message:'The exact external recipient and source term are required'})
 })
export const ExternalRecipientLinkContextSchema=z.object({code:ExternalRecipientCodeSourceSchema,terminal:z.unknown().nullable(),
 organizationId:uuid,caseId:uuid,actorUserId:principal,representedMemberUserId:principal,representedDirectoryId:uuid,
 identityLineageSha256:digest.nullable(),recipientUserId:principal,recipientOrganizationId:uuid}).strict()
export type ExternalRecipientLinkCommand=z.infer<typeof ExternalRecipientLinkCommandSchema>
