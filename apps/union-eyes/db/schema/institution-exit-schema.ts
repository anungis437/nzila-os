import { sql } from 'drizzle-orm'
import {
  pgTable,
  uuid,
  text,
  jsonb,
  integer,
  timestamp,
  foreignKey,
  unique,
  index,
  check,
} from 'drizzle-orm/pg-core'
import { organizations } from '../schema-organizations'
export const institutionExitRequests = pgTable(
  'ue_institution_exit_requests',
  {
    id: uuid('id').primaryKey(),
    organizationId: uuid('organization_id').notNull(),
    userId: text('user_id').notNull(),
    targetOrganizationId: uuid('target_organization_id').notNull(),
    operationId: uuid('operation_id').notNull(),
    purpose: text('purpose').notNull(),
    reason: text('reason').notNull(),
    declaredObjects: jsonb('declared_objects').notNull(),
    phase: text('phase').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 6 }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 6 }).notNull(),
  },
  (t) => [
    foreignKey({
      name: 'ue_institution_exit_scope_fk',
      columns: [t.organizationId],
      foreignColumns: [organizations.id],
    }),
    foreignKey({
      name: 'ue_institution_exit_target_fk',
      columns: [t.targetOrganizationId],
      foreignColumns: [organizations.id],
    }),
    unique('ue_institution_exit_request_identity').on(t.organizationId, t.userId, t.id),
    unique('ue_institution_exit_request_operation').on(t.organizationId, t.userId, t.operationId),
    index('ue_institution_exit_request_history').on(t.organizationId, t.userId, t.createdAt, t.id),
    check('ue_institution_exit_purpose', sql.raw("purpose='ue_institution_exit_metadata_v1'")),
    check('ue_institution_exit_reason', sql.raw('length(btrim(reason)) BETWEEN 1 AND 1000')),
    check(
      'ue_institution_exit_declared_scope',
      sql.raw(
        "jsonb_typeof(declared_objects)='array' AND jsonb_array_length(declared_objects)<=100",
      ),
    ),
    check('ue_institution_exit_phase', sql.raw("phase IN('open','cancelled')")),
  ],
)
export const institutionExitReceipts = pgTable(
  'ue_institution_exit_receipts',
  {
    id: uuid('id').primaryKey(),
    organizationId: uuid('organization_id').notNull(),
    userId: text('user_id').notNull(),
    requestId: uuid('request_id').notNull(),
    operationId: uuid('operation_id').notNull(),
    sequence: integer('sequence').notNull(),
    kind: text('kind').notNull(),
    payload: jsonb('payload').notNull(),
    payloadHash: text('payload_hash').notNull(),
    previousHash: text('previous_hash'),
    proof: text('proof').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true, precision: 6 }).notNull(),
  },
  (t) => [
    foreignKey({
      name: 'ue_institution_exit_receipt_parent_fk',
      columns: [t.organizationId, t.userId, t.requestId],
      foreignColumns: [
        institutionExitRequests.organizationId,
        institutionExitRequests.userId,
        institutionExitRequests.id,
      ],
    }),
    unique('ue_institution_exit_receipt_sequence').on(
      t.organizationId,
      t.userId,
      t.requestId,
      t.sequence,
    ),
    unique('ue_institution_exit_receipt_operation').on(
      t.organizationId,
      t.userId,
      t.requestId,
      t.operationId,
    ),
    check('ue_institution_exit_receipt_sequence_positive', sql.raw('sequence BETWEEN 1 AND 1000')),
    check(
      'ue_institution_exit_receipt_kind',
      sql.raw(
        "kind IN('assessment','prior_selected_case_self_receipt','recovery_checkpoint','owned_synthetic_deletion_observation','case_authority_observation') AND (payload->>'kind') IS NOT DISTINCT FROM kind",
      ),
    ),
    check(
      'ue_institution_exit_receipt_payload',
      sql.raw("jsonb_typeof(payload)='object' AND octet_length(payload::text)<=2048"),
    ),
    check(
      'ue_institution_exit_receipt_hash',
      sql.raw(
        "payload_hash~'^[a-f0-9]{64}$' AND proof~'^[a-f0-9]{64}$' AND (previous_hash IS NULL OR previous_hash~'^[a-f0-9]{64}$')",
      ),
    ),
  ],
)
