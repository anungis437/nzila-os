/**
 * A vote run outside this system (on paper or by an external provider) is recorded provider-neutrally: the provider, its
 * reference, who certified the result and when, and the certified counts per option — never ballots, voter choices or a
 * provider API. Only a DRAFT session whose adopted conduct is `external` may receive it, and only if it holds no ballot of
 * its own, so electronic and external methods are never mixed. Recording it closes the session; it is written once.
 */
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { ApiError } from '@/lib/api/errors'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { sessionGovernanceSchema } from './decision-rule'

export const externalVoteRecordInput = z
  .object({
    provider: z.string().trim().min(2).max(200),
    reference: z.string().trim().min(1).max(200),
    certifiedBy: z.string().trim().min(2).max(200),
    certifiedAt: z.string().datetime({ offset: true }),
    eligibleVoters: z.number().int().min(0).max(10_000_000),
    /** The certified choices as the external count names them; they must equal the session's options when it defines any. */
    options: z.array(z.object({ label: z.string().trim().min(1).max(500), votes: z.number().int().min(0).max(10_000_000) }).strict()).min(1).max(200),
    spoiledBallots: z.number().int().min(0).max(10_000_000),
    evidenceRef: z.string().trim().min(3).max(500),
  })
  .strict()
  .refine((v) => new Set(v.options.map((o) => o.label)).size === v.options.length, 'each choice once')
export type ExternalVoteRecordInput = z.infer<typeof externalVoteRecordInput>
export const externalResultSchema = externalVoteRecordInput.and(z.object({ recordedBy: z.string(), recordedAt: z.string() }))

const rows = <T>(r: unknown): T[] => (Array.isArray(r) ? r : ((r as { rows?: T[] }).rows ?? [])) as T[]

export async function recordExternalVoteIn(tx: RLSTx, actor: { organizationId: string; userId: string }, sessionId: string, input: ExternalVoteRecordInput) {
  const [session] = rows<{ status: string; settings: unknown; metadata: Record<string, unknown> | null }>(
    await tx.execute(sql`SELECT status, settings, metadata FROM public.voting_sessions WHERE id=${sessionId}::uuid AND organization_id=${actor.organizationId}::uuid FOR UPDATE`),
  )
  if (!session) throw ApiError.notFound('Voting session')
  const governance = sessionGovernanceSchema.safeParse(session.settings ?? {})
  if (!governance.success || governance.data.conduct?.method !== 'external')
    throw ApiError.conflict('Only a session conducted externally receives an external result.', { code: 'NOT_AN_EXTERNAL_SESSION' })
  if (session.status !== 'draft' || session.metadata?.externalResult)
    throw ApiError.conflict('An external result is recorded once, before the session is used.', { code: 'EXTERNAL_RESULT_ALREADY_RECORDED' })
  const [ballots] = rows<{ n: number }>(await tx.execute(sql`SELECT count(*)::int AS n FROM public.votes WHERE session_id=${sessionId}::uuid`))
  if (Number(ballots.n) > 0) throw ApiError.conflict('This session holds electronic ballots; methods are never mixed.', { code: 'METHODS_MIXED' })
  const known = rows<{ text: string }>(await tx.execute(sql`SELECT text FROM public.voting_options WHERE session_id=${sessionId}::uuid`)).map((o) => o.text)
  if (known.length > 0 && (known.length !== input.options.length || !input.options.every((o) => known.includes(o.label))))
    throw ApiError.badRequest('The certified result must name every option of the session exactly once.')
  const [now] = rows<{ at: string }>(await tx.execute(sql`SELECT transaction_timestamp() AS at`))
  if (new Date(input.certifiedAt).getTime() > new Date(now.at).getTime()) throw ApiError.badRequest('The certification cannot be in the future.')
  const record = { ...input, recordedBy: actor.userId, recordedAt: new Date(now.at).toISOString() }
  await tx.execute(sql`UPDATE public.voting_sessions
      SET metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('externalResult', ${JSON.stringify(record)}::jsonb),
          status = 'closed', total_eligible_voters = ${input.eligibleVoters}, updated_at = now()
    WHERE id=${sessionId}::uuid AND organization_id=${actor.organizationId}::uuid AND status='draft'`)
  await persistAtomicAudit(tx, {
    organizationId: actor.organizationId,
    userId: actor.userId,
    action: 'voting_session.external_result_recorded',
    resourceType: 'voting_sessions',
    resourceId: sessionId,
    details: { provider: input.provider, reference: input.reference, certifiedBy: input.certifiedBy, certifiedAt: input.certifiedAt, evidenceRef: input.evidenceRef },
  })
  return { sessionId, status: 'closed' as const, externalResult: record }
}
