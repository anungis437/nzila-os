/**
 * Governance culture analysis is not implemented.
 *
 * It derived a culture posture, a culture score and health signals from the counts and types of officer-entered cognition-memory entries and reasoning sessions and from the resilience scores officers typed into them, so it restated tool usage and typed numbers as the organization's governance culture.
 * Cognition-memory entries are written only by an officer through POST /api/exit-interviews/cognition-memory, with a
 * self-declared memory type, title and optional self-declared resilience score: they record what an officer chose to save, not a
 * measurement of the organization (DEF-0B7-COGA-PROFILES-MEASURE-ENTERED-MEMORY-ROWS-NOT-GOVERNANCE, DEF-0B7-COGB-MEMORY-ENGINES-RESTATE-OFFICER-TYPED-ENTRIES-AS-MEASURED-CONDITION).
 * The callable interface is kept, but the engine refuses (501 through the route, NOT_IMPLEMENTED in the orchestrator) until a
 * computation from measured governance records exists. The entries themselves remain readable, as what they are, through the
 * cognition-memory route.
 */
import { ApiError } from '@/lib/api/errors';
import type { GovernanceCultureProfile } from './culture-models';

export async function analyzeGovernanceCulture(_organizationId: string): Promise<GovernanceCultureProfile> {
  throw ApiError.notImplemented(
    'Governance culture analysis is not implemented: officer-entered cognition-memory entries and typed scores are not a measurement of the organization.',
  );
}
