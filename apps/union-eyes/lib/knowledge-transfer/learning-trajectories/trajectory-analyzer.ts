/**
 * Learning trajectory analysis is not implemented.
 *
 * It built a timeline only from the resilience scores officers typed into cognition-memory entries (an entry without a typed score dropped out), extrapolated a forecast linearly from the first and last of as few as two typed scores with a momentum multiplier, attached a confidence range of plus or minus min(3 per month, 20) that is a formula rather than an interval from the data, and estimated months to the next maturity milestone from it.
 * Cognition-memory entries are written only by an officer through POST /api/exit-interviews/cognition-memory, with a
 * self-declared memory type, title and optional self-declared resilience score: they record what an officer chose to save, not a
 * measurement of the organization (DEF-0B7-COGA-PROFILES-MEASURE-ENTERED-MEMORY-ROWS-NOT-GOVERNANCE, DEF-0B7-COGB-MEMORY-ENGINES-RESTATE-OFFICER-TYPED-ENTRIES-AS-MEASURED-CONDITION, DEF-0B7-COGB-LEARNING-TRAJECTORY-FORECAST-EXTRAPOLATES-TWO-TYPED-SCORES).
 * The callable interface is kept, but the engine refuses (501 through the route, NOT_IMPLEMENTED in the orchestrator) until a
 * computation from measured governance records exists. The entries themselves remain readable, as what they are, through the
 * cognition-memory route.
 */
import { ApiError } from '@/lib/api/errors';
import type { LearningTrajectoryReport } from './trajectory-models';

export async function analyzeLearningTrajectory(_organizationId: string): Promise<LearningTrajectoryReport> {
  throw ApiError.notImplemented(
    'Learning trajectory analysis is not implemented: officer-entered cognition-memory entries and typed scores are not a measurement of the organization.',
  );
}
