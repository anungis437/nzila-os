/**
 * Governance trusteeships (platform migration 0099, RLS scoped 0072). Current canonical declaration of the governed schema.
 * State CHECKs are declared here; transition guards are compiled from db/auth/enterprise-workflow-guards.ts.
 * See lib/authority/store/trusteeship.ts.
 */
import { check, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const governanceTrusteeships = pgTable(
  'ue_governance_trusteeships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    trusteeUserId: text('trustee_user_id').notNull(),
    scope: jsonb('scope').notNull(),
    sourceInstrument: text('source_instrument').notNull(),
    reason: text('reason').notNull(),
    effectiveAt: timestamp('effective_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    suspendedMandateIds: uuid('suspended_mandate_ids').array().notNull().default(sql`'{}'::uuid[]`),
    proposedBy: text('proposed_by').notNull(),
    proposedAt: timestamp('proposed_at', { withTimezone: true }).notNull().defaultNow(),
    approvalRequestId: uuid('approval_request_id').notNull(),
    status: text('status').notNull().default('pending'),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    activatedBy: text('activated_by'),
    endApprovalRequestId: uuid('end_approval_request_id'),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endedBy: text('ended_by'),
    endReason: text('end_reason'),
    restoredMandateIds: uuid('restored_mandate_ids').array(),
    revokedMandateIds: uuid('revoked_mandate_ids').array(),
  },
  (t) => [
    check('ue_governance_trusteeships_trustee_user_id_check', sql`length(btrim(trustee_user_id)) > 0`),
    check('ue_governance_trusteeships_scope_check', sql`jsonb_typeof(scope) = 'object'`),
    check('ue_governance_trusteeships_source_instrument_check', sql`length(btrim(source_instrument)) > 0`),
    check('ue_governance_trusteeships_reason_check', sql`length(btrim(reason)) > 0`),
    check('ue_governance_trusteeships_proposed_by_check', sql`length(btrim(proposed_by)) > 0`),
    check('ue_governance_trusteeships_status_check', sql`status IN ('pending', 'active', 'ended')`),
    check('ue_governance_trusteeships_term_ck', sql`expires_at > effective_at`),
    check('ue_governance_trusteeships_trustee_ck', sql`trustee_user_id <> proposed_by`),
    check('ue_governance_trusteeships_state_ck', sql`(status = 'pending' AND activated_at IS NULL AND ended_at IS NULL)
    OR (status = 'active' AND activated_at IS NOT NULL AND activated_by IS NOT NULL AND ended_at IS NULL)
    OR (status = 'ended' AND activated_at IS NOT NULL AND ended_at IS NOT NULL AND ended_by IS NOT NULL
        AND end_approval_request_id IS NOT NULL AND length(btrim(coalesce(end_reason, ''))) > 0
        AND restored_mandate_ids IS NOT NULL AND revoked_mandate_ids IS NOT NULL
        AND NOT (restored_mandate_ids && revoked_mandate_ids)
        AND (restored_mandate_ids || revoked_mandate_ids) @> suspended_mandate_ids
        AND suspended_mandate_ids @> (restored_mandate_ids || revoked_mandate_ids))`),
    uniqueIndex('ux_ue_governance_trusteeships_live').on(t.organizationId).where(sql`status IN ('pending', 'active')`)],
);
