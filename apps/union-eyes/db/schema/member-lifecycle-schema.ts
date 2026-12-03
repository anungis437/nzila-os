/** Prospective0108. Registration and canonical model adoption are parent-owned and unqualified. */
import { sql } from 'drizzle-orm'
import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  uniqueIndex,
  check,
  index,
  foreignKey,
} from 'drizzle-orm/pg-core'
import { organizations } from '../schema-organizations'
export const memberLifecycleEvents = pgTable(
  'ue_member_lifecycle_events',
  {
    id: uuid('id').primaryKey(),
    organizationId: uuid('organization_id').notNull(),
    memberUserId: text('member_user_id').notNull(),
    facet: text('facet').notNull(),
    value: text('value').notNull(),
    revision: integer('revision').notNull(),
    effectiveFrom: timestamp('effective_from', { withTimezone: true }).notNull(),
    effectiveUntil: timestamp('effective_until', { withTimezone: true }),
    reviewState: text('review_state').notNull(),
    evidenceRef: text('evidence_ref').notNull(),
    note: text('note'),
    recordedBy: text('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true })
      .notNull()
      .default(sql`transaction_timestamp()`),
    operationId: uuid('operation_id').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'ue_member_fact_org_fk',
      columns: [t.organizationId],
      foreignColumns: [organizations.id],
    }),
    uniqueIndex('ue_member_fact_operation').on(t.organizationId, t.operationId),
    uniqueIndex('ue_member_fact_revision').on(
      t.organizationId,
      t.memberUserId,
      t.facet,
      t.revision,
    ),
    index('ue_member_lifecycle_history').on(t.organizationId, t.memberUserId, t.recordedAt, t.id),
    check('ue_member_fact_revision_positive', sql`${t.revision}>0`),
    check(
      'ue_member_fact_effective_range',
      sql`isfinite(${t.effectiveFrom}) AND (${t.effectiveUntil} IS NULL OR (isfinite(${t.effectiveUntil}) AND ${t.effectiveUntil}>${t.effectiveFrom}))`,
    ),
    check('ue_member_fact_review_state', sql`${t.reviewState} IN('documented','requires_review')`),
    check('ue_member_fact_source', sql`length(btrim(${t.evidenceRef})) BETWEEN 1 AND 200`),
    check('ue_member_fact_note', sql`length(${t.note})<=2000`),
    check(
      'ue_member_fact_domain',
      sql`CASE ${t.facet} WHEN 'represented_worker' THEN ${t.value} IN('represented','not_represented','unknown') WHEN 'membership_card' THEN ${t.value} IN('recorded','not_recorded','withdrawn','unknown') WHEN 'standing' THEN ${t.value} IN('in_standing','exception_recorded','not_in_standing','unknown') WHEN 'representation_rights' THEN ${t.value} IN('recorded','restricted','requires_review','unknown') WHEN 'democratic_rights' THEN ${t.value} IN('recorded','restricted','requires_review','unknown') WHEN 'membership_status' THEN ${t.value} IN('pending','active','on_leave','suspended','inactive','retired','unknown') ELSE false END`,
    ),
  ],
)
export const memberTransferEvents = pgTable(
  'ue_member_transfer_events',
  {
    id: uuid('id').primaryKey(),
    transferId: uuid('transfer_id').notNull(),
    sourceOrganizationId: uuid('source_organization_id').notNull(),
    destinationOrganizationId: uuid('destination_organization_id').notNull(),
    memberUserId: text('member_user_id').notNull(),
    revision: integer('revision').notNull(),
    action: text('action').notNull(),
    effectiveFrom: timestamp('effective_from', { withTimezone: true }).notNull(),
    evidenceRef: text('evidence_ref').notNull(),
    consentEvidenceRef: text('consent_evidence_ref').notNull(),
    note: text('note'),
    recordedBy: text('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true })
      .notNull()
      .default(sql`transaction_timestamp()`),
    operationId: uuid('operation_id').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'ue_member_transfer_source_org_fk',
      columns: [t.sourceOrganizationId],
      foreignColumns: [organizations.id],
    }),
    foreignKey({
      name: 'ue_member_transfer_destination_org_fk',
      columns: [t.destinationOrganizationId],
      foreignColumns: [organizations.id],
    }),
    check('ue_member_transfer_effective', sql`isfinite(${t.effectiveFrom})`),
    uniqueIndex('ue_member_transfer_revision').on(t.transferId, t.revision),
    uniqueIndex('ue_member_transfer_operation').on(t.sourceOrganizationId, t.operationId),
    index('ue_member_transfer_scope').on(
      t.destinationOrganizationId,
      t.sourceOrganizationId,
      t.transferId,
      t.revision,
    ),
    check('ue_member_transfer_revision_positive', sql`${t.revision}>0`),
    check(
      'ue_member_transfer_action',
      sql`${t.action} IN('requested','destination_confirmed','source_reviewed','completed','disputed','appealed','resolved','cancelled')`,
    ),
    check(
      'ue_member_transfer_distinct_orgs',
      sql`${t.sourceOrganizationId}<>${t.destinationOrganizationId}`,
    ),
    check('ue_member_transfer_source', sql`length(btrim(${t.evidenceRef})) BETWEEN 1 AND 200`),
    check(
      'ue_member_transfer_consent',
      sql`length(btrim(${t.consentEvidenceRef})) BETWEEN 1 AND 200`,
    ),
    check('ue_member_transfer_note', sql`length(${t.note})<=2000`),
  ],
)

export const memberIdentityReviewEvents = pgTable(
  'ue_member_identity_review_events',
  {
    id: uuid('id').primaryKey(),
    reviewId: uuid('review_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    revision: integer('revision').notNull(),
    status: text('status').notNull(),
    origin: text('origin').notNull(),
    sourceSystem: text('source_system').notNull(),
    externalMemberId: text('external_member_id').notNull(),
    reviewDigest: text('review_digest').notNull(),
    candidateMemberIds: uuid('candidate_member_ids').array().notNull(),
    selectedMemberId: uuid('selected_member_id'),
    evidenceRef: text('evidence_ref').notNull(),
    note: text('note'),
    recordedBy: text('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true })
      .notNull()
      .default(sql`transaction_timestamp()`),
    operationId: uuid('operation_id').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'ue_member_identity_org_fk',
      columns: [t.organizationId],
      foreignColumns: [organizations.id],
    }),
    uniqueIndex('ue_member_identity_revision').on(t.reviewId, t.revision),
    uniqueIndex('ue_member_identity_operation').on(t.organizationId, t.operationId),
    index('ue_member_identity_review_scope').on(
      t.organizationId,
      t.sourceSystem,
      t.externalMemberId,
      t.reviewId,
      t.revision,
    ),
    check('ue_member_identity_revision_positive', sql`${t.revision}>0`),
    check('ue_member_identity_status', sql`${t.status} IN('opened','resolved','rejected')`),
    check('ue_member_identity_origin', sql`${t.origin} IN('manual','import')`),
    check('ue_member_identity_source', sql`length(btrim(${t.sourceSystem})) BETWEEN 1 AND 100`),
    check(
      'ue_member_identity_external',
      sql`length(btrim(${t.externalMemberId})) BETWEEN 1 AND 255`,
    ),
    check('ue_member_identity_digest', sql`${t.reviewDigest}~'^[a-f0-9]{64}$'`),
    check(
      'ue_member_identity_candidates',
      sql`cardinality(${t.candidateMemberIds}) BETWEEN 0 AND 20`,
    ),
    check('ue_member_identity_evidence', sql`length(btrim(${t.evidenceRef})) BETWEEN 1 AND 200`),
    check('ue_member_identity_note', sql`length(${t.note})<=2000`),
    check(
      'ue_member_identity_selected',
      sql`(${t.status}='resolved')=(${t.selectedMemberId} IS NOT NULL)`,
    ),
  ],
)
