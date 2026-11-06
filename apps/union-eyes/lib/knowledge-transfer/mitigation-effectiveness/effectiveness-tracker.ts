/**
 * Mitigation effectiveness tracking is not implemented.
 *
 * It compared the resilience score an officer typed into a mitigation entry with the score typed into the next baseline entry, so the difference between two typed numbers was presented as the measured effect of an intervention.
 * Cognition-memory entries are written only by an officer through POST /api/exit-interviews/cognition-memory, with a
 * self-declared memory type, title and optional self-declared resilience score: they record what an officer chose to save, not a
 * measurement of the organization (DEF-0B7-COGA-PROFILES-MEASURE-ENTERED-MEMORY-ROWS-NOT-GOVERNANCE, DEF-0B7-COGB-MEMORY-ENGINES-RESTATE-OFFICER-TYPED-ENTRIES-AS-MEASURED-CONDITION).
 * The callable interface is kept, but the engine refuses (501 through the route, NOT_IMPLEMENTED in the orchestrator) until a
 * computation from measured governance records exists. The entries themselves remain readable, as what they are, through the
 * cognition-memory route.
 */
import { ApiError } from '@/lib/api/errors';
import type { MitigationEffectivenessReport } from './effectiveness-models';

export async function trackMitigationEffectiveness(_organizationId: string): Promise<MitigationEffectivenessReport> {
  throw ApiError.notImplemented(
    'Mitigation effectiveness tracking is not implemented: officer-entered cognition-memory entries and typed scores are not a measurement of the organization.',
  );
}
