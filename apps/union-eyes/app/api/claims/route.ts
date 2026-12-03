import { recordIntakeProcedureReviewIn } from '@/lib/procedural-rules/grievance-procedure'
import { CASE_HANDLER_ROLES } from '@/lib/cases/case-role-access';
/**
 * CRUD collection route for claims
 *
 * @deprecated Prefer `/api/cases` for new consumers. `/api/cases` has
 * full audit logging, evidence packs, and richer sub-routes (assign,
 * timeline, transition, notes, export). This endpoint remains for
 * portal and mobile backward compatibility.
 */
import { getTableColumns,inArray, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { parseCrudPagination } from '@/lib/api/pagination'
import { formalContinuationReadColumns, formalContinuationReadJoins } from '@/lib/cases/formal-continuation-read'
import { withApi } from '@/lib/api/with-api'
import { ApiError } from '@/lib/api/errors'
import { claims } from '@/db/schema'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { allocateClaimNumber } from '@/lib/claims/claim-number'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { requireCaseFilingCapacity,getCaseActor,caseReadScope } from '@/lib/cases/case-authorization'
import { decideCaseCapabilitiesBatch } from '@/lib/authority/store/route-adapter'
import {memberCaseListView,type CaseListRow}from '@/lib/cases/case-list'
import { z } from 'zod'

const claimCreateSchema = z
  .object({
    claimType: z
      .enum([
        'grievance_discipline',
        'grievance_schedule',
        'grievance_pay',
        'workplace_safety',
        'discrimination_age',
        'discrimination_gender',
        'discrimination_race',
        'discrimination_disability',
        'discrimination_other',
        'harassment_sexual',
        'harassment_workplace',
        'wage_dispute',
        'contract_dispute',
        'retaliation',
        'wrongful_termination',
        'other',
        'harassment_verbal',
        'harassment_physical',
      ])
      .optional(),
    description: z
      .string()
      .min(10, 'Description must be at least 10 characters')
      .max(10000)
      .optional(),
    incidentDate: z.string().optional().nullable(),
    location: z.string().max(500).optional().nullable(),
    desiredOutcome: z.string().max(5000).optional().nullable(),
    witnessesPresent: z.boolean().optional(),
    witnessDetails: z.string().max(5000).optional().nullable(),
    priority: z.enum(['low', 'medium', 'high', 'critical']).optional(),
    // The other two ways a case is opened (/api/cases, /api/cases/intake) store false when the body says nothing; the column's own default is true.
    isAnonymous: z.boolean().optional().default(false),
    claimAmount: z.union([z.string(), z.number()]).optional().nullable(),
    status: z
      .enum([
        'submitted',
        'under_review',
        'assigned',
        'investigation',
        'pending_documentation',
        'resolved',
        'rejected',
        'closed',
      ])
      .optional(),
  })
  .passthrough()

export const dynamic = 'force-dynamic'

/** Preserve the legacy complete pagination contract with an authorized, fixed member projection. */
export const GET = withApi({
  auth: { required: true, minRole: 'member' },
  openapi: { tags: ['Claims'], summary: 'List the caller’s claims' },
}, async ({ request, organizationId, userId }) => {
  if (!organizationId || !userId) throw ApiError.forbidden()
  const { page, limit, offset } = parseCrudPagination(new URL(request.url).searchParams, 50)
  const actor=await getCaseActor()
  if(actor.organizationId!==organizationId||actor.userId!==userId)throw ApiError.forbidden()
  return withRLSContext({ organizationId }, async tx => {
    const c = alias(claims, 'c')
    const columns = sql.join(Object.entries(getTableColumns(c)).map(([name,column]) => sql`${column} AS ${sql.identifier(name)}`), sql`, `)
    const scope = sql`c.organization_id=${organizationId}::uuid AND c.member_id=${userId} AND ${caseReadScope(actor,'c')}`
    // Authorise the whole scoped identity set before pagination: unreadable rows never inflate page totals.
    const candidates=Array.from(await tx.execute(sql`SELECT c.claim_id::text AS id FROM claims c WHERE ${scope} ORDER BY c.created_at DESC,c.claim_id DESC`)) as Array<{id:string}>
    const decisions=await decideCaseCapabilitiesBatch(tx,{...actor,caseIds:candidates.map(row=>row.id)})
    const readable=candidates.filter(row=>decisions.get(row.id)?.['case:read'].effect==='allow')
    const total=readable.length, ids=readable.slice(offset,offset+limit).map(row=>row.id)
    const rows=ids.length ? await tx.execute(sql`SELECT ${columns},${formalContinuationReadColumns()} FROM claims c
      ${formalContinuationReadJoins()} WHERE ${scope} AND ${inArray(c.claimId,ids)}
      ORDER BY c.created_at DESC,c.claim_id DESC`) : []
    return { data: Array.from(rows).map(row=>memberCaseListView(row as unknown as CaseListRow)), pagination: {page,limit,total,totalPages:Math.ceil(total/limit)} }
  })
})

/**
 * Custom POST: auto-generates claimNumber (CLM-YYYYMMDD-XXXX)
 * and auto-sets memberId from the authenticated user.
 */
export const POST = withApi(
  {
    auth: { required: true, roles: [...CASE_HANDLER_ROLES] },
    openapi: {
      tags: ['Claims'],
      summary: 'Create claim',
      description: 'Creates a new claim with auto-generated claim number.',
    },
  },
  async ({ body, organizationId, userId }) => {
    // Every field of a claim is optional, so a missing or malformed body would otherwise validate as `{}` and create an empty claim.
    if (body === undefined || body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw ApiError.badRequest('A JSON object body is required')
    }
    const parsed = claimCreateSchema.safeParse(body)
    if (!parsed.success) {
      throw ApiError.badRequest(parsed.error.issues.map((e) => e.message).join('; '))
    }
    const validatedBody = parsed.data

    if (!organizationId) {
      throw ApiError.badRequest(
        'No active organization. Please select an organization and try again.',
      )
    }

    // Ordinary same-organization create uses the tenant runtime role.
    // System context is reserved for background, webhook, and maintenance work.
    return withRLSContext({ organizationId }, async (tx) => {
      // Opening a case is a capacity (staff), checked on the canonical membership, not a role rank.
      await requireCaseFilingCapacity(tx, { userId: userId!, organizationId }, 'handler')
      const claimNumber = await allocateClaimNumber(tx, organizationId)

      // Extract incidentDate separately — Drizzle's PgTimestamp.mapToDriverValue
      // calls .toISOString() and requires a Date object, not a raw date string.
      const { incidentDate: rawIncidentDate, ...restBody } = validatedBody
      const values = {
        ...restBody,
        incidentDate: rawIncidentDate ? new Date(String(rawIncidentDate)) : undefined,
        claimNumber,
        organizationId,
        memberId: userId,
      } as typeof claims.$inferInsert

      const [row] = await tx.insert(claims).values(values).returning()
      // Mandatory canonical audit shares this transaction: an audit failure rolls the claim back.
      await persistAtomicAudit(tx, {
        organizationId,
        action: 'claim.create',
        resourceType: 'claims',
        resourceId: row.claimId,
        userId,
        details: {
          claimNumber,
          claimType: row.claimType,
          priority: row.priority,
          route: '/api/claims',
        },
      })
      await recordIntakeProcedureReviewIn(tx, { organizationId, userId: userId!, caseKind: 'claim' }, row.claimId)
      return { data: row }
    })
  },
)
