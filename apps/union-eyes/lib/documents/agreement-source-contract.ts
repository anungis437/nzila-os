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
