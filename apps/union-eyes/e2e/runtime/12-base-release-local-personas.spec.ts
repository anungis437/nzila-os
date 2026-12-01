/** Local-role completeness, using actual password/MFA, browser intake, case list
 * and independent PostgreSQL readback. This does not stand in for platform,
 * federation, external-purpose, appointment or institution-specific journeys. */
import { randomUUID } from 'node:crypto'
import { test, expect } from '@playwright/test'
import { BASE_RELEASE_LOCAL_PERSONAS, BASE_RELEASE_CUSTOMER_TITLE_DENIALS } from '../../tests/fixtures/base-release-personas'
import { UE_TEST_USERS } from '../../tests/fixtures/test-users'
import { canAccessDashboardPath, getDashboardExperience } from '../../lib/dashboard/role-experience'
import { caseSurfaceForRoles } from '../../lib/cases/case-role-access'
import { ownedRuntimeOperatorUrl } from '../../scripts/runtime/fixture-auth'
import { inspectCanonicalFiling } from '../../scripts/runtime/db-inspect'
import { registerOptionalCookieRejection } from '../helpers/auth'
import { loginRuntimePage, runtimeRequestAs } from '../helpers/runtime-auth'

test.describe('base-release local roles: real self-filing and boundaries', () => {
  test.beforeAll(() => {
    if (process.env.UE_CANONICAL_BOOTSTRAP_V2 !== '1') throw new Error('Owned canonical runtime required')
    ownedRuntimeOperatorUrl()
  })

  for (const person of BASE_RELEASE_LOCAL_PERSONAS) {
    for (const locale of ['en-CA', 'fr-CA'] as const) {
      test(`${person.role} ${locale}: submit, reopen from list, deny unrelated reads and finance`, async ({ page }, info) => {
        await registerOptionalCookieRejection(page)
        await loginRuntimePage(page, person.userId, person.orgId)
        await page.goto(`/${locale}/dashboard/claims/new`, { waitUntil: 'domcontentloaded' })
        const form = page.getByTestId('new-claim-form')
        await expect(form).toHaveAttribute('data-hydrated', 'true')
        const title = `Synthetic ${person.role} ${locale} ${info.project.name} ${randomUUID().slice(0, 8)}`
        await form.locator('#new-case-title').fill(title)
        await form.locator('#new-case-category').selectOption('Safety')
        await form.locator('#new-case-priority').selectOption('medium')
        await form.locator('#new-case-description').fill('Synthetic own-member case for consolidated local role browser qualification. No actual employment dispute or legal deadline is asserted.')
        await form.locator('#new-case-incident-date').fill('2026-10-01')
        await form.locator('#new-case-location').fill('Owned synthetic fixture')
        const [submitted] = await Promise.all([
          page.waitForResponse(r => new URL(r.url()).pathname === '/api/cases/intake' && r.request().method() === 'POST'),
          form.locator('button[type="submit"]').click(),
        ])
        expect(submitted.status()).toBe(201)
        const receipt = await submitted.json() as { claimId: string; claimNumber: string }
        expect(receipt.claimId).toMatch(/^[0-9a-f-]{36}$/i)
        expect(receipt.claimNumber).toBeTruthy()
        const memberView = caseSurfaceForRoles([person.role]) === 'member'
        const mayUseIntakeQueue = canAccessDashboardPath('/dashboard/inbox', getDashboardExperience(person.role), false, person.role)
        await expect(page).toHaveURL(memberView
          ? new RegExp(`/dashboard/claims/${receipt.claimId}(?:$|[?#])`)
          : mayUseIntakeQueue ? /\/dashboard\/inbox\?type=intake/ : /\/dashboard\/claims(?:$|[?#])/)

        const persisted = await inspectCanonicalFiling(receipt.claimId, person.orgId)
        expect(persisted.claim).toMatchObject({ member_id: person.userId, organization_id: person.orgId, status: 'submitted' })
        expect(persisted.canonicalProofs.some(p => p.proof_storage && p.seal_hash && p.signature)).toBe(true)

        if (memberView) {
          const ownCases = page.locator(`nav a[href="/${locale}/dashboard/claims"]:visible`).first()
          const menu = page.getByRole('button', { name: /open navigation|ouvrir la navigation/i }).first()
          await expect(ownCases.or(menu).first()).toBeVisible()
          if (!await ownCases.isVisible()) {
            await menu.click()
            await expect(page.locator('#ue-mobile-drawer')).toBeVisible()
          }
          await ownCases.click()
          await expect(page).toHaveURL(new RegExp(`/${locale}/dashboard/claims(?:$|[?#])`))
        } else {
          await page.goto(`/${locale}/dashboard/claims`, { waitUntil: 'domcontentloaded' })
        }
        if (memberView) {
          await page.locator(`a[href="/${locale}/dashboard/claims/${receipt.claimId}"]:visible`).first().click()
        } else {
          const row = page.getByRole('row').filter({ hasText: receipt.claimNumber })
          await expect(row).toHaveCount(1)
          await row.getByRole('button').last().click()
          await page.getByRole('menuitem', { name: locale === 'fr-CA' ? /détails|consulter|voir/i : /view details/i }).first().click()
        }
        await expect(page).toHaveURL(new RegExp(`/dashboard/claims/${receipt.claimId}(?:$|[?#])`))
        await expect(page.getByRole('heading', { name: receipt.claimNumber, exact: true })).toBeVisible()
        const own = await page.request.get(`/api/claims/${receipt.claimId}`)
        expect(own.status()).toBe(200)

        // Different active principals must not gain a fresh case from seniority
        // or sharing the tenant. No grant is issued for this newly created case.
        const unrelated = person.userId === UE_TEST_USERS.memberPrimary.userId ? UE_TEST_USERS.officerPrimary : UE_TEST_USERS.memberPrimary
        const other = await runtimeRequestAs(unrelated.userId, unrelated.orgId)
        const foreign = await runtimeRequestAs(UE_TEST_USERS.wrongOrgSteward.userId, UE_TEST_USERS.wrongOrgSteward.orgId)
        try {
          expect((await other.get(`/api/claims/${receipt.claimId}`)).status()).toBe(404)
          expect((await foreign.get(`/api/claims/${receipt.claimId}`)).status()).toBe(404)
        } finally { await other.dispose(); await foreign.dispose() }

        // Finance feature journeys are outside this cohort. Even stored local
        // seniority must never bypass the base-release sensitive boundary.
        for (const path of ['/api/finance/dashboard', '/api/finance/invoices']) {
          expect([403, 501], `${person.role}: ${path}`).toContain((await page.request.get(path)).status())
        }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
        expect(overflow).toBeLessThanOrEqual(1)
      })
    }
  }

  for (const person of BASE_RELEASE_CUSTOMER_TITLE_DENIALS) {
    test(`${person.role}: customer context is an explicit refusal, with no skipped dashboard pass`, async () => {
      const context = await runtimeRequestAs(person.userId, person.orgId)
      try { expect((await context.get('/api/cases')).status()).toBe(403) }
      finally { await context.dispose() }
    })
  }

  test('inactive account cannot use a case session', async () => {
    const person = UE_TEST_USERS.suspendedMember
    const context = await runtimeRequestAs(person.userId, person.orgId)
    try { expect([401, 403]).toContain((await context.get('/api/cases')).status()) }
    finally { await context.dispose() }
  })
})
