/** Worker recipient standing, evaluated from a deadline-bound database capability.
 * This is not a human session and never opens a business transaction as the recipient.
 */
import type { RLSTx } from '@/lib/db/with-rls-context'
import { decide } from '@/lib/authority/kernel'
import { capacitiesForRole } from '@/lib/authority/capacity'
import type { AuthorityFacts, CaseFacts, ResourceRelationship } from '@/lib/authority/ontology'
import { mapRelationship } from '@/lib/authority/store/facts'
import { drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { appendCanonicalAuditLog } from '@/lib/audit/canonical-audit-chain'
import { POLICY_VERSION } from '@/lib/authority/ontology'
import type { RecipientSnapshot } from './types'
import { AuthorityStoreError, isPrincipalId, isUuid } from '@/lib/authority/store/executor'

interface RecipientContext {
  organizationId: string
  caseId: string
  userId: string
  membershipRole: string
  representedMemberUserId: string | null
  caseCreatedAt: string
  checkedAt: string
  relationships: Record<string, unknown>[]
  resource: CaseFacts
  recipientEmail: string
  recipientLocale: string | null
  dueDate: string
  sourceTable: 'claim_deadlines' | 'grievance_deadlines'
  sourceHash: string
  sourceDeadlineId: string
}

export interface DeadlineReminderRecipientContext {
  allowed: boolean
  recipientEmail: string | null
  recipientLocale?: 'en' | 'fr'
  caseId?: string
  dueAt?: string
  sourceTable?: 'claim_deadlines' | 'grievance_deadlines'
  reason?: string
}

function eligible(value: unknown): value is RecipientContext {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const context = value as RecipientContext
  if (
    typeof context.checkedAt !== 'string' ||
    typeof context.caseCreatedAt !== 'string' ||
    typeof context.dueDate !== 'string' ||
    !Array.isArray(context.relationships)
  )
    return false
  const checkedAt = new Date(context.checkedAt),
    createdAt = new Date(context.caseCreatedAt),
    dueAt = new Date(context.dueDate)
  if (
    !isUuid(context.organizationId) ||
    !isUuid(context.caseId) ||
    !isUuid(context.sourceDeadlineId) ||
    !isPrincipalId(context.userId) ||
    !Number.isFinite(checkedAt.getTime()) ||
    !Number.isFinite(createdAt.getTime()) ||
    createdAt > checkedAt ||
    !Number.isFinite(dueAt.getTime()) ||
    !/^[a-f0-9]{64}$/.test(context.sourceHash ?? '') ||
    !['claim_deadlines', 'grievance_deadlines'].includes(context.sourceTable) ||
    !context.resource ||
    typeof context.recipientEmail !== 'string' ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(context.recipientEmail)
  )
    return false
  const relationships = (context.relationships ?? []).map(mapRelationship)
  if (context.representedMemberUserId === context.userId) {
    const represented: ResourceRelationship = {
      id: `deadline-recipient:${context.caseId}:${context.userId}`,
      organizationId: context.organizationId,
      principalUserId: context.userId,
      resource: { type: 'case', id: context.caseId, organizationId: context.organizationId },
      relation: 'represented_member',
      permissions: [],
      privilegedAccess: false,
      origin: 'derived',
      grantedBy: null,
      status: 'active',
      effectiveAt: createdAt,
      expiresAt: null,
      revokedAt: null,
    }
    relationships.push(represented)
  }
  const facts: AuthorityFacts = {
    principal: { userId: context.userId, authenticated: true },
    memberships: [
      {
        userId: context.userId,
        organizationId: context.organizationId,
        status: 'active',
        capacities: [...capacitiesForRole(context.membershipRole)],
      },
    ],
    relationships,
    mandates: [],
    recusals: [],
    delegations: [],
    consents: [],
  }
  return (
    decide(
      {
        principalUserId: context.userId,
        organizationId: context.organizationId,
        action: 'case:read',
        resource: { type: 'case', id: context.caseId, organizationId: context.organizationId },
      },
      facts,
      context.resource,
      checkedAt,
    ).effect === 'allow'
  )
}

/** Same source/recipient/reminder/audit transaction as scheduling; SQL updates authority_capability exactly once. */
export async function issueDeadlineReminderCapability(
  tx: RLSTx,
  input: { reminderId: string },
): Promise<string> {
  if (!isUuid(input.reminderId))
    throw new AuthorityStoreError('INVALID_CONTEXT', 'invalid deadline reminder identity')
  const exec = drizzleExecutor(tx)
  const issued = (
    await exec.query<{
      issued: {
        capability: string
        context: unknown
        auditReceipt?: { eventIds?: string[]; txid?: string }
      }
    }>('SELECT public.ue_issue_deadline_reminder($1::uuid) AS issued', [input.reminderId])
  ).rows[0]?.issued
  if (!issued)
    throw new AuthorityStoreError('DENIED', 'deadline reminder recipient authority denied')
  // A non-null result already wrote the capability ledger. Any compiler/kernel mismatch must roll
  // back the transaction, never be caught as an ordinary no-write recipient refusal.
  if (!/^[a-f0-9]{64}$/.test(issued.capability ?? '') || !eligible(issued.context))
    throw new AuthorityStoreError(
      'PRECONDITION',
      'deadline reminder issuance projection is invalid',
    )
  const receipt = issued.auditReceipt
  if (
    !receipt ||
    !Array.isArray(receipt.eventIds) ||
    receipt.eventIds.length !== 1 ||
    !receipt.eventIds.every(isUuid) ||
    !/^[1-9][0-9]*$/.test(receipt.txid ?? '')
  )
    throw new AuthorityStoreError(
      'PRECONDITION',
      'deadline reminder issuance audit receipt is unavailable',
    )
  const actor =
    (
      await exec.query<{ actor: string | null }>(
        "SELECT nullif(current_setting('app.current_user_id',true),'') AS actor",
      )
    ).rows[0]?.actor ?? null
  await appendCanonicalAuditLog(tx, {
    organizationId: issued.context.organizationId,
    action: 'authority.machine_intent.issue',
    resourceType: 'ue_authority_requests',
    resourceId: input.reminderId,
    userId: actor,
    details: {
      purpose: 'bounded-deadline-reminder',
      reminderId: input.reminderId,
      caseId: issued.context.caseId,
      sourceTable: issued.context.sourceTable,
      authorityEventIds: receipt.eventIds,
      authorityTxid: receipt.txid,
      policyVersion: POLICY_VERSION,
    },
  })
  return issued.capability
}

/** System transaction stays open through provider callback and settlement; SQL locks serialize live revocation/source changes. */
export async function readDeadlineReminderContext(
  tx: RLSTx,
  input: { reminderId: string; capability: string },
): Promise<DeadlineReminderRecipientContext> {
  if (!isUuid(input.reminderId) || !/^[a-f0-9]{64}$/.test(input.capability ?? ''))
    return { allowed: false, recipientEmail: null, reason: 'CAPABILITY_INVALID' }
  let value: unknown
  try {
    value = (
      await drizzleExecutor(tx).query<{ context: unknown }>(
        'SELECT public.ue_deadline_reminder_context($1::uuid,$2::text) AS context',
        [input.reminderId, input.capability],
      )
    ).rows[0]?.context
  } catch {
    throw new AuthorityStoreError(
      'PRECONDITION',
      'deadline reminder authority verification is unavailable',
    )
  }
  if (!eligible(value))
    return {
      allowed: false,
      recipientEmail: null,
      reason:
        value &&
        typeof value === 'object' &&
        'deniedReason' in value &&
        ['RECIPIENT_CHANGED', 'PROCEDURAL_REVIEW_REQUIRED'].includes(String(value.deniedReason))
          ? String(value.deniedReason)
          : 'AUTHORITY_NOT_LIVE',
    }
  return {
    allowed: true,
    recipientEmail: value.recipientEmail,
    recipientLocale: /^fr(?:[-_]|$)/i.test(value.recipientLocale ?? '') ? 'fr' : 'en',
    caseId: value.caseId,
    dueAt: new Date(value.dueDate).toISOString(),
    sourceTable: value.sourceTable,
  }
}

/** SYSTEM-only projection of current recipients for this exact durable source. No caller-supplied identity or contact. */
export async function discoverDeadlineReminderRecipients(
  tx: RLSTx,
  input: {
    organizationId: string
    sourceTable: 'claim_deadlines' | 'grievance_deadlines'
    sourceDeadlineId: string
  },
): Promise<{
  organizationId: string
  recipients: RecipientSnapshot[]
  skipped: Array<{ role: string; reason: string }>
}> {
  if (
    !isUuid(input.organizationId) ||
    !isUuid(input.sourceDeadlineId) ||
    !['claim_deadlines', 'grievance_deadlines'].includes(input.sourceTable)
  )
    throw new AuthorityStoreError('INVALID_CONTEXT', 'invalid deadline source identity')
  let value: unknown
  try {
    value = (
      await drizzleExecutor(tx).query<{ candidates: unknown }>(
        'SELECT public.ue_deadline_recipient_candidates($1::uuid,$2::text,$3::uuid) AS candidates',
        [input.organizationId, input.sourceTable, input.sourceDeadlineId],
      )
    ).rows[0]?.candidates
  } catch {
    throw new AuthorityStoreError('PRECONDITION', 'deadline recipient discovery is unavailable')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return {
      organizationId: input.organizationId,
      recipients: [],
      skipped: [{ role: 'source', reason: 'SOURCE_NOT_ELIGIBLE' }],
    }
  const result = value as { organizationId?: unknown; recipients?: unknown; skipped?: unknown }
  if (
    result.organizationId !== input.organizationId ||
    !Array.isArray(result.recipients) ||
    result.recipients.length > 2 ||
    !Array.isArray(result.skipped) ||
    result.skipped.length > 3
  )
    throw new AuthorityStoreError('PRECONDITION', 'deadline recipient projection is malformed')
  const recipients: RecipientSnapshot[] = []
  const skipped: Array<{ role: string; reason: string }> = []
  const seen = new Set<string>()
  for (const item of result.recipients) {
    if (
      !item ||
      typeof item !== 'object' ||
      !['grievor', 'assigned_officer', 'assigned_steward'].includes(item.role) ||
      !eligible(item.context) ||
      item.context.organizationId !== input.organizationId ||
      item.context.sourceTable !== input.sourceTable ||
      item.context.sourceDeadlineId !== input.sourceDeadlineId
    ) {
      skipped.push({ role: 'recipient', reason: 'AUTHORITY_NOT_LIVE' })
      continue
    }
    const email = item.context.recipientEmail.toLowerCase().trim()
    if (seen.has(email)) continue
    seen.add(email)
    recipients.push({
      userId: item.context.userId,
      role: item.role,
      email,
      locale: /^fr(?:[-_]|$)/i.test(item.context.recipientLocale ?? '') ? 'fr' : 'en',
    })
  }
  for (const item of result.skipped) {
    if (!item || typeof item !== 'object') continue
    skipped.push({
      role: ['grievor', 'assigned_officer', 'assigned_steward'].includes(item.role)
        ? item.role
        : 'source',
      reason: [
        'RECIPIENT_NOT_LIVE',
        'NO_SINGLE_LIVE_OWNER',
        'PROCEDURAL_REVIEW_REQUIRED',
        'RECIPIENT_CHANGED',
      ].includes(item.reason)
        ? item.reason
        : 'AUTHORITY_NOT_LIVE',
    })
  }
  return { organizationId: input.organizationId, recipients, skipped }
}
