/**
 * GET /api/pilot/current
 *
 * Returns the current pilot program metrics for the authenticated
 * user's organization, from pilot_enrollments, pilot_milestones and grievances.
 *
 * The reads run under the caller's tenant context (withRLSContext), so the row-level policies of those tables scope them to
 * the session organization as well as the explicit predicate (Gate 0 wave 2,
 * DEF-0B10-PIL-PILOT-CURRENT-READS-THE-SESSION-ORGANIZATION-UNDER-THE-SYSTEM-CONTEXT-…). Organizer adoption and member
 * engagement are not measured (null), the resolution time is over resolved cases only, and no figure falls back to the stored
 * enrollment value (DEF-0B10-PIL-PILOT-ADOPTION-…, see lib/pilot/pilot-measurements.ts).
 */

import { NextResponse } from "next/server";
import { withOrganizationAuth } from "@/lib/organization-middleware";
import { directRoleIn, isOfficerOrAboveRole, resolveOrganizationAccess } from "@/lib/organizations/read-authority";
import {
  ErrorCode,
  standardErrorResponse,
} from "@/lib/api/standardized-responses";
import { pilotEnrollments } from "@/db/schema/domains/pilot/pilot-enrollments";
import { pilotMilestones } from "@/db/schema/domains/pilot/pilot-milestones";
import { eq } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { withRLSContext } from "@/lib/db/with-rls-context";
import { pilotCaseFigures, pilotCaseStatsColumns, pilotCaseStatsWindow } from "@/lib/pilot/pilot-measurements";
import type { PilotMetrics, PilotMilestone } from "@/types/marketing";

export const dynamic = "force-dynamic";

export const GET = withOrganizationAuth(async (_request, context) => {
  const { organizationId, userId } = context;

  try {
    // The officer role is checked in the exact organization whose figures are read, through the caller's own live membership there
    // (issue #1116), not in whichever organization a role resolver picks for the user. Hierarchy and platform titles confer nothing.
    const access = userId ? await resolveOrganizationAccess(userId) : null;
    if (!access || !isOfficerOrAboveRole(directRoleIn(access, organizationId))) {
      return standardErrorResponse(
        ErrorCode.FORBIDDEN,
        "Requires officer role or above"
      );
    }

    return withRLSContext({ organizationId, userId }, async (tx) => {
      // Fetch enrollment
      const enrollments = await tx
        .select()
        .from(pilotEnrollments)
        .where(eq(pilotEnrollments.organizationId, organizationId))
        .limit(1);

      const enrollment = enrollments[0];
      if (!enrollment || enrollment.status !== "active") {
        return NextResponse.json({ metrics: null });
      }

      // Calculate days active
      const enrolledAt = new Date(enrollment.enrolledAt);
      const daysActive = Math.max(
        1,
        Math.floor(
          (Date.now() - enrolledAt.getTime()) / (1000 * 60 * 60 * 24)
        )
      );

      // Fetch milestones
      const milestoneRows = await tx
        .select()
        .from(pilotMilestones)
        .where(eq(pilotMilestones.organizationId, organizationId));

      const milestones: PilotMilestone[] = milestoneRows.map((m) => ({
        name: m.name,
        description: m.description,
        status: m.status as PilotMilestone["status"],
        targetDate: m.targetDate ?? undefined,
        completedAt: m.completedAt ?? undefined,
      }));

      // Live case figures from grievances (no proxy for adoption or engagement, no stored fallback).
      const caseStats = await tx.execute(sql`
        SELECT ${pilotCaseStatsColumns()}
        FROM grievances
        WHERE organization_id = ${organizationId}::uuid
          AND ${pilotCaseStatsWindow()}
      `);
      const figures = pilotCaseFigures(Array.from(caseStats)[0] as Record<string, unknown> | undefined);

      const metrics: PilotMetrics = {
        id: enrollment.id,
        pilotId: enrollment.pilotId,
        organizationId: enrollment.organizationId,
        enrollmentDate: enrolledAt,
        daysActive,
        organizerAdoptionRate: figures.organizerAdoptionRate,
        memberEngagementRate: figures.memberEngagementRate,
        casesManaged: figures.casesManaged,
        avgTimeToResolution: figures.avgTimeToResolution,
        healthScore: enrollment.healthScore,
        milestones,
        lastCalculated: new Date(),
        measurement: figures.measurement,
      };

      return NextResponse.json({ metrics });
    });
  } catch (error) {
    const { logger: log } = await import('@/lib/logger');
    log.error('Pilot current metrics query failed', { error: error instanceof Error ? error.message : 'Unknown' });
    return standardErrorResponse(
      ErrorCode.INTERNAL_ERROR,
      "Failed to load pilot metrics"
    );
  }
});
