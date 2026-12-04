/**
 * Documents Schema
 * Database schema for general document management with folder support
 */
import { pgTable, text, integer, timestamp, uuid, boolean, jsonb, index, uniqueIndex, pgEnum, bigint, numeric, varchar, check } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { organizations } from '../schema-organizations';
import { claims } from './claims-schema';

export const documentPrivacyLabelEnum = pgEnum('document_privacy_label', [
  'public_internal',
  'team_confidential',
  'lro_confidential',
  'privileged',
  'case_restricted',
  'highly_sensitive',
]);

export const documentRecordStatusEnum = pgEnum('document_record_status', [
  'active',
  'archived',
  'deleted',
]);

export const documentLinkedEntityTypeEnum = pgEnum('document_linked_entity_type', [
  'case',
  'grievance',
  'member',
  'policy_library',
  'template_library',
  'collective_agreement',
  'other',
]);

export const documentGrantStatusEnum = pgEnum('document_grant_status', [
  'active',
  'revoked',
  'expired',
]);

// Document Folders Table
export const documentFolders = pgTable('document_folders', {
  id: uuid('id').defaultRandom().primaryKey(),
  organizationId: uuid('organization_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description'),
  parentFolderId: uuid('parent_folder_id'),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  deletedAt: timestamp('deleted_at'),
});

// Documents Table
export const documents = pgTable('documents', {
  id: uuid('id').defaultRandom().primaryKey(),
  organizationId: uuid('organization_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  orgId: uuid('org_id'),
  folderId: uuid('folder_id').references(() => documentFolders.id),
  
  // File information
  title: text('title'),
  category: text('category'),
  blobContainer: text('blob_container'),
  blobPath: text('blob_path'),
  contentType: text('content_type'),
  sizeBytes: bigint('size_bytes', { mode: 'number' }),
  sha256: text('sha256'),
  filename: text('filename'),
  name: text('name').notNull(),
  fileUrl: text('file_url').notNull(),
  fileSize: integer('file_size'),
  fileType: text('file_type').notNull(),
  documentType: text('document_type'),
  mimeType: text('mime_type'),
  
  // Metadata
  description: text('description'),
  tags: text('tags').array(),
  contentText: text('content_text'), // Extracted text content for search
  
  // Upload information
  uploadedBy: text('uploaded_by').notNull(),
  uploadedAt: timestamp('uploaded_at', { withTimezone: true }).defaultNow().notNull(),
  
  // Status and access
  privacyLabel: documentPrivacyLabelEnum('privacy_label').notNull().default('team_confidential'),
  containsPii: boolean('contains_pii').default(false).notNull(),
  containsMedicalSensitive: boolean('contains_medical_sensitive').default(false).notNull(),
  containsLegalPrivilege: boolean('contains_legal_privilege').default(false).notNull(),
  status: documentRecordStatusEnum('status').notNull().default('active'),
  memberPii: boolean('member_pii').default(false),
  medicalSensitive: boolean('medical_sensitive').default(false),
  disciplinarySensitive: boolean('disciplinary_sensitive').default(false),
  isConfidential: boolean('is_confidential').default(false),
  accessLevel: text('access_level').default('standard'),
  
  // Integrity verification
  checksum: text('checksum'), // SHA-256 hex digest of file content
  
  // Timestamps
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  
  // Additional metadata
  metadata: jsonb('metadata').default({}),

  // Import traceability (platform 0077): the source system and the document's id in it, when it was imported and the batch that imported it. A re-import finds the same
  // document again: one per organization, source system and external id. The case a document belongs to is its document_links row, not a column here.
  sourceSystem: varchar('source_system', { length: 100 }),
  externalDocumentId: varchar('external_document_id', { length: 255 }),
  importedAt: timestamp('imported_at', { withTimezone: true }),
  importBatchId: uuid('import_batch_id'),
}, (table) => [
  index('idx_documents_org').on(table.organizationId),
  index('idx_documents_folder').on(table.folderId),
  index('idx_documents_uploaded_by').on(table.uploadedBy),
  index('idx_documents_category').on(table.category),
  index('idx_documents_privacy_label').on(table.privacyLabel),
  index('idx_documents_status').on(table.status),
  index('idx_documents_document_type').on(table.documentType),
  index('idx_documents_created').on(table.createdAt),
  index('idx_documents_deleted_at').on(table.deletedAt),
  uniqueIndex('ux_documents_org_source_external_document').on(table.organizationId, table.sourceSystem, table.externalDocumentId).where(sql`external_document_id IS NOT NULL`),
  check('documents_org_id_mirrors_organization_id', sql`${table.orgId} IS NULL OR ${table.orgId} = ${table.organizationId}`),
  check('documents_external_document_names_source', sql`${table.externalDocumentId} IS NULL OR ${table.sourceSystem} IS NOT NULL`),
  index('idx_documents_import_batch_id').on(table.importBatchId).where(sql`import_batch_id IS NOT NULL`),
]);

export const documentVersions = pgTable('document_versions', {
  id: uuid('id').defaultRandom().primaryKey(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  documentId: uuid('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  versionNo: integer('version_no').notNull(),
  storageKey: text('storage_key').notNull(),
  contentHash: text('content_hash').notNull(),
  uploadedBy: text('uploaded_by').notNull(),
  uploadedAt: timestamp('uploaded_at', { withTimezone: true }).defaultNow().notNull(),
  metadata: jsonb('metadata').default({}),
}, (table) => [
  uniqueIndex('idx_document_versions_unique').on(table.documentId, table.versionNo),
  index('idx_document_versions_document').on(table.documentId),
  index('idx_document_versions_org').on(table.organizationId),
]);

export const documentLinks = pgTable('document_links', {
  id: uuid('id').defaultRandom().primaryKey(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  documentId: uuid('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  linkedEntityType: documentLinkedEntityTypeEnum('linked_entity_type').notNull(),
  linkedEntityId: uuid('linked_entity_id').notNull(),
  linkedBy: text('linked_by').notNull(),
  linkedAt: timestamp('linked_at', { withTimezone: true }).defaultNow().notNull(),
  metadata: jsonb('metadata').default({}),
}, (table) => [
  uniqueIndex('idx_document_links_unique').on(table.documentId, table.linkedEntityType, table.linkedEntityId),
  index('idx_document_links_document').on(table.documentId),
  index('idx_document_links_entity').on(table.linkedEntityType, table.linkedEntityId),
]);

export const documentAccessGrants = pgTable('document_access_grants', {
  id: uuid('id').defaultRandom().primaryKey(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  documentId: uuid('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull(),
  grantedBy: text('granted_by').notNull(),
  status: documentGrantStatusEnum('status').notNull().default('active'),
  canView: boolean('can_view').notNull().default(true),
  canDownload: boolean('can_download').notNull().default(false),
  canShare: boolean('can_share').notNull().default(false),
  // Explicit authority to process (extract text from) the document. A view or download grant never implies it.
  canProcessOcr: boolean('can_process_ocr').notNull().default(false),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index('idx_document_access_grants_document').on(table.documentId),
  index('idx_document_access_grants_user').on(table.userId),
  index('idx_document_access_grants_org').on(table.organizationId),
  index('idx_document_access_grants_status').on(table.status),
]);

// Case-Document Join Table — links documents to claims with FK enforcement
export const caseDocuments = pgTable('case_documents', {
  id: uuid('id').defaultRandom().primaryKey(),
  claimId: uuid('claim_id').notNull().references(() => claims.claimId, { onDelete: 'cascade' }),
  documentId: uuid('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id),
  linkedBy: text('linked_by').notNull(),
  linkedAt: timestamp('linked_at', { withTimezone: true }).defaultNow().notNull(),
  linkType: text('link_type').default('attachment'), // 'attachment' | 'evidence' | 'correspondence' | 'settlement'
  notes: text('notes'),
  isImmutable: boolean('is_immutable').default(false), // Once true, prevents DELETE/UPDATE
}, (table) => [
  uniqueIndex('idx_case_documents_unique').on(table.claimId, table.documentId),
  index('idx_case_documents_claim').on(table.claimId),
  index('idx_case_documents_document').on(table.documentId),
  index('idx_case_documents_org').on(table.organizationId),
]);

export type CaseDocument = typeof caseDocuments.$inferSelect;
export type NewCaseDocument = typeof caseDocuments.$inferInsert;

export type Document = typeof documents.$inferSelect;
export type NewDocument = typeof documents.$inferInsert;
export type DocumentFolder = typeof documentFolders.$inferSelect;
export type NewDocumentFolder = typeof documentFolders.$inferInsert;
export type DocumentVersion = typeof documentVersions.$inferSelect;
export type NewDocumentVersion = typeof documentVersions.$inferInsert;
export type DocumentLink = typeof documentLinks.$inferSelect;
export type NewDocumentLink = typeof documentLinks.$inferInsert;
export type DocumentAccessGrant = typeof documentAccessGrants.$inferSelect;
export type NewDocumentAccessGrant = typeof documentAccessGrants.$inferInsert;

export const documentIntakes = pgTable('document_intakes', {
  id: uuid('id').defaultRandom().primaryKey(),
  organizationId: uuid('organization_id').notNull(),
  principalUserId: text('principal_user_id').notNull(),
  operation: text('operation').notNull().$type<'create_document' | 'append_version'>(),
  targetDocumentId: uuid('target_document_id'),
  storageKey: text('storage_key').notNull(),
  originalFilename: text('original_filename').notNull(),
  mimeType: text('mime_type').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  contentHash: text('content_hash').notNull(),
  status: text('status').notNull().default('open').$type<'open' | 'accepted' | 'expired' | 'cancelled'>(),
  objectState: text('object_state').notNull().default('present').$type<'present' | 'attached' | 'deletion_pending' | 'deleted' | 'deletion_failed'>(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  acceptedDocumentId: uuid('accepted_document_id'),
  acceptedVersionId: uuid('accepted_version_id'),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  expiredAt: timestamp('expired_at', { withTimezone: true }),
  deletionAttempts: integer('deletion_attempts').notNull().default(0),
  deletionAttemptedAt: timestamp('deletion_attempted_at', { withTimezone: true }),
  deletionError: text('deletion_error'),
  // The one matter an intake was opened for (platform 0080): both or neither. An intake naming a matter is accepted only for that matter.
  matterType: text('matter_type'),
  matterId: uuid('matter_id'),
}, (table) => [
  check('document_intakes_operation_ck', sql`(${table.operation} IN ('create_document', 'append_version'))`),
  check('document_intakes_status_ck', sql`(${table.status} IN ('open', 'accepted', 'expired', 'cancelled'))`),
  check('document_intakes_object_state_ck', sql`(${table.objectState} IN ('present', 'attached', 'deletion_pending', 'deleted', 'deletion_failed'))`),
  check('document_intakes_size_ck', sql`(${table.sizeBytes} > 0 AND ${table.sizeBytes} <= 52428800)`),
  check('document_intakes_hash_ck', sql`(${table.contentHash} ~ '^[0-9a-f]{64}$')`),
  check('document_intakes_ttl_ck', sql`(${table.expiresAt} > ${table.createdAt} AND ${table.expiresAt} <= ${table.createdAt} + interval '1 day')`),
  check('document_intakes_target_ck', sql`((${table.operation} = 'append_version') = (${table.targetDocumentId} IS NOT NULL))`),
  check('document_intakes_key_ck', sql`(${table.storageKey} LIKE 'documents/' || ${table.organizationId}::text || '/intake/' || ${table.id}::text || '/%')`),
  check('document_intakes_open_ck', sql`(${table.status} <> 'open' OR (${table.objectState} = 'present' AND ${table.acceptedAt} IS NULL AND ${table.acceptedDocumentId} IS NULL AND ${table.acceptedVersionId} IS NULL AND ${table.cancelledAt} IS NULL AND ${table.expiredAt} IS NULL))`),
  check('document_intakes_accepted_ck', sql`(${table.status} <> 'accepted' OR (${table.objectState} = 'attached' AND ${table.acceptedAt} IS NOT NULL AND ${table.acceptedDocumentId} IS NOT NULL AND ${table.acceptedVersionId} IS NOT NULL AND ${table.cancelledAt} IS NULL AND ${table.expiredAt} IS NULL))`),
  check('document_intakes_cancelled_ck', sql`(${table.status} <> 'cancelled' OR (${table.cancelledAt} IS NOT NULL AND ${table.objectState} <> 'attached' AND ${table.acceptedAt} IS NULL AND ${table.acceptedVersionId} IS NULL))`),
  check('document_intakes_expired_ck', sql`(${table.status} <> 'expired' OR (${table.expiredAt} IS NOT NULL AND ${table.objectState} <> 'attached' AND ${table.acceptedAt} IS NULL AND ${table.acceptedVersionId} IS NULL))`),
  check('document_intakes_attached_ck', sql`(${table.objectState} <> 'attached' OR ${table.status} = 'accepted')`),
  check('document_intakes_matter_ck', sql`((${table.matterType} IS NULL) = (${table.matterId} IS NULL))`),
  check('document_intakes_member_submission_purpose_ck', sql`(${table.matterType} IS DISTINCT FROM 'primary_case_member_submission_v1' OR (${table.operation} = 'create_document' AND ${table.targetDocumentId} IS NULL AND ${table.matterId} IS NOT NULL))`),
  uniqueIndex('document_intakes_storage_key_uidx').on(table.storageKey),
  index('document_intakes_principal_idx').on(table.organizationId, table.principalUserId, table.status),
  uniqueIndex('document_intakes_accepted_version_uidx').on(table.acceptedVersionId).where(sql`${table.acceptedVersionId} IS NOT NULL`),
  index('document_intakes_reaper_idx').on(table.status, table.expiresAt).where(sql`${table.status} = 'open'`),
  index('document_intakes_object_idx').on(table.objectState).where(sql`${table.objectState} IN ('present', 'deletion_pending', 'deletion_failed')`),
]);

export type DocumentIntake = typeof documentIntakes.$inferSelect;

export const documentTranscriptRevisions = pgTable('document_transcript_revisions', {
  id: uuid('id').defaultRandom().primaryKey(),
  organizationId: uuid('organization_id').notNull(),
  documentId: uuid('document_id').notNull().references(() => documents.id),
  versionId: uuid('version_id').notNull().references(() => documentVersions.id),
  revisionNo: integer('revision_no').notNull(),
  baseRevisionNo: integer('base_revision_no'),
  state: text('state').notNull().$type<'machine_extraction' | 'human_draft' | 'human_reviewed'>(),
  text: text('text').notNull(),
  textHash: text('text_hash').notNull(),
  sourceContentHash: text('source_content_hash').notNull(),
  classification: text('classification').notNull(),
  engine: text('engine'),
  engineVersion: text('engine_version'),
  language: text('language'),
  confidence: numeric('confidence', { precision: 5, scale: 2 }),
  authoredBy: text('authored_by').notNull(),
  reviewedBy: text('reviewed_by'),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  changeNote: text('change_note'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  check('document_transcript_revisions_state_ck', sql`(${table.state} IN ('machine_extraction', 'human_draft', 'human_reviewed'))`),
  check('document_transcript_revisions_no_ck', sql`(${table.revisionNo} >= 1 AND (${table.baseRevisionNo} IS NULL OR ${table.baseRevisionNo} = ${table.revisionNo} - 1))`),
  check('document_transcript_revisions_hash_ck', sql`(${table.textHash} = encode(sha256(convert_to(${table.text}, 'UTF8')), 'hex') AND ${table.sourceContentHash} ~ '^[0-9a-f]{64}$')`),
  check('document_transcript_revisions_class_ck', sql`(${table.classification} IN ('public_internal', 'team_confidential', 'lro_confidential', 'privileged', 'case_restricted', 'highly_sensitive'))`),
  check('document_transcript_revisions_machine_ck', sql`(${table.state} <> 'machine_extraction' OR (${table.revisionNo} = 1 AND ${table.baseRevisionNo} IS NULL AND ${table.engine} IS NOT NULL AND ${table.engineVersion} IS NOT NULL AND ${table.confidence} IS NOT NULL AND ${table.reviewedBy} IS NULL AND ${table.reviewedAt} IS NULL))`),
  check('document_transcript_revisions_human_ck', sql`(${table.state} = 'machine_extraction' OR (${table.revisionNo} >= 2 AND ${table.baseRevisionNo} IS NOT NULL AND ${table.engine} IS NULL AND ${table.confidence} IS NULL))`),
  check('document_transcript_revisions_draft_ck', sql`(${table.state} <> 'human_draft' OR (${table.reviewedBy} IS NULL AND ${table.reviewedAt} IS NULL))`),
  check('document_transcript_revisions_reviewed_ck', sql`(${table.state} <> 'human_reviewed' OR (${table.reviewedBy} IS NOT NULL AND ${table.reviewedAt} IS NOT NULL))`),
  uniqueIndex('document_transcript_revisions_rev_uidx').on(table.documentId, table.versionId, table.revisionNo),
  index('document_transcript_revisions_org_idx').on(table.organizationId, table.documentId),
]);

export type DocumentTranscriptRevision = typeof documentTranscriptRevisions.$inferSelect;

export const documentTranscriptPublications = pgTable('document_transcript_publications', {
  id: uuid('id').defaultRandom().primaryKey(),
  organizationId: uuid('organization_id').notNull(),
  documentId: uuid('document_id').notNull().references(() => documents.id),
  versionId: uuid('version_id').notNull().references(() => documentVersions.id),
  revisionNo: integer('revision_no').notNull(),
  textHash: text('text_hash').notNull(),
  linkedCaseId: uuid('linked_case_id'),
  publishedBy: text('published_by').notNull(),
  publishedAt: timestamp('published_at', { withTimezone: true }).defaultNow().notNull(),
  purpose: text('purpose').notNull(),
}, (table) => [
  check('document_transcript_publications_purpose_ck', sql`(length(btrim(${table.purpose})) > 0)`),
  uniqueIndex('document_transcript_publications_rev_uidx').on(table.documentId, table.versionId, table.revisionNo),
]);
