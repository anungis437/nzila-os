/**
 * Governance trusteeships (platform migration 0099, RLS scoped 0072). Drizzle mirror of the governed SQL; the SQL is the
 * authority (state CHECK, one live trusteeship per organization, transition-only updates, no delete).
 * See lib/authority/store/trusteeship.ts.
 */
import { jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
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
  (t) => [uniqueIndex('ux_ue_governance_trusteeships_live').on(t.organizationId).where(sql`status IN ('pending', 'active')`)],
);
