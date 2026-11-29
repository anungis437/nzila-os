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
import { bootstrapE2EAuth, loginAsRole } from '../helpers/auth';
import type { StakeholderRole } from '../helpers/role-fixtures';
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
  /** For a detail page: follow the first link on `path` whose pathname matches. */
  followLink?: RegExp;
};

const JOURNEYS: Journey[] = [
  { name: 'sign-in', role: null, path: '/sign-in' },
  { name: 'accessibility statement', role: null, path: '/legal/accessibility' },
  { name: 'member case intake', role: 'member', path: '/dashboard/claims/new' },
  { name: 'steward case list', role: 'steward', path: '/dashboard/cases' },
  { name: 'steward case detail', role: 'steward', path: '/dashboard/cases', followLink: /\/dashboard\/(cases|grievances|claims)\/[^/?#]+$/ },
  { name: 'admin console', role: 'admin', path: '/dashboard/admin' },
];

/**
 * Rules that still fail on a journey and are not fixed in this change. Each needs a reason.
 * Keep this empty unless a fix is genuinely out of scope; every entry is a known barrier.
 */
const KNOWN_VIOLATIONS: Readonly<Record<string, string>> = {};

const isTestAuth = process.env.PLAYWRIGHT_TEST_AUTH === 'true';

async function rejectOptionalCookies(page: Page) {
  await page.addLocatorHandler(
    page.getByRole('dialog').filter({ has: page.getByRole('button', { name: /^(Reject All|Tout refuser)$/i }) }).first(),
    async (dialog) => { await dialog.getByRole('button', { name: /^(Reject All|Tout refuser)$/i }).click(); },
  );
}

async function open(page: Page, journey: Journey, locale: string): Promise<boolean> {
  const response = await page.goto(`/${locale}${journey.path}`, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('load');
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
  expect(response?.status(), `${journey.path} answered`).toBeLessThan(400);
  expect(new URL(page.url()).pathname.startsWith(`/${locale}/`), `stayed in ${locale}: ${page.url()}`).toBe(true);
  if (!journey.followLink) return true;
  const href = await page.locator('main a[href]').evaluateAll((links, source) => {
    const pattern = new RegExp(source);
    const found = links.map(a => (a as HTMLAnchorElement).pathname).find(p => pattern.test(p));
    return found ?? null;
  }, journey.followLink.source);
  if (!href) return false;
  await page.goto(href, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('load');
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
  return true;
}

test.describe('Accessibility: key journeys', () => {
  test.beforeAll(async ({ request }) => {
    if (isTestAuth) await bootstrapE2EAuth(request);
  });

  for (const journey of JOURNEYS) {
    for (const locale of LOCALES) {
      for (const viewport of VIEWPORTS) {
        test(`${journey.name} · ${locale} · ${viewport.name}`, async ({ page }) => {
          test.skip(journey.role !== null && !isTestAuth, 'Signed-in journeys need PLAYWRIGHT_TEST_AUTH=true');
          await page.setViewportSize({ width: viewport.width, height: viewport.height });
          await rejectOptionalCookies(page);
          if (journey.role) await loginAsRole(page, journey.role);
          const reached = await open(page, journey, locale);
          test.skip(!reached, `No ${journey.name} link is visible to this role in the seeded data`);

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
