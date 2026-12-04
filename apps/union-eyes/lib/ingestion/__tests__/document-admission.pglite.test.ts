/** Actual intake/version/evidence transactions and platform guards; scanner, object storage, session and case decision are ports. */
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { drizzle } from 'drizzle-orm/pglite';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const USER = 'import-operator';
const DOC = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BATCH = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CASE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const BYTES = Buffer.from('%PDF-1.4\nsynthetic historical source');
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const state = vi.hoisted(() => ({ db: null as unknown, blobs: new Map<string, Buffer>(), scan: vi.fn(), canModify: true,
  reads: [] as number[], sas: vi.fn(), storage: null as unknown as { put: (key: string, bytes: Buffer, type: string) => Promise<void>; read: (key: string, max: number) => Promise<Buffer>; remove: (key: string) => Promise<void> } }));
state.storage = {
  put: async (key, bytes) => { state.blobs.set(key, bytes); },
  read: async (key, max) => { state.reads.push(max); const bytes = state.blobs.get(key); if (!bytes || bytes.length > max) throw new Error('bounded read refused'); return bytes; },
  remove: async (key) => { state.blobs.delete(key); },
};
vi.mock('@/lib/documents/document-read-lock', () => ({ lockDocumentDownloadIn: async () => undefined })); // Lock admission is exercised by the actual native concurrency suite.
vi.mock('@/lib/api/framework', async () => (await import('@/app/api/__tests__/support/with-api-stub')).frameworkModule);
vi.mock('@/db/db', () => ({ db: new Proxy({}, { get(_target, key) {
  const database = state.db as Record<PropertyKey, unknown>; const value = database?.[key];
  return typeof value === 'function' ? value.bind(database) : value;
} }) }));
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: async (_ctx: unknown, work: (tx: unknown) => Promise<unknown>) =>
  (state.db as { transaction: (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown> }).transaction(work) }));
vi.mock('@/lib/documents/case-document-write', () => ({ requireExistingCaseDocumentWriteIn: async () => {if (!state.canModify) {const {ApiError}=await import('@/lib/api/errors');throw ApiError.notFound('Case')}return {kind:'grievance',id:'cccccccc-cccc-4ccc-8ccc-cccccccccccc'} } }));
vi.mock('@/lib/documents/case-document-read', () => ({
  caseDocumentReadAllowedIn: async () => true,
  caseDocumentReadDecisionsIn: async (_tx: unknown, _actor: unknown, ids: string[]) => new Map(ids.map((id) => [id, { effect: 'allow' }])),
})); // Explicit read-policy port; native sessions prove authority separately.
vi.mock('@/lib/services/case-access-service', () => ({ getEffectiveCaseAccess: async () => ({ canModifyDocuments: state.canModify, canViewCase: true, isPrimaryOwner: false, canViewPrivateDocuments: false }) }));
vi.mock('@/lib/security/clamav', () => ({ scanBufferWithClamAV: state.scan }));
vi.mock('@/lib/documents/intake-storage', () => ({ blobIntakeStorage: state.storage }));
vi.mock('@/lib/blob-client', () => ({ generateSasUrl: state.sas,
  readBlobBounded: (key: string, max: number) => state.storage.read(key, max),
  downloadBuffer: async (_container: string, key: string) => state.blobs.get(key), computeSha256: (bytes: Buffer) => sha(bytes) }));

const lifecycle = await import('@/lib/documents/intake-lifecycle');
const admission = await import('../document-admission');
const { sourceAdmissionExists } = await import('../document-admission-contract');
const admissionPredicate = new PgDialect().sqlToQuery(sourceAdmissionExists);
if (admissionPredicate.params.length) throw new Error('Admission namespace control requires the actual closed source predicate');
const { issueDocumentDownload } = await import('@/lib/documents/download-issuance');
const { POST } = await import('@/app/api/documents/repository/[id]/versions/route');
const stub = await import('@/app/api/__tests__/support/with-api-stub');
const { createDocumentDatabase, resetDocumentDatabase } = await import('@/lib/documents/test-support/pglite-document-database');
let pg: PGlite;
const q = (text: string, values: unknown[] = []) => pg.query<Record<string, unknown>>(text, values);
const database = () => state.db as ReturnType<typeof drizzle>;
const evidence = async () => (await q('SELECT * FROM ue_imported_document_evidence WHERE document_id = $1', [DOC])).rows[0];
const versions = async () => (await q('SELECT * FROM document_versions WHERE document_id = $1 ORDER BY version_no', [DOC])).rows;
const post = (body: Record<string, unknown>, user = USER) => {
  stub.resetCaller(); stub.caller.organizationId = ORG; stub.caller.userId = user; stub.caller.role = 'admin';
  return POST(new NextRequest(`https://app.example.org/api/documents/repository/${DOC}/versions`, { method: 'POST', body: JSON.stringify(body) }), { params: { id: DOC } });
};
async function intake(bytes = BYTES, input: Partial<Parameters<typeof lifecycle.openIntake>[0]> = {}) {
  const result = await lifecycle.openIntake({ organizationId: ORG, userId: USER, operation: 'append_version', targetDocumentId: DOC,
    filename: 'historical.pdf', mimeType: 'application/pdf', bytes, ...input }, state.storage);
  if (!result.ok) throw new Error('intake failed');
  return result.intake.intakeId;
}
const readAllowed = (versionId: string, organizationId = ORG) => database().transaction((tx) => admission.importedVersionContentAdmitted(tx as never, { organizationId, documentId: DOC, versionId }));

beforeAll(async () => {
  vi.stubEnv('AZURE_STORAGE_ACCOUNT_NAME', 'uestore');
  vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2', '0');
  // Synthetic key for the actor-bound application download lease; never a production secret.
  vi.stubEnv('EVIDENCE_SEAL_KEY', 'synthetic-imported-admission-lease-key-20261203');
  pg = await createDocumentDatabase(); state.db = drizzle(pg);
  await q('CREATE TABLE ue_ingestion_batch_manifests (organization_id uuid NOT NULL, batch_id uuid NOT NULL, UNIQUE(organization_id,batch_id))');
  // Exact evidence relation/checks and its immutable decision guard from platform0091, not a replacement test schema.
  const migration = readFileSync(new URL('../../../db/migrations-platform/0091_ingestion_provenance_and_manifests.sql', import.meta.url), 'utf8');
  for (const statement of migration.split('--> statement-breakpoint')) {
    if (statement.includes('CREATE TABLE IF NOT EXISTS public.ue_imported_document_evidence') || statement.includes('ue_imported_document_evidence_document_idx')
      || statement.includes('ue_imported_document_evidence_org_idx') || statement.includes('FUNCTION public.ue_imported_document_evidence_guard()')
      || statement.includes('TRIGGER ue_imported_document_evidence_guard') || statement.includes('TRIGGER IF EXISTS ue_imported_document_evidence_guard')) await pg.exec(statement);
  }
  // The namespace controls use a strict private role with only the columns the source predicate reads.
  // They do not qualify canonical sessions, provider scanning or whole installed companion authority.
  await q('CREATE ROLE ue_admission_namespace_reader NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT');
  await q('GRANT USAGE ON SCHEMA public TO ue_admission_namespace_reader');
  await q('GRANT SELECT(id,organization_id,document_id,source_declared_digest) ON public.ue_imported_document_evidence TO ue_admission_namespace_reader');
  await q('GRANT SELECT(id,organization_id,document_id,content_hash,metadata,storage_key) ON public.document_versions TO ue_admission_namespace_reader');
  await q('GRANT SELECT(id,organization_id,accepted_version_id,accepted_document_id,status,operation,target_document_id,content_hash,storage_key) ON public.document_intakes TO ue_admission_namespace_reader');
});
afterAll(async () => { await pg.close(); vi.unstubAllEnvs(); });
beforeEach(async () => {
  await q('TRUNCATE ue_imported_document_evidence, ue_ingestion_batch_manifests');
  await resetDocumentDatabase(pg);
  state.blobs.clear(); state.reads.length = 0; state.canModify = true;
  state.scan.mockReset().mockResolvedValue({ status: 'clean', engine: 'clamav', scannedAt: '2026-11-29T20:00:00.000Z' });
  state.sas.mockReset().mockImplementation(async (_container, key) => `https://uestore.blob.core.windows.net/union-eyes/${key}?sig=synthetic`);
  await q('INSERT INTO ue_ingestion_batch_manifests VALUES ($1,$2)', [ORG, BATCH]);
  await q(`INSERT INTO documents (id,organization_id,name,title,file_url,file_type,mime_type,uploaded_by,privacy_label,status,import_batch_id)
    VALUES ($1,$2,'Historical','Historical','https://source.example.org/reference.pdf','pdf','application/pdf',$3,'team_confidential','active',$4)`, [DOC, ORG, USER, BATCH]);
  await q(`INSERT INTO document_links (organization_id,document_id,linked_entity_type,linked_entity_id,linked_by) VALUES ($1,$2,'grievance',$3,$4)`, [ORG, DOC, CASE, USER]);
  await q(`INSERT INTO document_versions (organization_id,document_id,version_no,storage_key,content_hash,uploaded_by)
    VALUES ($1,$2,1,'https://source.example.org/reference.pdf',$3,$4)`, [ORG, DOC, 'unverified:' + DOC, USER]);
  await q(`INSERT INTO ue_imported_document_evidence (organization_id,document_id,batch_id,source_declared_digest) VALUES ($1,$2,$3,$4)`, [ORG, DOC, BATCH, sha(BYTES)]);
});

describe('shared imported admission SQL under a fixed private search path',()=>{
  it('resolves actual public models with pg_catalog alone without treating a source reference as admitted content',async()=>{
    await q('BEGIN');
    try {
      await q('SET LOCAL ROLE ue_admission_namespace_reader');
      await q('SET LOCAL search_path=pg_catalog');
      const result=await q(`SELECT ${admissionPredicate.sql} AS admitted FROM public.ue_imported_document_evidence e WHERE e.document_id=$1`,[DOC]);
      expect(result.rows).toEqual([{admitted:false}]);
    } finally { await q('ROLLBACK'); }
  });
  it('rejects forged TEMP intake/version facts while the real public source remains unadmitted',async()=>{
    const source=await evidence(),version=randomUUID(),intakeId=randomUUID();
    await q('BEGIN');
    try {
      await q('CREATE TEMP TABLE document_versions(id uuid,organization_id uuid,document_id uuid,content_hash text,metadata jsonb,storage_key text)');
      await q('CREATE TEMP TABLE document_intakes(id uuid,organization_id uuid,accepted_version_id uuid,accepted_document_id uuid,status text,operation text,target_document_id uuid,content_hash text,storage_key text)');
      // Adversarial fabricated labels are TEMP-only counterexamples, never accepted provider evidence.
      await q('INSERT INTO pg_temp.document_versions VALUES($1,$2,$3,$4,$5,$6)',[version,ORG,DOC,sha(BYTES),JSON.stringify({importAdmission:{evidenceId:source.id,intakeId,scanStatus:'clean',scanEngine:'clamav'}}),'forged-temp-key']);
      await q("INSERT INTO pg_temp.document_intakes VALUES($1,$2,$3,$4,'accepted','append_version',$4,$5,$6)",[intakeId,ORG,version,DOC,sha(BYTES),'forged-temp-key']);
      await q('GRANT SELECT ON pg_temp.document_versions,pg_temp.document_intakes TO ue_admission_namespace_reader');
      await q('SET LOCAL ROLE ue_admission_namespace_reader');
      await q('SET LOCAL search_path=pg_catalog');
      expect((await q('SELECT count(*)::int AS n FROM document_versions')).rows).toEqual([{n:1}]);
      const result=await q(`SELECT ${admissionPredicate.sql} AS admitted FROM public.ue_imported_document_evidence e WHERE e.document_id=$1`,[DOC]);
      expect(result.rows).toEqual([{admitted:false}]);
    } finally { await q('ROLLBACK'); }
  });
});

describe('imported file admission through the real intake/version route', () => {
  it('admits matching clean bytes atomically, keeps the source reference and gates reads to admitted versions', async () => {
    const original = (await versions())[0];
    expect(await readAllowed(original.id as string)).toBe(false);
    const intakeId = await intake();
    const response = await post({ intakeId, expectedVersionNo: 1 });
    expect(response.status).toBe(200);
    const stored = await versions(); expect(stored).toHaveLength(2); expect(stored[0]).toEqual(original);
    expect(await evidence()).toMatchObject({ verification_state: 'digest_verified', verified_digest: sha(BYTES), byte_size: BYTES.length, scan_state: 'clean', verified_by: USER });
    expect(stored[1].metadata).toMatchObject({ importAdmission: { intakeId, scanStatus: 'clean', scanEngine: 'clamav', sourceDigestMatched: true } });
    expect(await readAllowed(stored[0].id as string)).toBe(false);
    expect(await readAllowed(stored[1].id as string)).toBe(true);
    expect(await readAllowed(stored[1].id as string, OTHER)).toBe(false);
    expect((await q('SELECT status,accepted_version_id FROM document_intakes WHERE id=$1', [intakeId])).rows[0]).toEqual({ status: 'accepted', accepted_version_id: stored[1].id });
    expect((await q("SELECT count(*)::int n FROM audit_security.audit_logs WHERE action='ingestion.document_content.admitted'")).rows[0].n).toBe(1);
    expect(state.scan).toHaveBeenCalledExactlyOnceWith(BYTES);
    expect(state.reads).toEqual([BYTES.length, BYTES.length]);
    expect((await post({ intakeId, expectedVersionNo: 1 })).status).toBe(200);
    expect(await versions()).toHaveLength(2);
    expect(state.scan).toHaveBeenCalledOnce();
  });

  it('withholds an owned-storage reference from the actual shared download path until clean admission', async () => {
    await q('UPDATE document_versions SET storage_key=$1 WHERE document_id=$2', [`documents/${ORG}/source-reference.pdf`, DOC]);
    state.sas.mockClear();
    const issue = () => database().transaction((tx) => issueDocumentDownload(tx as never, { organizationId: ORG, userId: USER, documentId: DOC, isStaff: true, route: 'test:imported-document' }));
    expect(await issue()).toEqual({ kind: 'storage_unverified' });
    expect(state.sas).not.toHaveBeenCalled();
    expect((await post({ intakeId: await intake() })).status).toBe(200);
    state.sas.mockClear();
    // Issuance mints an actor-bound application lease; private storage is never signed for the browser.
    expect(await issue()).toMatchObject({ kind: 'issued', id: DOC, downloadUrl: expect.stringMatching(new RegExp(`^/api/documents/${DOC}/content\\?lease=`)) });
    expect(state.sas).not.toHaveBeenCalled();
    const current = (await versions())[1];
    // An out-of-band storage fault must not turn previously admitted metadata into permission to serve different bytes.
    state.blobs.set(current.storage_key as string, Buffer.alloc(BYTES.length, 1)); state.sas.mockClear();
    expect(await issue()).toEqual({ kind: 'storage_unverified' });
    expect(state.sas).not.toHaveBeenCalled();
  });

  it.each(['unavailable', 'infected'])('refuses scanner %s without admitting bytes or consuming the intake', async (status) => {
    state.scan.mockResolvedValue({ status, engine: 'clamav', scannedAt: '2026-11-29T20:00:00Z' });
    const intakeId = await intake();
    expect((await post({ intakeId })).status).toBe(status === 'unavailable' ? 503 : 400);
    expect((await versions())).toHaveLength(1);
    expect(await evidence()).toMatchObject({ verification_state: 'reference_only', scan_state: 'not_scanned' });
    expect((await q('SELECT status FROM document_intakes WHERE id=$1', [intakeId])).rows[0].status).toBe('open');
  });

  it('refuses the wrong source bytes, a foreign principal or tenant intake, and missing case authority before scanning', async () => {
    const wrong = await intake(Buffer.from('different bytes'));
    expect((await post({ intakeId: wrong })).status).toBe(409);
    const foreignUser = await intake(BYTES, { userId: 'someone-else' });
    expect((await post({ intakeId: foreignUser })).status).toBe(404);
    const foreignOrg = await intake(BYTES, { organizationId: OTHER });
    expect((await post({ intakeId: foreignOrg })).status).toBe(404);
    const owned = await intake(); state.canModify = false;
    expect((await post({ intakeId: owned })).status).toBe(404);
    expect(state.scan).not.toHaveBeenCalled();
    expect(await versions()).toHaveLength(1);
  });

  it('rolls version, evidence, current location and intake binding back together when the admission audit fails', async () => {
    const intakeId = await intake();
    await q("INSERT INTO audit_fault_actions VALUES ('ingestion.document_content.admitted')");
    expect((await post({ intakeId })).status).toBe(500);
    expect(await versions()).toHaveLength(1);
    expect(await evidence()).toMatchObject({ verification_state: 'reference_only', scan_state: 'not_scanned' });
    expect((await q('SELECT status FROM document_intakes WHERE id=$1', [intakeId])).rows[0].status).toBe('open');
    expect((await q('SELECT file_url FROM documents WHERE id=$1', [DOC])).rows[0].file_url).toBe('https://source.example.org/reference.pdf');
    await q('DELETE FROM audit_fault_actions');
    expect((await post({ intakeId })).status).toBe(200);
    expect(await versions()).toHaveLength(2);
  });

  it('preserves an existing digest-verification decision and still requires actual clean intake admission', async () => {
    await q(`UPDATE ue_imported_document_evidence SET verification_state='digest_verified',verified_digest=$1,byte_size=$2,
      verified_by='earlier-verifier',verified_at='2026-01-01T00:00:00Z'`, [sha(BYTES), BYTES.length]);
    const before = await evidence();
    expect(await readAllowed((await versions())[0].id as string)).toBe(false);
    expect((await post({ intakeId: await intake() })).status).toBe(200);
    expect(await evidence()).toMatchObject({ verified_at: before.verified_at, verified_by: 'earlier-verifier', scan_state: 'clean' });
  });

  it('supports a later authorized clean amendment while preserving the admitted source version and its evidence', async () => {
    expect((await post({ intakeId: await intake() })).status).toBe(200);
    const firstEvidence = await evidence(); const sourceVersion = (await versions())[1];
    expect((await post({ intakeId: await intake(Buffer.from('authorized later amendment')), expectedVersionNo: 2 })).status).toBe(200);
    const stored = await versions(); expect(stored).toHaveLength(3); expect(stored[1]).toEqual(sourceVersion);
    expect(await evidence()).toEqual(firstEvidence);
    expect(stored[2].metadata).toMatchObject({ importAdmission: { sourceDigestMatched: false, scanStatus: 'clean' } });
    expect(await readAllowed(stored[2].id as string)).toBe(true);
  });

  it('does not admit a digest-and-clean label without an accepted source-matching intake/version', async () => {
    await q(`UPDATE ue_imported_document_evidence SET verification_state='digest_verified',verified_digest=$1,byte_size=$2,
      verified_by=$3,verified_at=now(),scan_state='clean'`, [sha(BYTES), BYTES.length, USER]);
    expect(await readAllowed((await versions())[0].id as string)).toBe(false);
    const id = randomUUID();
    await q(`INSERT INTO document_versions (id,organization_id,document_id,version_no,storage_key,content_hash,uploaded_by,metadata)
      VALUES ($1,$2,$3,2,$4,$5,$6,$7)`, [id, ORG, DOC, `documents/${ORG}/manual.pdf`, sha(BYTES), USER,
      JSON.stringify({ importAdmission: { evidenceId: (await evidence()).id, intakeId: randomUUID(), scanStatus: 'clean', scanEngine: 'clamav' } })]);
    expect(await readAllowed(id)).toBe(false);
  });
});
