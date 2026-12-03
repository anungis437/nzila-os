import { claims } from './claims-schema';
/**
 * Deadlines Database Schema
 * 
 * Proactive deadline management system for:
 * - Deadline rules and auto-creation
 * - Extension requests and approvals
 * - Alert generation and tracking
 * - Compliance reporting
 * - Holiday tracking
 * 
 * @module deadlines-schema
 */

import { foreignKey, check, jsonb, pgTable, uuid, text, timestamp, boolean, integer, varchar, pgEnum } from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';
import { organizations } from '../schema-organizations';

// ============================================================================
// ENUMS
// ============================================================================

export const deadlineStatusEnum = pgEnum('deadline_status', [
  'pending',
  'completed',
  'missed',
  'extended',
  'waived'
]);

export const deadlinePriorityEnum = pgEnum('deadline_priority', [
  'low',
  'medium',
  'high',
  'critical'
]);

export const extensionStatusEnum = pgEnum('extension_status', [
  'pending',
  'approved',
  'denied',
  'cancelled'
]);

export const alertSeverityEnum = pgEnum('alert_severity', [
  'info',
  'warning',
  'urgent',
  'critical'
]);

export const deliveryMethodEnum = pgEnum('delivery_method', [
  'email',
  'sms',
  'push',
  'in_app'
]);

export const deliveryStatusEnum = pgEnum('delivery_status', [
  'pending',
  'sent',
  'delivered',
  'failed',
  'bounced'
]);

// ============================================================================
// DEADLINE RULES TABLE
// ============================================================================

export const deadlineRules = pgTable('deadline_rules', {
  id: uuid('id').defaultRandom().primaryKey(),
  organizationId: uuid('organization_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  ruleName: varchar('rule_name', { length: 255 }).notNull(),
  ruleCode: varchar('rule_code', { length: 100 }).notNull(),
  description: text('description'),
  claimType: varchar('claim_type', { length: 100 }),
  priorityLevel: varchar('priority_level', { length: 50 }),
  stepNumber: integer('step_number'),
  daysFromEvent: integer('days_from_event').notNull(),
  eventType: varchar('event_type', { length: 100 }).notNull().default('claim_filed'),
  businessDaysOnly: boolean('business_days_only').notNull().default(true),
  allowsExtension: boolean('allows_extension').notNull().default(true),
  maxExtensionDays: integer('max_extension_days').notNull().default(30),
  requiresApproval: boolean('requires_approval').notNull().default(true),
  escalateToRole: varchar('escalate_to_role', { length: 100 }),
  escalationDelayDays: integer('escalation_delay_days').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  isSystemRule: boolean('is_system_rule').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// CLAIM DEADLINES TABLE
// ============================================================================

export const deadlines = pgTable('claim_deadlines', {
  id: uuid('id').defaultRandom().primaryKey(),
  claimId: uuid('claim_id').notNull(),
  organizationId: uuid('organization_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  deadlineRuleId: uuid('deadline_rule_id'),
  confirmationStatus: varchar('confirmation_status', { length: 32 }).notNull().default('LEGACY_RECORDED'),
  calculatedDueDate: timestamp('calculated_due_date', { withTimezone: true }),
  calculationProvenance: jsonb('calculation_provenance').notNull().default({}),
  overrideDueDate: timestamp('override_due_date', { withTimezone: true }),
  overrideReason: text('override_reason'),
  overrideAt: timestamp('override_at', { withTimezone: true }),
  overrideBy: text('override_by'),
  confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
  confirmedBy: text('confirmed_by'),
  supersededAt: timestamp('superseded_at', { withTimezone: true }),
  supersededBy: text('superseded_by'),
  reminderDays: integer('reminder_days').array().default([7, 3, 1]),
  deadlineName: varchar('deadline_name', { length: 255 }).notNull(),
  deadlineType: varchar('deadline_type', { length: 100 }).notNull(),
  eventDate: timestamp('event_date', { withTimezone: true }).notNull(),
  originalDeadline: timestamp('original_deadline', { withTimezone: true }).notNull(),
  dueDate: timestamp('due_date', { withTimezone: true }).notNull(), // Alias for currentDeadline
  completedAt: timestamp('completed_at', { withTimezone: true }),
  status: deadlineStatusEnum('status').notNull().default('pending'),
  priority: deadlinePriorityEnum('priority').notNull().default('medium'),
  extensionCount: integer('extension_count').notNull().default(0),
  totalExtensionDays: integer('total_extension_days').notNull().default(0),
  lastExtensionDate: timestamp('last_extension_date', { withTimezone: true }),
  lastExtensionReason: text('last_extension_reason'),
  completedBy: varchar('completed_by', { length: 255 }), // User ID - matches users.userId VARCHAR(255)
  completionNotes: text('completion_notes'),
  isOverdue: boolean('is_overdue').notNull().default(false),
  daysUntilDue: integer('days_until_due'),
  daysOverdue: integer('days_overdue').notNull().default(0),
  escalatedAt: timestamp('escalated_at', { withTimezone: true }),
  escalatedTo: varchar('escalated_to', { length: 255 }), // User ID - matches users.userId VARCHAR(255)
  alertCount: integer('alert_count').notNull().default(0),
  lastAlertSent: timestamp('last_alert_sent', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({ name: 'claim_deadlines_claim_org_fk', columns: [t.organizationId, t.claimId], foreignColumns: [claims.organizationId, claims.claimId] }),
  check('claim_deadlines_confirmation_ck', sql`confirmation_status IN ('LEGACY_RECORDED','SYSTEM_CALCULATED','HUMAN_CONFIRMED','OVERRIDDEN','SUPERSEDED')`),
  check('claim_deadlines_calculated_ck', sql`confirmation_status <> 'SYSTEM_CALCULATED' OR (calculated_due_date IS NOT NULL AND jsonb_typeof(calculation_provenance) = 'object' AND calculation_provenance <> '{}'::jsonb)`),
  check('claim_deadlines_confirmed_ck', sql`confirmation_status <> 'HUMAN_CONFIRMED' OR (confirmed_at IS NOT NULL AND confirmed_by IS NOT NULL AND length(btrim(confirmed_by)) > 0)`),
  check('claim_deadlines_override_ck', sql`confirmation_status <> 'OVERRIDDEN' OR (override_due_date IS NOT NULL AND override_at IS NOT NULL AND override_by IS NOT NULL AND length(btrim(override_by)) > 0 AND override_reason IS NOT NULL AND length(btrim(override_reason)) > 0 AND confirmed_at IS NOT NULL AND confirmed_by IS NOT NULL AND length(btrim(confirmed_by)) > 0)`),
  check('claim_deadlines_superseded_ck', sql`(superseded_by IS NULL) = (superseded_at IS NULL) AND (confirmation_status <> 'SUPERSEDED' OR superseded_at IS NOT NULL)`),
]);

// ============================================================================
// HOLIDAYS TABLE
// ============================================================================

export const holidays = pgTable('holidays', {
  id: uuid('id').defaultRandom().primaryKey(),
  organizationId: uuid('organization_id').references(() => organizations.id, {
    onDelete: 'cascade',
  }),
  holidayDate: timestamp('holiday_date').notNull(),
  holidayName: varchar('holiday_name', { length: 255 }).notNull(),
  holidayType: varchar('holiday_type', { length: 100 }).notNull(),
  isRecurring: boolean('is_recurring').notNull().default(false),
  appliesTo: varchar('applies_to', { length: 100 }).notNull().default('all'),
  isObserved: boolean('is_observed').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================================
// RELATIONS
// ============================================================================

export const deadlineRulesRelations = relations(deadlineRules, ({ many }) => ({
  deadlines: many(deadlines),
}));

export const deadlinesRelations = relations(deadlines, ({ one }) => ({
  deadlineRule: one(deadlineRules, {
    fields: [deadlines.deadlineRuleId],
    references: [deadlineRules.id],
  }),
}));

