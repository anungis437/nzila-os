/**
 * Review of an exit interview's reclassification to a less restrictive sensitivity level.
 *
 * Raising an interview's sensitivity narrows who may read it and can be applied by one administrator. Lowering it (for example from
 * legal_sensitive or executive_confidential to public_internal) widens disclosure, so it is a request that a second person must approve:
 * the requester can never approve their own request, and the approver must hold reviewer authority.
 *
 * Who holds that authority (legal counsel, a privacy officer, a second officer of the organization) is an institutional decision that has
 * not been recorded. Until it is, no one holds it: every approval or rejection is refused and a lowering stays a pending request.
 * DEF-0B7-EXC-CONSENT-IS-ADMIN-ASSERTED-AND-RECLASSIFICATION-HAS-NO-REVIEW.
 */
import type { ExitInterviewSensitivityLevel } from '@/db/schema';

/** Restrictiveness order: a higher rank is readable by fewer people. */
export const SENSITIVITY_RANK: Record<ExitInterviewSensitivityLevel, number> = {
  public_internal: 0,
  restricted: 1,
  privileged: 2,
  legal_sensitive: 3,
  executive_confidential: 4,
};

/** Whether moving from one level to another widens who may read the interview. An unknown current level is treated as the most restrictive. */
export function isLoweringReclassification(from: string | null | undefined, to: ExitInterviewSensitivityLevel): boolean {
  const current = from && from in SENSITIVITY_RANK ? SENSITIVITY_RANK[from as ExitInterviewSensitivityLevel] : Number.POSITIVE_INFINITY;
  return SENSITIVITY_RANK[to] < current;
}

/** The kinds of governance event payload that carry a reclassification review (stored under event type governance_updated). */
export const RECLASSIFICATION_REQUESTED = 'reclassification_review_requested';
export const RECLASSIFICATION_DECIDED = 'reclassification_review_decided';

export type ReclassificationReviewerAuthority =
  | { authorized: true; basis: string }
  | { authorized: false; reason: string };

export const NO_REVIEWER_DESIGNATED =
  'No reclassification reviewer authority has been designated for this organization; a lowering of sensitivity stays pending';

/**
 * Whether this user may approve or reject a pending reclassification in this organization. Fail-closed: no reviewer authority has been
 * designated, so the answer is always no. An administrator's role is not that authority.
 */
export async function resolveReclassificationReviewer(_input: {
  organizationId: string;
  userId: string;
}): Promise<ReclassificationReviewerAuthority> {
  return { authorized: false, reason: NO_REVIEWER_DESIGNATED };
}
