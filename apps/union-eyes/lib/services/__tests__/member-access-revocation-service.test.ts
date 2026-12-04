/**
 * ARTIFACT TYPE: Contract test
 * DOCTRINE_VERSION: 1.0.0
 *
 * PR #752 round 12: failure-injection proof for
 * lib/services/member-access-revocation-service.ts's revokeMemberAccess().
 * "Offboarding cannot be certified from an emitted event" — this service
 * is the synchronous, fail-closed replacement for the old event-driven
 * enforcement in lib/events/pilot-event-listeners.ts. Each of the four
 * revocation steps (session revocation, authOrganizationUsers disable,
 * case-access revocation, local status persistence) is independently
 * failure-injected here, proving:
 *   - `success` is only true when ALL four steps succeed;
 *   - a single failing step does not stop the OTHER steps from being
 *     attempted (maximizes access-denial coverage even under partial
 *     failure);
 *   - every failure is captured in `errors` with a stable, greppable
 *     prefix identifying which step failed.
 *
 * The canonical implementation uses actor/target/organization-bound native
 * auth-system scopes. The legacy raw business-system client throws in these
 * tests, so accidental fallback cannot satisfy a successful test.
 * Also covers reactivateMemberAccess(): symmetric re-enable of the durable
 * auth membership, no automatic session/case-access restoration, and
 * fail-closed behavior for both of its steps.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  revokeAllUserSessions: vi.fn(),
  authUpdateWhere: vi.fn(),
  caseAccessSelectWhere: vi.fn(),
  caseAccessUpdateWhere: vi.fn(),
  membersUpdateWhere: vi.fn(),
  updateCallCount: { n: 0 },
  failNthUpdate: { n: 0 },
  authReturning: vi.fn(),
  localReturning: vi.fn(),
  auth: vi.fn(),
  withAuthContext: vi.fn(),
  audit: vi.fn(),
  tenantContexts: [] as Array<{ organizationId: string }>,
  tenantBindingRefused: { on: false },
}));

vi.mock('@nzila/platform-auth/password', () => ({
  revokeAllUserSessions: m.revokeAllUserSessions,
}));

vi.mock('@nzila/db/system-client', () => ({
  get systemDb() { throw new Error('Legacy raw auth system client is forbidden'); },
}));
vi.mock('@nzila/platform-auth/entra/server', () => ({ auth: m.auth }));
vi.mock('@nzila/platform-auth/auth-execution', () => ({
  withAuthContext: m.withAuthContext,
  authDb: { update: (table: { organizationUserId?: unknown }) => {
    const isAuthTable = table.organizationUserId !== undefined;
    return { set: () => ({ where: (...args: unknown[]) => ({
      then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
        Promise.resolve().then(() => isAuthTable ? m.authUpdateWhere(...args) : m.membersUpdateWhere(...args)).then(resolve, reject),
      returning: isAuthTable ? m.authReturning : m.localReturning,
    }) }) };
  } },
}));

vi.mock('@nzila/db/schema', () => ({
  authOrganizationUsers: {
    organizationUserId: 'organizationUserId',
    userId: 'userId',
    organizationId: 'organizationId',
    isActive: 'isActive',
    updatedAt: 'updatedAt',
  },
}));

vi.mock('@/db/schema/domains/claims/grievance-lifecycle', () => ({
  grievanceCaseAccessAssignments: {
    id: 'id',
    userId: 'userId',
    organizationId: 'organizationId',
    status: 'status',
    updatedAt: 'updatedAt',
  },
}));

vi.mock('@/db/db', () => ({
  db: {
    // The live kernel relationships are counted with one raw query; ending them is the membership disable.
    execute: async () => (await m.caseAccessSelectWhere()).length === 0 ? [{ n: 0 }] : [{ n: (await m.caseAccessSelectWhere()).length }],
    select: () => ({ from: () => ({ where: m.caseAccessSelectWhere }) }),
    update: () => {
      m.updateCallCount.n += 1;
      const shouldFail = m.failNthUpdate.n > 0 && m.updateCallCount.n === m.failNthUpdate.n;
      const where = shouldFail
        ? () => Promise.reject(new Error('deadlock'))
        : m.membersUpdateWhere;
      return { set: () => ({ where }) };
    },
  },
}));

vi.mock('@/db/schema', () => ({
  organizationMembers: { id: 'id', status: 'status', deletedAt: 'deletedAt', updatedAt: 'updatedAt' },
}));

vi.mock('@/lib/db/with-rls-context', () => ({
  withSystemContext: async (operation: (tx: unknown) => Promise<unknown>) => operation((await import('@/db/db')).db),
  // The case-relationship count reads the authority kernel in the organization's own tenant transaction.
  withRLSContext: async (context: { organizationId: string }, operation: (tx: unknown) => Promise<unknown>) => {
    m.tenantContexts.push(context);
    if (m.tenantBindingRefused.on) throw Object.assign(new Error('MEMBERSHIP_REQUIRED'), { code: 'MEMBERSHIP_REQUIRED' });
    return operation((await import('@/db/db')).db);
  },
}));
vi.mock('@/lib/audit/atomic-audit', () => ({ persistAtomicAudit: m.audit }));

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

async function loadService() {
  return import('../member-access-revocation-service');
}

const baseInput = {
  membershipId: 'membership-1',
  authUserId: 'auth-user-1',
  organizationId: '10000000-0000-4000-8000-000000000001',
  newLocalStatus: 'inactive' as const,
  actorUserId: 'admin-1',
};

describe('revokeMemberAccess — fail-closed offboarding enforcement', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.tenantContexts.length = 0;
    m.tenantBindingRefused.on = false;
    m.auth.mockResolvedValue({ userId: 'admin-1' });
    m.audit.mockResolvedValue(undefined);
    m.withAuthContext.mockImplementation(async (_context, callback) => callback());
    m.updateCallCount.n = 0;
    m.failNthUpdate.n = 0;
    m.revokeAllUserSessions.mockResolvedValue(undefined);
    m.authUpdateWhere.mockResolvedValue(undefined);
    m.caseAccessSelectWhere.mockResolvedValue([]);
    m.caseAccessUpdateWhere.mockResolvedValue(undefined);
    m.membersUpdateWhere.mockResolvedValue(undefined);
  });

  it('reports success: true and every step true when all four steps succeed', async () => {
    const { revokeMemberAccess } = await loadService();

    const result = await revokeMemberAccess(baseInput);

    expect(result.success).toBe(true);
    expect(result.sessionsRevoked).toBe(true);
    expect(result.authMembershipDisabled).toBe(true);
    expect(result.localStatusUpdated).toBe(true);
    expect(result.errors).toEqual([]);
    expect(m.revokeAllUserSessions).toHaveBeenCalledWith('auth-user-1');
    expect(m.withAuthContext).toHaveBeenNthCalledWith(1, expect.objectContaining({
      phase: 'system', operation: 'revoke-sessions', actorUserId: 'admin-1', targetUserId: 'auth-user-1',
    }), expect.any(Function));
    expect(m.withAuthContext).toHaveBeenNthCalledWith(2, expect.objectContaining({
      phase: 'system', operation: 'membership-state', actorUserId: 'admin-1',
      targetUserId: 'auth-user-1', organizationId: baseInput.organizationId,
    }), expect.any(Function));
  });

  it('fails closed when session revocation throws — success: false, other steps still attempted', async () => {
    m.revokeAllUserSessions.mockRejectedValue(new Error('session store unreachable'));
    const { revokeMemberAccess } = await loadService();

    const result = await revokeMemberAccess(baseInput);

    expect(result.success).toBe(false);
    expect(result.sessionsRevoked).toBe(false);
    expect(result.authMembershipDisabled).toBe(true);
    expect(result.localStatusUpdated).toBe(true);
    expect(result.errors.some((e) => e.startsWith('session_revocation_failed:'))).toBe(true);
  });

  it('fails closed when the authOrganizationUsers disable throws — success: false', async () => {
    m.authUpdateWhere.mockRejectedValue(new Error('connection reset'));
    const { revokeMemberAccess } = await loadService();

    const result = await revokeMemberAccess(baseInput);

    expect(result.success).toBe(false);
    expect(result.authMembershipDisabled).toBe(false);
    expect(result.sessionsRevoked).toBe(true);
    expect(result.errors.some((e) => e.startsWith('auth_membership_disable_failed:'))).toBe(true);
  });

  it('fails closed when case-access revocation throws — success: false', async () => {
    m.caseAccessSelectWhere.mockRejectedValue(new Error('query timeout'));
    const { revokeMemberAccess } = await loadService();

    const result = await revokeMemberAccess(baseInput);

    expect(result.success).toBe(false);
    expect(result.errors.some((e) => e.startsWith('case_access_revocation_failed:'))).toBe(true);
    expect(result.sessionsRevoked).toBe(true);
    expect(result.authMembershipDisabled).toBe(true);
  });

  it('fails closed when local status persistence throws — success: false', async () => {
    // caseAccessSelectWhere defaults to [] (no active assignments), so the
    // ONLY db.update() call the service makes is the local
    // organizationMembers status/deletedAt persistence — fail that one.
    m.failNthUpdate.n = 1;
    const { revokeMemberAccess } = await loadService();

    const result = await revokeMemberAccess(baseInput);

    expect(result.success).toBe(false);
    expect(result.localStatusUpdated).toBe(false);
    expect(result.sessionsRevoked).toBe(true);
    expect(result.authMembershipDisabled).toBe(true);
    expect(result.errors.some((e) => e.startsWith('local_status_update_failed:'))).toBe(true);
  });

  it('binds the real auth user, not the membership row id, to scoped session revocation', async () => {
    const distinctInput = {
      membershipId: 'membership-row-uuid-AAAA',
      authUserId: 'real-auth-user-uuid-BBBB',
      organizationId: baseInput.organizationId,
      newLocalStatus: 'deleted' as const,
    };
    const { revokeMemberAccess } = await loadService();

    await revokeMemberAccess(distinctInput);

    expect(m.revokeAllUserSessions).toHaveBeenCalledWith('real-auth-user-uuid-BBBB');
    expect(m.revokeAllUserSessions).not.toHaveBeenCalledWith('membership-row-uuid-AAAA');
    expect(m.withAuthContext).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'system', operation: 'revoke-sessions', actorUserId: 'admin-1',
      targetUserId: distinctInput.authUserId, organizationId: distinctInput.organizationId,
    }), expect.any(Function));
  });

  it('reports the live kernel case relationships the membership disable ends', async () => {
    m.caseAccessSelectWhere.mockResolvedValue([{ id: 'assignment-1' }, { id: 'assignment-2' }]);
    const { revokeMemberAccess } = await loadService();

    const result = await revokeMemberAccess(baseInput);

    expect(result.success).toBe(true);
    expect(result.caseAccessRevokedCount).toBe(2);
    // The count is read in the organization's own tenant transaction: the system role holds no grant on the authority kernel.
    expect(m.tenantContexts).toEqual([{ organizationId: baseInput.organizationId }]);
    // Kernel relationships are not rewritten: the membership disable ends them. Only the local status update runs.
    expect(m.membersUpdateWhere).toHaveBeenCalledTimes(1);
  });

  it('says the relationships were not counted, never zero, when the administrator cannot bind the organization, and still revokes', async () => {
    m.tenantBindingRefused.on = true;
    const { revokeMemberAccess } = await loadService();

    const result = await revokeMemberAccess(baseInput);

    expect(result.caseAccessRevokedCount).toBeNull();
    expect(result.success).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.sessionsRevoked).toBe(true);
    expect(result.authMembershipDisabled).toBe(true);
    expect(result.localStatusUpdated).toBe(true);
    expect(m.audit).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'member.access.deactivate', details: expect.objectContaining({ liveCaseRelationships: null }) }),
      'success',
    );
  });
});

const reactivateBaseInput = {
  membershipId: 'membership-1',
  authUserId: 'auth-user-1',
  organizationId: '10000000-0000-4000-8000-000000000001',
  actorUserId: 'admin-1',
};

describe('reactivateMemberAccess — atomic, fail-closed reactivation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.auth.mockResolvedValue({ userId: 'admin-1' });
    m.audit.mockResolvedValue(undefined);
    m.withAuthContext.mockImplementation(async (_context, callback) => callback());
    m.updateCallCount.n = 0;
    m.failNthUpdate.n = 0;
    m.authUpdateWhere.mockResolvedValue(undefined);
    m.membersUpdateWhere.mockResolvedValue(undefined);
    m.authReturning.mockResolvedValue([{ organizationUserId: 'org-user-1' }]);
    m.localReturning.mockResolvedValue([{ id: 'membership-1' }]);
    m.caseAccessSelectWhere.mockResolvedValue([]);
    m.tenantBindingRefused.on = false;
    m.tenantContexts.length = 0;
  });

  it('refuses to revive dormant authority: live mandates, delegations or case assignments from before block reinstatement', async () => {
    m.caseAccessSelectWhere.mockResolvedValue([{}, {}])
    const { reactivateMemberAccess } = await loadService();

    const result = await reactivateMemberAccess(reactivateBaseInput);

    expect(result).toMatchObject({ success: false, authMembershipReenabled: false, localStatusUpdated: false, dormantAuthority: 2 });
    expect(result.errors).toEqual(['dormant_authority_requires_disposition: 2']);
    expect(m.withAuthContext).not.toHaveBeenCalled();
    expect(m.tenantContexts).toEqual([{ organizationId: reactivateBaseInput.organizationId }]);
    expect(m.audit).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ action: 'member.access.reactivate', details: expect.objectContaining({ dormantAuthority: 2 }) }), 'failure');
  });

  it('refuses reinstatement when dormant authority cannot be counted', async () => {
    m.tenantBindingRefused.on = true;
    const { reactivateMemberAccess } = await loadService();

    const result = await reactivateMemberAccess(reactivateBaseInput);

    expect(result.success).toBe(false);
    expect(result.dormantAuthority).toBeNull();
    expect(result.errors[0]).toMatch(/^dormant_authority_not_measured/);
    expect(m.withAuthContext).not.toHaveBeenCalled();
  });

  it('re-enables authOrganizationUsers and restores local status when both writes succeed in the same transaction', async () => {
    const { reactivateMemberAccess } = await loadService();

    const result = await reactivateMemberAccess(reactivateBaseInput);

    expect(result.success).toBe(true);
    expect(result.authMembershipReenabled).toBe(true);
    expect(result.localStatusUpdated).toBe(true);
    expect(result.errors).toEqual([]);
    expect(m.withAuthContext).toHaveBeenCalledTimes(1);
    expect(m.withAuthContext).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'system', operation: 'membership-state', actorUserId: 'admin-1',
      targetUserId: reactivateBaseInput.authUserId, organizationId: reactivateBaseInput.organizationId,
    }), expect.any(Function));
  });

  it('does not call revokeAllUserSessions on reactivation', async () => {
    const { reactivateMemberAccess } = await loadService();

    await reactivateMemberAccess(reactivateBaseInput);

    expect(m.revokeAllUserSessions).not.toHaveBeenCalled();
  });

  it('never restores case access on reactivation — revoked access stays revoked; it is only counted, in the tenant transaction', async () => {
    const { reactivateMemberAccess } = await loadService();

    await reactivateMemberAccess(reactivateBaseInput);

    expect(m.caseAccessUpdateWhere).not.toHaveBeenCalled();
    expect(m.tenantContexts).toEqual([{ organizationId: reactivateBaseInput.organizationId }]);
  });

  it('the auth-membership write succeeding does NOT grant partial authority when the local write then throws — both flags stay false', async () => {
    m.localReturning.mockRejectedValue(new Error('deadlock'));
    const { reactivateMemberAccess } = await loadService();

    const result = await reactivateMemberAccess(reactivateBaseInput);

    // Round-13's independent-try/catch shape would have reported
    // authMembershipReenabled: true here even though the local write
    // failed — proving the auth store was already re-enabled while the
    // overall operation still 502s. The atomic transaction must report
    // BOTH as false: nothing may be reported as active until the whole
    // transaction commits.
    expect(result.success).toBe(false);
    expect(result.authMembershipReenabled).toBe(false);
    expect(result.localStatusUpdated).toBe(false);
    expect(result.errors.some((e) => e.startsWith('reactivation_transaction_failed:'))).toBe(true);
  });

  it('the local write succeeding does NOT grant partial authority when the auth-membership write throws first — both flags stay false', async () => {
    m.authReturning.mockRejectedValue(new Error('connection reset'));
    const { reactivateMemberAccess } = await loadService();

    const result = await reactivateMemberAccess(reactivateBaseInput);

    expect(result.success).toBe(false);
    expect(result.authMembershipReenabled).toBe(false);
    expect(result.localStatusUpdated).toBe(false);
    // the local write must never even run since the auth write throws first
    expect(m.localReturning).not.toHaveBeenCalled();
  });

  it('fails closed when the auth-membership update matches zero rows (RETURNING empty) — does not silently activate', async () => {
    m.authReturning.mockResolvedValue([]);
    const { reactivateMemberAccess } = await loadService();

    const result = await reactivateMemberAccess(reactivateBaseInput);

    expect(result.success).toBe(false);
    expect(result.authMembershipReenabled).toBe(false);
    expect(result.localStatusUpdated).toBe(false);
    expect(result.errors.some((e) => e.includes('auth_membership_row_not_found'))).toBe(true);
    expect(m.localReturning).not.toHaveBeenCalled();
  });

  it('fails closed when the local membership update matches zero rows (RETURNING empty) — does not silently activate', async () => {
    m.localReturning.mockResolvedValue([]);
    const { reactivateMemberAccess } = await loadService();

    const result = await reactivateMemberAccess(reactivateBaseInput);

    expect(result.success).toBe(false);
    expect(result.authMembershipReenabled).toBe(false);
    expect(result.localStatusUpdated).toBe(false);
    expect(result.errors.some((e) => e.includes('local_membership_row_not_found'))).toBe(true);
  });

  it('refuses reactivation without an authenticated actor before any authority write', async () => {
    m.auth.mockResolvedValueOnce({ userId: null });
    const { reactivateMemberAccess } = await loadService();
    const result = await reactivateMemberAccess(reactivateBaseInput);
    expect(result.success).toBe(false);
    expect(m.withAuthContext).not.toHaveBeenCalled();
    expect(m.authReturning).not.toHaveBeenCalled();
    expect(m.localReturning).not.toHaveBeenCalled();
  });
});

describe('durable audit of access changes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.auth.mockResolvedValue({ userId: 'admin-1' });
    m.audit.mockResolvedValue(undefined);
    m.withAuthContext.mockImplementation(async (_context, callback) => callback());
    m.updateCallCount.n = 0;
    m.failNthUpdate.n = 0;
    m.revokeAllUserSessions.mockResolvedValue(undefined);
    m.authUpdateWhere.mockResolvedValue(undefined);
    m.caseAccessSelectWhere.mockResolvedValue([]);
    m.membersUpdateWhere.mockResolvedValue(undefined);
    m.authReturning.mockResolvedValue([{ organizationUserId: 'ou-1' }]);
    m.localReturning.mockResolvedValue([{ id: 'membership-1' }]);
  });

  it('records the deactivation on the same transaction as the local status change, attributed to the administrator', async () => {
    const { revokeMemberAccess } = await loadService();
    const { db } = await import('@/db/db');
    const result = await revokeMemberAccess(baseInput);

    expect(result.success).toBe(true);
    expect(m.audit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ userId: 'admin-1', action: 'member.access.deactivate', resourceId: 'membership-1' }),
      'success',
    );
  });

  it('audits an incomplete offboarding as a failure while still applying the local denial', async () => {
    m.revokeAllUserSessions.mockRejectedValue(new Error('redis down'));
    const { revokeMemberAccess } = await loadService();
    const result = await revokeMemberAccess({ ...baseInput, newLocalStatus: 'deleted' });

    expect(result.success).toBe(false);
    expect(result.localStatusUpdated).toBe(true);
    expect(m.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'member.access.delete' }),
      'failure',
    );
  });

  it('F06 A3: makes the attempt durable before any store is touched, and the outcome after the local change', async () => {
    const order: string[] = [];
    m.audit.mockImplementation(async (_tx: unknown, entry: { action: string }) => { order.push(entry.action); });
    m.revokeAllUserSessions.mockImplementation(async () => { order.push('sessions'); });
    const { revokeMemberAccess } = await loadService();

    const result = await revokeMemberAccess(baseInput);

    expect(result).toMatchObject({ success: true, intentRecorded: true });
    expect(order).toEqual(['member.access.deactivate_attempt', 'sessions', 'member.access.deactivate']);
  });

  it('F06 A3: still revokes when the attempt cannot be recorded (denial is the safe direction) and says it was not recorded', async () => {
    m.audit.mockRejectedValueOnce(new Error('audit down'));
    const { revokeMemberAccess } = await loadService();

    const result = await revokeMemberAccess({ ...baseInput, newLocalStatus: 'deleted' });

    expect(result).toMatchObject({ success: true, sessionsRevoked: true, authMembershipDisabled: true, localStatusUpdated: true, intentRecorded: false });
    expect(m.audit).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'member.access.delete', details: expect.objectContaining({ attemptRecorded: false }) }),
      'success',
    );
  });

  it('does not report the local status as updated when the audit write fails', async () => {
    m.audit.mockRejectedValue(new Error('audit down'));
    const { revokeMemberAccess } = await loadService();
    const result = await revokeMemberAccess(baseInput);

    expect(result.success).toBe(false);
    expect(result.localStatusUpdated).toBe(false);
  });

  it('refuses to reactivate, granting nothing, when the attempt cannot be recorded', async () => {
    m.audit.mockRejectedValue(new Error('audit down'));
    const { reactivateMemberAccess } = await loadService();
    const result = await reactivateMemberAccess(reactivateBaseInput);

    expect(result.success).toBe(false);
    expect(result.authMembershipReenabled).toBe(false);
    expect(result.errors[0]).toMatch(/^audit_unavailable/);
    expect(m.authReturning).not.toHaveBeenCalled();
  });

  it('records the attempt before the grant and the outcome after it', async () => {
    const { reactivateMemberAccess } = await loadService();
    const result = await reactivateMemberAccess(reactivateBaseInput);

    expect(result.success).toBe(true);
    expect(m.audit.mock.calls.map((c) => c[1].action)).toEqual([
      'member.access.reactivate_attempt',
      'member.access.reactivate',
    ]);
  });
});
