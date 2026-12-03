import { pgTable, uuid, varchar, text, timestamp, integer, boolean, jsonb, pgEnum, decimal, index, bigint, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { organizations } from '../schema-organizations';

// Enums for claims
export const claimStatusEnum = pgEnum("claim_status", [
  "submitted",
  "under_review",
  "assigned",
  "investigation",
  "pending_documentation",
  "resolved",
  "rejected",
  "closed"
]);

export const claimPriorityEnum = pgEnum("claim_priority", [
  "low",
  "medium",
  "high",
  "critical"
]);

export const claimTypeEnum = pgEnum("claim_type", [
  "grievance_discipline",
  "grievance_schedule",
  "grievance_pay",
  "grievance_benefits",
  "grievance_leave",
  "workplace_safety",
  "discrimination_age",
  "discrimination_gender",
  "discrimination_race",
  "discrimination_disability",
  "discrimination_other",
  "harassment_sexual",
  "harassment_workplace",
  "wage_dispute",
  "contract_dispute",
  "retaliation",
  "wrongful_termination",
  "other",
  "harassment_verbal",
  "harassment_physical"
]);

// Visibility scope enum for dual-surface enforcement (PR-4)
export const visibilityScopeEnum = pgEnum("visibility_scope", [
  "member",
  "staff",
  "admin",
  "system"
]);

// Claims table
// NOTE: Django BaseModel is the canonical source. Drizzle mirrors it.
// PK = id (Django BaseModel auto-PK), claim_id is UNIQUE.
export const claims = pgTable("claims", {
  // Canonical Django defaults execute in Python. Drizzle must supply its own values too.
  id: uuid("id").primaryKey().defaultRandom().$defaultFn(() => globalThis.crypto.randomUUID()),
  claimId: uuid("claim_id").notNull().unique().defaultRandom().$defaultFn(() => globalThis.crypto.randomUUID()),
  // Organization-scoped numbering: uniqueness is the canonical (organization_id, claim_number) constraint.
  claimNumber: varchar("claim_number", { length: 50 }),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  memberId: varchar("member_id", { length: 255 }),
  isAnonymous: boolean("is_anonymous").default(false).$defaultFn(() => false), // opt-in at filing; lib/cases/claim-identity.ts
  
  // Claim details
  claimType: claimTypeEnum("claim_type"),
  status: claimStatusEnum("status").notNull().default("submitted").$defaultFn(() => 'submitted'),
  priority: claimPriorityEnum("priority").notNull().default("medium").$defaultFn(() => 'medium'),
  
  // Incident information
  incidentDate: timestamp("incident_date", { withTimezone: true }),
  location: text("location"),
  description: text("description"),
  desiredOutcome: text("desired_outcome"),
  
  // Witness and reporting information
  witnessesPresent: boolean("witnesses_present").default(false).$defaultFn(() => false),
  witnessDetails: text("witness_details"),
  previouslyReported: boolean("previously_reported").default(false).$defaultFn(() => false),
  previousReportDetails: text("previous_report_details"),
  
  // Assignment and tracking
  assignedTo: varchar("assigned_to", { length: 255 }),
  assignedAt: timestamp("assigned_at", { withTimezone: true }),
  
  // AI analysis
  aiScore: integer("ai_score"),
  aiAnalysis: jsonb("ai_analysis"),
  meritConfidence: integer("merit_confidence"),
  precedentMatch: integer("precedent_match"),
  complexityScore: integer("complexity_score"),
  
  // Progress tracking
  progress: integer("progress").default(0).$defaultFn(() => 0),
  
  // Financial information (decimal for monetary precision)
  claimAmount: decimal("claim_amount", { precision: 14, scale: 2 }).notNull().default('0'),
  settlementAmount: decimal("settlement_amount", { precision: 14, scale: 2 }).notNull().default('0'),
  legalCosts: decimal("legal_costs", { precision: 14, scale: 2 }).notNull().default('0'),
  courtCosts: decimal("court_costs", { precision: 14, scale: 2 }).notNull().default('0'),
  
  // Resolution information
  resolutionOutcome: varchar("resolution_outcome", { length: 100 }),
  filedDate: timestamp("filed_date", { withTimezone: true }),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  
  // Attachments and evidence
  attachments: jsonb("attachments").default(sql`'[]'::jsonb`),
  
  // Voice transcriptions
  voiceTranscriptions: jsonb("voice_transcriptions").default(sql`'[]'::jsonb`),
  
  // Metadata
  metadata: jsonb("metadata").default(sql`'{}'::jsonb`),
  
  // Idempotency
  idempotencyHash: varchar("idempotency_hash", { length: 64 }).unique(),
  
  // Timestamps
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().$defaultFn(() => new Date()),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().$defaultFn(() => new Date()),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  // When the status last changed (platform 0049). NULL means the history is unknown; it is not the last edit (updatedAt).
  statusChangedAt: timestamp("status_changed_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("claims_org_public_id_key").on(table.organizationId, table.claimId),
  index("idx_claims_org").on(table.organizationId),
  index("idx_claims_status").on(table.status),
  index("idx_claims_member").on(table.memberId),
  index("idx_claims_created").on(table.createdAt),
  index("idx_claims_type").on(table.claimType),
  index("idx_claims_priority").on(table.priority),
]);

// Append-only history of status changes (platform 0049), written only by the status-change trigger.
export const claimStatusTransitions = pgTable("claim_status_transitions", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull(),
  claimId: uuid("claim_id").notNull(),
  fromStatus: varchar("from_status", { length: 50 }),
  toStatus: varchar("to_status", { length: 50 }).notNull(),
  changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
  changedBy: varchar("changed_by", { length: 255 }),
  // Historical events stay NULL; the sole current trigger stamps new events.
  transactionId: bigint("transaction_id", { mode: "bigint" }),
}, (table) => [
  index("claim_status_transitions_claim_idx").on(table.claimId, table.changedAt),
  index("claim_status_transitions_org_idx").on(table.organizationId, table.changedAt),
]);

// Claim updates/notes table
export const claimUpdates = pgTable("claim_updates", {
  id: uuid("id").primaryKey().defaultRandom(),
  updateId: uuid("update_id").unique().defaultRandom(),
  // Django's physical FK points to the internal PK; ORM deletion handles cascades.
  claimId: uuid("claim_id").notNull().references(() => claims.id),
  transitionId: uuid("transition_id").unique().references(() => claimStatusTransitions.id),
  updateType: varchar("update_type", { length: 50 }),
  message: text("message"),
  createdBy: varchar("created_by", { length: 255 }),
  isInternal: boolean("is_internal").default(false),
  visibilityScope: visibilityScopeEnum("visibility_scope").default("member").notNull(),
  metadata: jsonb("metadata").default(sql`'{}'::jsonb`),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().$defaultFn(() => new Date()),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().$defaultFn(() => new Date()),
});

// Type exports
export type Claim = typeof claims.$inferSelect;
export type NewClaim = typeof claims.$inferInsert;
export type ClaimUpdate = typeof claimUpdates.$inferSelect;
export type NewClaimUpdate = typeof claimUpdates.$inferInsert;

