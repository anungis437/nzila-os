/**
 * SSO and SCIM Schema
 * 
 * Enterprise identity management with SAML/OIDC SSO and SCIM 2.0 provisioning
 */

import { pgTable, uuid, varchar, text, timestamp, jsonb, boolean, integer, uniqueIndex, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { organizations } from "../schema-organizations";

/**
 * SSO Providers Table
 * SAML and OIDC identity provider configurations
 */
export const ssoProviders = pgTable("sso_providers", {
  id: uuid("id").primaryKey().defaultRandom(),
  
  // Organization
  organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  
  // Provider info
  name: varchar("name", { length: 255 }).notNull(),
  providerType: varchar("provider_type", { length: 50 }).notNull(), // 'saml' | 'oidc'
  
  // SAML configuration
  samlEntityId: varchar("saml_entity_id", { length: 500 }),
  samlSsoUrl: varchar("saml_sso_url", { length: 500 }),
  samlSloUrl: varchar("saml_slo_url", { length: 500 }), // Single Logout URL
  samlCertificate: text("saml_certificate"), // X.509 certificate
  samlSigningAlgorithm: varchar("saml_signing_algorithm", { length: 50 }).default('sha256'),
  samlNameIdFormat: varchar("saml_name_id_format", { length: 200 }).default('urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress'),
  
  // OIDC configuration
  oidcIssuer: varchar("oidc_issuer", { length: 500 }),
  oidcClientId: varchar("oidc_client_id", { length: 255 }),
  oidcClientSecret: text("oidc_client_secret"), // Encrypted
  oidcAuthorizationEndpoint: varchar("oidc_authorization_endpoint", { length: 500 }),
  oidcTokenEndpoint: varchar("oidc_token_endpoint", { length: 500 }),
  oidcUserinfoEndpoint: varchar("oidc_userinfo_endpoint", { length: 500 }),
  oidcJwksUri: varchar("oidc_jwks_uri", { length: 500 }),
  oidcScopes: text("oidc_scopes").array().default(sql`ARRAY['openid', 'profile', 'email']`),
  
  // Attribute mapping
  attributeMapping: jsonb("attribute_mapping").notNull(), 
  // { email: 'email', firstName: 'given_name', lastName: 'family_name', role: 'role' }
  
  // Role mapping from IdP
  roleMapping: jsonb("role_mapping"), 
  // { 'IdP-Admin': 'admin', 'IdP-Member': 'member' }
  
  // Settings
  autoProvision: boolean("auto_provision").notNull().default(false), // Auto-create users on first login
  justInTimeProvisioning: boolean("just_in_time_provisioning").notNull().default(false),
  requireGroups: text("require_groups").array(), // Required IdP groups
  
  // Status
  enabled: boolean("enabled").notNull().default(false),
  activeVersion: integer("active_version").notNull().default(0),
  approvedBy: varchar("approved_by", { length: 255 }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  approvalReference: varchar("approval_reference", { length: 255 }),
  
  // Metadata
  metadata: jsonb("metadata").default(sql`'{}'::jsonb`),
  
  // Audit trail
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  createdBy: varchar("created_by", { length: 255 }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  updatedBy: varchar("updated_by", { length: 255 }),
}, (table) => [
  uniqueIndex("sso_providers_org_saml_entity_idx").on(table.organizationId, table.samlEntityId).where(sql`${table.samlEntityId} IS NOT NULL`),
  uniqueIndex("sso_providers_org_oidc_issuer_client_idx").on(table.organizationId, table.oidcIssuer, table.oidcClientId).where(sql`${table.oidcIssuer} IS NOT NULL`),
  // Platform 0048: a provider is exactly one of the two protocols the routes implement.
  check('sso_providers_provider_type_check', sql`${table.providerType} IN ('saml', 'oidc')`),
]);

export const ssoProviderVersions = pgTable("sso_provider_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull(),
  providerId: uuid("provider_id").notNull().references(() => ssoProviders.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  configuration: jsonb("configuration").notNull(),
  createdBy: varchar("created_by", { length: 255 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [uniqueIndex("sso_provider_versions_provider_version_uniq").on(table.providerId, table.version)]);

export const ssoOidcAttempts = pgTable("sso_oidc_attempts", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull(),
  providerId: uuid("provider_id").notNull().references(() => ssoProviders.id, { onDelete: "cascade" }),
  providerVersion: integer("provider_version").notNull(),
  stateHash: varchar("state_hash", { length: 64 }).notNull().unique(),
  nonceHash: varchar("nonce_hash", { length: 64 }).notNull(),
  encryptedNonce: text("encrypted_nonce").notNull(),
  encryptedCodeVerifier: text("encrypted_code_verifier").notNull(),
  returnPath: varchar("return_path", { length: 500 }).notNull().default('/dashboard'),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * SCIM Configuration Table
 * SCIM 2.0 provisioning settings per organization
 */
export const scimConfigurations = pgTable("scim_configurations", {
  id: uuid("id").primaryKey().defaultRandom(),
  
  // Organization
  organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  
  // SCIM endpoint
  baseUrl: varchar("base_url", { length: 500 }).notNull(), // https://union-eyes.com/scim/v2/{orgId}
  
  // Authentication
  // No bearer_token column (platform 0048): the token is shown once at issue or rotation; only its SHA-256 is kept.
  tokenHash: varchar("token_hash", { length: 64 }),
  tokenCreatedAt: timestamp("token_created_at", { withTimezone: true }).defaultNow(),
  tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
  tokenLastUsedAt: timestamp("token_last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  
  // Settings
  enabled: boolean("enabled").notNull().default(false),
  syncUsers: boolean("sync_users").notNull().default(true),
  syncGroups: boolean("sync_groups").notNull().default(true),
  deprovisionAction: varchar("deprovision_action", { length: 50 }).notNull().default('suspend'), 
  // 'suspend' | 'delete' | 'archive'
  
  // Filtering
  userFilter: jsonb("user_filter"), // SCIM filter for users to sync
  groupFilter: jsonb("group_filter"), // SCIM filter for groups to sync
  
  // Mappings
  userAttributeMapping: jsonb("user_attribute_mapping").notNull(),
  groupAttributeMapping: jsonb("group_attribute_mapping"),
  
  // Stats
  lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
  usersSynced: integer("users_synced").notNull().default(0),
  groupsSynced: integer("groups_synced").notNull().default(0),
  
  // Audit trail
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  createdBy: varchar("created_by", { length: 255 }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  
  // Metadata
  metadata: jsonb("metadata").default(sql`'{}'::jsonb`),
}, (table) => [
  check('scim_configurations_deprovision_check', sql`${table.deprovisionAction} IN ('suspend', 'delete', 'archive')`),
  // Platform 0048: only a SHA-256 of the bearer token is held; a presented token resolves to at most one configuration,
  // and an organization has one SCIM configuration.
  check('scim_configurations_token_hash_check', sql`${table.tokenHash} IS NULL OR ${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
  uniqueIndex('scim_configurations_token_hash_uq').on(table.tokenHash).where(sql`${table.tokenHash} IS NOT NULL`),
  uniqueIndex('scim_configurations_organization_uq').on(table.organizationId),
]);

/**
 * SSO Sessions Table
 * Active SSO sessions for audit and management
 */
export const ssoSessions = pgTable("sso_sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  
  // Provider and user
  providerId: uuid("provider_id").notNull().references(() => ssoProviders.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull(),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  
  // Session details
  sessionId: varchar("session_id", { length: 255 }).notNull().unique(),
  nameId: varchar("name_id", { length: 255 }), // SAML NameID
  sessionIndex: varchar("session_index", { length: 255 }), // SAML SessionIndex
  
  // Authentication context
  idpSessionId: varchar("idp_session_id", { length: 255 }),
  authMethod: varchar("auth_method", { length: 50 }), // 'saml' | 'oidc'
  authLevel: varchar("auth_level", { length: 50 }), // 'mfa' | 'password' | 'certificate'
  
  // IP and device
  ipAddress: varchar("ip_address", { length: 50 }),
  userAgent: text("user_agent"),
  deviceFingerprint: varchar("device_fingerprint", { length: 255 }),
  
  // Timing
  authenticatedAt: timestamp("authenticated_at", { withTimezone: true }).defaultNow(),
  lastAccessAt: timestamp("last_access_at", { withTimezone: true }).defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  terminatedAt: timestamp("terminated_at", { withTimezone: true }),
  
  // Status
  status: varchar("status", { length: 50 }).default('active'), // 'active' | 'expired' | 'terminated'
  
  // Audit trail
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  
  // Metadata
  metadata: jsonb("metadata").default(sql`'{}'::jsonb`),
});

/**
 * SCIM Events Log
 * Audit log for SCIM provisioning operations
 */
export const scimEventsLog = pgTable("scim_events_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  
  // Configuration
  configId: uuid("config_id").notNull().references(() => scimConfigurations.id, { onDelete: "cascade" }),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  
  // Event details
  eventType: varchar("event_type", { length: 50 }).notNull(), 
  // 'user.created' | 'user.updated' | 'user.deleted' | 'group.created' | 'group.updated' | 'group.deleted'
  
  resourceType: varchar("resource_type", { length: 50 }).notNull(), // 'User' | 'Group'
  resourceId: varchar("resource_id", { length: 255 }),
  
  // Operation
  operation: varchar("operation", { length: 50 }).notNull(), // 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'GET'
  requestPath: varchar("request_path", { length: 500 }),
  
  // Data
  requestBody: jsonb("request_body"),
  responseBody: jsonb("response_body"),
  
  // Status
  status: varchar("status", { length: 50 }).notNull(), // 'success' | 'error' | 'warning'
  statusCode: integer("status_code"),
  errorMessage: text("error_message"),
  
  // Timing
  processingTimeMs: integer("processing_time_ms"),
  
  // IP and auth
  ipAddress: varchar("ip_address", { length: 50 }),
  authenticatedAs: varchar("authenticated_as", { length: 255 }),
  
  // Audit trail
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  
  // Metadata
  metadata: jsonb("metadata").default(sql`'{}'::jsonb`),
});

/**
 * SCIM Provisioned Users (platform 0059, closed to the system role by cache 0051)
 * The directory of people an identity provider provisioned. They are not roster rows: pending, never active, and not linked to an account.
 * A live person is unique per organization by lower-cased userName and by externalId; a deprovision is a state change, never a removal.
 */
export const scimProvisionedUsers = pgTable("scim_provisioned_users", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  configId: uuid("config_id").notNull().references(() => scimConfigurations.id),
  userName: varchar("user_name", { length: 320 }).notNull(),
  userNameKey: varchar("user_name_key", { length: 320 }).notNull(),
  externalId: varchar("external_id", { length: 255 }),
  displayName: text("display_name"),
  email: varchar("email", { length: 320 }),
  // 'pending' | 'suspended' | 'inactive' | 'revoked'
  status: varchar("status", { length: 20 }).notNull().default("pending"),
  provisionedAt: timestamp("provisioned_at", { withTimezone: true }).notNull().defaultNow(),
  deprovisionedAt: timestamp("deprovisioned_at", { withTimezone: true }),
  // 'suspend' | 'archive' | 'delete'
  deprovisionedAction: varchar("deprovisioned_action", { length: 10 }),
  // 'scim' | 'organization'
  deprovisionedBy: varchar("deprovisioned_by", { length: 20 }),
  // 'patch' | 'put' | 'delete'
  deprovisionedVia: varchar("deprovisioned_via", { length: 10 }),
  reactivatedAt: timestamp("reactivated_at", { withTimezone: true }),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  userNameUq: uniqueIndex("scim_provisioned_users_user_name_uq").on(table.organizationId, table.userNameKey).where(sql`${table.deletedAt} IS NULL`),
  externalIdUq: uniqueIndex("scim_provisioned_users_external_id_uq").on(table.organizationId, table.externalId).where(sql`${table.deletedAt} IS NULL AND ${table.externalId} IS NOT NULL`),
  integrity0: check("scim_provisioned_users_user_name_check", sql`length(btrim(user_name)) BETWEEN 1 AND 320`),
  integrity1: check("scim_provisioned_users_key_check", sql`user_name_key = lower(user_name)`),
  integrity2: check("scim_provisioned_users_external_id_check", sql`external_id IS NULL OR length(btrim(external_id)) BETWEEN 1 AND 255`),
  integrity3: check("scim_provisioned_users_display_name_check", sql`display_name IS NULL OR length(display_name) <= 400`),
  integrity4: check("scim_provisioned_users_status_check", sql`status IN ('pending', 'suspended', 'inactive', 'revoked')`),
  integrity5: check("scim_provisioned_users_action_check", sql`deprovisioned_action IS NULL OR deprovisioned_action IN ('suspend', 'archive', 'delete')`),
  integrity6: check("scim_provisioned_users_by_check", sql`deprovisioned_by IS NULL OR deprovisioned_by IN ('scim', 'organization')`),
  integrity7: check("scim_provisioned_users_via_check", sql`deprovisioned_via IS NULL OR deprovisioned_via IN ('patch', 'put', 'delete')`),
  integrity8: check("scim_provisioned_users_deprovision_check", sql`(status = 'pending' AND deprovisioned_at IS NULL) OR (status <> 'pending' AND deprovisioned_at IS NOT NULL AND deprovisioned_by IS NOT NULL)`),
}));

/**
 * MFA Configuration Table
 * Multi-factor authentication settings
 */
export const mfaConfigurations = pgTable("mfa_configurations", {
  id: uuid("id").primaryKey().defaultRandom(),
  
  // User
  userId: uuid("user_id").notNull(),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  
  // MFA method
  methodType: varchar("method_type", { length: 50 }).notNull(), // 'totp' | 'sms' | 'email' | 'webauthn'
  
  // TOTP settings
  totpSecret: text("totp_secret"), // Encrypted
  totpBackupCodes: text("totp_backup_codes").array(),
  
  // WebAuthn settings
  webauthnCredentialId: text("webauthn_credential_id"),
  webauthnPublicKey: text("webauthn_public_key"),
  webauthnCounter: integer("webauthn_counter").default(0),
  
  // SMS/Email settings
  phoneNumber: varchar("phone_number", { length: 50 }),
  emailAddress: varchar("email_address", { length: 255 }),
  
  // Status
  enabled: boolean("enabled").default(true),
  verified: boolean("verified").default(false),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  
  // Device info (for WebAuthn)
  deviceName: varchar("device_name", { length: 255 }),
  deviceType: varchar("device_type", { length: 50 }),
  
  // Audit trail
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  
  // Metadata
  metadata: jsonb("metadata").default(sql`'{}'::jsonb`),
});

// Export types
export type SSOProvider = typeof ssoProviders.$inferSelect;
export type NewSSOProvider = typeof ssoProviders.$inferInsert;
export type SCIMConfiguration = typeof scimConfigurations.$inferSelect;
export type NewSCIMConfiguration = typeof scimConfigurations.$inferInsert;
export type SSOSession = typeof ssoSessions.$inferSelect;
export type NewSSOSession = typeof ssoSessions.$inferInsert;
export type SCIMEventLog = typeof scimEventsLog.$inferSelect;
export type NewSCIMEventLog = typeof scimEventsLog.$inferInsert;
export type MFAConfiguration = typeof mfaConfigurations.$inferSelect;
export type NewMFAConfiguration = typeof mfaConfigurations.$inferInsert;
