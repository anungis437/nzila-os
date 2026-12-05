/** Governed matters (migrations-platform 0121): typed confidential matters, their append-only act log and party register. */
import { sql } from 'drizzle-orm'
import { pgTable, uuid, text, integer, timestamp, jsonb, uniqueIndex, check, index, foreignKey } from 'drizzle-orm/pg-core'
import { organizations } from '../schema-organizations'

export const governedMatters = pgTable(
  'ue_governed_matters',
  {
    id: uuid('id').primaryKey(),
    organizationId: uuid('organization_id').notNull(),
    matterType: text('matter_type').notNull(),
    subjectMemberUserId: text('subject_member_user_id'),
    title: text('title').notNull(),
    openedBy: text('opened_by').notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().default(sql`transaction_timestamp()`),
    operationId: uuid('operation_id').notNull(),
  },
  (t) => [
    foreignKey({ name: 'ue_governed_matter_org_fk', columns: [t.organizationId], foreignColumns: [organizations.id] }),
    uniqueIndex('ue_governed_matter_operation').on(t.organizationId, t.operationId),
    index('ue_governed_matter_type_scope').on(t.organizationId, t.matterType, t.openedAt),
    check('ue_governed_matter_type', sql.raw("matter_type ~ '^[a-z][a-z0-9_]{2,62}$'")),
    check('ue_governed_matter_subject', sql.raw('subject_member_user_id IS NULL OR length(btrim(subject_member_user_id)) BETWEEN 1 AND 255')),
    check('ue_governed_matter_title', sql.raw('length(btrim(title)) BETWEEN 3 AND 200')),
  ],
)

export const governedMatterActs = pgTable(
  'ue_governed_matter_acts',
  {
    id: uuid('id').primaryKey(),
    organizationId: uuid('organization_id').notNull(),
    matterId: uuid('matter_id').notNull(),
    revision: integer('revision').notNull(),
    act: text('act').notNull(),
    payload: jsonb('payload').notNull(),
    evidenceRef: text('evidence_ref'),
    decisionMandateId: uuid('decision_mandate_id'),
    recordedBy: text('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().default(sql`transaction_timestamp()`),
    operationId: uuid('operation_id').notNull(),
  },
  (t) => [
    foreignKey({ name: 'ue_governed_act_org_fk', columns: [t.organizationId], foreignColumns: [organizations.id] }),
    uniqueIndex('ue_governed_act_revision').on(t.matterId, t.revision),
    uniqueIndex('ue_governed_act_operation').on(t.organizationId, t.operationId),
    check('ue_governed_act_revision_positive', sql.raw('revision>0')),
    check('ue_governed_act_name', sql.raw("act ~ '^[a-z][a-z0-9_]{2,62}$'")),
    check('ue_governed_act_payload', sql.raw("jsonb_typeof(payload)='object' AND octet_length(payload::text)<=32768")),
    check('ue_governed_act_evidence', sql.raw('evidence_ref IS NULL OR length(btrim(evidence_ref)) BETWEEN 1 AND 200')),
  ],
)

export const governedMatterParties = pgTable(
  'ue_governed_matter_parties',
  {
    id: uuid('id').primaryKey(),
    organizationId: uuid('organization_id').notNull(),
    matterId: uuid('matter_id').notNull(),
    revision: integer('revision').notNull(),
    principalUserId: text('principal_user_id').notNull(),
    partyRole: text('party_role').notNull(),
    action: text('action').notNull(),
    recordedBy: text('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().default(sql`transaction_timestamp()`),
    operationId: uuid('operation_id').notNull(),
  },
  (t) => [
    foreignKey({ name: 'ue_governed_party_org_fk', columns: [t.organizationId], foreignColumns: [organizations.id] }),
    uniqueIndex('ue_governed_party_revision').on(t.matterId, t.revision),
    uniqueIndex('ue_governed_party_operation').on(t.organizationId, t.operationId),
    index('ue_governed_party_scope').on(t.organizationId, t.principalUserId, t.matterId, t.revision),
    check('ue_governed_party_revision_positive', sql.raw('revision>0')),
    check('ue_governed_party_principal', sql.raw('length(btrim(principal_user_id)) BETWEEN 1 AND 255')),
    check('ue_governed_party_role', sql.raw("party_role IN('handler','body_member','subject','representative','observer')")),
    check('ue_governed_party_action', sql.raw("action IN('granted','revoked')")),
  ],
)
