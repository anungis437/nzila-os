import { organizations } from '../schema-organizations';
import { collectiveAgreements } from './collective-agreements-schema';
import { claims } from './claims-schema';
import { grievances } from './domains/claims/grievances';
/**
 * Procedural rules (platform migration 0094, RLS scoped 0067). Current canonical declaration of the governed schema.
 * CHECKs are declared here; lifecycle and append-only triggers are compiled from db/auth/enterprise-workflow-guards.ts. See lib/procedural-rules.
 */
import { type AnyPgColumn, foreignKey, check, date, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

const lifecycleColumns = {
  status: text('status').notNull().default('draft'),
  origin: text('origin').notNull(),
  contentDigest: text('content_digest').notNull(),
  draftedBy: text('drafted_by').notNull(),
  draftedAt: timestamp('drafted_at', { withTimezone: true }).notNull().defaultNow(),
  reviewedBy: text('reviewed_by'),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  adoptedBy: text('adopted_by'),
  adoptedAt: timestamp('adopted_at', { withTimezone: true }),
  closedBy: text('closed_by'),
  closedAt: timestamp('closed_at', { withTimezone: true }),
};

export const proceduralRuleSources = pgTable(
  'procedural_rule_sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    sourceKind: text('source_kind').notNull(),
    title: text('title').notNull(),
    edition: text('edition').notNull(),
    language: text('language').notNull(),
    reference: text('reference').notNull(),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    supersedesSourceId: uuid('supersedes_source_id').references((): AnyPgColumn => proceduralRuleSources.id),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('procedural_rule_sources_source_kind_check', sql`source_kind IN ('collective_agreement','side_letter','letter_of_understanding','statute','regulation','policy','other')`),
    check('procedural_rule_sources_title_check', sql`length(btrim(title)) > 0`),
    check('procedural_rule_sources_edition_check', sql`length(btrim(edition)) > 0`),
    check('procedural_rule_sources_language_check', sql`language ~ '^[a-z]{2}(-[A-Z]{2})?$'`),
    check('procedural_rule_sources_reference_check', sql`length(btrim(reference)) > 0`),
    check('procedural_rule_sources_dates_ck', sql`effective_to IS NULL OR effective_to > effective_from`),
    check('procedural_rule_sources_not_self_ck', sql`supersedes_source_id IS NULL OR supersedes_source_id <> id`),
    index('idx_procedural_rule_sources_org').on(t.organizationId)],
);

export const proceduralRuleSets = pgTable(
  'procedural_rule_sets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    ruleKey: text('rule_key').notNull(),
    version: integer('version').notNull(),
    sourceId: uuid('source_id').notNull().references(() => proceduralRuleSources.id),
    regime: text('regime').notNull(),
    procedureRoute: text('procedure_route').notNull(),
    applicability: jsonb('applicability').notNull(),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    definition: jsonb('definition').notNull(),
    ...lifecycleColumns,
  },
  (t) => [
    check('procedural_rule_sets_rule_key_check', sql`rule_key ~ '^[a-z0-9][a-z0-9_./-]{0,119}$'`),
    check('procedural_rule_sets_version_check', sql`version > 0`),
    check('procedural_rule_sets_status_check', sql`status IN ('draft','reviewed','adopted','superseded','retired')`),
    check('procedural_rule_sets_origin_check', sql`origin IN ('human_authored','ai_assisted_extraction','imported')`),
    check('procedural_rule_sets_regime_check', sql`length(btrim(regime)) > 0`),
    check('procedural_rule_sets_procedure_route_check', sql`length(btrim(procedure_route)) > 0`),
    check('procedural_rule_sets_content_digest_check', sql`content_digest ~ '^[0-9a-f]{64}$'`),
    check('procedural_rule_sets_dates_ck', sql`effective_to IS NULL OR effective_to > effective_from`),
    check('procedural_rule_sets_independent_review_ck', sql`reviewed_by IS NULL OR reviewed_by <> drafted_by`),
    check('procedural_rule_sets_independent_adoption_ck', sql`adopted_by IS NULL OR adopted_by <> drafted_by`),
    check('procedural_rule_sets_reviewed_ck', sql`status = 'draft' OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL) OR status = 'retired'`),
    check('procedural_rule_sets_adopted_ck', sql`status NOT IN ('adopted','superseded') OR (adopted_by IS NOT NULL AND adopted_at IS NOT NULL)`),

    uniqueIndex('procedural_rule_sets_key_version_uq').on(t.organizationId, t.ruleKey, t.version),
    index('idx_procedural_rule_sets_selection').on(t.organizationId, t.regime, t.procedureRoute, t.status),
  ],
);

export const proceduralHolidayCalendars = pgTable(
  'procedural_holiday_calendars',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    calendarKey: text('calendar_key').notNull(),
    version: integer('version').notNull(),
    sourceReference: text('source_reference').notNull(),
    coverageFrom: date('coverage_from').notNull(),
    coverageTo: date('coverage_to').notNull(),
    days: date('days').array().notNull(),
    ...lifecycleColumns,
  },
  (t) => [
    check('procedural_holiday_calendars_calendar_key_check', sql`calendar_key ~ '^[a-z0-9][a-z0-9_./-]{0,119}$'`),
    check('procedural_holiday_calendars_version_check', sql`version > 0`),
    check('procedural_holiday_calendars_status_check', sql`status IN ('draft','reviewed','adopted','superseded','retired')`),
    check('procedural_holiday_calendars_origin_check', sql`origin IN ('human_authored','ai_assisted_extraction','imported')`),
    check('procedural_holiday_calendars_source_reference_check', sql`length(btrim(source_reference)) > 0`),
    check('procedural_holiday_calendars_content_digest_check', sql`content_digest ~ '^[0-9a-f]{64}$'`),
    check('procedural_holiday_calendars_coverage_ck', sql`coverage_to >= coverage_from`),
    check('procedural_holiday_calendars_independent_review_ck', sql`reviewed_by IS NULL OR reviewed_by <> drafted_by`),
    check('procedural_holiday_calendars_independent_adoption_ck', sql`adopted_by IS NULL OR adopted_by <> drafted_by`),
    check('procedural_holiday_calendars_reviewed_ck', sql`status = 'draft' OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL) OR status = 'retired'`),
    check('procedural_holiday_calendars_adopted_ck', sql`status NOT IN ('adopted','superseded') OR (adopted_by IS NOT NULL AND adopted_at IS NOT NULL)`),
    uniqueIndex('procedural_holiday_calendars_key_version_uq').on(t.organizationId, t.calendarKey, t.version)],
);

export const proceduralRuleLifecycleEvents = pgTable(
  'procedural_rule_lifecycle_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    subjectType: text('subject_type').notNull(),
    subjectId: uuid('subject_id').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status').notNull(),
    actorId: text('actor_id').notNull(),
    reason: text('reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('procedural_rule_lifecycle_events_subject_type_check', sql`subject_type IN ('rule_set','holiday_calendar')`),
    check('procedural_rule_lifecycle_events_to_status_check', sql`to_status IN ('draft','reviewed','adopted','superseded','retired')`),
    index('idx_procedural_rule_lifecycle_subject').on(t.organizationId, t.subjectType, t.subjectId)],
);

export const grievanceProcedureBindings = pgTable(
  'grievance_procedure_bindings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    grievanceId: uuid('grievance_id').references(() => grievances.id),
    claimId: uuid('claim_id'),
    caseKind: text('case_kind').notNull().default('grievance'),
    agreementId: uuid('agreement_id'),
    regime: text('regime'),
    procedureRoute: text('procedure_route'),
    employerRef: text('employer_ref'),
    bargainingGroup: text('bargaining_group'),
    classification: text('classification'),
    matterCategory: text('matter_category'),
    referenceDay: date('reference_day'),
    determinations: jsonb('determinations').notNull().default({}),
    recordedBy: text('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    supersededBy: text('superseded_by'),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
  },
  (t) => [
    check('grievance_procedure_bindings_case_parent_ck', sql`(case_kind = 'grievance' AND grievance_id IS NOT NULL AND claim_id IS NULL) OR (case_kind = 'claim' AND claim_id IS NOT NULL AND grievance_id IS NULL)`),
    foreignKey({ name: 'grievance_procedure_bindings_claim_org_fk', columns: [t.organizationId, t.claimId], foreignColumns: [claims.organizationId, claims.claimId] }),
    foreignKey({ name: 'grievance_procedure_bindings_grievance_org_fk', columns: [t.organizationId, t.grievanceId], foreignColumns: [grievances.organizationId, grievances.id] }),
    foreignKey({ name: 'procedure_bindings_agreement_org_fk', columns: [t.organizationId, t.agreementId], foreignColumns: [collectiveAgreements.organizationId, collectiveAgreements.id] }),
    uniqueIndex('procedure_bindings_claim_current').on(t.organizationId, t.claimId).where(sql`case_kind = 'claim' AND superseded_at IS NULL`),
    check('grievance_procedure_bindings_superseded_ck', sql`(superseded_by IS NULL) = (superseded_at IS NULL)`),
    uniqueIndex('ux_grievance_procedure_bindings_current').on(t.grievanceId).where(sql`superseded_at IS NULL`)],
);

export const grievanceProceduralFacts = pgTable(
  'grievance_procedural_facts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    grievanceId: uuid('grievance_id').references(() => grievances.id),
    claimId: uuid('claim_id'),
    caseKind: text('case_kind').notNull().default('grievance'),
    factKind: text('fact_kind').notNull(),
    payload: jsonb('payload').notNull(),
    recordedBy: text('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    voidedBy: text('voided_by'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidReason: text('void_reason'),
  },
  (t) => [
    check('grievance_procedural_facts_case_parent_ck', sql`(case_kind = 'grievance' AND grievance_id IS NOT NULL AND claim_id IS NULL) OR (case_kind = 'claim' AND claim_id IS NOT NULL AND grievance_id IS NULL)`),
    foreignKey({ name: 'grievance_procedural_facts_claim_org_fk', columns: [t.organizationId, t.claimId], foreignColumns: [claims.organizationId, claims.claimId] }),
    foreignKey({ name: 'grievance_procedural_facts_grievance_org_fk', columns: [t.organizationId, t.grievanceId], foreignColumns: [grievances.organizationId, grievances.id] }),
    check('grievance_procedural_facts_fact_kind_check', sql`fact_kind IN ('trigger','pause','extension','level_hearing','level_waiver')`),
    check('grievance_procedural_facts_void_ck', sql`(voided_by IS NULL) = (voided_at IS NULL) AND (voided_at IS NULL OR length(btrim(coalesce(void_reason, ''))) > 0)`),
    index('idx_grievance_procedural_facts_grievance').on(t.grievanceId, t.factKind).where(sql`voided_at IS NULL`)],
);

export const grievanceProceduralExceptions = pgTable(
  'grievance_procedural_exceptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    grievanceId: uuid('grievance_id').references(() => grievances.id),
    claimId: uuid('claim_id'),
    caseKind: text('case_kind').notNull().default('grievance'),
    clockKey: text('clock_key').notNull(),
    codes: text('codes').array().notNull(),
    evidence: jsonb('evidence').notNull(),
    evidenceDigest: text('evidence_digest').notNull(),
    status: text('status').notNull().default('open'),
    raisedBy: text('raised_by').notNull(),
    raisedAt: timestamp('raised_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedBy: text('resolved_by'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolution: text('resolution'),
  },
  (t) => [
    check('grievance_procedural_exceptions_case_parent_ck', sql`(case_kind = 'grievance' AND grievance_id IS NOT NULL AND claim_id IS NULL) OR (case_kind = 'claim' AND claim_id IS NOT NULL AND grievance_id IS NULL)`),
    foreignKey({ name: 'grievance_procedural_exceptions_claim_org_fk', columns: [t.organizationId, t.claimId], foreignColumns: [claims.organizationId, claims.claimId] }),
    foreignKey({ name: 'grievance_procedural_exceptions_grievance_org_fk', columns: [t.organizationId, t.grievanceId], foreignColumns: [grievances.organizationId, grievances.id] }),
    uniqueIndex('procedure_exceptions_claim_open').on(t.organizationId, t.claimId, t.clockKey).where(sql`case_kind = 'claim' AND status = 'open'`),
    check('grievance_procedural_exceptions_codes_check', sql`cardinality(codes) > 0`),
    check('grievance_procedural_exceptions_evidence_digest_check', sql`evidence_digest ~ '^[0-9a-f]{64}$'`),
    check('grievance_procedural_exceptions_status_check', sql`status IN ('open','resolved','superseded')`),
    check('grievance_procedural_exceptions_resolution_ck', sql`status = 'open' OR (resolved_by IS NOT NULL AND resolved_at IS NOT NULL AND length(btrim(coalesce(resolution, ''))) > 0)`),
    uniqueIndex('ux_grievance_procedural_exceptions_open').on(t.grievanceId, t.clockKey).where(sql`status = 'open'`)],
);
