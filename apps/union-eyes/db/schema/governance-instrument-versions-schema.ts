/**
 * Governance instrument versions (platform migration 0093, RLS scoped 0066). Drizzle mirror of the governed SQL; the SQL
 * is the authority (next-version and unapproved-on-insert, approve-once, no stale approval, no delete). See
 * lib/authority/store/governance-instruments.ts.
 */
import { index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const governanceInstrumentVersions = pgTable(
  'ue_governance_instrument_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    instrumentKind: text('instrument_kind').notNull(),
    instrumentKey: text('instrument_key').notNull(),
    version: integer('version').notNull(),
    content: jsonb('content').notNull(),
    contentSha256: text('content_sha256').notNull(),
    sourceInstrument: text('source_instrument'),
    authoredBy: text('authored_by').notNull(),
    authoredAt: timestamp('authored_at', { withTimezone: true }).notNull().defaultNow(),
    approvalRequestId: uuid('approval_request_id'),
    approvedBy: text('approved_by'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
  },
  (t) => [
    unique('ue_governance_instrument_versions_version_uq').on(t.organizationId, t.instrumentKind, t.instrumentKey, t.version),
    index('idx_ue_governance_instrument_versions_approved').on(t.organizationId, t.instrumentKind, t.instrumentKey, t.version.desc()).where(sql`approved_at IS NOT NULL`),
  ],
);
