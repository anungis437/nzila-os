/**
 * Member Profile v2 Schema
 * 
 * Enhanced member profile with contact preferences, employment details,
 * consent tracking, and document storage
 */

import { pgTable, uuid, text, timestamp, jsonb, boolean, integer, check, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';

// Contact Preferences
export const memberContactPreferences = pgTable('member_contact_preferences', {
  id: uuid('id').primaryKey().defaultRandom(),
  
  // Member Reference
  userId: uuid('user_id').notNull().unique(),
  organizationId: uuid('organization_id').notNull(),
  
  // Communication Preferences
  preferredContactMethod: text('preferred_contact_method').notNull().default('email'), // email, phone, sms, mail, in_person
  preferredLanguage: text('preferred_language').default('en'),
  
  // Channel Opt-ins: consent is never assumed, so every channel starts opted out
  emailOptIn: boolean('email_opt_in').default(false),
  smsOptIn: boolean('sms_opt_in').default(false),
  phoneOptIn: boolean('phone_opt_in').default(false),
  mailOptIn: boolean('mail_opt_in').default(false),
  
  // Notification Preferences
  notificationPreferences: jsonb('notification_preferences').$type<{
    caseUpdates: boolean;
    duesReminders: boolean;
    eventInvitations: boolean;
    newsletter: boolean;
    urgentOnly: boolean;
  }>(),
  
  // Best Contact Times
  bestContactTimes: jsonb('best_contact_times').$type<{
    monday?: string[];
    tuesday?: string[];
    wednesday?: string[];
    thursday?: string[];
    friday?: string[];
    saturday?: string[];
    sunday?: string[];
  }>(),
  
  // Alternative Contacts
  alternativeEmail: text('alternative_email'),
  alternativePhone: text('alternative_phone'),
  emergencyContactName: text('emergency_contact_name'),
  emergencyContactPhone: text('emergency_contact_phone'),
  emergencyContactRelation: text('emergency_contact_relation'),
  
  // Accessibility
  accessibilityNeeds: text('accessibility_needs'),
  interpreterRequired: boolean('interpreter_required').default(false),
  interpreterLanguage: text('interpreter_language'),
  
  // Metadata
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  metadata: jsonb('metadata').$type<Record<string, any>>(),
  
  // Audit
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  lastModifiedBy: text('last_modified_by'),
});

// Employment Attributes
export const memberEmploymentDetails = pgTable('member_employment_details', {
  id: uuid('id').primaryKey().defaultRandom(),
  
  // Member Reference
  userId: uuid('user_id').notNull().unique(),
  organizationId: uuid('organization_id').notNull(),
  
  // Employment Classification
  classification: text('classification').notNull(), // full_time, part_time, casual, contract, seasonal
  jobTitle: text('job_title'),
  jobCode: text('job_code'),
  payGrade: text('pay_grade'),
  
  // Work Location
  workLocationId: uuid('work_location_id'), // References worksites
  department: text('department'),
  division: text('division'),
  costCenter: text('cost_center'),
  
  // Seniority
  seniorityDate: timestamp('seniority_date', { withTimezone: true }),
  seniorityYears: integer('seniority_years'),
  seniorityPoints: integer('seniority_points'),
  
  // Schedule
  shiftType: text('shift_type'), // day, evening, night, rotating, on_call
  shiftStart: text('shift_start'), // HH:MM
  shiftEnd: text('shift_end'), // HH:MM
  workDays: jsonb('work_days').$type<string[]>(), // ['monday', 'tuesday', ...]
  hoursPerWeek: integer('hours_per_week'),
  
  // Supervisor
  supervisorName: text('supervisor_name'),
  supervisorId: uuid('supervisor_id'),
  supervisorContact: text('supervisor_contact'),
  
  // Employment Status
  employmentStatus: text('employment_status').notNull().default('active'), // active, leave, layoff, suspended, terminated
  statusEffectiveDate: timestamp('status_effective_date', { withTimezone: true }),
  statusReason: text('status_reason'),
  expectedReturnDate: timestamp('expected_return_date', { withTimezone: true }),
  
  // Benefits Eligibility
  benefitsEligible: boolean('benefits_eligible').default(true),
  benefitsEnrollmentDate: timestamp('benefits_enrollment_date', { withTimezone: true }),
  pensionPlanEnrolled: boolean('pension_plan_enrolled').default(false),
  
  // Probation
  probationEndDate: timestamp('probation_end_date', { withTimezone: true }),
  isProbationary: boolean('is_probationary').default(false),
  
  // Special Designations
  steward: boolean('steward').default(false),
  officer: boolean('officer').default(false),
  committeeMember: boolean('committee_member').default(false),
  
  // Metadata
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  metadata: jsonb('metadata').$type<Record<string, any>>(),
  
  // Audit
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  lastModifiedBy: text('last_modified_by'),
});

// Consent Tracking
export const memberConsents = pgTable('member_consents', {
  id: uuid('id').primaryKey().defaultRandom(),
  
  // Member Reference
  userId: uuid('user_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  
  // Consent Type
  consentType: text('consent_type').notNull(), // privacy_policy, data_collection, communications, photo_video, third_party_sharing
  consentCategory: text('consent_category').notNull(), // legal, marketing, research, operational
  
  // Consent Status
  granted: boolean('granted').notNull(),
  grantedAt: timestamp('granted_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  
  // Consent Details
  consentVersion: text('consent_version'), // Version of policy/terms consented to
  consentText: text('consent_text'), // Full text at time of consent
  consentMethod: text('consent_method'), // online, paper, verbal, implied
  
  // Verification
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  witnessedBy: text('witnessed_by'),
  
  // Expiry
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  requiresRenewal: boolean('requires_renewal').default(false),
  
  // Metadata
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  metadata: jsonb('metadata').$type<Record<string, any>>(),
  
  // Audit
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  createdBy: text('created_by'),
});

// Member Documents
// Member Documents
// Canonical shape verified 2026-09-01 against live staging DB
// (information_schema.columns, 27 columns) — PR #752 review. Previously
// this declaration had 3 genuine mismatches against the real table
// (user_id is TEXT not uuid; organization_id is NULLABLE not notNull;
// file_size is NOT NULL not nullable) and was missing 3 real columns
// (file_type, category, uploaded_at). Fixed to match live truth; the
// separate 10-column declaration in member-documents-schema.ts (a correct
// but incomplete subset) now re-exports this one instead of re-declaring.
export const memberDocuments = pgTable('member_documents', {
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),

  // Member Reference
  userId: text('user_id').notNull(),
  organizationId: uuid('organization_id'),

  // File Information
  fileName: text('file_name').notNull(),
  fileUrl: text('file_url').notNull(),
  fileSize: integer('file_size').notNull(),
  fileType: text('file_type').notNull(),
  category: text('category'),
  uploadedAt: timestamp('uploaded_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),

  // Document Details
  documentType: text('document_type'),
  documentName: text('document_name'),
  documentNumber: text('document_number'),
  mimeType: text('mime_type'),
  fileHash: text('file_hash'), // SHA-256

  // Validity
  issueDate: timestamp('issue_date'),
  expiryDate: timestamp('expiry_date'),
  isExpired: boolean('is_expired').default(false),

  // Verification
  verified: boolean('verified').default(false),
  verifiedBy: text('verified_by'),
  verifiedAt: timestamp('verified_at'),
  verificationNotes: text('verification_notes'),

  // Classification
  confidentialityLevel: text('confidentiality_level'),
  tags: jsonb('tags').$type<string[]>(),

  // Metadata
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  metadata: jsonb('metadata').$type<Record<string, any>>(),

  // Audit
  uploadedBy: text('uploaded_by'),
});

// Member History Timeline
export const memberHistoryEvents = pgTable('member_history_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  
  // Member Reference
  // Historical UUID values are retained as text, but are not assumed to identify a canonical account.
  userId: text('user_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  identityState: text('identity_state').notNull().default('legacy_unresolved'),
  operationId: uuid('operation_id'),
  supersedesEventId: uuid('supersedes_event_id'),
  correctionReason: text('correction_reason'),
  
  // Event Details
  eventType: text('event_type').notNull(), // status_change, profile_update, case_filed, document_added, payment, election
  eventCategory: text('event_category').notNull(), // employment, membership, engagement, administrative
  eventDate: timestamp('event_date', { withTimezone: true }).notNull(),
  
  // Event Data
  eventTitle: text('event_title').notNull(),
  eventDescription: text('event_description'),
  eventData: jsonb('event_data').$type<{
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    previousValue?: any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    newValue?: any;
    relatedId?: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any;
  }>(),
  
  // Actor
  actorId: text('actor_id'),
  actorName: text('actor_name'),
  
  // Visibility
  isPublic: boolean('is_public').default(false),
  visibleToMember: boolean('visible_to_member').default(true),
  
  // Metadata
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  metadata: jsonb('metadata').$type<Record<string, any>>(),
  
  // Audit
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  createdBy: text('created_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
}, (t) => [
  check('member_history_identity_state_check', sql`${t.identityState} IN ('legacy_unresolved', 'canonical')`),
  check('member_history_canonical_record_check', sql`${t.identityState} <> 'canonical' OR (${t.operationId} IS NOT NULL AND ${t.actorId} IS NOT NULL AND btrim(${t.actorId}) <> '' AND ${t.createdBy} IS NOT NULL AND ${t.createdBy} = ${t.actorId} AND btrim(${t.userId}) <> '' AND ${t.isPublic} = false AND ${t.isPublic} IS NOT NULL AND ${t.visibleToMember} IS NOT NULL)`),
  check('member_history_correction_check', sql`${t.supersedesEventId} IS NULL OR (${t.identityState} = 'canonical' AND ${t.correctionReason} IS NOT NULL AND btrim(${t.correctionReason}) <> '' AND ${t.supersedesEventId} <> ${t.id})`),
  check('member_history_legacy_unresolved_check', sql`${t.identityState} <> 'legacy_unresolved' OR (${t.operationId} IS NULL AND ${t.supersedesEventId} IS NULL AND ${t.correctionReason} IS NULL)`),
  uniqueIndex('member_history_operation_idx').on(t.organizationId, t.operationId).where(sql`${t.operationId} IS NOT NULL`),
  uniqueIndex('member_history_successor_idx').on(t.supersedesEventId).where(sql`${t.supersedesEventId} IS NOT NULL`),
  index('member_history_order_idx').on(t.organizationId, t.userId, t.eventDate, t.id),
]);

// Relations
export const memberContactPreferencesRelations = relations(memberContactPreferences, () => ({
  // user: one(users, { fields: [memberContactPreferences.userId], references: [users.id] }),
}));

export const memberEmploymentDetailsRelations = relations(memberEmploymentDetails, () => ({
  // user: one(users, { fields: [memberEmploymentDetails.userId], references: [users.id] }),
}));

export const memberConsentsRelations = relations(memberConsents, () => ({
  // user: one(users, { fields: [memberConsents.userId], references: [users.id] }),
}));

export const memberDocumentsRelations = relations(memberDocuments, () => ({
  // user: one(users, { fields: [memberDocuments.userId], references: [users.id] }),
}));

export const memberHistoryEventsRelations = relations(memberHistoryEvents, () => ({
  // user: one(users, { fields: [memberHistoryEvents.userId], references: [users.id] }),
}));
