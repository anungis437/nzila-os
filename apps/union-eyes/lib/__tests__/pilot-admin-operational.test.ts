import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  probePostgresPing,
  probeSecretPresence,
  probeDemoProfileEnforcement,
  unmeasuredProbes,
} from '../pilot-admin-operational';

describe('pilot-admin-operational: probePostgresPing', () => {
  it('reports pass when the runner resolves', async () => {
    const check = await probePostgresPing(async () => 1);
    expect(check.state).toBe('pass');
    expect(check.severity).toBe('info');
    expect(check.capabilityId).toBe('UE-DB-POSTGRES-PING');
  });

  it('reports fail with critical severity when the runner throws', async () => {
    const check = await probePostgresPing(async () => {
      throw new Error('boom');
    });
    expect(check.state).toBe('fail');
    expect(check.severity).toBe('critical');
    expect(String(check.observedValue)).toMatch(/boom/);
  });
});

describe('pilot-admin-operational: probeSecretPresence', () => {
  const KEY = 'UE_TEST_SECRET_PROBE';
  const originalValue = process.env[KEY];

  beforeEach(() => {
    delete process.env[KEY];
  });
  afterEach(() => {
    if (originalValue === undefined) delete process.env[KEY];
    else process.env[KEY] = originalValue;
  });

  it('fails when the env var is unset', () => {
    const check = probeSecretPresence(KEY, 'UE-TEST', 'Test secret', 'set it');
    expect(check.state).toBe('fail');
    expect(check.severity).toBe('error');
  });

  it('fails when the env var is empty string', () => {
    process.env[KEY] = '';
    const check = probeSecretPresence(KEY, 'UE-TEST', 'Test secret', 'set it');
    expect(check.state).toBe('fail');
  });

  it('passes when the env var is set', () => {
    process.env[KEY] = 'some-value';
    const check = probeSecretPresence(KEY, 'UE-TEST', 'Test secret', 'set it');
    expect(check.state).toBe('pass');
    expect(check.severity).toBe('info');
    // Must NOT echo the secret value.
    expect(String(check.observedValue)).not.toContain('some-value');
  });
});

describe('pilot-admin-operational: probeDemoProfileEnforcement', () => {
  it('passes when demo profile is inactive in production', () => {
    const check = probeDemoProfileEnforcement({ targetEnvironment: 'production' });
    expect(check.state).toBe('pass');
  });

  it('fails when a demo profile is active in staging', () => {
    const check = probeDemoProfileEnforcement({
      targetEnvironment: 'staging',
      ueFeatureProfile: 'demo',
    });
    expect(check.state).toBe('fail');
    expect(check.severity).toBe('critical');
  });

  it('passes when a demo profile is active in development', () => {
    const check = probeDemoProfileEnforcement({
      targetEnvironment: 'development',
      ueFeatureProfile: 'demo',
    });
    expect(check.state).toBe('pass');
  });

  it('fail-closed default (missing target env is treated as production)', () => {
    const check = probeDemoProfileEnforcement({
      ueFeatureProfile: 'demo',
    });
    expect(check.state).toBe('fail');
  });

  it.each(['demo', 'sample', 'placeholder', 'fixture', 'synthetic'])(
    'fails in staging when generic sentinel %s is active (Task H)',
    (sentinel) => {
      const check = probeDemoProfileEnforcement({
        targetEnvironment: 'staging',
        ueFeatureProfile: sentinel,
      });
      expect(check.state).toBe('fail');
    },
  );

  it.each(['cupe4373', 'cupe-4373', 'CUPE4373', 'acme', 'nzila'])(
    'does NOT treat customer-name token %s as a demo sentinel (Task H generic-only)',
    (customerName) => {
      const check = probeDemoProfileEnforcement({
        targetEnvironment: 'staging',
        ueFeatureProfile: customerName,
      });
      // Customer-name tokens must NOT trigger the demo guard — the guard is
      // for generic concept-level markers only. Boot-time env validation
      // (env-validation.ts z.never()) is the barrier for tenant-specific
      // fixtures, not this probe.
      expect(check.state).toBe('pass');
    },
  );
});

describe('pilot-admin-operational: unmeasuredProbes', () => {
  it('returns >=11 unknown probes with the full mandated shape (eight dependencies are now measured)', () => {
    const probes = unmeasuredProbes();
    expect(probes.length).toBeGreaterThanOrEqual(11);
    for (const p of probes) {
      expect(p.state).toBe('unknown');
      expect(p.severity).toBe('error');
      expect(p.capabilityId).toBeTruthy();
      expect(p.name).toBeTruthy();
      expect(p.expectedValue).toBeTruthy();
      expect(p.remediationGuidance).toBeTruthy();
      expect(p.observedValue).toBeNull();
    }
  });

  it('every probe has a unique capabilityId', () => {
    const probes = unmeasuredProbes();
    const ids = probes.map((p) => p.capabilityId);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('measured dependency and reminder backlog probes', () => {
  it('maps a service measurement truthfully: not configured is unknown, unreachable degraded is warn, ok is pass', async () => {
    const { fromServiceMeasurement } = await import('../pilot-admin-operational')
    const probe = { capabilityId: 'UE-REDIS-PING', name: 'Redis', dependency: 'redis', expectedValue: 'PONG', evidenceReference: 'x', remediationGuidance: 'Configure it.' }
    expect(fromServiceMeasurement(probe, { state: 'ok', ms: 3 })).toMatchObject({ state: 'pass', remediationGuidance: 'None — probe healthy.' })
    expect(fromServiceMeasurement(probe, { state: 'degraded', note: 'Redis not configured: rate limiting is degraded' })).toMatchObject({ state: 'unknown', remediationGuidance: 'Configure it.' })
    expect(fromServiceMeasurement(probe, { state: 'degraded', note: 'Redis unreachable' })).toMatchObject({ state: 'warn' })
    expect(fromServiceMeasurement(probe, { state: 'fail', note: 'down' })).toMatchObject({ state: 'fail', severity: 'error' })
  })

  it('reports the reminder backlog and worker freshness from what was measured', async () => {
    const { probeReminderQueueDepth, probeReminderWorkerHeartbeat } = await import('../pilot-admin-operational')
    expect(probeReminderQueueDepth({ overdue: 0, oldestOverdueMinutes: null, lastExecutionMinutes: null }).state).toBe('pass')
    expect(probeReminderQueueDepth({ overdue: 60, oldestOverdueMinutes: 2, lastExecutionMinutes: 1 }).state).toBe('warn')
    expect(probeReminderQueueDepth({ overdue: 3, oldestOverdueMinutes: 180, lastExecutionMinutes: 1 }).state).toBe('fail')
    // Idle with nothing due is healthy; work waiting with no recent execution is a failed worker.
    expect(probeReminderWorkerHeartbeat({ overdue: 0, oldestOverdueMinutes: null, lastExecutionMinutes: null }).state).toBe('pass')
    expect(probeReminderWorkerHeartbeat({ overdue: 4, oldestOverdueMinutes: 40, lastExecutionMinutes: 45 }).state).toBe('fail')
    expect(probeReminderWorkerHeartbeat({ overdue: 4, oldestOverdueMinutes: 5, lastExecutionMinutes: null }).state).toBe('fail')
    expect(probeReminderWorkerHeartbeat({ overdue: 4, oldestOverdueMinutes: 5, lastExecutionMinutes: 2 }).state).toBe('pass')
  })

  it('no longer reports the measured dependencies as unmeasured stubs', async () => {
    const { unmeasuredProbes } = await import('../pilot-admin-operational')
    const ids = unmeasuredProbes().map((p) => p.capabilityId)
    for (const measured of ['UE-REDIS-PING', 'UE-DJANGO-SIDECAR-HEALTH', 'UE-QUEUE-DEPTH', 'UE-WORKER-HEARTBEAT', 'UE-CLAMAV-PROBE', 'UE-STORAGE-PROBE', 'UE-DB-MIGRATIONS-APPLIED', 'UE-TENANT-ISOLATION']) expect(ids).not.toContain(measured)
    expect(unmeasuredProbes().every((p) => p.state === 'unknown')).toBe(true)
  })
})
