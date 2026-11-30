import { z } from 'zod'

export const FORMAL_CASE_DOCUMENT_MATTER = 'grievance'
export const FormalCaseDocumentInput = z.object({
  intakeId: z.string().uuid(),
  title: z.string().trim().min(1).max(300),
  documentType: z.enum(['intake_form', 'evidence', 'witness_statement', 'employer_response',
    'union_brief', 'arbitration_submission', 'settlement_agreement', 'correspondence', 'photo', 'other']),
  privacyLabel: z.enum(['public_internal', 'team_confidential', 'lro_confidential', 'privileged', 'case_restricted', 'highly_sensitive']),
  containsPii: z.boolean().optional(), containsMedicalSensitive: z.boolean().optional(),
  containsLegalPrivilege: z.boolean().optional(), memberPii: z.boolean().optional(),
  medicalSensitive: z.boolean().optional(), disciplinarySensitive: z.boolean().optional(),
}).strict()
export type FormalCaseDocumentInput = z.infer<typeof FormalCaseDocumentInput>
export const FormalCaseDocumentReceipt = z.object({
  documentId: z.string().uuid(), versionId: z.string().uuid(),
  grievanceId: z.string().uuid(), replay: z.boolean(),
}).strict()
