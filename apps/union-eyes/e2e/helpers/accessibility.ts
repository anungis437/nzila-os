import type { Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

/**
 * Browser accessibility checks shared by the accessibility journey specs and the governed
 * experience matrix. These are automated checks only: they find a subset of barriers and do
 * not establish conformance with WCAG or any other standard.
 */

export const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] as const;

export type AxeViolation = {
  id: string;
  impact: 'minor' | 'moderate' | 'serious' | 'critical' | null;
  help: string;
  nodes: { target: string[]; failureSummary?: string }[];
};

/** Injects the pinned axe-core build and runs it against the whole document. */
export async function runAxe(page: Page, tags: readonly string[] = WCAG_TAGS): Promise<{ violations: AxeViolation[]; incomplete: AxeViolation[] }> {
  const require = createRequire(resolve(process.cwd(), 'package.json'));
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async (values) => {
    const axe = (window as unknown as { axe: { run: (context: Document, options: object) => Promise<{ violations: AxeViolation[]; incomplete: AxeViolation[] }> } }).axe;
    const result = await axe.run(document, { runOnly: { type: 'tag', values } });
    // Keep browser callbacks self-contained after both Playwright and tsx transforms.
    // Naming a nested callback makes tsx inject a Node-only __name helper into its body.
    return {
      violations: result.violations.map(v => ({ id: v.id, impact: v.impact, help: v.help,
        nodes: v.nodes.map(n => ({ target: n.target, failureSummary: n.failureSummary })) })),
      incomplete: result.incomplete.map(v => ({ id: v.id, impact: v.impact, help: v.help,
        nodes: v.nodes.map(n => ({ target: n.target, failureSummary: n.failureSummary })) })),
    };
  }, [...tags]);
}

/** Serious and critical violations, less any rule a spec names with a reason. */
export function blockingViolations(violations: AxeViolation[], allow: Readonly<Record<string, string>> = {}): AxeViolation[] {
  return violations.filter(v => (v.impact === 'serious' || v.impact === 'critical') && !(v.id in allow));
}

export function describeViolations(violations: AxeViolation[]): string {
  return violations.map(v => `${v.id} (${v.impact}): ${v.help} → ${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(', ')}`).join('\n');
}

export type FocusStop = {
  key: string;
  tag: string;
  name: string;
  visibleIndicator: boolean;
  /** Position relative to the previous stop: 1 = later in the document, -1 = earlier, 0 = same element. */
  order: number;
  inDialog: boolean;
  /** Native date/time controls contain several keyboard stops within one DOM input. */
  inputType?: string;
};

/**
 * Presses Tab up to `maxStops` times from the top of the document and records each focused
 * element: whether it shows a visible focus indicator, and whether focus moved forward in
 * document order. Stops early when focus wraps back to the document body or the first stop.
 */
export async function walkTabOrder(page: Page, maxStops = 40): Promise<FocusStop[]> {
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
    // Start the sequence at the top of the document.
    document.body.setAttribute('tabindex', '-1');
    document.body.focus();
    document.body.removeAttribute('tabindex');
  });
  const stops: FocusStop[] = [];
  for (let i = 0; i < maxStops; i += 1) {
    await page.keyboard.press('Tab');
    const stop = await page.evaluate(() => {
      const w = window as unknown as { __ueLastFocus?: Element | null; __ueFocusKeys?: WeakMap<Element, string>; __ueNext?: number };
      w.__ueFocusKeys ??= new WeakMap();
      w.__ueNext ??= 0;
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) return null;
      if (!w.__ueFocusKeys.has(el)) { w.__ueFocusKeys.set(el, `stop-${w.__ueNext}`); w.__ueNext += 1; }
      const previous = w.__ueLastFocus ?? null;
      let order = 1;
      if (previous === el) order = 0;
      else if (previous) order = previous.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING ? 1 : -1;
      w.__ueLastFocus = el;
      const style = getComputedStyle(el);
      const outline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
      const shadow = style.boxShadow !== 'none' && style.boxShadow !== '';
      const html = el as HTMLElement;
      const name = (html.getAttribute('aria-label') ?? html.innerText ?? html.getAttribute('title') ?? '').trim().slice(0, 60);
      return { key: w.__ueFocusKeys.get(el) as string, tag: el.tagName.toLowerCase(), name,
        visibleIndicator: outline || shadow, order, inDialog: !!el.closest('[role="dialog"],[role="alertdialog"],dialog'),
        inputType: el instanceof HTMLInputElement ? el.type : undefined };
    });
    if (!stop) break;
    // A wrap requires visiting another element first; otherwise this would hide a trapped
    // first control or mistake the next native date segment for the end of the traversal.
    if (stops.length > 0 && stop.key === stops[0].key && stops.some(previous => previous.key !== stop.key)) break;
    stops.push(stop);
  }
  await page.evaluate(() => { const w = window as unknown as { __ueLastFocus?: Element | null }; w.__ueLastFocus = null; });
  return stops;
}

/** A keyboard trap: Tab leaves focus where it is, or cycles among a few elements outside a modal dialog. */
export function findKeyboardTrap(stops: FocusStop[]): string | null {
  const compound = (s: FocusStop) => s.tag === 'input' && ['date', 'time', 'datetime-local', 'month', 'week'].includes(s.inputType ?? '');
  const controls: FocusStop[] = [];
  let nativeRun = 1;
  for (let i = 0; i < stops.length; i += 1) {
    const stop = stops[i];
    if (i > 0 && compound(stop) && stop.key === stops[i - 1].key) {
      nativeRun += 1;
      // Segmentation is finite: a native control that never lets Tab leave still fails.
      if (nativeRun > 8) return `Tab did not leave native <input type="${stop.inputType}"> after ${nativeRun} stops`;
      continue;
    }
    nativeRun = 1;
    controls.push(stop);
  }
  const stuck = controls.find(s => s.order === 0);
  if (stuck) return `Tab did not move focus from <${stuck.tag}> "${stuck.name}"`;
  const firstRepeat = controls.findIndex((s, i) => controls.slice(0, i).some(p => p.key === s.key));
  if (firstRepeat > 0) {
    const cycleStart = controls.findIndex(p => p.key === controls[firstRepeat].key);
    const cycle = controls.slice(cycleStart, firstRepeat);
    if (cycle.length <= 3 && !cycle.every(s => s.inDialog)) {
      return `focus cycles among ${cycle.length} element(s): ${cycle.map(s => `<${s.tag}> "${s.name}"`).join(', ')}`;
    }
  }
  return null;
}
