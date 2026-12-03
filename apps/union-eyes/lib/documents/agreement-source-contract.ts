import { z } from 'zod'
const sha = z.string().regex(/^[a-f0-9]{64}$/)
/** Server-recorded source admission provenance. This is a stored record shape, not an upload or client assertion. */
export const AgreementSourceRecordSchema = z
  .object({
    documentId: z.string().uuid(),
    versionId: z.string().uuid(),
    versionNo: z.number().int().positive(),
    intakeId: z.string().uuid(),
    contentHash: sha,
    storageKeyDigest: sha,
    sizeBytes: z.number().int().positive(),
    mimeType: z.string().min(1),
    scan: z
      .object({
        status: z.literal('clean'),
        engine: z.literal('clamav'),
        scannedAt: z.string().datetime({ offset: true }),
      })
      .strict(),
    attachedBy: z.string().min(1),
    attachedAt: z.string().datetime({ offset: true }),
  })
  .strict()
export type AgreementSourceRecord = z.infer<typeof AgreementSourceRecordSchema>

/** The actual read/write API views, shared with the client that verifies them. */
export const AgreementSourceViewSchema = z
  .object({
    agreementId: z.string().uuid(),
    agreementVersion: z.number().int().positive(),
    source: AgreementSourceRecordSchema.nullable(),
  })
  .strict()
export type AgreementSourceView = z.infer<typeof AgreementSourceViewSchema>
export const AgreementSourceWriteViewSchema = AgreementSourceViewSchema.extend({
  source: AgreementSourceRecordSchema,
  replay: z.boolean(),
})
export type AgreementSourceWriteView = z.infer<typeof AgreementSourceWriteViewSchema>
export const AgreementSourceAnswerSchema = z.union([
  AgreementSourceWriteViewSchema,
  AgreementSourceViewSchema,
])

/** Only persisted version identities needed to select the uploaded agreement bytes. */
export const AgreementDocumentVersionsSchema = z.object({
  versions: z.array(
    z.object({
      id: z.string().uuid(),
      versionNo: z.number().int().positive(),
    }),
  ),
})
