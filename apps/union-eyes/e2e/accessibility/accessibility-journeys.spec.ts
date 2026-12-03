/**
 * Union Eyes — accessibility checks on key journeys (UX-01, UX-02, UX-03).
 *
 * For each journey, in English and French, at a desktop and a mobile width:
 *   - automated axe-core scan (WCAG 2.0/2.1 A and AA rule tags), failing on serious or critical findings;
 *   - keyboard: Tab moves focus forward in document order, every stop shows a visible focus
 *     indicator, no keyboard trap, the skip link reaches the main content, and the mobile
 *     navigation drawer closes on Escape and returns focus to its trigger;
 *   - screen-reader semantics: document language, one main landmark, a level-one heading,
 *     every form control has an accessible name, status messages are live regions.
 *
 * These are automated checks on a limited set of journeys. They do not establish conformance
 * with WCAG, and they do not replace testing with assistive technology.
 */
import { expect, test, type Page } from '@playwright/test';
import { bootstrapE2EAuth, loginAsRole, registerOptionalCookieRejection } from '../helpers/auth';
import type { StakeholderRole } from '../helpers/role-fixtures';
import { UE_TEST_CASES } from '../../tests/fixtures/test-cases';
import { blockingViolations, describeViolations, findKeyboardTrap, runAxe, walkTabOrder } from '../helpers/accessibility';

const LOCALES = ['en-CA', 'fr-CA'] as const;
const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

type Journey = {
  name: string;
  role: StakeholderRole | null;
  /** Locale-free path, or a function that finds the page from the current one. */
  path: string;
  requiredFixture?: 'member-list' | 'workbench-list' | 'primary-detail';
  openAssignedCase?: 'member-link' | 'workbench-expand';
};

const JOURNEYS: Journey[] = [
  { name: 'sign-in', role: null, path: '/sign-in' },
  { name: 'accessibility statement', role: null, path: '/legal/accessibility' },
  { name: 'member case intake', role: 'member', path: '/dashboard/claims/new' },
  { name: 'member case list', role: 'member', path: '/dashboard/claims', requiredFixture: 'member-list' },
  { name: 'member case detail', role: 'member', path: '/dashboard/claims', requiredFixture: 'member-list', openAssignedCase: 'member-link' },
  { name: 'steward case list', role: 'steward', path: '/dashboard/workbench', requiredFixture: 'workbench-list' },
  { name: 'steward workbench detail', role: 'steward', path: '/dashboard/workbench', requiredFixture: 'workbench-list', openAssignedCase: 'workbench-expand' },
  { name: 'steward assigned case link', role: 'steward', path: `/dashboard/claims/${UE_TEST_CASES.primaryAssigned.claimId}`, requiredFixture: 'primary-detail' },
  { name: 'admin console', role: 'admin', path: '/dashboard/admin' },
];

/**
 * Rules that still fail on a journey and are not fixed in this change. Each needs a reason.
 * Keep this empty unless a fix is genuinely out of scope; every entry is a known barrier.
 */
const KNOWN_VIOLATIONS: Readonly<Record<string, string>> = {};

const isTestAuth = process.env.PLAYWRIGHT_TEST_AUTH === 'true';

async function open(page: Page, journey: Journey, locale: string): Promise<void> {
  const response = await page.goto(`/${locale}${journey.path}`, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('load');
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
  expect(response?.status(), `${journey.path} answered`).toBeLessThan(400);
  expect(new URL(page.url()).pathname, 'a localized redirect or error page cannot stand in for the requested journey').toBe(`/${locale}${journey.path}`);
  if (journey.name === 'sign-in') {
    await expect(page.locator('#email')).toBeVisible();
    await expect(page.locator('#password')).toBeVisible();
  }
  if (journey.name === 'member case intake') {
    await expect(page.getByTestId('new-claim-form')).toHaveAttribute('data-hydrated', 'true');
    await expect(page.locator('#new-case-title')).toBeVisible();
  }
  const fixture = UE_TEST_CASES.primaryAssigned;
  const memberLink = page.getByTestId('member-case-list').locator(`a[href="/${locale}/dashboard/claims/${fixture.claimId}"]:visible`);
  const expand = page.locator('button[aria-expanded]').and(page.getByRole('button', { name: new RegExp(`${fixture.claimNumber}$`) }));
  if (journey.requiredFixture === 'member-list') {
    await expect(memberLink, 'the member must see the actual owned case link').toHaveCount(1);
  }
  if (journey.requiredFixture === 'workbench-list') {
    await expect(expand, 'the steward must see the actual governed assigned case').toHaveCount(1);
  }
  if (journey.openAssignedCase === 'member-link') {
    await memberLink.click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/dashboard/claims/${fixture.claimId}$`));
    await expect(page.getByRole('heading', { level: 1, name: fixture.claimNumber })).toBeVisible();
  }
  if (journey.openAssignedCase === 'workbench-expand') {
    await expand.click();
    await expect(expand).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator(`#case-details-${fixture.claimId}`)).toBeVisible();
  }
  if (journey.requiredFixture === 'primary-detail') {
    await expect(page.getByRole('heading', { level: 1, name: fixture.claimNumber })).toBeVisible();
  }
  // A visible heading can precede the end of the route/card entry animation.
  // Scan the actual settled page; keep every axe rule and contrast threshold intact.
  await expect.poll(() => page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('main [style*="opacity"]'))
      .filter(el => el.getClientRects().length > 0 && (el.textContent ?? '').trim().length > 0)
      .every(el => Number(getComputedStyle(el).opacity) >= 0.999)
  ), { message: 'visible case content has finished its entry animation', timeout: 10_000 }).toBe(true);
}

test.describe('Accessibility: key journeys', () => {
  test.beforeAll(async ({ request }) => {
    expect(isTestAuth || process.env.UE_CANONICAL_BOOTSTRAP_V2 === '1',
      'All 36 journeys require an authenticated disposable fixture, not optional signed-in skips').toBe(true);
    if (isTestAuth) await bootstrapE2EAuth(request);
  });

  for (const journey of JOURNEYS) {
    for (const locale of LOCALES) {
      for (const viewport of VIEWPORTS) {
        test(`${journey.name} · ${locale} · ${viewport.name}`, async ({ page }) => {
          await page.setViewportSize({ width: viewport.width, height: viewport.height });
          await registerOptionalCookieRejection(page);
          if (journey.role) await loginAsRole(page, journey.role);
          await open(page, journey, locale);

          // Dismiss any first-visit overlay so the page itself is what gets checked.
          await page.keyboard.press('Escape');
          await expect(page.locator('[role="dialog"][aria-modal="true"]:visible, [role="alertdialog"]:visible')).toHaveCount(0);

          await test.step('screen-reader semantics', async () => {
            const lang = await page.evaluate(() => document.documentElement.lang);
            expect(lang.toLowerCase().slice(0, 2)).toBe(locale.slice(0, 2));
            await expect(page.getByRole('main')).toHaveCount(1);
            await expect(page.locator('h1:visible').first(), 'a visible level-one heading').toBeVisible();
            const unnamed = await page.evaluate(() => {
              const controls = Array.from(document.querySelectorAll<HTMLElement>(
                'input:not([type="hidden"]), select, textarea, button, [role="button"], [role="combobox"], [role="checkbox"], [role="switch"], [role="tab"]'));
              return controls.filter(el => {
                if (!el.offsetParent && getComputedStyle(el).position !== 'fixed') return false;
                const id = el.getAttribute('id');
                const label = (el.getAttribute('aria-label') ?? '').trim()
                  || (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).map(ref => document.getElementById(ref)?.textContent ?? '').join('').trim()
                  || (id ? Array.from(document.querySelectorAll(`label[for="${CSS.escape(id)}"]`)).map(l => l.textContent ?? '').join('').trim() : '')
                  || (el.closest('label')?.textContent ?? '').trim()
                  || (['button'].includes(el.tagName.toLowerCase()) || el.getAttribute('role') ? (el.textContent ?? '').trim() : '')
                  || (el.getAttribute('title') ?? '').trim();
                return !label;
              }).map(el => el.outerHTML.slice(0, 140));
            });
            expect(unnamed, 'form controls without an accessible name').toEqual([]);
          });

          await test.step('automated scan (axe-core)', async () => {
            const { violations } = await runAxe(page);
            const blocking = blockingViolations(violations, KNOWN_VIOLATIONS);
            expect(blocking, describeViolations(blocking)).toEqual([]);
          });

          await test.step('keyboard', async () => {
            const stops = await walkTabOrder(page);
            expect(stops.length, 'Tab reaches at least one control').toBeGreaterThan(0);
            const first = stops[0];
            const skip = page.locator('a[href="#main-content"]').first();
            expect(await skip.count(), 'a skip link to the main content').toBe(1);
            expect(first.tag, `first Tab stop is the skip link, got <${first.tag}> "${first.name}"`).toBe('a');
            expect(findKeyboardTrap(stops)).toBeNull();
            const backwards = stops.filter((s, i) => i > 0 && s.order < 0 && !s.inDialog);
            expect(backwards.map(s => `<${s.tag}> "${s.name}"`), 'Tab moves focus forward in document order').toEqual([]);
            const invisible = stops.filter(s => !s.visibleIndicator);
            expect(invisible.map(s => `<${s.tag}> "${s.name}"`), 'every focus stop shows a visible focus indicator').toEqual([]);

            await page.evaluate(() => { document.body.setAttribute('tabindex', '-1'); document.body.focus(); document.body.removeAttribute('tabindex'); });
            await page.keyboard.press('Tab');
            await page.keyboard.press('Enter');
            await expect.poll(() => page.evaluate(() => {
              const main = document.getElementById('main-content');
              return !!main && (main === document.activeElement || main.contains(document.activeElement) || location.hash === '#main-content');
            }), 'the skip link moves to the main content').toBe(true);

            const trigger = page.locator('#ue-navigation-trigger');
            if (viewport.width < 768 && await trigger.isVisible()) {
              await trigger.focus();
              await page.keyboard.press('Enter');
              const drawer = page.locator('#ue-mobile-drawer');
              await expect(drawer).toBeVisible();
              await page.keyboard.press('Escape');
              await expect(drawer).toBeHidden();
              await expect.poll(() => trigger.evaluate(el => el === document.activeElement), 'focus returns to the menu trigger').toBe(true);
            }
          });

          if (journey.name === 'sign-in') {
            await test.step('status messages are live regions', async () => {
              await page.locator('#email').fill('nobody@example.invalid');
              await page.locator('#password').fill('not-a-real-password');
              await page.locator('#password').press('Enter');
              const message = page.locator('[role="alert"], [role="status"], [aria-live="polite"], [aria-live="assertive"]').filter({ hasText: /\S/ });
              await expect(message.first()).toBeVisible();
            });
          }
        });
      }
    }
  }
});
