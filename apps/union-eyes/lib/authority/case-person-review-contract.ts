import {z} from 'zod'
import {isPrincipalId} from './store/executor'

export const CASE_PERSON_REVIEW_OPERATION='ue.case-person-reconciliation/1'
export const CASE_PERSON_REVIEW_PREFIX='case-person:'
const uuid=z.string().uuid().transform(value=>value.toLowerCase()),digest=z.string().regex(/^[a-f0-9]{64}$/)
const text=z.string().trim().min(1).max(2000).refine(value=>!/[\u0000-\u001f\u007f]/.test(value))
const version=z.number().int().min(0).max(2147483646)
const common={proposalId:uuid,evidenceRef:text,note:text}
export const casePersonReviewInput=z.discriminatedUnion('phase',[
 z.object({...common,phase:z.literal('proposed'),targetDirectoryId:uuid,expectedSourceFingerprint:digest,expectedPersonVersion:version}).strict(),
 z.object({...common,phase:z.literal('verified'),proposalReceiptId:uuid}).strict(),
 z.object({...common,phase:z.literal('finalized'),verificationReceiptId:uuid}).strict(),
 z.object({...common,phase:z.literal('rejected'),proposalReceiptId:uuid}).strict(),
 z.object({...common,phase:z.literal('withdrawn'),proposalReceiptId:uuid}).strict(),
])
export type CasePersonReviewInput=z.infer<typeof casePersonReviewInput>
export const casePersonSourceSchema=z.object({caseKind:z.literal('grievance'),caseId:uuid,organizationId:uuid,
 canonicalUserId:z.string().nullable(),legacyPersonId:uuid.nullable(),sourceSystem:z.string().nullable(),externalCaseId:z.string().nullable(),
 createdBy:z.string().nullable(),createdAt:z.string()}).strict()
export const casePersonReviewReceiptSchema=z.object({version:z.literal(1),proposalId:uuid,phase:z.enum(['proposed','verified','finalized','rejected','withdrawn']),
 caseId:uuid,caseKind:z.literal('grievance'),sourceFingerprint:digest,sourceSnapshot:casePersonSourceSchema,
 targetDirectoryId:uuid,targetUserId:z.string().refine(isPrincipalId),expectedPersonVersion:version,effectivePersonVersion:z.number().int().min(1).max(2147483647).nullable(),
 parentReceiptId:uuid.nullable(),request:casePersonReviewInput}).strict()
export type CasePersonReviewReceipt=z.infer<typeof casePersonReviewReceiptSchema>
export interface CasePersonReviewRecord {id:string;actorUserId:string;recordedAt:string;receipt:CasePersonReviewReceipt}
export const casePersonReviewKey=(proposalId:string,phase:CasePersonReviewInput['phase'])=>`${CASE_PERSON_REVIEW_PREFIX}${proposalId}:${phase}`

/** PostgreSQL computes this exact source snapshot/digest. UTC microseconds survive application transport;
 * no JavaScript date round-trip or the row's unrelated update timestamp changes person identity. */
export const casePersonSourceSql=(alias:string)=>`jsonb_build_object('caseKind','grievance','caseId',${alias}.id,'organizationId',${alias}.organization_id,
 'canonicalUserId',${alias}.represented_member_user_id,'legacyPersonId',${alias}.grievant_id,
 'sourceSystem',${alias}.source_system,'externalCaseId',${alias}.external_case_id,'createdBy',${alias}.created_by,
 'createdAt',to_char(${alias}.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))`
export const casePersonSourceDigestSql=(alias:string)=>`encode(sha256(convert_to((${casePersonSourceSql(alias)})::text,'UTF8')),'hex')`
