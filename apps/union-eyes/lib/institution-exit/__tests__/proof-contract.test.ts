import { it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { sealInstitutionReceipt, verifyInstitutionReceipt } from '../proof'
import { institutionExitInput, institutionExitReceiptSchema } from '../contract'
it('refuses fabricated adopted policy/completeness claims and duplicate declarations', () => {
  const base = {
    operationId: randomUUID(),
    targetOrganizationId: randomUUID(),
    reason: 'Actual metadata request',
    declaredObjects: [{ kind: 'primary_case', id: randomUUID() }],
  }
  expect(institutionExitInput.safeParse({ ...base, controllerApproved: true }).success).toBe(false)
  expect(
    institutionExitInput.safeParse({
      ...base,
      declaredObjects: [...base.declaredObjects, ...base.declaredObjects],
    }).success,
  ).toBe(false)
  expect(
    institutionExitReceiptSchema.safeParse({
      kind: 'assessment',
      coverage: 'complete',
      declaredObjects: 0,
      blockers: [],
      organizationComplete: true,
      deletionAllowed: true,
    }).success,
  ).toBe(false)
})
it('binds immutable receipt proof to exact payload, previous proof, actor, request, sequence and server time', () => {
  const value = {
      organizationId: randomUUID(),
      userId: 'canonical-person',
      requestId: randomUUID(),
      receiptId: randomUUID(),
      operationId: randomUUID(),
      sequence: 1,
      previousHash: null,
      payloadHash: 'a'.repeat(64),
      recordedAt: '2026-11-30T12:00:00.123456Z',
    },
    secret = 'b'.repeat(64),
    seal = sealInstitutionReceipt(value, secret)
  expect(verifyInstitutionReceipt({ ...value }, seal, secret)).toBe(true)
  for (const key of Object.keys(value)) {
    const changed = { ...value, [key]: key === 'sequence' ? 2 : 'foreign' }
    expect(verifyInstitutionReceipt(changed, seal, secret)).toBe(false)
  }
  expect(verifyInstitutionReceipt(value, seal, 'c'.repeat(64))).toBe(false)
})
