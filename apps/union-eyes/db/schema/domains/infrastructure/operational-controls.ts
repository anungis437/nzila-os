import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { organizations } from '../../../schema-organizations'
export const ueOperationalIncidents = pgTable(
  'ue_operational_incidents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    kind: text('kind').notNull(),
    summary: varchar('summary', { length: 500 }).notNull(),
    severity: text('severity').notNull(),
    ownerUserId: text('owner_user_id').notNull(),
    createdBy: text('created_by').notNull(),
    status: text('status').notNull().default('open'),
    version: integer('version').notNull().default(1),
    clientRequestId: uuid('client_request_id').notNull(),
    requestHash: text('request_hash').notNull(),
    remediationEvidence: varchar('remediation_evidence', { length: 2000 }),
    privacyReview: jsonb('privacy_review'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => ({
    organization: foreignKey({name: 'ue_operational_incidents_organization_id_fkey', columns: [t.organizationId], foreignColumns: [organizations.id]}),
    requestKey: unique('ue_operational_incidents_organization_id_client_request_id_key').on(
      t.organizationId,
      t.clientRequestId,
    ),
    orgStatus: index('ue_operational_incidents_org_status').on(
      t.organizationId,
      t.status,
      t.createdAt,
    ),
    kind: check('ue_operational_incidents_kind_check', sql`${t.kind} IN ('operational','privacy')`),
    summary: check(
      'ue_operational_incidents_summary_check',
      sql`length(btrim(${t.summary})) BETWEEN 10 AND 500`,
    ),
    severity: check(
      'ue_operational_incidents_severity_check',
      sql`${t.severity} IN ('low','medium','high','critical')`,
    ),
    status: check(
      'ue_operational_incidents_status_check',
      sql`${t.status} IN ('open','contained','remediated','closed')`,
    ),
    version: check('ue_operational_incidents_version_check', sql`${t.version}>0`),
    requestHash: check(
      'ue_operational_incidents_request_hash_check',
      sql`${t.requestHash} ~ '^[a-f0-9]{64}$'`,
    ),
    remediation: check(
      'ue_operational_incidents_remediation_check',
      sql`${t.status} NOT IN ('remediated','closed') OR COALESCE(length(btrim(${t.remediationEvidence}))>=10,false)`,
    ),
    privacyOnly: check(
      'ue_operational_incidents_privacy_only_check',
      sql`${t.kind}='privacy' OR ${t.privacyReview} IS NULL`,
    ),
    privacyClose: check(
      'ue_operational_incidents_privacy_close_check',
      sql`${t.status}<>'closed' OR ${t.kind}<>'privacy' OR COALESCE(${t.privacyReview}->>'decision'='notification_not_required',false)`,
    ),
  }),
)
