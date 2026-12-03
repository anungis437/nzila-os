// The stored-link read decision every document consumer shares, against real SQL: which family a document belongs to and who
// reads it. The case kernel's own verdict is proven in db/__tests__/authority-kernel-resources.pglite.test.ts; here it is a port.
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RLSTx } from '@/lib/db/with-rls-context';

const kernel = vi.hoisted(() => ({ allow: new Set<string>(), asked: [] as string[][] }));
vi.mock('./case-document-read', () => ({
  caseDocumentReadDecisionsIn: async (_tx: unknown, _actor: unknown, ids: string[]) => {
    kernel.asked.push([...ids]);
    return new Map(ids.map((id) => [id, { effect: kernel.allow.has(id) ? 'allow' : 'deny' }]));
  },
}));
const { decideDocumentRead, loadDocumentReadScopeIn } = await import('./document-read-scope');
const { resolveDocumentCaseLinkIn } = await import('./case-document-write');

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
const DOC = '33333333-3333-4333-8333-333333333333';
const CLAIM = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CLAIM_ROW = 'abababab-abab-4bab-8bab-abababababab';
const GRIEVANCE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SAME_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const LIBRARY = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const MEMBERSHIP = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const READER = 'reader-1';
let pg: PGlite;
let tx: RLSTx;
const q = (text: string, params: unknown[] = []) => pg.query(text, params);
const link = (type: string, id: string, organizationId = ORG) =>
  q('INSERT INTO document_links(organization_id,document_id,linked_entity_type,linked_entity_id,linked_by) VALUES($1,$2,$3,$4,$5)', [organizationId, DOC, type, id, 'u1']);
const decide = async (document: { privacyLabel?: string; uploadedBy?: string }, context: { userId?: string; isStaff?: boolean } = {}) => {
  const userId = context.userId ?? READER;
  const scope = await loadDocumentReadScopeIn(tx, { organizationId: ORG, userId }, [DOC]);
  return { scope, ...decideDocumentRead(scope, { id: DOC, privacyLabel: 'team_confidential', uploadedBy: 'someone-else', ...document }, { userId, isStaff: context.isStaff ?? false }) };
};

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    CREATE TABLE document_links(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, document_id uuid NOT NULL,
      linked_entity_type text NOT NULL, linked_entity_id uuid NOT NULL, linked_by text NOT NULL);
    CREATE TABLE document_access_grants(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, document_id uuid NOT NULL,
      user_id text NOT NULL, status text NOT NULL, can_view boolean NOT NULL, can_download boolean, revoked_at timestamptz, expires_at timestamptz);
    CREATE TABLE claims(id uuid PRIMARY KEY, claim_id uuid NOT NULL UNIQUE, organization_id uuid NOT NULL);
    CREATE TABLE grievances(id uuid PRIMARY KEY, organization_id uuid NOT NULL);
    CREATE TABLE organization_members(id uuid PRIMARY KEY, organization_id uuid NOT NULL, user_id text NOT NULL, status text NOT NULL, deleted_at timestamptz);`);
  await q('INSERT INTO claims VALUES($1,$2,$3),($4,$4,$3)', [CLAIM_ROW, CLAIM, ORG, SAME_ID]);
  await q('INSERT INTO grievances VALUES($1,$2),($3,$2)', [GRIEVANCE, ORG, SAME_ID]);
  tx = drizzle(pg) as unknown as RLSTx;
});
afterAll(async () => { await pg?.close(); });
beforeEach(async () => {
  await pg.exec('DELETE FROM document_links; DELETE FROM document_access_grants; DELETE FROM organization_members');
  kernel.allow.clear();
  kernel.asked = [];
});

describe('organization library documents', () => {
  it.each(['policy_library', 'template_library', 'collective_agreement', 'other'])('open a %s document to its uploader, a representative and, when shared, every member', async (type) => {
    await link(type, LIBRARY);
    expect((await decide({ uploadedBy: READER })).allowed).toBe(true);
    expect((await decide({}, { isStaff: true })).allowed).toBe(true);
    expect((await decide({ privacyLabel: 'public_internal' })).allowed).toBe(true);
    expect((await decide({})).allowed).toBe(false);
    expect((await decide({ privacyLabel: 'privileged', uploadedBy: READER }, { isStaff: true })).allowed).toBe(false);
    expect(kernel.asked.flat()).toEqual([]);
  });

  it('counts only a live view grant of this organization', async () => {
    await link('policy_library', LIBRARY);
    await q("INSERT INTO document_access_grants(organization_id,document_id,user_id,status,can_view,revoked_at) VALUES($1,$2,$3,'active',true,now())", [ORG, DOC, READER]);
    await q("INSERT INTO document_access_grants(organization_id,document_id,user_id,status,can_view,expires_at) VALUES($1,$2,$3,'active',true,now() - interval '1 minute')", [ORG, DOC, READER]);
    await q("INSERT INTO document_access_grants(organization_id,document_id,user_id,status,can_view) VALUES($1,$2,$3,'active',true)", [OTHER_ORG, DOC, READER]);
    expect((await decide({ privacyLabel: 'privileged' })).allowed).toBe(false);
    await q("INSERT INTO document_access_grants(organization_id,document_id,user_id,status,can_view,can_download) VALUES($1,$2,$3,'active',true,false)", [ORG, DOC, READER]);
    const granted = await decide({ privacyLabel: 'privileged' });
    expect(granted).toMatchObject({ allowed: true, basis: 'explicit_grant' });
    expect(granted.scope.grants.get(DOC)).toEqual({ canDownload: false });
  });
});

describe('member-personal documents', () => {
  it('open to the active member the link names, by membership or principal id, and never by role or a shared label', async () => {
    await link('member', MEMBERSHIP);
    expect((await decide({ privacyLabel: 'public_internal' }, { isStaff: true })).allowed).toBe(false);
    await q("INSERT INTO organization_members VALUES($1,$2,'someone-else','active',NULL)", [MEMBERSHIP, ORG]);
    expect((await decide({ privacyLabel: 'public_internal' })).allowed).toBe(false);
    await q('UPDATE organization_members SET user_id=$1', [READER]);
    expect(await decide({})).toMatchObject({ allowed: true, basis: 'member_subject' });
    expect((await decide({}, { userId: 'steward-1', isStaff: true })).allowed).toBe(false);
    await q("UPDATE organization_members SET status='suspended'");
    expect((await decide({})).allowed).toBe(false);
    await q("UPDATE organization_members SET status='active', organization_id=$1", [OTHER_ORG]);
    expect((await decide({})).allowed).toBe(false);
  });

  it('open to the uploader that filed it', async () => {
    await link('member', MEMBERSHIP);
    expect((await decide({ uploadedBy: READER })).allowed).toBe(true);
  });
});

describe('case documents are decided by the case authority on every link', () => {
  it.each([
    ['other', GRIEVANCE], ['policy_library', CLAIM], ['member', CLAIM_ROW], ['collective_agreement', SAME_ID],
  ])('treats a %s label naming a case (%s) as a case document, for and against', async (type, id) => {
    await link(type, id);
    const refused = await decide({ privacyLabel: 'public_internal', uploadedBy: READER }, { isStaff: true });
    expect(refused.allowed).toBe(false);
    expect(refused.scope.caseBound.has(DOC)).toBe(true);
    kernel.allow.add(DOC);
    expect(await decide({ privacyLabel: 'public_internal' })).toMatchObject({ allowed: true, basis: 'case_authority' });
  });

  it('asks the kernel once for a document on two cases or on a case and a library', async () => {
    await link('case', CLAIM);
    await link('grievance', GRIEVANCE);
    await link('policy_library', LIBRARY);
    const decided = await decide({ uploadedBy: READER }, { isStaff: true });
    expect(decided.allowed).toBe(false);
    expect(kernel.asked).toEqual([[DOC]]);
  });

  it('does not treat another organization’s link or case as this document’s', async () => {
    await link('case', CLAIM, OTHER_ORG);
    const decided = await decide({ uploadedBy: READER });
    expect(decided.scope.links.get(DOC)).toEqual([]);
    expect(decided.allowed).toBe(true);
    expect(kernel.asked.flat()).toEqual([]);
  });

  it('refuses a malformed stored link outright', async () => {
    await q("INSERT INTO document_links(organization_id,document_id,linked_entity_type,linked_entity_id,linked_by) VALUES($1,$2,'mystery',$3,'u1')", [ORG, DOC, LIBRARY]);
    expect((await decide({ uploadedBy: READER, privacyLabel: 'public_internal' }, { isStaff: true })).allowed).toBe(false);
  });
});

describe('a case link names the model that holds the identifier when it is written', () => {
  const resolve = (linkedEntityType: string, linkedEntityId: string) =>
    resolveDocumentCaseLinkIn(tx, { organizationId: ORG, userId: READER }, { linkedEntityType, linkedEntityId });
  it('keeps the spelling where it matches, and re-types a spelling that names the other model', async () => {
    expect(await resolve('case', CLAIM)).toEqual({ kind: 'claim', id: CLAIM });
    expect(await resolve('grievance', GRIEVANCE)).toEqual({ kind: 'grievance', id: GRIEVANCE });
    expect(await resolve('grievance', CLAIM)).toEqual({ kind: 'claim', id: CLAIM });
    expect(await resolve('case', GRIEVANCE)).toEqual({ kind: 'grievance', id: GRIEVANCE });
  });
  it('lets the spelling choose only where both models hold the identifier, and never invents a case', async () => {
    expect(await resolve('case', SAME_ID)).toEqual({ kind: 'claim', id: SAME_ID });
    expect(await resolve('grievance', SAME_ID)).toEqual({ kind: 'grievance', id: SAME_ID });
    expect(await resolve('grievance', LIBRARY)).toEqual({ kind: 'grievance', id: LIBRARY });
  });
});
