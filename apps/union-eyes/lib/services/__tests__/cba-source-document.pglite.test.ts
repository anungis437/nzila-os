import { createHash } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { sql } from 'drizzle-orm'
import type { PGlite } from '@electric-sql/pglite'
import type { TableDatabase } from '@/app/api/__tests__/support/pglite-tables'
import type { RLSTx } from '@/lib/db/with-rls-context'
import type { CanonicalAuditEntry } from '@/lib/audit/canonical-audit-chain'
type TestTransaction = Parameters<Parameters<TableDatabase['db']['transaction']>[0]>[0]
const state = vi.hoisted(() => ({ db: null as TableDatabase['db'] | null, failAudit: false }))
vi.mock('@/lib/auth/canonical-bootstrap', () => ({ currentStateContextEnabled: () => false }))
vi.mock('@/lib/db/with-rls-context', () => ({
  withRLSContext: async (_scope: unknown, fn: (tx: RLSTx) => Promise<unknown>) => {
    if (!state.db) throw new Error('Test database unavailable')
    return state.db.transaction((tx) => fn(tx as unknown as RLSTx))
  },
}))
vi.mock('@/lib/audit/atomic-audit', () => ({
  persistAtomicAudit: async (tx: TestTransaction, entry: CanonicalAuditEntry) => {
    if (state.failAudit) throw new Error('injected mandatory audit failure')
    await tx.execute(
      sql`INSERT INTO source_audits (action, details) VALUES (${entry.action}, ${JSON.stringify(entry.details)}::jsonb)`,
    )
  },
}))
vi.mock('@/lib/documents/intake-storage', () => ({ blobIntakeStorage: { read: vi.fn() } }))
vi.mock('@/lib/security/clamav', () => ({ scanBufferWithClamAV: vi.fn() }))
const ORG = '11111111-1111-4111-8111-111111111111'
const FOREIGN = '22222222-2222-4222-8222-222222222222'
const CBA = 'cccccccc-0000-4000-8000-000000000001'
const DOC = 'dddddddd-0000-4000-8000-000000000001'
const VERSION = 'dddddddd-0000-4000-8000-000000000002'
const INTAKE = 'dddddddd-0000-4000-8000-000000000003'
const KEY = `documents/${ORG}/intake/${INTAKE}/0123456789abcdef`
const BYTES = Buffer.from('%PDF-1.7\nSynthetic agreement source bytes')
const HASH = createHash('sha256').update(BYTES).digest('hex')
const actor = { organizationId: ORG, userId: 'steward-source' }
const input = { documentId: DOC, versionId: VERSION, expectedCbaVersion: 1 }
let pg: PGlite
const dependencies = () => ({
  read: vi.fn(async () => BYTES),
  scan: vi.fn(async () => ({
    status: 'clean' as const,
    engine: 'clamav' as const,
    scannedAt: '2026-11-29T22:00:00Z',
  })),
})
const cba = async () =>
  (
    await pg.query<{
      version: number
      document_hash: string | null
      document_url: string | null
      structured_data: Record<string, unknown>
    }>(
      'SELECT version, document_hash, document_url, structured_data FROM collective_agreements WHERE id=$1',
      [CBA],
    )
  ).rows[0]

beforeAll(async () => {
  const { createTableDatabase } = await import('@/app/api/__tests__/support/pglite-tables')
  const created = await createTableDatabase(
    [],
    [
      'CREATE SCHEMA user_management',
      'CREATE TABLE user_management.users (user_id text primary key, is_active boolean, lifecycle_state text)',
      'CREATE TABLE user_management.organization_users (user_id text, organization_id uuid, role text, is_active boolean)',
      'CREATE TABLE organization_members (organization_id uuid, user_id text, role text, status text, deleted_at timestamptz)',
      'CREATE TABLE collective_agreements (id uuid primary key, organization_id uuid, version integer default 1, document_hash text, document_url text, structured_data jsonb, updated_at timestamptz default now(), last_modified_by text)',
      "CREATE TABLE documents (id uuid primary key, organization_id uuid, privacy_label text, uploaded_by text, status text default 'active', deleted_at timestamptz)",
      'CREATE TABLE document_versions (id uuid primary key, organization_id uuid, document_id uuid references documents(id), version_no integer, storage_key text, content_hash text)',
      'CREATE TABLE document_intakes (id uuid primary key, organization_id uuid, accepted_document_id uuid, accepted_version_id uuid, storage_key text, content_hash text, status text, object_state text, operation text, target_document_id uuid, size_bytes bigint, mime_type text, matter_type text, matter_id uuid)',
      "CREATE TABLE document_links (id uuid primary key default gen_random_uuid(), organization_id uuid, document_id uuid references documents(id), linked_entity_type text, linked_entity_id uuid, linked_by text, linked_at timestamptz default now(), metadata jsonb default '{}', UNIQUE(document_id,linked_entity_type,linked_entity_id))",
      'CREATE TABLE source_audits (action text, details jsonb)',
    ],
  )
  pg = created.pg
  state.db = created.db
})
afterAll(async () => pg.close())
beforeEach(async () => {
  state.failAudit = false
  await pg.exec(`DELETE FROM user_management.organization_users; DELETE FROM user_management.users; DELETE FROM source_audits; DELETE FROM document_links; DELETE FROM document_intakes; DELETE FROM document_versions; DELETE FROM documents; DELETE FROM collective_agreements; DELETE FROM organization_members;
    INSERT INTO organization_members VALUES ('${ORG}','steward-source','steward','active',NULL);
    INSERT INTO user_management.users VALUES ('steward-source',true,'active'); INSERT INTO user_management.organization_users VALUES ('steward-source','${ORG}','steward',true);
    INSERT INTO collective_agreements(id,organization_id,structured_data,document_url) VALUES ('${CBA}','${ORG}','{"unrelatedMetadata":"preserved"}','https://untrusted.invalid/legacy.pdf');
    INSERT INTO documents(id,organization_id,privacy_label,uploaded_by) VALUES ('${DOC}','${ORG}','public_internal','steward-source');
    INSERT INTO document_versions VALUES ('${VERSION}','${ORG}','${DOC}',1,'${KEY}','${HASH}');
    INSERT INTO document_intakes VALUES ('${INTAKE}','${ORG}','${DOC}','${VERSION}','${KEY}','${HASH}','accepted','attached','create_document',NULL,${BYTES.length},'application/pdf',NULL,NULL);`)
})

describe('agreement source publication from an accepted canonical version', () => {
  it('derives source identity/hash/version from accepted intake, scans bounded bytes and couples CBA/link/audit', async () => {
    const { attachAgreementSource } = await import('../cba-source-document')
    const deps = dependencies()
    const result = await attachAgreementSource(actor, CBA, input, deps)
    expect(result).toMatchObject({
      agreementVersion: 2,
      replay: false,
      source: {
        documentId: DOC,
        versionId: VERSION,
        intakeId: INTAKE,
        contentHash: HASH,
        versionNo: 1,
        scan: { status: 'clean', engine: 'clamav' },
      },
    })
    expect(deps.read).toHaveBeenCalledWith(KEY, BYTES.length)
    expect(deps.scan).toHaveBeenCalledWith(BYTES)
    expect(JSON.stringify(result)).not.toContain(KEY)
    expect(await cba()).toMatchObject({
      version: 2,
      document_hash: HASH,
      document_url: null,
      structured_data: { unrelatedMetadata: 'preserved', proceduralSource: result.source },
    })
    expect(
      (await pg.query('SELECT linked_entity_type,linked_entity_id FROM document_links')).rows,
    ).toEqual([{ linked_entity_type: 'collective_agreement', linked_entity_id: CBA }])
    expect((await pg.query('SELECT action FROM source_audits')).rows).toEqual([
      { action: 'cba.source_document.attach' },
    ])
  })
  it('does not accept a hash, storage key or URL supplied as a source-reference field', async () => {
    const { AttachAgreementSourceSchema } = await import('../cba-source-document')
    for (const extra of [
      { contentHash: HASH },
      { storageKey: KEY },
      { url: 'https://client.invalid' },
    ])
      expect(AttachAgreementSourceSchema.safeParse({ ...input, ...extra }).success).toBe(false)
  })
  it.each(['member', 'platform_lead', 'fed_executive'])(
    'refuses %s without tenant agreement-administration capacity before reading bytes',
    async (role) => {
      await pg.query('UPDATE user_management.organization_users SET role=$1', [role])
      const deps = dependencies()
      const { attachAgreementSource } = await import('../cba-source-document')
      await expect(attachAgreementSource(actor, CBA, input, deps)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      })
      expect(deps.read).not.toHaveBeenCalled()
    },
  )
  it('refuses a foreign agreement and a foreign document, without a storage read', async () => {
    const { attachAgreementSource } = await import('../cba-source-document')
    const deps = dependencies()
    await pg.query('UPDATE collective_agreements SET organization_id=$1', [FOREIGN])
    await expect(attachAgreementSource(actor, CBA, input, deps)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    await pg.query('UPDATE collective_agreements SET organization_id=$1', [ORG])
    await pg.query('UPDATE documents SET organization_id=$1', [FOREIGN])
    await expect(attachAgreementSource(actor, CBA, input, deps)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    expect(deps.read).not.toHaveBeenCalled()
  })
  it('requires a matching accepted intake, not just a stored version hash', async () => {
    const { attachAgreementSource } = await import('../cba-source-document')
    const deps = dependencies()
    await pg.exec("UPDATE document_intakes SET status='open'")
    await expect(attachAgreementSource(actor, CBA, input, deps)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    expect(deps.read).not.toHaveBeenCalled()
  })
  it('refuses private documents and case/matter links instead of republishing them as organization agreements', async () => {
    const { attachAgreementSource } = await import('../cba-source-document')
    const deps = dependencies()
    await pg.exec("UPDATE documents SET privacy_label='privileged'")
    await expect(attachAgreementSource(actor, CBA, input, deps)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await pg.exec(
      `UPDATE documents SET privacy_label='public_internal'; INSERT INTO document_links(organization_id,document_id,linked_entity_type,linked_entity_id) VALUES ('${ORG}','${DOC}','grievance','aaaaaaaa-0000-4000-8000-000000000001')`,
    )
    await expect(attachAgreementSource(actor, CBA, input, deps)).rejects.toMatchObject({
      details: { code: 'agreement_document_scope_mismatch' },
    })
    expect(deps.read).not.toHaveBeenCalled()
  })
  it('refuses altered bytes before scanning or any source write', async () => {
    const { attachAgreementSource } = await import('../cba-source-document')
    const deps = dependencies()
    deps.read.mockResolvedValue(Buffer.from('modified'))
    await expect(attachAgreementSource(actor, CBA, input, deps)).rejects.toMatchObject({
      details: { code: 'agreement_document_content_changed' },
    })
    expect(deps.scan).not.toHaveBeenCalled()
    expect((await cba()).version).toBe(1)
  })
  it.each(['infected', 'unavailable'] as const)(
    'refuses a %s scan result without publishing the source',
    async (status) => {
      const { attachAgreementSource } = await import('../cba-source-document')
      const deps = {
        ...dependencies(),
        scan: vi.fn(async () => ({
          status,
          engine: 'clamav' as const,
          scannedAt: '2026-11-29T22:00:00Z',
        })),
      }
      await expect(attachAgreementSource(actor, CBA, input, deps)).rejects.toMatchObject({
        code: status === 'infected' ? 'VALIDATION_ERROR' : 'SERVICE_UNAVAILABLE',
      })
      expect((await cba()).version).toBe(1)
      expect((await pg.query('SELECT * FROM document_links')).rows).toHaveLength(0)
    },
  )
  it('rolls CBA, link and canonical audit back together, then retries without losing the accepted document', async () => {
    const { attachAgreementSource } = await import('../cba-source-document')
    state.failAudit = true
    await expect(attachAgreementSource(actor, CBA, input, dependencies())).rejects.toThrow(
      'injected mandatory audit failure',
    )
    expect((await cba()).version).toBe(1)
    expect((await pg.query('SELECT * FROM document_links')).rows).toHaveLength(0)
    expect((await pg.query('SELECT * FROM source_audits')).rows).toHaveLength(0)
    expect((await pg.query('SELECT status FROM document_intakes')).rows).toEqual([
      { status: 'accepted' },
    ])
    state.failAudit = false
    expect((await attachAgreementSource(actor, CBA, input, dependencies())).agreementVersion).toBe(
      2,
    )
  })
  it('rechecks role and the agreement revision after scanning outside the transaction', async () => {
    const { attachAgreementSource } = await import('../cba-source-document')
    const deps = {
      ...dependencies(),
      scan: vi.fn(async () => {
        await pg.exec('UPDATE user_management.organization_users SET is_active=false')
        return {
          status: 'clean' as const,
          engine: 'clamav' as const,
          scannedAt: '2026-11-29T22:00:00Z',
        }
      }),
    }
    await expect(attachAgreementSource(actor, CBA, input, deps)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    expect((await cba()).version).toBe(1)
    await pg.exec('UPDATE user_management.organization_users SET is_active=true')
    deps.scan.mockImplementation(async () => {
      await pg.exec('UPDATE collective_agreements SET version=2')
      return { status: 'clean', engine: 'clamav', scannedAt: '2026-11-29T22:00:00Z' }
    })
    await expect(attachAgreementSource(actor, CBA, input, deps)).rejects.toMatchObject({
      code: 'CONFLICT',
    })
    expect((await cba()).document_hash).toBeNull()
  })
  it('a lost-response retry re-verifies bytes and scan but does not publish a duplicate source version', async () => {
    const { attachAgreementSource } = await import('../cba-source-document')
    const first = await attachAgreementSource(actor, CBA, input, dependencies())
    const deps = dependencies()
    const retry = await attachAgreementSource(actor, CBA, input, deps)
    expect(retry).toMatchObject({ agreementVersion: 2, replay: true, source: first.source })
    expect(deps.read).toHaveBeenCalledTimes(1)
    expect(deps.scan).toHaveBeenCalledTimes(1)
    expect((await pg.query('SELECT * FROM document_links')).rows).toHaveLength(1)
    expect((await pg.query('SELECT action FROM source_audits ORDER BY action')).rows).toEqual([
      { action: 'cba.source_document.attach' },
      { action: 'cba.source_document.reverify' },
    ])
  })
  it('verified agreement targets are organization-scoped and mixed case links never qualify', async () => {
    const { attachAgreementSource } = await import('../cba-source-document')
    await attachAgreementSource(actor, CBA, input, dependencies())
    const { verifiedAgreementDocumentIdsIn } = await import('@/lib/documents/agreement-target')
    expect(
      await state.db!.transaction((tx) =>
        verifiedAgreementDocumentIdsIn(tx as unknown as RLSTx, ORG, [DOC]),
      ),
    ).toEqual(new Set([DOC]))
    expect(
      await state.db!.transaction((tx) =>
        verifiedAgreementDocumentIdsIn(tx as unknown as RLSTx, FOREIGN, [DOC]),
      ),
    ).toEqual(new Set())
    await pg.exec(
      `INSERT INTO document_links(organization_id,document_id,linked_entity_type,linked_entity_id) VALUES ('${ORG}','${DOC}','grievance','aaaaaaaa-0000-4000-8000-000000000001')`,
    )
    expect(
      await state.db!.transaction((tx) =>
        verifiedAgreementDocumentIdsIn(tx as unknown as RLSTx, ORG, [DOC]),
      ),
    ).toEqual(new Set())
  })
})

describe('extraction-versus-rendering source discrepancy', () => {
  const second = { organizationId: ORG, userId: 'steward-second' }
  const addSecond = () => pg.exec(`INSERT INTO organization_members VALUES ('${ORG}','steward-second','steward','active',NULL);
    INSERT INTO user_management.users VALUES ('steward-second',true,'active'); INSERT INTO user_management.organization_users VALUES ('steward-second','${ORG}','steward',true);`)

  it('is recorded by one administrator and resolved only by another, each with its audit and a new agreement version', async () => {
    await addSecond()
    const { changeAgreementSourceDiscrepancy } = await import('../cba-source-document')
    const recorded = await changeAgreementSourceDiscrepancy(actor, CBA, { action: 'record_discrepancy', expectedCbaVersion: 1, description: 'The wage table renders three rows; extraction holds two' })
    expect(recorded).toMatchObject({ agreementVersion: 2, discrepancy: { state: 'open', recordedBy: 'steward-source' } })
    await expect(changeAgreementSourceDiscrepancy(actor, CBA, { action: 'record_discrepancy', expectedCbaVersion: 2, description: 'Second record' }))
      .rejects.toMatchObject({ details: { code: 'source_discrepancy_already_open' } })
    await expect(changeAgreementSourceDiscrepancy(actor, CBA, { action: 'resolve_discrepancy', expectedCbaVersion: 2, resolution: 'Own resolution' }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(changeAgreementSourceDiscrepancy(second, CBA, { action: 'resolve_discrepancy', expectedCbaVersion: 1, resolution: 'Stale' }))
      .rejects.toMatchObject({ code: 'CONFLICT' })
    const resolved = await changeAgreementSourceDiscrepancy(second, CBA, { action: 'resolve_discrepancy', expectedCbaVersion: 2, resolution: 'Re-extracted from the rendered table and compared' })
    expect(resolved).toMatchObject({ agreementVersion: 3, discrepancy: { state: 'resolved', recordedBy: 'steward-source', resolvedBy: 'steward-second' } })
    expect((await cba()).structured_data).toMatchObject({ unrelatedMetadata: 'preserved', sourceDiscrepancy: { state: 'resolved' } })
    expect((await pg.query<{ action: string }>('SELECT action FROM source_audits ORDER BY action')).rows.map((r) => r.action))
      .toEqual(['cba.source_discrepancy.recorded', 'cba.source_discrepancy.resolved'])
  })

  it('writes nothing when its audit cannot be recorded, and a member without agreement administration cannot record one', async () => {
    const { changeAgreementSourceDiscrepancy } = await import('../cba-source-document')
    state.failAudit = true
    await expect(changeAgreementSourceDiscrepancy(actor, CBA, { action: 'record_discrepancy', expectedCbaVersion: 1, description: 'Footnote missing from extraction' })).rejects.toThrow()
    expect((await cba())).toMatchObject({ version: 1, structured_data: { unrelatedMetadata: 'preserved' } })
    expect((await cba()).structured_data).not.toHaveProperty('sourceDiscrepancy')
    await pg.exec(`INSERT INTO user_management.users VALUES ('plain-member',true,'active'); INSERT INTO user_management.organization_users VALUES ('plain-member','${ORG}','member',true);`)
    await expect(changeAgreementSourceDiscrepancy({ organizationId: ORG, userId: 'plain-member' }, CBA, { action: 'record_discrepancy', expectedCbaVersion: 1, description: 'Not mine to record' }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' })
  })
})

