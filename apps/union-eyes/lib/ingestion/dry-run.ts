/**
 * Import dry run (MIG-10).
 *
 * Plans every record against what is stored, without writing anything: the transaction is switched to read-only first,
 * so any statement that would write fails instead of running. For each record it reports the operation an import would
 * perform: insert (no case with this source key), update (an imported case unchanged since its import), refuse (a
 * platform-changed or platform-owned case, a document conflict) or quarantine (a member or representative that does not
 * resolve through governed identity). It also reconciles the planned case ids against a declared source manifest. A dry
 * run creates no batch and claims no persisted record.
 */
import { sql } from 'drizzle-orm';
import { db } from '@/db/db';
import { resolveRecordPeople, type PersonQuarantineReason } from './person-identity';
import type { IngestionGrievanceRecord } from './validation-pipeline';

export type PlannedOperation = 'insert' | 'update' | 'refuse' | 'quarantine';

export interface PlannedRecord {
  index: number;
  externalId: string;
  operation: PlannedOperation;
  reasons: string[];
}

export interface DryRunPlan {
  persisted: false;
  counts: Record<PlannedOperation, number>;
  records: PlannedRecord[];
  manifest: { manifestId: string; missing: string[]; unexpected: string[] } | { manifestId: null } | { manifestId: string; refused: 'SOURCE_MANIFEST_NOT_FOUND' };
}

export async function planIngestion(
  records: IngestionGrievanceRecord[],
  opts: { organizationId: string; sourceSystem: string; sourceManifestId?: string },
): Promise<DryRunPlan> {
  // Every statement after this is read-only by the database's own rule, not by this code's care.
  await db.execute(sql`SET LOCAL transaction_read_only = on`);
  const planned: PlannedRecord[] = [];
  for (const [index, record] of records.entries()) {
    const reasons: string[] = [];
    const people = await resolveRecordPeople(opts.organizationId, opts.sourceSystem, record);
    for (const person of [people.member, people.representative]) {
      if (person.status === 'quarantined') reasons.push(`${person.role}:${person.reason satisfies PersonQuarantineReason}`);
    }
    if (reasons.length) {
      planned.push({ index, externalId: record.external_case_id, operation: 'quarantine', reasons });
      continue;
    }
    const [existing] = (await db.execute(sql`
      SELECT imported_at IS NOT NULL AS imported, updated_at <= imported_at AS unchanged FROM grievances
      WHERE organization_id = ${opts.organizationId}::uuid AND source_system = ${opts.sourceSystem}
        AND external_case_id = ${record.external_case_id}
    `)) as unknown as Array<{ imported: boolean; unchanged: boolean | null }>;
    let operation: PlannedOperation = existing ? 'update' : 'insert';
    if (existing && !existing.imported) { operation = 'refuse'; reasons.push('PLATFORM_CASE_WITH_SOURCE_KEY'); }
    else if (existing && !existing.unchanged) { operation = 'refuse'; reasons.push('CASE_CHANGED_AFTER_IMPORT'); }
    for (const doc of record.documents ?? []) {
      if (!doc.external_id) continue;
      const [stored] = (await db.execute(sql`
        SELECT d.updated_at <= d.imported_at AS unchanged, e.source_declared_digest AS digest
        FROM documents d LEFT JOIN ue_imported_document_evidence e ON e.document_id = d.id
        WHERE d.organization_id = ${opts.organizationId}::uuid AND d.source_system = ${opts.sourceSystem}
          AND d.external_document_id = ${doc.external_id}
      `)) as unknown as Array<{ unchanged: boolean | null; digest: string | null }>;
      if (!stored) continue;
      if (!stored.unchanged) { operation = 'refuse'; reasons.push(`DOCUMENT_CHANGED_AFTER_IMPORT:${doc.external_id}`); }
      else if ((stored.digest ?? null) !== (doc.sha256 ?? null)) { operation = 'refuse'; reasons.push(`DOCUMENT_DIGEST_CHANGED:${doc.external_id}`); }
    }
    planned.push({ index, externalId: record.external_case_id, operation, reasons });
  }

  let manifest: DryRunPlan['manifest'] = { manifestId: null };
  if (opts.sourceManifestId) {
    const [declared] = (await db.execute(sql`
      SELECT expected_case_ids FROM ue_ingestion_source_manifests
      WHERE id = ${opts.sourceManifestId}::uuid AND organization_id = ${opts.organizationId}::uuid AND source_system = ${opts.sourceSystem}
    `)) as unknown as Array<{ expected_case_ids: string[] }>;
    if (!declared) manifest = { manifestId: opts.sourceManifestId, refused: 'SOURCE_MANIFEST_NOT_FOUND' };
    else {
      const writing = new Set(planned.filter((p) => p.operation === 'insert' || p.operation === 'update').map((p) => p.externalId));
      const want = new Set(declared.expected_case_ids);
      manifest = {
        manifestId: opts.sourceManifestId,
        missing: [...want].filter((id) => !writing.has(id)),
        unexpected: [...writing].filter((id) => !want.has(id)),
      };
    }
  }
  const counts = { insert: 0, update: 0, refuse: 0, quarantine: 0 } as Record<PlannedOperation, number>;
  for (const p of planned) counts[p.operation] += 1;
  return { persisted: false, counts, records: planned, manifest };
}
