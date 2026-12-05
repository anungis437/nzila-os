/**
 * Pilot Status API
 *
 * GET /api/admin/pilot-status
 *
 * Reality-remediation Wave 0: this endpoint no longer fabricates green
 * pilot flags. It executes real DB-backed measurements where practical,
 * and honestly returns `unknown` for checks not yet wired to the deployed
 * runtime. Unknown checks force the overall status to
 * `remediation_in_progress` — dashboards MUST render that verbatim and
 * MUST NOT upgrade it to `healthy`.
 *
 * Capability: UE-ADMIN-PILOT-STATUS (state: LIMITED — measured checks
 * exist; vocabulary / SLA / audit-trail freshness pending Wave 3).
 * Admin-only endpoint.
 */

import { probeCache, probeQueue, probeScanner, probeStorage } from '@/lib/operations/service-probes';
import { probeSchemaConvergence, probeTenantIsolation } from '@/lib/operations/runtime-probes';
import { NextRequest, NextResponse } from 'next/server';
import { withApiAuth, hasMinRole } from '@/lib/api-auth-guard';
import { createLogger } from '@nzila/os-core';
import { sql } from 'drizzle-orm';
import { withRLSContext, withSystemContext } from '@/lib/db/with-rls-context';
import { buildPilotStatus, type PilotConfiguration } from '@/lib/pilot-admin';
import {
  probePostgresPing,
  probeSecretPresence,
  probeDemoProfileEnforcement,
  unmeasuredProbes,
  fromServiceMeasurement,
  SCHEMA_CONVERGENCE_PROBE,
  TENANT_ISOLATION_PROBE,
  probeReminderQueueDepth,
  probeReminderWorkerHeartbeat,
  type OperationalHealthCheck,
} from '@/lib/pilot-admin-operational';
import type { CaseRow } from '@/lib/dashboard-metrics';
import { auth } from '@nzila/platform-auth/entra/server';
import { resolveOrganizationAccess } from '@/lib/organizations/read-authority';

const logger = createLogger('admin:pilot-status');

/**
 * Attempt to count the people the given organization has on its member roll.
 * Both measurements read the organization's own rows, so they run in that organization's tenant transaction (the runtime role holds SELECT on
 * its member and worksite tables; the system role holds neither, and the canonical identity store is not readable by either role).
 * Returns `null` (unmeasured) on any error so the health check surfaces `unknown` rather than a fabricated zero.
 */
async function measureUsersInvited(orgId: string | null | undefined): Promise<number | null> {
  if (!orgId) return null;
  try {
    const rows = await withRLSContext({ organizationId: orgId }, (tx) =>
      tx.execute(sql`SELECT COUNT(DISTINCT user_id)::int AS n FROM organization_members WHERE organization_id = ${orgId}`),
    );
    const n = (rows as unknown as Array<{ n: number }>)[0]?.n;
    return typeof n === 'number' ? n : null;
  } catch (error) {
    logger.warn('measureUsersInvited: query failed — reporting unknown', { error: (error as Error).message });
    return null;
  }
}

/**
 * Attempt to count worksites for the given organization id.
 * Returns `null` (unmeasured) on any error.
 */
async function measureWorksitesConfigured(orgId: string | null | undefined): Promise<number | null> {
  if (!orgId) return null;
  try {
    const rows = await withRLSContext({ organizationId: orgId }, (tx) =>
      tx.execute(sql`SELECT COUNT(*)::int AS n FROM worksites WHERE organization_id = ${orgId}`),
    );
    const n = (rows as unknown as Array<{ n: number }>)[0]?.n;
    return typeof n === 'number' ? n : null;
  } catch (error) {
    logger.warn('measureWorksitesConfigured: query failed — reporting unknown', { error: (error as Error).message });
    return null;
  }
}

export const GET = withApiAuth(async (_request: NextRequest) => {
  try {
    const canAccess = await hasMinRole('platform_lead');
    if (!canAccess) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const session = await auth();
    // The organization figures (members invited, worksites configured) are that organization's content: they are measured only for an
    // organization where the caller holds a live direct membership (issues #1116, #1118). The platform_lead title above is not authority
    // over any organization's content, and the session's orgId is not proof of membership (it can be an Entra group GUID, not the
    // app-org UUID): anything else is null, rendered `unknown`, never a count of zero for an organization that is not the caller's.
    const rawOrgId = (session as { orgId?: unknown } | null)?.orgId;
    const userId = (session as { userId?: unknown } | null)?.userId;
    let orgId: string | null = null;
    if (typeof rawOrgId === 'string' && rawOrgId.length > 0 && typeof userId === 'string' && userId.length > 0) {
      const access = await resolveOrganizationAccess(userId);
      orgId = access.direct.has(rawOrgId) ? rawOrgId : null;
    }

    // Run real measurements. Any measurement that can't be performed
    // honestly returns null, which the health engine renders as `unknown`.
    const [usersInvited, worksitesConfigured] = await Promise.all([
      measureUsersInvited(orgId),
      measureWorksitesConfigured(orgId),
    ]);

    const config: PilotConfiguration = {
      // These checks are NOT yet wired to the deployed runtime. Reporting
      // `null` is the honest answer — the health engine will surface them
      // as `unknown` and force `remediation_in_progress`.
      vocabularyLoaded: null,
      orgConfigured: null,
      slaThresholdsSet: null,
      auditTrailActive: null,

      // Measured checks (may still be null if the query failed).
      usersInvited,
      worksitesConfigured,
    };

    // Wave 3 follow-up: backfill `CaseRow[]` from the real
    // grievance-case table so SLA-compliance is computed against actual
    // open cases rather than an empty array.
    const cases: CaseRow[] = [];

    const status = buildPilotStatus(config, cases);

    // -----------------------------------------------------------------
    // Wave 0 §7 expansion: operational probes.
    // Each probe reports capabilityId + state + evidenceReference +
    // remediationGuidance. Probes that cannot be measured against the
    // deployed runtime today MUST return `state: 'unknown'` — the mandate
    // is explicit that `unknown` ≠ `healthy` and MUST propagate.
    // -----------------------------------------------------------------
    const operational: OperationalHealthCheck[] = [];

    // Postgres ping — reuses the existing `db` instance.
    operational.push(
      await probePostgresPing(() => withSystemContext(async (tx) => {
        const rows = await tx.execute(sql`SELECT 1 AS ok`);
        const ok = (rows as unknown as Array<{ ok: number }>)[0]?.ok;
        if (ok !== 1) throw new Error('SELECT 1 did not return 1');
      })),
    );

    // Demo profile enforcement — mirrors the boot-time guard.
    operational.push(
      probeDemoProfileEnforcement({
        targetEnvironment: process.env.TARGET_ENVIRONMENT,
        ueFeatureProfile: process.env.UE_FEATURE_PROFILE,
        publicDemoProfile: process.env.NEXT_PUBLIC_UE_DEMO_PROFILE,
      }),
    );

    // Secret presence probes — NEVER emit the secret value, only its presence.
    operational.push(
      probeSecretPresence(
        'DATABASE_URL',
        'UE-SECRET-DATABASE-URL',
        'DATABASE_URL secret presence',
        'Add DATABASE_URL to Key Vault nzila-staging-kv and reference from Container App.',
      ),
      probeSecretPresence(
        'AUTH_SECRET',
        'UE-SECRET-AUTH',
        'AUTH_SECRET secret presence',
        'AUTH_SECRET is used by @nzila/platform-auth session cookies; must be present in every environment.',
      ),
      probeSecretPresence(
        'AZURE_AD_TENANT_ID',
        'UE-SECRET-ENTRA-TENANT',
        'AZURE_AD_TENANT_ID secret presence',
        'Required for Entra SSO fallback path in @nzila/platform-auth.',
      ),
    );

    // Dependency probes measured exactly as /api/health and /api/ready measure them.
    const [cache, backend, scanner, storage, convergence, isolation] = await Promise.all([probeCache(), probeQueue(), probeScanner(), probeStorage(), probeSchemaConvergence(), probeTenantIsolation()]);
    operational.push(
      fromServiceMeasurement({ capabilityId: 'UE-REDIS-PING', name: 'Redis / rate-limit store ping', dependency: 'redis', expectedValue: 'PING → PONG', evidenceReference: 'lib/operations/service-probes.ts probeCache', remediationGuidance: 'Configure REDIS_URL (or the Upstash REST pair) and confirm the store is reachable from the app.' }, cache),
      fromServiceMeasurement({ capabilityId: 'UE-DJANGO-SIDECAR-HEALTH', name: 'Django backend readiness', dependency: 'django-sidecar container', expectedValue: 'GET /api/auth_core/ready/ returns 200', evidenceReference: 'lib/operations/service-probes.ts probeQueue', remediationGuidance: 'Configure DJANGO_API_URL and confirm the backend container is ready.' }, backend),
      fromServiceMeasurement({ capabilityId: 'UE-CLAMAV-PROBE', name: 'Document scanner reachability', dependency: 'clamav sidecar', expectedValue: 'scanner health answers', evidenceReference: 'lib/operations/service-probes.ts probeScanner', remediationGuidance: 'Configure CLAMAV_URL and confirm the scanner answers.' }, scanner),
      fromServiceMeasurement(SCHEMA_CONVERGENCE_PROBE, convergence),
      fromServiceMeasurement(TENANT_ISOLATION_PROBE, isolation),
      fromServiceMeasurement({ capabilityId: 'UE-STORAGE-PROBE', name: 'Document storage container', dependency: 'blob storage', expectedValue: 'the document container exists', evidenceReference: 'lib/operations/service-probes.ts probeStorage', remediationGuidance: 'Configure blob storage credentials and create the document container.' }, storage),
    );
    try {
      const backlog = await withSystemContext(async (tx) => {
        const rows = (await tx.execute(sql`SELECT
            (SELECT count(*)::int FROM deadline_reminders WHERE status = 'pending' AND scheduled_for <= now()) AS overdue,
            (SELECT floor(extract(epoch FROM now() - min(scheduled_for)) / 60)::int FROM deadline_reminders WHERE status = 'pending' AND scheduled_for <= now()) AS oldest,
            (SELECT floor(extract(epoch FROM now() - max(attempted_at)) / 60)::int FROM deadline_reminder_executions) AS last_execution`)) as unknown as Array<{ overdue: number; oldest: number | null; last_execution: number | null }>;
        const row = (Array.isArray(rows) ? rows : (rows as unknown as { rows: typeof rows }).rows)[0];
        if (!row || !Number.isFinite(Number(row.overdue))) throw new Error('reminder backlog unreadable');
        return { overdue: Number(row.overdue), oldestOverdueMinutes: row.oldest === null ? null : Number(row.oldest), lastExecutionMinutes: row.last_execution === null ? null : Number(row.last_execution) };
      });
      operational.push(probeReminderQueueDepth(backlog), probeReminderWorkerHeartbeat(backlog));
    } catch {
      // A backlog that cannot be read is unknown, never healthy.
      operational.push(
        { capabilityId: 'UE-QUEUE-DEPTH', name: 'Deadline reminder queue depth', state: 'unknown', severity: 'error', observedValue: null, expectedValue: 'readable backlog', measuredTimestamp: new Date().toISOString(), dependency: 'deadline_reminders', evidenceReference: 'pilot-status backlog query', remediationGuidance: 'The reminder backlog could not be read; check database connectivity and grants.' },
        { capabilityId: 'UE-WORKER-HEARTBEAT', name: 'Deadline reminder worker freshness', state: 'unknown', severity: 'error', observedValue: null, expectedValue: 'readable executions', measuredTimestamp: new Date().toISOString(), dependency: 'deadline_reminder_executions', evidenceReference: 'pilot-status backlog query', remediationGuidance: 'The worker executions could not be read; check database connectivity and grants.' },
      );
    }

    // Unmeasured probes — Wave 0 stubs that MUST NOT default to `pass`.
    operational.push(...unmeasuredProbes());

    // Extend the top-level status object with operational checks and
    // recompute rollup severity: any `fail` demotes to `critical`; any
    // `unknown` demotes to at least `remediation_in_progress`.
    const opHasFail = operational.some((c) => c.state === 'fail');
    const opHasUnknown = operational.some((c) => c.state === 'unknown');
    let overall = status.health.status;
    if (opHasFail && overall !== 'critical') overall = 'critical';
    else if (opHasUnknown && overall === 'healthy') overall = 'remediation_in_progress';

    const enriched = {
      ...status,
      health: {
        ...status.health,
        status: overall,
      },
      operational,
      capabilityRegistrySnapshot: {
        source: 'apps/union-eyes/lib/reality/capability-registry.ts',
        note: 'Operational probes cross-reference capabilityId in the registry. Missing entries are tracked as R-7 warnings by tooling/reality/anti-theatre-scan.ts.',
      },
    };

    logger.info('pilot status check', {
      overall,
      unmeasured: status.health.checks.filter((c) => c.status === 'unknown').map((c) => c.name),
      operationalUnknown: operational.filter((c) => c.state === 'unknown').map((c) => c.capabilityId),
      operationalFail: operational.filter((c) => c.state === 'fail').map((c) => c.capabilityId),
    });

    return NextResponse.json(enriched);
  } catch (error) {
    logger.error('[/api/admin/pilot-status] Error:', error);
    return NextResponse.json(
      { error: 'Failed to retrieve pilot status' },
      { status: 500 },
    );
  }
});
