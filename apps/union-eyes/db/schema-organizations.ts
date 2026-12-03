// =====================================================
// Drizzle ORM Schema: Hierarchical Organizations
// Phase 5A: CLC Multi-Tenancy Support
// =====================================================

import { pgTable, uuid, text, timestamp, integer, jsonb, boolean, date, pgEnum, index, uniqueIndex, type AnyPgColumn, varchar, numeric, check } from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';

// =====================================================
// ENUMS
// =====================================================

export const organizationTypeEnum = pgEnum('organization_type', [
  'platform',
  'congress',
  'federation',
  'union',
  'local',
  'region',
  'district',
]);

export const caJurisdictionEnum = pgEnum('ca_jurisdiction', [
  'federal',
  'AB',
  'BC',
  'MB',
  'NB',
  'NL',
  'NS',
  'NT',
  'NU',
  'ON',
  'PE',
  'QC',
  'SK',
  'YT',
]);

export const labourSectorEnum = pgEnum('labour_sector', [
  'healthcare',
  'education',
  'public_service',
  'trades',
  'manufacturing',
  'transportation',
  'retail',
  'hospitality',
  'technology',
  'construction',
  'utilities',
  'telecommunications',
  'financial_services',
  'agriculture',
  'arts_culture',
  'other',
]);

export const organizationStatusEnum = pgEnum('organization_status', [
  'active',
  'inactive',
  'suspended',
  'archived',
]);

// =====================================================
// ORGANIZATIONS TABLE
// =====================================================

export const organizations = pgTable(
  'organizations',
  {
    // The physical table is Django-managed and carries no database defaults, so every NOT NULL default is also supplied by the ORM
    // (a Drizzle .default() is DDL only: an insert that omits the column sends DEFAULT, which the physical table cannot resolve).
    id: uuid('id').defaultRandom().$defaultFn(() => crypto.randomUUID()).primaryKey(),

    // Basic Information
    name: text('name').notNull(),
    slug: text('slug').notNull().unique(),
    displayName: text('display_name'),
    shortName: text('short_name'),
    description: text('description'),

    // Hierarchy
    organizationType: organizationTypeEnum('organization_type').notNull(),
    parentId: uuid('parent_id').references((): AnyPgColumn => organizations.id, { onDelete: 'restrict' }),
    hierarchyPath: text('hierarchy_path').array().notNull(),
    hierarchyLevel: integer('hierarchy_level').notNull().default(0).$defaultFn(() => 0),

    // Jurisdiction & Sectors
    // jurisdiction: caJurisdictionEnum('jurisdiction'), // Commented out - column does not exist in database
    provinceTerritory: text('province_territory'),
    sectors: labourSectorEnum('sectors').array().default([]).$defaultFn(() => []),

    // Contact & Metadata
    email: text('email'),
    phone: text('phone'),
    website: text('website'),
    address: jsonb('address').$type<{
      street?: string;
      unit?: string;
      city?: string;
      province?: string;
      postal_code?: string;
      country?: string;
    }>(),

    // CLC Affiliation
    clcAffiliated: boolean('clc_affiliated').default(false).$defaultFn(() => false),
    affiliationDate: date('affiliation_date'),
    charterNumber: text('charter_number'),

    // CLC Financial Settings (stored in settings JSONB, but commonly accessed)
    // Note: Per-capita rates are tracked per remittance period in per_capita_remittances table
    // Default values can be stored in settings: { perCapitaRate: 1.00, remittanceDay: 15 }
    // These are organization-level defaults that feed into per-capita calculations

    // Membership Counts (cached)
    memberCount: integer('member_count').default(0).$defaultFn(() => 0),
    activeMemberCount: integer('active_member_count').default(0).$defaultFn(() => 0),
    lastMemberCountUpdate: timestamp('last_member_count_update', { withTimezone: true }),

    // Billing & Settings
    subscriptionTier: text('subscription_tier'),
    billingContactId: uuid('billing_contact_id'),
    // Settings JSONB stores flexible configuration:
    // {
    //   perCapitaRate?: number;        // Default per-capita rate for remittances
    //   remittanceDay?: number;        // Day of month for remittances (1-31)
    //   fiscalYearEnd?: string;        // e.g., "March 31"
    //   customFields?: Record<string, unknown>;
    // }
    settings: jsonb('settings').$type<Record<string, unknown>>().default({}).$defaultFn(() => ({})),
    featuresEnabled: text('features_enabled').array().default([]).$defaultFn(() => []),

    // Status & Audit
    status: text('status').default('active').$defaultFn(() => 'active'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().$defaultFn(() => new Date()),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().$defaultFn(() => new Date()),
    createdBy: text('created_by'),

    // Legacy & Migration
    legacyOrgId: uuid('legacy_tenant_id'),
    
    // CLC Financial Fields
    clcAffiliateCode: varchar('clc_affiliate_code', { length: 20 }),
    perCapitaRate: numeric('per_capita_rate', { precision: 10, scale: 2 }),
    remittanceDay: integer('remittance_day').default(15).$defaultFn(() => 15),
    lastRemittanceDate: timestamp('last_remittance_date', { withTimezone: true }),
    fiscalYearEnd: date('fiscal_year_end').default('2024-12-31'),
  },
  (table) => ({
    parentIdx: index('idx_organizations_parent').on(table.parentId),
    typeIdx: index('idx_organizations_type').on(table.organizationType),
    slugIdx: index('idx_organizations_slug').on(table.slug),
    hierarchyLevelIdx: index('idx_organizations_hierarchy_level').on(table.hierarchyLevel),
    statusIdx: index('idx_organizations_status').on(table.status),
    clcAffiliatedIdx: index('idx_organizations_clc_affiliated').on(table.clcAffiliated),
    // jurisdictionIdx: index('idx_organizations_jurisdiction').on(table.jurisdiction), // Commented out - column does not exist
    legacyOrgIdx: index('idx_organizations_legacy_tenant').on(table.legacyOrgId),
  })
);

// =====================================================
// ORGANIZATION RELATIONSHIPS TABLE
// =====================================================

export const organizationRelationshipTypeEnum = pgEnum('organization_relationship_type', [
  'affiliate',
  'federation',
  'local',
  'chapter',
  'region',
  'district',
  'joint_council',
  'merged_from',
  'split_from',
]);

export const organizationRelationships = pgTable(
  'organization_relationships',
  {
    id: uuid('id').defaultRandom().primaryKey(),

    // Relationship Parties
    parentOrgId: uuid('parent_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    childOrgId: uuid('child_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    // Relationship Type
    relationshipType: organizationRelationshipTypeEnum('relationship_type').notNull(),

    // Temporal Tracking
    effectiveDate: date('effective_date').notNull().defaultNow(),
    endDate: date('end_date'),

    // Relationship Details
    notes: text('notes'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}),

    // Audit
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    createdBy: text('created_by'),
  },
  (table) => ({
    parentIdx: index('idx_org_relationships_parent').on(table.parentOrgId),
    childIdx: index('idx_org_relationships_child').on(table.childOrgId),
    typeIdx: index('idx_org_relationships_type').on(table.relationshipType),
    uniqueRelationship: uniqueIndex('unique_org_relationship').on(
      table.parentOrgId,
      table.childOrgId,
      table.relationshipType,
      table.effectiveDate
    ),
  })
);

// =====================================================
// RELATIONS
// =====================================================

export const organizationsRelations = relations(organizations, ({ one, many }) => ({
  // Parent organization
  parent: one(organizations, {
    fields: [organizations.parentId],
    references: [organizations.id],
    relationName: 'organization_hierarchy',
  }),

  // Child organizations
  children: many(organizations, {
    relationName: 'organization_hierarchy',
  }),

  // Relationships as parent
  childRelationships: many(organizationRelationships, {
    relationName: 'parent_org_relationships',
  }),

  // Relationships as child
  parentRelationships: many(organizationRelationships, {
    relationName: 'child_org_relationships',
  }),

  // Members
  members: many(organizationMembers),
}));

export const organizationRelationshipsRelations = relations(
  organizationRelationships,
  ({ one }) => ({
    parentOrg: one(organizations, {
      fields: [organizationRelationships.parentOrgId],
      references: [organizations.id],
      relationName: 'parent_org_relationships',
    }),
    childOrg: one(organizations, {
      fields: [organizationRelationships.childOrgId],
      references: [organizations.id],
      relationName: 'child_org_relationships',
    }),
  })
);

// =====================================================
// ORGANIZATION MEMBERS (UPDATED)
// =====================================================

export const organizationMembers = pgTable(
  'organization_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: text('user_id').notNull(),

    // Django OrganizationMembers.organization is a UUID foreign key to
    // organizations.id. Migration 0002_true_selene.sql already casts this
    // column to uuid and adds that foreign key. The organization slug stays
    // on organizations.slug and is not stored here.
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    // Required fields in actual database
    name: text('name').notNull(),
    email: text('email').notNull(),
    phone: text('phone'),
    
    role: text('role').notNull(),
    status: text('status').notNull().default('active'),
    isPrimary: boolean('is_primary').default(false).$defaultFn(() => false),
    
    // Additional fields
    department: text('department'),
    location: text('location'),
    position: text('position'),
    hireDate: timestamp('hire_date', { withTimezone: true }),
    membershipNumber: text('membership_number'),
    // The member's stable identifier in an external system of record (platform 0089): whole or absent (a CHECK), one membership per
    // (organization, source, external id) (a partial unique index, also the concurrency guard for imports). Never matched on a name or an email.
    externalMemberSource: varchar('external_member_source', { length: 100 }),
    externalMemberId: varchar('external_member_id', { length: 255 }),
    seniority: integer('seniority'),
    unionJoinDate: timestamp('union_join_date', { withTimezone: true }),
    metadata: jsonb('metadata').$type<Record<string, unknown> | null>(),
    // Durable provenance for generated pilot members. Analytics excludes these
    // rows rather than inferring demo data from names, emails, or identifiers.
    demoSeedId: uuid('demo_seed_id'),

    // Member category & per-capita exemptions (mirrors QA baseline + Phase 5A
    // production schema). The `member_category` enum is created in
    // tooling/sql/union-eyes-qa-baseline.sql.
    memberCategory: text('member_category'),
    // The canonical column is NOT NULL without a database default; the ORM supplies the value.
    exemptFromPerCapita: boolean('exempt_from_per_capita').$defaultFn(() => false),
    exemptionReason: text('exemption_reason'),
    exemptionApprovedBy: varchar('exemption_approved_by', { length: 255 }),

    // Timestamps. The canonical created_at, updated_at and is_primary columns are NOT NULL without a database default (Django
    // sets them in Python), so an ORM insert that leaves them out fails natively; the ORM supplies the value.
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow().$defaultFn(() => new Date()),
    joinedAt: timestamp('joined_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().$defaultFn(() => new Date()),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => ({
    orgIdIdx: index('idx_organization_members_org_id').on(table.organizationId),
    userIdIdx: index('idx_organization_members_user_id').on(table.userId),
    demoSeedIdx: index('idx_organization_members_demo_seed').on(table.organizationId, table.demoSeedId).where(sql`${table.demoSeedId} IS NOT NULL`),
    externalIdentity: uniqueIndex('ux_organization_members_external_identity')
      .on(table.organizationId, table.externalMemberSource, table.externalMemberId)
      .where(sql`${table.externalMemberId} IS NOT NULL`),
    externalIdentityWhole: check('organization_members_external_identity_whole', sql`
      (${table.externalMemberId} IS NULL AND ${table.externalMemberSource} IS NULL)
      OR (${table.externalMemberId} IS NOT NULL AND (btrim(${table.externalMemberId}) <> '')
        AND ${table.externalMemberSource} IS NOT NULL AND (btrim(${table.externalMemberSource}) <> ''))
    `),
    uniqueMembership: uniqueIndex('unique_org_membership').on(
      table.organizationId,
      table.userId
    ),
  })
);

export const organizationMembersRelations = relations(organizationMembers, ({ one }) => ({
  organization: one(organizations, {
    fields: [organizationMembers.organizationId],
    references: [organizations.id],
  }),
}));

// =====================================================
// UPDATED TABLES (Add organization_id column)
// =====================================================

// These are partial schemas showing the new organization_id column
// Full schemas exist elsewhere, this just documents the migration
// 
// NOTE: Legacy org ID fields (mapped to DB tenant_id columns) are kept for backward compatibility.
// They should be removed in a future major version once all systems are updated.
// Current status (2024): Migration to organization_id complete, legacy fields deprecated.

export const claimsOrganizationMigration = {
  // Add to existing claims table
  organizationId: uuid('organization_id').references(() => organizations.id),
  // Keep legacy tenant_id column for backward compatibility
  legacyOrgId: uuid('tenant_id'),
};

export const membersOrganizationMigration = {
  organizationId: uuid('organization_id').references(() => organizations.id),
  legacyOrgId: uuid('tenant_id'),
};

export const strikeFundsOrganizationMigration = {
  organizationId: uuid('organization_id').references(() => organizations.id),
  legacyOrgId: uuid('tenant_id'),
};

export const duesPaymentsOrganizationMigration = {
  organizationId: uuid('organization_id').references(() => organizations.id),
  legacyOrgId: uuid('tenant_id'),
};

export const deadlinesOrganizationMigration = {
  organizationId: uuid('organization_id').references(() => organizations.id),
  legacyOrgId: uuid('tenant_id'),
};

export const documentsOrganizationMigration = {
  organizationId: uuid('organization_id').references(() => organizations.id),
  legacyOrgId: uuid('tenant_id'),
};

// =====================================================
// ORGANIZATION CONFIGURATIONS TABLE
// Per-org key/value settings grouped by category
// =====================================================

export const orgConfigurations = pgTable(
  'org_configurations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    category: text('category').notNull(),
    key: text('key').notNull(),
    value: jsonb('value'),
    description: text('description'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
    updatedBy: text('updated_by'),
  },
  (table) => ({
    orgCategoryKeyIdx: uniqueIndex('idx_org_configurations_org_cat_key').on(
      table.organizationId,
      table.category,
      table.key,
    ),
    orgIdx: index('idx_org_configurations_org').on(table.organizationId),
  }),
);

export const orgConfigurationsRelations = relations(orgConfigurations, ({ one }) => ({
  organization: one(organizations, {
    fields: [orgConfigurations.organizationId],
    references: [organizations.id],
  }),
}));

// org_usage is not declared here. The physical relation stays. Django does not
// define it. The unwired admin-actions module no longer returns a storage figure.
// Do not DROP the relation from this file.

// =====================================================
// TYPE EXPORTS
// =====================================================

export type Organization = typeof organizations.$inferSelect;
export type NewOrganization = typeof organizations.$inferInsert;
export type OrganizationRelationship = typeof organizationRelationships.$inferSelect;
export type NewOrganizationRelationship = typeof organizationRelationships.$inferInsert;
export type OrganizationMember = typeof organizationMembers.$inferSelect;
export type NewOrganizationMember = typeof organizationMembers.$inferInsert;
export type OrgConfiguration = typeof orgConfigurations.$inferSelect;
export type NewOrgConfiguration = typeof orgConfigurations.$inferInsert;

// =====================================================
// HELPER TYPE GUARDS
// =====================================================

export function isCLCRootOrg(org: Organization): boolean {
  return org.organizationType === 'congress' && org.parentId === null;
}

export function isNationalUnion(org: Organization): boolean {
  return org.organizationType === 'union' && org.hierarchyLevel === 1;
}

export function isLocalUnion(org: Organization): boolean {
  return org.organizationType === 'local';
}

export function isFederation(org: Organization): boolean {
  return org.organizationType === 'federation';
}
