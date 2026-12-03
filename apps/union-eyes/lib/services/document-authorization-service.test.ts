import { beforeEach, describe, expect, it, vi } from 'vitest';
const port = vi.hoisted(() => ({
  grants: [] as Array<{documentId:string}>, decisions: new Map<string,{effect:string}>(), read: vi.fn(), tx: {},
  legacyCases: new Map<string,string>(), invalidNonCase: new Set<string>(), agreements: new Set<string>(),
  resolve: vi.fn(), staff: vi.fn(async () => false),
}));
vi.mock('@/db/db', () => ({ db: { select: () => { const query = { from: () => query, where: async () => port.grants }; return query } } }));
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: async (_scope: unknown, fn: (tx: unknown) => unknown) => fn(port.tx) }));
vi.mock('@/lib/documents/case-document-read', () => ({ caseDocumentReadDecisionsIn: port.read }));
vi.mock('@/lib/documents/document-link-authority', () => ({ resolveDocumentCaseId: port.resolve }));
vi.mock('@/lib/documents/case-document-target', () => ({ invalidNonCaseDocumentLinkIds: async (_exec: unknown, _org: string, ids: string[]) => new Set(ids.filter(id => port.invalidNonCase.has(id))) }));
vi.mock('@/lib/documents/agreement-target', () => ({ verifiedAgreementDocumentIdsIn: async (_tx: unknown, _org: string, ids: string[]) => new Set(ids.filter(id => port.agreements.has(id))) }));
vi.mock('@/lib/authority/store/route-adapter', () => ({ drizzleExecutor: (tx: unknown) => tx }));
vi.mock('@/lib/api-auth-guard', () => ({ hasRoleInOrganization: port.staff }));
import { authorizeDocumentsForActor, filterAuthorizedDocumentsForActor } from './document-authorization-service';
const actor = { organizationId: 'org-1', actor: { userId: 'member' } };
beforeEach(() => {
  port.grants = []; port.decisions.clear(); port.legacyCases.clear(); port.invalidNonCase.clear(); port.agreements.clear();
  port.read.mockReset().mockImplementation(async () => port.decisions);
  port.resolve.mockReset().mockImplementation(async (_tx: unknown, input: { linkedEntityId?: string | null }) => input.linkedEntityId ? port.legacyCases.get(input.linkedEntityId) ?? null : null);
  port.staff.mockReset().mockResolvedValue(false);
});
describe('document-authorization-service canonical case boundary', () => {
  it.each(['case','grievance'])('does not let a standalone explicit grant bypass a denied privileged %s document', async kind => {
    port.grants = [{documentId:'document'}]; port.decisions.set('document',{effect:'deny'});
    const result = await authorizeDocumentsForActor({...actor,documents:[{id:'document',privacyLabel:'privileged',linkedEntityType:kind,linkedEntityId:'case'}]});
    expect(result[0]).toMatchObject({allowed:false,reason:'document_not_authorized'});
  });
  it.each(['case','grievance'])('does not let a view grant restore a lost %s relationship', async kind => {
    port.grants = [{documentId:'revoked'}]; port.decisions.set('revoked',{effect:'deny'});
    const result = await authorizeDocumentsForActor({...actor,documents:[{id:'revoked',privacyLabel:'public_internal',linkedEntityType:kind,linkedEntityId:'case-1'}]});
    expect(result[0]?.allowed).toBe(false);
  });
  it.each(['case','grievance'])('uses the exact canonical document decision for %s-linked records', async kind => {
    port.decisions.set('own',{effect:'allow'}); port.decisions.set('other',{effect:'deny'});
    const documents = [{id:'own',linkedEntityType:kind,linkedEntityId:'case'},{id:'other',linkedEntityType:kind,linkedEntityId:'case'}];
    expect(await filterAuthorizedDocumentsForActor({...actor,documents})).toEqual([documents[0]]);
    expect(port.read).toHaveBeenCalledWith(port.tx,{organizationId:'org-1',userId:'member'},['own','other']);
    expect((await authorizeDocumentsForActor({...actor,documents}))[0]).toMatchObject({allowed:true,reason:'case_authority'});
  });
  it('preserves a legitimate explicit grant for an unlinked organization document', async () => {
    port.grants = [{documentId:'library'}];
    const result = await authorizeDocumentsForActor({...actor,documents:[{id:'library',privacyLabel:'privileged'}]});
    expect(result[0]).toMatchObject({allowed:true,reason:'explicit_grant'});
  });
  it.each([
    ['case', null], ['grievance', null], ['unknown', 'case-1'], [null, 'case-1'], ['unknown', null],
  ])('fails closed on malformed type/id %s/%s even with an explicit grant', async (linkedEntityType, linkedEntityId) => {
    port.grants = [{documentId:'broken'}]; port.decisions.set('broken',{effect:'allow'});
    const result = await authorizeDocumentsForActor({...actor,actor:{userId:'member',isStaff:true},
      documents:[{id:'broken',privacyLabel:'public_internal',linkedEntityType,linkedEntityId}]});
    expect(result[0]?.allowed).toBe(false);
    expect(port.read).toHaveBeenCalledWith(port.tx,expect.anything(),[]);
  });
  it('preserves a legacy case boundary under a recognized non-case spelling', async () => {
    port.grants = [{documentId:'legacy'}]; port.legacyCases.set('case-1','case-1');
    const result = await authorizeDocumentsForActor({...actor,actor:{userId:'office-user',isStaff:true},
      documents:[{id:'legacy',privacyLabel:'public_internal',linkedEntityType:'policy_library',linkedEntityId:'case-1'}]});
    expect(result[0]?.allowed).toBe(false);
  });
  it('refuses a non-case candidate whose stored links also name a case', async () => {
    port.invalidNonCase.add('mixed');
    const result = await authorizeDocumentsForActor({...actor,actor:{userId:'office-user',isStaff:true},
      documents:[{id:'mixed',privacyLabel:'public_internal',linkedEntityType:'collective_agreement',linkedEntityId:'agreement-1'}]});
    expect(result[0]?.allowed).toBe(false);
  });
  it('opens a non-case link as organization scope only when the server verified its same-tenant target', async () => {
    const library = {id:'library-doc',privacyLabel:'public_internal',linkedEntityType:'policy_library',linkedEntityId:'library-1'};
    expect((await authorizeDocumentsForActor({...actor,documents:[library]}))[0]?.allowed).toBe(false);
    port.agreements.add('agreement-doc');
    const agreement = {id:'agreement-doc',privacyLabel:'public_internal',linkedEntityType:'collective_agreement',linkedEntityId:'agreement-1'};
    expect((await authorizeDocumentsForActor({...actor,documents:[agreement]}))[0]).toMatchObject({allowed:true,reason:'org_scope_access'});
    expect(port.read).not.toHaveBeenCalledWith(port.tx,expect.anything(),expect.arrayContaining(['agreement-doc']));
  });

  describe('organization-level documents follow the rule the download applies', () => {
    const decide = async (document: Record<string, unknown>, options: { staff?: boolean; grant?: boolean; actor?: Record<string, unknown> } = {}) => {
      port.grants = options.grant ? [{documentId:'doc-1'}] : [];
      port.staff.mockResolvedValue(Boolean(options.staff));
      const [result] = await authorizeDocumentsForActor({ organizationId: 'org-1', actor: { userId: 'reader', ...options.actor },
        documents: [{ id: 'doc-1', linkedEntityType: null, linkedEntityId: null, ...document }] });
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
    it('does not open a privileged document to a representative without a grant', async () => {
      expect(await decide({ privacyLabel: 'privileged', uploadedBy: 'someone-else' }, { staff: true })).toBe(false);
      expect(await decide({ privacyLabel: 'privileged', uploadedBy: 'reader' })).toBe(false);
      expect(await decide({ privacyLabel: 'privileged', uploadedBy: 'someone-else' }, { grant: true })).toBe(true);
    });
    it('takes seniority as given by the caller and never looks it up when it is stated', async () => {
      expect(await decide({ privacyLabel: 'team_confidential', uploadedBy: 'someone-else' }, { actor: { isStaff: true } })).toBe(true);
      expect(port.staff).not.toHaveBeenCalled();
      expect(await decide({ privacyLabel: 'team_confidential', uploadedBy: 'someone-else' }, { staff: true, actor: { isStaff: false } })).toBe(false);
    });
    it('never lets seniority open a case document, and judges a document linked to another record by the same rule', async () => {
      port.decisions.set('doc-1',{effect:'deny'});
      expect(await decide({ privacyLabel: 'team_confidential', uploadedBy: 'someone-else', linkedEntityType: 'grievance', linkedEntityId: 'case-1' }, { staff: true })).toBe(false);
      expect(await decide({ privacyLabel: 'team_confidential', uploadedBy: 'someone-else', linkedEntityType: 'member', linkedEntityId: 'member-1' })).toBe(false);
    });
  });
});
