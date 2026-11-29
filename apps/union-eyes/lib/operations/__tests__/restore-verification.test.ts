import { describe, expect, it } from 'vitest';
import { measureRecovery } from '../restore-verification';
import { assertPermittedTarget } from '../../../scripts/dr/restore-verify';

describe('measureRecovery', () => {
  it('measures RTO from the incident when recorded, and RPO as the writes the restore did not bring back', () => {
    expect(measureRecovery({
      incidentAt: '2026-11-29T10:00:00Z',
      restoreStartedAt: '2026-11-29T10:05:00Z',
      restoreCompletedAt: '2026-11-29T10:35:00Z',
      lastSourceWriteAt: '2026-11-29T09:59:30Z',
      restoredLatestWriteAt: '2026-11-29T09:50:00Z',
    })).toEqual({ rtoSeconds: 2100, rpoSeconds: 570, notes: [] });
  });

  it('measures RTO from the restore start when no incident time is recorded, and RPO 0 when nothing was lost', () => {
    const m = measureRecovery({ restoreStartedAt: '2026-11-29T10:00:00Z', restoreCompletedAt: '2026-11-29T10:01:00Z', lastSourceWriteAt: '2026-11-29T09:00:00Z', restoredLatestWriteAt: '2026-11-29T09:00:00Z' });
    expect(m.rtoSeconds).toBe(60);
    expect(m.rpoSeconds).toBe(0);
  });

  it('leaves a figure null, with the reason, rather than estimating it', () => {
    const m = measureRecovery({ restoreCompletedAt: '2026-11-29T10:01:00Z' });
    expect(m.rtoSeconds).toBeNull();
    expect(m.rpoSeconds).toBeNull();
    expect(m.notes).toHaveLength(2);
    expect(measureRecovery({ incidentAt: '2026-11-29T11:00:00Z', restoreCompletedAt: '2026-11-29T10:00:00Z' }).rtoSeconds).toBeNull();
  });
});

describe('restore-verify target guard', () => {
  it('accepts a local database', () => {
    expect(() => assertPermittedTarget('postgresql://u:p@127.0.0.1:55436/restored', {})).not.toThrow();
    expect(() => assertPermittedTarget('postgresql://u:p@localhost/restored', {})).not.toThrow();
  });

  it('refuses a managed cloud database unless a founder-authorized drill is named', () => {
    const remote = 'postgresql://u:p@example-restore.postgres.database.azure.com:5432/db';
    expect(() => assertPermittedTarget(remote, {})).toThrow(/founder-authorized drill/);
    expect(() => assertPermittedTarget(remote, { UE_RESTORE_VERIFY_AUTHORIZED_DRILL: '  ' })).toThrow();
    expect(() => assertPermittedTarget(remote, { UE_RESTORE_VERIFY_AUTHORIZED_DRILL: 'DRILL-2026-12-01' })).not.toThrow();
  });
});
