/**
 * Public Route Constants
 * 
 * This file contains ONLY route definitions and simple helper functions.
 * It has NO dependencies on Node.js modules (crypto, fs, etc.).
 * 
 * Purpose: Allow proxy.ts (Edge runtime) to import route constants
 * without pulling in database or Node.js dependencies.
 * 
 * @module lib/public-routes
 */

import scheduledJobs from './operations/scheduled-jobs.json';

/**
 * Provider callbacks: routes that carry no session because an external system pushes to them, and that verify the provider's own signature (or HMAC) in the
 * handler. Each is a route whose guard class is WEBHOOK_SIGNATURE in the route-coverage manifest; lib/__tests__/edge-route-config.test.ts holds the two lists
 * equal, so a callback added without being listed here, or listed without a route, fails a test. They are public at the edge (CORS, no session required) and are
 * left out of the API rate limit (lib/rate-limit/proxy-api-guard.ts): a provider's retry burst must reach the handler that verifies it.
 */
export const SIGNED_CALLBACK_ROUTES: ReadonlySet<string> = new Set([
  '/api/payments/webhooks/stripe',      // Stripe payment events (verified via webhook signature)
  '/api/payments/webhooks/paypal',      // PayPal capture events (verified through PayPal's signature-verification call)
  '/api/communications/webhooks/resend', // Resend delivery events (verified via the Svix signature)
  '/api/integrations/shopify/webhooks', // Shopify order events (verified via HMAC)
  '/api/integrations/inbound/deliveries', // Inbound case deliveries from an authorized source (verified via HMAC with a registered credential)
]);

/**
 * Public API routes that don&apos;t require authentication
 * 
 * SECURITY DOCUMENTATION:
 * Each route listed here is documented with its justification for being public.
 * Routes marked with '/' suffix are prefix patterns (e.g., '/api/communications/track/' matches all tracking endpoints)
 */
export const PUBLIC_API_ROUTES = new Set([
  // ========================================================================
  // HEALTH CHECKS & MONITORING
  // Justification: Infrastructure monitoring, no sensitive data
  // ========================================================================
  '/api/health',              // Basic health check for uptime monitoring
  '/api/auth_core/health',    // Auth-core sidecar health probe (fails closed in pilot)
  '/api/auth_core/health/',   // Trailing-slash variant used by E2E helpers
  '/api/health/liveness',      // Kubernetes liveness probe
  '/api/status',               // System status endpoint for ops dashboards
  // OpenAPI inventory is restricted to administrators at the handler and proxy.
  
  // ========================================================================
  // WEBHOOKS
  // Justification: External systems push events, authenticated via signatures
  // ========================================================================
  ...SIGNED_CALLBACK_ROUTES,
  
  // ========================================================================
  // AUTH ENDPOINTS (email/password)
  // Justification: Users must be able to authenticate without an existing session
  // ========================================================================
  '/api/auth/signup',            // Create new account
  '/api/auth/login',             // Email/password login
  '/api/auth/logout',            // Session logout (no-op if unauthenticated)
  '/api/auth/forgot-password',   // Request password reset (rate-limited)
  '/api/auth/reset-password',    // Reset password with emailed token
  '/api/auth/magic-link/request',// Request a passwordless sign-in link (rate-limited)
  '/api/auth/magic-link/verify', // Consume a passwordless sign-in token
  '/api/auth/invite/accept',     // Accept an org-membership invite (token IS the credential)
  '/api/auth/methods',           // Discover allowed sign-in methods for an email/org
  '/api/auth/mfa/challenge',     // Consume MFA challenge token post-password (token IS the credential)
  '/api/auth/me',                 // Session self-check; returns { user: null } when unauthenticated, never throws 401 (same guard class as /api/auth/methods)
  
  // ========================================================================
  // SCIM PROVISIONING
  // Justification: the caller is an identity provider with no session. Every handler authenticates the organization's SCIM bearer
  // token (lib/scim/scim-token.ts) and acts only for the organization that token belongs to.
  // ========================================================================
  '/api/scim/v2/',

  // ========================================================================
  // PUBLIC TRACKING/ANALYTICS
  // Justification: Email opens/clicks tracking, must work without auth
  // Note: These use path prefixes - handler validates token in URL
  // ========================================================================
  '/api/communications/track/',    // Email tracking endpoints (token-based auth in URL)
  '/api/communications/unsubscribe/', // Email unsubscribe (token-based)

  // ========================================================================
  // PUBLIC LEAD INTAKE
  // Justification: prospective customers apply before any account/org
  // exists, so no auth wrapper is possible. Schema-validated + IP-rate-
  // limited server-side (PR #752 round 19). Exact-path match only — does
  // NOT cover /api/pilot/apply/[id]/** (those all require authentication).
  // ========================================================================
  '/api/pilot/apply', // Public pilot-program lead-intake form (POST only; GET requires system_admin, checked in the route handler itself)

  // ========================================================================
  // GDPR COMPLIANCE
  // Justification: the cookie-consent banner runs before any session exists;
  // the visitor's consentId (a browser-held v4 uuid) is the only credential,
  // the route reads/writes on the system connection (handler-level RLS
  // bypass) and getCurrentUser() is consulted only to optionally attribute
  // an authenticated visitor's consent, never to gate the request.
  // ========================================================================
  '/api/gdpr/cookie-consent', // Cookie consent banner read (GET) and save (POST)

  // ========================================================================
  // DEV/TESTING ENDPOINTS
  // Note: Sentry test endpoint removed for production security
  // ========================================================================

]);

/**
 * Infrastructure routes with explicit authentication are intentionally excluded
 * from PUBLIC_API_ROUTES.
 *
 * Example: /api/metrics is role-scoped at the route handler layer and must
 * remain non-public.
 */

/**
 * Cron job routes that authenticate via secret header
 * 
 * SECURITY: These routes check X-CRON-SECRET header matches CRON_SECRET env var
 * Justification: Background jobs must run without user authentication
 */
// Derived from the scheduled-jobs manifest, the one place a scheduled route is declared, so the edge check cannot drift from the
// jobs that are actually scheduled. (The path is matched without its query string.)
export const CRON_API_ROUTES = new Set<string>(scheduledJobs.jobs.map((job) => job.path.split('?')[0]));

// =============================================================================
// PUBLIC & CRON ROUTE HELPERS
// =============================================================================

/**
 * Check if a route path is public (no authentication required)
 * 
 * @param pathname - The request pathname (e.g., '/api/health')
 * @returns true if the route is public, false if authentication is required
 * 
 * @example
 * ```typescript
 * if (isPublicRoute('/api/health')) {
 *   // Allow without auth
 * }
 * 
 * if (isPublicRoute('/api/communications/track/email/abc123')) {
 *   // Matches prefix pattern '/api/communications/track/'
 * }
 * ```
 */
export function isPublicRoute(pathname: string): boolean {
  // Check exact matches first (most common case)
  if (PUBLIC_API_ROUTES.has(pathname)) {
    return true;
  }
  
  // Check path prefix patterns (routes ending with '/')
  for (const route of PUBLIC_API_ROUTES) {
    if (route.endsWith('/') && pathname.startsWith(route)) {
      return true;
    }
  }
  
  return false;
}

/**
 * Check if a route path is a cron job
 * 
 * @param pathname - The request pathname
 * @returns true if the route is a cron job endpoint
 */
export function isCronRoute(pathname: string): boolean {
  for (const route of CRON_API_ROUTES) {
    if (route.endsWith('/')) {
      if (pathname.startsWith(route)) return true;
    } else {
      if (pathname === route) return true;
    }
  }
  return false;
}
