import { organizations } from '../schema-organizations';
import { claims } from './claims-schema';
import { grievances } from './domains/claims/grievances';
/**
 * Representation workflows (platform migration 0095, RLS scoped 0068). Current canonical declaration of the governed schema.
 * CHECKs are declared here; withdraw-only, append-only and same-organization triggers are compiled from db/auth/enterprise-workflow-guards.ts. See lib/representation-workflows.
 */
import { bigint, type AnyPgColumn, foreignKey, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const grievanceGroupParticipants = pgTable(
  'grievance_group_participants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    grievanceId: uuid('grievance_id').references(() => grievances.id),
    claimId: uuid('claim_id'),
    caseKind: text('case_kind').notNull().default('grievance'),
    memberUserId: text('member_user_id').notNull(),
    employerPortionRef: text('employer_portion_ref').notNull(),
    consentForm: text('consent_form').notNull(),
    consentEvidenceRef: text('consent_evidence_ref').notNull(),
    consentedAt: timestamp('consented_at', { withTimezone: true }).notNull(),
    recordedBy: text('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
    withdrawnRecordedBy: text('withdrawn_recorded_by'),
    withdrawalReason: text('withdrawal_reason'),
    withdrawalEvidenceRef: text('withdrawal_evidence_ref'),
  },
  (t) => [
    check('grievance_group_participants_case_parent_ck', sql`(case_kind = 'grievance' AND grievance_id IS NOT NULL AND claim_id IS NULL) OR (case_kind = 'claim' AND claim_id IS NOT NULL AND grievance_id IS NULL)`),
    foreignKey({ name: 'grievance_group_participants_claim_org_fk', columns: [t.organizationId, t.claimId], foreignColumns: [claims.organizationId, claims.claimId] }),
    foreignKey({ name: 'grievance_group_participants_grievance_org_fk', columns: [t.organizationId, t.grievanceId], foreignColumns: [grievances.organizationId, grievances.id] }),
    uniqueIndex('group_participants_claim_active').on(t.organizationId, t.claimId, t.memberUserId).where(sql`case_kind = 'claim' AND withdrawn_at IS NULL`),
    check('grievance_group_participants_member_user_id_check', sql`length(btrim(member_user_id)) > 0`),
    check('grievance_group_participants_employer_portion_ref_check', sql`length(btrim(employer_portion_ref)) > 0`),
    check('grievance_group_participants_consent_form_check', sql`consent_form IN ('written_signature','electronic_signature','alternate_compliant_form')`),
    check('grievance_group_participants_consent_evidence_ref_check', sql`length(btrim(consent_evidence_ref)) > 0`),
    check('grievance_group_participants_withdrawal_ck', sql`(withdrawn_at IS NULL AND withdrawn_recorded_by IS NULL AND withdrawal_reason IS NULL AND withdrawal_evidence_ref IS NULL)
    OR (withdrawn_at IS NOT NULL AND withdrawn_recorded_by IS NOT NULL AND length(btrim(coalesce(withdrawal_reason, ''))) > 0)`),

    uniqueIndex('ux_grievance_group_participants_active').on(t.grievanceId, t.memberUserId).where(sql`withdrawn_at IS NULL`),
    index('idx_grievance_group_participants_grievance').on(t.grievanceId),
  ],
);

export const grievanceRepresentationRecords = pgTable(
  'grievance_representation_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    grievanceId: uuid('grievance_id').references(() => grievances.id),
    claimId: uuid('claim_id'),
    caseKind: text('case_kind').notNull().default('grievance'),
    recordKind: text('record_kind').notNull(),
    decisionSequence: bigint('decision_sequence', { mode: 'bigint' }),
    parentRecordId: uuid('parent_record_id').references((): AnyPgColumn => grievanceRepresentationRecords.id),
    actorOffice: text('actor_office'),
    payload: jsonb('payload').notNull(),
    recordedBy: text('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('grievance_representation_records_case_parent_ck', sql`(case_kind = 'grievance' AND grievance_id IS NOT NULL AND claim_id IS NULL) OR (case_kind = 'claim' AND claim_id IS NOT NULL AND grievance_id IS NULL)`),
    foreignKey({ name: 'grievance_representation_records_claim_org_fk', columns: [t.organizationId, t.claimId], foreignColumns: [claims.organizationId, claims.claimId] }),
    foreignKey({ name: 'grievance_representation_records_grievance_org_fk', columns: [t.organizationId, t.grievanceId], foreignColumns: [grievances.organizationId, grievances.id] }),
    check('grievance_representation_records_record_kind_check', sql`record_kind IN ('employer_initiated_filing','policy_filing','filing_approval','final_level_handoff','handoff_receipt','abandonment','beyond_control_exception','abandonment_review','adjudicability_finding','adjudication_approval','adjudication_representation','packet_executive_attestation','packet_recipient_receipt')`),
    check('grievance_representation_records_parent_ck', sql`(record_kind IN ('filing_approval','handoff_receipt','abandonment_review','adjudication_approval','adjudication_representation','packet_executive_attestation','packet_recipient_receipt')) = (parent_record_id IS NOT NULL)`),
    check('grievance_representation_records_office_ck', sql`record_kind <> 'filing_approval' OR length(btrim(coalesce(actor_office, ''))) > 0`),

    check('ue_case_decision_sequence_ck', sql`(record_kind NOT IN ('abandonment_review','adjudicability_finding','adjudication_approval','adjudication_representation') OR decision_sequence IS NOT NULL) AND (decision_sequence IS NULL OR (decision_sequence > 0 AND record_kind IN ('abandonment','beyond_control_exception','abandonment_review','adjudicability_finding','adjudication_approval','adjudication_representation')))`),
    uniqueIndex('ue_case_decision_sequence_once').on(t.organizationId, t.grievanceId, t.decisionSequence).where(sql`decision_sequence IS NOT NULL`),
    check('ue_case_decision_payload_ck', sql`((record_kind IN ('abandonment','beyond_control_exception') AND decision_sequence IS NULL) OR record_kind NOT IN ('abandonment','beyond_control_exception','abandonment_review','adjudicability_finding','adjudication_approval','adjudication_representation')) OR coalesce((
 case_kind='grievance' AND claim_id IS NULL AND grievance_id IS NOT NULL AND actor_office IS NULL
 AND jsonb_typeof(payload)='object' AND octet_length(payload::text)<=16384
 AND jsonb_typeof(payload->'evidenceRef')='string' AND length(btrim(payload->>'evidenceRef')) BETWEEN 1 AND 200
 AND payload->>'procedureBindingId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 AND payload->>'ruleSetId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 AND payload->>'ruleSourceId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 AND jsonb_typeof(payload->'ruleSetVersion')='number' AND payload->>'ruleSetVersion' ~ '^[1-9][0-9]*$'
 AND jsonb_typeof(payload->'sourceClause')='string' AND length(btrim(payload->>'sourceClause')) BETWEEN 1 AND 200
 AND (CASE record_kind
  WHEN 'abandonment' THEN payload->>'basis' IN('written_abandonment','missed_escalation_finding')
   AND jsonb_typeof(payload->'note')='string' AND length(btrim(payload->>'note')) BETWEEN 5 AND 2000
   AND ((payload->>'basis'='written_abandonment' AND payload->'missedDeadlineId'='null'::jsonb)
     OR (payload->>'basis'='missed_escalation_finding' AND payload->>'missedDeadlineId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
  WHEN 'beyond_control_exception' THEN jsonb_typeof(payload->'reason')='string' AND length(btrim(payload->>'reason')) BETWEEN 5 AND 2000
   AND (payload->'affectedDeadlineId'='null'::jsonb OR payload->>'affectedDeadlineId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
  ELSE payload->>'mandateId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   AND jsonb_typeof(payload->'note')='string' AND length(btrim(payload->>'note')) BETWEEN 5 AND 2000
   AND (record_kind<>'abandonment_review' OR (payload->>'outcome' IN('confirm_abandonment','resume_escalation','reopen')
    AND (payload->'beyondControlRecordId'='null'::jsonb OR payload->>'beyondControlRecordId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')))
   AND (record_kind<>'adjudicability_finding' OR payload->>'decision' IN('eligible','not_adjudicable'))
   AND (record_kind<>'adjudication_approval' OR (jsonb_typeof(payload->'parentPartyRef')='string' AND length(btrim(payload->>'parentPartyRef')) BETWEEN 1 AND 200 AND payload->>'parentRecordingMode'='approved_delegated_signatory'))
 END)),false)`),
    check('ue_packet_lifecycle_payload_ck', sql`record_kind NOT IN ('packet_executive_attestation','packet_recipient_receipt') OR coalesce((
 jsonb_typeof(payload)='object' AND octet_length(payload::text)<=16384
 AND payload->>'operationId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 AND payload->>'packetId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 AND payload->>'packetSha256' ~ '^[0-9a-f]{64}$' AND payload->>'seal' ~ '^[0-9a-f]{64}$'
 AND payload->>'caseKind'='grievance' AND case_kind='grievance' AND claim_id IS NULL
 AND payload->>'organizationId'=organization_id::text AND payload->>'caseId'=grievance_id::text
 AND ((record_kind='packet_executive_attestation' AND payload->>'purpose'='ue-packet-executive-attestation/1'
  AND payload->>'signedBy'=recorded_by AND payload->>'executiveOffice'=actor_office AND length(btrim(actor_office))>0
  AND payload->>'signatureId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND payload->>'imageHash' ~ '^[0-9a-f]{64}$' AND payload->>'sourceSha256' ~ '^[0-9a-f]{64}$')
 OR (record_kind='packet_recipient_receipt' AND payload->>'purpose'='ue-packet-recipient-receipt/1'
  AND payload->>'receivedBy'=recorded_by AND actor_office IS NULL
  AND payload->>'attestationSeal' ~ '^[0-9a-f]{64}$' AND payload->>'archiveSha256' ~ '^[0-9a-f]{64}$'
  AND jsonb_typeof(payload->'downloadEvidence')='object'
  AND payload->'downloadEvidence'->>'purpose'='ue-packet-download-evidence/1'
  AND payload->'downloadEvidence'->>'organizationId'=organization_id::text
  AND payload->'downloadEvidence'->>'caseKind'='grievance'
  AND payload->'downloadEvidence'->>'caseId'=grievance_id::text
  AND payload->'downloadEvidence'->>'packetId'=payload->>'packetId'
  AND payload->'downloadEvidence'->>'packetSha256'=payload->>'packetSha256'
  AND payload->'downloadEvidence'->>'recipientUserId'=recorded_by
  AND payload->'downloadEvidence'->>'downloadedBy'=recorded_by
  AND payload->'downloadEvidence'->>'handoffRecordId'=payload->>'handoffRecordId'
  AND payload->'downloadEvidence'->>'attestationRecordId'=parent_record_id::text
  AND payload->'downloadEvidence'->>'attestationSeal'=payload->>'attestationSeal'
  AND payload->'downloadEvidence'->>'downloadAuditId'=payload->>'downloadAuditId'
  AND payload->'downloadEvidence'->>'archiveSha256'=payload->>'archiveSha256'
  AND payload->'downloadEvidence'->>'sourceSha256' ~ '^[0-9a-f]{64}$'
  AND payload->'downloadEvidence'->>'downloadNonce' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND payload->'downloadEvidence'->>'seal' ~ '^[0-9a-f]{64}$'))),false)`),
    uniqueIndex('ue_packet_lifecycle_operation').on(t.organizationId, t.recordedBy, sql`(payload->>'operationId')`).where(sql`record_kind IN ('packet_executive_attestation','packet_recipient_receipt')`),
    uniqueIndex('ue_packet_attestation_once').on(t.organizationId, sql`(payload->>'packetId')`).where(sql`record_kind='packet_executive_attestation'`),
    uniqueIndex('ue_packet_receipt_once').on(t.organizationId, t.parentRecordId).where(sql`record_kind='packet_recipient_receipt'`),
    uniqueIndex('ue_packet_external_attestation_org_id').on(t.organizationId,t.id),
    index('idx_grievance_representation_records_grievance').on(t.grievanceId, t.recordKind),
    uniqueIndex('ux_grievance_representation_approval_once').on(t.parentRecordId, t.recordedBy).where(sql`record_kind = 'filing_approval'`),
  ],
);

/** Final-level handoff packets (platform migration 0097, RLS scoped 0070). Append-only by trigger. */
export const grievanceHandoffPackets = pgTable(
  'grievance_handoff_packets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    grievanceId: uuid('grievance_id').references(() => grievances.id),
    claimId: uuid('claim_id'),
    caseKind: text('case_kind').notNull().default('grievance'),
    handoffRecordId: uuid('handoff_record_id').references(() => grievanceRepresentationRecords.id),
    recipientUserId: text('recipient_user_id').notNull(),
    assembledBy: text('assembled_by').notNull(),
    assembledAt: timestamp('assembled_at', { withTimezone: true }).notNull().defaultNow(),
    manifest: jsonb('manifest').notNull(),
    content: jsonb('content').notNull(),
    packetSha256: text('packet_sha256').notNull(),
    includedDocuments: integer('included_documents').notNull(),
    withheldDocuments: integer('withheld_documents').notNull(),
  },
  (t) => [
    check('grievance_handoff_packets_case_parent_ck', sql`(case_kind = 'grievance' AND grievance_id IS NOT NULL AND claim_id IS NULL) OR (case_kind = 'claim' AND claim_id IS NOT NULL AND grievance_id IS NULL)`),
    foreignKey({ name: 'grievance_handoff_packets_claim_org_fk', columns: [t.organizationId, t.claimId], foreignColumns: [claims.organizationId, claims.claimId] }),
    foreignKey({ name: 'grievance_handoff_packets_grievance_org_fk', columns: [t.organizationId, t.grievanceId], foreignColumns: [grievances.organizationId, grievances.id] }),
    check('grievance_handoff_packets_recipient_user_id_check', sql`length(btrim(recipient_user_id)) > 0`),
    check('grievance_handoff_packets_packet_sha256_check', sql`packet_sha256 ~ '^[0-9a-f]{64}$'`),
    check('grievance_handoff_packets_included_documents_check', sql`included_documents >= 0`),
    check('grievance_handoff_packets_withheld_documents_check', sql`withheld_documents >= 0`),
    check('grievance_handoff_packets_recipient_not_assembler_ck', sql`recipient_user_id <> assembled_by`),
    uniqueIndex('ue_packet_external_source_org_id').on(t.organizationId,t.id),
    index('idx_grievance_handoff_packets_grievance').on(t.grievanceId, t.assembledAt)],
);
