/**
 * Pilot Event Tracking Service
 *
 * Lightweight event emission for pilot usage observability.
 * Tracks: user_login, session_started, session_ended, first_case_created,
 *         case_created, first_update_added, update_added, case_viewed
 *
 * Each event captures: userId, orgId, sessionId, timestamp.
 * Used by metrics, friction detection, and champion signal services.
 *
 * Event → Business Meaning:
 *   session_started      → reach        (user opened the app)
 *   first_case_created   → activation   (user completed the core action for the first time)
 *   first_update_added   → engagement   (user returned and interacted with their case)
 *   case_created (≥2)    → adoption     (user treats the system as their default tool)
 *   case_viewed          → retention    (user checks status without prompting)
 */

import type { db } from "@/db";
import { withRLSContext } from "@/lib/db/with-rls-context";
import { canonicalTenantPrincipal } from "@/lib/db/canonical-transaction-scope";
import { currentStateContextEnabled } from "@/lib/auth/canonical-bootstrap";
import { AuthOrgBindingError } from "@nzila/platform-auth/org-binding";
import { pilotEvents } from "@/db/schema";
import { eq, and, sql } from "drizzle-orm";

export type PilotEventType =
  | "user_login"
  | "session_started"
  | "session_ended"
  | "first_case_created"
  | "case_created"
  | "case_imported"
  | "case_transitioned"
  | "case_closed"
  | "document_attached"
  | "document_accessed"
  | "document_uploaded"
  | "mapping_applied"
  | "validation_failed"
  | "sla_breach_risk"
  | "sla_breached"
  | "active_user"
  | "feature_used"
  | "user_action"
  | "feedback_submitted"
  | "org_created"
  | "user_invited"
  | "role_assigned"
  | "first_update_added"
  | "update_added"
  | "case_viewed";

interface TrackEventInput {
  userId: string;
  organizationId: string;
  sessionId: string;
  eventType: PilotEventType;
  metadata?: Record<string, unknown>;
}

/**
 * Record a single pilot event. An explicit transaction remains owned by the caller.
 * Without one, establish the authenticated tenant context; never write through an ambient handle.
 */
export async function trackPilotEvent(input: TrackEventInput, dbHandle?: typeof db): Promise<void> {
  if (!dbHandle) return withRLSContext({ organizationId: input.organizationId }, tx => trackPilotEvent(input, tx));
  if (currentStateContextEnabled()) {
    const actor = canonicalTenantPrincipal();
    if (!actor || actor.userId !== input.userId) throw new AuthOrgBindingError('ACTOR_MISMATCH');
    if (actor.organizationId !== input.organizationId) throw new AuthOrgBindingError('MEMBERSHIP_REQUIRED');
  }
  await dbHandle.insert(pilotEvents).values({
    organizationId: input.organizationId,
    userId: input.userId,
    sessionId: input.sessionId,
    eventType: input.eventType,
    metadata: input.metadata ?? null,
  });
}

/**
 * Check whether a user has already emitted a specific event type.
 * Used to distinguish "first_case_created" from "case_created".
 */
export async function hasUserEvent(
  userId: string,
  organizationId: string,
  eventType: PilotEventType,
  dbHandle?: typeof db,
): Promise<boolean> {
  if (!dbHandle) return withRLSContext({ organizationId }, tx => hasUserEvent(userId, organizationId, eventType, tx));
  const rows = await dbHandle
    .select({ id: pilotEvents.id })
    .from(pilotEvents)
    .where(
      and(
        eq(pilotEvents.userId, userId),
        eq(pilotEvents.organizationId, organizationId),
        eq(pilotEvents.eventType, eventType),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Track a case creation — automatically determines if it's the first case.
 */
export async function trackCaseCreated(
  userId: string,
  organizationId: string,
  sessionId: string,
  caseId: string,
  dbHandle?: typeof db,
): Promise<void> {
  if (!dbHandle) return withRLSContext({ organizationId }, tx => trackCaseCreated(userId, organizationId, sessionId, caseId, tx));
  const isFirst = !(await hasUserEvent(userId, organizationId, "case_created", dbHandle));

  if (isFirst) {
    await trackPilotEvent({
      userId,
      organizationId,
      sessionId,
      eventType: "first_case_created",
      metadata: { caseId },
    }, dbHandle);
  }

  await trackPilotEvent({
    userId,
    organizationId,
    sessionId,
    eventType: "case_created",
    metadata: { caseId },
  }, dbHandle);
}

/**
 * Track an update added — automatically determines if it's the first update.
 */
export async function trackUpdateAdded(
  userId: string,
  organizationId: string,
  sessionId: string,
  caseId: string,
  dbHandle?: typeof db,
): Promise<void> {
  if (!dbHandle) return withRLSContext({ organizationId }, tx => trackUpdateAdded(userId, organizationId, sessionId, caseId, tx));
  const isFirst = !(await hasUserEvent(userId, organizationId, "update_added", dbHandle));

  if (isFirst) {
    await trackPilotEvent({
      userId,
      organizationId,
      sessionId,
      eventType: "first_update_added",
      metadata: { caseId },
    }, dbHandle);
  }

  await trackPilotEvent({
    userId,
    organizationId,
    sessionId,
    eventType: "update_added",
    metadata: { caseId },
  }, dbHandle);
}

/**
 * Get event count for a user within an org.
 */
export async function getUserEventCount(
  userId: string,
  organizationId: string,
  eventType?: PilotEventType,
  dbHandle?: typeof db,
): Promise<number> {
  if (!dbHandle) return withRLSContext({ organizationId }, tx => getUserEventCount(userId, organizationId, eventType, tx));
  const conditions = [
    eq(pilotEvents.userId, userId),
    eq(pilotEvents.organizationId, organizationId),
  ];
  if (eventType) {
    conditions.push(eq(pilotEvents.eventType, eventType));
  }

  const result = await dbHandle
    .select({ count: sql<number>`count(*)::int` })
    .from(pilotEvents)
    .where(and(...conditions));

  return result[0]?.count ?? 0;
}
