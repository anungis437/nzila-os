/** A bounded case export is not an institutional controller or erasure mandate. */
import { z } from 'zod'
export const TENANT_EXIT_PURPOSE = 'ue_tenant_exit_selected_cases_v1' as const
export const TENANT_EXIT_MAX_CASES = 10
export const TENANT_EXIT_MAX_BYTES = 2 * 1024 * 1024
export const tenantExitRequestSchema = z
  .object({
    operationId: z.string().uuid(),
    reason: z.string().trim().min(1).max(1000),
    cases: z
      .array(z.object({ kind: z.literal('claim'), id: z.string().uuid() }).strict())
      .min(1)
      .max(TENANT_EXIT_MAX_CASES)
      .refine(
        (rows) => new Set(rows.map((row) => row.id.toLowerCase())).size === rows.length,
        'Cases must be distinct',
      ),
  })
  .strict()
export const tenantExitTransferSchema = z
  .object({
    artifactId: z.string().uuid(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    bytes: z.number().int().positive().max(TENANT_EXIT_MAX_BYTES),
    confirmation: z.literal('downloaded_and_digest_verified'),
    downloadToken: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()
export type TenantExitRequestInput = z.infer<typeof tenantExitRequestSchema>
export type TenantExitActor = { userId: string; organizationId: string }
export const TENANT_EXIT_BOUNDARIES = {
  scope: 'selected_primary_case_fields_member_staff_notes_and_audit_headers',
  excluded: [
    'member_identity',
    'attachments',
    'voice_transcriptions',
    'witness_details',
    'previous_report_details',
    'arbitrary_metadata',
    'AI_analysis',
    'financial_fields',
    'admin_system_notes',
    'audit_details',
  ],
  attachmentsIncluded: false,
  maximumNotesPerCase: 200,
  maximumAuditHeadersPerCase: 200,
  maximumArtifactBytes: TENANT_EXIT_MAX_BYTES,
  organizationComplete: false,
  institutionController: 'not_verified',
  retentionAndHolds: 'adopted_institution_policy_required',
  deletion: 'blocked_no_destructive_executor',
} as const
export type TenantExitInventoryEntry = {
  kind: 'claim'
  id: string
  disposition: 'included' | 'not_available_for_export'
}
export function canonicalExitCases(input: TenantExitRequestInput) {
  return input.cases
    .map((row) => ({ kind: row.kind, id: row.id.toLowerCase() }))
    .sort((a, b) => a.id.localeCompare(b.id))
}

export const tenantExitCursorSchema = z
  .object({
    createdAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
    id: z.string().uuid(),
  })
  .strict()
