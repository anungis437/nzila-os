import { beforeEach, describe, expect, it, vi } from 'vitest';
const port = vi.hoisted(() => ({ grants: [] as Array<{documentId:string}>, decisions: new Map<string,{effect:string}>(), read: vi.fn(), tx: {} }));
vi.mock('@/db/db', () => ({ db: { select: () => { const query = { from: () => query, where: async () => port.grants }; return query } } }));
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: async (_scope: unknown, fn: (tx: unknown) => unknown) => fn(port.tx) }));
vi.mock('@/lib/documents/case-document-read', () => ({ caseDocumentReadDecisionsIn: port.read }));
import { authorizeDocumentsForActor, filterAuthorizedDocumentsForActor } from './document-authorization-service';
const actor = { organizationId: 'org-1', actor: { userId: 'member' } };
beforeEach(() => { port.grants = []; port.decisions.clear(); port.read.mockReset().mockImplementation(async () => port.decisions) });
describe('document-authorization-service canonical case boundary', () => {
  it('does not let a standalone explicit grant bypass a denied privileged case document', async () => {
    port.grants = [{documentId:'document'}]; port.decisions.set('document',{effect:'deny'});
    const result = await authorizeDocumentsForActor({...actor,documents:[{id:'document',privacyLabel:'privileged',linkedEntityType:'grievance',linkedEntityId:'case'}]});
    expect(result[0]).toMatchObject({allowed:false,reason:'document_not_authorized'});
  });
  it.each(['case','grievance'])('uses the exact canonical document decision for %s-linked records', async kind => {
    port.decisions.set('own',{effect:'allow'}); port.decisions.set('other',{effect:'deny'});
    const documents = [{id:'own',linkedEntityType:kind,linkedEntityId:'case'},{id:'other',linkedEntityType:kind,linkedEntityId:'case'}];
    expect(await filterAuthorizedDocumentsForActor({...actor,documents})).toEqual([documents[0]]);
    expect(port.read).toHaveBeenCalledWith(port.tx,{organizationId:'org-1',userId:'member'},['own','other']);
  });
  it('preserves a legitimate explicit grant for an unlinked organization document', async () => {
    port.grants = [{documentId:'library'}];
    const result = await authorizeDocumentsForActor({...actor,documents:[{id:'library',privacyLabel:'privileged'}]});
    expect(result[0]).toMatchObject({allowed:true,reason:'explicit_grant'});
  });
});
