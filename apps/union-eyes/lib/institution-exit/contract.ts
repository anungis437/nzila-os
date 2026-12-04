/** Metadata declarations are neither content admission nor an adopted legal instrument. */
import { z } from 'zod'
const canonicalUuid = () =>
  z
    .string()
    .uuid()
    .transform((value) => value.toLowerCase())
export const INSTITUTION_EXIT_PURPOSE = 'ue_institution_exit_metadata_v1' as const
export const declaredObjectSchema = z
  .object({
    kind: z.enum([
      'primary_case',
      'formal_grievance',
      'document',
      'conversation',
      'account',
      'other_system',
    ]),
    id: canonicalUuid(),
  })
  .strict()
export const institutionExitInput = z
  .object({
    operationId: canonicalUuid(),
    targetOrganizationId: canonicalUuid(),
    reason: z.string().trim().min(1).max(1000),
    declaredObjects: z.array(declaredObjectSchema).max(100),
  })
  .strict()
  .refine(
    (x) =>
      new Set(x.declaredObjects.map((v) => v.kind + ':' + v.id)).size === x.declaredObjects.length,
    'Duplicate declared scope',
  )
export const operationInput = z.object({ operationId: canonicalUuid() }).strict()
export const selectedReceiptInput = z
  .object({ operationId: canonicalUuid(), selectedCaseRequestId: canonicalUuid() })
  .strict()
export const caseObservationInput = z
  .object({
    operationId: canonicalUuid(),
    kind: z.enum(['primary_case', 'formal_grievance']),
    id: canonicalUuid(),
  })
  .strict()
export const INSTITUTION_EXIT_BLOCKERS = [
  'controller_authority_not_adopted',
  'cross_resource_retention_not_adopted',
  'cross_resource_holds_not_verified',
  'whole_institution_inventory_unknown',
  'external_transfer_not_verified',
  'live_deletion_not_authorized',
] as const
const assessment = z
  .object({
    kind: z.literal('assessment'),
    coverage: z.literal('unknown'),
    declaredObjects: z.number().int().nonnegative().max(100),
    blockers: z.array(z.enum(INSTITUTION_EXIT_BLOCKERS)),
    organizationComplete: z.literal(false),
    deletionAllowed: z.literal(false),
  })
  .strict()
const selfReceipt = z
  .object({
    kind: z.literal('prior_selected_case_self_receipt'),
    sourceRequestId: canonicalUuid(),
    artifactId: canonicalUuid(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    bytes: z.number().int().positive().max(2097152),
    acknowledgedAt: z.string(),
    organizationComplete: z.literal(false),
    externalTransferVerified: z.literal(false),
    currentContentAuthority: z.literal('not_conferred'),
  })
  .strict()
const recovery = z
  .object({
    kind: z.literal('recovery_checkpoint'),
    lastVerifiedSequence: z.number().int().nonnegative().max(1000),
    coverage: z.literal('unknown'),
    liveDeletion: z.literal('disabled'),
  })
  .strict()
const synthetic = z
  .object({
    kind: z.literal('owned_synthetic_deletion_observation'),
    fixtureId: canonicalUuid(),
    objectId: canonicalUuid(),
    operationId: canonicalUuid(),
    deletionOperationId: canonicalUuid(),
    expectedETag: z.string().regex(/^[a-f0-9]{64}$/),
    outcome: z.enum(['started', 'uncertain', 'blocked_etag', 'verified_absent']),
    attempt: z.number().int().min(1).max(10),
    liveTenantDeletion: z.literal(false),
    scope: z.literal('owned_synthetic_fixture_only'),
  })
  .strict()
const caseAuthority = z
  .object({
    kind: z.literal('case_authority_observation'),
    caseKind: z.enum(['primary_case', 'formal_grievance']),
    caseId: canonicalUuid(),
    authority: z.enum(['present_at_checked_instant', 'not_available']),
    checkedAt: z.string().datetime(),
    sourceBindingSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
    sourceVersionSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
    decisionSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
    contentExported: z.literal(false),
    attachmentCoverage: z.literal('not_evaluated'),
    currentContentAuthority: z.literal('must_recheck'),
    organizationComplete: z.literal(false),
  })
  .strict()
export const institutionExitReceiptSchema = z
  .discriminatedUnion('kind', [
    assessment,
    selfReceipt,
    recovery,
    synthetic,
    // The cross-field binding invariant is applied below to keep the discriminator strict.
    caseAuthority,
  ])
  .refine(
    (value) =>
      value.kind !== 'case_authority_observation' ||
      (value.authority === 'present_at_checked_instant'
        ? [value.sourceBindingSha256, value.sourceVersionSha256, value.decisionSha256].every(
            Boolean,
          )
        : [value.sourceBindingSha256, value.sourceVersionSha256, value.decisionSha256].every(
            (v) => v === null,
          )),
    'Case authority source binding required',
  )
export type InstitutionExitReceipt = z.infer<typeof institutionExitReceiptSchema>
export type InstitutionExitActor = { userId: string; organizationId: string }
export const institutionExitCursor = z
  .object({
    at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
    id: canonicalUuid(),
  })
  .strict()

export function canonicalDeclaredObjects(rows: readonly { kind: string; id: string }[]) {
  return rows
    .map(({ kind, id }) => ({ kind, id: id.toLowerCase() }))
    .sort((a, b) => (a.kind + ':' + a.id).localeCompare(b.kind + ':' + b.id))
}
