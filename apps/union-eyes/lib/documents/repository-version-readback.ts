import { z } from 'zod'

const readbackSchema = z.object({
  success: z.literal(true),
  data: z.object({ id: z.uuid(), versions: z.array(z.object({ id: z.uuid() })) }),
})
/** A creation receipt is confirmed only by a successful detail response naming
 * the exact accepted document and version. Malformed/lost reads remain unconfirmed. */
export function repositoryVersionReadback(body: unknown, documentId: string, versionId: string): boolean {
  const result = readbackSchema.safeParse(body)
  return result.success && result.data.data.id === documentId && result.data.data.versions.some(version => version.id === versionId)
}
