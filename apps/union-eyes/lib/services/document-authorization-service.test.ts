import { beforeEach, describe, expect, it, vi } from 'vitest';
const port = vi.hoisted(() => ({
  links: new Map<string, Array<{ type: string; id: string }>>(), grants: new Set<string>(),
  decisions: new Map<string, { effect: string }>(), read: vi.fn(), tx: {},
  caseNamed: new Set<string>(), subjects: new Set<string>(), staff: vi.fn(async () => false),
}));
// Stored facts are what the decision reads: candidate link fields are a caller's projection and never decide anything.
const exec = {
  query: async (text: string, params: unknown[]) => {
    const ids = (params[text.includes('document_access_grants') ? 2 : 1] as string[]);
    if (text.includes('document_access_grants'))
      return { rows: ids.filter((id) => port.grants.has(id)).map((id) => ({ document_id: id, can_download: true })) };
    return { rows: ids.flatMap((id) => (port.links.get(id) ?? []).map((link) => ({ document_id: id, linked_entity_type: link.type, linked_entity_id: link.id }))) };
  },
};
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: async (_scope: unknown, fn: (tx: unknown) => unknown) => fn(port.tx) }));
vi.mock('@/lib/documents/case-document-read', () => ({ caseDocumentReadDecisionsIn: port.read }));
vi.mock('@/lib/documents/case-document-target', () => ({ caseNamedNonCaseDocumentIds: async (_exec: unknown, _org: string, ids: string[]) => new Set(ids.filter(id => port.caseNamed.has(id))) }));
vi.mock('@/lib/documents/member-link-subject', () => ({ memberSubjectDocumentIdsIn: async (_exec: unknown, _org: string, _user: string, ids: string[]) => new Set(ids.filter(id => port.subjects.has(id))) }));
vi.mock('@/lib/authority/store/route-adapter', () => ({ drizzleExecutor: () => exec }));
vi.mock('@/lib/api-auth-guard', () => ({ hasRoleInOrganization: port.staff }));
import { authorizeDocumentsForActor, filterAuthorizedDocumentsForActor } from './document-authorization-service';

const DOC = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222';
const CASE_1 = '33333333-3333-4333-8333-333333333333', CASE_2 = '44444444-4444-4444-8444-444444444444';
const actor = { organizationId: 'org-1', actor: { userId: 'member' } };
beforeEach(() => {
  port.links.clear(); port.grants.clear(); port.decisions.clear(); port.caseNamed.clear(); port.subjects.clear();
  port.read.mockReset().mockImplementation(async (_tx: unknown, _actor: unknown, ids: string[]) => new Map(ids.flatMap((id) => port.decisions.has(id) ? [[id, port.decisions.get(id)!]] : [])));
  port.staff.mockReset().mockResolvedValue(false);
});
describe('document-authorization-service canonical case boundary', () => {
  it.each(['case', 'grievance'])('does not let a standalone explicit grant bypass a denied privileged %s document', async kind => {
    port.links.set(DOC, [{ type: kind, id: CASE_1 }]); port.grants.add(DOC); port.decisions.set(DOC, { effect: 'deny' });
    const result = await authorizeDocumentsForActor({ ...actor, documents: [{ id: DOC, privacyLabel: 'privileged' }] });
    expect(result[0]).toMatchObject({ allowed: false, reason: 'document_not_authorized' });
  });
  it.each(['case', 'grievance'])('uses the exact canonical document decision for %s-linked records', async kind => {
    port.links.set(DOC, [{ type: kind, id: CASE_1 }]); port.links.set(OTHER, [{ type: kind, id: CASE_1 }]);
    port.decisions.set(DOC, { effect: 'allow' }); port.decisions.set(OTHER, { effect: 'deny' });
    const documents = [{ id: DOC }, { id: OTHER }];
    expect(await filterAuthorizedDocumentsForActor({ ...actor, documents })).toEqual([documents[0]]);
    expect(port.read).toHaveBeenCalledWith(port.tx, { organizationId: 'org-1', userId: 'member' }, [DOC, OTHER].sort());
    expect((await authorizeDocumentsForActor({ ...actor, documents }))[0]).toMatchObject({ allowed: true, reason: 'case_authority' });
  });
  it('decides on the stored links, not on the link a caller projected onto the candidate', async () => {
    port.links.set(DOC, [{ type: 'policy_library', id: CASE_2 }, { type: 'case', id: CASE_1 }]); port.decisions.set(DOC, { effect: 'deny' });
    const result = await authorizeDocumentsForActor({ ...actor, actor: { userId: 'office-user', isStaff: true },
      documents: [{ id: DOC, privacyLabel: 'public_internal', linkedEntityType: 'policy_library', linkedEntityId: CASE_2 }] });
    expect(result[0]?.allowed).toBe(false);
    expect(port.read).toHaveBeenCalledWith(port.tx, expect.anything(), [DOC]);
  });
  it('decides a legacy non-case label naming a case by that case, for and against', async () => {
    port.links.set(DOC, [{ type: 'policy_library', id: CASE_1 }]); port.caseNamed.add(DOC);
    port.decisions.set(DOC, { effect: 'deny' });
    const office = { ...actor, actor: { userId: 'office-user', isStaff: true } };
    expect((await authorizeDocumentsForActor({ ...office, documents: [{ id: DOC, privacyLabel: 'public_internal' }] }))[0]?.allowed).toBe(false);
    port.decisions.set(DOC, { effect: 'allow' });
    expect((await authorizeDocumentsForActor({ ...office, documents: [{ id: DOC, privacyLabel: 'public_internal' }] }))[0]).toMatchObject({ allowed: true, reason: 'case_authority' });
  });
  it('preserves a legitimate explicit grant for an unlinked organization document', async () => {
    port.grants.add(DOC);
    const result = await authorizeDocumentsForActor({ ...actor, documents: [{ id: DOC, privacyLabel: 'privileged' }] });
    expect(result[0]).toMatchObject({ allowed: true, reason: 'explicit_grant' });
  });
  it.each([['unknown', CASE_1], ['policy_library', ' padded ']])('fails closed on a malformed stored link %s/%s even with an explicit grant', async (type, id) => {
    port.links.set(DOC, [{ type, id }]); port.grants.add(DOC);
    const result = await authorizeDocumentsForActor({ ...actor, actor: { userId: 'member', isStaff: true }, documents: [{ id: DOC, privacyLabel: 'public_internal' }] });
    expect(result[0]?.allowed).toBe(false);
    expect(port.read).toHaveBeenCalledWith(port.tx, expect.anything(), []);
  });
  it('refuses a candidate that is not a document identifier', async () => {
    expect((await authorizeDocumentsForActor({ ...actor, actor: { userId: 'member', isStaff: true }, documents: [{ id: 'not-a-document', privacyLabel: 'public_internal' }] }))[0]?.allowed).toBe(false);
  });
  it.each(['policy_library', 'template_library', 'collective_agreement', 'other'])('opens a %s document to the uploader, a representative and every member when shared, and refuses others', async type => {
    port.links.set(DOC, [{ type, id: CASE_2 }]);
    const decide = async (document: Record<string, unknown>, isStaff = false) =>
      (await authorizeDocumentsForActor({ ...actor, actor: { userId: 'member', isStaff }, documents: [{ id: DOC, ...document }] }))[0];
    expect(await decide({ privacyLabel: 'team_confidential', uploadedBy: 'member' })).toMatchObject({ allowed: true, reason: 'org_scope_access' });
    expect((await decide({ privacyLabel: 'team_confidential', uploadedBy: 'someone' }, true))?.allowed).toBe(true);
    expect((await decide({ privacyLabel: 'public_internal', uploadedBy: 'someone' }))?.allowed).toBe(true);
    expect((await decide({ privacyLabel: 'team_confidential', uploadedBy: 'someone' }))?.allowed).toBe(false);
    expect(port.read).not.toHaveBeenCalledWith(port.tx, expect.anything(), expect.arrayContaining([DOC]));
  });
  it('opens a member-personal document to the subject member but not to a representative by role', async () => {
    port.links.set(DOC, [{ type: 'member', id: CASE_2 }]);
    const office = await authorizeDocumentsForActor({ ...actor, actor: { userId: 'office-user', isStaff: true }, documents: [{ id: DOC, privacyLabel: 'public_internal', uploadedBy: 'someone' }] });
    expect(office[0]?.allowed).toBe(false);
    port.subjects.add(DOC);
    expect((await authorizeDocumentsForActor({ ...actor, documents: [{ id: DOC, privacyLabel: 'team_confidential', uploadedBy: 'someone' }] }))[0]).toMatchObject({ allowed: true, reason: 'member_subject' });
    expect(port.staff).not.toHaveBeenCalled();
  });

  describe('organization-level documents follow the rule the download applies', () => {
    const decide = async (document: Record<string, unknown>, options: { staff?: boolean; grant?: boolean; actor?: Record<string, unknown> } = {}) => {
      if (options.grant) port.grants.add(DOC); else port.grants.delete(DOC);
      port.staff.mockResolvedValue(Boolean(options.staff));
      const [result] = await authorizeDocumentsForActor({ organizationId: 'org-1', actor: { userId: 'reader', ...options.actor },
        documents: [{ id: DOC, ...document }] });
      return result?.allowed;
    };
    it('keeps another member\'s confidential document from an ordinary member', async () => {
      expect(await decide({ privacyLabel: 'team_confidential', uploadedBy: 'someone-else' })).toBe(false);
      expect(await decide({ privacyLabel: 'case_restricted', uploadedBy: 'someone-else' })).toBe(false);
    });
    it('lets in the uploader, a representative, a grant holder, and everyone for a document shared with all members', async () => {
      expect(await decide({ privacyLabel: 'team_confidential', uploadedBy: 'reader' })).toBe(true);
      expect(await decide({ privacyLabel: 'team_confidential', uploadedBy: 'someone-else' }, { staff: true })).toBe(true);
      expect(await decide({ privacyLabel: 'team_confidential', uploadedBy: 'someone-else' }, { grant: true })).toBe(true);
      expect(await decide({ privacyLabel: 'public_internal', uploadedBy: 'someone-else' })).toBe(true);
    });
    it('does not open a privileged document to a representative or its uploader without a grant', async () => {
      expect(await decide({ privacyLabel: 'privileged', uploadedBy: 'someone-else' }, { staff: true })).toBe(false);
      expect(await decide({ privacyLabel: 'privileged', uploadedBy: 'reader' })).toBe(false);
      expect(await decide({ privacyLabel: 'privileged', uploadedBy: 'someone-else' }, { grant: true })).toBe(true);
    });
    it('lets the uploader keep a restricted working file and refuses a representative without a grant', async () => {
      expect(await decide({ privacyLabel: 'lro_confidential', uploadedBy: 'reader' })).toBe(true);
      expect(await decide({ privacyLabel: 'lro_confidential', uploadedBy: 'someone-else' }, { staff: true })).toBe(false);
    });
    it('takes seniority as given by the caller and never looks it up when it is stated', async () => {
      expect(await decide({ privacyLabel: 'team_confidential', uploadedBy: 'someone-else' }, { actor: { isStaff: true } })).toBe(true);
      expect(port.staff).not.toHaveBeenCalled();
      expect(await decide({ privacyLabel: 'team_confidential', uploadedBy: 'someone-else' }, { staff: true, actor: { isStaff: false } })).toBe(false);
    });
    it('never lets seniority open a case document', async () => {
      port.links.set(DOC, [{ type: 'grievance', id: CASE_1 }]); port.decisions.set(DOC, { effect: 'deny' });
      expect(await decide({ privacyLabel: 'team_confidential', uploadedBy: 'someone-else' }, { staff: true })).toBe(false);
    });
  });
});
