/**
 * AI Chatbot Schema
 * 
 * Union rights Q&A bot with document analysis
 * RAG (Retrieval-Augmented Generation) support
 * Multi-provider AI (OpenAI, Anthropic, Google)
 */

import {
  pgTable,
  uuid,
  text,
  timestamp,
  jsonb,
  boolean,
  pgEnum,
  index,
  integer,
  decimal,
  date,
} from "drizzle-orm/pg-core";
import { organizations } from "../../../schema-organizations";

// Chat session status enum
export const chatSessionStatusEnum = pgEnum("chat_session_status", [
  "active",
  "archived",
  "deleted",
]);

// Message role enum
export const messageRoleEnum = pgEnum("message_role", [
  "user",
  "assistant",
  "system",
  "function",
]);

// AI provider enum
export const aiProviderEnum = pgEnum("ai_provider", [
  "openai",
  "anthropic",
  "google",
  "internal",
]);

// Document type for RAG
export const knowledgeDocumentTypeEnum = pgEnum("knowledge_document_type", [
  "collective_agreement",
  "union_policy",
  "labor_law",
  "precedent",
  "faq",
  "guide",
  "other",
]);

/**
 * Chat Sessions
 * Conversation threads between users and AI chatbot
 */
export const chatSessions = pgTable(
  "chat_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    
    // Session details
    title: text("title").notNull(), // Auto-generated from first message
    status: chatSessionStatusEnum("status").notNull().default("active"),
    
    // Settings
    aiProvider: aiProviderEnum("ai_provider").notNull().default("openai"),
    model: text("model").notNull().default("gpt-4"), // gpt-4, claude-3-opus, gemini-pro
    temperature: text("temperature").default("0.7"),
    
    // Context
    contextTags: jsonb("context_tags").$type<string[]>(), // ["labor_rights", "grievance", etc.]
    relatedEntityType: text("related_entity_type"), // claim, member, cba, etc.
    relatedEntityId: text("related_entity_id"),
    
    // Statistics
    messageCount: integer("message_count").notNull().default(0),
    lastMessageAt: timestamp("last_message_at"),
    
    // Feedback
    helpful: boolean("helpful"),
    feedbackComment: text("feedback_comment"),
    
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userIdIdx: index("chat_sessions_user_id_idx").on(table.userId),
    organizationIdIdx: index("chat_sessions_organization_id_idx").on(
      table.organizationId
    ),
    statusIdx: index("chat_sessions_status_idx").on(table.status),
    createdAtIdx: index("chat_sessions_created_at_idx").on(table.createdAt),
  })
);

/**
 * Chat Messages
 * Individual messages within chat sessions
 */
export const chatMessages = pgTable(
  "chat_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => chatSessions.id, { onDelete: "cascade" }),
    
    // Message content
    role: messageRoleEnum("role").notNull(),
    content: text("content").notNull(),
    
    // AI response metadata
    modelUsed: text("model_used"),
    tokensUsed: integer("tokens_used"),
    responseTimeMs: integer("response_time_ms"),
    
    // RAG context
    retrievedDocuments: jsonb("retrieved_documents").$type<
      Array<{
        documentId: string;
        title: string;
        relevanceScore: number;
        excerpt: string;
      }>
    >(),
    
    // Citations
    citations: jsonb("citations").$type<
      Array<{
        text: string;
        source: string;
        url?: string;
      }>
    >(),
    
    // Function calling
    functionCalls: jsonb("function_calls").$type<
      Array<{
        name: string;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        arguments: any;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        result: any;
      }>
    >(),
    
    // Feedback
    helpful: boolean("helpful"),
    feedbackReason: text("feedback_reason"),
    
    // Metadata
    metadata: jsonb("metadata").$type<{
      confidence?: number;
      alternativeResponses?: string[];
      flags?: string[];
    }>(),
    
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    sessionIdIdx: index("chat_messages_session_id_idx").on(table.sessionId),
    roleIdx: index("chat_messages_role_idx").on(table.role),
    createdAtIdx: index("chat_messages_created_at_idx").on(table.createdAt),
  })
);

/**
 * Knowledge Base
 * Documents and content for RAG (Retrieval-Augmented Generation)
 */
export const knowledgeBase = pgTable(
  "knowledge_base",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    
    // Document details
    title: text("title").notNull(),
    documentType: knowledgeDocumentTypeEnum("document_type").notNull(),
    content: text("content").notNull(),
    summary: text("summary"),
    
    // Source
    sourceType: text("source_type").notNull(), // manual, cba, policy, law, etc.
    sourceId: text("source_id"), // Reference to original document
    sourceUrl: text("source_url"),
    
    // Embeddings for semantic search. The vector itself (knowledge_base.embedding, vector(1536)) is NOT declared here: pgvector is optional, platform 0063 creates the
    // column only on a server that offers the extension, and a declared column is part of every `select()` and `returning()`, so every read of this table would
    // fail wherever the extension is absent. The vector is written and read through lib/ai/knowledge-base-embeddings.ts, which asks first.
    embeddingModel: text("embedding_model").default("text-embedding-ada-002"),
    // Version of the embedding model used to produce the vector above.
    // When the embedding model changes, this field drives selective re-indexing.
    // All vectors produced by a different model version are semantically incompatible.
    embeddingModelVersion: text("embedding_model_version").default("text-embedding-ada-002@1"),

    // Metadata
    tags: jsonb("tags").$type<string[]>(),
    keywords: jsonb("keywords").$type<string[]>(),
    language: text("language").notNull().default("en"),

    // Document currency — critical for CBA-backed knowledge.
    // Queries SHOULD filter `expiryDate > now() OR expiryDate IS NULL`.
    // Admin tooling warns when a document is within 30 days of expiry.
    effectiveDate: timestamp("effective_date"),
    expiryDate: timestamp("expiry_date"),
    
    // Version control
    version: integer("version").notNull().default(1),
    previousVersionId: uuid("previous_version_id"),
    
    // Access control
    isPublic: boolean("is_public").notNull().default(false),
    allowedOrganizations: jsonb("allowed_organizations").$type<string[]>(),
    
    // Usage statistics
    viewCount: integer("view_count").notNull().default(0),
    citationCount: integer("citation_count").notNull().default(0),
    lastUsedAt: timestamp("last_used_at"),
    
    // Status
    isActive: boolean("is_active").notNull().default(true),

    // Source governance (SRC-03): a source is retrievable only with its licence, approved purpose and attribution, and
    // never once revoked. Absent values are not presumed: an unlicensed or unattributed source is excluded.
    licence: text("licence"),
    approvedPurpose: text("approved_purpose"),
    attribution: text("attribution"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: text("revoked_by"),
    revocationReason: text("revocation_reason"),
    
    createdBy: text("created_by")
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    organizationIdIdx: index("knowledge_base_organization_id_idx").on(
      table.organizationId
    ),
    documentTypeIdx: index("knowledge_base_document_type_idx").on(
      table.documentType
    ),
    isActiveIdx: index("knowledge_base_is_active_idx").on(table.isActive),
  })
);

/**
 * AI Safety Filters
 * Content moderation and safety checks
 */
export const aiSafetyFilters = pgTable(
  "ai_safety_filters",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    
    // Input/output
    input: text("input").notNull(),
    output: text("output"),
    
    // Detection
    flagged: boolean("flagged").notNull().default(false),
    flaggedCategories: jsonb("flagged_categories").$type<string[]>(),
    confidenceScores: jsonb("confidence_scores").$type<
      Record<string, number>
    >(),
    
    // Action taken
    action: text("action").notNull(), // allow, warn, block
    reason: text("reason"),
    
    // Context
    sessionId: uuid("session_id").references(() => chatSessions.id),
    messageId: uuid("message_id").references(() => chatMessages.id),
    
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    flaggedIdx: index("ai_safety_filters_flagged_idx").on(table.flagged),
    actionIdx: index("ai_safety_filters_action_idx").on(table.action),
  })
);

/**
 * Phase 1: AI Cost Tracking & Rate Limiting
 * LLM Excellence Implementation
 */

// AI usage metrics - tracks all LLM API calls
export const aiUsageMetrics = pgTable(
  "ai_usage_metrics",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(), // 'openai' | 'anthropic' | 'google' | 'azure'
    model: text("model").notNull(),
    operation: text("operation").notNull(), // 'completion' | 'embedding' | 'moderation'
    tokensInput: integer("tokens_input").notNull().default(0),
    tokensOutput: integer("tokens_output").notNull().default(0),
    tokensTotal: integer("tokens_total").notNull().default(0),
    estimatedCost: decimal("estimated_cost", { precision: 10, scale: 6 }).notNull().default("0"),
    requestId: text("request_id"),
    userId: text("user_id"),
    sessionId: uuid("session_id"),
    latencyMs: integer("latency_ms"),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    metadata: jsonb("metadata").$type<Record<string, any>>().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    orgTimeIdx: index("idx_usage_org_time").on(table.organizationId, table.createdAt),
    providerTimeIdx: index("idx_usage_provider_time").on(table.provider, table.createdAt),
    modelIdx: index("idx_usage_model").on(table.model),
    userIdx: index("idx_usage_user").on(table.userId),
  })
);

// AI budgets - monthly budget allocations and spend tracking
export const aiBudgets = pgTable(
  "ai_budgets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    monthlyLimitUsd: decimal("monthly_limit_usd", { precision: 10, scale: 2 }).notNull(),
    currentSpendUsd: decimal("current_spend_usd", { precision: 10, scale: 2 }).default("0"),
    alertThreshold: decimal("alert_threshold", { precision: 3, scale: 2 }).default("0.80"),
    hardLimit: boolean("hard_limit").default(true),
    billingPeriodStart: date("billing_period_start").notNull(),
    billingPeriodEnd: date("billing_period_end").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    orgPeriodIdx: index("idx_budgets_org_period").on(table.organizationId, table.billingPeriodEnd),
  })
);

// Type exports
export type ChatSession = typeof chatSessions.$inferSelect;
export type NewChatSession = typeof chatSessions.$inferInsert;
export type ChatMessage = typeof chatMessages.$inferSelect;
export type NewChatMessage = typeof chatMessages.$inferInsert;
export type KnowledgeBase = typeof knowledgeBase.$inferSelect;
export type NewKnowledgeBase = typeof knowledgeBase.$inferInsert;
export type AISafetyFilter = typeof aiSafetyFilters.$inferSelect;
export type AIUsageMetric = typeof aiUsageMetrics.$inferSelect;
export type NewAIUsageMetric = typeof aiUsageMetrics.$inferInsert;
export type AIBudget = typeof aiBudgets.$inferSelect;
export type NewAIBudget = typeof aiBudgets.$inferInsert;

