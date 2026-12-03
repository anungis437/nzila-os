/**
 * Minimum cohort for interview-derived output (DEF-0B7-COGB-INTERVIEW-DERIVED-ROLE-OUTPUT-IDENTIFIES-SINGLE-DEPARTING-PERSON).
 *
 * Each exit interview is one departing person. A role, a years-of-service figure or a risk score taken from a small group of
 * interviews names that person to anyone who knows who left: "the chief steward" behind a topic only one interview mentions, or the
 * years of service of the only officer who gave an interview. Derived analytics read only published interviews whose employee
 * consented (derivedAnalyticsCondition); on top of that, such a value is released only when it rests on at least
 * INTERVIEW_COHORT_FLOOR interviews, and otherwise withheld, with the output saying it was withheld.
 *
 * The floor is the same k = 5 the intelligence network applies (K_ANONYMITY_FLOOR in lib/intelligence/ethics). Raising or lowering it
 * is a privacy decision for the organization's data steward, not an engineering one.
 */
export const INTERVIEW_COHORT_FLOOR = 5;

export function meetsInterviewCohortFloor(interviewCount: number): boolean {
  return Number.isFinite(interviewCount) && interviewCount >= INTERVIEW_COHORT_FLOOR;
}

/** The roles that each contributed at least the floor of interviews, sorted; the others are withheld. */
export function rolesMeetingCohortFloor(interviewsByRole: ReadonlyMap<string, number>): { roles: string[]; withheld: boolean } {
  const roles = [...interviewsByRole.entries()]
    .filter(([, count]) => meetsInterviewCohortFloor(count))
    .map(([role]) => role)
    .sort();
  return { roles, withheld: roles.length < interviewsByRole.size };
}
