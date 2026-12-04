import { describe, it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import {
  factCommandSchema,
  transferRequestSchema,
  identityReviewDecisionSchema,
  identityReviewRequestSchema,
} from './contract'
const common = {
  operationId: randomUUID(),
  facet: 'standing',
  value: 'exception_recorded',
  expectedRevision: 0,
  effectiveFrom: '2026-01-01T00:00:00.000001Z',
  effectiveUntil: null,
  reviewState: 'requires_review',
  evidenceRef: 'Reviewed source reference',
  note: null,
}
describe('independent sourced membership commands', () => {
  it('accepts sourced nonfinancial exceptions without inventing a payment or access grant', () => {
    expect(factCommandSchema.parse(common)).toEqual(common)
    for (const extra of [
      { duesPaid: true },
      { grantCaseAccess: true },
      { role: 'executive' },
      { actorUserId: randomUUID() },
      { memberUserId: randomUUID() },
    ])
      expect(factCommandSchema.safeParse({ ...common, ...extra }).success).toBe(false)
  })
  it('refuses unsupported fact/value combinations and ambiguous or inverted effective intervals', () => {
    expect(
      factCommandSchema.safeParse({ ...common, effectiveUntil: '2026-01-01T00:00:00.000002Z' })
        .success,
    ).toBe(true)
    expect(
      factCommandSchema.safeParse({ ...common, effectiveUntil: '2026-01-01T01:00:00.000001+01:00' })
        .success,
    ).toBe(false)
    for (const patch of [
      { facet: 'represented_worker', value: 'retired' },
      { facet: 'dues', value: 'paid' },
      { effectiveUntil: '2025-12-31T00:00:00Z' },
      { effectiveFrom: '2026-01-01' },
      { effectiveFrom: '2026-01-01T00:00:00.0000001Z' },
      { expectedRevision: -1 },
      { evidenceRef: ' ' },
    ])
      expect(factCommandSchema.safeParse({ ...common, ...patch }).success).toBe(false)
  })
  it('keeps a transfer proposal distinct from account onboarding or source role grants', () => {
    const command = {
      operationId: randomUUID(),
      memberId: randomUUID(),
      destinationOrganizationId: randomUUID(),
      effectiveFrom: common.effectiveFrom,
      evidenceRef: 'Allocation source',
      consentEvidenceRef: 'Actual consent reference',
      note: null,
    }
    expect(transferRequestSchema.safeParse(command).success).toBe(true)
    expect(transferRequestSchema.safeParse({ ...command, activateDestination: true }).success).toBe(
      false,
    )
    expect(transferRequestSchema.safeParse({ ...command, consentEvidenceRef: '' }).success).toBe(
      false,
    )
  })
  it('preserves leading-zero external identity and accepts only actual reviewed candidates, not a new person or claimed digest', () => {
    const id = randomUUID(),
      input = {
        operationId: randomUUID(),
        sourceSystem: 'synthetic-source',
        externalMemberId: '000123',
        candidateMemberIds: [id],
        evidenceRef: 'source row reference',
        note: null,
      }
    expect(identityReviewRequestSchema.parse(input).externalMemberId).toBe('000123')
    expect(identityReviewRequestSchema.safeParse({ ...input, externalMemberId: 123 }).success).toBe(
      false,
    )
    expect(
      identityReviewRequestSchema.safeParse({ ...input, candidateMemberIds: [id, id] }).success,
    ).toBe(false)
    expect(
      identityReviewRequestSchema.safeParse({ ...input, sourceRowDigest: 'a'.repeat(64) }).success,
    ).toBe(false)
  })
  it('requires a selected existing candidate only for a resolution; a rejection must not silently bind one', () => {
    const command = {
      operationId: randomUUID(),
      expectedRevision: 1,
      decision: 'resolve',
      selectedMemberId: randomUUID(),
      evidenceRef: 'Current canonical evidence',
      note: null,
    }
    expect(identityReviewDecisionSchema.safeParse(command).success).toBe(true)
    expect(
      identityReviewDecisionSchema.safeParse({ ...command, selectedMemberId: null }).success,
    ).toBe(false)
    expect(identityReviewDecisionSchema.safeParse({ ...command, decision: 'reject' }).success).toBe(
      false,
    )
    expect(
      identityReviewDecisionSchema.safeParse({
        ...command,
        decision: 'reject',
        selectedMemberId: null,
      }).success,
    ).toBe(true)
  })
})
