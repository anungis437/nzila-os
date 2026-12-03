import { describe, it, expect } from 'vitest'
import {
  exitDownloadToken,
  verifyExitDownloadToken,
  downloadTokenSha256,
  sealExitReceipt,
  verifyExitReceipt,
} from '../receipt-proof'
const binding = {
    organizationId: '11111111-1111-4111-8111-111111111111',
    requestId: '22222222-2222-4222-8222-222222222222',
    artifactId: '33333333-3333-4333-8333-333333333333',
    userId: 'canonical-person',
  },
  artifact = { sha256: 'a'.repeat(64), bytes: 42 },
  secret = 'b'.repeat(64),
  acknowledgedAt = '2026-11-30T01:00:00.000123Z',
  downloadAuditId = '44444444-4444-4444-8444-444444444444'
describe('purpose-bound tenant-exit download and receipt proof', () => {
  it('requires an exact server token, without storing that secret in the audit receipt', () => {
    const token = exitDownloadToken(binding, artifact, secret)
    expect(verifyExitDownloadToken(token, binding, artifact, secret)).toBe(true)
    expect(downloadTokenSha256(token)).not.toBe(token)
    expect(verifyExitDownloadToken('0'.repeat(64), binding, artifact, secret)).toBe(false)
    for (const [field, value] of Object.entries({ ...binding, ...artifact })) {
      const changed = {
        ...binding,
        ...artifact,
        [field]: typeof value === 'number' ? value + 1 : 'foreign',
      }
      expect(verifyExitDownloadToken(token, changed, changed, secret)).toBe(false)
    }
  })
  it('verifies a durable exact receipt even after JSONB property reordering', () => {
    const token = exitDownloadToken(binding, artifact, secret),
      proof = sealExitReceipt(
        {
          purpose: 'ue_tenant_exit_self_receipt_v1',
          version: 1,
          ...binding,
          ...artifact,
          acknowledgedAt,
          downloadAuditId,
          downloadTokenSha256: downloadTokenSha256(token),
        },
        secret,
      ),
      reordered = Object.fromEntries(Object.entries(proof).reverse())
    expect(verifyExitReceipt(reordered, { ...binding, ...artifact, acknowledgedAt }, secret)).toBe(
      true,
    )
    expect(
      verifyExitReceipt(
        { ...proof, seal: '0'.repeat(64) },
        { ...binding, ...artifact, acknowledgedAt },
        secret,
      ),
    ).toBe(false)
    expect(
      verifyExitReceipt(proof, { ...binding, ...artifact, acknowledgedAt }, 'c'.repeat(64)),
    ).toBe(false)
  })
  it.each([
    'organizationId',
    'userId',
    'requestId',
    'artifactId',
    'sha256',
    'bytes',
    'acknowledgedAt',
    'downloadAuditId',
    'downloadTokenSha256',
  ] as const)('refuses a changed signed %s', (field) => {
    const proof = sealExitReceipt(
      {
        purpose: 'ue_tenant_exit_self_receipt_v1',
        version: 1,
        ...binding,
        ...artifact,
        acknowledgedAt,
        downloadAuditId,
        downloadTokenSha256: 'd'.repeat(64),
      },
      secret,
    )
    expect(
      verifyExitReceipt(
        { ...proof, [field]: field === 'bytes' ? 43 : 'forged' },
        { ...binding, ...artifact, acknowledgedAt },
        secret,
      ),
    ).toBe(false)
  })
})
