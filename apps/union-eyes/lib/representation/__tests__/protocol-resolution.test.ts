import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  stored: { value: null as unknown },
  update: vi.fn(),
  audit: vi.fn(),
  locked: [] as string[],
}));

vi.mock('@/db/db', () => ({
  db: {
    query: { orgConfigurations: { findFirst: vi.fn(async () => (m.stored.value === null ? undefined : { value: m.stored.value })) } },
    update: vi.fn(() => ({ set: vi.fn((v: unknown) => ({ where: vi.fn(async () => m.update(v)) })) })),
    insert: vi.fn(),
    delete: vi.fn(),
  },
}));
vi.mock('@/lib/audit/atomic-audit', () => ({ persistAtomicAudit: m.audit }));
// These cases prove the historical org_configurations path, which applies while no version is recorded. The versioned
// path (append-only versions, approved version kept in force) is proven natively in
// db/__tests__/governance-instrument-versions.postgres.test.ts.
vi.mock('@/lib/authority/store/governance-instruments', () => ({
  readInstrumentHistory: async () => ({ kind: 'representation_protocol', key: 'default', current: null, pending: [], versions: [] }),
  appendInstrumentVersion: async () => { throw new Error('not reached on the historical path') },
  approveInstrumentVersion: async () => { throw new Error('not reached on the historical path') },
}));
vi.mock('@/lib/db/with-rls-context', () => ({
  withRLSContext: async (_org: unknown, fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      select: () => ({
        from: () => ({
          where: () => ({
            for: async (mode: string) => {
              m.locked.push(mode);
              return m.stored.value === null ? [] : [{ value: m.stored.value }];
            },
          }),
        }),
      }),
      update: () => ({ set: (v: unknown) => ({ where: async () => m.update(v) }) }),
    }),
}));
vi.mock('@/db/schema', () => ({
  orgConfigurations: { organizationId: 'organizationId', category: 'category', key: 'key' },
}));

import {
  PROTOCOL_LRO_LED,
  PROTOCOL_STEWARD_LED,
  PROTOCOL_NATIONAL_REP_LED,
  PROTOCOL_OFFICER_LED,
  resolveStoredProtocol,
  parseStoredProtocol,
} from '../protocol-types';
import {
  approveRepresentationProtocol,
  submitLegacyRepresentationProtocolForApproval,
  requireExecutableRepresentationProtocol,
  resolveRepresentationProtocol,
  getRepresentationProtocol,
  RepresentationProtocolNotExecutableError,
} from '../protocol-service';

const approved = (base = PROTOCOL_LRO_LED) => ({
  ...base,
  approval: { configuredBy: 'admin-a', configuredAt: '2026-10-01T00:00:00Z', approvedBy: 'admin-b', approvedAt: '2026-10-02T00:00:00Z' },
});

describe('representation protocol execution status (P0-C)', () => {
  beforeEach(() => {
    m.stored.value = null;
    m.update.mockClear();
    m.audit.mockReset();
    m.audit.mockResolvedValue(undefined);
    m.locked = [];
  });

  it('a missing configuration yields the steward default for display only', () => {
    const r = resolveStoredProtocol(null);
    expect(r).toMatchObject({ status: 'missing', executable: false });
    expect(r.protocol).toBe(PROTOCOL_STEWARD_LED);
  });

  it('historical settings without provenance are preserved but classified legacy and not executable', () => {
    const r = resolveStoredProtocol(PROTOCOL_LRO_LED);
    expect(r).toMatchObject({ status: 'legacy_unapproved', executable: false });
    expect(r.protocol.primaryRepresentative).toBe('lro');
  });

  it('a null or non-object approval block is malformed provenance, not legacy', () => {
    expect(resolveStoredProtocol({ ...PROTOCOL_LRO_LED, approval: null })).toMatchObject({ status: 'invalid', reason: 'malformed_provenance' });
    expect(resolveStoredProtocol({ ...PROTOCOL_LRO_LED, approval: { configuredBy: '' } })).toMatchObject({ status: 'invalid' });
  });

  it('adoption stamps the submitter as author, keeps settings, and still needs a different approver', async () => {
    m.stored.value = PROTOCOL_LRO_LED;
    expect(await approveRepresentationProtocol('org', 'admin-b')).toMatchObject({ ok: false, code: 'NOT_FOUND' });

    expect(await submitLegacyRepresentationProtocolForApproval('org', 'admin-a')).toEqual({ ok: true });
    const written = m.update.mock.calls[0][0] as { value: typeof PROTOCOL_LRO_LED & { approval: Record<string, string> } };
    expect(written.value.primaryRepresentative).toBe('lro');
    expect(written.value.approval).toMatchObject({ configuredBy: 'admin-a' });
    expect(written.value.approval.approvedBy).toBeUndefined();

    m.stored.value = written.value;
    expect(resolveStoredProtocol(m.stored.value)).toMatchObject({ status: 'pending_approval', executable: false });
    expect(await approveRepresentationProtocol('org', 'admin-a')).toMatchObject({ ok: false, code: 'SELF_APPROVAL_FORBIDDEN' });
  });

  it('adoption is refused for missing, already-provenanced and malformed records', async () => {
    expect(await submitLegacyRepresentationProtocolForApproval('org', 'admin-a')).toMatchObject({ ok: false, code: 'NOT_LEGACY' });
    m.stored.value = approved();
    expect(await submitLegacyRepresentationProtocolForApproval('org', 'admin-a')).toMatchObject({ ok: false, code: 'NOT_LEGACY' });
    m.stored.value = { version: 9 };
    expect(await submitLegacyRepresentationProtocolForApproval('org', 'admin-a')).toMatchObject({ ok: false, code: 'NOT_LEGACY' });
    expect(m.update).not.toHaveBeenCalled();
  });

  it.each([
    ['a string', 'steward'],
    ['an array', []],
    ['wrong version', { ...PROTOCOL_LRO_LED, version: 2 }],
    ['unknown representative', { ...PROTOCOL_LRO_LED, primaryRepresentative: 'chief_steward' }],
    ['partial permissions', { ...PROTOCOL_LRO_LED, stewardPermissions: { canFileGrievance: true } }],
    ['non-boolean permission', { ...PROTOCOL_LRO_LED, stewardPermissions: { ...PROTOCOL_LRO_LED.stewardPermissions, canEscalate: 'yes' } }],
    ['blank role', { ...PROTOCOL_LRO_LED, minimumFilingRole: ' ' }],
  ])('malformed value (%s) fails closed and falls back to the default for display', (_label, value) => {
    const r = resolveStoredProtocol(value);
    expect(r.executable).toBe(false);
    expect(r.status).toBe('invalid');
    expect(r.protocol).toBe(PROTOCOL_STEWARD_LED);
    expect(parseStoredProtocol(value).ok).toBe(false);
  });

  it('a configured but unapproved protocol is pending and not executable', () => {
    const value = { ...PROTOCOL_LRO_LED, approval: { configuredBy: 'admin-a', configuredAt: '2026-10-01T00:00:00Z' } };
    expect(resolveStoredProtocol(value)).toMatchObject({ status: 'pending_approval', executable: false });
  });

  it('self-approval is not independent approval', () => {
    const value = { ...PROTOCOL_LRO_LED, approval: { configuredBy: 'a', configuredAt: '2026-10-01T00:00:00Z', approvedBy: 'a', approvedAt: '2026-10-02T00:00:00Z' } };
    expect(resolveStoredProtocol(value)).toMatchObject({ status: 'invalid', executable: false, reason: 'approval_not_independent' });
  });

  it.each([
    ['CAPE LRO-led', PROTOCOL_LRO_LED, 'lro'],
    ['CUPE national-rep-led', PROTOCOL_NATIONAL_REP_LED, 'national_rep'],
    ['steward-led local', PROTOCOL_STEWARD_LED, 'steward'],
    ['officer-led local', PROTOCOL_OFFICER_LED, 'officer'],
  ])('an independently approved %s protocol is executable with its own authority', (_label, base, primary) => {
    const r = resolveStoredProtocol(approved(base));
    expect(r.executable).toBe(true);
    expect(r.protocol.primaryRepresentative).toBe(primary);
  });

  it.each([
    ['invalid configuration time', { configuredAt: 'yesterday' }],
    ['normalized-invalid calendar time', { configuredAt: '2026-02-30T00:00:00Z' }],
    ['future configuration', { configuredAt: '2027-01-01T00:00:00Z' }],
    ['future approval', { approvedAt: '2027-01-01T00:00:00Z' }],
    ['approval before configuration', { approvedAt: '2026-09-30T00:00:00Z' }],
    ['invalid approval timestamp', { approvedAt: '2026-10-02' }],
    ['partial approval actor', { approvedBy: undefined }],
    ['partial approval time', { approvedAt: undefined }],
    ['null approval actor', { approvedBy: null }],
    ['whitespace-obscured author', { configuredBy: 'admin-a ' }],
    ['whitespace-obscured approver', { approvedBy: 'admin-a ' }],
  ])('fails closed for %s on every selectable representation protocol', (_label, overrides) => {
    const now = new Date('2026-11-17T00:00:00Z');
    for (const base of [PROTOCOL_LRO_LED, PROTOCOL_NATIONAL_REP_LED, PROTOCOL_STEWARD_LED, PROTOCOL_OFFICER_LED]) {
      const valid = approved(base);
      expect(resolveStoredProtocol(valid, now).executable).toBe(true);
      const corrupted = { ...valid, approval: { ...valid.approval, ...overrides } };
      expect(resolveStoredProtocol(corrupted, now)).toMatchObject({ status: 'invalid', executable: false });
    }
  });

  it('accepts server-generated millisecond UTC timestamps and rejects a partial stored approval without writing', async () => {
    const now = new Date();
    const configuredAt = new Date(now.getTime() - 1000).toISOString();
    const value = { ...PROTOCOL_OFFICER_LED, approval: { configuredBy: 'admin-a', configuredAt, approvedBy: 'admin-b' } };
    expect(resolveStoredProtocol({ ...value, approval: { ...value.approval, approvedAt: now.toISOString() } }, now).executable).toBe(true);
    m.stored.value = value;
    expect(await approveRepresentationProtocol('org', 'admin-c')).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(m.update).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it('requireExecutableRepresentationProtocol throws for default and unapproved, returns approved', async () => {
    await expect(requireExecutableRepresentationProtocol('org')).rejects.toBeInstanceOf(RepresentationProtocolNotExecutableError);

    m.stored.value = PROTOCOL_LRO_LED;
    await expect(requireExecutableRepresentationProtocol('org')).rejects.toMatchObject({ code: 'REPRESENTATION_PROTOCOL_NOT_EXECUTABLE' });

    m.stored.value = approved();
    await expect(requireExecutableRepresentationProtocol('org')).resolves.toMatchObject({ primaryRepresentative: 'lro' });
  });

  it('getRepresentationProtocol still serves a display default without granting authority', async () => {
    expect(await getRepresentationProtocol('org')).toBe(PROTOCOL_STEWARD_LED);
    expect((await resolveRepresentationProtocol('org')).executable).toBe(false);
  });

  it('approval is refused for the author and for nothing-to-approve, and recorded for another admin', async () => {
    expect(await approveRepresentationProtocol('org', 'admin-a')).toMatchObject({ ok: false, code: 'NOT_FOUND' });

    m.stored.value = { ...PROTOCOL_LRO_LED, approval: { configuredBy: 'admin-a', configuredAt: '2026-10-01T00:00:00Z' } };
    expect(await approveRepresentationProtocol('org', 'admin-a')).toMatchObject({ ok: false, code: 'SELF_APPROVAL_FORBIDDEN' });
    expect(m.update).not.toHaveBeenCalled();

    expect(await approveRepresentationProtocol('org', 'admin-b')).toMatchObject({ ok: true });
    const written = m.update.mock.calls[0][0] as { value: { approval: { approvedBy: string } } };
    expect(written.value.approval.approvedBy).toBe('admin-b');
    // judged against a locked row, and recorded in the same transaction as the approval
    expect(m.locked).toContain('update');
    expect(m.audit).toHaveBeenCalledTimes(1);
    expect(m.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: 'representation_protocol.approve', userId: 'admin-b' }));

    m.stored.value = approved();
    expect(await approveRepresentationProtocol('org', 'admin-c')).toMatchObject({ ok: false, code: 'NOT_PENDING' });
    expect(m.audit).toHaveBeenCalledTimes(1);
  });

  it('does not report an approval whose audit record cannot be written', async () => {
    m.stored.value = { ...PROTOCOL_LRO_LED, approval: { configuredBy: 'admin-a', configuredAt: '2026-10-01T00:00:00Z' } };
    m.audit.mockRejectedValue(new Error('audit down'));
    await expect(approveRepresentationProtocol('org', 'admin-b')).rejects.toThrow('audit down');
  });
});
