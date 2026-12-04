/** Projection-port test: no canonical authority or database qualification is claimed. */
import { beforeEach, expect, it, vi } from 'vitest'
const fixture = vi.hoisted(() => ({
  rows: [] as { id: string; createdAt: string | null; claimNumber: string; claimType: string }[],
  allowed: new Set<string>(),
  memberOnly: new Set<string>(),
}))
vi.mock('@/lib/cases/case-authorization', () => ({ caseReadScope: () => undefined }))
vi.mock('@/lib/authority/store/route-adapter', () => ({
  decideCaseCapabilitiesBatch: async (_tx: unknown, input: { caseIds: string[] }) =>
    new Map(
      input.caseIds.map((id) => [
        id,
        {
          'case:read': {
            effect: fixture.allowed.has(id) ? 'allow' : 'deny',
            scope: { visibility: fixture.memberOnly.has(id) ? 'member_visible' : 'internal' },
          },
          'case:export_sealed_evidence': { effect: fixture.allowed.has(id) ? 'allow' : 'deny' },
        },
      ]),
    ),
}))
import { tenantExitCandidatesIn } from '../candidates'
import type { RLSTx } from '@/lib/db/with-rls-context'
const row = (n: number) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  createdAt: '2026-11-30T12:00:00.000001Z',
  claimNumber: 'CASE-' + n,
  claimType: 'workplace_safety',
})
const run = () =>
  tenantExitCandidatesIn({ execute: async () => fixture.rows } as unknown as RLSTx, {
    userId: 'canonical-actor',
    organizationId: '11111111-1111-4111-8111-111111111111',
    role: 'steward',
  })
beforeEach(() => {
  fixture.rows = []
  fixture.allowed.clear()
  fixture.memberOnly.clear()
})
it('returns a continuation only from the last returned authorized row, with no denied cursor or scan counts', async () => {
  fixture.rows = Array.from({ length: 60 }, (_, n) => row(n))
  fixture.rows.filter((_, n) => n % 2 === 0).forEach((r) => fixture.allowed.add(r.id))
  const result = await run()
  expect(result.items).toHaveLength(25)
  expect(result.nextCursor).toEqual({
    createdAt: fixture.rows[48].createdAt,
    id: fixture.rows[48].id,
  })
  expect(result).not.toHaveProperty('scanned')
  expect(JSON.stringify(result)).not.toContain('CASE-49')
})
it('refuses an exhausted private scan instead of reporting an empty complete inventory', async () => {
  fixture.rows = Array.from({ length: 201 }, (_, n) => row(n))
  await expect(run()).rejects.toThrow('TENANT_EXIT_CANDIDATE_SCAN_BOUND_EXCEEDED')
})
it('requires internal disclosure in addition to a nominal read/export allow', async () => {
  fixture.rows = [row(1)]
  fixture.allowed.add(fixture.rows[0].id)
  fixture.memberOnly.add(fixture.rows[0].id)
  expect((await run()).items).toEqual([])
})
