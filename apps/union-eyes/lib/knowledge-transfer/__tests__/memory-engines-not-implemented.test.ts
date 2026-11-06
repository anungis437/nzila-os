import { describe, expect, it, vi } from 'vitest'

// DEF-0B7-COGA-PROFILES-MEASURE-ENTERED-MEMORY-ROWS-NOT-GOVERNANCE,
// DEF-0B7-COGB-MEMORY-ENGINES-RESTATE-OFFICER-TYPED-ENTRIES-AS-MEASURED-CONDITION,
// DEF-0B7-COGB-LEARNING-TRAJECTORY-FORECAST-EXTRAPOLATES-TWO-TYPED-SCORES:
// these engines computed scores, postures, archetypes, trajectories (with a forecast and a formula "confidence range") and
// effectiveness deltas from cognition-memory entries an officer types, and characterized an organization with no entry at all
// (governance stagnant, archetype score 100). They now refuse, and never read the entries they used to restate.

const { loadCognitionMemory, listReasoningSessions } = vi.hoisted(() => ({
  loadCognitionMemory: vi.fn(),
  listReasoningSessions: vi.fn(),
}))
vi.mock('@/lib/knowledge-transfer/cognition-memory/memory-store', () => ({ loadCognitionMemory }))
vi.mock('@/lib/knowledge-transfer/reasoning-sessions/session-manager', () => ({ listReasoningSessions }))

import { ErrorCode } from '@/lib/api/errors'
import { sanitizeEngineFailures } from '@/lib/organizational-operating-intelligence/aggregate-guard'
import { detectBehaviorPatterns } from '../behavior-patterns/behavior-engine'
import { analyzeGovernanceCulture } from '../governance-culture/culture-engine'
import { classifyLearningArchetype } from '../learning-archetypes/archetype-classifier'
import { analyzeGovernanceAdaptation } from '../governance-adaptation/adaptation-engine'
import { computeAdaptiveResilience } from '../adaptive-resilience/adaptive-engine'
import { analyzeLearningTrajectory } from '../learning-trajectories/trajectory-analyzer'
import { analyzeInstitutionalLearning } from '../institutional-learning/learning-engine'
import { profileGovernancePersonality } from '../maturity-personalities/personality-profiler'
import { trackResilienceHabits } from '../resilience-habits/habit-tracker'
import { trackMitigationEffectiveness } from '../mitigation-effectiveness/effectiveness-tracker'
import {
  adaptiveResilienceEngine,
  behaviorPatternsEngine,
  governanceAdaptationEngine,
  governanceCultureEngine,
  governancePersonalityEngine,
  institutionalLearningEngine,
  learningArchetypeEngine,
  learningTrajectoryEngine,
  mitigationEffectivenessEngine,
  resilienceHabitsEngine,
} from '@/lib/organizational-operating-intelligence/kernel-bridge-foundational'

const ORG = '00000000-0000-4000-8000-000000000001'

const engines: Array<[string, (org: string) => Promise<unknown>]> = [
  ['behaviour patterns', detectBehaviorPatterns],
  ['governance culture', analyzeGovernanceCulture],
  ['learning archetype', classifyLearningArchetype],
  ['governance adaptation', analyzeGovernanceAdaptation],
  ['adaptive resilience', computeAdaptiveResilience],
  ['learning trajectory', analyzeLearningTrajectory],
  ['institutional learning', analyzeInstitutionalLearning],
  ['governance personality', profileGovernancePersonality],
  ['resilience habits', trackResilienceHabits],
  ['mitigation effectiveness', trackMitigationEffectiveness],
  ['behaviour patterns (route engine)', behaviorPatternsEngine],
  ['governance culture (route engine)', governanceCultureEngine],
  ['learning archetype (route engine)', learningArchetypeEngine],
  ['governance adaptation (route engine)', governanceAdaptationEngine],
  ['adaptive resilience (route engine)', adaptiveResilienceEngine],
  ['learning trajectory (route engine)', learningTrajectoryEngine],
  ['institutional learning (route engine)', institutionalLearningEngine],
  ['governance personality (route engine)', governancePersonalityEngine],
  ['resilience habits (route engine)', resilienceHabitsEngine],
  ['mitigation effectiveness (route engine)', mitigationEffectivenessEngine],
]

describe('cognition-memory engines refuse instead of restating officer-typed entries', () => {
  it.each(engines)('%s answers NOT_IMPLEMENTED and reads no entry', async (_label, engine) => {
    loadCognitionMemory.mockResolvedValue({
      entries: [
        { id: 'm1', memoryType: 'resilience_baseline', title: 'typed', resilienceScoreAtCapture: 40, createdAt: '2026-01-01T00:00:00.000Z', tags: [] },
        { id: 'm2', memoryType: 'resilience_baseline', title: 'typed', resilienceScoreAtCapture: 90, createdAt: '2026-03-01T00:00:00.000Z', tags: [] },
      ],
      totalEntries: 2,
    })
    listReasoningSessions.mockResolvedValue([])
    await expect(engine(ORG)).rejects.toMatchObject({
      code: ErrorCode.NOT_IMPLEMENTED,
      message: expect.stringMatching(/is not implemented: officer-entered cognition-memory entries/),
    })
    expect(loadCognitionMemory).not.toHaveBeenCalled()
    expect(listReasoningSessions).not.toHaveBeenCalled()
  })

  it('an organization with no entry is not characterized (no stagnant archetype, no score of 100)', async () => {
    loadCognitionMemory.mockResolvedValue({ entries: [], totalEntries: 0 })
    const outcome = await classifyLearningArchetype(ORG).then(
      (value) => JSON.stringify(value),
      (error: Error) => error.message,
    )
    expect(outcome).not.toMatch(/stagnant|strongly|100/)
    expect(outcome).toContain('not implemented')
  })

  it('the learning trajectory states no forecast, confidence range or milestone estimate', async () => {
    const outcome = await analyzeLearningTrajectory(ORG).then(
      (value) => JSON.stringify(value),
      (error: Error) => error.message,
    )
    for (const claim of ['forecast', 'confidenceRange', 'monthsToNext', 'momentum']) expect(outcome).not.toContain(claim)
  })

  it('the aggregator reports each refusal as NOT_IMPLEMENTED, not as an engine failure', () => {
    const failures = engines.slice(0, 2).map(([label]) => ({
      engineId: label,
      domain: 'governance' as const,
      error: 'Behaviour pattern detection is not implemented: officer-entered cognition-memory entries and typed scores are not a measurement of the organization.',
    }))
    expect(sanitizeEngineFailures(failures as never).map((failure) => failure.code)).toEqual(['NOT_IMPLEMENTED', 'NOT_IMPLEMENTED'])
  })
})
