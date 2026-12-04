/**
 * Canonical Authentication Module
 * 
 * Single source of truth for all authentication patterns in the application.
 * This module consolidates all auth utilities into one cohesive API.
 * 
 * @module lib/api-auth-guard
 * 
 * =============================================================================
 * EXPORTS SUMMARY
 * =============================================================================
 * 
 * Guards (use these for API routes):
 * - withApiAuth()          - Wrapper pattern for route handlers (auth required)
 * - withApiAuthOptional()   - Wrapper pattern with optional auth
 * - withRoleAuth(role, handler)       - Wrapper for role-based access
 * - withMinRole(minRole, handler)      - Wrapper for minimum role hierarchy
 * 
 * User Utilities (get authenticated user data):
 * - getCurrentUser()     - Full user profile from auth session
 * - getUserContext()     - User + org + roles + permissions from database
 * - getUserFromRequest() - Extract user from request context
 * 
 * Require Functions (throw on auth failure):
 * - requireUser()               - Require authenticated user
 * - requireUserForOrganization() - Require user with org membership
 * - requireRole()               - Require specific role
 * - requireSystemAdmin()        - Require system admin privileges
 * 
 * Role Utilities:
 * - hasRole()                   - Check if user has role
 * - hasMinRole()                - Check if user meets min role in hierarchy
 * - hasRoleInOrganization()     - Check org-specific role
 * - getUserRole()               - Get user's role in organization (returns role or null)
 * - normalizeRole()             - Normalize legacy roles
 * - isSystemAdmin()             - Check system admin status
 * 
 * Auth Re-exports:
 * - auth()                      - Platform auth() function
 * - currentUser()               - Platform currentUser() function
 * 
 * =============================================================================
 */

import { NextRequest, NextResponse } from 'next/server';
import { secretsEqual } from '@/lib/api/secret-compare';
import { expectedCronSecret, presentedCronSecret } from '@/lib/api/cron-secret';
import { auth, currentUser as platformCurrentUser } from '@nzila/platform-auth/entra/server';
import { cookies } from 'next/headers';
import { eq, and, isNull } from 'drizzle-orm';
import { db } from '@/db/db';
import { organizationMembers, organizations } from '@/db/schema';
import { users } from '@/db/schema/domains/member';
import { authOrganizationUsers } from '@nzila/db/schema'
import {
  getMemberRoles,
  getMemberHighestRoleLevel,
  getMemberEffectivePermissions,
  logPermissionCheck,
  type MemberRoleWithDetails,
} from '@/db/queries/enhanced-rbac-queries';
import { logger } from '@/lib/logger';
import { AuditEventType, AuditSeverity, auditLog } from '@/lib/audit-logger';
import { ROLE_PERMISSIONS } from '@/lib/auth/roles';
import { getOrganizationIdForUser } from '@/lib/organization-utils';
import { withSystemContext } from '@/lib/db/with-rls-context';
import { currentStateContextEnabled } from '@/lib/auth/canonical-bootstrap';
import { getCanonicalOrganizationContext, getCanonicalPasswordActor } from '@/lib/auth/canonical-context';
import { AuthOrgBindingError } from '@nzila/platform-auth/org-binding';
import { currentCanonicalRequest } from '@/lib/auth/canonical-request-scope';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// =============================================================================
// AUTH RE-EXPORTS
// =============================================================================

export { auth, platformCurrentUser as currentUser };

// =============================================================================
// TYPES
// =============================================================================

/**
 * Complete Role Hierarchy with App Operations & CLC Integration
 * Defines permission levels for all user roles in descending order of authority
 * Includes Nzila Ventures operations roles and cross-organizational hierarchy
 * 
 * Hierarchy Structure:
 * - App Operations (205-300): Nzila Ventures platform operations team
 * - System Administration (200): Technical operations across all orgs
 * - CLC National (180-190): Canadian Labour Congress executives and staff
 * - Federation (160-170): Provincial federation executives and staff
 * - National Union (150): National-level union officers
 * - Local Union Executives (110-140): Admins, Presidents, VPs, Treasurers
 * - Senior Representatives (80-90): Chief Stewards, Officers
 * - Front-line Representatives (40-50): Stewards, Bargaining Committee
 * - Specialized Representatives (30): Health & Safety
 * - Base Membership (20): Regular members
 * 
 * NOTE: Values are aligned with getRoleLevel() in lib/auth/roles.ts
 */
export const ROLE_HIERARCHY = {
  // ========================================================
  // NZILA VENTURES - APP OPERATIONS (250-300)
  // Platform ownership and operations team
  // ========================================================
  
  // Strategic Leadership (290-300)
  app_owner: 300,                    // CEO - Strategic ownership & vision
  coo: 295,                          // COO - Overall platform operations
  cto: 290,                          // CTO - Technology leadership
  
  // Operational Leadership (260-280)
  platform_lead: 270,                // Platform Manager - Day-to-day operations
  customer_success_director: 260,    // Customer Success Director - Retention & growth
  
  // Department Managers (230-250)
  support_manager: 250,              // Support Manager - Help desk operations
  data_analytics_manager: 240,       // Analytics Manager - BI & reporting
  billing_manager: 235,              // Billing Manager - Subscriptions & payments
  integration_manager: 230,          // Integration Manager - APIs & partnerships
  compliance_manager: 225,           // Compliance Manager - Platform compliance
  security_manager: 220,             // Security Manager - Security operations
  
  // Operations Staff (210-218)
  support_agent: 218,                // Support Agent - Customer support
  data_analyst: 215,                 // Data Analyst - Analytics & reporting
  billing_specialist: 212,           // Billing Specialist - Billing operations
  integration_specialist: 210,       // Integration Specialist - API support
  
  // Content & Training (205-208)
  content_manager: 208,              // Content Manager - Resources & training
  training_coordinator: 205,         // Training Coordinator - User training
  
  // ========================================================
  // SYSTEM ADMINISTRATION (200)
  // Technical operations across all union organizations
  // Aligned with getRoleLevel() in lib/auth/roles.ts
  // ========================================================
  system_admin: 200,                 // System Admin - Technical operations
  
  // ========================================================
  // CLC NATIONAL (180-190) - Canadian Labour Congress
  // ========================================================
  clc_executive: 190,                // CLC President, Secretary-Treasurer
  clc_staff: 180,                    // CLC national staff
  
  // ========================================================
  // FEDERATION LEVEL (160-170) - Provincial Federations
  // ========================================================
  fed_executive: 170,                // Federation President, VP
  fed_staff: 160,                    // Provincial federation staff
  
  // ========================================================
  // UNION NATIONAL LEVEL (150)
  // ========================================================
  national_officer: 150,             // National union officers
  
  // ========================================================
  // LOCAL UNION EXECUTIVES (110-140)
  // Aligned with getRoleLevel() in lib/auth/roles.ts
  // ========================================================
  admin: 140,                        // Organization Administrator
  president: 130,                    // Union President
  vice_president: 120,               // Vice President
  secretary_treasurer: 110,          // Secretary-Treasurer
  
  // ========================================================
  // SENIOR REPRESENTATIVES (80-90)
  // ========================================================
  chief_steward: 90,                 // Chief Steward
  officer: 80,                       // Union Officer
  
  // ========================================================
  // FRONT-LINE REPRESENTATIVES (40-50)
  // ========================================================
  steward: 50,                       // Union Steward
  bargaining_committee: 40,          // Bargaining Committee Member
  
  // ========================================================
  // SPECIALIZED REPRESENTATIVES (30)
  // ========================================================
  health_safety_rep: 30,             // Health & Safety Representative
  
  // ========================================================
  // BASE MEMBERSHIP (20)
  // ========================================================
  member: 20,                        // Union Member
} as const;

/**
 * PR #752 round 12: canonical set of roles that NO tenant self-service
 * writer (invite acceptance, member-role update, bulk import, etc.) may
 * ever assign — Nzila platform-operations roles and CLC/federation/
 * national cross-org roles. Assignability is modeled EXPLICITLY here,
 * not inferred from numeric ROLE_HIERARCHY level (a higher level does not
 * by itself mean "a tenant admin must not grant it" — see
 * TENANT_SELF_SERVICE_ASSIGNABLE_ROLES in
 * packages/platform-auth/src/invites/service.ts for the converse,
 * explicit allow-list). Every reachable role-writer must be audited
 * against this constant — see
 * lib/auth/__tests__/clc-national-role-boundary.test.ts.
 */
export const PLATFORM_ELEVATED_ROLES: readonly UserRole[] = [
  // Nzila Ventures platform ownership/operations
  'app_owner',
  'coo',
  'cto',
  'platform_lead',
  'customer_success_director',
  'support_manager',
  'data_analytics_manager',
  'billing_manager',
  'integration_manager',
  'compliance_manager',
  'security_manager',
  'support_agent',
  'data_analyst',
  'billing_specialist',
  'integration_specialist',
  'content_manager',
  'training_coordinator',
  'system_admin',
  // CLC/federation/national cross-org roles
  'clc_executive',
  'clc_staff',
  'fed_executive',
  'fed_staff',
  'national_officer',
];

/**
 * PR #752 round 11/12: the exact roles authorized to operate the
 * platform-wide Class-B governance capability (golden_shares/
 * mission_audits/reserved_matter_votes — a "Union Member Representative
 * Council" construct per db/schema/domains/governance/governance.ts,
 * executed under withSystemContext, no organization_id filter). Round 11
 * removed ordinary tenant 'admin' (a real privilege-escalation fix); round
 * 12 centralizes the resulting allow-list here instead of six copied
 * array literals across the governance route files + their tests.
 *
 * Deliberately does NOT include platform_lead/app_owner/system roles
 * beyond system_admin, or CLC/federation roles beyond clc_staff/
 * clc_executive — not because they rank lower, but because there is no
 * product-doctrine evidence they operate this specific governance
 * capability; assignability/operability is modeled explicitly, never
 * inferred from a higher ROLE_HIERARCHY number.
 */
export const GOVERNANCE_SYSTEM_ROLES: readonly UserRole[] = [
  'clc_staff',
  'clc_executive',
  'system_admin',
];

export type UserRole = keyof typeof ROLE_HIERARCHY;

/**
 * Legacy role mappings for backward compatibility
 * Maps old role names to current role codes
 * Includes mappings for previous CLC implementation
 */
export const LEGACY_ROLE_MAP: Record<string, UserRole> = {
  'super_admin': 'admin',
  'guest': 'member',
  'union_officer': 'officer',
  'union_steward': 'steward',
  'local_president': 'president',
  'dept_steward': 'steward',
  
  // CLC Legacy Mappings (from previous implementation)
  'congress_staff': 'clc_staff',          // CLC staff in old schema
  'federation_staff': 'fed_staff',        // Federation staff in old schema
  'congress_executive': 'clc_executive',  // CLC executives (if used)
  'system_administrator': 'system_admin', // System admin variants

  // Human-readable / auth metadata variants (title-case with spaces)
  'Secretary Treasurer': 'secretary_treasurer',
  'Secretary-Treasurer': 'secretary_treasurer',
  'Vice President': 'vice_president',
  'Chief Steward': 'chief_steward',
  'National Officer': 'national_officer',
  'App Owner': 'app_owner',
  'Platform Lead': 'platform_lead',
  'System Admin': 'system_admin',
  'Support Agent': 'support_agent',
  'Data Analyst': 'data_analyst',
  'Content Manager': 'content_manager',
  'Training Coordinator': 'training_coordinator',
  'Health Safety Rep': 'health_safety_rep',
  'Bargaining Committee': 'bargaining_committee',
} as const;

/**
 * Full user profile from auth session
 */
export interface AuthUser {
  isSystemAdmin?: boolean;
  id: string;
  email: string | null;
  name: string | null;
  firstName: string | null;
  lastName: string | null;
  imageUrl: string | null;
  legacyTenantId: string | null; // Legacy tenant ID from auth user metadata (publicMetadata.tenantId / privateMetadata.tenantId)
  role: string | null;
  organizationId: string | null;
  metadata: Record<string, unknown>;
}

/**
 * User context with organization membership from database
 */
export interface UnifiedUserContext {
  userId: string;
  organizationId: string;
  roles: string[];
  permissions: string[];
  memberId?: string;
}

/**
 * Enhanced context with multi-role support and permissions (Enterprise RBAC)
 * @consolidated from enterprise-role-middleware.ts
 */
export interface EnhancedRoleContext {
  organizationId: string;
  userId: string;
  memberId: string;
  roles: MemberRoleWithDetails[]; // All active roles
  highestRoleLevel: number; // Highest role level (for quick checks)
  permissions: string[]; // Merged permissions from all roles
  hasPermission: (permission: string) => boolean; // Check function
  checkScope: (scopeType: string, scopeValue: string) => boolean; // Scope check
}

/**
 * Scope check result
 */
interface ScopeCheckResult {
  allowed: boolean;
  matchingRoles: MemberRoleWithDetails[];
  reason?: string;
}

/**
 * Permission check result
 */
interface _PermissionCheckResult {
  allowed: boolean;
  grantMethod?: 'role' | 'exception' | 'override';
  matchingRole?: MemberRoleWithDetails;
  denialReason?: string;
}

/**
 * Base context type with common authentication fields
 */
export interface BaseAuthContext {
  [key: string]: unknown;
  params?: Record<string, unknown>;
  organizationId?: string;
  userId?: string;
  memberId?: string;
}

/**
 * API route handler type
 */
type ApiRouteHandler<TContext extends Record<string, unknown> = BaseAuthContext> = (
  request: NextRequest,
  context: TContext
) => Promise<NextResponse> | NextResponse;

/**
 * Options for requireApiAuth
 */
export interface RequireApiAuthOptions {
  /** Require organization context */
  orgScoped?: boolean;
  /** Require specific roles (any match) */
  roles?: string[];
  /** Allow public (unauthenticated) access */
  allowPublic?: boolean;
}

/**
 * Options for withApiAuth wrapper
 */
export interface ApiGuardOptions {
  /** Require authentication (default: true) */
  requireAuth?: boolean;
  /** For cron routes: validate cron secret header */
  cronAuth?: boolean;
  /** V2 only: set false for authenticated profile/onboarding routes without an organization */
  requireOrg?: boolean;
  /** Minimum permission level required */
  minPermission?: string;
}

// =============================================================================
// PUBLIC & CRON ROUTES ALLOWLIST (PR #4: Single Source of Truth)
// =============================================================================
// 
// SECURITY: This is the ONLY place where public routes should be defined.
// Middleware.ts imports from here to ensure consistency.
//
// JUSTIFICATION REQUIRED: Every public route must have explicit documentation
// explaining WHY it bypasses authentication.
//
// PATTERN GUIDELINES:
// - Use exact paths (preferred): '/api/health'
// - Use path prefixes for route groups: '/api/webhooks/' (must end with /)
// - Minimize wildcards to reduce attack surface
// - Never use broad wildcards like '/api/*'
//

// =============================================================================
// PUBLIC & CRON ROUTE CONSTANTS - Re-exported from lib/public-routes.ts
// =============================================================================

/**
 * These route definitions are maintained in lib/public-routes.ts to avoid
 * pulling database imports into Edge runtime (middleware.ts).
 * 
 * We re-export here for backward compatibility with existing code that
 * imports these constants from api-auth-guard.ts.
 */
export { PUBLIC_API_ROUTES, CRON_API_ROUTES, isPublicRoute, isCronRoute } from './public-routes';
import { isPublicRoute, isCronRoute } from './public-routes';

/**
 * Verify cron secret header
 */
function verifyCronAuth(request: NextRequest): boolean {
  // Same presentation rule and precedence as withApi, the edge check and the rewards route (lib/api/cron-secret.ts): the secret is
  // accepted as x-cron-secret or as a bearer token.
  const cronSecret = presentedCronSecret(request.headers);
  const expectedSecret = expectedCronSecret();
  
  if (!expectedSecret) {
    logger.error('CRON_SECRET_KEY/CRON_SECRET not configured', undefined, { context: 'Auth' });
    return false;
  }
  
  return secretsEqual(cronSecret, expectedSecret);
}

// =============================================================================
// USER UTILITIES
// =============================================================================

/**
 * Get current authenticated user.
 *
 * Resolution order:
 *   1. PG session cookie (`nzila_session`) — email/password auth
 *   2. Entra / NextAuth (auth() + currentUser()) — SSO
 *
 * This allows both auth systems to coexist during migration.
 */
function canonicalAuthUser(context: {
  isSystemAdmin: boolean;
  userId: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  organizationId: string | null;
  role: string;
}): AuthUser {
  return {
    isSystemAdmin: context.isSystemAdmin,
    id: context.userId,
    email: context.email,
    name: [context.firstName, context.lastName].filter(Boolean).join(' ') || null,
    firstName: context.firstName,
    lastName: context.lastName,
    imageUrl: null,
    legacyTenantId: null,
    role: context.role,
    organizationId: context.organizationId,
    metadata: {},
  };
}

/**
 * The caller's active membership role in one organization, read inside that organization's own RLS context. On a bare
 * connection the membership policy matches no row, which used to turn every role into 'member'. Null when there is no
 * active membership or the lookup fails; callers then keep the least-privileged default.
 */
async function membershipRoleInOwnContext(userId: string, organizationId: string): Promise<string | null> {
  try {
    const { withRLSContext } = await import('@/lib/db/with-rls-context');
    const [membership] = await withRLSContext({ organizationId, userId }, async (tx) =>
      tx
        .select({ role: organizationMembers.role })
        .from(organizationMembers)
        .where(
          and(
            eq(organizationMembers.userId, userId),
            eq(organizationMembers.organizationId, organizationId),
            eq(organizationMembers.status, 'active'),
            isNull(organizationMembers.deletedAt),
          ),
        )
        .limit(1),
    );
    return membership?.role ?? null;
  } catch {
    return null;
  }
}

export async function getCurrentUser(): Promise<AuthUser | null> {  if (currentStateContextEnabled()) {
    const established = currentCanonicalRequest();
    if (established) return canonicalAuthUser(established.profile);
    const passwordActor = await getCanonicalPasswordActor();
    if (passwordActor && !passwordActor.organizationId)
      return canonicalAuthUser({
        ...passwordActor,
        role: passwordActor.isSystemAdmin ? 'app_owner' : 'member',
      });
    const actor = await auth();
    if (!actor.userId) return null;
    return canonicalAuthUser(await getCanonicalOrganizationContext({
      expectedActorUserId: actor.userId,
      organizationId: passwordActor?.organizationId,
    }));
  }
  // ── 1. Try PG session-based auth first ──────────────────────────────────
  try {
    const { getAuthUser } = await import('@/lib/auth/auth-service');
    const pgUser = await getAuthUser();
    if (pgUser) {
      // Resolve role from DB membership
      let role = 'member';
      const platformAdminIds = (process.env.PLATFORM_ADMIN_USER_IDS || '')
        .split(',').map(id => id.trim()).filter(Boolean);
      if (platformAdminIds.includes(pgUser.id)) {
        role = 'app_owner';
      } else if (pgUser.organizationId) {
        role = (await membershipRoleInOwnContext(pgUser.id, pgUser.organizationId)) ?? role;
      }

      return {
        id: pgUser.id,
        email: pgUser.email,
        name: [pgUser.firstName, pgUser.lastName].filter(Boolean).join(' ') || null,
        firstName: pgUser.firstName,
        lastName: pgUser.lastName,
        imageUrl: null,
        legacyTenantId: null,
        role,
        organizationId: pgUser.organizationId,
        metadata: {},
      };
    }
  } catch {
    // PG session resolution failed — fall through to Entra
  }

  // ── 2. Fall back to Entra / NextAuth ────────────────────────────────────
  try {
    const { userId, orgId } = await auth();
    
    if (!userId) {
      return null;
    }

    const user = await platformCurrentUser();
    
    if (!user) {
      return null;
    }

    const publicMetadata = user.publicMetadata || {};
    const privateMetadata = user.privateMetadata || {};
    const legacyTenantId =
      (publicMetadata.tenantId as string) || (privateMetadata.tenantId as string) || null;
    const metadataOrgId =
      (publicMetadata.organizationId as string) || (privateMetadata.organizationId as string) || null;

    // Resolve organizationId from metadata / legacy fields. Authentication
    // orgId is treated as the canonical app org UUID.
    let resolvedOrganizationId = metadataOrgId || legacyTenantId || null;
    if (orgId) {
      resolvedOrganizationId = orgId;
    }

    // Validate resolvedOrganizationId actually exists in the organizations
    // table. With Entra auth, publicMetadata.organizationId may be an AD
    // security-group GUID (not an app org UUID), which would silently filter
    // out all org-scoped data. Clear it so the fallbacks can resolve correctly.
    // This is a lookup of the claimed organization before any organization context can exist, so it runs as the system role; only
    // the existence of the row decides anything. An id that is not even a uuid (org_xxx) names no organization and is not sent to the
    // database, whose invalid-input fault would otherwise have to be swallowed here; any other failure is an authentication fault.
    if (resolvedOrganizationId) {
      const claimedOrganizationId = resolvedOrganizationId;
      const [validOrg] = UUID_PATTERN.test(claimedOrganizationId)
        ? await withSystemContext((tx) => tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, claimedOrganizationId)).limit(1))
        : [];
      if (!validOrg) {
        logger.warn('Metadata organizationId does not match any DB org — clearing for fallback', {
          resolvedOrganizationId,
          userId,
        });
        resolvedOrganizationId = null;
      }
    }

    // Cookie fallback: the client-side org picker stores the selected org UUID
    // in the "selected_organization_id" (or "selected_org_id") cookie. If the
    // session has no active org and metadata didn't provide one, honour the
    // cookie so that org-scoped API routes work correctly.
    if (!resolvedOrganizationId) {
      let cookieOrgId: string | null = null;
      try {
        const cookieStore = await cookies();
        cookieOrgId =
          cookieStore.get('selected_organization_id')?.value ||
          cookieStore.get('selected_org_id')?.value ||
          null;
      } catch {
        // cookies() can throw in non-request contexts; there is then no cookie
      }
      // Basic UUID format validation to prevent injection
      if (cookieOrgId && UUID_PATTERN.test(cookieOrgId)) {
        const selectedOrganizationId = cookieOrgId;
        // Verify the org exists in the DB, and that the person belongs to it: platform admins can access any org, others need an active membership.
        // Both are lookups by explicit id before any organization context exists, so they run as the system role.
        const platformAdminIds = (process.env.PLATFORM_ADMIN_USER_IDS || '')
          .split(',').map(id => id.trim()).filter(Boolean);
        const selected = await withSystemContext(async (tx) => {
          const [org] = await tx
            .select({ id: organizations.id })
            .from(organizations)
            .where(eq(organizations.id, selectedOrganizationId))
            .limit(1);
          if (!org) return null;
          if (platformAdminIds.includes(userId)) return org.id;
          const [membership] = await tx
            .select({ id: organizationMembers.id })
            .from(organizationMembers)
            .where(
              and(
                eq(organizationMembers.userId, userId),
                eq(organizationMembers.organizationId, selectedOrganizationId),
                eq(organizationMembers.status, 'active'),
                isNull(organizationMembers.deletedAt),
              ),
            )
            .limit(1);
          return membership ? org.id : null;
        });
        if (selected) resolvedOrganizationId = selected;
      }
    }

    // Final fallback: use getOrganizationIdForUser() which checks membership,
    // cookie (by slug), and ultimately falls back to DEFAULT_ORGANIZATION_ID.
    // This ensures org-scoped API routes always have an org context.
    if (!resolvedOrganizationId && userId) {
      try {
        const { getOrganizationIdForUser } = await import('@/lib/organization-utils');
        resolvedOrganizationId = await getOrganizationIdForUser(userId);
      } catch {
        // Ignore — non-critical fallback
      }
    }

    // Resolve role: PLATFORM_ADMIN_USER_IDS override → auth metadata → active membership → default
    let role = (publicMetadata.role as string) || (privateMetadata.role as string) || '';
    const platformAdminIds = (process.env.PLATFORM_ADMIN_USER_IDS || '')
      .split(',')
      .map(id => id.trim())
      .filter(Boolean);
    if (platformAdminIds.includes(userId)) {
      role = 'app_owner';
    } else if (!role) {
      // An identity that asserts no role (the password-session shim, a provider without role claims) used to become
      // 'member' here, which refused every steward, officer and administrator on a role-floor route (R-42). The role comes
      // from the caller's own active membership, never from anything the client sent; no membership still means member.
      role = (resolvedOrganizationId && (await membershipRoleInOwnContext(userId, resolvedOrganizationId))) || 'member';
    }

    return {
      id: userId,
      email: user.emailAddresses?.[0]?.emailAddress || null,
      name: user.fullName || `${user.firstName || ''} ${user.lastName || ''}`.trim() || null,
      firstName: user.firstName || null,
      lastName: user.lastName || null,
      imageUrl: user.imageUrl || null,
      legacyTenantId,
      role,
      organizationId: resolvedOrganizationId,
      metadata: { ...publicMetadata },
    };
  } catch (error) {
    // SECURITY FIX: Fail closed - authentication system errors should not result in anonymous access
    // Log the error for monitoring but throw to reject the request with standardized error
    logger.error('CRITICAL: Authentication system error', error instanceof Error ? error : new Error(String(error)), { context: 'Auth' });
    
    // Throw standardized error (doesn&apos;t leak system details)
    const authError = new Error('Service temporarily unavailable') as Error & {
      statusCode?: number;
      code?: string;
    };
    authError.statusCode = 503;
    authError.code = 'AUTH_SERVICE_ERROR';
    throw authError;
  }
}

/**
 * Get user from request context
 */
export async function getUserFromRequest(_request: NextRequest): Promise<AuthUser | null> {
  return getCurrentUser();
}

/**
 * Get permissions for a role
 */
function getPermissionsForRole(role: string): string[] {
  const enumRole = role as UserRole;
  if (ROLE_PERMISSIONS[enumRole]) {
    return ROLE_PERMISSIONS[enumRole] as string[];
  }
  // Fallback for unknown roles
  return [];
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

/**
 * Get unified user context with organization membership from database
 */
export async function getUserContext(): Promise<UnifiedUserContext | null> {
  if (currentStateContextEnabled()) {
    const context = await getCanonicalOrganizationContext();
    return {
      userId: context.userId,
      organizationId: context.organizationId,
      roles: [context.role],
      permissions: getPermissionsForRole(context.role),
      memberId: `auth-org:${context.organizationId}`,
    };
  }
  const authResult = await auth();
  const { userId } = authResult;

  if (!userId) {
    return null;
  }

  let membership: { id: string; organizationId: string; role: string | null } | undefined;

  try {
    const { getOrganizationIdForUser } = await import('./organization-utils');
    const resolvedOrgId = await getOrganizationIdForUser(userId);

    // The person's own memberships, looked up by their id before any organization context exists: the system role reads them.
    membership = await withSystemContext(async (tx) => {
      const own = resolvedOrgId
        ? await tx.query.organizationMembers.findFirst({
            where: (om, { eq, and, isNull }) => and(eq(om.userId, userId), eq(om.organizationId, resolvedOrgId), eq(om.status, 'active'), isNull(om.deletedAt)),
            columns: { id: true, organizationId: true, role: true },
          })
        : undefined;
      return (
        own ??
        (await tx.query.organizationMembers.findFirst({
          where: (om, { eq, and, isNull }) => and(eq(om.userId, userId), eq(om.status, 'active'), isNull(om.deletedAt)),
          columns: { id: true, organizationId: true, role: true },
        }))
      );
    });
  } catch (dbErr) {
    logger.warn('[Auth] getUserContext: DB membership lookup failed, trying fallbacks', { userId, error: String(dbErr) });
  }

  if (!membership) {
    // ─── Fallback: PLATFORM_ADMIN_USER_IDS env var ───────────────────
    const platformAdminIds = (process.env.PLATFORM_ADMIN_USER_IDS || '')
      .split(',')
      .map(id => id.trim())
      .filter(Boolean);

    if (platformAdminIds.includes(userId)) {
      logger.info('[Auth] getUserContext: user matched PLATFORM_ADMIN_USER_IDS, granting app_owner', { userId });
      return {
        userId,
        organizationId: 'platform',
        roles: ['app_owner'],
        permissions: getPermissionsForRole('app_owner'),
      };
    }

    // ─── Fallback: Auth publicMetadata ──────────────────────────────
    try {
      const authUser = await platformCurrentUser();
      const metadata = authUser?.publicMetadata as Record<string, unknown> | undefined;
      const authRole = (metadata?.role || metadata?.nzilaRole) as string | undefined;

      if (authRole) {
        const normalized = normalizeRole(authRole);
        logger.info('[Auth] getUserContext: no DB membership, using auth metadata role', { userId, authRole, normalized });
        return {
          userId,
          organizationId: 'platform',
          roles: [normalized],
          permissions: getPermissionsForRole(normalized),
        };
      }
    } catch (err) {
      logger.warn('[Auth] getUserContext: failed to read auth metadata', { userId, error: String(err) });
    }

    // ─── Fallback: Entra / generic — resolve org + role via the same
    //     path that hasMinRole() and dashboard layout use. This ensures
    //     Entra-authenticated users (whose OID won't match legacy
    //     user IDs in organization_members) still get a valid context. ──
    try {
      const { getOrganizationIdForUser } = await import('./organization-utils');
      const { getUserRole: getRole } = await import('./auth/rbac-server');
      const resolvedOrgId = await getOrganizationIdForUser(userId);
      const resolvedRole = await getRole(userId, resolvedOrgId);
      logger.info('[Auth] getUserContext: Entra/generic fallback resolved', { userId, resolvedOrgId, resolvedRole });
      return {
        userId,
        organizationId: resolvedOrgId,
        roles: [resolvedRole],
        permissions: getPermissionsForRole(resolvedRole),
      };
    } catch (err) {
      logger.warn('[Auth] getUserContext: Entra/generic fallback failed', { userId, error: String(err) });
    }

    if (
      authResult.sessionClaims?.authMethod === 'password' &&
      isUuid(authResult.orgId)
    ) {
      const normalizedRole = normalizeRole(authResult.orgRole ?? 'member');
      logger.info('[Auth] getUserContext: using password session org bootstrap context', {
        userId,
        organizationId: authResult.orgId,
        role: normalizedRole,
      });
      return {
        userId,
        organizationId: authResult.orgId,
        roles: [normalizedRole],
        permissions: getPermissionsForRole(normalizedRole),
      };
    }

    return null;
  }

  const role = membership.role || 'member';

  return {
    userId,
    organizationId: membership.organizationId,
    roles: [role],
    permissions: getPermissionsForRole(role),
    memberId: membership.id,
  };
}

/**
 * Get user context for a specific organization
 */
export async function getUserContextForOrganization(
  organizationId: string,
  userIdOverride?: string
): Promise<UnifiedUserContext | null> {
  if (currentStateContextEnabled()) {
    const context = await getCanonicalOrganizationContext({
      organizationId,
      expectedActorUserId: userIdOverride,
    });
    return {
      userId: context.userId,
      organizationId: context.organizationId,
      roles: [context.role],
      permissions: getPermissionsForRole(context.role),
      memberId: `auth-org:${context.organizationId}`,
    };
  }
  const userId = userIdOverride || (await auth()).userId;

  if (!userId) {
    return null;
  }

  // Membership tables are tenant-RLS org-scoped. Resolve under system
  // authority (filter still binds userId + organizationId in WHERE).
  return withSystemContext(async () => {
  // Only an ACTIVE membership counts: a pending, suspended or inactive row is not access.
  const membership = await db.query.organizationMembers.findFirst({
    where: (om, { eq, and, isNull }) => and(eq(om.userId, userId), eq(om.organizationId, organizationId), eq(om.status, 'active'), isNull(om.deletedAt)),
    columns: { id: true, organizationId: true, role: true },
  });

  if (!membership) {
    const [authMembership] = await db
      .select({ role: authOrganizationUsers.role })
      .from(authOrganizationUsers)
      .where(
        and(
          eq(authOrganizationUsers.userId, userId),
          eq(authOrganizationUsers.organizationId, organizationId),
          eq(authOrganizationUsers.isActive, true),
        ),
      )
      .limit(1)

    if (authMembership?.role) {
      const role = authMembership.role
      return {
        userId,
        organizationId,
        roles: [role],
        permissions: getPermissionsForRole(role),
        memberId: `auth-org:${organizationId}`,
      };
    }

    // ─── Fallback: PLATFORM_ADMIN_USER_IDS env var ───────────────────
    const platformAdminIds = (process.env.PLATFORM_ADMIN_USER_IDS || '')
      .split(',')
      .map(id => id.trim())
      .filter(Boolean);

    if (platformAdminIds.includes(userId)) {
      logger.info('[Auth] getUserContextForOrganization: platform admin bypass', { userId, organizationId });
      return {
        userId,
        organizationId,
        roles: ['app_owner'],
        permissions: getPermissionsForRole('app_owner'),
        memberId: 'platform-admin',
      };
    }

    return null;
  }

  const role = membership.role || 'member';

  return {
    userId,
    organizationId: membership.organizationId,
    roles: [role],
    permissions: getPermissionsForRole(role),
    memberId: membership.id,
  };
  });
}

// =============================================================================
// ORGANIZATION TYPE HELPERS
// =============================================================================

/**
 * Look up the organization type for a given organization ID.
 * Returns null if the organization is not found.
 */
export async function getOrgType(organizationId: string): Promise<string | null> {
  try {
    const [org] = await withSystemContext((tx) =>
      tx
        .select({ type: organizations.organizationType })
        .from(organizations)
        .where(eq(organizations.id, organizationId))
        .limit(1),
    );
    return org?.type ?? null;
  } catch {
    return null;
  }
}

/**
 * Check whether the current user belongs to a congress-type organization.
 * Requires an authenticated user context (call after requireUser).
 */
export async function isCongressOrg(organizationId: string): Promise<boolean> {
  const orgType = await getOrgType(organizationId);
  return orgType === 'congress';
}

// =============================================================================
// REQUIRE FUNCTIONS (throw on auth failure)
// =============================================================================

/**
 * Require authenticated user - throws if not authenticated
 */
export async function requireUser(): Promise<UnifiedUserContext> {
  if (currentStateContextEnabled()) {
    const user = await getUserContext();
    if (!user) throw new Error('Forbidden');
    return user;
  }
  const { userId } = await auth();

  if (!userId) {
    throw new Error('Unauthorized');
  }

  const user = await getUserContext();
  if (!user) {
    throw new Error('Forbidden');
  }

  return user;
}

/**
 * Require user with organization membership - throws if not authorized
 */
export async function requireUserForOrganization(
  organizationId: string,
  userIdOverride?: string
): Promise<UnifiedUserContext> {
  if (currentStateContextEnabled()) {
    const user = await getUserContextForOrganization(organizationId, userIdOverride);
    if (!user) throw new Error('Forbidden');
    return user;
  }
  const userId = userIdOverride || (await auth()).userId;

  if (!userId) {
    throw new Error('Unauthorized');
  }

  const user = await getUserContextForOrganization(organizationId, userId);
  if (!user) {
    throw new Error('Forbidden');
  }

  return user;
}

/**
 * Require specific role - throws if user doesn&apos;t have role
 */
export async function requireRole(role: string): Promise<UnifiedUserContext> {
  const user = await requireUser();
  if (!user.roles.includes(role) && !user.roles.includes('admin')) {
    throw new Error(`Forbidden: Requires ${role} role`);
  }
  return user;
}

/**
 * Get user role from database
 */
async function getUserRoleFromDatabase(userId: string, organizationId?: string | null): Promise<string> {
  if (currentStateContextEnabled())
    return normalizeRole((await getCanonicalOrganizationContext({
      organizationId,
      expectedActorUserId: userId,
    })).role);
  // Membership tables are tenant-RLS org-scoped and this runs before any organization context exists: resolve under system authority
  // (every lookup still binds the person's own userId, and organizationId where one is named).
  return withSystemContext(async (tx) => {
  if (organizationId) {
    const [authMembershipByOrg] = await tx
      .select({ role: authOrganizationUsers.role })
      .from(authOrganizationUsers)
      .where(
        and(
          eq(authOrganizationUsers.userId, userId),
          eq(authOrganizationUsers.organizationId, organizationId),
          eq(authOrganizationUsers.isActive, true),
        ),
      )
      .limit(1)

    if (authMembershipByOrg?.role) {
      return authMembershipByOrg.role
    }

    const membershipByOrg = await tx.query.organizationMembers.findFirst({
      where: (om, { eq, and, isNull }) => and(eq(om.userId, userId), eq(om.organizationId, organizationId), eq(om.status, 'active'), isNull(om.deletedAt)),
      columns: { role: true },
    });

    if (membershipByOrg?.role) {
      return membershipByOrg.role
    }
  }

  const [authMembership] = await tx
    .select({ role: authOrganizationUsers.role })
    .from(authOrganizationUsers)
    .where(
      and(
        eq(authOrganizationUsers.userId, userId),
        eq(authOrganizationUsers.isActive, true),
      ),
    )
    .limit(1)

  if (authMembership?.role) {
    return authMembership.role
  }

  const membership = await tx.query.organizationMembers.findFirst({
    where: (om, { eq, and, isNull }) => and(eq(om.userId, userId), eq(om.status, 'active'), isNull(om.deletedAt)),
    columns: { role: true },
  });

  return membership?.role || 'member';
  });
}

/**
 * Check if user is a system administrator
 */
export async function isSystemAdmin(userIdOverride?: string): Promise<boolean> {
  if (currentStateContextEnabled())
    return (await getCanonicalOrganizationContext({ expectedActorUserId: userIdOverride })).isSystemAdmin;
  try {
    const userId = userIdOverride || (await auth()).userId;
    if (!userId) {
      return false;
    }

    const [user] = await withSystemContext((tx) =>
      tx
        .select({ isSystemAdmin: users.isSystemAdmin })
        .from(users)
        .where(eq(users.userId, userId))
        .limit(1),
    );

    return user?.isSystemAdmin ?? false;
  } catch (error) {
    logger.error('[Auth] Error checking system admin status', error instanceof Error ? error : new Error(String(error)), { userId: userIdOverride });
    return false;
  }
}

/**
 * Require system admin - throws if not system admin
 */
export async function requireSystemAdmin(): Promise<void> {
  const isAdmin = await isSystemAdmin();
  
  if (!isAdmin) {
    throw new Error('System administrator privileges required');
  }
}

/**
 * Require API authentication with options
 */
export async function requireApiAuth(options: RequireApiAuthOptions = {}) {
  if (currentStateContextEnabled()) {
    let user: AuthUser | null;
    try {
      user = await getCurrentUser();
    } catch (error) {
      if (!(error instanceof AuthOrgBindingError)) throw error;
      logger.warn('[Auth] Canonical API authority denied', { code: error.code });
      const authenticationDenied = [
        'UNAUTHENTICATED',
        'ACTOR_MISMATCH',
        'SESSION_AUTHORITY_REQUIRED',
      ].includes(error.code);
      throw new Error(
        authenticationDenied
          ? 'Unauthorized: Canonical authentication required'
          : 'Forbidden: Canonical organization authority required',
        { cause: error }
      );
    }
    if (!user) {
      if (options.allowPublic) return { userId: null, organizationId: null, role: null };
      logger.warn('[Auth] Canonical API authentication required');
      throw new Error('Unauthorized: Authentication required');
    }
    if ((options.orgScoped || options.roles?.length) && !user.organizationId) {
      logger.warn('[Auth] Canonical API organization required', { userId: user.id });
      throw new Error('Forbidden: Organization context unavailable');
    }
    if (options.roles?.length && (!user.role || !options.roles.includes(user.role))) {
      logger.warn('[Auth] Canonical API role denied', { userId: user.id, role: user.role });
      throw new Error(`Forbidden: Requires one of roles: ${options.roles.join(', ')}`);
    }
    return {
      userId: user.id,
      organizationId: options.orgScoped ? user.organizationId : null,
      role: options.roles?.length ? user.role : null,
    };
  }
  const { userId } = await auth();
  
  if (!userId && !options.allowPublic) {
    throw new Error('Unauthorized: Authentication required');
  }

  let organizationId: string | null = null;
  if (options.orgScoped && userId) {
    try {
      organizationId = await getOrganizationIdForUser(userId);
    } catch (error) {
      logger.warn('[Auth] Failed to resolve organization context in requireApiAuth', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw new Error('Forbidden: Organization context unavailable');
    }
  }
  
  const context = {
    userId: userId || null,
    organizationId,
    role: null as string | null,
  };
  
  // If roles are specified, verify user has one of them
  if (options.roles && options.roles.length > 0 && userId) {
    const userRole = await getUserRoleFromDatabase(userId, organizationId);
    
    if (!options.roles.includes(userRole)) {
      throw new Error(`Forbidden: Requires one of roles: ${options.roles.join(', ')}`);
    }
    
    context.role = userRole;
  }
  
  return context;
}

// =============================================================================
// ROLE UTILITIES
// =============================================================================

export async function isPlatformAdminUser(userId: string): Promise<boolean> {
  if (currentStateContextEnabled()) {
    try {
      const user = await getCurrentUser();
      return user?.id === userId && user.isSystemAdmin === true;
    } catch (error) {
      if (!(error instanceof AuthOrgBindingError)) throw error;
      logger.warn('[Auth] Canonical platform authority denied', { code: error.code });
      return false;
    }
  }
  return (process.env.PLATFORM_ADMIN_USER_IDS ?? '')
    .split(',').map(id => id.trim()).filter(Boolean).includes(userId);
}

/**
 * Normalize role string to aligned database enum value
 */
export function normalizeRole(role: string): UserRole {
  if (role in LEGACY_ROLE_MAP) {
    return LEGACY_ROLE_MAP[role as keyof typeof LEGACY_ROLE_MAP];
  }
  
  if (role in ROLE_HIERARCHY) {
    return role as UserRole;
  }
  
  // Generic normalization: lowercase + replace spaces/hyphens with underscores
  const normalized = role.toLowerCase().replace(/[\s-]+/g, '_');
  if (normalized in ROLE_HIERARCHY) {
    return normalized as UserRole;
  }
  
  return 'member';
}

/**
 * Check if user has specific role (uses hierarchy)
 */
export async function hasRole(requiredRole: string): Promise<boolean> {
  const user = await getCurrentUser();
  if (!user) return false;

  // Platform admins (PLATFORM_ADMIN_USER_IDS) have all roles
  const platformAdminIds = (process.env.PLATFORM_ADMIN_USER_IDS || '')
    .split(',')
    .map(id => id.trim())
    .filter(Boolean);
  if (!currentStateContextEnabled() && platformAdminIds.includes(user.id)) {
    return true;
  }
  
  const normalizedUserRole = normalizeRole(user.role || 'member');
  const normalizedRequiredRole = normalizeRole(requiredRole);
  
  const userRoleLevel = ROLE_HIERARCHY[normalizedUserRole] || 0;
  const requiredRoleLevel = ROLE_HIERARCHY[normalizedRequiredRole] || 0;
  
  return userRoleLevel >= requiredRoleLevel;
}

/**
 * Check if user has role in specific organization
 */
export async function hasRoleInOrganization(
  organizationId: string,
  requiredRole: string,
  expectedUserId?: string,
): Promise<boolean> {
  try {
    if (currentStateContextEnabled()) {
      const context = await getCanonicalOrganizationContext({
        organizationId,
        ...(expectedUserId ? { expectedActorUserId: expectedUserId } : {}),
      });
      // The canonical binder rejects a different auth() principal. This comparison
      // also fails closed if a context is returned for someone else.
      if (expectedUserId && context.userId !== expectedUserId) return false;
      return ROLE_HIERARCHY[normalizeRole(context.role)] >= ROLE_HIERARCHY[normalizeRole(requiredRole)];
    }
    const actorUserId = expectedUserId ?? (await getCurrentUser())?.id;
    if (!actorUserId) return false;
    
    const membership = await withSystemContext((tx) =>
      tx.query.organizationMembers.findFirst({
        where: (om, { eq, and }) => and(
          eq(om.userId, actorUserId),
          eq(om.organizationId, organizationId),
          eq(om.status, 'active'),
          isNull(om.deletedAt)
        ),
        columns: { role: true },
      }),
    );
    
    if (!membership) return false;
    
    const normalizedUserRole = normalizeRole(membership.role);
    const normalizedRequiredRole = normalizeRole(requiredRole);
    
    const userRoleLevel = ROLE_HIERARCHY[normalizedUserRole] || 0;
    const requiredRoleLevel = ROLE_HIERARCHY[normalizedRequiredRole] || 0;
    
    return userRoleLevel >= requiredRoleLevel;
  } catch (error) {
    logger.error('[Auth] Error checking organization role', error instanceof Error ? error : new Error(String(error)), { organizationId });
    return false;
  }
}

/**
 * Get user's role in organization
 * Accepts either organization UUID or legacy tenant UUID
 * Returns the role or null if user is not a member
 * 
 * @param userId - User ID to check
 * @param organizationId - Organization ID (UUID or slug)
 * @returns User's role or null
 */
export async function getUserRole(
  userId: string,
  organizationId: string
): Promise<UserRole | null> {
  if (currentStateContextEnabled())
    return normalizeRole((await getCanonicalOrganizationContext({
      organizationId,
      expectedActorUserId: userId,
    })).role);
  // With the auth provider, org IDs are UUIDs directly — no legacy tenants table needed.
  // Delegate to hasRoleInOrganization which queries organizationMembers correctly.
  try {
    const membership = await withSystemContext((tx) =>
      tx.query.organizationMembers.findFirst({
        where: (om, { eq, and }) => and(
          eq(om.userId, userId),
          eq(om.organizationId, organizationId),
          eq(om.status, 'active'),
          isNull(om.deletedAt)
        ),
        columns: { role: true },
      }),
    );

    return (membership?.role as UserRole) || null;
  } catch (error) {
    logger.error('Failed to fetch user role', error instanceof Error ? error : new Error(String(error)), {
      userId,
      organizationId,
    });
    return null;
  }
}

/**
 * Check if user meets minimum role in hierarchy.
 * Uses the canonical getUserRole() from rbac-server — the same resolution the
 * dashboard root uses via /api/auth/user-role:
 *   PLATFORM_ADMIN_USER_IDS → organization_users → organization_members → auth metadata
 */
export async function hasMinRole(minRole: string): Promise<boolean> {
  if (currentStateContextEnabled()) return hasRole(minRole);
  try {
    const { userId } = await auth();
    if (!userId) return false;

    const { getUserRole: getRole } = await import('./auth/rbac-server');
    const { getRoleLevel } = await import('./auth/roles');
    const { getOrganizationIdForUser } = await import('./organization-utils');

    // auth().orgId is an Entra AD security-group GUID (not the app-level
    // organization UUID), so it must NEVER be used for role resolution.
    // Always resolve via the same path the dashboard layout uses.
    const resolvedOrgId = await getOrganizationIdForUser(userId);

    const resolvedRole = await getRole(userId, resolvedOrgId);
    const userLevel = getRoleLevel(resolvedRole as Parameters<typeof getRoleLevel>[0]);
    const minLevel = getRoleLevel(minRole as Parameters<typeof getRoleLevel>[0]);

    return userLevel >= minLevel;
  } catch {
    return false;
  }
}

// =============================================================================
// API GUARD WRAPPER
// =============================================================================

/**
 * API Authentication Guard Wrapper with optional role requirement
 * 
 * Usage:
 * ```ts
 * import { withRoleAuth } from '@/lib/api-auth-guard';
 * 
 * // Require specific role:
 * export const POST = withRoleAuth('admin', async (request, context) => {
 *   // Your handler logic
 *   return NextResponse.json({ data });
 * });
 * 
 * // Require minimum role (uses hierarchy):
 * export const POST = withMinRole('officer', async (request, context) => {
 *   // Your handler logic
 *   return NextResponse.json({ data });
 * });
 * ```
 *
 * @deprecated Use `withApi({ auth: { minRole: 'role' } })` from `@/lib/api/framework` instead.
 */
export function withRoleAuth<TContext extends Record<string, unknown> = BaseAuthContext>(
  requiredRole: string,
  handler: ApiRouteHandler<TContext>
): ApiRouteHandler<TContext> {
  // Policy classification at wrapper-call time (module load) — zero per-request overhead.
  // Admin/officer routes receive automatic audit evidence; member routes do not.
  const _isAdminRole = requiredRole === 'admin' || requiredRole === 'system_admin' || requiredRole === 'app_owner';
  const _isOfficerRole = requiredRole === 'officer' || requiredRole === 'chief_steward' || requiredRole === 'secretary_treasurer';
  const _deprecatedAutoAudit = _isAdminRole || _isOfficerRole;
  const _deprecatedAuditEventType = _isAdminRole ? AuditEventType.ADMIN_CONFIG_CHANGED : AuditEventType.DATA_ACCESS;
  const _deprecatedAuditSeverity = _isAdminRole ? AuditSeverity.HIGH : _isOfficerRole ? AuditSeverity.MEDIUM : AuditSeverity.LOW;

  return withApiAuth(async (request: NextRequest, context: TContext) => {
    let user: AuthUser | null = null;
    try {
      user = await getCurrentUser();
    } catch (_error) {
      if (currentStateContextEnabled()) throw _error;
      return NextResponse.json(
        { error: 'Unauthorized: Authentication required' },
        { status: 401 }
      );
    }
    if (!user) {
      return NextResponse.json(
        { error: 'Unauthorized: Authentication required' },
        { status: 401 }
      );
    }

    // Populate context with auth info so route handlers can access it
    const authCtx = context as unknown as BaseAuthContext;
    authCtx.userId = user.id;

    // Resolve organization consistently via getOrganizationIdForUser to avoid
    // Entra security-group GUIDs leaking into route context.
    try {
      const { getOrganizationIdForUser } = await import('./organization-utils');
      authCtx.organizationId = await getOrganizationIdForUser(user.id);
    } catch (error) {
      if (currentStateContextEnabled()) throw error;
      authCtx.organizationId = user.organizationId ?? undefined;
    }

    const hasAccess = await hasRole(requiredRole);
    if (!hasAccess) {
      return NextResponse.json(
        { error: `Forbidden: Requires ${requiredRole} role` },
        { status: 403 }
      );
    }

    const response = await handler(request, context);

    // Governance audit for admin/officer-tier deprecated routes. Canonical V2 awaits it inside
    // the active tenant transaction (a detached write would outlive that transaction and its
    // failure must roll the protected operation back); legacy mode stays fire-and-forget.
    if (_deprecatedAutoAudit) {
      const _traceId = Math.random().toString(36).slice(2, 10);
      const _emission = auditLog({
        eventType: _deprecatedAuditEventType,
        severity: _deprecatedAuditSeverity,
        userId: (context as unknown as BaseAuthContext).userId ?? 'unknown',
        organizationId: (context as unknown as BaseAuthContext).organizationId ?? undefined,
        resource: new URL(request.url).pathname,
        action: request.method.toLowerCase(),
        outcome: 'success',
        details: { traceId: _traceId, automated: true, source: 'deprecated-wrapper' },
      });
      if (currentStateContextEnabled()) await _emission;
      else
        void _emission.catch((err: unknown) => {
          logger.error('[deprecated-wrapper] Audit emission failed', { error: (err as Error).message });
        });
    }

    return response;
  });
}

/**
 * API Guard Wrapper with minimum role hierarchy requirement
 * 
 * Hierarchy: admin > officer > steward > member
 * A user with 'officer' role can access routes requiring 'steward' or 'member'
 *
 * @deprecated Use `withApi({ auth: { minRole: 'role' } })` from `@/lib/api/framework` instead.
 */
export function withMinRole<TContext extends Record<string, unknown> = BaseAuthContext>(
  minRole: string,
  handler: ApiRouteHandler<TContext>
): ApiRouteHandler<TContext> {
  // Policy classification at wrapper-call time (module load) — zero per-request overhead.
  const _isAdminMinRole = minRole === 'admin' || minRole === 'system_admin' || minRole === 'app_owner';
  const _isOfficerMinRole = minRole === 'officer' || minRole === 'chief_steward' || minRole === 'secretary_treasurer';
  const _deprecatedAutoAudit = _isAdminMinRole || _isOfficerMinRole;
  const _deprecatedAuditEventType = _isAdminMinRole ? AuditEventType.ADMIN_CONFIG_CHANGED : AuditEventType.DATA_ACCESS;
  const _deprecatedAuditSeverity = _isAdminMinRole ? AuditSeverity.HIGH : _isOfficerMinRole ? AuditSeverity.MEDIUM : AuditSeverity.LOW;

  return withApiAuth(async (request: NextRequest, context: TContext) => {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json(
        { error: 'Unauthorized: Authentication required' },
        { status: 401 }
      );
    }

    // Populate context with auth info so route handlers can access it
    const authCtx = context as unknown as BaseAuthContext;
    authCtx.userId = user.id;

    // Resolve organization consistently via getOrganizationIdForUser — the
    // same path hasMinRole() uses.  getCurrentUser().organizationId can be an
    // Entra security-group GUID that does not map to a DB organization row,
    // which causes downstream entitlement / billing lookups to fail with 500.
    try {
      const { getOrganizationIdForUser } = await import('./organization-utils');
      authCtx.organizationId = await getOrganizationIdForUser(user.id);
    } catch (error) {
      if (currentStateContextEnabled()) throw error;
      authCtx.organizationId = user.organizationId ?? undefined;
    }

    const hasAccess = await hasMinRole(minRole);
    if (!hasAccess) {
      return NextResponse.json(
        { error: `Forbidden: Requires minimum ${minRole} role` },
        { status: 403 }
      );
    }

    const response = await handler(request, context);

    // Governance audit for admin/officer-tier deprecated routes (V2: awaited inside the tenant
    // transaction; legacy: fire-and-forget).
    if (_deprecatedAutoAudit) {
      const _traceId = Math.random().toString(36).slice(2, 10);
      const _emission = auditLog({
        eventType: _deprecatedAuditEventType,
        severity: _deprecatedAuditSeverity,
        userId: authCtx.userId ?? 'unknown',
        organizationId: authCtx.organizationId ?? undefined,
        resource: new URL(request.url).pathname,
        action: request.method.toLowerCase(),
        outcome: 'success',
        details: { traceId: _traceId, automated: true, source: 'deprecated-wrapper' },
      });
      if (currentStateContextEnabled()) await _emission;
      else
        void _emission.catch((err: unknown) => {
          logger.error('[deprecated-wrapper] Audit emission failed', { error: (err as Error).message });
        });
    }

    return response;
  });
}

/**
 * API Guard Wrapper for admin-only routes
 *
 * @deprecated Use `withApi({ auth: { minRole: 'admin' } })` from `@/lib/api/framework` instead.
 */
export function withAdminAuth<TContext extends Record<string, unknown> = BaseAuthContext>(
  handler: ApiRouteHandler<TContext>
): ApiRouteHandler<TContext> {
  return withRoleAuth('admin', handler);
}

/**
 * API Guard Wrapper for system admin routes
 */
export function withSystemAdminAuth<TContext extends Record<string, unknown> = BaseAuthContext>(
  handler: ApiRouteHandler<TContext>
): ApiRouteHandler<TContext> {
  return withApiAuth(async (request: NextRequest, context: TContext) => {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json(
        { error: 'Unauthorized: Authentication required' },
        { status: 401 }
      );
    }

    // Populate context with auth info so route handlers can access it
    const authCtx = context as unknown as BaseAuthContext;
    authCtx.userId = user.id;

    // Resolve organization consistently via getOrganizationIdForUser to avoid
    // Entra security-group GUIDs leaking into route context.
    try {
      const { getOrganizationIdForUser } = await import('./organization-utils');
      authCtx.organizationId = await getOrganizationIdForUser(user.id);
    } catch (error) {
      if (currentStateContextEnabled()) throw error;
      authCtx.organizationId = user.organizationId ?? undefined;
    }

    const isAdmin = await isSystemAdmin(user.id);
    if (!isAdmin) {
      return NextResponse.json(
        { error: 'Forbidden: System administrator privileges required' },
        { status: 403 }
      );
    }

    return handler(request, context);
  });
}

// =============================================================================
// ENTERPRISE RBAC WRAPPERS (Consolidated from enterprise-role-middleware)
// =============================================================================

/**
 * Enhanced role-based authentication with multi-role support
 * 
 * @consolidated from enterprise-role-middleware.ts
 * 
 * @param minRoleLevel - Minimum role level required (e.g., 50 for steward)
 * @param handler - Request handler receiving enhanced context
 * @param options - Additional options (scope checking, audit config)
 * 
 * @example
 * ```typescript
 * // Require any active role at level 50+
 * export const GET = withEnhancedRoleAuth(50, async (request, context) => {
 *   const { roles, permissions, hasPermission, checkScope } = context;
 *   // Your handler logic with multi-role support
 * });
 * ```
 */
export function withEnhancedRoleAuth<T = unknown>(
  minRoleLevel: number,
  handler: (request: NextRequest, context: EnhancedRoleContext) => Promise<NextResponse<T>>,
  options: {
    scopeType?: string;
    scopeValue?: string;
    allowGlobalScope?: boolean;
    auditAction?: string;
    isSensitive?: boolean;
  } = {}
) {
  return withApiAuth(async (request: NextRequest, _baseContext: BaseAuthContext) => {
    const startTime = Date.now();
    const authResult = await auth();
    const userId = authResult?.userId;

    if (!userId) {
      return NextResponse.json(
        { error: 'Unauthorized: Authentication required' },
        { status: 401 }
      );
    }

    try {
      // Get member from context
      const userContext = await getUserContext();
      const organizationId = userContext?.organizationId;
      const memberId = userContext?.memberId;

      if (!memberId || !organizationId) {
        await logAuditDenial(
          { organizationId: organizationId || '', userId, memberId: '' },
          options.auditAction || 'access_resource',
          'member',
          'No member ID in context',
          Date.now() - startTime,
          options.isSensitive
        );
        return NextResponse.json(
          { error: 'Member not found. Ensure you are properly authenticated.' },
          { status: 403 }
        );
      }

      // Load member's roles and permissions
      const roles = await getMemberRoles(memberId, organizationId);
      const highestRoleLevel = await getMemberHighestRoleLevel(memberId, organizationId);
      const permissions = await getMemberEffectivePermissions(memberId, organizationId);

      // Check minimum role level
      if (highestRoleLevel < minRoleLevel) {
        await logAuditDenial(
          { organizationId, userId, memberId },
          options.auditAction || 'access_resource',
          'permission',
          `Insufficient role level: ${highestRoleLevel} < ${minRoleLevel}`,
          Date.now() - startTime,
          options.isSensitive
        );
        return NextResponse.json(
          { error: 'Insufficient permissions. Higher role required.' },
          { status: 403 }
        );
      }

      // Check scope if required
      if (options.scopeType) {
        const scopeCheck = checkMemberScope(
          roles,
          options.scopeType,
          options.scopeValue,
          options.allowGlobalScope !== false
        );

        if (!scopeCheck.allowed) {
          await logAuditDenial(
            { organizationId, userId, memberId },
            options.auditAction || 'access_resource',
            'scope',
            scopeCheck.reason || 'Scope mismatch',
            Date.now() - startTime,
            options.isSensitive
          );
          return NextResponse.json(
            { error: 'Access denied. Your role does not cover this scope.' },
            { status: 403 }
          );
        }
      }

      // Build enhanced context
      const enhancedContext: EnhancedRoleContext = {
        organizationId,
        userId,
        memberId,
        roles,
        highestRoleLevel,
        permissions,
        hasPermission: (permission: string) => {
          return permissions.includes(permission) || permissions.includes('*');
        },
        checkScope: (scopeType: string, scopeValue: string) => {
          return checkMemberScope(roles, scopeType, scopeValue, true).allowed;
        },
      };

      // Log successful access
      await logPermissionCheck({
        actorId: memberId,
        actorRole: roles[0]?.roleName,
        action: options.auditAction || 'access_resource',
        resourceType: 'api_endpoint',
        organizationId: organizationId,
        granted: true,
        grantMethod: 'role',
        executionTimeMs: Date.now() - startTime,
        isSensitive: options.isSensitive,
      });

      // Call handler with enhanced context
      return await handler(request, enhancedContext);
    } catch (error) {
      logger.error('Enhanced RBAC middleware error', { error });
      return NextResponse.json(
        { error: 'Authorization failed. Please try again.' },
        { status: 500 }
      );
    }
  });
}

/**
 * Permission-based authentication (fine-grained control)
 * 
 * @consolidated from enterprise-role-middleware.ts
 * 
 * @param requiredPermission - Permission string (e.g., "create_claim", "approve_settlement")
 * @param handler - Request handler
 * @param options - Additional options
 * 
 * @example
 * ```typescript
 * // Require specific permission
 * export const POST = withPermission('create_claim', async (request, context) => {
 *   // Handler logic - user has verified permission
 * });
 * ```
 */
export function withPermission<T = unknown>(
  requiredPermission: string,
  handler: (request: NextRequest, context: EnhancedRoleContext) => Promise<NextResponse<T>>,
  options: {
    resourceType?: string;
    resourceId?: string;
    auditAction?: string;
    isSensitive?: boolean;
    allowExceptions?: boolean;
  } = {}
) {
  return withApiAuth(async (request: NextRequest, _baseContext: BaseAuthContext) => {
    const startTime = Date.now();
    const authResult = await auth();
    const userId = authResult?.userId;

    if (!userId) {
      return NextResponse.json(
        { error: 'Unauthorized: Authentication required' },
        { status: 401 }
      );
    }

    try {
      const userContext = await getUserContext();
      const organizationId = userContext?.organizationId;
      const memberId = userContext?.memberId;

      if (!memberId || !organizationId) {
        await logAuditDenial(
          { organizationId: organizationId || '', userId, memberId: '' },
          options.auditAction || requiredPermission,
          options.resourceType || 'resource',
          'No member ID in context',
          Date.now() - startTime,
          options.isSensitive
        );
        return NextResponse.json({ error: 'Member not found.' }, { status: 403 });
      }

      // Load member data
      const roles = await getMemberRoles(memberId, organizationId);
      const highestRoleLevel = await getMemberHighestRoleLevel(memberId, organizationId);
      const permissions = await getMemberEffectivePermissions(memberId, organizationId);

      // Check permission
      const hasPermissionAccess =
        permissions.includes(requiredPermission) || permissions.includes('*');

      if (!hasPermissionAccess) {
        await logAuditDenial(
          { organizationId, userId, memberId },
          options.auditAction || requiredPermission,
          options.resourceType || 'resource',
          `Permission denied: ${requiredPermission}`,
          Date.now() - startTime,
          options.isSensitive
        );
        return NextResponse.json(
          { error: `Permission denied: ${requiredPermission}` },
          { status: 403 }
        );
      }

      // Build enhanced context
      const enhancedContext: EnhancedRoleContext = {
        organizationId,
        userId,
        memberId,
        roles,
        highestRoleLevel,
        permissions,
        hasPermission: (permission: string) => {
          return permissions.includes(permission) || permissions.includes('*');
        },
        checkScope: (scopeType: string, scopeValue: string) => {
          return checkMemberScope(roles, scopeType, scopeValue, true).allowed;
        },
      };

      // Log successful access
      await logPermissionCheck({
        actorId: memberId,
        actorRole: roles[0]?.roleName,
        action: options.auditAction || requiredPermission,
        resourceType: options.resourceType || 'resource',
        resourceId: options.resourceId,
        organizationId: organizationId,
        requiredPermission,
        granted: true,
        grantMethod: 'role',
        executionTimeMs: Date.now() - startTime,
        isSensitive: options.isSensitive,
      });

      // Call handler
      return await handler(request, enhancedContext);
    } catch (error) {
      logger.error('Permission middleware error', { error });
      return NextResponse.json({ error: 'Authorization failed.' }, { status: 500 });
    }
  });
}

/**
 * Scoped role authentication (e.g., department steward accessing department resources)
 * 
 * @consolidated from enterprise-role-middleware.ts
 * 
 * @param roleCode - Required role code (e.g., "dept_steward")
 * @param scopeType - Required scope type (e.g., "department")
 * @param handler - Request handler
 * 
 * @example
 * ```typescript
 * // Require department steward role with department scope
 * export const PATCH = withScopedRoleAuth('dept_steward', 'department', async (request, context) => {
 *   // Handler logic - user has role with proper scope
 * });
 * ```
 */
export function withScopedRoleAuth<T = unknown>(
  roleCode: string,
  scopeType: string,
  handler: (request: NextRequest, context: EnhancedRoleContext) => Promise<NextResponse<T>>,
  options: {
    scopeValue?: string;
    allowGlobalScope?: boolean;
    auditAction?: string;
    isSensitive?: boolean;
  } = {}
) {
  return withApiAuth(async (request: NextRequest, _baseContext: BaseAuthContext) => {
    const startTime = Date.now();
    const authResult = await auth();
    const userId = authResult?.userId;

    if (!userId) {
      return NextResponse.json(
        { error: 'Unauthorized: Authentication required' },
        { status: 401 }
      );
    }

    try {
      const userContext = await getUserContext();
      const organizationId = userContext?.organizationId;
      const memberId = userContext?.memberId;

      if (!memberId || !organizationId) {
        await logAuditDenial(
          { organizationId: organizationId || '', userId, memberId: '' },
          options.auditAction || `scoped_${roleCode}`,
          'role',
          'No member ID',
          Date.now() - startTime,
          options.isSensitive
        );
        return NextResponse.json({ error: 'Member not found.' }, { status: 403 });
      }

      // Load member roles
      const roles = await getMemberRoles(memberId, organizationId);
      const highestRoleLevel = await getMemberHighestRoleLevel(memberId, organizationId);
      const permissions = await getMemberEffectivePermissions(memberId, organizationId);

      // Find matching role with scope
      const matchingRoles = roles.filter((r) => {
        if (r.roleCode !== roleCode) return false;

        // Check scope
        if (options.allowGlobalScope && r.scopeType === 'global') return true;
        if (r.scopeType !== scopeType) return false;
        if (options.scopeValue && r.scopeValue !== options.scopeValue) return false;

        return true;
      });

      if (matchingRoles.length === 0) {
        await logAuditDenial(
          { organizationId, userId, memberId },
          options.auditAction || `scoped_${roleCode}`,
          'role',
          `No matching role: ${roleCode} with scope ${scopeType}`,
          Date.now() - startTime,
          options.isSensitive
        );
        return NextResponse.json(
          { error: `Required role with scope not found: ${roleCode} (${scopeType})` },
          { status: 403 }
        );
      }

      // Build context
      const enhancedContext: EnhancedRoleContext = {
        organizationId,
        userId,
        memberId,
        roles,
        highestRoleLevel,
        permissions,
        hasPermission: (permission: string) => {
          return permissions.includes(permission) || permissions.includes('*');
        },
        checkScope: (checkScopeType: string, checkScopeValue: string) => {
          return checkMemberScope(roles, checkScopeType, checkScopeValue, true).allowed;
        },
      };

      // Log success
      await logPermissionCheck({
        actorId: memberId,
        actorRole: matchingRoles[0].roleName,
        action: options.auditAction || `scoped_${roleCode}`,
        resourceType: 'scoped_resource',
        organizationId: organizationId,
        granted: true,
        grantMethod: 'role',
        executionTimeMs: Date.now() - startTime,
        isSensitive: options.isSensitive,
      });

      return await handler(request, enhancedContext);
    } catch (error) {
      logger.error('Scoped role middleware error', { error });
      return NextResponse.json({ error: 'Authorization failed.' }, { status: 500 });
    }
  });
}

/**
 * API Authentication Guard Wrapper
 * 
 * Usage:
 * ```ts
 * import { withApiAuth } from '@/lib/api-auth-guard';
 * 
 * export const GET = withApiAuth(async (request, context) => {
 *   // Your handler logic
 *   return NextResponse.json({ data });
 * });
 * 
 * // For cron routes:
 * export const POST = withApiAuth(async (request, context) => {
 *   // Your handler logic
 * }, { cronAuth: true });
 * 
 * // For public routes:
 * export const GET = withApiAuth(async (request, context) => {
 *   // Your handler logic
 * }, { requireAuth: false });
 * ```
 *
 * @deprecated Use `withApi({})` from `@/lib/api/framework` instead.
 */
export function withApiAuth<TContext extends Record<string, unknown> = BaseAuthContext>(
  handler: ApiRouteHandler<TContext>,
  options: ApiGuardOptions = {}
): ApiRouteHandler<TContext> {
  return async (request: NextRequest, routeContext: TContext) => {
    let context = routeContext;
    // Next 16 passes route params as a Promise; legacy handlers read them synchronously.
    // Awaiting a plain object is a no-op, so handlers that already await params keep working.
    const pendingParams = (context as { params?: PromiseLike<unknown> } | undefined)?.params;
    if (pendingParams && typeof pendingParams.then === 'function') {
      context = { ...context, params: await pendingParams } as TContext;
    }
    const pathname = request.nextUrl.pathname;
    
    const isPublic = isPublicRoute(pathname);
    const isCron = isCronRoute(pathname);
    
    const requireAuth = options.requireAuth !== false && !isPublic;
    const requireCronAuth = options.cronAuth || isCron;
    
    // Cron authentication
    if (requireCronAuth) {
      if (!verifyCronAuth(request)) {
        return NextResponse.json(
          { error: 'Unauthorized: Invalid cron secret' },
          { status: 401 }
        );
      }
      return handler(request, context);
    }
    
    if (requireAuth && currentStateContextEnabled()) {
      const { withApi } = await import('./api/with-api');
      return withApi(
        { requireOrg: options.requireOrg },
        async ({ user, organizationId }) => handler(
          request,
          Object.assign({}, context, { userId: user?.id, organizationId })
        )
      )(request);
    }

    // User authentication
    if (requireAuth) {
      try {
        const { userId } = await auth();
        
        if (!userId) {
          return NextResponse.json(
            { error: 'Unauthorized: Authentication required' },
            { status: 401 }
          );
        }
      } catch (error) {
        logger.error('[Auth] Guard check failed', { error });
        return NextResponse.json(
          { error: 'Authentication error' },
          { status: 401 }
        );
      }
    }
    
    return handler(request, context);
  };
}

// =============================================================================
// ENTERPRISE RBAC HELPER FUNCTIONS (Consolidated from enterprise-role-middleware)
// =============================================================================

/**
 * Check if member has required scope for their roles
 * @consolidated from enterprise-role-middleware.ts
 */
function checkMemberScope(
  roles: MemberRoleWithDetails[],
  requiredScopeType: string,
  requiredScopeValue?: string,
  allowGlobalScope: boolean = true
): ScopeCheckResult {
  const matchingRoles = roles.filter((role) => {
    // Global scope bypasses all checks
    if (allowGlobalScope && role.scopeType === 'global') {
      return true;
    }

    // Check scope type matches
    if (role.scopeType !== requiredScopeType) {
      return false;
    }

    // Check scope value if specified
    if (requiredScopeValue && role.scopeValue !== requiredScopeValue) {
      return false;
    }

    return true;
  });

  if (matchingRoles.length === 0) {
    return {
      allowed: false,
      matchingRoles: [],
      reason: `No role with scope: ${requiredScopeType}${
        requiredScopeValue ? `=${requiredScopeValue}` : ''
      }`,
    };
  }

  return {
    allowed: true,
    matchingRoles,
  };
}

/**
 * Log denied access attempt
 * @consolidated from enterprise-role-middleware.ts
 */
async function logAuditDenial(
  context: unknown,
  action: string,
  resourceType: string,
  reason: string,
  executionTimeMs: number,
  isSensitive?: boolean
): Promise<void> {
  const ctx = context as Record<string, unknown>;
  await logPermissionCheck({
    actorId: (ctx.memberId as string) || (ctx.userId as string) || 'unknown',
    action,
    resourceType,
    organizationId: ctx.organizationId as string,
    granted: false,
    denialReason: reason,
    executionTimeMs,
    isSensitive: isSensitive || false,
  });
}

/**
 * Assert that user has specific permission (throw if not)
 * Use inside handler functions to perform runtime permission checks
 * 
 * @consolidated from enterprise-role-middleware.ts
 * 
 * @example
 * ```typescript
 * export const POST = withEnhancedRoleAuth(50, async (request, context) => {
 *   await requirePermission(context, 'approve_claim', 'Claim approval permission required');
 *   // Continue with claim approval logic...
 * });
 * ```
 */
export async function requirePermission(
  context: EnhancedRoleContext,
  permission: string,
  errorMessage?: string
): Promise<void> {
  if (!context.hasPermission(permission)) {
    await logPermissionCheck({
      actorId: context.memberId,
      action: permission,
      resourceType: 'runtime_check',
      organizationId: context.organizationId,
      granted: false,
      denialReason: `Runtime permission check failed: ${permission}`,
    });

    throw new Error(errorMessage || `Permission required: ${permission}`);
  }
}

/**
 * Assert that user has role at minimum level (throw if not)
 * Use inside handler functions to perform runtime role level checks
 * 
 * @consolidated from enterprise-role-middleware.ts
 * 
 * @example
 * ```typescript
 * export const PATCH = withEnhancedRoleAuth(50, async (request, context) => {
 *   // Additional check for admin-only operations
 *   await requireRoleLevel(context, 100, 'Admin role required for this operation');
 *   // Continue with admin operation...
 * });
 * ```
 */
export async function requireRoleLevel(
  context: EnhancedRoleContext,
  minLevel: number,
  errorMessage?: string
): Promise<void> {
  if (context.highestRoleLevel < minLevel) {
    await logPermissionCheck({
      actorId: context.memberId,
      action: 'role_level_check',
      resourceType: 'runtime_check',
      organizationId: context.organizationId,
      granted: false,
      denialReason: `Insufficient role level: ${context.highestRoleLevel} < ${minLevel}`,
    });

    throw new Error(errorMessage || `Role level ${minLevel} required`);
  }
}

/**
 * Assert that user has scope (throw if not)
 * Use inside handler functions to perform runtime scope checks
 * 
 * @consolidated from enterprise-role-middleware.ts
 * 
 * @example
 * ```typescript
 * export const GET = withEnhancedRoleAuth(50, async (request, context) => {
 *   const departmentId = request.nextUrl.searchParams.get('department_id');
 *   requireScope(context, 'department', departmentId, 'Access to this department denied');
 *   // Continue with department-specific operations...
 * });
 * ```
 */
export function requireScope(
  context: EnhancedRoleContext,
  scopeType: string,
  scopeValue: string,
  errorMessage?: string
): void {
  if (!context.checkScope(scopeType, scopeValue)) {
    throw new Error(errorMessage || `Scope required: ${scopeType}=${scopeValue}`);
  }
}

/**
 * Check if context member can access resource owned by another member
 * (either they own it, or they have sufficient role level)
 * 
 * @consolidated from enterprise-role-middleware.ts
 * 
 * @example
 * ```typescript
 * export const GET = withEnhancedRoleAuth(40, async (request, context) => {
 *   const resourceOwnerId = await getResourceOwner(resourceId);
 *   
 *   if (!canAccessMemberResource(context, resourceOwnerId, 60)) {
 *     return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
 *   }
 *   // Continue...
 * });
 * ```
 */
export function canAccessMemberResource(
  context: EnhancedRoleContext,
  resourceOwnerId: string,
  minRoleLevelForOthers: number = 50 // Default: steward+ can access others
): boolean {
  // Own resource
  if (context.memberId === resourceOwnerId) {
    return true;
  }

  // Sufficient role level
  if (context.highestRoleLevel >= minRoleLevelForOthers) {
    return true;
  }

  return false;
}

/**
 * Get primary role (highest level) for display
 * 
 * @consolidated from enterprise-role-middleware.ts
 * 
 * @example
 * ```typescript
 * export const GET = withEnhancedRoleAuth(40, async (request, context) => {
 *   const primaryRole = getPrimaryRole(context);
 *   logger.info(`User's primary role: ${primaryRole?.roleName}`);
 * });
 * ```
 */
export function getPrimaryRole(context: EnhancedRoleContext): MemberRoleWithDetails | null {
  if (context.roles.length === 0) return null;

  // Already sorted by role level DESC in query
  return context.roles[0];
}

/**
 * Get all roles for specific scope
 * 
 * @consolidated from enterprise-role-middleware.ts
 * 
 * @example
 * ```typescript
 * export const GET = withEnhancedRoleAuth(40, async (request, context) => {
 *   const deptRoles = getRolesFor Scope(context, 'department', 'Manufacturing');
 *   logger.info(`User has ${deptRoles.length} roles in Manufacturing dept`);
 * });
 * ```
 */
export function getRolesForScope(
  context: EnhancedRoleContext,
  scopeType: string,
  scopeValue?: string
): MemberRoleWithDetails[] {
  return context.roles.filter((role) => {
    if (role.scopeType === 'global') return true;
    if (role.scopeType !== scopeType) return false;
    if (scopeValue && role.scopeValue !== scopeValue) return false;
    return true;
  });
}

// =============================================================================
// LEGACY COMPATIBILITY RE-EXPORTS
// =============================================================================

/**
 * @deprecated Use getCurrentUser() instead
 */
export async function getServerSession() {
  const user = await getCurrentUser();
  
  if (!user) {
    return null;
  }

  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      image: user.imageUrl,
    },
    expires: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  };
}

/**
 * Require that the current user has at least the given role (by hierarchy level).
 *
 * Uses `getRoleLevel()` from roles.ts so that e.g.
 *   `await requireMinRole('platform_lead')` passes for app_owner, coo, cto, platform_lead
 *   but rejects support_agent, member, etc.
 */
export async function requireMinRole(minRole: string): Promise<UnifiedUserContext> {
  const user = await requireUser();
  const { getRoleLevel  } = await import('./auth/roles');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const minLevel = getRoleLevel(minRole as any);
  const userLevel = Math.max(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ...user.roles.map((r: string) => getRoleLevel(r as any)),
    0,
  );
  if (userLevel < minLevel) {
    throw new Error(`Forbidden: Requires at least ${minRole} role (level ${minLevel})`);
  }
  return user;
}

/**
 * @deprecated Use requireUser() instead
 */
export async function requireAuth(): Promise<AuthUser> {
  const user = await getCurrentUser();
  
  if (!user) {
    throw new Error('Authentication required');
  }
  
  return user;
}
