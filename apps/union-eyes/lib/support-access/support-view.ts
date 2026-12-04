/**
 * Scoped, read-only support view of one organization (OPS-02), bound to a live purpose-specific support grant.
 *
 * What it answers: the organization's configuration record (identity, type, status, hierarchy position, region, sectors,
 * enabled features, commercial tier, and the NAMES of its configured settings — never their values) and its operational
 * queue metadata (ingestion batches, notification queue, inbound integration deliveries: counts per recognised state and
 * the age of the oldest open item). Service health is not inferred from these figures.
 *
 * What it never answers: case or grievance content, member or user personal data, documents, payloads, error text,
 * contact details, billing contacts, roster counts or dues settings. No table holding them is read.
 *
 * Authority, in order:
 *   1. the caller acts from the platform organization and holds a live platform-staff mandate (requirePlatformStaffAuthority);
 *   2. in ONE system transaction: the grant's lifecycle lock is taken (the same advisory lock its decision and revocation take,
 *      so a revocation cannot commit between the check and the read), the grant is checked live on the database clock
 *      (approved, verified provenance, purpose operational_diagnostics, scope read, not revoked, finite coherent window,
 *      expires_at > clock_timestamp()), the projection is read, the grant is checked live AGAIN after the read, and the read
 *      is audited — in the platform tenant (execution) and in the organization that consented — before the transaction
 *      commits. If any step fails, nothing is returned and nothing is recorded as read.
 * A refusal for want of a live grant is recorded separately as a failure in the platform tenant.
 */
import { sql } from 'drizzle-orm'
import { ApiError } from '@/lib/api/errors'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { PLATFORM_ORGANIZATION_ID } from '@/lib/authority/platform-organization'
import { withSystemContext, type RLSTx } from '@/lib/db/with-rls-context'
import { databaseResultRows } from '@/lib/db/result-rows'
import { logger } from '@/lib/logger'
import { requirePlatformStaffAuthority } from '@/lib/platform/platform-staff'
import type { OperationalActor } from '@/lib/operations/control-contract'
import { requireSupportGrantProgramme } from './support-grant-programme'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const RESOURCE_TYPE = 'ue_support_access_grants'
export const SUPPORT_VIEW_PROJECTION = 'organization_configuration_and_queue_metadata'

const INGESTION_STATES = ['pending', 'processing', 'completed', 'failed', 'partial', 'cancelled', 'queued', 'running', 'success'] as const
const INGESTION_OPEN = ['pending', 'processing', 'queued', 'running'] as const
const NOTIFICATION_STATES = ['pending', 'processing', 'completed', 'failed', 'retrying'] as const
const NOTIFICATION_OPEN = ['pending', 'processing', 'retrying'] as const
const INBOUND_STATES = ['pending', 'executed'] as const
const INBOUND_OPEN = ['pending'] as const

export interface SupportQueueMetadata {
  /** Items per recognised state; any other state value is counted as `unrecognized`, never echoed. */
  states: Record<string, number>
  /** Creation/receipt time of the oldest item still open, or null when none is open. */
  oldestOpenAt: string | null
}

export interface SupportView {
  organizationId: string
  grantId: string
  purpose: 'operational_diagnostics'
  projection: typeof SUPPORT_VIEW_PROJECTION
  expiresAt: string
  observedAt: string
  organization: {
    id: string
    name: string
    displayName: string | null
    organizationType: string
    status: string | null
    parentId: string | null
    hierarchyLevel: number | null
    provinceTerritory: string | null
    sectors: string[]
    featuresEnabled: string[]
    subscriptionTier: string | null
    configuredSettingKeys: string[]
    createdAt: string | null
    updatedAt: string | null
  }
  queues: {
    ingestionBatches: SupportQueueMetadata
    notificationQueue: SupportQueueMetadata
    inboundIntegrationDeliveries: SupportQueueMetadata
  }
  serviceHealth: 'not_assessed'
}

const iso = (value: unknown): string | null => {
  if (value === null || value === undefined) return null
  const date = value instanceof Date ? value : new Date(String(value))
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

const textList = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.map(String)
  if (typeof value === 'string' && value.startsWith('{') && value.endsWith('}'))
    return value.slice(1, -1).split(',').filter(Boolean).map((item) => item.replace(/^"|"$/g, ''))
  return []
}

/** The grant row, only while live on the database clock; null otherwise. */
async function liveViewGrant(tx: RLSTx, organizationId: string, grantId: string, granteeUserId: string) {
  const [row] = databaseResultRows<{ id: string; expires_at: unknown; observed_at: unknown }>(
    await tx.execute(sql`
      SELECT g.id::text AS id, g.expires_at, clock_timestamp() AS observed_at
        FROM public.ue_support_access_grants g
       WHERE g.id = ${grantId}::uuid
         AND g.organization_id = ${organizationId}::uuid
         AND g.grantee_user_id = ${granteeUserId}
         AND g.authority_protocol_version = 1
         AND g.purpose = 'operational_diagnostics'
         AND g.scope = 'read'
         AND g.status = 'approved'
         AND g.revoked_at IS NULL
         AND isfinite(g.created_at) AND isfinite(g.decided_at) AND isfinite(g.expires_at)
         AND g.decided_at >= g.created_at AND g.expires_at > g.decided_at
         AND g.duration_minutes BETWEEN 1 AND 240
         AND g.expires_at <= g.decided_at + make_interval(mins => g.duration_minutes)
         AND g.expires_at > clock_timestamp()
       LIMIT 1`),
  )
  return row ?? null
}

async function queueMetadata(
  tx: RLSTx,
  table: 'ingestion_batches' | 'notification_queue' | 'ue_integration_inbound_deliveries',
  timeColumn: 'created_at' | 'received_at',
  organizationId: string,
  states: readonly string[],
  open: readonly string[],
): Promise<SupportQueueMetadata> {
  const relation = sql.raw(`public.${table}`)
  const at = sql.raw(timeColumn)
  const recognised = sql.join(states.map((state) => sql`${state}`), sql`, `)
  const openStates = sql.join(open.map((state) => sql`${state}`), sql`, `)
  const counts = databaseResultRows<{ state: string; n: number | string }>(
    await tx.execute(sql`
      SELECT CASE WHEN status::text IN (${recognised}) THEN status::text ELSE 'unrecognized' END AS state, count(*) AS n
        FROM ${relation} WHERE organization_id = ${organizationId}::uuid GROUP BY 1`),
  )
  const [oldest] = databaseResultRows<{ oldest: unknown }>(
    await tx.execute(sql`
      SELECT min(${at}) AS oldest FROM ${relation}
       WHERE organization_id = ${organizationId}::uuid AND status::text IN (${openStates})`),
  )
  const result: Record<string, number> = {}
  for (const row of counts) result[row.state] = (result[row.state] ?? 0) + Number(row.n)
  return { states: result, oldestOpenAt: iso(oldest?.oldest) }
}

async function recordRefusal(actor: OperationalActor, targetOrganizationId: string, grantId: string) {
  await withSystemContext((tx) =>
    persistAtomicAudit(
      tx,
      {
        organizationId: actor.organizationId,
        userId: actor.userId,
        action: 'support_access.view.denied',
        resourceType: RESOURCE_TYPE,
        resourceId: grantId,
        details: { targetOrganizationId, grantId, purpose: 'operational_diagnostics', reason: 'no_live_purpose_grant' },
      },
      'failure',
    ),
  ).catch((error: unknown) => {
    // The refusal itself stands whether or not its record could be written; the failure to record it is reported.
    logger.error('Support view refusal could not be recorded', { targetOrganizationId, grantId, error })
  })
}

export async function readSupportView(
  actor: OperationalActor,
  targetOrganizationId: string,
  grantId: string,
): Promise<SupportView> {
  if (actor.organizationId !== PLATFORM_ORGANIZATION_ID)
    throw ApiError.forbidden('Act from the platform organization for the support view')
  if (!UUID.test(targetOrganizationId) || !UUID.test(grantId) || targetOrganizationId === PLATFORM_ORGANIZATION_ID)
    throw ApiError.forbidden('Live purpose-specific support grant required')
  await requirePlatformStaffAuthority(actor, 'platform.organization.manage')

  let refused = false
  try {
    return await withSystemContext(async (tx) => {
      await requireSupportGrantProgramme(tx)
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ue.support.grant:${grantId}`}, 0))`)
      const grant = await liveViewGrant(tx, targetOrganizationId, grantId, actor.userId)
      if (!grant) {
        refused = true
        throw ApiError.forbidden('Live purpose-specific support grant required')
      }

      const [org] = databaseResultRows<Record<string, unknown>>(
        await tx.execute(sql`
          SELECT id::text AS id, name, display_name, organization_type, status, parent_id::text AS parent_id, hierarchy_level,
                 province_territory, sectors::text[] AS sectors, features_enabled::text[] AS features_enabled, subscription_tier,
                 CASE WHEN jsonb_typeof(settings) = 'object'
                      THEN ARRAY(SELECT jsonb_object_keys(settings) ORDER BY 1) ELSE ARRAY[]::text[] END AS setting_keys,
                 created_at, updated_at
            FROM public.organizations WHERE id = ${targetOrganizationId}::uuid`),
      )
      if (!org) throw ApiError.notFound('Organization')

      const queues = {
        ingestionBatches: await queueMetadata(tx, 'ingestion_batches', 'created_at', targetOrganizationId, INGESTION_STATES, INGESTION_OPEN),
        notificationQueue: await queueMetadata(tx, 'notification_queue', 'created_at', targetOrganizationId, NOTIFICATION_STATES, NOTIFICATION_OPEN),
        inboundIntegrationDeliveries: await queueMetadata(tx, 'ue_integration_inbound_deliveries', 'received_at', targetOrganizationId, INBOUND_STATES, INBOUND_OPEN),
      }

      // The grant must still be live once the projection has been read, on the same database clock.
      const still = await liveViewGrant(tx, targetOrganizationId, grantId, actor.userId)
      if (!still) throw ApiError.forbidden('Support grant expired during observation')

      const observedAt = iso(still.observed_at)!
      const details = {
        targetOrganizationId,
        grantId,
        purpose: 'operational_diagnostics',
        projection: SUPPORT_VIEW_PROJECTION,
        executionOrganizationId: actor.organizationId,
        observedAt,
      }
      // Execution record in the platform tenant, and the consenting organization's own record of the read, in the read's transaction.
      await persistAtomicAudit(tx, { organizationId: actor.organizationId, userId: actor.userId, action: 'support_access.view.read', resourceType: RESOURCE_TYPE, resourceId: grantId, details })
      await persistAtomicAudit(tx, { organizationId: targetOrganizationId, userId: actor.userId, action: 'support_access.view.read', resourceType: RESOURCE_TYPE, resourceId: grantId, details })

      return {
        organizationId: targetOrganizationId,
        grantId,
        purpose: 'operational_diagnostics' as const,
        projection: SUPPORT_VIEW_PROJECTION,
        expiresAt: iso(still.expires_at)!,
        observedAt,
        organization: {
          id: String(org.id),
          name: String(org.name),
          displayName: (org.display_name as string | null) ?? null,
          organizationType: String(org.organization_type),
          status: (org.status as string | null) ?? null,
          parentId: (org.parent_id as string | null) ?? null,
          hierarchyLevel: org.hierarchy_level === null || org.hierarchy_level === undefined ? null : Number(org.hierarchy_level),
          provinceTerritory: (org.province_territory as string | null) ?? null,
          sectors: textList(org.sectors),
          featuresEnabled: textList(org.features_enabled),
          subscriptionTier: (org.subscription_tier as string | null) ?? null,
          configuredSettingKeys: textList(org.setting_keys),
          createdAt: iso(org.created_at),
          updatedAt: iso(org.updated_at),
        },
        queues,
        serviceHealth: 'not_assessed' as const,
      }
    })
  } catch (error) {
    if (refused) await recordRefusal(actor, targetOrganizationId, grantId)
    throw error
  }
}
