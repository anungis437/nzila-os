import { describe, it, expect } from 'vitest'
import { openExitArtifact, sealExitArtifact } from '../artifact-envelope'
import { tenantExitRequestSchema, TENANT_EXIT_BOUNDARIES, TENANT_EXIT_MAX_BYTES } from '../contract'
const binding = {
    organizationId: '11111111-1111-4111-8111-111111111111',
    requestId: '22222222-2222-4222-8222-222222222222',
    artifactId: '33333333-3333-4333-8333-333333333333',
    userId: 'canonical_actor',
  },
  key = 'a'.repeat(64)
describe('tenant exit encrypted durable artifacts', () => {
  it('round trips exact bytes, with distinct random authenticated envelopes', () => {
    const bytes = Buffer.from('{"authorized":"case-data"}')
    const a = sealExitArtifact(bytes, binding, key),
      b = sealExitArtifact(bytes, binding, key)
    expect(openExitArtifact(a, binding, key)).toEqual(bytes)
    expect(a.nonce).not.toBe(b.nonce)
    expect(a.ciphertext.includes(bytes)).toBe(false)
  })
  it.each(['organizationId', 'requestId', 'artifactId', 'userId'] as const)(
    'refuses changed bound %s',
    (field) => {
      const a = sealExitArtifact(Buffer.from('case-data'), binding, key)
      expect(() => openExitArtifact(a, { ...binding, [field]: 'foreign' }, key)).toThrow()
    },
  )
  it('refuses key loss/rotation, changed ciphertext/tag/digest and invalid sizes', () => {
    const a = sealExitArtifact(Buffer.from('case-data'), binding, key)
    expect(() => openExitArtifact(a, binding, 'b'.repeat(64))).toThrow()
    expect(() => sealExitArtifact(Buffer.from('x'), binding, '')).toThrow(/KEY_UNAVAILABLE/)
    for (const mutation of [
      { tag: '0'.repeat(32) },
      { sha256: '0'.repeat(64) },
      { bytes: 0 },
      { ciphertext: Buffer.alloc(a.bytes, 0) },
    ])
      expect(() => openExitArtifact({ ...a, ...mutation }, binding, key)).toThrow()
    expect(() => sealExitArtifact(Buffer.alloc(TENANT_EXIT_MAX_BYTES + 1), binding, key)).toThrow(
      /SIZE_REFUSED/,
    )
  })
  it('does not accept institution authority or invented retention/deletion fields as request input', () => {
    const input = {
      operationId: binding.requestId,
      reason: 'Controlled export',
      cases: [{ kind: 'claim', id: binding.artifactId }],
    }
    expect(tenantExitRequestSchema.parse(input)).toEqual(input)
    expect(tenantExitRequestSchema.safeParse({ ...input, controllerApproved: true }).success).toBe(
      false,
    )
    expect(
      tenantExitRequestSchema.safeParse({ ...input, cases: [...input.cases, ...input.cases] })
        .success,
    ).toBe(false)
    expect(
      tenantExitRequestSchema.safeParse({
        ...input,
        cases: [{ kind: 'grievance', id: binding.artifactId }],
      }).success,
    ).toBe(false)
    expect(TENANT_EXIT_BOUNDARIES.organizationComplete).toBe(false)
    expect(TENANT_EXIT_BOUNDARIES.deletion).toBe('blocked_no_destructive_executor')
  })
})
