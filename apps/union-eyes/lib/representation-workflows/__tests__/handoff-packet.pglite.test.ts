/**
 * Handoff packet assembly against PGlite running the real platform 0091 and 0097 SQL. The kernel decision is stubbed per
 * user and action (the kernel's own document classes and class-to-action mapping are the production code); the canonical
 * audit writer and formal identity projection are explicit component ports. RLS (scoped 0070) is proven by db/__tests__/grievance-handoff-packets.postgres.test.ts.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import {HANDOFF_PACKET_METADATA_BODY} from '../../../db/auth/handoff-packet-read-authority'

const state = vi.hoisted(() => ({
  db: null as unknown,
  grants: new Map<string, Set<string>>(),
  audits: [] as Array<{ action: string; outcome: string; details: Record<string, unknown> }>,
}))

vi.mock('@/lib/db/with-rls-context', () => ({
  withRLSContext: async (...a: unknown[]) => {
    const db = state.db as {
      transaction: (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown>
    }
    return db.transaction((tx) => (a[a.length - 1] as (tx: unknown) => Promise<unknown>)(tx))
  },
}))
vi.mock('@/lib/audit/atomic-audit', () => ({
  persistAtomicAudit: vi.fn(
    async (
      _tx: unknown,
      entry: { action: string; details: Record<string, unknown> },
      outcome = 'success',
    ) => {
      state.audits.push({ action: entry.action, outcome, details: entry.details })
    },
  ),
}))
vi.mock('@/lib/authority/store/route-adapter', async (original) => ({
  ...(await original<typeof import('@/lib/authority/store/route-adapter')>()),
  decideCase: vi.fn(async (_tx: unknown, input: { userId: string; action: string }) => ({
    effect: state.grants.get(input.userId)?.has(input.action) ? 'allow' : 'deny',
  })),
}))

// This is the packet assembly/storage component suite. Recipient canonical facts/locks are covered by the
// separate actual restricted-login native service proof; this explicit port controls only class eligibility here.
vi.mock('@/lib/representation-workflows/packet-recipient', () => ({
  authorizePacketRecipientIn: async (
    tx: import('@/lib/db/with-rls-context').RLSTx,
    actor: { userId: string; organizationId: string },
    caseId: string,
    recipient: string,
  ) => {
    const { ApiError, ErrorCode } = await import('@/lib/api/errors')
    const fail = (code: string, message: string): never => {
      throw new ApiError(ErrorCode.FORBIDDEN, message, { refused: code })
    }
    if (!state.grants.get(actor.userId)?.has('case:read')) throw ApiError.notFound('Grievance')
    if (!state.grants.get(actor.userId)?.has('case:export_sealed_evidence'))
      fail('assembler_lacks_export_authority', 'No export authority')
    if (actor.userId === recipient) fail('recipient_is_assembler', 'Recipient must be distinct')
    const { loadProcedureParentIn } = await import('@/lib/procedural-rules/case-source')
    const parent = await loadProcedureParentIn(tx, actor.organizationId, caseId, 'grievance', true)
    if (!state.grants.get(recipient)?.has('case:read'))
      fail('recipient_not_authorized', 'Recipient cannot read')
    const { actionForClass } = await import('@/lib/authority/document-class')
    return {
      parent,
      permissions: {
        canReadCase: true,
        canReadInternal: state.grants.get(recipient)?.has('case:read_internal') === true,
        canReadThirdPartyRestricted:
          state.grants.get(recipient)?.has('case:read_third_party_restricted') === true,
        canReadPrivileged: state.grants.get(recipient)?.has('case:read_privileged') === true,
      },
      mayReceiveDocument: async (cls: import('@/lib/authority/document-class').DocumentInfoClass) =>
        state.grants.get(recipient)?.has(actionForClass(cls) ?? '') === true,
    }
  },
}))

// These historical assembly fixtures carry no reconciled person lineage. This component port supplies that
// absence only; the actual SQL/session projection has separate formal-person source and adapter suites.
vi.mock('@/lib/authority/store/formal-person-source', () => ({
  readFormalPersonIdentity: async () => ({ consistent: false, principalUserId: null, knownCanonicalUserId: null,
    basis: 'unresolved', currentCanonicalStanding: false, reason: 'person_identity_requires_review', identityLineageSha256: null }),
}))

const ORG_A = '11111111-1111-4111-8111-111111111111'
const ORG_B = '22222222-2222-4222-8222-222222222222'
const G = 'aaaaaaaa-0000-4000-8000-000000000001'
const G_OTHER = 'bbbbbbbb-0000-4000-8000-000000000001'
const D_WORKING = 'd0000000-0000-4000-8000-000000000001'
const D_MEDICAL = 'd0000000-0000-4000-8000-000000000002'
const D_PRIVILEGED = 'd0000000-0000-4000-8000-000000000003'
const D_DISCIPLINARY = 'd0000000-0000-4000-8000-000000000004'
const D_OTHER_GRIEVANCE = 'd0000000-0000-4000-8000-000000000005'
const assembler = { userId: 'officer-1', organizationId: ORG_A }

let pg: PGlite

function apply(file: string) {
  return readFileSync(path.resolve(__dirname, '../../../db/migrations-platform', file), 'utf8')
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)
}

beforeAll(async () => {
  const { createTableDatabase } = await import('@/app/api/__tests__/support/pglite-tables')
  const created = await createTableDatabase(
    [],
    [
      'CREATE TABLE organizations (id uuid primary key)',
      'CREATE TABLE claims(id uuid primary key,claim_id uuid,organization_id uuid,status text,metadata jsonb)',
      `CREATE TABLE grievances (id uuid primary key, organization_id uuid not null references organizations(id), grievance_number text, type text, status text,
       priority text, step text, title text, description text, incident_date timestamptz, filed_date timestamptz, employer_id uuid, cba_id uuid, is_group_grievance boolean default false)`,
      'CREATE TABLE grievance_events (id uuid primary key default gen_random_uuid(), grievance_id uuid not null, event_type text not null, created_at timestamptz not null default now())',
      `CREATE TABLE grievance_deadlines (id uuid primary key default gen_random_uuid(), grievance_id uuid not null, deadline_type text, due_date timestamptz not null, status text,
       confirmation_status text, calculated_due_date timestamptz, calculation_provenance jsonb)`,
      `CREATE TABLE documents (id uuid primary key, organization_id uuid not null, title text, name text not null, mime_type text, sha256 text, uploaded_by text,
       privacy_label text, import_batch_id uuid, deleted_at timestamptz, status text not null default 'active', contains_legal_privilege boolean not null default false, contains_medical_sensitive boolean not null default false,
       medical_sensitive boolean default false, disciplinary_sensitive boolean default false, member_pii boolean default false)`,
      'CREATE TABLE document_versions(id uuid primary key,organization_id uuid,document_id uuid,version_no integer,storage_key text,content_hash text)',
      'CREATE TABLE document_intakes(id uuid primary key,organization_id uuid,accepted_document_id uuid,accepted_version_id uuid,status text,object_state text,content_hash text,storage_key text,matter_type text,operation text,target_document_id uuid,size_bytes bigint,mime_type text)',
      'CREATE TABLE document_links (id uuid primary key default gen_random_uuid(), organization_id uuid not null, document_id uuid not null, linked_entity_type text not null, linked_entity_id uuid not null)',
      `CREATE TABLE document_access_grants (id uuid primary key default gen_random_uuid(), organization_id uuid not null, document_id uuid not null, user_id text not null,
       status text not null default 'active', can_view boolean not null default true, expires_at timestamptz, revoked_at timestamptz)`,
    ],
  )
  pg = created.pg
  state.db = created.db
  for (const s of [
    ...apply('0095_representation_workflows.sql'),
    ...apply('0097_grievance_handoff_packets.sql'),
  ])
    await pg.exec(s)
  await pg.exec(`INSERT INTO organizations VALUES ('${ORG_A}'), ('${ORG_B}');
    INSERT INTO grievances (id, organization_id, grievance_number, type, status, title, description) VALUES
      ('${G}', '${ORG_A}', 'GR-1', 'individual', 'escalated', 'Synthetic grievance', 'Synthetic description'),
      ('${G_OTHER}', '${ORG_B}', 'GR-B', 'individual', 'filed', 'Other organization', 'x');
    INSERT INTO grievance_events (grievance_id, event_type) VALUES ('${G}', 'filed'), ('${G}', 'escalated');
    INSERT INTO grievance_deadlines (grievance_id, deadline_type, due_date, status, confirmation_status, calculated_due_date, calculation_provenance)
      VALUES ('${G}', 'procedural:reply_l1', '2027-03-16T03:59:00Z', 'pending', 'SYSTEM_CALCULATED', '2027-03-16T03:59:00Z', '{"evidenceDigest":"${'e'.repeat(64)}"}');
    INSERT INTO documents (id, organization_id, title, name, sha256, uploaded_by, privacy_label, contains_medical_sensitive, disciplinary_sensitive) VALUES
      ('${D_WORKING}', '${ORG_A}', 'Step 1 reply', 'reply.pdf', '${'1'.repeat(64)}', 'officer-1', 'team_confidential', false, false),
      ('${D_MEDICAL}', '${ORG_A}', 'Medical note of the grievor', 'medical.pdf', '${'2'.repeat(64)}', 'officer-1', 'team_confidential', true, false),
      ('${D_PRIVILEGED}', '${ORG_A}', 'Counsel opinion', 'opinion.pdf', '${'3'.repeat(64)}', 'officer-1', 'privileged', false, false),
      ('${D_DISCIPLINARY}', '${ORG_A}', 'Discipline letter', 'letter.pdf', '${'4'.repeat(64)}', 'officer-1', 'team_confidential', false, true),
      ('${D_OTHER_GRIEVANCE}', '${ORG_A}', 'Unrelated', 'u.pdf', null, 'officer-1', 'team_confidential', false, false);
    INSERT INTO document_links (organization_id, document_id, linked_entity_type, linked_entity_id) VALUES
      ('${ORG_A}', '${D_WORKING}', 'grievance', '${G}'), ('${ORG_A}', '${D_MEDICAL}', 'grievance', '${G}'),
      ('${ORG_A}', '${D_PRIVILEGED}', 'grievance', '${G}'), ('${ORG_A}', '${D_DISCIPLINARY}', 'grievance', '${G}'),
      ('${ORG_A}', '${D_OTHER_GRIEVANCE}', 'grievance', '${G_OTHER}');`)
  // Match the current typed parent columns introduced after this historical0097 fixture.
  await pg.exec("ALTER TABLE public.grievance_handoff_packets ADD COLUMN case_kind text NOT NULL DEFAULT 'grievance',ADD COLUMN claim_id uuid")
  // This suite already declares its case/session authority as component ports above.
  // Exercise the exact production metadata SELECT against real stored packets here;
  // the full canonical predicate and role/session boundary run separately in
  // handoff-packet-read-authority.pglite.test.ts on PGlite and native PG16.
  const metadataStart=HANDOFF_PACKET_METADATA_BODY.indexOf('  SELECT coalesce(jsonb_agg(')
  const metadataEnd=HANDOFF_PACKET_METADATA_BODY.indexOf(';',metadataStart)
  if(metadataStart<0||metadataEnd<0)throw Error('Exact metadata projection source seam changed')
  const metadataSelect=HANDOFF_PACKET_METADATA_BODY.slice(metadataStart,metadataEnd).replace(' INTO result','')
  await pg.exec(`CREATE FUNCTION public.ue_handoff_packet_metadata_v1(row_org uuid,target_case_id uuid) RETURNS jsonb LANGUAGE sql AS $metadata_component$${metadataSelect}$metadata_component$`)
  // Declared accepted-intake/version fixtures, not scanner or Azure qualification. Flat metadata intentionally differs.
  await pg.exec(`INSERT INTO document_versions SELECT gen_random_uuid(),organization_id,id,1,'documents/'||organization_id||'/intake/'||id||'/owned',sha256 FROM documents;
    INSERT INTO document_intakes SELECT gen_random_uuid(),organization_id,document_id,id,'accepted','attached',content_hash,storage_key,NULL,'create_document',NULL,11,'application/pdf' FROM document_versions;`)
})

afterAll(async () => {
  await pg.close()
})

beforeEach(async () => {
  state.audits.length = 0
  state.grants = new Map([
    ['officer-1', new Set(['case:read', 'case:read_internal', 'case:export_sealed_evidence'])],
    ['national-1', new Set(['case:read', 'case:read_internal'])],
    [
      'national-full',
      new Set(['case:read', 'case:read_internal', 'case:read_third_party_restricted']),
    ],
    ['president-title-only', new Set<string>()],
  ])
  await pg.exec(`ALTER TABLE grievance_handoff_packets DISABLE TRIGGER USER; DELETE FROM grievance_handoff_packets; ALTER TABLE grievance_handoff_packets ENABLE TRIGGER USER;
    DELETE FROM document_access_grants;`)
})

const assemble = async (recipientUserId: string, actor = assembler, grievanceId = G) => {
  const { assembleHandoffPacket } = await import('../handoff-packet')
  return assembleHandoffPacket(actor, grievanceId, { recipientUserId, handoffRecordId: null })
}

describe('packet assembly and manifest', () => {
  it('assembles record, timeline, deadlines with evidence and authorized documents, with section and packet digests, recorded once', async () => {
    const { packetId, manifest } = await assemble('national-full')
    expect(manifest.sections.map((s) => [s.name, s.count])).toEqual([
      ['caseRecord', 1],
      ['timeline', 2],
      ['deadlines', 1],
      ['representationRecords', 0],
      ['documents', 3],
    ])
    for (const s of manifest.sections) expect(s.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(manifest.packetSha256).toMatch(/^[0-9a-f]{64}$/)
    const { rows } = await pg.query<{
      packet_sha256: string
      content: { deadlines: Array<{ calculation_provenance: { evidenceDigest: string } }> }
      withheld_documents: number
    }>(
      `SELECT packet_sha256, content, withheld_documents FROM grievance_handoff_packets WHERE id = '${packetId}'`,
    )
    expect(rows[0].packet_sha256).toBe(manifest.packetSha256)
    expect(rows[0].content.deadlines[0].calculation_provenance.evidenceDigest).toBe('e'.repeat(64))
    expect(state.audits).toEqual([
      expect.objectContaining({ action: 'grievance_handoff_packet.assemble', outcome: 'success' }),
    ])
  })

  it('never includes a document linked to another grievance', async () => {
    const { manifest } = await assemble('national-full')
    const ids = [...manifest.documents.included, ...manifest.documents.withheld].map(
      (d) => d.documentId,
    )
    expect(ids).not.toContain(D_OTHER_GRIEVANCE)
  })

  it('the section digest of the documents changes when what the recipient may see changes', async () => {
    const full = await assemble('national-full')
    const partial = await assemble('national-1')
    const digest = (m: typeof full.manifest) =>
      m.sections.find((s) => s.name === 'documents')!.sha256
    expect(digest(partial.manifest)).not.toBe(digest(full.manifest))
  })
})

describe('export redaction by class, decided for the recipient', () => {
  it('withholds medical and disciplinary material from a recipient without third-party authority, naming id, class and reason only', async () => {
    const { manifest, packetId } = await assemble('national-1')
    expect(manifest.documents.included.map((d) => d.documentId)).toEqual([D_WORKING])
    expect(manifest.documents.withheld).toEqual(
      expect.arrayContaining([
        {
          documentId: D_MEDICAL,
          class: 'third_party_restricted',
          reason: 'recipient_lacks_class_authority',
          requiredAuthority: 'case:read_third_party_restricted',
        },
        {
          documentId: D_DISCIPLINARY,
          class: 'third_party_restricted',
          reason: 'recipient_lacks_class_authority',
          requiredAuthority: 'case:read_third_party_restricted',
        },
        {
          documentId: D_PRIVILEGED,
          class: 'privileged',
          reason: 'privileged_requires_kernel_authority',
          requiredAuthority: 'case:read_privileged',
        },
      ]),
    )
    const stored = JSON.stringify(
      (
        await pg.query(
          `SELECT manifest, content FROM grievance_handoff_packets WHERE id = '${packetId}'`,
        )
      ).rows[0],
    )
    for (const secret of [
      'Medical note of the grievor',
      'medical.pdf',
      'Discipline letter',
      'Counsel opinion',
      '2'.repeat(64),
      '3'.repeat(64),
    ])
      expect(stored).not.toContain(secret)
  })

  it('withholds medical content on legacy view-grant metadata; canonical class authority is required', async () => {
    await pg.exec(
      `INSERT INTO document_access_grants (organization_id, document_id, user_id) VALUES ('${ORG_A}', '${D_MEDICAL}', 'national-1')`,
    )
    const legacy = await assemble('national-1')
    expect(legacy.manifest.documents.included.map(document => document.documentId)).not.toContain(D_MEDICAL)
    expect(legacy.manifest.documents.withheld.map(document => document.documentId)).toContain(D_MEDICAL)
    state.grants.get('national-1')!.add('case:read_third_party_restricted')
    const { manifest } = await assemble('national-1')
    expect(manifest.documents.included).toContainEqual(
      expect.objectContaining({
        documentId: D_MEDICAL,
        class: 'third_party_restricted',
        basis: 'kernel',
        contentSha256: '2'.repeat(64),
      }),
    )
    expect(manifest.documents.included.map((d) => d.documentId)).toContain(D_DISCIPLINARY)
  })

  it('a revoked, expired, view-less or other-person grant releases nothing', async () => {
    await pg.exec(`INSERT INTO document_access_grants (organization_id, document_id, user_id, revoked_at) VALUES ('${ORG_A}', '${D_MEDICAL}', 'national-1', now() - interval '1 day');
      INSERT INTO document_access_grants (organization_id, document_id, user_id, expires_at) VALUES ('${ORG_A}', '${D_MEDICAL}', 'national-1', now() - interval '1 hour');
      INSERT INTO document_access_grants (organization_id, document_id, user_id, can_view) VALUES ('${ORG_A}', '${D_MEDICAL}', 'national-1', false);
      INSERT INTO document_access_grants (organization_id, document_id, user_id) VALUES ('${ORG_A}', '${D_MEDICAL}', 'someone-else');
      INSERT INTO document_access_grants (organization_id, document_id, user_id) VALUES ('${ORG_B}', '${D_MEDICAL}', 'national-1');`)
    const { manifest } = await assemble('national-1')
    expect(manifest.documents.withheld.map((d) => d.documentId)).toContain(D_MEDICAL)
  })

  it('a document grant never unlocks privileged material', async () => {
    await pg.exec(
      `INSERT INTO document_access_grants (organization_id, document_id, user_id) VALUES ('${ORG_A}', '${D_PRIVILEGED}', 'national-full')`,
    )
    const { manifest } = await assemble('national-full')
    expect(manifest.documents.withheld).toEqual([
      {
        documentId: D_PRIVILEGED,
        class: 'privileged',
        reason: 'privileged_requires_kernel_authority',
        requiredAuthority: 'case:read_privileged',
      },
    ])
  })
})

describe('authority and tenant negatives', () => {
  it('refuses a recipient who cannot read the grievance (a title-only office holder) and writes nothing', async () => {
    await expect(assemble('president-title-only')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(state.audits.at(-1)).toMatchObject({
      outcome: 'failure',
      details: { refused: 'recipient_not_authorized' },
    })
    expect((await pg.query('SELECT 1 FROM grievance_handoff_packets')).rows).toHaveLength(0)
  })

  it('a title-only assembler cannot read the grievance: 404', async () => {
    await expect(
      assemble('national-1', { userId: 'president-title-only', organizationId: ORG_A }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('an assembler who reads the case but lacks export authority is refused', async () => {
    await expect(
      assemble('national-full', { userId: 'national-1', organizationId: ORG_A }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(state.audits.at(-1)).toMatchObject({
      details: { refused: 'assembler_lacks_export_authority' },
    })
  })

  it('refuses the assembler as recipient, and the database refuses it too', async () => {
    await expect(assemble('officer-1')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(
      pg.exec(`INSERT INTO grievance_handoff_packets (organization_id, grievance_id, recipient_user_id, assembled_by, manifest, content, packet_sha256, included_documents, withheld_documents)
      VALUES ('${ORG_A}', '${G}', 'x', 'x', '{}', '{}', '${'a'.repeat(64)}', 0, 0)`),
    ).rejects.toThrow(/recipient_not_assembler/)
  })

  it("another organization's grievance answers 404", async () => {
    await expect(assemble('national-full', assembler, G_OTHER)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })

  it('a handoff record must be a final-level handoff of this grievance', async () => {
    const { assembleHandoffPacket } = await import('../handoff-packet')
    await expect(
      assembleHandoffPacket(assembler, G, {
        recipientUserId: 'national-full',
        handoffRecordId: 'cccccccc-0000-4000-8000-000000000001',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('packets are append-only, and a row cannot name another organization', async () => {
    const { packetId } = await assemble('national-full')
    await expect(
      pg.exec(
        `UPDATE grievance_handoff_packets SET recipient_user_id = 'y' WHERE id = '${packetId}'`,
      ),
    ).rejects.toThrow(/append-only/)
    await expect(pg.exec(`DELETE FROM grievance_handoff_packets`)).rejects.toThrow(/append-only/)
    await pg.exec(
      `UPDATE grievance_handoff_packets SET recipient_user_id = recipient_user_id WHERE id = '${packetId}'`,
    )
    await expect(
      pg.exec(`INSERT INTO grievance_handoff_packets (organization_id, grievance_id, recipient_user_id, assembled_by, manifest, content, packet_sha256, included_documents, withheld_documents)
      VALUES ('${ORG_A}', '${G_OTHER}', 'r', 'a', '{}', '{}', '${'a'.repeat(64)}', 0, 0)`),
    ).rejects.toThrow(/is not in organization/)
  })

  it('the list needs internal read on the grievance', async () => {
    const { listHandoffPackets } = await import('../handoff-packet')
    await assemble('national-full')
    expect(await listHandoffPackets(assembler, G)).toHaveLength(1)
    state.grants.set('reader', new Set(['case:read']))
    await expect(
      listHandoffPackets({ userId: 'reader', organizationId: ORG_A }, G),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })
})

describe('version source and limited-recipient content', () => {
  it('binds actual admitted immutable version instead of the obsolete flat hash', async () => {
    await pg.exec(`UPDATE documents SET sha256='${'f'.repeat(64)}' WHERE id='${D_WORKING}'`)
    const { manifest } = await assemble('national-1')
    expect(manifest.version).toBe('ue-handoff-packet/2')
    expect(manifest.documents.included).toContainEqual(
      expect.objectContaining({
        documentId: D_WORKING,
        contentSha256: '1'.repeat(64),
        versionNo: 1,
        admission: 'accepted_intake',
      }),
    )
    expect(manifest.documents.included[0].versionId).toMatch(/^[a-f0-9-]{36}$/)
  })
  it('records a limited policy and excludes internal case sections for read-only recipient', async () => {
    state.grants.set('read-only', new Set(['case:read']))
    const { packetId, manifest } = await assemble('read-only')
    expect(manifest.contentPolicy).toMatchObject({
      mode: 'limited',
      purpose: 'recipient_snapshot',
      artifact: 'admitted_document_reference_manifest',
      recipientCanReadInternal: false,
    })
    const row = (
      await pg.query<{
        content: {
          caseRecord: Record<string, unknown>
          timeline: unknown[]
          deadlines: unknown[]
          representationRecords: unknown[]
        }
      }>(`SELECT content FROM grievance_handoff_packets WHERE id='${packetId}'`)
    ).rows[0]
    expect(row.content.caseRecord).not.toHaveProperty('description')
    expect(row.content.timeline).toEqual([])
    expect(row.content.deadlines).toEqual([])
    expect(row.content.representationRecords).toEqual([])
  })
  it('refuses limited recipient for explicit final-level handoff purpose', async () => {
    state.grants.set('read-only', new Set(['case:read']))
    const { assembleHandoffPacket } = await import('../handoff-packet')
    await expect(
      assembleHandoffPacket(assembler, G, {
        recipientUserId: 'read-only',
        handoffRecordId: 'cccccccc-0000-4000-8000-000000000001',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect((await pg.query('SELECT id FROM grievance_handoff_packets')).rows).toHaveLength(0)
  })
  it('withholds an unadmitted newest version rather than falling back to an older accepted version', async () => {
    await pg.exec(
      `INSERT INTO document_versions VALUES(gen_random_uuid(),'${ORG_A}','${D_WORKING}',2,'documents/${ORG_A}/intake/unadmitted/owned','${'a'.repeat(64)}')`,
    )
    const { manifest } = await assemble('national-1')
    expect(manifest.documents.withheld).toContainEqual(
      expect.objectContaining({ documentId: D_WORKING, reason: 'source_not_admitted' }),
    )
  })
})
