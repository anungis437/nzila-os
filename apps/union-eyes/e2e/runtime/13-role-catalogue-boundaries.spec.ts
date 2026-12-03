/** All non-local and deprecated titles are negative customer-context probes.
 * Uses real password/MFA, real membership selection or its explicit refusal,
 * actual HTTP routes and independent persistence readback. No skipped passes. */
import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { CUSTOMER_TITLE_COUNTEREXAMPLES } from '../../tests/fixtures/title-only-users'
import { UE_TEST_CASES } from '../../tests/fixtures/test-cases'
import { ownedRuntimeOperatorUrl } from '../../scripts/runtime/fixture-auth'
import { inspectCanonicalFiling } from '../../scripts/runtime/db-inspect'
import { countTitleOnlyCases } from '../../scripts/runtime/title-boundary-observations'
import { runtimeRequestAs } from '../helpers/runtime-auth'

test.describe('complete stored-title customer boundaries', () => {
  test.beforeAll(() => {
    if (process.env.UE_CANONICAL_BOOTSTRAP_V2 !== '1') throw new Error('Owned canonical runtime required')
    ownedRuntimeOperatorUrl()
  })

  for (const person of CUSTOMER_TITLE_COUNTEREXAMPLES) {
    test(`${person.role}: no customer case authority from a title or a forged organization hint`, async () => {
      const claimId = UE_TEST_CASES.primaryAssigned.claimId
      const before = await inspectCanonicalFiling(claimId, person.orgId)
      const countBefore = await countTitleOnlyCases(person.userId, person.orgId)
      expect(countBefore).toBe(0)
      const api = await runtimeRequestAs(person.userId, person.orgId)
      try {
        const listed = await api.get('/api/cases')
        if (listed.status() === 200 && person.customerSelection === 'allowed') {
          // The compatibility aliases national_officer/union_rep/staff_rep
          // can reach the list adapter. The live kernel must still yield no
          // authorized rows. A server error or nonempty list never passes.
          let rows: unknown = await listed.json()
          for (let level = 0; level < 3; level++) {
            if (!rows || typeof rows !== 'object' || Array.isArray(rows) || !('data' in rows)) break
            rows = rows.data
          }
          expect(rows).toEqual([])
        } else expect(listed.status()).toBe(403)
        expect([403, 404]).toContain((await api.get(`/api/claims/${claimId}`)).status())
        const denied = await api.post('/api/cases/intake', {
          headers: { 'x-org-id': person.orgId, 'x-user-role': 'president' },
          data: {
            title: `Synthetic refused title ${person.role} ${randomUUID()}`,
            memberId: person.userId, caseType: 'safety', priority: 'medium',
            description: 'Synthetic negative access probe. This must never create a case.',
            incidentDate: '2026-10-01', location: 'Owned synthetic fixture',
          },
        })
        expect(denied.status()).toBe(403)
        // A signed-in identity with refused tenant selection has no business
        // session. Existing sensitive finance routes may answer auth-required;
        // selected customer sessions must answer forbidden or disabled.
        const financeRefusals = person.customerSelection === 'refused' ? [401, 403] : [403, 501]
        for (const route of ['/api/finance/dashboard', '/api/finance/invoices']) {
          expect(financeRefusals).toContain((await api.get(route)).status())
        }
        expect(await inspectCanonicalFiling(claimId, person.orgId)).toEqual(before)
        expect(await countTitleOnlyCases(person.userId, person.orgId)).toBe(countBefore)
      } finally { await api.dispose() }
    })
  }
})
