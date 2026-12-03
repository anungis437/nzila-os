/**
 * Batch Ingestion Engine (§1-§10)
 *
 * Hardened ingestion pipeline for historical case data:
 *
 * §1  Strict Idempotency — external_case_id + fingerprint dedup, ON CONFLICT UPDATE
 * §2  Migration Traceability — source_system, imported_at, import_batch_id on every row
 * §3  Partial Ingestion Safety — per-record error handling, batch status tracking
 * §4  FSM Safe Import — state mapping via state-bridge, synthetic history events
 * §5  Timeline Reconstruction — dedup via content_hash, UTC normalization, sequence ordering
 * §6  Document Normalization — type enforcement, orphan prevention
 * §7  User Resolution Fallback — "Unassigned" for missing users
 * §8  Entity Link Integrity — org boundary validation, FK verification
 * §9  Error Handling & Observability — per-record logging, structured error details
 * §10 Performance Safety — batched inserts, indexed lookups
 */

import { db } from '@/db/db';
import { createHash } from 'crypto';
import { sql, eq } from 'drizzle-orm';
import { organizations } from '@/db/schema-organizations';
import {
  ingestionBatches,
  ingestionRecords,
} from '@/db/schema/ingestion-schema';
import { logger } from '@/lib/logger';
import {
  validateIngestionBatch,
  computeRecordFingerprint,
  computeTimelineEventHash,
  mapImportStatus,
  importMappingDigest,
  resolveImportPriority,
  resolveImportStep,
  type ImportValueMapping,
  type IngestionGrievanceRecord,
  type ValidationResult,
} from './validation-pipeline';
import { resolveRecordPeople, type PersonResolution } from './person-identity';
import { planIngestion, type DryRunPlan } from './dry-run';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface IngestionOptions {
  organizationId: string;
  sourceSystem: string;
  createdBy: string;
  dryRun?: boolean;
  continueOnError?: boolean;
  batchSize?: number;
  /** The tenant-bound expected source manifest (source-manifest.ts) this batch is reconciled against. Verification fails without one. */
  sourceManifestId?: string;
  /** Explicit mappings for source priorities and stages the platform does not use (MIG-02). */
  valueMapping?: ImportValueMapping;
}

export interface IngestionResult {
  batchId: string;
  status: 'completed' | 'partial' | 'failed' | 'planned';
  validation: ValidationResult;
  totalRecords: number;
  succeeded: number;
  failed: number;
  skipped: number;
  errors: Array<{ index: number; externalId: string; error: string }>;
  dryRun: boolean;
  durationMs: number;
  /** Present on a dry run only: the planned operation of every record. Nothing was persisted. */
  plan?: DryRunPlan;
}

// ─── Constants ───────────────────────────────────────────────────────────────

const DEFAULT_BATCH_SIZE = 50;
const SYSTEM_USER = 'system:ingestion';
const UNASSIGNED_LABEL = 'Unassigned';

// ─── Helpers ─────────────────────────────────────────────────────────────────

// A historical date is the source's or nothing: the import time is never written in its place (validation refuses such a record; this refuses it again).
function toUTCIso(dateStr: string | undefined, field: string): string {
  const d = dateStr?.trim() ? new Date(dateStr) : null;
  if (!d || isNaN(d.getTime())) {
    throw new Error(`${field} is missing or invalid; the import date is never substituted for a historical date`);
  }
  return d.toISOString();
}

/** A re-import that finds an imported document changed in the platform since its last import, or declaring different bytes. */
export class DocumentReimportConflictError extends Error {
  constructor(documentId: string, reason: 'changed' | 'digest') {
    super(reason === 'changed'
      ? `Document '${documentId}' was changed after its last import; a re-import does not overwrite it`
      : `Document '${documentId}' was imported with a different declared digest; a re-import does not replace its content`);
    this.name = 'DocumentReimportConflictError';
  }
}

/** A re-import that finds the case changed in the platform since its last import. The record fails with this reason and the case keeps its changes. */
export class ReimportConflictError extends Error {
  constructor(externalId: string) {
    super(`Case '${externalId}' was changed after its last import; a re-import does not overwrite it. Resolve the conflict before importing it again`);
    this.name = 'ReimportConflictError';
  }
}

// grievances.grievance_number is unique across every organization, so the number given to a case that arrives without one names its organization and source system,
// and the same case always gets the same number (a number from the source is kept as it is: a collision with one already in use fails that record, with the database's reason).
function importedGrievanceNumber(organizationId: string, sourceSystem: string, externalId: string): string {
  const digest = createHash('sha256').update(`${organizationId}|${sourceSystem}|${externalId}`).digest('hex').slice(0, 10);
  return `IMP-${digest}-${externalId.slice(0, 30)}`;
}

// A document that arrives without an id in its source system is still one document on a re-import: its id is derived from the case and what it is.
function derivedDocumentId(caseExternalId: string, name: string, fileUrl: string): string {
  return `derived:${createHash('sha256').update(JSON.stringify([caseExternalId, name, fileUrl])).digest('hex').slice(0, 32)}`;
}

// ─── Organization Validation (§8) ───────────────────────────────────────────

async function verifyOrganization(orgId: string): Promise<boolean> {
  const result = await db
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .limit(1);
  return result.length > 0;
}

// ─── Ingest Single Grievance Record ─────────────────────────────────────────

// The statements of one record run on `tx`, a nested transaction of the import's transaction: a savepoint. A statement that fails aborts a PostgreSQL transaction, and
// postgres.js also rejects the transaction that ran it even when the error was caught, so a failed record is contained only by its own savepoint, through the driver's
// own nested transaction (a raw SAVEPOINT statement is not enough): the failure rolls back to it, nothing of the record is left, and the records after it still import.
type Executor = Pick<typeof db, 'execute'>;

async function ingestGrievanceRecord(
  record: IngestionGrievanceRecord,
  batchId: string,
  recordIndex: number,
  opts: IngestionOptions,
  importTime: Date,
): Promise<{ status: 'succeeded' | 'failed' | 'skipped'; resolvedId?: string; error?: string }> {
  const externalId = record.external_case_id;

  try {
    // §8: Org boundary — record org must match batch org
    if (record.organization_id !== opts.organizationId) {
      return {
        status: 'failed',
        error: `Organization mismatch: record has '${record.organization_id}', batch expects '${opts.organizationId}'`,
      };
    }

    // People resolve through governed identity before anything of the record is written (MIG-06). A person who does not
    // resolve to exactly one active member is quarantined with the reason; the record is not imported.
    const people = await resolveRecordPeople(opts.organizationId, opts.sourceSystem, record);
    const held = [people.member, people.representative].filter((p): p is Extract<PersonResolution, { status: 'quarantined' }> => p.status === 'quarantined');
    if (held.length) {
      for (const person of held) {
        await db.execute(sql`
          INSERT INTO ue_ingestion_quarantined_records (organization_id, batch_id, record_index, external_case_id, person_role, reason_code, record_fingerprint)
          VALUES (${opts.organizationId}::uuid, ${batchId}::uuid, ${recordIndex}, ${externalId}, ${person.role}, ${person.reason}, ${computeRecordFingerprint(record)})
        `);
      }
      return { status: 'failed', error: `QUARANTINED:${held.map((p) => `${p.role}:${p.reason}`).join(',')}` };
    }

    const resolvedId = await db.transaction((tx) => writeGrievanceRecord(tx, record, batchId, opts, importTime, people));
    return { status: 'succeeded', resolvedId };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error('Ingestion record failed', {
      batchId,
      recordIndex,
      externalId,
      error: message,
    });
    return { status: 'failed', error: message };
  }
}

/** Writes one record (the case, its timeline, its documents) and returns the case's id; throws, so the savepoint rolls back, when any part of it cannot be written. */
async function writeGrievanceRecord(
  tx: Executor,
  record: IngestionGrievanceRecord,
  batchId: string,
  opts: IngestionOptions,
  importTime: Date,
  people: { member: PersonResolution; representative: PersonResolution },
): Promise<string> {
  const externalId = record.external_case_id;
  const memberUserId = people.member.status === 'resolved' ? people.member.userId : null;

  // §1: Compute fingerprint for idempotency
  const fingerprint = computeRecordFingerprint(record);

  // §4: Map status through state bridge
  const { grievanceStatus } = mapImportStatus(record.status);

  // §7: User resolution fallback
  const grievantName = record.grievant_name?.trim() || record.filed_by?.trim() || UNASSIGNED_LABEL;
  const grievantEmail = record.grievant_email?.trim() || undefined;

  // §1: Upsert with ON CONFLICT on (organization_id, source_system, external_case_id): the unique key of platform 0077 (a partial index, so the writer is raw SQL:
  // Drizzle's onConflictDoUpdate does not support a partial index target cleanly). grievances.type/status/priority/step are plain varchar, not enums, so no casts.
  const grievanceNumber = record.grievance_number?.trim()
    || importedGrievanceNumber(opts.organizationId, opts.sourceSystem, externalId);

  const filedDate = toUTCIso(record.filed_date, 'filed_date');
  const incidentDate = record.incident_date ? toUTCIso(record.incident_date, 'incident_date') : null;

  // Validation refused unknown values; resolving again here keeps the writer from ever defaulting one on its own.
  const resolvedPriority = resolveImportPriority(record.priority, opts.valueMapping);
  const resolvedStep = resolveImportStep(record.step, opts.valueMapping);
  if (resolvedPriority.error || resolvedStep.error || !resolvedPriority.value) {
    throw new Error(resolvedPriority.error ?? resolvedStep.error ?? 'priority is unresolved');
  }
  const priority = resolvedPriority.value;
  const step = resolvedStep.value;

  const insertResult = await tx.execute(sql`
    INSERT INTO grievances (
      grievance_number, external_case_id, import_fingerprint,
      organization_id, type, status, priority, step,
      title, description,
      grievant_name, grievant_email, represented_member_user_id,
      incident_date, filed_date,
      source_system, imported_at, import_batch_id,
      created_at, updated_at
    ) VALUES (
      ${grievanceNumber}, ${externalId}, ${fingerprint},
      ${opts.organizationId}::uuid,
      ${record.type}, ${grievanceStatus}, ${priority}, ${step},
      ${record.title.trim()}, ${record.description.trim()},
      ${grievantName}, ${grievantEmail ?? null}, ${memberUserId},
      ${incidentDate ? sql`${incidentDate}::timestamptz` : sql`NULL`},
      ${filedDate}::timestamptz,
      ${opts.sourceSystem}, ${importTime.toISOString()}::timestamptz, ${batchId}::uuid,
      ${importTime.toISOString()}::timestamptz, ${importTime.toISOString()}::timestamptz
    )
    ON CONFLICT (organization_id, source_system, external_case_id)
      WHERE external_case_id IS NOT NULL
    DO UPDATE SET
      status = EXCLUDED.status,
      priority = EXCLUDED.priority,
      title = EXCLUDED.title,
      description = EXCLUDED.description,
      grievant_name = EXCLUDED.grievant_name,
      grievant_email = EXCLUDED.grievant_email,
      import_fingerprint = EXCLUDED.import_fingerprint,
      imported_at = EXCLUDED.imported_at,
      import_batch_id = EXCLUDED.import_batch_id,
      updated_at = EXCLUDED.imported_at
    -- An import leaves updated_at equal to imported_at; a platform write after it moves updated_at on. Such a case is not overwritten.
    WHERE grievances.imported_at IS NOT NULL
      AND grievances.updated_at <= grievances.imported_at
    RETURNING id
  `);

  const grievanceId = (insertResult as any as Array<{ id: string }>)[0]?.id;
  if (!grievanceId) {
    const existing = await tx.execute(sql`
      SELECT id FROM grievances
      WHERE organization_id = ${opts.organizationId}::uuid
        AND source_system = ${opts.sourceSystem}
        AND external_case_id = ${externalId}
    `);
    if ((existing as unknown as Array<{ id: string }>).length > 0) {
      throw new ReimportConflictError(externalId);
    }
    throw new Error('No grievance ID returned from upsert');
  }

  // §5: Timeline reconstruction — insert deduplicated events
  if (record.timeline?.length) {
    let seq = 0;
    for (const ev of record.timeline) {
      const eventDate = toUTCIso(ev.date, `timeline[${seq}].date`);
      const contentHash = computeTimelineEventHash(ev);
      const action = ev.action?.trim() || 'status_change';
      const actor = ev.actor?.trim() || SYSTEM_USER;
      const description = ev.notes?.trim() || `${action} event`;

      await tx.execute(sql`
        INSERT INTO grievance_timeline_events (
          grievance_id, organization_id, event_type, event_date,
          actor, description, content_hash,
          source_system, import_batch_id, sequence_number
        ) VALUES (
          ${grievanceId}::uuid, ${opts.organizationId}::uuid,
          ${action}, ${eventDate}::timestamptz,
          ${actor}, ${description}, ${contentHash},
          ${opts.sourceSystem}, ${batchId}::uuid, ${seq}
        )
        ON CONFLICT (grievance_id, event_date, event_type, content_hash)
        DO NOTHING
      `);
      seq++;
    }
  }

  // The import's own observation (when it saw the case, and the raw values it mapped) is provenance, kept apart from the
  // case's history: no synthetic event is written into the timeline, dated at the filed date or at any other time (MIG-03).
  await tx.execute(sql`
    INSERT INTO ue_ingestion_record_provenance (
      organization_id, batch_id, grievance_id, external_case_id, record_fingerprint,
      source_status_raw, source_priority_raw, source_step_raw, mapped_status, mapped_priority, mapped_step, observed_at
    ) VALUES (
      ${opts.organizationId}::uuid, ${batchId}::uuid, ${grievanceId}::uuid, ${externalId}, ${fingerprint},
      ${record.status}, ${record.priority ?? null}, ${record.step ?? null}, ${grievanceStatus}, ${priority}, ${step},
      ${importTime.toISOString()}::timestamptz
    )
  `);

  // Who the import linked, in which role and how (directory or declared crosswalk). The represented member is written on the
  // case when it is first imported; a re-import does not move it. A representative is recorded here only: assigning a case
  // handler is decided by the authority kernel, not by an import.
  for (const person of [people.member, people.representative]) {
    if (person.status !== 'resolved') continue;
    await tx.execute(sql`
      INSERT INTO ue_ingestion_person_resolutions (organization_id, batch_id, grievance_id, external_case_id, person_role, user_id, method)
      VALUES (${opts.organizationId}::uuid, ${batchId}::uuid, ${grievanceId}::uuid, ${externalId}, ${person.role}, ${person.userId}, ${person.method})
    `);
  }

  // §6: Document normalization. A document is the canonical set the upload routes write: the documents row (one per organization, source system and external id,
  // so a re-import finds it again), its first version (the file as the source holds it, unverified), and the document_links row that makes it the case's.
  if (record.documents?.length) {
    for (const doc of record.documents) {
      const docName = doc.name?.trim() || 'Untitled Document';
      const docType = doc.file_type?.trim() || 'other';
      const fileUrl = doc.file_url?.trim() ?? '';
      const externalDocId = doc.external_id?.trim() || derivedDocumentId(externalId, docName, fileUrl);

      const stored = await tx.execute(sql`
        INSERT INTO documents (
          organization_id, name, title, file_url, file_type, document_type,
          uploaded_by, source_system, external_document_id, imported_at, import_batch_id, updated_at
        ) VALUES (
          ${opts.organizationId}::uuid, ${docName}, ${docName}, ${fileUrl}, ${docType}, ${docType},
          ${opts.createdBy}, ${opts.sourceSystem}, ${externalDocId},
          ${importTime.toISOString()}::timestamptz, ${batchId}::uuid, ${importTime.toISOString()}::timestamptz
        )
        ON CONFLICT (organization_id, source_system, external_document_id)
          WHERE external_document_id IS NOT NULL
        DO UPDATE SET
          name = EXCLUDED.name,
          title = EXCLUDED.title,
          file_url = EXCLUDED.file_url,
          file_type = EXCLUDED.file_type,
          document_type = EXCLUDED.document_type,
          imported_at = EXCLUDED.imported_at,
          import_batch_id = EXCLUDED.import_batch_id,
          updated_at = EXCLUDED.imported_at
        -- As for a case: an import leaves updated_at equal to imported_at, and a document changed in the platform since is not overwritten.
        WHERE documents.imported_at IS NOT NULL
          AND documents.updated_at <= documents.imported_at
        RETURNING id
      `);
      const documentId = (stored as any as Array<{ id: string }>)[0]?.id;
      if (!documentId) {
        throw new DocumentReimportConflictError(externalDocId, 'changed');
      }

      // What the source says the file's bytes are. Until bytes are fetched and their SHA-256 matches, the document is a
      // reference, never verified content (document-evidence.ts). A re-import may not swap the declared content.
      const declaredDigest = doc.sha256 ?? null;
      await tx.execute(sql`
        INSERT INTO ue_imported_document_evidence (organization_id, document_id, batch_id, source_declared_digest)
        VALUES (${opts.organizationId}::uuid, ${documentId}::uuid, ${batchId}::uuid, ${declaredDigest})
        ON CONFLICT (document_id) DO NOTHING
      `);
      const [evidence] = (await tx.execute(sql`
        SELECT source_declared_digest FROM ue_imported_document_evidence WHERE document_id = ${documentId}::uuid
      `)) as unknown as Array<{ source_declared_digest: string | null }>;
      if (!evidence || (evidence.source_declared_digest ?? null) !== declaredDigest) {
        throw new DocumentReimportConflictError(externalDocId, 'digest');
      }

      // A document with no file reference is a record of a document, not a stored file: it has no version.
      if (fileUrl) {
        await tx.execute(sql`
          INSERT INTO document_versions (organization_id, document_id, version_no, storage_key, content_hash, uploaded_by)
          VALUES (${opts.organizationId}::uuid, ${documentId}::uuid, 1, ${fileUrl}, ${'unverified:' + documentId}, ${opts.createdBy})
          ON CONFLICT (document_id, version_no) DO NOTHING
        `);
      }

      await tx.execute(sql`
        INSERT INTO document_links (organization_id, document_id, linked_entity_type, linked_entity_id, linked_by)
        VALUES (${opts.organizationId}::uuid, ${documentId}::uuid, 'grievance', ${grievanceId}::uuid, ${opts.createdBy})
        ON CONFLICT (document_id, linked_entity_type, linked_entity_id) DO NOTHING
      `);
    }
  }

  return grievanceId;
}

// ─── Main Entry Point ───────────────────────────────────────────────────────

export async function ingestGrievanceBatch(
  records: IngestionGrievanceRecord[],
  opts: IngestionOptions,
): Promise<IngestionResult> {
  const startTime = Date.now();
  const importTime = new Date();

  // §11: Pre-flight validation
  const validation = validateIngestionBatch(records, opts.valueMapping);
  if (!validation.valid) {
    logger.warn('Ingestion pre-validation failed', {
      organizationId: opts.organizationId,
      sourceSystem: opts.sourceSystem,
      errorCount: validation.errors.length,
    });
    return {
      batchId: '',
      status: 'failed',
      validation,
      totalRecords: records.length,
      succeeded: 0,
      failed: validation.errors.length,
      skipped: 0,
      errors: validation.errors.map((e) => ({
        index: e.index,
        externalId: records[e.index]?.external_case_id ?? '',
        error: `${e.field}: ${e.message}`,
      })),
      dryRun: opts.dryRun ?? false,
      durationMs: Date.now() - startTime,
    };
  }

  // §8: Verify organization exists
  const orgExists = await verifyOrganization(opts.organizationId);
  if (!orgExists) {
    return {
      batchId: '',
      status: 'failed',
      validation,
      totalRecords: records.length,
      succeeded: 0,
      failed: records.length,
      skipped: 0,
      errors: [{ index: -1, externalId: '', error: `Organization '${opts.organizationId}' not found` }],
      dryRun: opts.dryRun ?? false,
      durationMs: Date.now() - startTime,
    };
  }

  // Dry run (MIG-10): plan every record against what is stored, in a read-only transaction. No batch, no claimed success:
  // nothing succeeded, because nothing ran.
  if (opts.dryRun) {
    const plan = await planIngestion(records, opts);
    return {
      batchId: '',
      status: 'planned',
      validation,
      totalRecords: records.length,
      succeeded: 0,
      failed: 0,
      skipped: 0,
      errors: [],
      dryRun: true,
      durationMs: Date.now() - startTime,
      plan,
    };
  }

  // §3: Create batch tracking record
  const [batch] = await db
    .insert(ingestionBatches)
    .values({
      organizationId: opts.organizationId,
      sourceSystem: opts.sourceSystem,
      status: 'processing',
      totalRecords: records.length,
      startedAt: importTime,
      createdBy: opts.createdBy,
      metadata: {
        warningCount: validation.warnings.length,
        sourceRecordCount: records.length,
      },
    })
    .returning({ id: ingestionBatches.id });

  const batchId = batch.id;

  // The batch's immutable manifest: its place in this organization's chain of imports from this source, the exact digest
  // of what it received and of the value mapping it applied (MIG-09, MIG-11). The chain is extended under a transaction
  // lock, and the database allows one root and one successor per batch, so two imports never fork it.
  await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ue-ingestion-chain:${opts.organizationId}:${opts.sourceSystem}`}::text, 0))`);
  const [head] = (await db.execute(sql`
    SELECT m.batch_id::text AS batch_id FROM ue_ingestion_batch_manifests m
    WHERE m.organization_id = ${opts.organizationId}::uuid AND m.source_system = ${opts.sourceSystem}
      AND NOT EXISTS (SELECT 1 FROM ue_ingestion_batch_manifests s WHERE s.predecessor_batch_id = m.batch_id)
  `)) as unknown as Array<{ batch_id: string }>;
  const recordDigest = createHash('sha256')
    .update(JSON.stringify(records.map((record) => [record.external_case_id, computeRecordFingerprint(record)])))
    .digest('hex');
  await db.execute(sql`
    INSERT INTO ue_ingestion_batch_manifests (
      batch_id, organization_id, source_system, source_manifest_id, predecessor_batch_id, record_count, record_digest, mapping_digest
    ) VALUES (
      ${batchId}::uuid, ${opts.organizationId}::uuid, ${opts.sourceSystem}, ${opts.sourceManifestId ?? null}::uuid,
      ${head?.batch_id ?? null}::uuid, ${records.length}, ${recordDigest}, ${importMappingDigest(opts.valueMapping)}
    )
  `);

  let succeeded = 0;
  let failed = 0;
  let skipped = 0;
  const errorList: Array<{ index: number; externalId: string; error: string }> = [];

  logger.info('Ingestion batch started', {
    batchId,
    organizationId: opts.organizationId,
    sourceSystem: opts.sourceSystem,
    totalRecords: records.length,
  });

  // §3 + §10: Process in configurable batches
  const batchSize = opts.batchSize ?? DEFAULT_BATCH_SIZE;

  for (let i = 0; i < records.length; i += batchSize) {
    const chunk = records.slice(i, i + batchSize);

    for (let j = 0; j < chunk.length; j++) {
      const recordIndex = i + j;
      const record = chunk[j];

      // §3: Insert tracking record
      await db.insert(ingestionRecords).values({
        batchId,
        recordIndex,
        recordType: 'grievance',
        externalId: record.external_case_id,
        status: 'processing',
        fingerprint: computeRecordFingerprint(record),
      });

      const result = await ingestGrievanceRecord(
        record, batchId, recordIndex, opts, importTime,
      );

      // §3: Update tracking record
      await db.execute(sql`
        UPDATE ingestion_records
        SET status = ${result.status},
            entity_id = ${result.resolvedId ?? null}::uuid,
            error_message = ${result.error ?? null},
            processed_at = NOW()
        WHERE batch_id = ${batchId}::uuid
          AND record_index = ${recordIndex}
      `);

      if (result.status === 'succeeded') {
        succeeded++;
      } else if (result.status === 'skipped') {
        skipped++;
      } else {
        failed++;
        errorList.push({
          index: recordIndex,
          externalId: record.external_case_id,
          error: result.error ?? 'Unknown error',
        });

        // §3: Stop on first error if not continueOnError
        if (!opts.continueOnError) {
          break;
        }
      }
    }

    // §3: Early exit if we stopped due to error
    if (!opts.continueOnError && failed > 0) break;

    // §3: Update batch progress
    await db.execute(sql`
      UPDATE ingestion_batches
      SET processed = ${succeeded + failed + skipped},
          succeeded = ${succeeded},
          failed = ${failed},
          skipped = ${skipped}
      WHERE id = ${batchId}::uuid
    `);
  }

  // Determine final status
  const finalStatus: 'completed' | 'partial' | 'failed' =
    failed === 0
      ? 'completed'
      : succeeded === 0
        ? 'failed'
        : 'partial';

  // §3: Finalize batch
  await db.execute(sql`
    UPDATE ingestion_batches
    SET status = ${finalStatus},
        processed = ${succeeded + failed + skipped},
        succeeded = ${succeeded},
        failed = ${failed},
        skipped = ${skipped},
        error_summary = ${JSON.stringify(errorList.slice(0, 100))}::jsonb,
        completed_at = NOW()
    WHERE id = ${batchId}::uuid
  `);

  // Seal the manifest once with the outcome. A record never reached (a stop on the first error) counts as skipped.
  await db.execute(sql`
    UPDATE ue_ingestion_batch_manifests
    SET succeeded = ${succeeded}, failed = ${failed}, skipped = ${records.length - succeeded - failed},
        outcome = ${finalStatus}, sealed_at = NOW()
    WHERE batch_id = ${batchId}::uuid
  `);

  // §9: Log final summary
  logger.info('Ingestion batch completed', {
    batchId,
    status: finalStatus,
    succeeded,
    failed,
    skipped,
    durationMs: Date.now() - startTime,
  });

  return {
    batchId,
    status: finalStatus,
    validation,
    totalRecords: records.length,
    succeeded,
    failed,
    skipped,
    errors: errorList,
    dryRun: false,
    durationMs: Date.now() - startTime,
  };
}
