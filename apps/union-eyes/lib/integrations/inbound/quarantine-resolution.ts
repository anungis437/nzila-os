/**
 * Resolving a quarantined inbound receipt (INT-04, INT-10; platform 0092).
 *
 * A quarantined receipt stays quarantined: it is the record of what arrived and why it was held. A reviewer records one
 * decision about it, in one transaction with the mandatory audit:
 *   - reject: nothing is linked; the source's identity for that case stays unresolved.
 *   - approve (only for UNLINKED_ENTITY_EXISTS): the reviewer names the existing case the source meant. The case must be
 *     of this organization and carry this source's system and an external id; the authority kernel must allow the
 *     reviewer `case:transition` on it (lib/authority public adapter). The external id is then linked to that case, so the
 *     source's next delivery for it matches the case instead of being quarantined again. Nothing is relinked silently:
 *     a stale link, a missing target or an unresolved member cannot be approved here, and an existing link is refused.
 */
import { sql } from 'drizzle-orm'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { decideCase } from '@/lib/authority/store/route-adapter'
import { CASE_ENTITY, rowsOf } from './durable-inbound-executor'

export type QuarantineDecision =
  | { decision: 'rejected'; reason: string }
  | { decision: 'approved'; reason: string; targetCaseId: string }

export type QuarantineResolutionResult =
  | { resolved: true; resolutionId: string; decision: 'approved' | 'rejected'; identityLinkId: string | null }
  | { resolved: false; code: 'NOT_QUARANTINED' | 'ALREADY_RESOLVED' | 'APPROVAL_NOT_SUPPORTED' | 'TARGET_NOT_ELIGIBLE' | 'AUTHORITY_DENIED' | 'ALREADY_LINKED' | 'REASON_REQUIRED' }

/** The authority question, as a port so a test can answer it; production asks the kernel. */
export type CaseAuthority = (tx: RLSTx, input: { userId: string; organizationId: string; caseId: string }) => Promise<boolean>
export const kernelCaseAuthority: CaseAuthority = async (tx, input) =>
  (await decideCase(tx, { ...input, action: 'case:transition' })).effect === 'allow'

export async function resolveQuarantine(
  tx: RLSTx,
  input: { organizationId: string; receiptId: string; reviewerId: string } & QuarantineDecision,
  authority: CaseAuthority = kernelCaseAuthority,
): Promise<QuarantineResolutionResult> {
  const reason = input.reason?.trim() ?? ''
  if (!reason) return { resolved: false, code: 'REASON_REQUIRED' }
  const [receipt] = rowsOf<{ id: string; source_id: string; reason_code: string; source_key: string }>(await tx.execute(sql`
    SELECT r.id::text, r.source_id::text, r.reason_code, s.source_key
    FROM ue_integration_inbound_receipts r
    JOIN ue_integration_sources s ON s.organization_id = r.organization_id AND s.id = r.source_id
    WHERE r.organization_id = ${input.organizationId}::uuid AND r.id = ${input.receiptId}::uuid AND r.status = 'quarantined'
    FOR UPDATE OF r`))
  if (!receipt) return { resolved: false, code: 'NOT_QUARANTINED' }
  const [prior] = rowsOf<{ id: string }>(await tx.execute(sql`
    SELECT id::text FROM ue_integration_quarantine_resolutions WHERE receipt_id = ${receipt.id}::uuid`))
  if (prior) return { resolved: false, code: 'ALREADY_RESOLVED' }

  let linkId: string | null = null
  if (input.decision === 'approved') {
    if (receipt.reason_code !== 'UNLINKED_ENTITY_EXISTS') return { resolved: false, code: 'APPROVAL_NOT_SUPPORTED' }
    const [target] = rowsOf<{ id: string; external_case_id: string }>(await tx.execute(sql`
      SELECT id::text, external_case_id FROM grievances
      WHERE id = ${input.targetCaseId}::uuid AND organization_id = ${input.organizationId}::uuid
        AND source_system = ${receipt.source_key} AND external_case_id IS NOT NULL`))
    if (!target) return { resolved: false, code: 'TARGET_NOT_ELIGIBLE' }
    if (!(await authority(tx, { userId: input.reviewerId, organizationId: input.organizationId, caseId: target.id }))) {
      return { resolved: false, code: 'AUTHORITY_DENIED' }
    }
    const [link] = rowsOf<{ id: string }>(await tx.execute(sql`
      INSERT INTO ue_integration_identity_links (organization_id, source_id, entity_type, external_id, internal_id, created_by_receipt_id)
      VALUES (${input.organizationId}::uuid, ${receipt.source_id}::uuid, ${CASE_ENTITY}, ${target.external_case_id}, ${target.id}::uuid, ${receipt.id}::uuid)
      ON CONFLICT (organization_id, source_id, entity_type, external_id) DO NOTHING
      RETURNING id::text`))
    if (!link) return { resolved: false, code: 'ALREADY_LINKED' }
    linkId = link.id
  }

  const [row] = rowsOf<{ id: string }>(await tx.execute(sql`
    INSERT INTO ue_integration_quarantine_resolutions
      (organization_id, receipt_id, decision, reason, target_case_id, identity_link_id, resolved_by)
    VALUES (${input.organizationId}::uuid, ${receipt.id}::uuid, ${input.decision}, ${reason},
      ${input.decision === 'approved' ? input.targetCaseId : null}::uuid, ${linkId}::uuid, ${input.reviewerId})
    RETURNING id::text`))
  await persistAtomicAudit(tx, {
    organizationId: input.organizationId, action: `integration.quarantine.${input.decision}`, resourceType: 'integration_inbound_receipt',
    resourceId: receipt.id, userId: input.reviewerId,
    details: { resolutionId: row.id, reasonCode: receipt.reason_code, targetCaseId: input.decision === 'approved' ? input.targetCaseId : null, identityLinkId: linkId },
  })
  return { resolved: true, resolutionId: row.id, decision: input.decision, identityLinkId: linkId }
}
