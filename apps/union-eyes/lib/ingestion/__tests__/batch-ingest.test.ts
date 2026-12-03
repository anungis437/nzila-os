/**
 * Tests for Batch Ingestion Engine (§1-§10)
 *
 * Covers:
 * - §1  Idempotent upserts (fingerprint + ON CONFLICT)
 * - §2  Migration traceability (source_system, imported_at, batch_id)
 * - §3  Partial ingestion safety (continueOnError, batch tracking)
 * - §4  FSM safe import (status mapping, synthetic events)
 * - §7  User resolution fallback ("Unassigned")
 * - §8  Entity link integrity (org validation)
 * - §9  Error handling (per-record structured logging)
 * - Dry-run mode
 * - Validation failure rejection
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

/* ── hoisted mocks ─────────────────────────────────────────────────────────── */
const mocks = vi.hoisted(() => ({
  mockSelect: vi.fn(),
  mockInsert: vi.fn(),
  mockExecute: vi.fn(),
  mockTransaction: vi.fn(),
}));

function chain(resolveValue: any): any {
  const handler: ProxyHandler<object> = {
    get: (_target, prop) => {
      if (prop === 'then') return (resolve: (v: any) => void) => resolve(resolveValue);
      return vi.fn(() => new Proxy({}, handler));
    },
  };
  return new Proxy({}, handler);
}

/* ── module mocks ──────────────────────────────────────────────────────────── */
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/db/db', () => {
  const db = {
    select: (...a: any[]) => mocks.mockSelect(...a),
    insert: (...a: any[]) => mocks.mockInsert(...a),
    execute: (...a: any[]) => mocks.mockExecute(...a),
    // A nested transaction (a savepoint) runs its work on a handle that executes on the same mock.
    transaction: (work: (tx: unknown) => Promise<unknown>) => mocks.mockTransaction(work),
  };
  return { db };
});

// Schema mocks — batch-ingest imports these tables for db.insert
vi.mock('@/db/schema/grievance-schema', () => ({
  grievances: {},
  grievanceStatusEnum: {},
  grievanceTypeEnum: {},
  grievancePriorityEnum: {},
}));
vi.mock('@/db/schema-organizations', () => ({
  organizations: {},
}));
vi.mock('@/db/schema/documents-schema', () => ({
  documents: {},
  caseDocuments: {},
}));
vi.mock('@/db/schema/ingestion-schema', () => ({
  ingestionBatches: {},
  ingestionRecords: {},
  grievanceTimelineEvents: {},
}));

// ─── Import under test ──────────────────────────────────────────────────────

import { ingestGrievanceBatch, type IngestionOptions } from '../batch-ingest';
import type { IngestionGrievanceRecord } from '../validation-pipeline';

// ─── Defaults ────────────────────────────────────────────────────────────────

const ORG_ID = '00000000-0000-4000-a000-000000000001';

function makeOpts(overrides: Partial<IngestionOptions> = {}): IngestionOptions {
  return {
    organizationId: ORG_ID,
    sourceSystem: 'test-system',
    createdBy: 'user-123',
    ...overrides,
  };
}

function makeRecord(overrides: Partial<IngestionGrievanceRecord> = {}): IngestionGrievanceRecord {
  return {
    external_case_id: 'EXT-001',
    type: 'contract',
    status: 'filed',
    title: 'Test grievance title',
    description: 'Test grievance description',
    organization_id: ORG_ID,
    filed_date: '2025-10-15',
    ...overrides,
  };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('ingestGrievanceBatch', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    // Default: org lookup succeeds
    mocks.mockSelect.mockReturnValue(chain([{ id: ORG_ID }]));

    // Default: batch insert returns array with ID (destructured as [batch])
    mocks.mockInsert.mockReturnValue(chain([{ id: 'batch-001' }]));

    // Default: db.execute returns a single row with id for the grievance upsert
    mocks.mockExecute.mockResolvedValue([{ id: 'grievance-001' }]);

    // Default: a record's nested transaction runs its work on a handle that executes on the same mock
    mocks.mockTransaction.mockImplementation((work: (tx: unknown) => Promise<unknown>) =>
      work({ execute: (...a: any[]) => mocks.mockExecute(...a) }),
    );
  });

  // ─── Validation Rejection ──────────────────────────────────────────────

  it('rejects batch with validation errors', async () => {
    const result = await ingestGrievanceBatch(
      [makeRecord({ external_case_id: '' })], // missing required field
      makeOpts(),
    );

    expect(result.status).toBe('failed');
    expect(result.validation.valid).toBe(false);
    expect(result.succeeded).toBe(0);
  });

  it('rejects empty records array', async () => {
    const result = await ingestGrievanceBatch([], makeOpts());
    expect(result.status).toBe('failed');
    expect(result.validation.errors.length).toBeGreaterThan(0);
  });

  // ─── §8: Organization Validation ──────────────────────────────────────

  it('fails if organization not found', async () => {
    // Org lookup returns empty
    mocks.mockSelect.mockReturnValue(chain([]));

    const result = await ingestGrievanceBatch(
      [makeRecord()],
      makeOpts(),
    );

    expect(result.status).toBe('failed');
    expect(result.errors[0].error).toContain('not found');
  });

  // ─── Dry-Run Mode ─────────────────────────────────────────────────────

  it('plans a dry run in a read-only transaction and claims nothing persisted (MIG-10)', async () => {
    mocks.mockExecute.mockReset();
    mocks.mockExecute.mockResolvedValue([]); // an empty store: no case has this source key yet
    const result = await ingestGrievanceBatch(
      [makeRecord()],
      makeOpts({ dryRun: true }),
    );

    expect(result.status).toBe('planned');
    expect(result.dryRun).toBe(true);
    expect(result.batchId).toBe('');
    expect(result.succeeded).toBe(0);
    expect(result.plan).toMatchObject({ persisted: false, counts: { insert: 1, update: 0, refuse: 0, quarantine: 0 } });
    // The first statement switches the transaction to read-only, and no INSERT, UPDATE or DELETE is issued.
    const { PgDialect } = await import('drizzle-orm/pg-core');
    const statements = mocks.mockExecute.mock.calls.map(([q]: [unknown]) => new PgDialect().sqlToQuery(q as never).sql);
    expect(statements[0]).toContain('transaction_read_only = on');
    expect(statements.some((text: string) => /\b(INSERT|UPDATE|DELETE)\b/.test(text))).toBe(false);
    expect(mocks.mockInsert).not.toHaveBeenCalled();
  });

  // ─── §1: Successful Ingestion ─────────────────────────────────────────

  it('ingests a valid record successfully', async () => {
    const result = await ingestGrievanceBatch(
      [makeRecord()],
      makeOpts(),
    );

    expect(result.status).toBe('completed');
    expect(result.succeeded).toBe(1);
    expect(result.failed).toBe(0);
    expect(result.batchId).toBe('batch-001');
    expect(result.dryRun).toBe(false);
  });

  // ─── Re-import of a case changed since its last import ───────────────

  it('fails the record with a conflict, not an overwrite, when the case was changed after its last import', async () => {
    // The guarded upsert updates nothing (the case was edited after import); the follow-up lookup finds the case.
    mocks.mockExecute.mockImplementation((query: unknown) => {
      const text = JSON.stringify(query);
      if (text.includes('INSERT INTO grievances')) return Promise.resolve([]);
      if (text.includes('SELECT id FROM grievances')) return Promise.resolve([{ id: 'grievance-edited' }]);
      return Promise.resolve([{ id: 'x' }]);
    });

    const result = await ingestGrievanceBatch([makeRecord()], makeOpts({ continueOnError: true }));

    expect(result.status).toBe('failed');
    expect(result.succeeded).toBe(0);
    expect(result.errors[0].error).toContain("was changed after its last import");
    const timelineWrites = mocks.mockExecute.mock.calls.filter(([q]) => JSON.stringify(q).includes('INSERT INTO grievance_timeline_events'));
    expect(timelineWrites).toHaveLength(0);
  });

  // ─── §3: Partial Ingestion ────────────────────────────────────────────

  it('continues on error when continueOnError is true: each record runs in its own nested transaction', async () => {
    // The first grievance upsert fails, the second succeeds.
    let failedOnce = false;
    mocks.mockExecute.mockImplementation((query: unknown) => {
      if (!failedOnce && JSON.stringify(query).includes('INSERT INTO grievances')) {
        failedOnce = true;
        return Promise.reject(new Error('DB constraint violation'));
      }
      return Promise.resolve([{ id: 'grievance-1' }]);
    });

    const result = await ingestGrievanceBatch(
      [
        makeRecord({ external_case_id: 'A' }),
        makeRecord({ external_case_id: 'B' }),
      ],
      makeOpts({ continueOnError: true }),
    );

    expect(result.totalRecords).toBe(2);
    expect(result).toMatchObject({ status: 'partial', succeeded: 1, failed: 1 });
    expect(result.errors).toEqual([{ index: 0, externalId: 'A', error: 'DB constraint violation' }]);
    // The writes of a record are made on the handle of a nested transaction (a savepoint), one per record; the failed one rolls back to it.
    expect(mocks.mockTransaction).toHaveBeenCalledTimes(2);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('does not open a nested transaction for a record that names another organization', async () => {
    const result = await ingestGrievanceBatch(
      [makeRecord({ external_case_id: 'A' }), makeRecord({ external_case_id: 'B', organization_id: '00000000-0000-4000-a000-0000000000ff' })],
      makeOpts({ continueOnError: true }),
    );
    expect(result).toMatchObject({ status: 'partial', succeeded: 1, failed: 1 });
    expect(result.errors[0].error).toMatch(/Organization mismatch/);
    expect(mocks.mockTransaction).toHaveBeenCalledTimes(1);
  });

  // ─── §8: Org Mismatch ────────────────────────────────────────────────

  it('fails records with org mismatch', async () => {
    // Record's org doesn't match batch org
    const result = await ingestGrievanceBatch(
      [makeRecord({ organization_id: 'different-org-id' })],
      makeOpts(),
    );

    // Should fail validation because org_id doesn't match
    // The validation pipeline doesn't check org match, but the batch engine does
    expect(result.status).toBe('failed');
  });

  // ─── §7: User Fallback ───────────────────────────────────────────────

  it('processes records without grievant (uses Unassigned fallback)', async () => {
    const result = await ingestGrievanceBatch(
      [makeRecord({ grievant_name: undefined, filed_by: undefined })],
      makeOpts(),
    );

    // Should succeed — "Unassigned" is used for missing user fields
    expect(result.status).toBe('completed');
    expect(result.succeeded).toBe(1);
  });

  // ─── §2: Traceability Fields ──────────────────────────────────────────

  it('includes traceability in result', async () => {
    const result = await ingestGrievanceBatch(
      [makeRecord()],
      makeOpts({ sourceSystem: 'cupe-legacy' }),
    );

    expect(result.batchId).toBeTruthy();
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  // ─── §4: FSM Status Mapping ──────────────────────────────────────────

  it('accepts records with aliased status values', async () => {
    // 'open' → 'filed' via alias mapping
    const result = await ingestGrievanceBatch(
      [makeRecord({ status: 'open' })],
      makeOpts(),
    );

    // Validation should pass since 'open' maps to 'filed'
    expect(result.validation.valid).toBe(true);
  });

  // ─── Multiple Records ────────────────────────────────────────────────

  it('ingests multiple records in a batch', async () => {
    const records = [
      makeRecord({ external_case_id: 'EXT-A' }),
      makeRecord({ external_case_id: 'EXT-B' }),
      makeRecord({ external_case_id: 'EXT-C' }),
    ];

    const result = await ingestGrievanceBatch(records, makeOpts());

    expect(result.totalRecords).toBe(3);
    expect(result.succeeded).toBe(3);
    expect(result.status).toBe('completed');
  });

  // ─── §5: Timeline Events ─────────────────────────────────────────────

  it('processes records with timeline events', async () => {
    const result = await ingestGrievanceBatch(
      [makeRecord({
        timeline: [
          { date: '2025-01-15', action: 'filed', actor: 'Jane Smith', notes: 'Initial filing' },
          { date: '2025-01-20', action: 'acknowledged', actor: 'John Doe' },
        ],
      })],
      makeOpts(),
    );

    expect(result.status).toBe('completed');
    // Should have made execute calls for timeline events
    expect(mocks.mockExecute).toHaveBeenCalled();
  });

  // ─── §6: Document Normalization ───────────────────────────────────────

  it('processes records with documents', async () => {
    const result = await ingestGrievanceBatch(
      [makeRecord({
        documents: [
          { name: 'Grievance Form.pdf', file_type: 'pdf', file_url: '/docs/form.pdf' },
          { name: 'Evidence.jpg', file_type: 'image' },
        ],
      })],
      makeOpts(),
    );

    expect(result.status).toBe('completed');
    expect(mocks.mockExecute).toHaveBeenCalled();
  });
});
