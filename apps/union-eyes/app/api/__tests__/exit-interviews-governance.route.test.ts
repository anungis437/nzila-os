import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  withApi: vi.fn(),
  ApiError: {
    badRequest: vi.fn((msg: string) => Object.assign(new Error(msg), { status: 400 })),
    notFound: vi.fn((msg: string) => Object.assign(new Error(msg), { status: 404 })),
    conflict: vi.fn((msg: string) => Object.assign(new Error(msg), { status: 409 })),
    forbidden: vi.fn((msg: string) => Object.assign(new Error(msg), { status: 403 })),
  },
  reviewer: vi.fn(),
  inserts: [] as Array<{ table: unknown; values: Record<string, unknown> }>,
  lockCalls: 0,
  selectQueue: [] as unknown[][],
  updateReturningQueue: [] as unknown[][],
  audit: vi.fn(),
  updates: [] as Array<{ table: unknown; set: Record<string, unknown> }>,
  erase: vi.fn(),
}));

const mockDb = {
  select: vi.fn(() => {
    const next = async () => (m.selectQueue.shift() ?? []) as unknown[];
    const chain: any = {
      from: vi.fn(() => chain),
      where: vi.fn(() => chain),
      limit: vi.fn(next),
      // The interview row is read under a row lock inside the transaction.
      for: vi.fn((mode: string) => { if (mode === 'update') m.lockCalls += 1; return next(); }),
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => next().then(resolve, reject),
    };
    return chain;
  }),
  update: vi.fn((table: unknown) => ({
    set: vi.fn((set: Record<string, unknown>) => (m.updates.push({ table, set }), {
      where: vi.fn(() => ({
        returning: vi.fn(async () => (m.updateReturningQueue.shift() ?? []) as unknown[]),
      })),
    })),
  })),
  insert: vi.fn((table: unknown) => ({
    values: vi.fn((values: Record<string, unknown>) => {
      m.inserts.push({ table, values });
      const done = Promise.resolve(undefined);
      return { then: done.then.bind(done), returning: vi.fn(async () => [{ id: `ev_${m.inserts.length}` }]) };
    }),
  })),
};

vi.mock('@/lib/api/framework', () => ({
  withApi: m.withApi,
  ApiError: m.ApiError,
}));
vi.mock('@/db/db', () => ({ db: mockDb }));
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: async (_o: unknown, fn: (tx: unknown) => Promise<unknown>) => fn(mockDb) }));
vi.mock('@/lib/audit/atomic-audit', () => ({ persistAtomicAudit: m.audit }));
vi.mock('@/lib/ai/knowledge-base-embeddings', () => ({ eraseKnowledgeBaseEmbeddings: m.erase }));
vi.mock('@/lib/knowledge-transfer/governance/reclassification-review', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/knowledge-transfer/governance/reclassification-review')>();
  return { ...actual, resolveReclassificationReviewer: m.reviewer };
});
vi.mock('@/lib/knowledge-transfer/governance/consent-controls', () => ({
  SENSITIVITY_LEVELS: {
    public_internal: { indexingAllowed: true, description: 'Internal' },
    restricted: { indexingAllowed: true, description: 'Restricted' },
    privileged: { indexingAllowed: false, description: 'Privileged' },
    legal_sensitive: { indexingAllowed: false, description: 'Legal' },
    executive_confidential: { indexingAllowed: false, description: 'Executive' },
  },
}));
vi.mock('drizzle-orm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('drizzle-orm')>();
  return {
    ...actual,
    and: vi.fn((...a: unknown[]) => ['and', ...a]),
    eq: vi.fn((col: unknown, val: unknown) => ['eq', (col as { name?: string })?.name, val]),
    or: vi.fn((...a: unknown[]) => ['or', ...a]),
  };
});

async function loadRoute() {
  return import('../exit-interviews/[id]/governance/route');
}

describe('exit-interviews/[id]/governance route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.audit.mockResolvedValue(undefined);
    m.erase.mockResolvedValue([]);
    m.selectQueue = [];
    m.updateReturningQueue = [];
    m.updates = [];
    m.inserts = [];
    m.lockCalls = 0;
    // The real resolver: no reviewer authority is designated.
    m.reviewer.mockImplementation(async (input: { organizationId: string; userId: string }) => {
      const actual = await vi.importActual<typeof import('@/lib/knowledge-transfer/governance/reclassification-review')>('@/lib/knowledge-transfer/governance/reclassification-review');
      return actual.resolveReclassificationReviewer(input);
    });
    m.withApi.mockImplementation(
      (_config: unknown, handler: (ctx: any) => Promise<unknown>) =>
        async (_request: NextRequest, ctx: any = { params: { id: 'iv_1' }, organizationId: 'org_1', userId: 'u1', body: {} }) => {
          try {
            const data = await handler(ctx);
            return new Response(JSON.stringify(data), { status: 200 });
          } catch (err) {
            return new Response(JSON.stringify({ error: (err as Error).message }), { status: (err as any).status ?? 500 });
          }
        },
    );
  });

  it('PATCH returns 400 when governance fields are missing', async () => {
    const { PATCH } = await loadRoute();
    const response = await PATCH(new NextRequest('http://localhost/api/exit-interviews/iv_1/governance', { method: 'PATCH' }), {
      params: { id: 'iv_1' }, organizationId: 'org_1', userId: 'u1', body: {},
    });
    expect(response.status).toBe(400);
  });

  it('PATCH returns 404 when interview is not found', async () => {
    const { PATCH } = await loadRoute();
    m.selectQueue.push([]);

    const response = await PATCH(new NextRequest('http://localhost/api/exit-interviews/iv_1/governance', { method: 'PATCH' }), {
      params: { id: 'iv_1' }, organizationId: 'org_1', userId: 'u1', body: { consentGranted: true },
    });

    expect(response.status).toBe(404);
  });

  // Retiree consent is the retiring employee's: an administrator's checkbox or note does not create it.
  it('PATCH refuses to record a consent grant with 409 and writes or audits nothing', async () => {
    const { PATCH } = await loadRoute();
    m.selectQueue.push([{ id: 'iv_1', sensitivityLevel: 'restricted', consentGranted: false }]);

    const response = await PATCH(new NextRequest('http://localhost/api/exit-interviews/iv_1/governance', { method: 'PATCH' }), {
      params: { id: 'iv_1' },
      organizationId: 'org_1',
      userId: 'u1',
      body: { sensitivityLevel: 'public_internal', consentGranted: true, consentNotes: 'consent on file' },
    });

    expect(response.status).toBe(409);
    expect(mockDb.update).not.toHaveBeenCalled();
    expect(mockDb.insert).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it('the body schema is strict: an unknown field (such as a consent timestamp) is rejected', async () => {
    vi.resetModules();
    await loadRoute();
    const config = m.withApi.mock.calls.at(-1)![0] as { body: { safeParse: (v: unknown) => { success: boolean } } };
    expect(config.body.safeParse({ consentGranted: false }).success).toBe(true);
    expect(config.body.safeParse({ consentGranted: false, consentGrantedAt: '2026-01-01' }).success).toBe(false);
    expect(config.body.safeParse({ sensitivityLevel: 'restricted', consentGrantedBy: 'u1' }).success).toBe(false);
  });

  // DEF-0B7-EXC-CONSENT-IS-ADMIN-ASSERTED-AND-RECLASSIFICATION-HAS-NO-REVIEW: a lowering is a review request, not a change.
  it('PATCH does not apply a lowering of sensitivity: it records a pending review request and its audit, and changes nothing else', async () => {
    const { PATCH } = await loadRoute();
    m.selectQueue.push([{ id: 'iv_1', sensitivityLevel: 'legal_sensitive', consentGranted: true }]);

    const response = await PATCH(new NextRequest('http://localhost/api/exit-interviews/iv_1/governance', { method: 'PATCH' }), {
      params: { id: 'iv_1' },
      organizationId: 'org_1',
      userId: 'u1',
      body: { sensitivityLevel: 'public_internal' },
    });

    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.data.sensitivityLevel).toBe('legal_sensitive');
    expect(json.indexingEligible).toBe(false);
    expect(json.reclassification).toMatchObject({ status: 'pending_review', applied: false, requestedLevel: 'public_internal', currentLevel: 'legal_sensitive' });
    expect(mockDb.update).not.toHaveBeenCalled();
    expect(m.lockCalls).toBe(1);
    expect(m.inserts).toHaveLength(1);
    expect(m.inserts[0].values).toMatchObject({
      eventType: 'governance_updated',
      payload: { kind: 'reclassification_review_requested', fromLevel: 'legal_sensitive', requestedLevel: 'public_internal', requestedBy: 'u1' },
    });
    expect(m.audit).toHaveBeenCalledTimes(1);
    expect(m.audit).toHaveBeenCalledWith(mockDb, expect.objectContaining({ action: 'exit_interview.reclassification_review_requested' }));
  });

  it('PATCH applies a consent withdrawal sent with a lowering, while the lowering itself stays pending', async () => {
    const { PATCH } = await loadRoute();
    m.selectQueue.push([{ id: 'iv_1', sensitivityLevel: 'executive_confidential', consentGranted: true }]);
    m.updateReturningQueue.push([{ id: 'iv_1', sensitivityLevel: 'executive_confidential', consentGranted: false }], []);

    const response = await PATCH(new NextRequest('http://localhost/api/exit-interviews/iv_1/governance', { method: 'PATCH' }), {
      params: { id: 'iv_1' }, organizationId: 'org_1', userId: 'u1', body: { sensitivityLevel: 'public_internal', consentGranted: false },
    });

    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.reclassification.status).toBe('pending_review');
    expect(m.updates[0].set).toMatchObject({ consentGranted: false });
    expect(m.updates[0].set).not.toHaveProperty('sensitivityLevel');
  });

  it('a reviewer decision is refused (403) and writes nothing while no reviewer authority is designated, even for an administrator', async () => {
    const { PATCH } = await loadRoute();
    const response = await PATCH(new NextRequest('http://localhost/api/exit-interviews/iv_1/governance', { method: 'PATCH' }), {
      params: { id: 'iv_1' }, organizationId: 'org_1', userId: 'admin-2',
      body: { reclassificationReview: { requestEventId: '00000000-0000-4000-8000-000000000001', decision: 'approve' } },
    });
    expect(response.status).toBe(403);
    expect((await response.json()).error).toMatch(/No reclassification reviewer authority/);
    expect(mockDb.select).not.toHaveBeenCalled();
    expect(mockDb.update).not.toHaveBeenCalled();
    expect(mockDb.insert).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  describe('when a reviewer authority exists (the decision path itself)', () => {
    const request = { id: 'ev_req', actorUserId: 'u1', payload: { kind: 'reclassification_review_requested', fromLevel: 'legal_sensitive', requestedLevel: 'public_internal', requestedBy: 'u1' } };
    const call = async (userId: string, decision: 'approve' | 'reject' = 'approve') => {
      const { PATCH } = await loadRoute();
      return PATCH(new NextRequest('http://localhost/api/exit-interviews/iv_1/governance', { method: 'PATCH' }), {
        params: { id: 'iv_1' }, organizationId: 'org_1', userId,
        body: { reclassificationReview: { requestEventId: '00000000-0000-4000-8000-000000000001', decision } },
      });
    };
    beforeEach(() => { m.reviewer.mockResolvedValue({ authorized: true, basis: 'test-designation' }); });

    it('the requester cannot decide their own request', async () => {
      m.selectQueue.push([{ id: 'iv_1', sensitivityLevel: 'legal_sensitive', consentGranted: true }], [request], []);
      const response = await call('u1');
      expect(response.status).toBe(403);
      expect(mockDb.update).not.toHaveBeenCalled();
      expect(m.audit).not.toHaveBeenCalled();
    });

    it('a request already decided cannot be decided again', async () => {
      m.selectQueue.push([{ id: 'iv_1', sensitivityLevel: 'legal_sensitive', consentGranted: true }], [request], [{ id: 'ev_d', payload: { kind: 'reclassification_review_decided', requestEventId: 'ev_req' } }]);
      expect((await call('reviewer-1')).status).toBe(409);
      expect(mockDb.update).not.toHaveBeenCalled();
    });

    it('a stale request (the interview moved since) is refused', async () => {
      m.selectQueue.push([{ id: 'iv_1', sensitivityLevel: 'executive_confidential', consentGranted: true }], [request], []);
      expect((await call('reviewer-1')).status).toBe(409);
      expect(mockDb.update).not.toHaveBeenCalled();
    });

    it('a second person with reviewer authority applies the lowering, with the decision in the event and the audit record', async () => {
      m.selectQueue.push([{ id: 'iv_1', sensitivityLevel: 'legal_sensitive', consentGranted: true }], [request], []);
      m.updateReturningQueue.push([{ id: 'iv_1', sensitivityLevel: 'public_internal', consentGranted: true }]);
      const response = await call('reviewer-1');
      expect(response.status).toBe(200);
      expect(m.updates[0].set).toMatchObject({ sensitivityLevel: 'public_internal', updatedBy: 'reviewer-1' });
      expect(m.audit).toHaveBeenCalledWith(mockDb, expect.objectContaining({
        action: 'exit_interview.governance_update',
        details: expect.objectContaining({ kind: 'reclassification_review_decided', decision: 'approve', requestEventId: 'ev_req', requestedBy: 'u1', previousSensitivity: 'legal_sensitive', newSensitivity: 'public_internal' }),
      }));
    });

    it('a rejection changes nothing on the interview and is recorded', async () => {
      m.selectQueue.push([{ id: 'iv_1', sensitivityLevel: 'legal_sensitive', consentGranted: true }], [request], []);
      const response = await call('reviewer-1', 'reject');
      expect(response.status).toBe(200);
      expect(mockDb.update).not.toHaveBeenCalled();
      expect(m.audit).toHaveBeenCalledWith(mockDb, expect.objectContaining({ action: 'exit_interview.reclassification_review_rejected' }));
    });
  });

  it('PATCH raises the sensitivity level at once, without touching consent', async () => {
    const { PATCH } = await loadRoute();
    m.selectQueue.push([{ id: 'iv_1', sensitivityLevel: 'public_internal', consentGranted: true }]);
    m.updateReturningQueue.push([{ id: 'iv_1', sensitivityLevel: 'restricted', consentGranted: true }]);

    const response = await PATCH(new NextRequest('http://localhost/api/exit-interviews/iv_1/governance', { method: 'PATCH' }), {
      params: { id: 'iv_1' },
      organizationId: 'org_1',
      userId: 'u1',
      body: { sensitivityLevel: 'restricted' },
    });

    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.data.sensitivityLevel).toBe('restricted');
    expect(json.indexingEligible).toBe(true);
    expect(json.reclassification).toBeUndefined();
    expect(m.updates[0].set).not.toHaveProperty('consentGranted');
    // Consent stands, so the knowledge-base copy is left alone.
    expect(m.updates).toHaveLength(1);
    expect(m.audit).toHaveBeenCalledWith(mockDb, expect.objectContaining({
      details: expect.objectContaining({ previousSensitivity: 'public_internal', newSensitivity: 'restricted' }),
    }));
  });

  it('PATCH withdrawal deactivates the knowledge-base copy in the same transaction, and audits it', async () => {
    const { PATCH } = await loadRoute();
    m.selectQueue.push([{ id: 'iv_1', sensitivityLevel: 'public_internal', consentGranted: true, knowledgeBaseId: 'kb_1' }]);
    m.updateReturningQueue.push(
      [{ id: 'iv_1', sensitivityLevel: 'public_internal', consentGranted: false, knowledgeBaseId: 'kb_1' }],
      [{ id: 'kb_1' }],
    );

    const response = await PATCH(new NextRequest('http://localhost/api/exit-interviews/iv_1/governance', { method: 'PATCH' }), {
      params: { id: 'iv_1' }, organizationId: 'org_1', userId: 'admin-1', body: { consentGranted: false },
    });

    expect(response.status).toBe(200);
    const { knowledgeBase } = await import('@/db/schema');
    expect(m.updates).toHaveLength(2);
    expect(m.updates[0].set).toMatchObject({ consentGranted: false, consentGrantedAt: null, consentGrantedBy: null });
    expect(m.updates[1].table).toBe(knowledgeBase);
    expect(m.updates[1].set).toMatchObject({ isActive: false });
    const { eq } = await import('drizzle-orm');
    expect(eq).toHaveBeenCalledWith(knowledgeBase.organizationId, 'org_1');
    expect(eq).toHaveBeenCalledWith(knowledgeBase.sourceType, 'exit_interview');
    expect(eq).toHaveBeenCalledWith(knowledgeBase.sourceId, 'iv_1');
    expect(eq).toHaveBeenCalledWith(knowledgeBase.id, 'kb_1');
    expect(m.audit).toHaveBeenCalledWith(mockDb, expect.objectContaining({
      details: expect.objectContaining({ newConsent: false, deactivatedKnowledgeBaseIds: ['kb_1'] }),
    }));
  });

  it('PATCH supports consent revocation path', async () => {
    const { PATCH } = await loadRoute();
    m.selectQueue.push([{ id: 'iv_1', sensitivityLevel: 'public_internal', consentGranted: true }]);
    m.updateReturningQueue.push([{ id: 'iv_1', sensitivityLevel: 'restricted', consentGranted: false }]);

    const response = await PATCH(new NextRequest('http://localhost/api/exit-interviews/iv_1/governance', { method: 'PATCH' }), {
      params: { id: 'iv_1' },
      organizationId: 'org_1',
      userId: 'u1',
      body: { consentGranted: false, sensitivityLevel: 'restricted' },
    });

    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.data.consentGranted).toBe(false);
    expect(json.indexingEligible).toBe(false);
  });

  // DEF-0B7-EXC-CONSENT-WITHDRAWAL-AND-RECLASSIFICATION-WITHDRAW-NOTHING-DERIVED: the embedding is a derivative and is erased, not only hidden.
  it('PATCH withdrawal erases the embedding of the knowledge-base copy in the same transaction, and audits it', async () => {
    const { PATCH } = await loadRoute();
    m.selectQueue.push([{ id: 'iv_1', sensitivityLevel: 'public_internal', consentGranted: true, knowledgeBaseId: 'kb_1' }]);
    m.updateReturningQueue.push(
      [{ id: 'iv_1', sensitivityLevel: 'public_internal', consentGranted: false, knowledgeBaseId: 'kb_1' }],
      [{ id: 'kb_1' }],
    );
    m.erase.mockResolvedValue(['kb_1']);

    const response = await PATCH(new NextRequest('http://localhost/api/exit-interviews/iv_1/governance', { method: 'PATCH' }), {
      params: { id: 'iv_1' }, organizationId: 'org_1', userId: 'admin-1', body: { consentGranted: false },
    });

    expect(response.status).toBe(200);
    expect(m.erase).toHaveBeenCalledWith(mockDb, { organizationId: 'org_1', sourceType: 'exit_interview', sourceId: 'iv_1', ids: ['kb_1'] });
    expect(m.audit).toHaveBeenCalledWith(mockDb, expect.objectContaining({
      details: expect.objectContaining({ erasedEmbeddingIds: ['kb_1'], deactivatedKnowledgeBaseIds: ['kb_1'] }),
    }));
  });

  it('PATCH reclassification to a level that is never indexed takes the copy out of service even while consent stands', async () => {
    const { PATCH } = await loadRoute();
    m.selectQueue.push([{ id: 'iv_1', sensitivityLevel: 'public_internal', consentGranted: true, knowledgeBaseId: 'kb_1' }]);
    m.updateReturningQueue.push(
      [{ id: 'iv_1', sensitivityLevel: 'legal_sensitive', consentGranted: true, knowledgeBaseId: 'kb_1' }],
      [{ id: 'kb_1' }],
    );
    m.erase.mockResolvedValue(['kb_1']);

    const response = await PATCH(new NextRequest('http://localhost/api/exit-interviews/iv_1/governance', { method: 'PATCH' }), {
      params: { id: 'iv_1' }, organizationId: 'org_1', userId: 'admin-1', body: { sensitivityLevel: 'legal_sensitive' },
    });

    expect(response.status).toBe(200);
    const { knowledgeBase } = await import('@/db/schema');
    expect(m.updates).toHaveLength(2);
    expect(m.updates[0].set).not.toHaveProperty('consentGranted');
    expect(m.updates[1].table).toBe(knowledgeBase);
    expect(m.updates[1].set).toMatchObject({ isActive: false });
    expect(m.erase).toHaveBeenCalledTimes(1);
    expect(m.audit).toHaveBeenCalledWith(mockDb, expect.objectContaining({
      details: expect.objectContaining({ newSensitivity: 'legal_sensitive', deactivatedKnowledgeBaseIds: ['kb_1'], erasedEmbeddingIds: ['kb_1'] }),
    }));
    expect((await response.json()).indexingEligible).toBe(false);
  });

  it('PATCH leaves the copy and its embedding alone when the interview stays indexable', async () => {
    const { PATCH } = await loadRoute();
    m.selectQueue.push([{ id: 'iv_1', sensitivityLevel: 'public_internal', consentGranted: true }]);
    m.updateReturningQueue.push([{ id: 'iv_1', sensitivityLevel: 'restricted', consentGranted: true }]);

    await PATCH(new NextRequest('http://localhost/api/exit-interviews/iv_1/governance', { method: 'PATCH' }), {
      params: { id: 'iv_1' }, organizationId: 'org_1', userId: 'u1', body: { sensitivityLevel: 'restricted' },
    });

    expect(m.erase).not.toHaveBeenCalled();
  });

  it('a failure to erase the embedding fails the whole change (nothing is reported as withdrawn)', async () => {
    const { PATCH } = await loadRoute();
    m.selectQueue.push([{ id: 'iv_1', sensitivityLevel: 'public_internal', consentGranted: true }]);
    m.updateReturningQueue.push([{ id: 'iv_1', sensitivityLevel: 'public_internal', consentGranted: false }], []);
    m.erase.mockRejectedValue(new Error('erase failed'));

    const response = await PATCH(new NextRequest('http://localhost/api/exit-interviews/iv_1/governance', { method: 'PATCH' }), {
      params: { id: 'iv_1' }, organizationId: 'org_1', userId: 'u1', body: { consentGranted: false },
    });

    expect(response.status).toBe(500);
    expect(m.audit).not.toHaveBeenCalled();
  });
});
