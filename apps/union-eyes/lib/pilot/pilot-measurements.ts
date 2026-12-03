/**
 * What the pilot current and overview routes can honestly report about an enrolled organization.
 *
 * Gate 0 wave 2 (DEF-0B10-PIL-PILOT-ADOPTION-ENGAGEMENT-AND-RESOLUTION-FIGURES-ARE-ROW-UPDATE-PROXIES-…):
 *   - Organizer adoption and member engagement were the share of organization_members rows whose updated_at fell in the last
 *     30 days. Any edit of the row (an address, a role, a sync) moved it, so it measured row edits, not use of the system. No
 *     activity signal is recorded per member, so both rates are NOT MEASURED (null), never a proxy and never the stored
 *     pilot_enrollments value.
 *   - Average time to resolution used COALESCE(resolved_at, NOW()), so an open case counted as resolved at the moment of the
 *     request. It is now the mean over cases that were actually resolved; with no resolved case it is null.
 *   - Cases managed counts the live grievances created in the last 30 days, excluding the demo seed's numbered cases; it never
 *     falls back to the stored enrollment figure.
 *   - The health score is the value stored on the enrollment; the response says so.
 */
import { sql, type SQL } from 'drizzle-orm';

export const PILOT_MEASUREMENT_WINDOW_DAYS = 30;

/** The number prefix the demo seed gives its cases (lib/pilot/cape-demo-data.ts); they are not cases the pilot managed. */
export const DEMO_GRIEVANCE_NUMBER_PREFIX = 'GRV-DEMO-';

export interface PilotMetricsMeasurement {
  windowDays: number;
  organizerAdoptionRate: 'not_measured';
  memberEngagementRate: 'not_measured';
  casesManaged: 'live_grievances_created_in_window_excluding_demo_seed';
  avgTimeToResolution: 'mean_over_resolved_grievances_created_in_window' | 'not_measured_no_resolved_grievance';
  resolvedCases: number;
  healthScore: 'stored_enrollment_value';
  notes: string[];
}

export const NOT_MEASURED_ACTIVITY_NOTE =
  'Organizer adoption and member engagement are not measured: no per-member activity is recorded, and an edit of a membership row is not use of the system.';

/** Columns of one organization's case statistics: cases_managed, resolved_cases, avg_resolution_hours. */
export function pilotCaseStatsColumns(): SQL {
  return sql`
    COUNT(*) AS cases_managed,
    COUNT(*) FILTER (WHERE resolved_at IS NOT NULL) AS resolved_cases,
    AVG(EXTRACT(EPOCH FROM (resolved_at - created_at)) / 3600) FILTER (WHERE resolved_at IS NOT NULL) AS avg_resolution_hours`;
}

/** The window and the demo-seed exclusion every case statistic applies. */
export function pilotCaseStatsWindow(): SQL {
  return sql`created_at > NOW() - (${PILOT_MEASUREMENT_WINDOW_DAYS} * INTERVAL '1 day')
    AND (grievance_number IS NULL OR grievance_number NOT LIKE ${`${DEMO_GRIEVANCE_NUMBER_PREFIX}%`})`;
}

export interface PilotCaseFigures {
  casesManaged: number;
  avgTimeToResolution: number | null;
  organizerAdoptionRate: null;
  memberEngagementRate: null;
  measurement: PilotMetricsMeasurement;
}

/** Turns one organization's case statistics row (or none: no case in the window) into the figures the routes report. */
export function pilotCaseFigures(row: { cases_managed?: unknown; resolved_cases?: unknown; avg_resolution_hours?: unknown } | undefined): PilotCaseFigures {
  const casesManaged = Number(row?.cases_managed ?? 0);
  const resolvedCases = Number(row?.resolved_cases ?? 0);
  const rawAverage = row?.avg_resolution_hours;
  const average = rawAverage === null || rawAverage === undefined ? Number.NaN : Number(rawAverage);
  const avgTimeToResolution = resolvedCases > 0 && Number.isFinite(average) ? Math.round(average) : null;
  return {
    casesManaged: Number.isFinite(casesManaged) ? casesManaged : 0,
    avgTimeToResolution,
    organizerAdoptionRate: null,
    memberEngagementRate: null,
    measurement: {
      windowDays: PILOT_MEASUREMENT_WINDOW_DAYS,
      organizerAdoptionRate: 'not_measured',
      memberEngagementRate: 'not_measured',
      casesManaged: 'live_grievances_created_in_window_excluding_demo_seed',
      avgTimeToResolution:
        avgTimeToResolution === null ? 'not_measured_no_resolved_grievance' : 'mean_over_resolved_grievances_created_in_window',
      resolvedCases: Number.isFinite(resolvedCases) ? resolvedCases : 0,
      healthScore: 'stored_enrollment_value',
      notes: [NOT_MEASURED_ACTIVITY_NOTE],
    },
  };
}
