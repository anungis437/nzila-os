import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { caseReadScope, type CaseActor } from '@/lib/cases/case-authorization'
import { decideCaseCapabilitiesBatch } from '@/lib/authority/store/route-adapter'
export const exitCandidateCursorSchema = z
  .object({
    createdAt: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/)
      .nullable(),
    id: z.string().uuid(),
  })
  .strict()
export async function tenantExitCandidatesIn(
  tx: RLSTx,
  actor: CaseActor,
  cursor?: z.infer<typeof exitCandidateCursorSchema>,
) {
  const after = !cursor
    ? sql``
    : cursor.createdAt === null
      ? sql`AND c.created_at IS NULL AND c.claim_id<${cursor.id}::uuid`
      : sql`AND ((c.created_at,c.claim_id)<(${cursor.createdAt}::timestamptz,${cursor.id}::uuid) OR c.created_at IS NULL)`
  const result =
    await tx.execute(sql`SELECT c.claim_id::text AS id,c.claim_number AS "claimNumber",c.claim_type AS "claimType",
  to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
  FROM public.claims c WHERE ${caseReadScope(actor, 'c')} ${after}
  ORDER BY c.created_at DESC NULLS LAST,c.claim_id DESC LIMIT 201`)
  const rows = (
    Array.isArray(result) ? result : (result as unknown as { rows: unknown[] }).rows
  ) as {
    id: string
    claimNumber: string | null
    claimType: string | null
    createdAt: string | null
  }[]
  // One complete lock set prevents cross-page lock-order inversions. Refuse
  // an exhausted scan budget rather than exposing a denied row as a cursor.
  const page = rows.slice(0, 200)
  const decisions = await decideCaseCapabilitiesBatch(tx, {
    ...actor,
    caseIds: page.map((x) => x.id),
  })
  const eligible = page.filter((row) => {
    const read = decisions.get(row.id)?.['case:read']
    return (
      read?.effect === 'allow' &&
      read.scope.visibility === 'internal' &&
      decisions.get(row.id)?.['case:export_sealed_evidence']?.effect === 'allow'
    )
  })
  if (rows.length > 200 && eligible.length <= 25)
    throw new RangeError('TENANT_EXIT_CANDIDATE_SCAN_BOUND_EXCEEDED')
  const visible = eligible.slice(0, 25)
  const last = visible.at(-1)
  return {
    items: visible.map(({ createdAt: _, ...row }) => row),
    nextCursor: eligible.length > 25 && last ? { createdAt: last.createdAt, id: last.id } : null,
    authorityIsSnapshot: true,
  }
}
