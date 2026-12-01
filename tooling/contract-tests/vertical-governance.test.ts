/**
 * Contract Test — Vertical Scaffolding Invariants
 *
 * Ensures that:
 *   1. The CLI package exists with create-vertical command
 *   2. All existing apps have authorize() in their API routes
 *   3. No vertical missing governance posture files
 *
 * @invariant INV-10: Vertical scaffolding enforces governance posture
 * @invariant INV-11: Every API route calls authorize()
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, relative } from 'node:path'

import { isRetiredNoOpRoute } from './retired-routes'
import { hasInstitutionExitBoundary } from './ue-route-source-flow'
import { isReexportAliasOfAcceptedRoute } from './route-aliases'
const ROOT = join(__dirname, '..', '..')
const APPS_DIR = join(ROOT, 'apps')

// ── Helpers ─────────────────────────────────────────────────────────────────

function walkSync(dir: string, extensions: string[] = ['.ts', '.tsx']): string[] {
  const results: string[] = []
  if (!existsSync(dir)) return results

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (['node_modules', '.next', '.turbo', 'dist'].includes(entry.name)) continue
      results.push(...walkSync(fullPath, extensions))
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      results.push(fullPath)
    }
  }
  return results
}

function getApiRoutes(appDir: string): string[] {
  const apiDir = join(appDir, 'app', 'api')
  if (!existsSync(apiDir)) return []
  return walkSync(apiDir).filter((f) => f.endsWith('route.ts') || f.endsWith('route.tsx'))
}

function getAppDirs(): string[] {
  if (!existsSync(APPS_DIR)) return []
  return readdirSync(APPS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => join(APPS_DIR, d.name))
}

// ── INV-10: CLI package structure ───────────────────────────────────────────

describe('INV-10 — Vertical scaffolding CLI exists', () => {
  it('packages/cli/package.json exists with nzila binary', () => {
    const pkgPath = join(ROOT, 'packages', 'cli', 'package.json')
    expect(existsSync(pkgPath), 'packages/cli/package.json must exist').toBe(true)

    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'))
    expect(pkg.bin?.nzila).toBeTruthy()
  })

  it('create-vertical command module exists', () => {
    const cmdPath = join(ROOT, 'packages', 'cli', 'src', 'commands', 'create-vertical.ts')
    expect(existsSync(cmdPath), 'create-vertical.ts must exist').toBe(true)

    const content = readFileSync(cmdPath, 'utf-8')
    expect(content).toContain('createVertical')
    expect(content).toContain('scopedDb')
    expect(content).toContain('withAudit')
    expect(content).toContain('authorize')
  })

  it('scaffolded vertical template includes proxy.ts', () => {
    const cmdPath = join(ROOT, 'packages', 'cli', 'src', 'commands', 'create-vertical.ts')
    const content = readFileSync(cmdPath, 'utf-8')
    expect(content).toContain('proxy.ts')
    expect(content).toContain('authMiddleware')
  })

  it('scaffolded vertical template includes no-shadow-db ESLint', () => {
    const cmdPath = join(ROOT, 'packages', 'cli', 'src', 'commands', 'create-vertical.ts')
    const content = readFileSync(cmdPath, 'utf-8')
    expect(content).toContain('noShadowDb')
    expect(content).toContain('eslint-no-shadow-db')
  })

  it('scaffolded vertical template includes health endpoint', () => {
    const cmdPath = join(ROOT, 'packages', 'cli', 'src', 'commands', 'create-vertical.ts')
    const content = readFileSync(cmdPath, 'utf-8')
    expect(content).toContain('health')
    expect(content).toContain("status: 'ok'")
  })

  it('scaffolded vertical template includes contract test stub', () => {
    const cmdPath = join(ROOT, 'packages', 'cli', 'src', 'commands', 'create-vertical.ts')
    const content = readFileSync(cmdPath, 'utf-8')
    expect(content).toContain('contract.test.ts')
    expect(content).toContain('governance compliance')
  })
})

// ── INV-11: Every API route calls authorize() ───────────────────────────────

describe('INV-11 — Every API route has authorization', () => {
  const appDirs = getAppDirs()

  // Known auth patterns that count as authorization
  const AUTH_PATTERNS = [
    'authorize(',
    'withAuth(',
    'requireOrgAccess(',
    'await getCaseActor(',       // Union Eyes — authenticates and resolves live organization membership and role
    'requireVerifiedOrgAccess(',  // ABR CourtLens — verifies session/DB membership (Phase 2C.6)
    'requireVerifiedPermission(', // ABR CourtLens — server-derived RBAC check (Phase 2C.6)
    'requirePlatformRole(',
    'authenticateUser(',
    'requireAuth(',
    'constructEvent(',          // Stripe webhook signature verification
    'verifyHmac(',              // QBO webhook verification
    'verifyWebhookSignature(',  // @nzila/payments-stripe webhook verification
    'verifyStripeSignature(',   // union-eyes canonical Stripe webhook signature verification (lib/payments/stripe-signature)
    'verifyProofAuthorization(', // Staging proof HMAC verification
    'await auth(',              // Clerk auth() direct call (e.g., OAuth callbacks)
    'await auth()',             // Clerk auth() direct call (no args)
    'stripe.webhooks',          // Stripe webhook verification pattern
    'djangoProxy(',             // Django proxy — calls auth() internally
    'proxyGet(',                // Django proxy shorthand — wraps djangoProxy()
    'proxyPost(',               // Django proxy shorthand — wraps djangoProxy()
    'proxyPatch(',              // Django proxy shorthand — wraps djangoProxy()
    'proxyPut(',                // Django proxy shorthand — wraps djangoProxy()
    'proxyDelete(',             // Django proxy shorthand — wraps djangoProxy()
    'buildListProxy(',          // Django proxy builder — wraps djangoProxy()
    'buildDetailProxy(',        // Django proxy builder — wraps djangoProxy()
    'proxyResource(',           // Django proxy builder — wraps djangoProxy()
    'withApi(',                 // withApi() framework — enforces auth by default
    'withApiAuth(',             // withApiAuth() wrapper — enforces auth
    'getCurrentUser(',          // getCurrentUser() — Clerk auth check
    'timingSafeEqual(',         // Cron secret verification via timing-safe compare
    'authenticateMetricsService(', // Dedicated read-only metrics machine capability guard (#1118); route-level denial tests
    'authenticateOperationalMetrics(', // Union Eyes fixed-cardinality platform metrics capability; constant-time dedicated-key guard
    'CRON_SECRET',              // Cron route secret verification
    'cronSecretMatches(',       // union-eyes shared cron-secret check (lib/api/cron-secret.ts): constant-time, unset secret never matches
    'verifyShopifySignature(',  // Shopify webhook signature verification
    'withRoleAuth(',             // Role-based auth guard wrapper
    'withAdminAuth(',            // Admin-only auth guard wrapper
    'withSystemAdminAuth(',      // Platform (system) administrator guard wrapper
    'requireApiAuth(',           // API auth requirement check
    'requireUser(',              // Requires authenticated user
    'getAuth(',                  // Clerk getAuth() direct call
    'withOrganizationAuth(',      // Organization-scoped auth wrapper (union-eyes)
    'withExternalMatterResourceAuth(', // External specialist matter/resource guard (union-eyes)
    'crudRoutes(',               // crudRoutes() factory — wraps withApi() internally
    'withMinRole(',              // Role-based auth guard with minimum role check
    'withOrgScope(',              // Org-scoped composite guard (auth + context + org validation)
    'withOrgWrite(',              // Write-restricted org-scoped guard (withOrgScope + canWrite role check)
    'withRequiredRole(',          // TrustCore role-based auth guard
    'cognitionRoute(',            // Cognition route factory — wraps withApi() with required auth (apps/union-eyes/lib/api/cognition-route.ts)
    'verifyTrackingToken(',       // union-eyes signed, action-bound tracking-link token (lib/communications/tracking-token.ts): the open and click routes record nothing without it
  ]

  // Routes that are explicitly public
  const PUBLIC_ROUTE_PATTERNS = [
    '/api/auth',                // NextAuth.js catch-all (OAuth callbacks, CSRF, session)
    '/api/health',
    '/api/webhooks',
    '/api/public',
    '/api/courtlens/public-intake',    // ABR CourtLens — pseudonymous public intake (validated + rate-limited, no PII beyond consent)
    '/api/trial',               // Public product trial signup
    '/api/ready',               // Readiness/liveness probes
    '/api/version',             // Build version metadata
    '/api/docs',                // OpenAPI documentation
    '/api/status',              // Status page (public)
    '/api/gdpr/cookie-consent', // Cookie consent must be public
    '/api/payments/webhooks/paypal',       // PayPal webhook (has its own signature verification)
    '/api/quote/[token]',                  // Token-gated public quote response
    '/api/zoho/webhook',                   // Zoho webhook (token-verified)
    '/api/control-plane/architecture',     // Internal diagnostics (GET-only)
    '/api/contact',                        // Public contact/demo-request form (marketing)
    '/api/telemetry',                      // Public marketing telemetry (anonymous page events)
    '/api/waitlist',                       // Public marketing waitlist signup
    '/api/newsletter',                     // Public marketing newsletter signup
    '/api/referrals',                      // Public referral signup
    '/api/templates/download',             // Public template download lead capture
    '/api/analytics',                      // Public marketing analytics events (anonymous)
    '/api/monday-reset',                   // Public weekly checklist (static content)
    '/api/billing/checkout',               // Public SaaS checkout (Stripe-hosted)
    '/api/billing/webhook',                // Stripe webhook (signature-verified by Stripe)
    '/api/leads',                          // Public lead capture (pre-onboarding soft gate, no auth required)
    '/api/auth_core/',                     // Django auth core health/status endpoints
    '/api/rights/terms',                   // Public rights/terms routes (terms, agreement)
    '/api/icra',                           // ICRA — pseudonymous public diagnostic (no PII, rate-limited, UUID-gated results)
    '/api/ocra',                           // OCRA canonical alias for ICRA public diagnostic routes
    '/api/exit-interviews/institutional-', // Legacy public redirect aliases to organizational-* exit-interview endpoints
    '/api/workbook/',                      // Governance Entropy Workbook — pseudonymous bearer-token flow (workbookId is the credential; claim route enforces auth() at runtime, Stripe webhook signature-verified)
    '/api/delivery/',                      // SAGE Phase 8A recipient delivery — grant-scoped session-token flow; X-Delivery-Session credential verified by delivery-service, never org-scope; recipient routes intentionally have no withOrgScope guard
    '/_perf/',                             // Web vitals beacon — intentionally anonymous (sendBeacon)
  ]

  for (const appDir of appDirs) {
    const appName = relative(APPS_DIR, appDir)
    const routes = getApiRoutes(appDir)

    for (const route of routes) {
      const relPath = relative(ROOT, route)
      const normalizedPath = relPath.replace(/\\/g, '/').replace(/%5F/gi, '_')  // decode URL-encoded underscore so _perf/_telemetry routes match
      const isPublic = PUBLIC_ROUTE_PATTERNS.some((p) => normalizedPath.includes(p))

      if (isPublic) continue

      it(`${relPath} — has authorization guard`, () => {
        const content = readFileSync(route, 'utf-8')

        // Route must contain at least one auth pattern. A route that only re-exports another route is as authorized as that route: one carrying
        // an auth pattern, or one this contract already lists as public.
        const hasOwnAuth = (text: string) => AUTH_PATTERNS.some((pattern) => text.includes(pattern)) || isRetiredNoOpRoute(text)
        const isPublicTarget = (file: string) => {
          const target = relative(ROOT, file).replace(/\\/g, '/').replace(/%5F/gi, '_')
          return PUBLIC_ROUTE_PATTERNS.some((p) => target.includes(p))
        }
        const hasAuth =
          hasOwnAuth(content) || hasInstitutionExitBoundary(ROOT,route,content) ||
          isReexportAliasOfAcceptedRoute(route, content, (file, text) => isPublicTarget(file) || hasOwnAuth(text) || hasInstitutionExitBoundary(ROOT,file,text))

        expect(
          hasAuth,
          `API route ${relPath} is missing authorization. ` +
            'Every non-public route must call authorize(), withAuth(), or requireOrgAccess().',
        ).toBe(true)
      })
    }
  }

  // ── Recognizer negative controls (fail-closed proof) ─────────────────────
  // These exercise the same AUTH_PATTERNS / PUBLIC_ROUTE_PATTERNS predicates the
  // per-route assertions use. They prove the invariant is not merely satisfied
  // by the two current routes but still rejects a route with no recognized
  // authorization — i.e. the contract remains fail-closed.
  describe('recognizer fails closed', () => {
    const hasAuth = (content: string) => AUTH_PATTERNS.some((pattern) => content.includes(pattern))
    const isPublic = (p: string) => PUBLIC_ROUTE_PATTERNS.some((x) => p.replace(/\\/g, '/').includes(x))

    it('recognizes the cron-secret guard only when invoked, and it is a real guard', () => {
      expect(hasAuth('if (!(await cronSecretMatches(request.headers))) return deny()')).toBe(true)
      expect(hasAuth("import { cronSecretMatches } from '@/lib/api/cron-secret'")).toBe(false)

      // cronSecretMatches: an unset secret never matches; comparison is over equal-length digests.
      const cron = readFileSync(join(APPS_DIR, 'union-eyes', 'lib', 'api', 'cron-secret.ts'), 'utf-8')
      expect(cron).toMatch(/export async function cronSecretMatches\(/)
      expect(cron).toMatch(/if \(!expected\) return false/)
      expect(cron).toMatch(/difference \|= left\[i\] \^ right\[i\]/)
    })

    it('recognizes the canonical case actor guard only when invoked', () => {
      expect(hasAuth('const actor = await getCaseActor()')).toBe(true)
      expect(hasAuth("import { getCaseActor } from '@/lib/cases/case-authorization'")).toBe(false)
      expect(hasAuth('const actor = request.body.actor')).toBe(false)
    })

    it('does not mistake arbitrary constant-time equality for an authorization decision', () => {
      // A constant-time comparison is a primitive; authorization requires the
      // route-specific capability guard (whose deny paths are tested in UE).
      expect(hasAuth('const equal = constantTimeEquals(userValue, candidate)')).toBe(false)
      expect(hasAuth('const result = authenticateMetricsService(req)')).toBe(true)
      expect(hasAuth('const result = authenticateOperationalMetrics(req)')).toBe(true)
    })

    it('recognizes a Stripe webhook that verifies its signature (verifyStripeSignature)', () => {
      const content =
        "import { verifyStripeSignature } from '@/lib/payments/stripe-signature'\n" +
        'export async function POST(req){ const evt = await verifyStripeSignature(req); return Response.json({ ok: true }) }'
      expect(hasAuth(content)).toBe(true)
    })

    it('does NOT recognize a webhook with no signature verification as authorized', () => {
      const content =
        'export async function POST(req){ const body = await req.json(); return Response.json({ ok: true }) }'
      expect(hasAuth(content)).toBe(false)
    })

    it('recognition comes from the auth pattern, not a public-route allowlist entry for the stripe webhook', () => {
      // The stripe webhook route must NOT be treated as generically public; its
      // authorization is proven by verifyStripeSignature, not by an allowlist.
      expect(isPublic('apps/union-eyes/app/api/payments/webhooks/stripe/route.ts')).toBe(false)
    })
  })
})
