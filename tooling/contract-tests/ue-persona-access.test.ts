/**
 * Contract test · PERSONA_ACCESS_001 — Persona-to-page access matrix
 *
 * Verifies that every dashboard page declares the correct minimum role,
 * that every API route backing a page has proper auth gating, and that
 * all CRUD routes reference valid database schema tables.
 *
 * Representative personas (one per tier; levels are those the application enforces, from getRoleLevel in apps/union-eyes/lib/auth/roles.ts):
 *   member                  — base union member
 *   health_safety_rep       — specialised representative
 *   bargaining_committee    — front-line rep
 *   steward                 — front-line rep with write access
 *   officer                 — senior representative
 *   admin                   — local executive
 *   platform_lead           — Nzila Ventures operations
 *
 * @invariant PERSONA_ACCESS_001
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { UserRole, getRoleLevel } from '../../apps/union-eyes/lib/auth/roles'
import { CORRESPONDENCE_STAFF_ROLES } from '../../apps/union-eyes/lib/correspondence/roles'
import { ROOT, walkSync, readContent, relPath, safeJoin, formatViolations, type Violation } from './governance-helpers'

// ── Configuration ───────────────────────────────────────────────────────────

const UE_DIR = join(ROOT, 'apps', 'union-eyes')
const DASHBOARD_DIR = join(UE_DIR, 'app', '[locale]', 'dashboard')
const API_DIR = join(UE_DIR, 'app', 'api')

// ── Role Hierarchy (the levels the application enforces) ────────────────────

/**
 * Not a copy: lib/api-auth-guard.ts (ROLE_HIERARCHY, hasMinRole) and the page guards rank roles by getRoleLevel, so this test reads the same numbers. A hand-written mirror had
 * drifted (app_owner 300 against 250, system_admin 135 against 200, secretary_treasurer level with vice_president) and judged the matrix by an order the application does not use.
 */
const ROLE_HIERARCHY: Record<string, number> = Object.fromEntries(
  (Object.values(UserRole) as string[]).map((role) => [role, getRoleLevel(role as UserRole)]),
)

// ── Personas ────────────────────────────────────────────────────────────────

interface Persona {
  name: string
  role: string
  level: number
  description: string
}

// A static guard sample; full persona/lifecycle acceptance is governed by the
// base scope census and requires runtime evidence beyond this contract.
const PERSONAS: Persona[] = [
  { name: 'Base Member',       role: 'member',                level: ROLE_HIERARCHY.member,               description: 'Regular union member — dues, receipts, basic access' },
  { name: 'H&S Rep',           role: 'health_safety_rep',     level: ROLE_HIERARCHY.health_safety_rep,    description: 'Health & safety representative' },
  { name: 'Bargaining Rep',    role: 'bargaining_committee',  level: ROLE_HIERARCHY.bargaining_committee, description: 'Bargaining committee member — negotiations access' },
  { name: 'Steward',           role: 'steward',               level: ROLE_HIERARCHY.steward,              description: 'Front-line steward — write access to most resources' },
  { name: 'Clerk',             role: 'clerk',                 level: ROLE_HIERARCHY.clerk,                description: 'Local correspondence preparation; approval and signing remain separate' },
  { name: 'Officer',           role: 'officer',               level: ROLE_HIERARCHY.officer,              description: 'Senior representative — leadership dashboard, pilot' },
  { name: 'Local Admin',       role: 'admin',                 level: ROLE_HIERARCHY.admin,                description: 'Local union executive — full org-level access' },
  { name: 'Platform Lead',     role: 'platform_lead',         level: ROLE_HIERARCHY.platform_lead,        description: 'Nzila Ventures ops — cross-org access' },
]

// ── Page → Minimum Role Mapping ─────────────────────────────────────────────

/**
 * Each dashboard page and its minimum required role.
 * 'public_authed' means any authenticated user can access (no role check).
 * Derived from static analysis of page.tsx files.
 */
interface PageRule {
  /** Relative page path from dashboard/ */
  path: string
  /** Minimum role required (or 'public_authed' for no role check) */
  minRole: string
  /** Explicit local-role boundary, when a numeric rank cannot describe access. */
  roles?: readonly string[]
  /** Actual live authority is checked by the named source guard, never inferred from numeric role rank. */
  authorityGuard?: 'member-administration' | 'operational-administration' | 'institution-exit-shell' | 'recipient-sharing-shell' | 'tenant-exit-shell'
  /** Human description */
  description: string
}

const PAGE_ACCESS_MATRIX: PageRule[] = [
  // Source-bound guards: minRole names only the authenticated entry floor.
  // These pages have separate named-authority checks below; title/rank simulation cannot grant access.
  { path: 'admin/member-identity-reviews/page.tsx', minRole: 'member', authorityGuard: 'member-administration', description: 'Actual current local organization membership administrator; no case-content authority' },
  { path: 'operations/controls/page.tsx', minRole: 'member', authorityGuard: 'operational-administration', description: 'Current local admin/president or platform-organization executive membership' },
  { path: 'settings/health-safety-intake/page.tsx', minRole: 'member', authorityGuard: 'operational-administration', description: 'Operational-administrator intake queue; live membership and current transaction actor required' },
  { path: 'settings/institution-exit/page.tsx', minRole: 'member', authorityGuard: 'institution-exit-shell', description: 'Authenticated local shell; platform context separately requires platform.organization.manage and API actions retain their authority' },
  { path: 'settings/representation/page.tsx', minRole: 'member', authorityGuard: 'recipient-sharing-shell', description: 'Canonical selected-organization identity-sharing shell; own actor identity, with every sharing and inbox API deciding authority again' },
  { path: 'settings/tenant-exit/page.tsx', minRole: 'member', authorityGuard: 'tenant-exit-shell', description: 'Canonical local case-actor shell; recognized case-policy role and selected organization, with every exit action separately authorized' },
  // ── Base pages (any authenticated user) ────────────────────────────────
  { path: 'page.tsx',                                    minRole: 'member',               description: 'Main dashboard' },
  { path: 'workspace/page.tsx',                          minRole: 'member',               description: 'Unified workspace shell (any authenticated member)' },
  { path: 'intelligence/page.tsx',                       minRole: 'member',               description: 'Intelligence shell' },
  { path: 'outcomes/page.tsx',                           minRole: 'member',               description: 'Outcomes console' },
  { path: 'knowledge/page.tsx',                          minRole: 'member',               description: 'Knowledge console' },
  { path: 'structure/page.tsx',                          minRole: 'member',               description: 'Structure management' },
  { path: 'leadership/page.tsx',                         minRole: 'member',               description: 'Leadership view (API gates officer)' },
  { path: 'settings/communications/page.tsx',            minRole: 'member',               description: 'Notification preferences' },
  { path: 'executive/page.tsx',                          minRole: 'officer',              description: 'Executive destination (page requires officer)' },
  { path: 'help/page.tsx',                               minRole: 'member',               description: 'Help (any authenticated user)' },
  { path: 'messages/page.tsx',                           minRole: 'member',               description: 'Member messages (participant-scoped by the API)' },
  { path: 'messages/staff/page.tsx',                     minRole: 'steward',              description: 'Staff conversation workspace (case-policy staff guard; every API call decides again from live membership, designation and assignment)' },
  { path: 'preferences/page.tsx',                        minRole: 'member',               description: 'Personal preferences' },
  { path: 'privacy/page.tsx',                            minRole: 'member',               description: 'Personal privacy and information rights' },
  { path: 'union/page.tsx',                              minRole: 'member',               description: 'Union destination (member experience; API gates by authority)' },

  // ── Dues & receipts (any authenticated member) ─────────────────────────
  { path: 'dues/page.tsx',                               minRole: 'member',               description: 'Member dues dashboard' },
  { path: 'dues/pay/[transactionId]/page.tsx',           minRole: 'member',               description: 'Payment checkout' },
  { path: 'dues/receipts/[transactionId]/page.tsx',      minRole: 'member',               description: 'Receipt viewer' },

  // ── Communications (any authenticated member, API requires steward for writes)
  { path: 'communications/campaigns/page.tsx',           minRole: 'member',               description: 'Campaign list' },
  { path: 'communications/campaigns/new/page.tsx',       minRole: 'member',               description: 'Create campaign (API gates steward)' },
  { path: 'communications/campaigns/[id]/page.tsx',      minRole: 'member',               description: 'Campaign detail' },
  { path: 'communications/templates/page.tsx',           minRole: 'member',               description: 'Template list' },
  { path: 'communications/templates/new/page.tsx',       minRole: 'member',               description: 'Create template (API gates steward)' },
  { path: 'communications/templates/[id]/page.tsx',      minRole: 'member',               description: 'Template detail' },
  { path: 'communications/distribution-lists/page.tsx',  minRole: 'member',               description: 'Distribution lists (API gates steward)' },
  { path: 'communications/distribution-lists/new/page.tsx', minRole: 'member',            description: 'Create distribution list (API gates steward)' },
  { path: 'communications/distribution-lists/[id]/page.tsx', minRole: 'member',           description: 'Distribution list detail' },

  // ── Organizing (any authenticated member) ──────────────────────────────
  { path: 'organizing/notes/page.tsx',                   minRole: 'member',               description: 'Field notes list' },
  { path: 'organizing/notes/new/page.tsx',               minRole: 'member',               description: 'Create field note' },

  // ── Financial (member page-level, but roleLevel ≥85 for sensitive tabs)
  { path: 'financial/vendors/page.tsx',                  minRole: 'member',               description: 'Vendor management (85+ for full access)' },
  { path: 'financial/vendors/new/page.tsx',              minRole: 'member',               description: 'Create vendor' },
  { path: 'financial/expenses/page.tsx',                 minRole: 'member',               description: 'Expense management' },
  { path: 'financial/budgets/page.tsx',                  minRole: 'member',               description: 'Budget list (85+ for full access)' },
  { path: 'financial/budgets/[id]/page.tsx',             minRole: 'member',               description: 'Budget detail' },
  { path: 'employer-execution/page.tsx',                 minRole: 'member',               description: 'Employer execution overview' },
  { path: 'employer-execution/compliance/page.tsx',      minRole: 'member',               description: 'Employer execution compliance events' },
  { path: 'employer-execution/timesheets/page.tsx',      minRole: 'member',               description: 'Employer execution timesheet ingestion' },
  { path: 'employer-execution/settings/page.tsx',        minRole: 'member',               description: 'Employer execution runtime settings' },
  { path: 'employer-execution/payroll-runs/page.tsx',    minRole: 'member',               description: 'Employer execution payroll runs list' },
  { path: 'employer-execution/payroll-runs/[id]/page.tsx', minRole: 'member',             description: 'Employer execution payroll run detail' },
  { path: 'employer-execution/remittance-runs/page.tsx', minRole: 'member',               description: 'Employer execution remittance runs list' },
  { path: 'employer-execution/remittance-runs/[id]/page.tsx', minRole: 'member',          description: 'Employer execution remittance run detail' },

  // ── Bargaining (requires bargaining_committee, level 40) ───────────────
  { path: 'bargaining/page.tsx',                         minRole: 'bargaining_committee', description: 'Bargaining dashboard' },
  { path: 'bargaining/new/page.tsx',                     minRole: 'bargaining_committee', description: 'Create new negotiation' },
  { path: 'bargaining/negotiations/[id]/page.tsx',       minRole: 'bargaining_committee', description: 'Negotiation detail' },

  // ── Pilot (requires officer, level 60) ─────────────────────────────────
  { path: 'pilot/onboarding/page.tsx',                   minRole: 'officer',              description: 'Pilot onboarding console' },

  // ── Admin dues (any authenticated, API gates admin-level) ──────────────
  { path: 'admin/dues/page.tsx',                         minRole: 'member',               description: 'Admin dues overview' },
  { path: 'admin/dues/payments/page.tsx',                minRole: 'member',               description: 'Admin payments list' },
  { path: 'admin/dues/payments/[id]/page.tsx',           minRole: 'member',               description: 'Admin payment detail' },
  { path: 'admin/dues/billing-cycles/page.tsx',          minRole: 'member',               description: 'Billing cycle management' },
  { path: 'admin/dues/reports/page.tsx',                 minRole: 'member',               description: 'Financial reports' },

  // ── Admin pages (layout gates admin role, level 95) ────────────────────
  { path: 'admin/page.tsx',                              minRole: 'admin',                description: 'Admin dashboard overview' },
  { path: 'admin/onboarding/page.tsx',                   minRole: 'admin',                description: 'Admin first-run onboarding wizard' },
  { path: 'admin/ai-usage/page.tsx',                     minRole: 'admin',                description: 'AI usage audit and adoption analytics' },
  { path: 'admin/governance/page.tsx',                   minRole: 'admin',                description: 'Governance console (golden share, reserved matters)' },
  { path: 'admin/members/page.tsx',                      minRole: 'support_manager',      description: 'Platform member management (hasMinRole support_manager)' },
  { path: 'admin/organizations/page.tsx',                minRole: 'admin',                description: 'Organization hierarchy list' },
  { path: 'admin/organizations/new/page.tsx',            minRole: 'admin',                description: 'Create new organization' },
  { path: 'admin/organizations/[id]/page.tsx',           minRole: 'admin',                description: 'Organization detail view' },
  { path: 'admin/organizations/[id]/edit/page.tsx',      minRole: 'admin',                description: 'Edit organization details' },
  { path: 'admin/scheduled-reports/page.tsx',            minRole: 'admin',                description: 'Scheduled report management' },
  { path: 'admin/migrations/page.tsx',                   minRole: 'admin',                description: 'Migration observability dashboard' },
  { path: 'admin/migrations/[id]/page.tsx',              minRole: 'admin',                description: 'Migration batch detail view' },
  { path: 'admin/duplicates/page.tsx',                   minRole: 'admin',                description: 'Duplicate review panel' },
  { path: 'admin/pilots/page.tsx',                       minRole: 'admin',                description: 'Pilot commercialization operations' },

  // ── Admin rewards (layout gates admin, each sub-page also checks admin) ─
  { path: 'admin/rewards/page.tsx',                      minRole: 'admin',                description: 'Recognition & rewards admin overview' },
  { path: 'admin/rewards/analytics/page.tsx',            minRole: 'admin',                description: 'Rewards analytics & ROI metrics' },
  { path: 'admin/rewards/awards/page.tsx',               minRole: 'admin',                description: 'Awards approval and issuance' },
  { path: 'admin/rewards/budgets/page.tsx',              minRole: 'admin',                description: 'Budget envelope management' },
  { path: 'admin/rewards/members/page.tsx',              minRole: 'admin',                description: 'Member wallet balances' },
  { path: 'admin/rewards/programs/page.tsx',             minRole: 'admin',                description: 'Recognition program management' },
  { path: 'admin/rewards/reports/page.tsx',              minRole: 'admin',                description: 'Rewards reports & insights' },
  { path: 'admin/rewards/shopify/page.tsx',              minRole: 'admin',                description: 'Shopify integration config' },

  // ── Member-facing pages (any authenticated member) ─────────────────────
  { path: 'cases/page.tsx',                              minRole: 'member',               description: 'Cases alias — server redirect to /dashboard/claims (requireUser)' },
  { path: 'documents/page.tsx',                          minRole: 'member',               description: 'Document library root — auth by layout, API routes gate per-op (read→member, write→steward)' },
  { path: 'documents/portal/page.tsx',                   minRole: 'member',               description: 'Member document portal over the canonical repository — auth by layout; every read, download and upload is authorized per document by the repository routes' },
  { path: 'inbox/page.tsx',                              minRole: 'member',               description: 'Unified signal feed — auth by layout, InboxConsole uses Suspense for useSearchParams' },
  { path: 'priorities/page.tsx',                         minRole: 'member',               description: 'Priorities console — auth by layout, PrioritiesConsole uses Suspense for useSearchParams' },
  { path: 'work/page.tsx',                               minRole: 'member',               description: 'Wave 3 casework alias — auth by layout, renders WorkbenchConsole or InboxConsole by role' },

  { path: 'claims/page.tsx',                             minRole: 'member',               description: 'Claims list (active/historical)' },
  { path: 'claims/new/page.tsx',                         minRole: 'member',               description: 'File new claim' },
  { path: 'claims/[id]/page.tsx',                        minRole: 'member',               description: 'Claim detail view' },
  { path: 'compliance/page.tsx',                         minRole: 'member',               description: 'Compliance dashboard (client-side)' },
  { path: 'dispatch/page.tsx',                           minRole: 'member',               description: 'Dispatch requests (client-side)' },
  { path: 'education/page.tsx',                          minRole: 'member',               description: 'Education & training portal' },
  { path: 'education/courses/page.tsx',                  minRole: 'member',               description: 'Course catalog' },
  { path: 'education/my-courses/page.tsx',               minRole: 'member',               description: 'Enrolled courses & progress' },
  { path: 'education/certificates/page.tsx',             minRole: 'member',               description: 'Earned certifications' },
  { path: 'elections/page.tsx',                          minRole: 'member',               description: 'Elections overview (client-side)' },
  { path: 'elections/new/page.tsx',                      minRole: 'member',               description: 'Create election (API gates officer)' },
  { path: 'elections/[id]/page.tsx',                     minRole: 'member',               description: 'Election detail (client-side)' },
  { path: 'financial/page.tsx',                          minRole: 'member',               description: 'Financial overview' },
  { path: 'finance/page.tsx',                            minRole: 'member',               description: 'Finance dashboard (client-side)' },
  { path: 'finance/remittances/page.tsx',                minRole: 'secretary_treasurer',  description: 'Union remittances: principal financial authority panel (layout-guarded; every API call decides again from the kernel)' },
  { path: 'claims/workaid/page.tsx',                     minRole: 'member',               description: 'Member WorkAid journey (requireUser; referral, consent and disclosure are decided by the API)' },
  { path: 'union/reviews/page.tsx',                      minRole: 'member',               description: 'Member review intake (requireMemberPage; a member follows only their own review)' },
  { path: 'governance/reviews/page.tsx',                 minRole: 'steward',              description: 'Oversight review intake (governance layout floor; the list is a kernel decision on a live monitor mandate)' },
  { path: 'workbench/workaid/page.tsx',                  minRole: 'steward',              description: 'Staff WorkAid journey (hasMinRole steward; counsel-side activation is separate)' },
  { path: 'finance/allocation/page.tsx',                 minRole: 'member',               description: 'Finance allocation (client-side)' },
  { path: 'finance/billing/page.tsx',                    minRole: 'member',               description: 'Finance billing (client-side)' },
  { path: 'finance/exports/page.tsx',                    minRole: 'member',               description: 'Finance exports (client-side)' },
  { path: 'finance/invoices/page.tsx',                   minRole: 'member',               description: 'Finance invoices (client-side)' },
  { path: 'finance/invoices/[id]/page.tsx',              minRole: 'member',               description: 'Invoice detail (client-side)' },
  { path: 'member/timeline/[caseId]/page.tsx',           minRole: 'member',               description: 'Case timeline journey view' },
  { path: 'movement-insights/page.tsx',                  minRole: 'member',               description: 'Anonymized cross-union trends' },
  { path: 'movement-insights/export/page.tsx',           minRole: 'member',               description: 'Legislative brief export' },
  { path: 'notifications/page.tsx',                      minRole: 'member',               description: 'Notifications console' },
  { path: 'organizing/page.tsx',                         minRole: 'member',               description: 'Organizing dashboard' },
  { path: 'organizing/[campaignId]/page.tsx',            minRole: 'member',               description: 'Campaign detail' },
  { path: 'pension/page.tsx',                            minRole: 'member',               description: 'Pension member console' },
  { path: 'pension/trustee/page.tsx',                    minRole: 'member',               description: 'Pension trustee portal' },
  { path: 'profile/page.tsx',                            minRole: 'member',               description: 'User profile settings' },
  { path: 'rewards/page.tsx',                            minRole: 'member',               description: 'Rewards wallet & balance' },
  { path: 'rewards/history/page.tsx',                    minRole: 'member',               description: 'Credit transaction history' },
  { path: 'rewards/leaderboard/page.tsx',                minRole: 'member',               description: 'Recognition leaderboard' },
  { path: 'rewards/recognition/page.tsx',                minRole: 'member',               description: 'Peer nomination form' },
  { path: 'rewards/redeem/page.tsx',                     minRole: 'member',               description: 'Redeem credits for products' },
  { path: 'settings/page.tsx',                           minRole: 'member',               description: 'Dashboard settings (role-adaptive)' },
  { path: 'settings/data-sharing/page.tsx',              minRole: 'member',               description: 'Data sharing consent management' },
  { path: 'settings/sharing/page.tsx',                   minRole: 'member',               description: 'Organization sharing settings' },
  // Strike Fund policy (authoritative source: apps/union-eyes/app/[locale]/dashboard/strike-fund/layout.tsx)
  // — layout enforces requireUser + hasMinRole('secretary_treasurer'); redirects lower roles to /dashboard.
  // The `/api/strike-fund/dashboard` route retains a looser `minRole:'member'` policy for direct API calls,
  // which is a pre-existing horizontal-privilege gap tracked separately.
  { path: 'strike-fund/page.tsx',                        minRole: 'secretary_treasurer',  description: 'Strike fund dashboard (layout-guarded)' },
  { path: 'strike-fund/[fundId]/page.tsx',               minRole: 'secretary_treasurer',  description: 'Strike fund detail (layout-guarded)' },
  { path: 'targets/page.tsx',                            minRole: 'member',               description: 'Targets console' },
  { path: 'voting/page.tsx',                             minRole: 'member',               description: 'Voting & elections (client-side)' },
  { path: 'organizer/impact/page.tsx',                   minRole: 'member',               description: 'Organizer impact dashboard (client-side)' },
  { path: 'ai-assistant/page.tsx',                       minRole: 'member',               description: 'AI Assistant chatbot (client-side)' },
  // deadlines/, insights/, messages/ pages do not exist on disk under app/[locale]/dashboard/
  { path: 'cognition/page.tsx',                          minRole: 'member',               description: 'Cognition operations dashboard' },

  // ── Health & safety (client-side pages) ────────────────────────────────
  { path: 'health-safety/page.tsx',                      minRole: 'member',               description: 'H&S dashboard overview (client-side)' },
  { path: 'health-safety/hazards/page.tsx',              minRole: 'member',               description: 'Hazard reports (client-side)' },
  { path: 'health-safety/incidents/page.tsx',            minRole: 'member',               description: 'Incident management (client-side)' },
  { path: 'health-safety/incidents/new/page.tsx',        minRole: 'member',               description: 'Report new incident (client-side)' },
  { path: 'health-safety/inspections/page.tsx',          minRole: 'member',               description: 'Inspection tracking (client-side)' },
  { path: 'health-safety/training/page.tsx',             minRole: 'member',               description: 'Safety training compliance (client-side)' },

  // ── Steward-level pages (level 50) ─────────────────────────────────────
  { path: 'grievances/page.tsx',                         minRole: 'steward',              description: 'Grievance list — requireUser + hasMinRole(steward), Wave 3 FLOW-003 surface' },
  { path: 'analytics/page.tsx',                          minRole: 'steward',              description: 'Analytics overview' },
  { path: 'clause-library/page.tsx',                     minRole: 'steward',              description: 'Shared clause library' },
  { path: 'communications/page.tsx',                     minRole: 'steward',              description: 'Communications hub' },
  { path: 'communications/sms/page.tsx',                 minRole: 'steward',              description: 'SMS communications' },
  { path: 'cross-union-analytics/page.tsx',              minRole: 'steward',              description: 'Cross-union analytics' },
  { path: 'grievances/[id]/page.tsx',                    minRole: 'steward',              description: 'Grievance detail' },
  { path: 'members/page.tsx',                            minRole: 'steward',              description: 'Staff member directory' },
  { path: 'members/new/page.tsx',                        minRole: 'steward',              description: 'Create new member' },
  { path: 'members/[id]/page.tsx',                       minRole: 'steward',              description: 'Member detail' },
  { path: 'pension/admin/page.tsx',                      minRole: 'steward',              description: 'Pension admin console' },
  { path: 'precedents/page.tsx',                         minRole: 'steward',              description: 'Precedents library' },
  { path: 'workbench/page.tsx',                          minRole: 'steward',              description: 'LRO workbench — case queue' },
  { path: 'cba-intelligence/page.tsx',                    minRole: 'health_safety_rep',    description: 'CBA intelligence (entitlement-gated, min H&S rep)' },
  { path: 'committees/page.tsx',                          minRole: 'member',               description: 'Committee management' },
  { path: 'committees/[id]/page.tsx',                     minRole: 'steward',              description: 'Committee workspace detail' },
  { path: 'correspondence/page.tsx',                      minRole: 'steward', roles: CORRESPONDENCE_STAFF_ROLES, description: 'Local correspondence staff, including Clerk; no platform-title access' },
  { path: 'knowledge-base/page.tsx',                      minRole: 'member',               description: 'Union documents library' },

  // ── Officer-level pages (level 60) ─────────────────────────────────────
  { path: 'governance/page.tsx',                         minRole: 'officer',              description: 'Governance continuity overview — requireUser + hasMinRole(officer), governance experience landing' },
  { path: 'audits/page.tsx',                             minRole: 'officer',              description: 'Audits & compliance' },
  { path: 'pilot/page.tsx',                              minRole: 'officer',              description: 'Pilot program health metrics' },
  { path: 'trust/page.tsx',                              minRole: 'officer',              description: 'Trust & system integrity dashboard' },

  // ── Chief steward (level 70) ───────────────────────────────────────────
  { path: 'stewards/page.tsx',                           minRole: 'chief_steward',        description: 'Steward supervision dashboard' },
  { path: 'stewards/ratings/page.tsx',                   minRole: 'chief_steward',        description: 'Rep ratings & satisfaction dashboard' },

  // ── Executive-level pages (level 85) ───────────────────────────────────
  // executive/page.tsx removed: no such directory on disk; see executive-operating-intelligence/ instead

  // ── CLC pages (clc_staff access) ──────────────────────────────────────
  { path: 'clc/page.tsx',                                minRole: 'clc_staff',            description: 'CLC executive dashboard' },
  { path: 'clc/affiliates/page.tsx',                     minRole: 'clc_staff',            description: 'CLC affiliates management' },
  { path: 'clc/compliance/page.tsx',                     minRole: 'clc_staff',            description: 'CLC compliance tracking' },
  { path: 'clc/staff/page.tsx',                          minRole: 'clc_staff',            description: 'CLC staff operations' },
  { path: 'clc/intelligence/page.tsx',                    minRole: 'clc_staff',            description: 'CLC decision intelligence console' },

  // ── Federation pages (fed_staff access) ────────────────────────────────
  { path: 'federation/page.tsx',                         minRole: 'fed_staff',            description: 'Federation executive dashboard' },
  { path: 'federation/affiliates/page.tsx',              minRole: 'fed_staff',            description: 'Federation affiliates list' },
  { path: 'federation/remittances/page.tsx',             minRole: 'fed_staff',            description: 'Federation remittances' },

  // ── Platform-level pages (Nzila Ventures operations) ───────────────────
  { path: 'analytics-admin/page.tsx',                    minRole: 'data_analyst',         description: 'Platform analytics' },
  { path: 'billing-admin/page.tsx',                      minRole: 'billing_specialist',   description: 'Billing admin' },
  { path: 'compliance-admin/page.tsx',                   minRole: 'compliance_manager',   description: 'Compliance & audit admin' },
  { path: 'content/page.tsx',                            minRole: 'content_manager',      description: 'Content management' },
  { path: 'content/[slug]/page.tsx',                     minRole: 'member',               description: 'Content detail view' },
  { path: 'customer-success/page.tsx',                   minRole: 'customer_success_director', description: 'Customer success dashboard' },
  { path: 'data-source/page.tsx',                        minRole: 'integration_manager',  description: 'Data source dashboard' },
  { path: 'integrations/page.tsx',                       minRole: 'integration_manager',  description: 'Integrations dashboard' },
  { path: 'operations/page.tsx',                         minRole: 'platform_lead',        description: 'Platform operations' },
  { path: 'ops/performance/page.tsx',                    minRole: 'platform_lead',        description: 'Route performance dashboard (per-route latency, error rate, volume)' },
  { path: 'sector-analytics/page.tsx',                   minRole: 'platform_lead',        description: 'Sector analytics' },
  { path: 'security/page.tsx',                           minRole: 'security_manager',     description: 'Security events dashboard' },
  { path: 'settings/integrations/page.tsx',              minRole: 'integration_manager',  description: 'Enterprise integration settings' },
  { path: 'support/page.tsx',                            minRole: 'support_agent',        description: 'Support operations' },

  // ── Debug (dev-only, gated by NODE_ENV) ────────────────────────────────
  { path: 'debug/page.tsx',                              minRole: 'admin',                description: 'Debug info (dev-only)' },
  // ── Knowledge transfer & institutional cognition (Finalization v1) ──────
  { path: 'continuity-intelligence/page.tsx',            minRole: 'officer',              description: 'Continuity intelligence dashboard' },
  { path: 'continuity-planning/page.tsx',                minRole: 'officer',              description: 'Continuity planning workspace' },
  { path: 'continuity-simulation/page.tsx',              minRole: 'officer',              description: 'Continuity simulation workspace' },
  { path: 'executive-operating-intelligence/page.tsx',   minRole: 'vice_president',       description: 'Executive operating intelligence dashboard' },
  { path: 'governance-center/page.tsx',                  minRole: 'officer',              description: 'Governance center' },
  { path: 'governance-culture/page.tsx',                 minRole: 'officer',              description: 'Governance culture dashboard' },
  { path: 'governance-recommendations/page.tsx',         minRole: 'officer',              description: 'Governance recommendations workspace' },
  { path: 'institutional-intelligence/page.tsx',         minRole: 'officer',              description: 'Institutional intelligence dashboard' },
  { path: 'institutional-memory/page.tsx',               minRole: 'officer',              description: 'Institutional memory workspace' },
  { path: 'institutional-operating-intelligence/page.tsx', minRole: 'vice_president',     description: 'Institutional operating intelligence workspace' },
  { path: 'organizational-intelligence/page.tsx',        minRole: 'officer',              description: 'Organizational intelligence dashboard' },
  { path: 'organizational-memory/page.tsx',              minRole: 'officer',              description: 'Organizational memory workspace' },
  { path: 'organizational-operating-intelligence/page.tsx', minRole: 'vice_president',    description: 'Organizational operating intelligence workspace' },
  { path: 'knowledge-transfer/page.tsx',                 minRole: 'officer',              description: 'Knowledge transfer index' },
  { path: 'knowledge-transfer/new/page.tsx',             minRole: 'officer',              description: 'Knowledge transfer create' },
  { path: 'knowledge-transfer/[id]/page.tsx',            minRole: 'officer',              description: 'Knowledge transfer detail' },
  { path: 'longitudinal-cognition/page.tsx',             minRole: 'vice_president',       description: 'Longitudinal cognition workspace' },

  // ── Institutional transparency (WS K & L) ─────────────────────────────
  { path: 'institutional-chronology/page.tsx',           minRole: 'member',               description: 'Institutional chronology — procedural timeline, evolution, decision lineage, continuity, epochs' },
  { path: 'institutional-observability/page.tsx',        minRole: 'member',               description: 'Institutional observability — chronology, lineage, continuity pathways, provenance' },
  { path: 'institutional-topology/page.tsx',             minRole: 'member',               description: 'Institutional topology — hierarchy, affiliation, delegation, lineage, continuity-aware structures' },
  { path: 'organizational-chronology/page.tsx',          minRole: 'member',               description: 'Organizational chronology — procedural timeline, evolution, decision lineage, continuity, epochs' },
  { path: 'organizational-observability/page.tsx',       minRole: 'member',               description: 'Organizational observability — chronology, lineage, continuity pathways, provenance' },
  { path: 'organizational-topology/page.tsx',            minRole: 'member',               description: 'Organizational topology — hierarchy, affiliation, delegation, lineage, continuity-aware structures' },
]

// Named live-authority pages are assessed by their actual source guards below.
// Existing numeric persona simulations do not establish a session, membership or institutional authority.
const ROLE_FLOOR_PAGE_RULES = PAGE_ACCESS_MATRIX.filter(rule => !rule.authorityGuard)

// ── API routes backing dashboard pages ──────────────────────────────────────

interface ApiRouteRule {
  /** API path relative to api/ (e.g. 'dashboard/leadership') */
  apiPath: string
  /** Expected auth pattern in the source: 'withApi', 'crudRoutes', 'withOrganizationAuth', etc. */
  expectedAuthPattern: string
  /** Minimum expected role (from source analysis) */
  expectedMinRole: string
  /** Dashboard page(s) that depend on this route */
  backingPage: string
  /** A named journey is unavailable; contract asserts explicit 501, never a fake CRUD-backed success. */
  unavailableUntilImplemented?: boolean
  /** Cross-tenant content is refused before DB access when no direct-scoped grant exists. */
  refusedWithoutDirectScope?: boolean
}

const API_ROUTE_MATRIX: ApiRouteRule[] = [
  { apiPath: 'dashboard/leadership', expectedAuthPattern: 'withOrganizationAuth', expectedMinRole: 'officer',              backingPage: 'leadership/page.tsx' },
  { apiPath: 'messaging/campaigns',  expectedAuthPattern: 'crudRoutes',           expectedMinRole: 'member',               backingPage: 'communications/campaigns' },
  { apiPath: 'messaging/templates',  expectedAuthPattern: 'crudRoutes',           expectedMinRole: 'member',               backingPage: 'communications/templates' },
  { apiPath: 'messaging/preferences',expectedAuthPattern: 'crudRoutes',           expectedMinRole: 'member',               backingPage: 'settings/communications' },
  { apiPath: 'organizing/notes',     expectedAuthPattern: 'withApi',              expectedMinRole: 'officer',              backingPage: 'organizing/notes', unavailableUntilImplemented: true },
  { apiPath: 'activities',           expectedAuthPattern: 'withApi',              expectedMinRole: 'member',               backingPage: 'admin (audit log)' },
  { apiPath: 'dues/calculate',       expectedAuthPattern: 'withApi',              expectedMinRole: 'member',               backingPage: 'admin/dues (own record; any other member needs the named financial role)' },
  { apiPath: 'analytics/cross-org',  expectedAuthPattern: 'withApi',              expectedMinRole: 'platform_lead',        backingPage: 'cross-org analytics (platform)', refusedWithoutDirectScope: true },
]

// ── Helpers ─────────────────────────────────────────────────────────────────

function findPageFiles(): string[] {
  if (!existsSync(DASHBOARD_DIR)) return []
  return walkSync(DASHBOARD_DIR, ['.tsx']).filter(f => {
    const base = f.replace(/\\/g, '/').split('/').pop()
    return base === 'page.tsx'
  })
}

function findApiRoute(apiPath: string): string | null {
  if (!/^[a-zA-Z0-9_\-/]+$/.test(apiPath)) return null
  const routeFile = safeJoin(API_DIR, apiPath, 'route.ts')
  if (!routeFile) return null
  return existsSync(routeFile) ? routeFile : null
}

function personaCanAccess(persona: Persona, requiredRole: string, roles?: readonly string[]): boolean {
  if (roles) return roles.includes(persona.role)
  const requiredLevel = ROLE_HIERARCHY[requiredRole]
  if (requiredLevel === undefined) return true // unknown role = assume accessible
  return persona.level >= requiredLevel
}

/**
 * Extract the minRole from a crudRoutes() call in source code.
 * Looks for readRole: 'xxx' pattern.
 */
function extractCrudReadRole(content: string): string | null {
  const match = content.match(/readRole:\s*['"](\w+)['"]/)
  return match ? match[1] : null
}

/**
 * Extract the minRole from a withApi() call in source code.
 * Looks for minRole: 'xxx' pattern.
 */
function extractWithApiMinRole(content: string): string | null {
  const match = content.match(/minRole:\s*['"](\w+)['"]/)
  return match ? match[1] : null
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('PERSONA_ACCESS_001 — Dashboard pages exist and are mapped', () => {
  const actualPages = findPageFiles()

  it('all mapped pages exist on disk', () => {
    const violations: Violation[] = []
    for (const rule of PAGE_ACCESS_MATRIX) {
      const fullPath = join(DASHBOARD_DIR, rule.path)
      if (!existsSync(fullPath)) {
        violations.push({
          ruleId: 'PERSONA_ACCESS_001',
          filePath: `dashboard/${rule.path}`,
          offendingValue: 'Page file does not exist',
          remediation: `Create ${rule.path} or remove from PAGE_ACCESS_MATRIX`,
        })
      }
    }
    expect(violations, formatViolations(violations)).toHaveLength(0)
  })

  it('all dashboard page.tsx files are mapped in PAGE_ACCESS_MATRIX', () => {
    const mappedPaths = new Set(PAGE_ACCESS_MATRIX.map(r => r.path.replace(/\\/g, '/')))
    const violations: Violation[] = []
    for (const file of actualPages) {
      const rel = relative(DASHBOARD_DIR, file).replace(/\\/g, '/')
      if (!mappedPaths.has(rel)) {
        violations.push({
          ruleId: 'PERSONA_ACCESS_001',
          filePath: `dashboard/${rel}`,
          offendingValue: 'Page exists but is not mapped in PAGE_ACCESS_MATRIX',
          remediation: 'Add this page to PAGE_ACCESS_MATRIX with the correct minRole',
        })
      }
    }
    expect(violations, formatViolations(violations)).toHaveLength(0)
  })
})

describe('PERSONA_ACCESS_001 — Persona access matrix correctness', () => {
  for (const persona of PERSONAS) {
    describe(`Persona: ${persona.name} (${persona.role}, level ${persona.level})`, () => {
      const allowedPages = ROLE_FLOOR_PAGE_RULES.filter(r => personaCanAccess(persona, r.minRole, r.roles))
      const deniedPages = ROLE_FLOOR_PAGE_RULES.filter(r => !personaCanAccess(persona, r.minRole, r.roles))

      it(`can access ${allowedPages.length} pages`, () => {
        // Every page at or below this persona's level should be accessible
        for (const page of allowedPages) {
          expect(
            personaCanAccess(persona, page.minRole, page.roles),
            `${persona.name} should access ${page.path} (requires ${page.minRole}, level ${ROLE_HIERARCHY[page.minRole]})`,
          ).toBe(true)
        }
      })

      if (deniedPages.length > 0) {
        it(`is denied ${deniedPages.length} pages excluded by their access policy`, () => {
          for (const page of deniedPages) {
            expect(
              personaCanAccess(persona, page.minRole, page.roles),
              `${persona.name} (${persona.level}) should NOT access ${page.path} (requires ${page.minRole}, level ${ROLE_HIERARCHY[page.minRole]})`,
            ).toBe(false)
          }
        })
      }
    })
  }
})

describe('PERSONA_ACCESS_001 — Server-side page auth guards match matrix', () => {
  const ROLE_GUARD_PATTERNS = [
    /hasMinRole\(['"](\w+)['"]\)/,
    /requireMinRole\(['"](\w+)['"]\)/,
    /minRole:\s*['"](\w+)['"]/,
  ]

  for (const rule of PAGE_ACCESS_MATRIX) {
    const fullPath = join(DASHBOARD_DIR, rule.path)
    if (!existsSync(fullPath)) continue

    const content = readFileSync(fullPath, 'utf-8')
    if (rule.authorityGuard) {
      it(`${rule.path} — retains its named live authority boundary without numeric title inference`, () => {
        if (rule.authorityGuard === 'recipient-sharing-shell') {
          expect(content).toMatch(/withCanonicalApiContext\(async\(\)=>\{/)
          expect(content).toMatch(/const user=await requireUser\(\);if\(!user.organizationId\)redirect\('\/dashboard'\)/)
          expect(content).toContain('<RecipientSharingCodeConsole organizationId={user.organizationId} actorUserId={user.userId}')
          expect(content).toContain('<ExternalPacketInbox organizationId={user.organizationId} actorUserId={user.userId}')
          return
        }
        if (rule.authorityGuard === 'tenant-exit-shell') {
          expect(content).toContain("import { getCaseActor } from '@/lib/cases/case-authorization'")
          expect(content).toMatch(/const actor = await getCaseActor\(\)/)
          expect(content).toContain('identity={{ organizationId: actor.organizationId, userId: actor.userId }}')
          expect(content).toContain('return withCanonicalApiContext(() => tenantExitPageInCanonicalScope(...args))')
          const source = readFileSync(join(UE_DIR, 'lib/cases/case-authorization.ts'), 'utf8')
          expect(source).toContain('canonicalMembershipRole(principal.role, principal.isSystemAdmin === true)')
          expect(source).toContain('const role = casePolicyRole(resolvedRole)')
          expect(source).toContain('if (!role) throw ApiError.forbidden()')
          expect(source).toContain('if (!organizationId) throw ApiError.forbidden()')
          const policy = readFileSync(join(UE_DIR, 'lib/cases/case-permissions.ts'), 'utf8')
          expect(policy).toContain('return Object.hasOwn(aliases, role) ? aliases[role]! : null')
          return
        }
        expect(content).toMatch(/(?:requireUser|getCurrentUser)\(\)/)
        if (rule.authorityGuard === 'member-administration') {
          expect(content).toMatch(/withRLSContext\(/)
          expect(content).toMatch(/organizationMemberAdminIn\(tx,/)
          const source = readFileSync(join(UE_DIR, 'lib/membership/lifecycle/service.ts'), 'utf8')
          expect(source).toMatch(/bindSessionActor\(exec, actor\.actorUserId\)/)
          expect(source).toContain("auth_business_org_authorized($1::uuid,ARRAY['admin']::text[])")
          expect(content).toContain('MemberLifecycleError')
        } else if (rule.authorityGuard === 'operational-administration') {
          expect(content).toMatch(/withRLSContext\(/)
          expect(content).toMatch(/requireOperationalAdministrator\(tx,/)
          const source = readFileSync(join(UE_DIR, 'lib/operations/control-authority.ts'), 'utf8')
          expect(source).toContain("current_setting('app.current_user_id',true)")
          expect(source).toContain('row?.actor !== actor.userId')
          expect(source).toContain('liveMembershipRoleIn(tx, actor.organizationId, actor.userId)')
          expect(source).toContain('actor.organizationId === PLATFORM_ORGANIZATION_ID')
          expect(source).toContain("role === 'executive'")
          expect(source).toContain("['admin', 'president'].includes(role)")
          expect(content).toContain('OperationalControlError')
        } else {
          expect(content).toMatch(/withCanonicalApiContext\(/)
          expect(content).toContain('if (!user?.id || !user.organizationId) throw ApiError.unauthorized()')
          expect(content).toContain('user.organizationId === PLATFORM_ORGANIZATION_ID')
          expect(content).toMatch(/if \(platformMetadata\)[\s\S]*requirePlatformStaffAuthority\(identity, 'platform.organization.manage'\)/)
          expect(content).toContain('<InstitutionExitPanel')
        }
      })
      continue
    }
    if (rule.roles) {
      it(`${rule.path} — applies the declared explicit local staff policy`, () => {
        expect(content).toMatch(/user\.roles\.some\(isCorrespondenceStaffRole\)/)
        expect(rule.roles).toContain('clerk')
        expect(rule.roles).not.toContain('member')
        expect(rule.roles).not.toContain('platform_lead')
      })
      continue
    }
    // Only check server components that have explicit role guards
    const isServerComponent = !content.includes("'use client'") && !content.includes('"use client"')
    const hasRoleGuard = ROLE_GUARD_PATTERNS.some(p => p.test(content))

    if (isServerComponent && hasRoleGuard) {
      it(`${rule.path} — server guard matches declared minRole '${rule.minRole}'`, () => {
        for (const pattern of ROLE_GUARD_PATTERNS) {
          const match = content.match(pattern)
          if (match) {
            const guardRole = match[1]
            const guardLevel = ROLE_HIERARCHY[guardRole] ?? 0
            const matrixLevel = ROLE_HIERARCHY[rule.minRole] ?? 0
            // The page guard should be at least as restrictive as the matrix declares
            expect(
              guardLevel >= matrixLevel,
              `Page ${rule.path} has guard '${guardRole}' (${guardLevel}) but matrix declares '${rule.minRole}' (${matrixLevel}). ` +
              'Matrix should match or be more permissive than the page guard.',
            ).toBe(true)
            break
          }
        }
      })
    }
  }
})

describe('PERSONA_ACCESS_001 — API routes backing dashboard have auth and DB schema', () => {
  for (const rule of API_ROUTE_MATRIX) {
    const routeFile = findApiRoute(rule.apiPath)

    it(`API ${rule.apiPath} — route file exists`, () => {
      expect(
        routeFile,
        `Expected API route file at api/${rule.apiPath}/route.ts`,
      ).not.toBeNull()
    })

    if (routeFile) {
      const content = readFileSync(routeFile, 'utf-8')

      it(`API ${rule.apiPath} — uses '${rule.expectedAuthPattern}' auth pattern`, () => {
        expect(
          content.includes(rule.expectedAuthPattern),
          `API route ${rule.apiPath} should use '${rule.expectedAuthPattern}' but doesn't. ` +
          `Content starts with: ${content.slice(0, 200)}`,
        ).toBe(true)
      })

      it(`API ${rule.apiPath} — enforces minRole '${rule.expectedMinRole}'`, () => {
        const isCrud = content.includes('crudRoutes')
        const role = isCrud ? extractCrudReadRole(content) : extractWithApiMinRole(content)
        if (role) {
          const routeLevel = ROLE_HIERARCHY[role] ?? 0
          const expectedLevel = ROLE_HIERARCHY[rule.expectedMinRole] ?? 0
          expect(
            routeLevel >= expectedLevel,
            `API ${rule.apiPath} grants access to '${role}' (${routeLevel}) ` +
            `but expected at least '${rule.expectedMinRole}' (${expectedLevel})`,
          ).toBe(true)
        }
        // If no role found and auth pattern is withOrganizationAuth or withRoleAuth,
        // verify the role is checked in the handler body
        if (!role && rule.expectedAuthPattern === 'withOrganizationAuth') {
          const hasCheck =
            content.includes(`hasMinRole('${rule.expectedMinRole}')`) ||
            content.includes(`hasMinRole("${rule.expectedMinRole}")`)
          expect(
            hasCheck,
            `API ${rule.apiPath} uses withOrganizationAuth but should check hasMinRole('${rule.expectedMinRole}')`,
          ).toBe(true)
        }
      })

      it(`API ${rule.apiPath} — imports from DB schema (DB-connected)`, () => {
        if (rule.unavailableUntilImplemented) {
          // An unavailable business journey must not masquerade as a working database-backed API.
          // Preserve its explicit 501 until a real notes model, authority and storage are implemented.
          expect(content).toContain('ApiError.notImplemented(')
          expect(content).toMatch(/required:\s*true/)
          expect(content).not.toContain('crudRoutes(')
          return
        }
        if (rule.refusedWithoutDirectScope) {
          // Platform identity is not a cross-tenant content grant. This route must refuse the
          // request before opening a database path until an institution appoints direct scope.
          expect(content).toContain('ApiError.forbidden(')
          expect(content).toMatch(/required:\s*true/)
          expect(content).not.toContain('crudRoutes(')
          expect(content).not.toMatch(/@\/db\/(?:schema|db)|withSystemContext/)
          return
        }
        const hasSchemaImport =
          content.includes('@/db/schema') ||
          content.includes('@/db/db') ||
          content.includes('@nzila/db') ||
          content.includes('@/lib/dues-calculation-engine') || // DuesCalculationEngine wraps DB queries
          content.includes('@/lib/database') ||
          content.includes('@/lib/db/') || // RLS context wrappers are DB-connected
          content.includes('@/lib/clc/') // CLC governance & data-products wrap governed DB queries
        expect(
          hasSchemaImport,
          `API route ${rule.apiPath} does not import from DB schema — may not be DB-connected`,
        ).toBe(true)
      })
    }
  }
})

describe('PERSONA_ACCESS_001 — All CRUD routes import valid schema tables', () => {
  // Find all route.ts files that use crudRoutes
  const allRoutes = walkSync(API_DIR, ['.ts']).filter(f => f.endsWith('route.ts'))
  const crudRoutes = allRoutes.filter(f => {
    return readContent(f).includes('crudRoutes')
  })

  it('discovers CRUD routes to validate', () => {
    expect(crudRoutes.length).toBeGreaterThan(0)
  })

  for (const route of crudRoutes) {
    const rel = relPath(route)

    it(`${rel} — imports a schema table`, () => {
      const content = readFileSync(route, 'utf-8')
      // Must import from @/db/schema
      expect(
        content.includes("from '@/db/schema'") || content.includes('from "@/db/schema"'),
        `CRUD route ${rel} does not import from @/db/schema`,
      ).toBe(true)
    })

    it(`${rel} — has table reference in crudRoutes()`, () => {
      const content = readFileSync(route, 'utf-8')
      const tableMatch = content.match(/table:\s*(\w+)/)
      expect(
        tableMatch,
        `CRUD route ${rel} is missing 'table:' property in crudRoutes()`,
      ).not.toBeNull()
    })
  }
})

describe('PERSONA_ACCESS_001 — Cross-org routes require platform-level auth', () => {
  const crossOrgRoutes = walkSync(API_DIR, ['.ts'])
    .filter(f => f.endsWith('route.ts'))
    .filter(f => {
      const normalized = f.replace(/\\/g, '/')
      return normalized.includes('/cross-org/') || normalized.includes('/cross-tenant/')
    })

  for (const route of crossOrgRoutes) {
    const rel = relPath(route)
    const content = readFileSync(route, 'utf-8')

    it(`${rel} — uses platform-level auth (minRole: platform_lead+)`, () => {
      const role = extractWithApiMinRole(content)
      const PLATFORM_ROLES = ['platform_lead', 'cto', 'coo', 'app_owner']
      expect(
        role && PLATFORM_ROLES.includes(role),
        `Cross-org route ${rel} must use minRole: 'platform_lead' or higher, found: '${role}'`,
      ).toBe(true)
    })
  }
})

describe('PERSONA_ACCESS_001 — Persona access boundary tests', () => {
  // Specific boundary cases that verify least-privilege access

  it('member CANNOT access bargaining dashboard', () => {
    const member = PERSONAS.find(p => p.role === 'member')!
    expect(personaCanAccess(member, 'bargaining_committee')).toBe(false)
  })

  it('member CANNOT access pilot onboarding', () => {
    const member = PERSONAS.find(p => p.role === 'member')!
    expect(personaCanAccess(member, 'officer')).toBe(false)
  })

  it('health_safety_rep CANNOT access bargaining dashboard', () => {
    const hsr = PERSONAS.find(p => p.role === 'health_safety_rep')!
    expect(personaCanAccess(hsr, 'bargaining_committee')).toBe(false)
  })

  it('bargaining_committee CAN access bargaining but NOT pilot', () => {
    const bc = PERSONAS.find(p => p.role === 'bargaining_committee')!
    expect(personaCanAccess(bc, 'bargaining_committee')).toBe(true)
    expect(personaCanAccess(bc, 'officer')).toBe(false)
  })

  it('steward CAN access bargaining but NOT pilot', () => {
    const steward = PERSONAS.find(p => p.role === 'steward')!
    expect(personaCanAccess(steward, 'bargaining_committee')).toBe(true)
    expect(personaCanAccess(steward, 'officer')).toBe(false)
  })

  it('officer CAN access both bargaining and pilot', () => {
    const officer = PERSONAS.find(p => p.role === 'officer')!
    expect(personaCanAccess(officer, 'bargaining_committee')).toBe(true)
    expect(personaCanAccess(officer, 'officer')).toBe(true)
  })

  it('admin CAN access all org-level pages', () => {
    const admin = PERSONAS.find(p => p.role === 'admin')!
    for (const page of ROLE_FLOOR_PAGE_RULES) {
      const requiredLevel = ROLE_HIERARCHY[page.minRole] ?? 0
      if (requiredLevel <= 95) { // org-level
        expect(
          personaCanAccess(admin, page.minRole, page.roles),
          `Admin should access ${page.path}`,
        ).toBe(true)
      }
    }
  })

  it('only platform_lead+ can access cross-org routes', () => {
    const admin = PERSONAS.find(p => p.role === 'admin')!
    const platformLead = PERSONAS.find(p => p.role === 'platform_lead')!
    expect(personaCanAccess(admin, 'platform_lead')).toBe(false)
    expect(personaCanAccess(platformLead, 'platform_lead')).toBe(true)
  })
})
