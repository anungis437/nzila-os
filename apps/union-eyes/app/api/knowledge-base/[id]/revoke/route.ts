/**
 * POST /api/knowledge-base/[id]/revoke — revoke one of the organization's own knowledge sources (SRC-03).
 *
 * A revoked source is excluded from every retrieval from the next query on; the record and its revocation (who, when,
 * why) are kept, and the revocation commits with its audit record. Only an organization administrator revokes, and only
 * the organization's own, not yet revoked, source.
 */
import { NextResponse } from 'next/server'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { withApi } from '@/lib/api/framework'
import { knowledgeBase } from '@/db/schema'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'

export const dynamic = 'force-dynamic'

const revokeBody = z.object({ reason: z.string().trim().min(3).max(1000) }).strict()

export const POST = withApi(
  { auth: { required: true, minRole: 'admin' }, rlsOrgContext: false, body: revokeBody, openapi: { tags: ['Knowledge base'], summary: 'Revoke a knowledge source' } },
  async ({ params, body, organizationId, userId }) => {
    if (!organizationId || !userId) return NextResponse.json({ error: 'Organization context required' }, { status: 403 })
    const id = params?.id
    if (!z.guid().safeParse(id).success) return NextResponse.json({ error: 'Invalid document id' }, { status: 400 })
    const revoked = await withRLSContext({ organizationId, userId }, async (tx) => {
      const [row] = await tx
        .update(knowledgeBase)
        .set({ revokedAt: sql`now()`, revokedBy: userId, revocationReason: body.reason })
        .where(and(eq(knowledgeBase.id, id!), eq(knowledgeBase.organizationId, organizationId), isNull(knowledgeBase.revokedAt)))
        .returning({ id: knowledgeBase.id, revokedAt: knowledgeBase.revokedAt })
      if (!row) return null
      await persistAtomicAudit(tx, {
        organizationId,
        userId,
        action: 'knowledge_base.source_revoked',
        resourceType: 'knowledge_base',
        resourceId: row.id,
        details: { reason: body.reason },
      })
      return row
    })
    if (!revoked) return NextResponse.json({ error: 'Source not found or already revoked' }, { status: 404 })
    return NextResponse.json({ success: true, data: { id: revoked.id, revokedAt: revoked.revokedAt } })
  },
)
