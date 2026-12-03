/**
 * Governance instrument versions (platform migration 0093, RLS scoped 0066). Current canonical declaration of the governed schema.
 * CHECKs are declared here; version and approval guards are compiled from db/auth/enterprise-workflow-guards.ts. See
 * lib/authority/store/governance-instruments.ts.
 */
import { check, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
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
    check('ue_governance_instrument_versions_instrument_kind_check', sql`instrument_kind IN ('representation_protocol', 'policy', 'interpretation')`),
    check('ue_governance_instrument_versions_instrument_key_check', sql`instrument_key ~ '^[a-z0-9][a-z0-9_.-]{0,99}$'`),
    check('ue_governance_instrument_versions_version_check', sql`version > 0`),
    check('ue_governance_instrument_versions_content_sha256_check', sql`content_sha256 ~ '^[0-9a-f]{64}$'`),
    check('ue_governance_instrument_versions_source_instrument_check', sql`source_instrument IS NULL OR length(btrim(source_instrument)) > 0`),
    check('ue_governance_instrument_versions_authored_by_check', sql`length(btrim(authored_by)) > 0`),
    check('ue_governance_instrument_versions_approval_ck', sql`(approved_by IS NULL) = (approved_at IS NULL)`),
    check('ue_governance_instrument_versions_independent_ck', sql`approved_by IS NULL OR approved_by <> authored_by`),

    unique('ue_governance_instrument_versions_version_uq').on(t.organizationId, t.instrumentKind, t.instrumentKey, t.version),
    index('idx_ue_governance_instrument_versions_approved').on(t.organizationId, t.instrumentKind, t.instrumentKey, t.version.desc()).where(sql`approved_at IS NOT NULL`),
  ],
);
