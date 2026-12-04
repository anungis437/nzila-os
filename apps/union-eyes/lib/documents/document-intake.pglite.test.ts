// Temporary document intake (Contract 1) and repository create/version acceptance (Contract 2) against real PostgreSQL
// semantics (PGlite): the actual platform migration 0022 (its CHECKs, unique indexes and plpgsql guard triggers), real
// transactions and row locks, real audit persistence, and fault injection at the audit table. Only the object store,
// the case kernel and the session are stood in for. PGlite has no runtime roles, so row-level security is not
// exercised here; tenant isolation is asserted through the explicit organization predicates every query carries.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { sql } from 'drizzle-orm';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const USER = 'member-1';
const OTHER = 'member-2';

const state = vi.hoisted(() => ({
  db: null as unknown,
  blobs: new Map<string, Buffer>(),
  removed: [] as string[],
  putFails: false,
  removeFails: false,
  readBounds: [] as number[],
  afterStorageRead: null as null | ((key: string) => void | Promise<void>),
  kernelReads: [] as Array<{caseId: string; canViewCase: boolean; canModifyDocuments: boolean; canUploadDocuments: boolean}>,
  afterKernelRead: null as null | (() => void),
  caseOverrides: new Map<string, Partial<{isPrimaryOwner: boolean; canViewCase: boolean; canViewPrivateDocuments: boolean; canModifyDocuments: boolean; canUploadDocuments: boolean}>>(),
  caseAuthority: { isPrimaryOwner: false, canViewCase: true, canViewPrivateDocuments: false, canModifyDocuments: false, canUploadDocuments: false },
  storage: null as unknown as {
    put: (key: string, bytes: Buffer, type: string) => Promise<void>;
    read: (key: string, maxBytes: number) => Promise<Buffer>;
    remove: (key: string) => Promise<void>;
  },
}));

state.storage = {
  put: async (key, bytes) => {
    if (state.putFails) throw new Error('scanner unavailable');
    state.blobs.set(key, bytes);
  },
  // Like readBlobBounded: the size is checked before anything is read, and an object over the bound is refused.
  read: async (key, maxBytes) => {
    state.readBounds.push(maxBytes);
    const blob = state.blobs.get(key);
    if (!blob) throw new Error('BlobNotFound');
    if (blob.length > maxBytes) throw Object.assign(new Error('too large'), { name: 'BlobTooLargeError' });
    await state.afterStorageRead?.(key);
    return blob;
  },
  remove: async (key) => {
    state.removed.push(key);
    if (state.removeFails) throw new Error('storage unavailable documents/secret/path');
    state.blobs.delete(key);
  },
};

vi.mock('@/lib/api/framework', async () => (await import('@/app/api/__tests__/support/with-api-stub')).frameworkModule);
vi.mock('@/lib/security/clamav', () => ({ scanBufferWithClamAV: async () => ({ status: 'clean', engine: 'clamav', scannedAt: new Date().toISOString() }) }));
// The canonical authority kernel is qualified by its own PGlite suites; here its decision boundary is driven from test state so
// each acceptance step's recheck (after storage waits, inside replays) is observable. Denials keep the kernel's 404/403 shape.
const kernelCase = (caseId: string) => {
  const decision = {...state.caseAuthority, ...state.caseOverrides.get(caseId)};
  state.kernelReads.push({caseId, canViewCase: decision.canViewCase, canModifyDocuments: decision.canModifyDocuments, canUploadDocuments: decision.canUploadDocuments});
  state.afterKernelRead?.();
  return decision;
};
vi.mock('@/lib/documents/case-document-write', async original => {
  const actual = await original<typeof import('@/lib/documents/case-document-write')>();
  const {ApiError} = await import('@/lib/api/errors');
  const requireDocumentCaseWriteIn: typeof actual.requireDocumentCaseWriteIn = async (_tx, _actor, target, _documentIds = [], operation = 'upload') => {
    const decision = kernelCase(target.id);
    if (!decision.canViewCase || !(operation === 'upload' ? decision.canUploadDocuments : decision.canModifyDocuments)) throw ApiError.notFound('Case');
    if (operation === 'relabel' && !decision.isPrimaryOwner) throw ApiError.forbidden('Only the primary owner of the linked case can change this document label');
    return {kind: target.kind, id: target.id} as Awaited<ReturnType<typeof actual.requireDocumentCaseWriteIn>>;
  };
  const requireExistingCaseDocumentWriteIn: typeof actual.requireExistingCaseDocumentWriteIn = async (tx, actor, documentId, operation = 'modify') => {
    const links = (await (await import('@/lib/authority/store/route-adapter')).drizzleExecutor(tx).query<{linked_entity_type: string; linked_entity_id: string}>(`SELECT linked_entity_type::text,linked_entity_id::text FROM public.document_links WHERE organization_id=$1::uuid AND document_id=$2::uuid`, [actor.organizationId, documentId])).rows;
    let target: Awaited<ReturnType<typeof actual.resolveDocumentCaseLinkIn>> = null;
    for (const link of links) {
      const found = await actual.resolveDocumentCaseLinkIn(tx, actor, {linkedEntityType: link.linked_entity_type, linkedEntityId: link.linked_entity_id});
      if (found) {
        if (target || links.length !== 1) throw ApiError.conflict('The document requires one unambiguous case link.');
        target = found;
      }
    }
    if (target) await requireDocumentCaseWriteIn(tx, actor, target, [documentId], operation);
    return target;
  };
  return {...actual, requireDocumentCaseWriteIn, requireExistingCaseDocumentWriteIn};
});
vi.mock('@/lib/documents/case-document-read', async original => {
  const actual = await original<typeof import('@/lib/documents/case-document-read')>();
  const caseDocumentReadDecisionsIn: typeof actual.caseDocumentReadDecisionsIn = async (tx, actor, documentIds) => {
    const decisions = new Map<string, {effect: 'allow' | 'deny'}>();
    for (const documentId of [...new Set(documentIds)].sort()) {
      const cases = (await (await import('@/lib/authority/store/route-adapter')).drizzleExecutor(tx).query<{id: string}>(`SELECT linked_entity_id::text AS id FROM public.document_links WHERE organization_id=$1::uuid AND document_id=$2::uuid ORDER BY 1`, [actor.organizationId, documentId])).rows;
      decisions.set(documentId, {effect: cases.length && cases.every(row => kernelCase(row.id).canViewCase) ? 'allow' : 'deny'});
    }
    return decisions as Awaited<ReturnType<typeof actual.caseDocumentReadDecisionsIn>>;
  };
  return {...actual, caseDocumentReadDecisionsIn, caseDocumentReadAllowedIn: async (tx, actor, documentId) => (await caseDocumentReadDecisionsIn(tx, actor, [documentId])).get(documentId)?.effect === 'allow'};
});
vi.mock('@/lib/api-auth-guard', () => ({ hasMinRole: async (role: string) => role === 'member' }));
vi.mock('@/db/db', () => ({
  db: new Proxy({}, {
    get(_target, property) {
      const database = state.db as Record<PropertyKey, unknown> | null;
      const value = database ? database[property] : undefined;
      return typeof value === 'function' ? value.bind(database) : value;
    },
  }),
}));
vi.mock('@/lib/db/with-rls-context', () => {
  const run = async (work: (tx: unknown) => Promise<unknown>) =>
    (state.db as { transaction: (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown> }).transaction(async (tx) => { await (tx as {execute:(statement:unknown)=>Promise<unknown>}).execute(sql`SELECT set_config('app.current_user_id',${USER},true)`); return work(tx); });
  return {
    withRLSContext: async (_context: unknown, work: (tx: unknown) => Promise<unknown>) => run(work),
    withSystemContext: async (work: (tx: unknown) => Promise<unknown>) => run(work),
  };
});
vi.mock('@/lib/services/case-access-service', () => ({
  getEffectiveCaseAccess: async ({ grievanceId }: {grievanceId: string}) => {
    const decision = {...state.caseAuthority, ...state.caseOverrides.get(grievanceId)};
    state.kernelReads.push({caseId: grievanceId, canViewCase: decision.canViewCase, canModifyDocuments: decision.canModifyDocuments, canUploadDocuments: decision.canUploadDocuments});
    state.afterKernelRead?.();
    return decision;
  },
}));
vi.mock('@/lib/documents/intake-storage', () => ({ blobIntakeStorage: state.storage }));
vi.mock('@/lib/blob-client', () => ({
  generateSasUrl: async (container: string, path: string) => `https://uestore.blob.core.windows.net/${container}/${path}?sig=test`,
  downloadBuffer: async (_container: string, path: string) => {
    const blob = state.blobs.get(path);
    if (!blob) throw new Error('BlobNotFound');
    return blob;
  },
  computeSha256: (buffer: Buffer) => createHash('sha256').update(buffer).digest('hex'),
}));

const lifecycle = await import('@/lib/documents/intake-lifecycle');
const { POST: createDocument, GET: listDocuments } = await import('@/app/api/documents/repository/route');
const { GET: readDocument, PATCH: changeLabel } = await import('@/app/api/documents/repository/[id]/route');
const { POST: appendVersion } = await import('@/app/api/documents/repository/[id]/versions/route');
const { createDocumentDatabase, resetDocumentDatabase } = await import('@/lib/documents/test-support/pglite-document-database');
const stub = await import('@/app/api/__tests__/support/with-api-stub');

const { openIntake, checkIntakeForAcceptance, bindIntakeInTx, cancelIntake, expireDueIntakes, finalizeIntakeObjects, runIntakeReaper, countAbandonedIntakeObjects, IntakeConflictError, INTAKE_MAX_DELETION_ATTEMPTS } = lifecycle;

let pg: PGlite;
const q = (text: string, params: unknown[] = []) => pg.query(text, params);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sha = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
const database = () => state.db as ReturnType<typeof drizzle> & { transaction: ReturnType<typeof drizzle>['transaction'] };
const minutes = (n: number) => n * 60_000;

const auditActions = async () => (await q(`SELECT action FROM audit_security.audit_logs`)).rows.map((row) => (row as { action: string }).action).sort();
const failAudit = async (action: string) => { await q(`INSERT INTO audit_fault_actions(action) VALUES ($1)`, [action]); };
const intakeRow = async (intakeId: string) => (await q(`SELECT * FROM document_intakes WHERE id = $1`, [intakeId])).rows[0] as Record<string, unknown>;

async function addDocument(docId: string, org = ORG_A, uploadedBy = USER) {
  await q(
    `INSERT INTO documents (id, organization_id, title, name, filename, file_url, file_type, mime_type, privacy_label, uploaded_by, status)
     VALUES ($1, $2, 'T', 'T', 'f.pdf', 'https://uestore.blob.core.windows.net/union-eyes/legacy', 'pdf', 'application/pdf', 'team_confidential', $3, 'active')`,
    [docId, org, uploadedBy],
  );
}

const open = (bytes: string | Buffer, extra: Partial<Parameters<typeof openIntake>[0]> = {}) =>
  openIntake(
    { organizationId: ORG_A, userId: USER, operation: 'create_document', filename: 'a.pdf', mimeType: 'application/pdf', bytes: Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes), ...extra },
    state.storage,
  );

async function openOk(bytes: string | Buffer, extra: Partial<Parameters<typeof openIntake>[0]> = {}) {
  const result = await open(bytes, extra);
  if (!result.ok) throw new Error(`intake not opened: ${result.kind}`);
  const row = await intakeRow(result.intake.intakeId);
  return { view: result.intake, key: row.storage_key as string, hash: row.content_hash as string };
}

/** What the create/version routes do in their transaction: a version that holds the key, then the bind. */
const acceptInTx = (intakeId: string, docId: string, versionNo = 1, org = ORG_A, user = USER) =>
  database().transaction(async (tx) => {
    // Inside the transaction every statement must go through tx: PGlite serialises on one connection.
    const rows = (await tx.execute(sql`SELECT storage_key, content_hash FROM document_intakes WHERE id = ${intakeId}`)) as unknown as { rows: Array<{ storage_key: string; content_hash: string }> };
    const row = rows.rows[0];
    const versionId = crypto.randomUUID();
    await tx.execute(sql`INSERT INTO document_versions (id, organization_id, document_id, version_no, storage_key, content_hash, uploaded_by)
                         VALUES (${versionId}, ${org}, ${docId}, ${versionNo}, ${row.storage_key}, ${row.content_hash}, ${user})`);
    await bindIntakeInTx(tx as never, { organizationId: org, userId: user, intakeId, documentId: docId, versionId });
    return versionId;
  });

// The wrapper resolves the caller (a member of organization A) and the route params.
const asMember = (user: string) => {
  stub.resetCaller();
  stub.caller.organizationId = ORG_A;
  stub.caller.userId = user;
  stub.caller.role = 'member';
};
const post = (body: Record<string, unknown>, user = USER) => {
  asMember(user);
  return createDocument(new Request('https://t.test/api/documents/repository', { method: 'POST', body: JSON.stringify(body) }));
};
const append = (docId: string, body: Record<string, unknown>, user = USER) => {
  asMember(user);
  return appendVersion(new Request(`https://t.test/api/documents/repository/${docId}/versions`, { method: 'POST', body: JSON.stringify(body) }), { params: { id: docId } });
};
const createBody = (intakeId: string, extra: Record<string, unknown> = {}) => ({
  title: 'Filed', filename: 'a.pdf', intakeId, documentType: 'ocr_upload', privacyLabel: 'team_confidential', ...extra,
});

beforeAll(async () => {
  process.env.AZURE_STORAGE_ACCOUNT_NAME = 'uestore';
  delete process.env.UE_CANONICAL_BOOTSTRAP_V2;
  pg = await createDocumentDatabase();
  state.db = drizzle(pg);
});

afterAll(async () => { await pg.close(); });

beforeEach(async () => {
  await resetDocumentDatabase(pg);
  state.blobs.clear();
  state.removed.length = 0;
  state.putFails = false;
  state.removeFails = false;
  state.afterStorageRead = null;
  state.kernelReads.length = 0;
  state.afterKernelRead = null;
  state.caseOverrides.clear();
  state.caseAuthority = { isPrimaryOwner: false, canViewCase: true, canViewPrivateDocuments: false, canModifyDocuments: false, canUploadDocuments: false };
});

describe('intake open', () => {
  it('records the row before the object, under a server-issued key the client never sees', async () => {
    const { view, key, hash } = await openOk('hello');
    const row = await intakeRow(view.intakeId);
    expect(row).toMatchObject({ status: 'open', object_state: 'present', principal_user_id: USER, organization_id: ORG_A, operation: 'create_document', mime_type: 'application/pdf' });
    expect(Number(row.size_bytes)).toBe(5);
    expect(hash).toBe(sha('hello'));
    expect(key).toMatch(new RegExp(`^documents/${ORG_A}/intake/${view.intakeId}/[0-9a-f]{16}$`));
    expect(state.blobs.get(key)?.toString()).toBe('hello');
    expect(JSON.stringify(view)).not.toContain(key);
    expect(Object.keys(view)).not.toContain('storageKey');
    expect(await auditActions()).toEqual(['document.intake.open']);
  });

  it('closes the row when the object cannot be stored, so nothing can ever accept it', async () => {
    state.putFails = true;
    const result = await open('bytes');
    expect(result).toMatchObject({ ok: false, kind: 'upload_failed' });
    const [row] = (await q(`SELECT status, object_state FROM document_intakes`)).rows as Array<{ status: string; object_state: string }>;
    expect(row).toEqual({ status: 'cancelled', object_state: 'deleted' });
    expect(state.blobs.size).toBe(0);
    expect(await auditActions()).toEqual(['document.intake.cancel', 'document.intake.open']);
  });

  it('stores no object when the audit record cannot be written', async () => {
    await failAudit('document.intake.open');
    await expect(open('bytes')).rejects.toThrow();
    expect((await q(`SELECT 1 FROM document_intakes`)).rows).toHaveLength(0);
    expect(state.blobs.size).toBe(0);
  });

  it('rejects empty files and a target that does not match the operation', async () => {
    expect(await open(Buffer.alloc(0))).toMatchObject({ ok: false, kind: 'invalid' });
    expect(await open('x', { operation: 'append_version' })).toMatchObject({ ok: false, kind: 'invalid' });
    expect(await open('x', { operation: 'create_document', targetDocumentId: id(1) })).toMatchObject({ ok: false, kind: 'invalid' });
  });
});

describe('acceptance check', () => {
  const check = (intakeId: string, extra: Record<string, unknown> = {}) =>
    checkIntakeForAcceptance({ organizationId: ORG_A, userId: USER, intakeId, operation: 'create_document', ...extra }, state.storage);

  it('accepts the principal’s own open intake whose object is unchanged', async () => {
    const { view } = await openOk('hello');
    expect(await check(view.intakeId)).toMatchObject({ ok: true, replay: false });
  });

  it('treats another principal’s or another organization’s intake as not found', async () => {
    const { view } = await openOk('hello');
    expect(await check(view.intakeId, { userId: OTHER })).toEqual({ ok: false, kind: 'not_found' });
    expect(await check(view.intakeId, { organizationId: ORG_B })).toEqual({ ok: false, kind: 'not_found' });
    expect(await check(id(404))).toEqual({ ok: false, kind: 'not_found' });
  });

  it('refuses a different operation or target', async () => {
    const { view } = await openOk('hello');
    expect(await check(view.intakeId, { operation: 'append_version', targetDocumentId: id(1) })).toEqual({ ok: false, kind: 'operation_mismatch' });
  });

  // DEF-0B8-FED-EXTERNAL-UPLOAD-ATTACHES-ANY-ORGANIZATION-BLOB-TO-GRIEVANCE: an intake opened for one matter is accepted for that matter only.
  it('accepts an intake opened for a matter only for that matter, and never where no matter is named', async () => {
    const matter = { type: 'grievance', id: id(77) };
    const { view } = await openOk('hello', { matter });
    expect(await intakeRow(view.intakeId)).toMatchObject({ matter_type: 'grievance', matter_id: id(77) });
    expect(await check(view.intakeId, { matter })).toMatchObject({ ok: true, replay: false });
    expect(await check(view.intakeId, { matter: { type: 'grievance', id: id(78) } })).toEqual({ ok: false, kind: 'operation_mismatch' });
    expect(await check(view.intakeId)).toEqual({ ok: false, kind: 'operation_mismatch' });
    const plain = await openOk('plain');
    expect(await check(plain.view.intakeId, { matter })).toEqual({ ok: false, kind: 'operation_mismatch' });
  });

  it('the database refuses moving an intake to another matter, and a matter type without an id', async () => {
    const { view } = await openOk('hello', { matter: { type: 'grievance', id: id(77) } });
    await expect(q(`UPDATE document_intakes SET matter_id = $2 WHERE id = $1`, [view.intakeId, id(78)])).rejects.toThrow();
    await expect(q(
      `INSERT INTO document_intakes (id, organization_id, principal_user_id, operation, storage_key, original_filename, mime_type, size_bytes, content_hash, expires_at, matter_type)
       VALUES ($1, $2, 'u', 'create_document', $3, 'a.pdf', 'application/pdf', 1, $4, now() + interval '10 minutes', 'grievance')`,
      [id(90), ORG_A, `documents/${ORG_A}/intake/${id(90)}/x`, 'a'.repeat(64)],
    )).rejects.toThrow();
  });

  it('refuses an expired intake and one whose object was replaced or removed', async () => {
    const old = await openOk('old', { now: new Date(Date.now() - minutes(120)) });
    expect(await check(old.view.intakeId)).toMatchObject({ ok: false, kind: 'expired' });

    const swapped = await openOk('original');
    state.blobs.set(swapped.key, Buffer.from('substituted'));
    expect(await check(swapped.view.intakeId)).toEqual({ ok: false, kind: 'object_changed' });

    const gone = await openOk('gone');
    state.blobs.delete(gone.key);
    expect(await check(gone.view.intakeId)).toEqual({ ok: false, kind: 'object_missing' });
  });

  // DEF-0B8-FED-EXTERNAL-UPLOAD-CLIENT-CLAIMED-TYPE-SIZE-NO-SCAN-WHOLE-BLOB-READ: the object is read with the recorded size as its bound.
  it('reads the object bounded by the recorded size, and refuses one that has grown without reading it whole', async () => {
    const grown = await openOk('small');
    state.readBounds = [];
    state.blobs.set(grown.key, Buffer.alloc(10 * 1024 * 1024, 1));
    expect(await check(grown.view.intakeId)).toEqual({ ok: false, kind: 'object_changed' });
    expect(state.readBounds).toEqual([Buffer.byteLength('small')]);
  });
});

describe('acceptance binds atomically, once', () => {
  it('binds the intake to the version that holds its object and writes the audit record', async () => {
    await addDocument(id(1));
    const { view } = await openOk('hello');
    const versionId = await acceptInTx(view.intakeId, id(1));
    expect(await intakeRow(view.intakeId)).toMatchObject({ status: 'accepted', object_state: 'attached', accepted_document_id: id(1), accepted_version_id: versionId });
    expect(await auditActions()).toEqual(['document.intake.accept', 'document.intake.open']);
  });

  it('returns the original result to a replay without writing again', async () => {
    await addDocument(id(1));
    const { view } = await openOk('hello');
    await acceptInTx(view.intakeId, id(1));
    const replay = await checkIntakeForAcceptance({ organizationId: ORG_A, userId: USER, intakeId: view.intakeId, operation: 'create_document' }, state.storage);
    expect(replay).toMatchObject({ ok: true, replay: true });
  });

  it('lets exactly one of two concurrent acceptances win and rolls the loser back completely', async () => {
    await addDocument(id(1));
    await addDocument(id(2));
    const { view } = await openOk('hello');
    const outcomes = await Promise.allSettled([acceptInTx(view.intakeId, id(1)), acceptInTx(view.intakeId, id(2))]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const loser = outcomes.find((outcome) => outcome.status === 'rejected') as PromiseRejectedResult;
    // The conflict is either the application's (row no longer open) or the database's (unique key / guard trigger).
    expect(loser.reason).toBeTruthy();
    expect((await q(`SELECT 1 FROM document_versions`)).rows).toHaveLength(1);
    expect((await q(`SELECT 1 FROM audit_security.audit_logs WHERE action = 'document.intake.accept'`)).rows).toHaveLength(1);
  });

  it('refuses a second acceptance with the application error and leaves nothing behind', async () => {
    await addDocument(id(1));
    await addDocument(id(2));
    const { view } = await openOk('hello');
    await acceptInTx(view.intakeId, id(1));
    await expect(
      database().transaction(async (tx) => {
        await bindIntakeInTx(tx as never, { organizationId: ORG_A, userId: USER, intakeId: view.intakeId, documentId: id(2), versionId: id(9) });
      }),
    ).rejects.toBeInstanceOf(IntakeConflictError);
  });

  it('rolls the version and the binding back when the acceptance audit cannot be written', async () => {
    await addDocument(id(1));
    const { view } = await openOk('hello');
    await failAudit('document.intake.accept');
    await expect(acceptInTx(view.intakeId, id(1))).rejects.toThrow();
    expect(await intakeRow(view.intakeId)).toMatchObject({ status: 'open', object_state: 'present', accepted_version_id: null });
    expect((await q(`SELECT 1 FROM document_versions`)).rows).toHaveLength(0);
  });

  it('cannot cancel an accepted intake, and cannot accept a cancelled one', async () => {
    await addDocument(id(1));
    const accepted = await openOk('a');
    await acceptInTx(accepted.view.intakeId, id(1));
    expect(await cancelIntake({ organizationId: ORG_A, userId: USER, intakeId: accepted.view.intakeId })).toEqual({ ok: false, kind: 'accepted' });

    const cancelled = await openOk('b');
    expect(await cancelIntake({ organizationId: ORG_A, userId: USER, intakeId: cancelled.view.intakeId })).toMatchObject({ ok: true, changed: true });
    await expect(acceptInTx(cancelled.view.intakeId, id(1), 2)).rejects.toBeInstanceOf(IntakeConflictError);
    expect((await q(`SELECT 1 FROM document_versions`)).rows).toHaveLength(1);
  });

  it('lets only the principal cancel, and cancelling twice changes nothing', async () => {
    const { view } = await openOk('a');
    expect(await cancelIntake({ organizationId: ORG_A, userId: OTHER, intakeId: view.intakeId })).toEqual({ ok: false, kind: 'not_found' });
    expect(await cancelIntake({ organizationId: ORG_B, userId: USER, intakeId: view.intakeId })).toEqual({ ok: false, kind: 'not_found' });
    expect(await cancelIntake({ organizationId: ORG_A, userId: USER, intakeId: view.intakeId })).toMatchObject({ ok: true, changed: true });
    expect(await cancelIntake({ organizationId: ORG_A, userId: USER, intakeId: view.intakeId })).toMatchObject({ ok: true, changed: false });
    expect(state.removed).toEqual([]);
  });
});

describe('database guard (applies to any writer, not only this application)', () => {
  const rejects = async (statement: string, params: unknown[] = []) => {
    let failed = false;
    try { await q(statement, params); } catch { failed = true; }
    expect(failed, statement).toBe(true);
  };

  it('keeps an accepted intake terminal and its object attached', async () => {
    await addDocument(id(1));
    const { view } = await openOk('a');
    await acceptInTx(view.intakeId, id(1));
    await rejects(`UPDATE document_intakes SET status = 'cancelled', cancelled_at = now(), object_state = 'deleted', accepted_at = NULL, accepted_document_id = NULL, accepted_version_id = NULL WHERE id = $1`, [view.intakeId]);
    await rejects(`UPDATE document_intakes SET object_state = 'deletion_pending' WHERE id = $1`, [view.intakeId]);
    await rejects(`DELETE FROM document_intakes WHERE id = $1`, [view.intakeId]);
    expect(await intakeRow(view.intakeId)).toMatchObject({ status: 'accepted', object_state: 'attached' });
  });

  it('refuses an acceptance by a version that does not hold the intake’s object and checksum', async () => {
    await addDocument(id(1));
    const { view, key } = await openOk('a');
    const foreignVersion = crypto.randomUUID();
    await q(`INSERT INTO document_versions (id, organization_id, document_id, version_no, storage_key, content_hash, uploaded_by) VALUES ($1, $2, $3, 1, $4, $5, $6)`,
      [foreignVersion, ORG_A, id(1), `documents/${ORG_A}/somewhere/else`, sha('other'), USER]);
    await rejects(`UPDATE document_intakes SET status = 'accepted', object_state = 'attached', accepted_at = now(), accepted_document_id = $2, accepted_version_id = $3 WHERE id = $1`, [view.intakeId, id(1), foreignVersion]);

    const sameKeyOtherHash = crypto.randomUUID();
    await q(`INSERT INTO document_versions (id, organization_id, document_id, version_no, storage_key, content_hash, uploaded_by) VALUES ($1, $2, $3, 2, $4, $5, $6)`,
      [sameKeyOtherHash, ORG_A, id(1), key, sha('tampered'), USER]);
    await rejects(`UPDATE document_intakes SET status = 'accepted', object_state = 'attached', accepted_at = now(), accepted_document_id = $2, accepted_version_id = $3 WHERE id = $1`, [view.intakeId, id(1), sameKeyOtherHash]);
    expect(await intakeRow(view.intakeId)).toMatchObject({ status: 'open' });
  });

  it('refuses an intake whose key is not the server-issued key for its id, or whose identity is edited', async () => {
    const { view } = await openOk('a');
    await rejects(
      `INSERT INTO document_intakes (id, organization_id, principal_user_id, operation, storage_key, original_filename, mime_type, size_bytes, content_hash, expires_at)
       VALUES (gen_random_uuid(), $1, $2, 'create_document', 'documents/' || $1 || '/anything', 'a', 'application/pdf', 1, $3, now() + interval '5 minutes')`,
      [ORG_A, USER, sha('x')],
    );
    await rejects(`UPDATE document_intakes SET storage_key = storage_key || 'x' WHERE id = $1`, [view.intakeId]);
    await rejects(`UPDATE document_intakes SET principal_user_id = 'someone-else' WHERE id = $1`, [view.intakeId]);
    await rejects(`UPDATE document_intakes SET expires_at = expires_at + interval '5 minutes' WHERE id = $1`, [view.intakeId]);
  });

  it('refuses to mark an object deleted while any version references it', async () => {
    await addDocument(id(1));
    const { view, key } = await openOk('a');
    await cancelIntake({ organizationId: ORG_A, userId: USER, intakeId: view.intakeId });
    await q(`INSERT INTO document_versions (id, organization_id, document_id, version_no, storage_key, content_hash, uploaded_by) VALUES (gen_random_uuid(), $1, $2, 1, $3, $4, $5)`,
      [ORG_A, id(1), key, sha('a'), USER]);
    await rejects(`UPDATE document_intakes SET object_state = 'deleted' WHERE id = $1`, [view.intakeId]);
  });

  it('does not let an open intake claim to be attached or deleted, or expire early', async () => {
    const { view } = await openOk('a');
    await rejects(`UPDATE document_intakes SET object_state = 'deleted' WHERE id = $1`, [view.intakeId]);
    await rejects(`UPDATE document_intakes SET status = 'expired', expired_at = now() WHERE id = $1`, [view.intakeId]);
  });
});

describe('expiry and abandoned-upload reconciliation', () => {
  it('expires lapsed intakes, deletes only their exact objects and never touches accepted or live ones', async () => {
    await addDocument(id(1));
    const lapsed = await openOk('lapsed', { now: new Date(Date.now() - minutes(120)) });
    const live = await openOk('live');
    const accepted = await openOk('accepted', { now: new Date(Date.now() - minutes(10)) });
    await acceptInTx(accepted.view.intakeId, id(1));

    const report = await runIntakeReaper(state.storage);
    expect(report).toEqual({ expired: 1, objectsDeleted: 1, deletionFailed: 0, skipped: 0, abandoned: 0 });
    expect(state.removed).toEqual([lapsed.key]);
    expect(state.blobs.has(live.key)).toBe(true);
    expect(state.blobs.has(accepted.key)).toBe(true);
    expect(await intakeRow(lapsed.view.intakeId)).toMatchObject({ status: 'expired', object_state: 'deleted' });
    expect(await intakeRow(live.view.intakeId)).toMatchObject({ status: 'open', object_state: 'present' });
    expect(await intakeRow(accepted.view.intakeId)).toMatchObject({ status: 'accepted', object_state: 'attached' });
    expect(await auditActions()).toEqual(expect.arrayContaining(['document.intake.expire', 'document.intake.object_deleted']));
  });

  it('records a failed storage deletion without losing the object’s identity, then retries it', async () => {
    const lapsed = await openOk('lapsed', { now: new Date(Date.now() - minutes(120)) });
    await expireDueIntakes();
    state.removeFails = true;
    expect(await finalizeIntakeObjects(state.storage)).toEqual({ objectsDeleted: 0, deletionFailed: 1, skipped: 0 });
    const failed = await intakeRow(lapsed.view.intakeId);
    expect(failed).toMatchObject({ object_state: 'deletion_failed', deletion_attempts: 1 });
    // The message is stored for operators, with any storage path removed.
    expect(String(failed.deletion_error)).not.toContain('documents/secret');
    expect(state.blobs.has(lapsed.key)).toBe(true);

    // Not retried immediately.
    state.removeFails = false;
    expect(await finalizeIntakeObjects(state.storage)).toEqual({ objectsDeleted: 0, deletionFailed: 0, skipped: 0 });
    const later = new Date(Date.now() + minutes(10));
    expect(await finalizeIntakeObjects(state.storage, { now: later })).toEqual({ objectsDeleted: 1, deletionFailed: 0, skipped: 0 });
    expect(await intakeRow(lapsed.view.intakeId)).toMatchObject({ object_state: 'deleted', deletion_error: null });
    expect(state.blobs.has(lapsed.key)).toBe(false);
  });

  it('gives up after the attempt bound instead of retrying forever', async () => {
    const lapsed = await openOk('lapsed', { now: new Date(Date.now() - minutes(120)) });
    await expireDueIntakes();
    state.removeFails = true;
    for (let attempt = 0; attempt < INTAKE_MAX_DELETION_ATTEMPTS + 2; attempt += 1) {
      await finalizeIntakeObjects(state.storage, { now: new Date(Date.now() + minutes(10 * (attempt + 1))) });
    }
    expect(await intakeRow(lapsed.view.intakeId)).toMatchObject({ object_state: 'deletion_failed', deletion_attempts: INTAKE_MAX_DELETION_ATTEMPTS });
    // Nothing retries it any more, so the run reports it (disclosed addition).
    expect(await countAbandonedIntakeObjects()).toBe(1);
    expect(await runIntakeReaper(state.storage, { now: new Date(Date.now() + minutes(10 * 100)) })).toMatchObject({ abandoned: 1 });
  });

  it('is safe to run twice and resumes an interrupted deletion', async () => {
    const lapsed = await openOk('lapsed', { now: new Date(Date.now() - minutes(120)) });
    await expireDueIntakes();
    // A crash after the claim leaves the row deletion_pending.
    await q(`UPDATE document_intakes SET object_state = 'deletion_pending', deletion_attempted_at = now() - interval '1 hour' WHERE id = $1`, [lapsed.view.intakeId]);
    expect(await runIntakeReaper(state.storage)).toMatchObject({ objectsDeleted: 1 });
    expect(await runIntakeReaper(state.storage)).toEqual({ expired: 0, objectsDeleted: 0, deletionFailed: 0, skipped: 0, abandoned: 0 });
  });

  it('skips, and never deletes, an object that a version references even if its intake lapsed', async () => {
    await addDocument(id(1));
    const lapsed = await openOk('lapsed', { now: new Date(Date.now() - minutes(120)) });
    await expireDueIntakes();
    await q(`INSERT INTO document_versions (id, organization_id, document_id, version_no, storage_key, content_hash, uploaded_by) VALUES (gen_random_uuid(), $1, $2, 1, $3, $4, $5)`,
      [ORG_A, id(1), lapsed.key, lapsed.hash, USER]);
    expect(await finalizeIntakeObjects(state.storage)).toEqual({ objectsDeleted: 0, deletionFailed: 0, skipped: 1 });
    expect(state.removed).toEqual([]);
    expect(state.blobs.has(lapsed.key)).toBe(true);
  });

  it('cleans up only the named intake when asked to (a cancel request never reaps anyone else’s objects)', async () => {
    const mine = await openOk('mine', { now: new Date(Date.now() - minutes(120)) });
    const other = await openOk('other', { now: new Date(Date.now() - minutes(120)) });
    await expireDueIntakes();
    expect(await finalizeIntakeObjects(state.storage, { only: { organizationId: ORG_A, intakeId: mine.view.intakeId } })).toEqual({ objectsDeleted: 1, deletionFailed: 0, skipped: 0 });
    expect(state.removed).toEqual([mine.key]);
    expect(state.blobs.has(other.key)).toBe(true);
    expect(await finalizeIntakeObjects(state.storage, { only: { organizationId: ORG_B, intakeId: other.view.intakeId } })).toEqual({ objectsDeleted: 0, deletionFailed: 0, skipped: 0 });
    expect(state.blobs.has(other.key)).toBe(true);
  });

  it('does not expire an intake that was accepted before its expiry was recorded', async () => {
    await addDocument(id(1));
    const { view } = await openOk('a');
    await acceptInTx(view.intakeId, id(1));
    expect(await expireDueIntakes({ now: new Date(Date.now() + minutes(120)) })).toBe(0);
    expect(await intakeRow(view.intakeId)).toMatchObject({ status: 'accepted' });
  });
});

describe('repository create from an intake (mandatory audit in the same transaction)', () => {
  it('creates the document, its first version, the binding and the audit record together', async () => {
    const { view, key, hash } = await openOk('contents');
    const response = await post(createBody(view.intakeId));
    expect(response.status).toBe(200);
    const created = (await response.json()).data;
    expect(created).toMatchObject({ title: 'Filed', mimeType: 'application/pdf', fileSize: 8 });
    const versions = (await q(`SELECT storage_key, content_hash, version_no FROM document_versions WHERE document_id = $1`, [created.id])).rows;
    expect(versions).toEqual([{ storage_key: key, content_hash: hash, version_no: 1 }]);
    expect(await intakeRow(view.intakeId)).toMatchObject({ status: 'accepted', object_state: 'attached', accepted_document_id: created.id });
    expect(await auditActions()).toEqual(['document.intake.accept', 'document.intake.open', 'document.upload']);
  });

  it('uses the server’s record of the file, not what the client claims about it', async () => {
    const { view } = await openOk('contents');
    const response = await post(createBody(view.intakeId, { mimeType: 'image/png', fileSize: 999999 }));
    const created = (await response.json()).data;
    expect(created).toMatchObject({ mimeType: 'application/pdf', fileSize: 8 });
  });

  it('commits no document when the mandatory create audit fails, and leaves the intake open', async () => {
    const { view } = await openOk('contents');
    await failAudit('document.upload');
    // The write and its refused audit are one transaction: the caller is told so (an unexpected fault is a 500), and nothing commits.
    expect((await post(createBody(view.intakeId))).status).toBe(500);
    expect((await q(`SELECT 1 FROM documents`)).rows).toHaveLength(0);
    expect((await q(`SELECT 1 FROM document_versions`)).rows).toHaveLength(0);
    expect(await intakeRow(view.intakeId)).toMatchObject({ status: 'open', object_state: 'present' });
    await q(`DELETE FROM audit_fault_actions`);
    expect((await post(createBody(view.intakeId))).status).toBe(200);
  });

  it('commits no unlinked document without its audit record either', async () => {
    const { view } = await openOk('unlinked actual file');
    await failAudit('document.upload');
    const refused = await post(createBody(view.intakeId));
    expect(refused.status).toBe(500);
    expect((await q(`SELECT 1 FROM documents`)).rows).toHaveLength(0);
  });

  it('answers a replay with the original document and writes nothing twice', async () => {
    const { view } = await openOk('contents');
    const first = (await (await post(createBody(view.intakeId))).json()).data;
    const second = await post(createBody(view.intakeId));
    expect((await second.json()).data).toMatchObject({ id: first.id, replay: true });
    expect((await q(`SELECT 1 FROM documents`)).rows).toHaveLength(1);
    expect((await q(`SELECT 1 FROM document_versions`)).rows).toHaveLength(1);
  });

  it('refuses another principal’s intake, an expired one, a cancelled one and a substituted object', async () => {
    const mine = await openOk('mine');
    expect((await post(createBody(mine.view.intakeId), OTHER)).status).toBe(404);

    const old = await openOk('old', { now: new Date(Date.now() - minutes(120)) });
    expect((await post(createBody(old.view.intakeId))).status).toBe(409);

    const cancelled = await openOk('cancelled');
    await cancelIntake({ organizationId: ORG_A, userId: USER, intakeId: cancelled.view.intakeId });
    expect((await post(createBody(cancelled.view.intakeId))).status).toBe(409);

    state.blobs.set(mine.key, Buffer.from('substituted'));
    expect((await post(createBody(mine.view.intakeId))).status).toBe(409);
    expect((await q(`SELECT 1 FROM documents`)).rows).toHaveLength(0);
  });

  it('refuses an intake opened for a version, and never accepts a client-supplied storage path next to an intake', async () => {
    await addDocument(id(1));
    const forVersion = await openOk('v', { operation: 'append_version', targetDocumentId: id(1) });
    expect((await post(createBody(forVersion.view.intakeId))).status).toBe(409);
    const plain = await openOk('p');
    expect((await post(createBody(plain.view.intakeId, { blobPath: `documents/${ORG_A}/other` }))).status).toBe(400);
  });

  it('refuses to attach an intake object through the client-path route', async () => {
    const { key } = await openOk('contents');
    const response = await post({ title: 'T', filename: 'f.pdf', blobPath: key, documentType: 'x', mimeType: 'application/pdf', privacyLabel: 'team_confidential' });
    expect(response.status).toBe(400);
    expect((await q(`SELECT 1 FROM documents`)).rows).toHaveLength(0);
  });

  it('requires the kernel to allow evidence on the case a document is linked to', async () => {
    const { view } = await openOk('contents');
    const response = await post(createBody(view.intakeId, { linkedEntityType: 'grievance', linkedEntityId: id(7) }));
    expect(response.status).toBe(404);
    expect((await q(`SELECT 1 FROM documents`)).rows).toHaveLength(0);
    expect(await intakeRow(view.intakeId)).toMatchObject({ status: 'open' });
  });
});

describe('version append from an intake', () => {
  it('appends the version, binds the intake and audits in one transaction', async () => {
    await addDocument(id(1));
    const v1 = await openOk('one');
    await acceptInTx(v1.view.intakeId, id(1));
    const next = await openOk('two', { operation: 'append_version', targetDocumentId: id(1) });
    const response = await append(id(1), { intakeId: next.view.intakeId, expectedVersionNo: 1 });
    expect(response.status).toBe(200);
    const version = (await response.json()).data;
    expect(version).toMatchObject({ versionNo: 2, contentHash: next.hash });
    expect(await intakeRow(next.view.intakeId)).toMatchObject({ status: 'accepted', accepted_document_id: id(1), accepted_version_id: version.id });
    expect(await auditActions()).toContain('document.version_append');
  });

  it('commits nothing when the append audit fails, and refuses a stale base', async () => {
    await addDocument(id(1));
    const v1 = await openOk('one');
    await acceptInTx(v1.view.intakeId, id(1));
    const next = await openOk('two', { operation: 'append_version', targetDocumentId: id(1) });
    await failAudit('document.version_append');
    expect((await append(id(1), { intakeId: next.view.intakeId })).status).toBe(500);
    expect((await q(`SELECT 1 FROM document_versions WHERE document_id = $1`, [id(1)])).rows).toHaveLength(1);
    expect(await intakeRow(next.view.intakeId)).toMatchObject({ status: 'open' });
    await q(`DELETE FROM audit_fault_actions`);
    expect((await append(id(1), { intakeId: next.view.intakeId, expectedVersionNo: 5 })).status).toBe(409);
    expect(await intakeRow(next.view.intakeId)).toMatchObject({ status: 'open' });
  });

  it('refuses an intake opened for another document, or by another principal', async () => {
    await addDocument(id(1));
    await addDocument(id(2));
    const forTwo = await openOk('two', { operation: 'append_version', targetDocumentId: id(2) });
    expect((await append(id(1), { intakeId: forTwo.view.intakeId })).status).toBe(409);
    const other = await openOk('x', { operation: 'append_version', targetDocumentId: id(1), userId: OTHER });
    expect((await append(id(1), { intakeId: other.view.intakeId })).status).toBe(404);
    expect((await q(`SELECT 1 FROM document_versions`)).rows).toHaveLength(0);
  });

  it('answers a replay with the original version', async () => {
    await addDocument(id(1));
    const next = await openOk('two', { operation: 'append_version', targetDocumentId: id(1) });
    const first = (await (await append(id(1), { intakeId: next.view.intakeId })).json()).data;
    const again = (await (await append(id(1), { intakeId: next.view.intakeId })).json()).data;
    expect(again).toMatchObject({ id: first.id, replay: true });
    expect((await q(`SELECT 1 FROM document_versions`)).rows).toHaveLength(1);
  });
});


describe('case-link aliases retain case authority throughout repository acceptance and reads', () => {
  it('lists and opens both stored aliases under the same case filter, without another case leaking in', async () => {
    state.caseAuthority = { ...state.caseAuthority, canUploadDocuments: true, canModifyDocuments: true };
    const created: string[] = [];
    for (const linkedEntityType of ['case', 'grievance']) {
      const intake = await openOk(`evidence-${linkedEntityType}`);
      const response = await post(createBody(intake.view.intakeId, { linkedEntityType, linkedEntityId: id(70) }));
      expect(response.status, linkedEntityType).toBe(200);
      const docId = (await response.json()).data.id;
      created.push(docId);
      const detail = await readDocument(new Request(`https://t.test/api/documents/repository/${docId}`), { params: { id: docId } });
      expect(detail.status, linkedEntityType).toBe(200);
      expect((await detail.json()).data).toMatchObject({ linkedEntityType, linkedEntityId: id(70), versions: [expect.objectContaining({ versionNo: 1 })] });
    }
    await addDocument(id(71));
    await q(`INSERT INTO document_links(organization_id,document_id,linked_entity_type,linked_entity_id,linked_by) VALUES($1,$2,'case',$3,$4)`, [ORG_A, id(71), id(72), USER]);
    asMember(USER);
    const result = await listDocuments(new Request(`https://t.test/api/documents/repository?linkedCase=${id(70)}`));
    expect(result.status).toBe(200);
    expect((await result.json()).data.map((row: {id: string}) => row.id).sort()).toEqual(created.sort());

    state.caseAuthority = { ...state.caseAuthority, canViewCase: false, canModifyDocuments: false, canUploadDocuments: false };
    for (const docId of created) {
      expect((await readDocument(new Request(`https://t.test/api/documents/repository/${docId}`), { params: { id: docId } })).status).toBe(403);
    }
    expect((await (await listDocuments(new Request(`https://t.test/api/documents/repository?linkedCase=${id(70)}`))).json()).data).toEqual([]);
  });

  it.each(['case', 'grievance'])('cannot replay a committed version intake or change a label after %s authority is lost', async (linkedEntityType) => {
    state.caseAuthority = { ...state.caseAuthority, canUploadDocuments: true, canModifyDocuments: true };
    const intake = await openOk(`first-${linkedEntityType}`);
    const doc = (await (await post(createBody(intake.view.intakeId, { linkedEntityType, linkedEntityId: id(70) }))).json()).data;
    const next = await openOk('second', { operation: 'append_version', targetDocumentId: doc.id });
    expect((await append(doc.id, { intakeId: next.view.intakeId, expectedVersionNo: 1 })).status).toBe(200);
    expect((await append(doc.id, { intakeId: next.view.intakeId, expectedVersionNo: 1 })).status).toBe(200);
    const before = await auditActions();
    state.caseAuthority = { ...state.caseAuthority, canViewCase: false, canModifyDocuments: false, canUploadDocuments: false };
    expect((await append(doc.id, { intakeId: next.view.intakeId, expectedVersionNo: 1 })).status).toBe(404);
    asMember(USER); stub.caller.role = 'steward';
    // The kernel conceals a case the caller can no longer see: relabel answers exactly as the version append above does.
    expect((await changeLabel(new Request(`https://t.test/api/documents/repository/${doc.id}`, { method: 'PATCH', body: JSON.stringify({privacyLabel: 'public_internal'}) }), {params: {id: doc.id}})).status).toBe(404);
    expect(await auditActions()).toEqual(before);
    expect((await q('SELECT version_no FROM document_versions WHERE document_id=$1 ORDER BY version_no', [doc.id])).rows).toEqual([{version_no: 1}, {version_no: 2}]);
    expect((await q('SELECT privacy_label FROM documents WHERE id=$1', [doc.id])).rows).toEqual([{privacy_label: 'team_confidential'}]);
  });

  it.each([{linkedEntityType: 'case'}, {linkedEntityType: 'grievance'}, {linkedEntityId: id(70)}, {linkedEntityType: 'unknown', linkedEntityId: id(70)}])('rejects a malformed upload link before consuming its intake: %j', async (link) => {
    const intake = await openOk('unconsumed');
    expect((await post(createBody(intake.view.intakeId, link))).status).toBe(400);
    expect(await intakeRow(intake.view.intakeId)).toMatchObject({status: 'open'});
    expect((await q('SELECT id FROM documents')).rows).toHaveLength(0);
  });
});


describe('storage waits and acceptance replay cannot retain a lost case grant', () => {
  const losses = ['canViewCase', 'actionPower'] as const;
  const combinations = (['case', 'grievance'] as const).flatMap(linkedEntityType => losses.map(loss => ({linkedEntityType, loss})));
  const allowCaseDocuments = () => { state.caseAuthority = {...state.caseAuthority, canViewCase: true, canUploadDocuments: true, canModifyDocuments: true}; };

  it.each(combinations)('refuses create after $linkedEntityType $loss is revoked while the intake bytes are checked', async ({linkedEntityType, loss}) => {
    allowCaseDocuments();
    const intake = await openOk('new case evidence');
    const beforeAudits = await auditActions();
    state.afterStorageRead = () => { state.caseAuthority = {...state.caseAuthority, [loss === 'canViewCase' ? 'canViewCase' : 'canUploadDocuments']: false}; };
    expect((await post(createBody(intake.view.intakeId, {linkedEntityType, linkedEntityId: id(70)}))).status).toBe(404);
    expect(state.kernelReads[0]).toMatchObject({caseId: id(70), canViewCase: true, canUploadDocuments: true});
    expect(state.kernelReads.at(-1)?.[loss === 'canViewCase' ? 'canViewCase' : 'canUploadDocuments']).toBe(false);
    expect((await q('SELECT id FROM documents')).rows).toEqual([]);
    expect((await q('SELECT id FROM document_versions')).rows).toEqual([]);
    expect((await q('SELECT id FROM document_links')).rows).toEqual([]);
    expect(await intakeRow(intake.view.intakeId)).toMatchObject({status: 'open', accepted_document_id: null, accepted_version_id: null});
    expect(await auditActions()).toEqual(beforeAudits);
    expect(state.blobs.has(intake.key)).toBe(true);
  });

  it.each(combinations)('refuses version acceptance after $linkedEntityType $loss is revoked while storage is checked', async ({linkedEntityType, loss}) => {
    allowCaseDocuments();
    const first = await openOk('original');
    const doc = (await (await post(createBody(first.view.intakeId, {linkedEntityType, linkedEntityId: id(70)}))).json()).data;
    const next = await openOk('replacement', {operation: 'append_version', targetDocumentId: doc.id});
    const beforeDoc = (await q('SELECT * FROM documents WHERE id=$1', [doc.id])).rows;
    const beforeVersions = (await q('SELECT * FROM document_versions WHERE document_id=$1 ORDER BY version_no', [doc.id])).rows;
    const beforeAudits = await auditActions();
    state.kernelReads.length = 0;
    state.afterStorageRead = () => { state.caseAuthority = {...state.caseAuthority, [loss === 'canViewCase' ? 'canViewCase' : 'canModifyDocuments']: false}; };
    expect((await append(doc.id, {intakeId: next.view.intakeId, expectedVersionNo: 1})).status).toBe(404);
    expect(state.kernelReads[0]).toMatchObject({caseId: id(70), canViewCase: true, canModifyDocuments: true});
    expect(state.kernelReads.at(-1)?.[loss === 'canViewCase' ? 'canViewCase' : 'canModifyDocuments']).toBe(false);
    expect((await q('SELECT * FROM documents WHERE id=$1', [doc.id])).rows).toEqual(beforeDoc);
    expect((await q('SELECT * FROM document_versions WHERE document_id=$1 ORDER BY version_no', [doc.id])).rows).toEqual(beforeVersions);
    expect(await intakeRow(next.view.intakeId)).toMatchObject({status: 'open', accepted_document_id: null, accepted_version_id: null});
    expect(await auditActions()).toEqual(beforeAudits);
  });

  it.each(['case', 'grievance'])('does not let a create-intake replay omit its committed %s case link after revocation', async (linkedEntityType) => {
    allowCaseDocuments();
    const intake = await openOk('committed original');
    const original = (await (await post(createBody(intake.view.intakeId, {linkedEntityType, linkedEntityId: id(70)}))).json()).data;
    // An unchanged grant still permits an idempotent answer, even when the caller drops the link payload.
    const validReplay = await post(createBody(intake.view.intakeId));
    expect(validReplay.status).toBe(200);
    expect((await validReplay.json()).data).toMatchObject({id: original.id, replay: true});
    const before = {audit: await auditActions(), intake: await intakeRow(intake.view.intakeId), documents: (await q('SELECT * FROM documents')).rows, versions: (await q('SELECT * FROM document_versions')).rows, links: (await q('SELECT * FROM document_links')).rows};
    state.caseAuthority = {...state.caseAuthority, canViewCase: false, canUploadDocuments: false, canModifyDocuments: false};
    const replay = await post(createBody(intake.view.intakeId));
    expect(replay.status).toBe(404);
    expect(JSON.stringify(await replay.json())).not.toContain(original.id);
    expect(await auditActions()).toEqual(before.audit);
    expect(await intakeRow(intake.view.intakeId)).toEqual(before.intake);
    expect((await q('SELECT * FROM documents')).rows).toEqual(before.documents);
    expect((await q('SELECT * FROM document_versions')).rows).toEqual(before.versions);
    expect((await q('SELECT * FROM document_links')).rows).toEqual(before.links);
  });

  it.each(['case', 'grievance'])('denies an accepted %s version replay when visibility ends but the stale modification bit remains true', async (linkedEntityType) => {
    allowCaseDocuments();
    const first = await openOk('original');
    const doc = (await (await post(createBody(first.view.intakeId, {linkedEntityType, linkedEntityId: id(70)}))).json()).data;
    const next = await openOk('replacement', {operation: 'append_version', targetDocumentId: doc.id});
    expect((await append(doc.id, {intakeId: next.view.intakeId, expectedVersionNo: 1})).status).toBe(200);
    const before = {audit: await auditActions(), intake: await intakeRow(next.view.intakeId), versions: (await q('SELECT * FROM document_versions ORDER BY version_no')).rows};
    state.caseAuthority = {...state.caseAuthority, canViewCase: false, canModifyDocuments: true};
    const response = await append(doc.id, {intakeId: next.view.intakeId, expectedVersionNo: 1});
    expect(response.status).toBe(404);
    expect(await auditActions()).toEqual(before.audit);
    expect(await intakeRow(next.view.intakeId)).toEqual(before.intake);
    expect((await q('SELECT * FROM document_versions ORDER BY version_no')).rows).toEqual(before.versions);
  });
  it.each(['case', 'grievance'])('cannot replace the committed %s case payload with another authorized case on create replay', async (linkedEntityType) => {
    allowCaseDocuments();
    const intake = await openOk('original case only');
    const original = (await (await post(createBody(intake.view.intakeId, {linkedEntityType, linkedEntityId: id(70)}))).json()).data;
    const beforeAudits = await auditActions();
    const beforeIntake = await intakeRow(intake.view.intakeId);
    state.caseOverrides.set(id(70), {canViewCase: false, canUploadDocuments: false, canModifyDocuments: false});
    state.kernelReads.length = 0;
    const response = await post(createBody(intake.view.intakeId, {linkedEntityType, linkedEntityId: id(71)}));
    expect(response.status).toBe(404);
    expect(state.kernelReads.map(read => read.caseId)).toEqual([id(71), id(70)]);
    expect(state.kernelReads[0]).toMatchObject({canViewCase: true, canUploadDocuments: true});
    expect(state.kernelReads.at(-1)).toMatchObject({canViewCase: false, canUploadDocuments: false});
    expect((await q('SELECT document_id, linked_entity_type, linked_entity_id FROM document_links')).rows).toEqual([{document_id: original.id, linked_entity_type: linkedEntityType, linked_entity_id: id(70)}]);
    expect(await intakeRow(intake.view.intakeId)).toEqual(beforeIntake);
    expect(await auditActions()).toEqual(beforeAudits);
    expect((await q('SELECT id FROM documents')).rows).toEqual([{id: original.id}]);
  });

  it.each(['case', 'grievance'])('rechecks %s authority inside accepted-version replay after its preliminary grant expires', async (linkedEntityType) => {
    allowCaseDocuments();
    const first = await openOk('first version');
    const doc = (await (await post(createBody(first.view.intakeId, {linkedEntityType, linkedEntityId: id(70)}))).json()).data;
    const next = await openOk('second version', {operation: 'append_version', targetDocumentId: doc.id});
    expect((await append(doc.id, {intakeId: next.view.intakeId, expectedVersionNo: 1})).status).toBe(200);
    const before = {audit: await auditActions(), intake: await intakeRow(next.view.intakeId), versions: (await q('SELECT * FROM document_versions ORDER BY version_no')).rows};
    state.kernelReads.length = 0;
    state.afterKernelRead = () => {
      if (state.kernelReads.length === 1) state.caseAuthority = {...state.caseAuthority, canViewCase: false, canModifyDocuments: false};
    };
    expect((await append(doc.id, {intakeId: next.view.intakeId, expectedVersionNo: 1})).status).toBe(404);
    expect(state.kernelReads[0]).toMatchObject({canViewCase: true, canModifyDocuments: true});
    expect(state.kernelReads.at(-1)).toMatchObject({canViewCase: false, canModifyDocuments: false});
    expect(state.kernelReads.length).toBeGreaterThanOrEqual(2);
    expect(await auditActions()).toEqual(before.audit);
    expect(await intakeRow(next.view.intakeId)).toEqual(before.intake);
    expect((await q('SELECT * FROM document_versions ORDER BY version_no')).rows).toEqual(before.versions);
  });

});
