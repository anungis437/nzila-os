/**
 * Unified API Route Wrapper — `withApi()`
 *
 * A single composable entry-point that wires together:
 *   - Authentication (platform auth + RBAC via api-auth-guard)
 *   - Input validation (Zod)
 *   - Rate limiting (Redis / Upstash)
 *   - Standardised response envelope
 *   - Error handling (catches `ApiError` + unknown throws)
 *   - OpenAPI metadata registration (auto-documents the route)
 *   - Request tracing (X-Trace-ID header)
 *
 * ─── Before ──────────────────────────────────────────────────────────────────
 *
 *   export const POST = withRoleAuth('steward', async (request, context) => {
 *     const body = await request.json();
 *     const parsed = calculateDuesSchema.safeParse(body);
 *     if (!parsed.success) return standardErrorResponse(...);
 *     const rl = await checkRateLimit(context.userId, RATE_LIMITS.FINANCIAL_READ);
 *     if (!rl.allowed) return NextResponse.json({ error: '...' }, { status: 429 });
 *     try { ... } catch (e) { return standardErrorResponse(...); }
 *   });
 *
 * ─── After ───────────────────────────────────────────────────────────────────
 *
 *   export const POST = withApi({
 *     auth: { minRole: 'steward' },
 *     body: calculateDuesSchema,
 *     rateLimit: RATE_LIMITS.FINANCIAL_READ,
 *     openapi: { tags: ['Dues'], summary: 'Calculate dues' },
 *   }, async ({ body, user, organizationId }) => {
 *     const result = await DuesCalculationEngine.calculateMemberDues({ ... });
 *     if (!result) throw ApiError.notFound('Dues record');
 *     return result;
 *   });
 *
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * @module lib/api/with-api
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { currentStateContextEnabled } from '@/lib/auth/canonical-bootstrap';
import { AuthOrgBindingError } from '@nzila/platform-auth/org-binding';
import {
  ErrorCode,
  standardErrorResponse,
} from './standardized-responses';
import { ApiError } from './errors';
import { readBoundedJson, RequestBodyTooLargeError } from './bounded-json';
import { secretsEqual } from './secret-compare';
import { expectedCronSecret, presentedCronSecret } from './cron-secret';
import {
  ROLE_HIERARCHY,
  getCurrentUser,
  normalizeRole,
  type AuthUser,
  type UserRole,
} from '@/lib/api-auth-guard';
import { UserRole as CanonicalUserRole } from '@/lib/auth/roles';
import {
  checkRateLimit,
  createRateLimitHeaders,
  RATE_LIMITS,
  type RateLimitConfig,
} from '@/lib/rate-limiter';
import {
  requireEntitlement,
} from '@/services/platform-economics/entitlement-guard';
import {
  evaluateRoutePolicy,
  executePostHandlerPolicies,
  type PolicyDirectives,
} from './route-policy';
import {
  createCorrelationContext,
  correlationToHeaders,
} from '@/lib/governance-observability/correlation';

// ─── Types ───────────────────────────────────────────────────────────────────

/**
 * Options passed to `withApi()` to declaratively configure the route.
 *
 * Every property is optional so the simplest possible route is:
 *   `withApi({}, async () => ({ greeting: 'hello' }))`
 */
/**
 * Verifies the credential of a machine caller (an identity provider, a scanner) and resolves to who it is, or throws an ApiError
 * (unauthorized, forbidden, not found, rate limited). It receives the request and the route params and reads no user session.
 */
export type MachineAuthenticator<TMachine = unknown> = (
  request: NextRequest,
  params: Record<string, string>,
) => Promise<TMachine> | TMachine;

export interface WithApiOptions<
  TBody extends z.ZodTypeAny = z.ZodNever,
  TQuery extends z.ZodTypeAny = z.ZodNever,
  TMachine = unknown,
> {
  // ── Authentication ────────────────────────────────────────────────────────

  /** Auth configuration. Omit to require auth with no role check. */
  auth?: {
    /** Set `false` to make the route public (no auth required) */
    required?: boolean;
    /** Require user to have exactly one of these roles */
    roles?: readonly (UserRole | CanonicalUserRole)[];
    /** Require user to meet this minimum role level (uses ROLE_HIERARCHY) */
    minRole?: UserRole;
    /** Validate cron secret header instead of user auth */
    cron?: boolean;
    /**
     * Authenticate a machine caller with its own credential instead of a user session. The route is not public: the verifier decides who the
     * caller is, and the handler receives it as `machine`. No session is read and no user is attached, so a browser session can never stand in
     * for the credential. It replaces user authentication entirely and cannot be combined with `required: true`, `roles`, `minRole` or `cron`.
     */
    machine?: MachineAuthenticator<TMachine>;
  };

  // ── Org Scope ────────────────────────────────────────────────────────────────

  /**
   * Require a resolved organizationId before running the handler.
   * Defaults to `true` for authenticated routes. Set `false` only for
   * user-profile or onboarding routes that legitimately operate outside
   * an org context.
   */
  requireOrg?: boolean;

  /**
   * Run the handler inside a transaction-local RLS context
   * (`withRLSContext({ organizationId })`) so org-scoped RLS policies apply to
   * the handler's own DB reads/writes. Opt-in in legacy mode; the default for
   * authenticated, org-required V2 handlers. A slow handler that manages each
   * database operation in its own guarded context explicitly sets false.
   * Authentication, organization checks and inherited-context validation still
   * apply. The CRUD factory enables this for org-scoped resources.
   */
  rlsOrgContext?: boolean;

  /** Reuse one verified bridge through a short, organization-scoped request. */
  canonicalRequestScope?: boolean;

  // ── Validation ────────────────────────────────────────────────────────────

  /**
   * Zod schema for request body. The framework reads the JSON through the bounded reader (see `bodyLimitBytes`): a malformed body is
   * 400, a body larger than the limit is 413, and neither reaches the handler.
   */
  body?: TBody;

  /**
   * The most bytes of JSON body the framework reads for this route, counted from the stream whatever Content-Length claims
   * (default `DEFAULT_JSON_BODY_LIMIT_BYTES`). A larger body is refused with 413 before the handler runs. A route that takes a
   * bulk payload raises it explicitly; a route that wants a smaller ceiling lowers it.
   */
  bodyLimitBytes?: number;

  /** Zod schema for URL search params (automatically parsed) */
  query?: TQuery;

  // ── Rate Limiting ─────────────────────────────────────────────────────────

  /** Rate-limit config from `RATE_LIMITS.*`. Keyed by authenticated userId. */
  rateLimit?: RateLimitConfig;

  // ── Entitlement ─────────────────────────────────────────────────────────

  /** Platform module key (from PLATFORM_MODULES). Enforces org entitlement before handler runs. */
  entitlement?: string;

  // ── OpenAPI ───────────────────────────────────────────────────────────────

  /** OpenAPI metadata. Providing this auto-registers the route with the spec. */
  openapi?: {
    /** Tags for grouping (e.g. ['Dues', 'Finance']) */
    tags?: string[];
    /** One-line summary */
    summary?: string;
    /** Longer description (Markdown-supported) */
    description?: string;
    /** Mark as deprecated */
    deprecated?: boolean;
  };

  // ── Route Registry ────────────────────────────────────────────────────────

  /**
   * Governance registry metadata. Optional — new routes should populate this.
   * Consumed by `scripts/generate-route-registry.ts` for the governed route
   * inventory in `reports/route-registry.json`, and by `withApi()` at runtime
   * to derive enforcement policies (audit emission, admin-only enforcement,
   * route-status headers).
   *
   * @example
   * ```ts
   * registry: {
   *   audience: 'officer',
   *   pilotEligible: true,
   *   productionStatus: 'active',
   *   evidenceRequired: true,   // triggers automatic audit log on success
   *   orgScoping: 'caller-org',
   * }
   * ```
   */
  registry?: {
    /**
     * Primary audience for this route.
     * Drives governance classification, audit severity, and pilot visibility.
     */
    audience?:
      | 'member'
      | 'steward'
      | 'officer'
      | 'governance'
      | 'admin'
      | 'platform'
      | 'public'
      | 'webhook'
      | 'cron';
    /** Whether this route is available in pilot mode (default: true). */
    pilotEligible?: boolean;
    /** Operational maturity classification for this route. */
    productionStatus?: 'active' | 'pilot-only' | 'deprecated' | 'experimental';
    /** Whether access to this route generates a governance audit event. */
    evidenceRequired?: boolean;
    /** Org-scoping strategy for governance documentation. */
    orgScoping?:
      | 'caller-org'
      | 'any-org-with-membership'
      | 'platform-admin-only'
      | 'public';
  };

  // ── Response ──────────────────────────────────────────────────────────────

  /** HTTP status code for successful response (default 200) */
  successStatus?: number;
}

/**
 * The resolved context handed to the route handler function.
 * Fields are present based on the options supplied.
 */
export interface ApiContext<
  TBody = unknown,
  TQuery = unknown,
  TMachine = unknown,
> {
  /** The raw Next.js request */
  request: NextRequest;
  /** Authenticated user (null when `auth.required === false` and unauthenticated) */
  user: AuthUser | null;
  /** Convenience accessor: authenticated user's ID */
  userId: string | null;
  /** Convenience accessor: current organization */
  organizationId: string | null;
  /** Parsed request body (present when `body` schema supplied) */
  body: TBody;
  /** Parsed query params (present when `query` schema supplied) */
  query: TQuery;
  /** Route params from Next.js `context.params` */
  params: Record<string, string>;
  /** Trace-id for the request (also sent in response headers) */
  traceId: string;
  /** The caller verified by `auth.machine`; undefined on every other route. */
  machine: TMachine;
}

/**
 * The return value of the handler. Can be:
 * - A plain object (an interface-typed one too) → wrapped in `standardSuccessResponse()`
 * - An array → wrapped in `standardSuccessResponse()` as `data`
 * - A `NextResponse` → passed through unmodified (escape hatch)
 * - `void` / `undefined` → 204 No Content
 * `Record<string, unknown>` would refuse a value typed by an interface, which has no index signature, so the payloads the engines and services type that way would need a cast.
 */
type HandlerReturn = object | void | null;

type HandlerFn<TBody, TQuery, TMachine = unknown> = (ctx: ApiContext<TBody, TQuery, TMachine>) => Promise<HandlerReturn> | HandlerReturn;

// ─── Trace-ID generator ─────────────────────────────────────────────────────

function generateTraceId(): string {
  const ts = Date.now().toString(36);
  const rand = crypto.randomUUID().substring(0, 8);
  return `${ts}-${rand}`;
}

// ─── Implementation ──────────────────────────────────────────────────────────

/**
 * The most JSON the framework reads for a route that does not set `bodyLimitBytes`. Generous enough for the largest declared bulk
 * route; the point is that the read is bounded, not that ordinary bodies come close.
 */
export const DEFAULT_JSON_BODY_LIMIT_BYTES = 2 * 1024 * 1024;

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * The framework reads the body from a clone so the original stream stays readable for handlers and legacy wrappers that delegate here
 * and still call `request.json()`. The read is bounded: more than `limit` bytes is a RequestBodyTooLargeError, whatever the declared
 * Content-Length says.
 */
function readJsonBody(request: NextRequest, limit: number): Promise<unknown> {
  return readBoundedJson(typeof request.clone === 'function' ? request.clone() : request, limit);
}

/**
 * A route without a body schema still gets `ctx.body` when the caller sent JSON (or declared no type), but never a read of an upload
 * or a binary payload: those are the handler's to stream, and a multi-megabyte file is not a JSON document the framework should buffer.
 */
function mayBeJsonBody(request: NextRequest): boolean {
  const contentType = request.headers?.get?.('content-type');
  if (!contentType) return true;
  const type = contentType.split(';')[0]!.trim().toLowerCase();
  return type === 'application/json' || type.endsWith('+json') || type.startsWith('text/');
}

/**
 * Build a Next.js route handler with declarative auth, validation, rate-limit,
 * error-handling and OpenAPI registration.
 *
 * @example
 * // Authenticated route with body validation
 * export const POST = withApi({
 *   auth: { minRole: 'steward' },
 *   body: z.object({ memberId: zUUID, amount: z.number().positive() }),
 *   rateLimit: RATE_LIMITS.FINANCIAL_WRITE,
 *   openapi: { tags: ['Dues'], summary: 'Record dues payment' },
 * }, async ({ body, organizationId }) => {
 *   const payment = await recordPayment(organizationId!, body);
 *   return { payment };
 * });
 *
 * @example
 * // Public route with query validation
 * export const GET = withApi({
 *   auth: { required: false },
 *   query: paginationSchema,
 *   openapi: { tags: ['Public'], summary: 'List testimonials' },
 * }, async ({ query }) => {
 *   return db.query.testimonials.findMany({ limit: query.pageSize, offset: (query.page - 1) * query.pageSize });
 * });
 */
export function withApi<
  TBody extends z.ZodTypeAny = z.ZodNever,
  TQuery extends z.ZodTypeAny = z.ZodNever,
  TMachine = unknown,
>(
  options: WithApiOptions<TBody, TQuery, TMachine>,
  handler: HandlerFn<z.infer<TBody>, z.infer<TQuery>, TMachine>,
) {
  // A machine credential replaces user authentication; mixing the two would leave it unclear which one decides.
  const machineAuthenticator = options.auth?.machine;
  if (machineAuthenticator && (options.auth?.cron || options.auth?.required === true || options.auth?.roles || options.auth?.minRole)) {
    throw new Error('withApi: auth.machine replaces user authentication and cannot be combined with auth.required, roles, minRole or cron');
  }
  // Pre-compute auth requirements
  const requireAuth = options.auth?.required !== false && !options.auth?.cron && !machineAuthenticator;
  const bodyLimitBytes = options.bodyLimitBytes ?? DEFAULT_JSON_BODY_LIMIT_BYTES;
  if (!Number.isSafeInteger(bodyLimitBytes) || bodyLimitBytes < 1) {
    throw new Error('withApi: bodyLimitBytes must be a positive integer number of bytes');
  }
  const requireCron = options.auth?.cron === true;
  const requireOrg = options.requireOrg ?? requireAuth; // default: enforce org for auth'd routes
  if (options.canonicalRequestScope && (!requireAuth || !requireOrg || options.rlsOrgContext === false)) {
    throw new Error('withApi: canonicalRequestScope requires user authentication and an outer organization transaction');
  }
  const minRoleLevel = options.auth?.minRole
    ? (ROLE_HIERARCHY[options.auth.minRole] ?? 0)
    : null;
  const allowedRoles = options.auth?.roles ?? null;

  // Evaluate runtime policy directives from registry metadata once at route
  // registration time — zero per-request overhead (no I/O, no dynamic lookup).
  const policy: PolicyDirectives = evaluateRoutePolicy(options.registry);

  // Return the actual Next.js handler
  return async (
    request: NextRequest,
    nextContext?: { params?: Promise<Record<string, string>> | Record<string, string> },
  ): Promise<NextResponse> => {
    const traceId = generateTraceId();

    // Governance correlation context — shadow-mode only, non-blocking.
    // Creates a correlation ID that links all governance events for this request.
    const governanceCtx = createCorrelationContext({
      incomingTraceId: request.headers.get('x-trace-id') ?? undefined,
    });
    const governanceHeaders = correlationToHeaders(governanceCtx);

    try {
      const executeRequest = async (): Promise<NextResponse> => {
      // ── 1. Resolve route params (Next.js 16 async params) ───────────────
      let params: Record<string, string> = {};
      if (nextContext?.params) {
        params =
          nextContext.params instanceof Promise
            ? await nextContext.params
            : nextContext.params;
      }

      // ── 2. Cron authentication ─────────────────────────────────────────
      // Accepts both x-cron-secret and Authorization: Bearer headers.
      // Checks CRON_SECRET_KEY first, falls back to CRON_SECRET for compat.
      if (requireCron) {
        // The presentation and precedence rule is shared with the edge check and the rewards route (lib/api/cron-secret.ts).
        if (!secretsEqual(presentedCronSecret(request.headers), expectedCronSecret())) {
          return standardErrorResponse(ErrorCode.AUTH_REQUIRED, 'Invalid cron secret', undefined, traceId);
        }
      }

      // ── 2b. Machine authentication ─────────────────────────────────────
      // The route's own verifier decides who the caller is (for example an identity provider's bearer token bound to one organization). It
      // throws an ApiError to refuse, which the handler below turns into the response. No session is read, so none can stand in for it.
      let machine: TMachine = undefined as TMachine;
      if (machineAuthenticator) {
        machine = await machineAuthenticator(request, params);
      }

      // ── 3. User authentication ─────────────────────────────────────────
      let user: AuthUser | null = null;

      if (requireAuth || (!requireCron && !machineAuthenticator)) {
        try {
          user = await getCurrentUser();
        } catch (error) {
          if (currentStateContextEnabled()) {
            if (!(error instanceof AuthOrgBindingError)) throw error;
            logger.warn('[withApi] Canonical authentication denied', { code: error.code, traceId });
          }
          // getCurrentUser throws on auth service errors
        }

        if (requireAuth && !user) {
          return standardErrorResponse(ErrorCode.AUTH_REQUIRED, 'Authentication required', undefined, traceId);
        }
      }

      // ── 4. Role / permission checks ────────────────────────────────────
      let resolvedOrganizationId = user?.organizationId ?? null;
      if (user && !currentStateContextEnabled()) {
        try {
          const { getOrganizationIdForUser } = await import('@/lib/organization-utils');
          const { withRLSContext } = await import('@/lib/db/with-rls-context');
          // Resolve org under the authenticated identity's own transaction-local
          // RLS context so the user-scoped membership policy
          // (user_id = app.current_user_id) is satisfied. The 'system' sentinel
          // sets app.current_user_id and clears org — the designed bootstrap for
          // "which org does this authenticated user belong to" before an active
          // org is known. Runtime role, no privilege escalation, no client-trusted
          // org. Only overwrite when a membership is actually resolved, so the
          // auth-validated organization survives a null resolution.
          const resolved = await withRLSContext(
            { organizationId: 'system' },
            async () => getOrganizationIdForUser(user!.id),
          );
          if (resolved) resolvedOrganizationId = resolved;
        } catch {
          // Keep auth metadata organization as fallback.
        }
      }

      if (user && minRoleLevel !== null) {
        let userRole = normalizeRole(user.role ?? 'member');
        let userLevel = ROLE_HIERARCHY[userRole] ?? 0;

        // If auth provider metadata role is insufficient, resolve from DB via getUserRole
        if (userLevel < minRoleLevel && !currentStateContextEnabled()) {
          try {
            const { getUserRole } = await import('@/lib/auth/rbac-server');
            const { getOrganizationIdForUser } = await import('@/lib/organization-utils');
            const resolvedOrgId = await getOrganizationIdForUser(user.id);
            const dbRole = await getUserRole(user.id, resolvedOrgId ?? user.organizationId ?? undefined);
            userRole = normalizeRole(dbRole ?? 'member');
            userLevel = ROLE_HIERARCHY[userRole] ?? 0;
          } catch {
            // DB role resolution failed — keep metadata role
          }
        }

        if (userLevel < minRoleLevel) {
          return standardErrorResponse(
            ErrorCode.INSUFFICIENT_PERMISSIONS,
            `Requires at least '${options.auth!.minRole}' role`,
            undefined,
            traceId,
          );
        }
      }

      if (user && allowedRoles) {
        // The canonical binder has already resolved the current membership.
        // Preserve its exact declared role for an explicit allow-list: legacy
        // rank normalization maps Clerk to Member and cannot decide this gate.
        let userRole = currentStateContextEnabled()
          ? Object.values(CanonicalUserRole).find(role => role === user.role)
          : normalizeRole(user.role ?? 'member');
        if ((!userRole || !allowedRoles.includes(userRole)) && !currentStateContextEnabled()) {
          // Resolve from DB before rejecting
          try {
            const { getUserRole } = await import('@/lib/auth/rbac-server');
            const { getOrganizationIdForUser } = await import('@/lib/organization-utils');
            const resolvedOrgId = await getOrganizationIdForUser(user.id);
            const dbRole = await getUserRole(user.id, resolvedOrgId ?? user.organizationId ?? undefined);
            userRole = normalizeRole(dbRole ?? 'member');
          } catch {
            // DB role resolution failed — keep metadata role
          }
        }
        if (!userRole || !allowedRoles.includes(userRole)) {
          return standardErrorResponse(
            ErrorCode.INSUFFICIENT_PERMISSIONS,
            'You do not have the required role for this endpoint',
            undefined,
            traceId,
          );
        }
      }

      // ── 4a. Office suspension (excluded-management appointment) ─────────
      // A title gate above membership is closed to a member whose offices are suspended; measured in their own tenant
      // transaction, and a check that cannot run refuses rather than admits.
      const titleGated = (minRoleLevel !== null && minRoleLevel > ROLE_HIERARCHY.member)
        || (allowedRoles?.some((role) => role !== 'member') ?? false);
      if (user && titleGated && resolvedOrganizationId && currentStateContextEnabled() && user.isSystemAdmin !== true) {
        let suspended: boolean;
        try {
          const { withRLSContext } = await import('@/lib/db/with-rls-context');
          const { officeSuspendedIn } = await import('@/lib/governed-matters/office-suspension');
          const organizationId = resolvedOrganizationId;
          suspended = await withRLSContext({ organizationId }, (tx) => officeSuspendedIn(tx, organizationId, user.id));
        } catch {
          return standardErrorResponse(ErrorCode.SERVICE_UNAVAILABLE, 'Office standing could not be verified', undefined, traceId);
        }
        if (suspended) {
          return standardErrorResponse(
            ErrorCode.INSUFFICIENT_PERMISSIONS,
            'Your union offices are suspended during an excluded-management appointment',
            { code: 'OFFICE_SUSPENDED' },
            traceId,
          );
        }
      }

      // ── 4b. Org-scope enforcement ─────────────────────────────────────
      if (requireOrg && user && !resolvedOrganizationId) {
        return standardErrorResponse(
          ErrorCode.INSUFFICIENT_PERMISSIONS,
          'Organization context required — select an organization before accessing this resource',
          undefined,
          traceId,
        );
      }

      // ── 4c. Entitlement check ─────────────────────────────────────────
      if (options.entitlement && resolvedOrganizationId && user) {
        try {
          await requireEntitlement(resolvedOrganizationId, options.entitlement, user.id);
        } catch (_err) {
          return standardErrorResponse(
            ErrorCode.INSUFFICIENT_PERMISSIONS,
            `Module access denied: ${options.entitlement}`,
            { module: options.entitlement },
            traceId,
          );
        }
      }

      // ── 4d. Policy: platform-admin-only enforcement ───────────────────
      // Routes annotated with registry.orgScoping = 'platform-admin-only'
      // are enforced here even if minRole was not explicitly declared.
      // Belt-and-suspenders: prevents accidental open access on admin routes.
      if (policy.enforceAdminOnly && user) {
        if (currentStateContextEnabled() && user.isSystemAdmin !== true)
          return standardErrorResponse(
            ErrorCode.INSUFFICIENT_PERMISSIONS,
            'Canonical platform administrator authority required',
            undefined,
            traceId,
          );
        const adminLevel = ROLE_HIERARCHY['admin'] ?? 140;
        const metaRole = normalizeRole(user.role ?? 'member');
        let adminUserLevel = ROLE_HIERARCHY[metaRole] ?? 0;

        if (adminUserLevel < adminLevel && !currentStateContextEnabled()) {
          try {
            const { getUserRole } = await import('@/lib/auth/rbac-server');
            const { getOrganizationIdForUser } = await import('@/lib/organization-utils');
            const resolvedOrgId = await getOrganizationIdForUser(user.id);
            const dbRole = await getUserRole(user.id, resolvedOrgId ?? user.organizationId ?? undefined);
            adminUserLevel = ROLE_HIERARCHY[normalizeRole(dbRole ?? 'member')] ?? 0;
          } catch {
            // DB lookup failed — keep metadata level
          }
        }

        if (adminUserLevel < adminLevel) {
          return standardErrorResponse(
            ErrorCode.INSUFFICIENT_PERMISSIONS,
            'Platform administrator access required',
            undefined,
            traceId,
          );
        }
      }

      // ── 5. Rate limiting ───────────────────────────────────────────────
      if (options.rateLimit && user) {
        const rlResult = await checkRateLimit(user.id, options.rateLimit);
        if (!rlResult.allowed) {
          const headers = createRateLimitHeaders(rlResult);
          headers['X-Trace-ID'] = traceId;
          return standardErrorResponse(
            ErrorCode.RATE_LIMIT_EXCEEDED,
            'Rate limit exceeded',
            { resetIn: rlResult.resetIn, limit: rlResult.limit },
            traceId,
          );
        }
      }

      // ── 5b. Default org-level safety-net rate limit ────────────────────
      // Applied to every authenticated, org-scoped request that does NOT
      // declare an explicit `rateLimit`. Keyed by organizationId so one org
      // cannot saturate the API on behalf of many users. Uses failOpen:true —
      // if Redis is unavailable the request is allowed through (fail-open) so
      // a Redis outage never hard-blocks all authenticated traffic.
      // Routes that specify `rateLimit` already have a tighter explicit limit;
      // this block is the catch-all for the remaining ~636 withApi routes.
      if (!options.rateLimit && user && resolvedOrganizationId) {
        try {
          const defaultRl = await checkRateLimit(
            resolvedOrganizationId,
            RATE_LIMITS.DEFAULT_API_ORG,
          );
          if (!defaultRl.allowed) {
            return standardErrorResponse(
              ErrorCode.RATE_LIMIT_EXCEEDED,
              'Organization API rate limit exceeded',
              { resetIn: defaultRl.resetIn, limit: defaultRl.limit },
              traceId,
            );
          }
        } catch {
          // Treat any unexpected error from the default check as fail-open.
          // The explicit-limit path above does NOT have this catch — those
          // limits must remain enforced.
          logger.warn('[withApi] Default org rate limit check threw — allowing request', {
            organizationId: resolvedOrganizationId,
            traceId,
          });
        }
      }

      // ── 6. Parse & validate body ───────────────────────────────────────
      // Every read goes through the bounded reader: a body larger than `bodyLimitBytes` is a 413 before the handler runs.
      const bodyTooLarge = () => {
        // The reader has stopped reading the clone; stop the original too, so the rest of an oversized upload is not pulled in.
        void request.body?.cancel().catch(() => undefined);
        return standardErrorResponse(
          ErrorCode.PAYLOAD_TOO_LARGE,
          'Request body exceeds the allowed size',
          { limitBytes: bodyLimitBytes },
          traceId,
        );
      };
      let body: z.infer<TBody> = undefined as z.infer<TBody>;
      if (options.body) {
        let rawBody: unknown;
        try {
          rawBody = await readJsonBody(request, bodyLimitBytes);
        } catch (error) {
          if (error instanceof RequestBodyTooLargeError) return bodyTooLarge();
          return standardErrorResponse(
            ErrorCode.INVALID_FORMAT,
            'Request body must be valid JSON',
            undefined,
            traceId,
          );
        }

        const result = options.body.safeParse(rawBody);
        if (!result.success) {
          const fields = result.error.issues.map((e) => ({
            path: e.path.map(String).join('.'),
            message: e.message,
          }));
          return standardErrorResponse(
            ErrorCode.VALIDATION_ERROR,
            fields[0]?.message ?? 'Validation failed',
            { fields },
            traceId,
          );
        }
        body = result.data as z.infer<TBody>;
      } else if (BODY_METHODS.has(request.method) && mayBeJsonBody(request)) {
        // No Zod schema provided: handlers that read ctx.body (the CRUD factory, older routes) still get the JSON the caller sent, read
        // through the same bounded reader. Prefer declaring a `body` schema.
        try {
          body = (await readJsonBody(request, bodyLimitBytes)) as z.infer<TBody>;
        } catch (error) {
          if (error instanceof RequestBodyTooLargeError) return bodyTooLarge();
          // Body may be empty or non-JSON — leave as undefined
        }
      }

      // ── 7. Parse & validate query params ───────────────────────────────
      let query: z.infer<TQuery> = undefined as z.infer<TQuery>;
      if (options.query) {
        const raw: Record<string, string> = {};
        request.nextUrl.searchParams.forEach((v, k) => {
          raw[k] = v;
        });
        const result = options.query.safeParse(raw);
        if (!result.success) {
          const fields = result.error.issues.map((e) => ({
            path: e.path.map(String).join('.'),
            message: e.message,
          }));
          return standardErrorResponse(
            ErrorCode.VALIDATION_ERROR,
            fields[0]?.message ?? 'Invalid query parameters',
            { fields },
            traceId,
          );
        }
        query = result.data;
      }

      // ── 8. Execute handler ─────────────────────────────────────────────
      const ctx: ApiContext<z.infer<TBody>, z.infer<TQuery>, TMachine> = {
        request,
        user,
        userId: user?.id ?? null,
        organizationId: resolvedOrganizationId,
        body,
        query,
        params,
        traceId,
        machine,
      };

      const runHandler = async () => handler(ctx);
      const result = await (async () => {
        // Opt-in: run org-scoped handlers inside a transaction-local RLS
        // context so the handler's own DB work is visible to the
        // RLS-constrained runtime role. Skip if already inside a tenant tx.
        if (
          (options.rlsOrgContext || (currentStateContextEnabled() && requireAuth && requireOrg)) &&
          resolvedOrganizationId
        ) {
          const { getActiveTenantDb } = await import('@/db/tenant-context-storage');
          if (!getActiveTenantDb()) {
            if (options.rlsOrgContext !== false) {
              const { withRLSContext } = await import('@/lib/db/with-rls-context');
              return withRLSContext({ organizationId: resolvedOrganizationId }, runHandler);
            }
          } else if (currentStateContextEnabled()) {
            const { validateRLSContext } = await import('@/lib/db/with-rls-context');
            const active = await validateRLSContext();
            if (active.userId !== user?.id || active.orgId !== resolvedOrganizationId)
              throw ApiError.forbidden('Active database context does not match the canonical actor and organization');
          }
        }
        return runHandler();
      })();

      // ── 8b. Post-handler policies (fire-and-forget) ────────────────────
      // Auto-audit emission for routes with evidenceRequired: true.
      // Never awaited in the hot path — must not delay or alter the response.
      if (policy.autoAudit && user) {
        void executePostHandlerPolicies(policy, {
          userId: user.id,
          organizationId: resolvedOrganizationId,
          routePath: request.nextUrl.pathname,
          method: request.method,
          traceId,
        });
      }

      // ── 9. Build response ──────────────────────────────────────────────

      // Escape-hatch: handler already returned a NextResponse
      if (result instanceof NextResponse) {
        result.headers.set('X-Trace-ID', traceId);
        if (!result.headers.has('Cache-Control')) {
          result.headers.set('Cache-Control', 'private, no-store');
        }
        if (policy.routeStatusHeader) {
          result.headers.set('X-Route-Status', policy.routeStatusHeader);
        }
        // Shadow-mode governance correlation headers (non-blocking)
        for (const [k, v] of Object.entries(governanceHeaders)) {
          result.headers.set(k, v);
        }
        return result;
      }

      // void / null → 204
      if (result === undefined || result === null) {
        const noContentHeaders: Record<string, string> = {
          'X-Trace-ID': traceId,
          'Cache-Control': 'private, no-store',
          ...governanceHeaders,
        };
        if (policy.routeStatusHeader) {
          noContentHeaders['X-Route-Status'] = policy.routeStatusHeader;
        }
        return new NextResponse(null, {
          status: 204,
          headers: noContentHeaders,
        });
      }

      // Wrapped success envelope
      const status = options.successStatus ?? 200;
      const successHeaders: Record<string, string> = {
        'X-Trace-ID': traceId,
        'Cache-Control': 'private, no-store',
        ...governanceHeaders,
      };
      if (policy.routeStatusHeader) {
        successHeaders['X-Route-Status'] = policy.routeStatusHeader;
      }
      const response = NextResponse.json(
        {
          success: true as const,
          data: result,
          timestamp: new Date().toISOString(),
        },
        { status, headers: successHeaders },
      );
      return response;

      };
      if (options.canonicalRequestScope && currentStateContextEnabled()) {
        const { withCanonicalApiContext } = await import('@/lib/auth/canonical-context');
        return await withCanonicalApiContext(executeRequest);
      }
      return await executeRequest();

    } catch (error: any) {
      if (error instanceof AuthOrgBindingError) {
        return standardErrorResponse(ErrorCode.AUTH_REQUIRED, 'Authentication required', undefined, traceId);
      }
      // ── Known API errors ───────────────────────────────────────────────
      if (error instanceof ApiError) {
        return standardErrorResponse(error.code, error.message, error.details, traceId);
      }

      // ── Authorization denials raised inside handlers are 403s, not server faults ──
      const denial = error as { code?: unknown; message?: unknown; name?: unknown } | null;
      if (denial?.name === 'ZodError' && Array.isArray((error as { issues?: unknown[] }).issues)) {
        const issues = (error as { issues: { path: (string | number)[]; message: string }[] }).issues;
        return standardErrorResponse(
          ErrorCode.VALIDATION_ERROR,
          issues[0]?.message ?? 'Validation failed',
          { fields: issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })) },
          traceId,
        );
      }
      if (denial?.code === 'ENTITLEMENT_REQUIRED') {
        return standardErrorResponse(
          ErrorCode.INSUFFICIENT_PERMISSIONS,
          'Module access denied',
          undefined,
          traceId,
        );
      }
      if (denial?.name === 'TypeError' && typeof denial.message === 'string' && /Content-Type was not one of/.test(denial.message)) {
        return standardErrorResponse(ErrorCode.INVALID_FORMAT, 'Unsupported content type', undefined, traceId);
      }
      if (denial?.name === 'SyntaxError' && typeof denial.message === 'string' && /JSON/.test(denial.message)) {
        return standardErrorResponse(ErrorCode.INVALID_FORMAT, 'Request body must be valid JSON', undefined, traceId);
      }
      if (typeof denial?.message === 'string' && /^Forbidden: Requires /.test(denial.message)) {
        return standardErrorResponse(
          ErrorCode.INSUFFICIENT_PERMISSIONS,
          denial.message,
          undefined,
          traceId,
        );
      }

      // ── Unexpected errors → 500 ───────────────────────────────────────
      const cause = (error as { cause?: { message?: string; code?: string } } | null)?.cause;
      logger.error('Unhandled error in API route', {
        // Driver messages and stacks can contain SQL bind values, including
        // private case narratives. Keep diagnostic types/codes, never payloads.
        error: error instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.name)
          ? error.name : 'UnknownError',
        cause: cause instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(cause.name)
          ? cause.name : undefined,
        sqlstate: typeof cause?.code === 'string' && /^[0-9A-Z]{5}$/.test(cause.code)
          ? cause.code : undefined,
        path: request.nextUrl.pathname,
        traceId,
      });

      return standardErrorResponse(
        ErrorCode.INTERNAL_ERROR,
        process.env.NODE_ENV === 'development' && error instanceof Error
          ? error.message
          : 'An internal error occurred',
        process.env.NODE_ENV === 'development' && error instanceof Error ? { stack: error.stack } : undefined,
        traceId,
      );
    }
  };
}
