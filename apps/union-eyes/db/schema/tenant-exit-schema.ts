/** Selected-case exit artifacts; institution-wide controller/erasure authority is not implied. */
import { sql } from 'drizzle-orm'
import {
  pgTable,
  uuid,
  text,
  integer,
  jsonb,
  timestamp,
  customType,
  check,
  unique,
  foreignKey,
  index,
} from 'drizzle-orm/pg-core'
import { organizations } from '../schema-organizations'
const bytes = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' })
export const tenantExitRequests = pgTable(
  'ue_tenant_exit_requests',
  {
    id: uuid('id').primaryKey(),
    organizationId: uuid('organization_id').notNull(),
    userId: text('user_id').notNull(),
    operationId: uuid('operation_id').notNull(),
    purpose: text('purpose').notNull(),
    reason: text('reason').notNull(),
    selectedCases: jsonb('selected_cases').notNull(),
    status: text('status').notNull(),
    revision: integer('revision').notNull(),
    institutionDisposition: text('institution_disposition').notNull(),
    blockReason: text('block_reason'),
    artifactId: uuid('artifact_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    foreignKey({
      name: 'ue_exit_request_org_fk',
      columns: [t.organizationId],
      foreignColumns: [organizations.id],
    }),
    unique('ue_exit_request_actor_identity').on(t.organizationId, t.userId, t.id),
    unique('ue_exit_request_operation').on(t.organizationId, t.userId, t.operationId),
    index('ue_exit_request_history').on(t.organizationId, t.userId, t.createdAt, t.id),
    check('ue_exit_request_purpose', sql.raw("purpose='ue_tenant_exit_selected_cases_v1'")),
    check(
      'ue_exit_request_status',
      sql.raw("status IN('requested','partial_ready','blocked','cancelled')"),
    ),
    check('ue_exit_request_revision', sql.raw('revision>=0')),
    check('ue_exit_request_reason', sql.raw('length(btrim(reason)) BETWEEN 1 AND 1000')),
    check(
      'ue_exit_request_scope',
      sql.raw(
        "jsonb_typeof(selected_cases)='array' AND jsonb_array_length(selected_cases) BETWEEN 1 AND 10",
      ),
    ),
    check(
      'ue_exit_request_institution',
      sql.raw("institution_disposition='blocked_missing_adopted_controller_retention_holds'"),
    ),
    check(
      'ue_exit_request_artifact',
      sql.raw(
        "(status='partial_ready' AND artifact_id IS NOT NULL) OR status IN('requested','blocked','cancelled')",
      ),
    ),
  ],
)
export const tenantExitArtifacts = pgTable(
  'ue_tenant_exit_artifacts',
  {
    id: uuid('id').primaryKey(),
    organizationId: uuid('organization_id').notNull(),
    userId: text('user_id').notNull(),
    requestId: uuid('request_id').notNull(),
    envelopeVersion: integer('envelope_version').notNull(),
    purpose: text('purpose').notNull(),
    includedCaseIds: uuid('included_case_ids').array().notNull(),
    inventory: jsonb('inventory').notNull(),
    ciphertext: bytes('ciphertext').notNull(),
    nonce: text('nonce').notNull(),
    tag: text('tag').notNull(),
    plaintextSha256: text('plaintext_sha256').notNull(),
    plaintextBytes: integer('plaintext_bytes').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    foreignKey({
      name: 'ue_exit_artifact_request_fk',
      columns: [t.organizationId, t.userId, t.requestId],
      foreignColumns: [
        tenantExitRequests.organizationId,
        tenantExitRequests.userId,
        tenantExitRequests.id,
      ],
    }),
    unique('ue_exit_artifact_per_request').on(t.organizationId, t.userId, t.requestId),
    check(
      'ue_exit_artifact_purpose',
      sql.raw("purpose='ue_tenant_exit_selected_cases_v1' AND envelope_version=1"),
    ),
    check('ue_exit_artifact_scope', sql.raw('cardinality(included_case_ids) BETWEEN 1 AND 10')),
    check(
      'ue_exit_artifact_inventory',
      sql.raw("jsonb_typeof(inventory)='array' AND jsonb_array_length(inventory) BETWEEN 1 AND 10"),
    ),
    check('ue_exit_artifact_nonce', sql.raw("nonce~'^[a-f0-9]{24}$' AND tag~'^[a-f0-9]{32}$'")),
    check('ue_exit_artifact_digest', sql.raw("plaintext_sha256~'^[a-f0-9]{64}$'")),
    check(
      'ue_exit_artifact_bytes',
      sql.raw('plaintext_bytes BETWEEN 1 AND 2097152 AND octet_length(ciphertext)=plaintext_bytes'),
    ),
  ],
)
