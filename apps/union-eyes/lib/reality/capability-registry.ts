/**
 * Union Eyes — Capability Reality Registry
 *
 * Machine-readable source of truth for the runtime state of every
 * Union Eyes capability. Produced under the Union Eyes Reality &
 * World-Class Remediation Programme (Wave 0). Values are audited
 * against real code and deployment behaviour — NOT aspirational.
 *
 * States:
 *
 * | State             | Meaning                                                                                          |
 * |-------------------|--------------------------------------------------------------------------------------------------|
 * | `REAL`            | Fully implemented, deployed, and validated end-to-end against real infrastructure and data.       |
 * | `LIMITED`         | Implemented with clearly documented limits (e.g. cached fallback, partial data source coverage).  |
 * | `DEGRADED`        | Runs, but with a known non-fatal defect (e.g. some checks unmeasured; some data source is stale). |
 * | `DISABLED`        | Code exists but is intentionally turned off in production.                                        |
 * | `DEMO_ONLY`       | Only functions inside a marked demo/pilot profile; blocked outside dev.                           |
 * | `NOT_IMPLEMENTED` | Endpoint/handler exists but returns HTTP 501; behaviour is intentionally absent.                  |
 * | `DEPRECATED`      | Replaced by another capability; kept only for compatibility, scheduled for removal.               |
 * | `REMOVED`         | No longer present in the codebase; entry kept for historical traceability.                       |
 *
 * Anti-theatre invariants (enforced by CI):
 *   1. A `REAL` entry must not depend on a `NOT_IMPLEMENTED` or `DEMO_ONLY` capability.
 *   2. A capability that returns HTTP 200 with `{ status: 'not_implemented' }`
 *      MUST NOT appear as `REAL`. It must be either `NOT_IMPLEMENTED` (and
 *      return HTTP 501) or `LIMITED`/`DEGRADED` with a documented reason.
 *   3. A capability whose provenance depends on a cached fallback MUST NOT be
 *      `REAL`; it must be `LIMITED` at best.
 */

export type CapabilityState =
  | 'REAL'
  | 'LIMITED'
  | 'DEGRADED'
  | 'DISABLED'
  | 'DEMO_ONLY'
  | 'NOT_IMPLEMENTED'
  | 'DEPRECATED'
  | 'REMOVED';

/**
 * Whether a non-`REAL` capability is required before Union Eyes can be
 * considered SaaS-operational. Omitted means `blocking` (the historical
 * default — every non-REAL capability was assumed to need a fix before
 * GA). Set to `non_blocking` only per an explicit, documented
 * product-boundary decision — never inferred from state alone.
 */
export type CapabilityReadinessImpact = 'blocking' | 'non_blocking';

/**
 * Why a `non_blocking` capability is not required. Not a defect
 * classification — `state` already records what's wrong with the
 * implementation; this records why fixing it is optional.
 */
export type CapabilityDisposition =
  // A real, intentional feature Union Eyes could offer, but is not
  // required because a specialist external system (e.g. a dedicated
  // dues/membership platform) may already be authoritative for this
  // domain. Union Eyes does not need to become that system of record.
  | 'OPTIONAL_NATIVE_CAPABILITY'
  // Code that exists but is not wired to any live, user-reachable
  // surface today — orphaned, not a defect a real user can hit.
  | 'LATENT_INTERNAL_CAPABILITY';

export interface Capability {
  /** Stable identifier (e.g. `UE-CRON-MONTHLY-DUES`). Never renamed once assigned. */
  id: string;
  /** Short human-readable title. */
  title: string;
  /** Current runtime state — see {@link CapabilityState}. */
  state: CapabilityState;
  /** File or route paths that own the implementation (relative to `apps/union-eyes/`). */
  ownedBy: readonly string[];
  /**
   * Truthful evidence justifying the recorded state: file+line references,
   * test IDs, log signatures, or explicit contract statements. If empty,
   * the entry is unverified and MUST be treated as `NOT_IMPLEMENTED` by
   * downstream consumers.
   */
  evidence: readonly string[];
  /** Wave in which the state is expected to change (0 = current Wave 0 baseline). */
  targetWave: number;
  /** Free-form notes (limitations, gotchas, follow-ups). */
  notes?: string;
  /** See {@link CapabilityReadinessImpact}. Omitted = blocking. */
  readinessImpact?: CapabilityReadinessImpact;
  /** Required when `readinessImpact` is `non_blocking`. See {@link CapabilityDisposition}. */
  disposition?: CapabilityDisposition;
}


/**
 * Wave 0 baseline. Additions are appended over successive waves; existing
 * entries are ONLY updated when the underlying state genuinely changes.
 */
export const CAPABILITY_REGISTRY: readonly Capability[] = [
  {
    id: 'UE-INSTITUTION-EXIT-METADATA-PROTOCOL',
    title: 'Requester-private institution-exit metadata and recovery receipts; exit blocked',
    state: 'LIMITED',
    ownedBy: ['lib/institution-exit/service.ts','lib/institution-exit/owned-deletion-protocol.ts','app/api/institution-exit/requests/route.ts','components/institution-exit/institution-exit-panel.tsx'],
    evidence: ['lib/institution-exit/__tests__/service.pglite.test.ts; proof-contract.test.ts; owned-deletion-protocol.test.ts — component requester RLS and mandatory audit, sealed immutable receipt chain, actual owned temporary files/loopback conditional ETag deletion, lost-response uncertainty and retry; canonical authority is an explicit component port, not native proof','lib/institution-exit/__tests__/client.test.ts; http.test.tsx; components/institution-exit/institution-exit-panel.test.tsx — canonical transport/account binding, retained operation retry, truthful bilingual blocked states; controlled ports, not served browser evidence','db/__tests__/institution-exit.postgres.test.ts — owned qualified-parent forward proof: twelve restricted-session metadata, sealed receipt, audit rollback, owned synthetic conditional-deletion, per-case read/internal/export and source-version checks; observed actual case-writer and assignment-revocation waits. Explicit native request/source-pause/audit-failure ports; no served HTTP or final fresh-canonical claim'],
    targetWave: 0,
    notes: 'Metadata protocol only. Customer requests are own-session scoped; platform target references require actual platform.organization.manage while acting in the platform organization, never a title-only content grant. Declared references alone are unverified and coverage remains unknown. A separately requested case assessment records only that named actor\'s actual read/internal/export authority and source version at the checked instant; it exports no content and grants no future access. Controller/retention/holds/inventory/external-transfer/live-deletion requirements remain explicitly blocked. Prior own selected-case receipts confer no current content or institutional authority. The conditional deletion protocol can create and touch only its own unexposed synthetic local target; no normal application deletion endpoint exists. Draft0119/0085 remain unregistered. Bounded local forward-native evidence exists; fresh canonical, CI, served application and staging evidence remain pending. OPS07 remains partial.',
  },
  {
    id: 'UE-TENANT-EXIT-SELECTED-CASE-EXPORT',
    title: 'Requester-private selected-case export foundation; institution exit remains blocked',
    state: 'LIMITED',
    ownedBy: ['lib/tenant-exit/service.ts','lib/tenant-exit/case-projection.ts','lib/tenant-exit/artifact-envelope.ts','lib/tenant-exit/receipt-proof.ts','lib/documents/restricted-class-withholding.ts','app/api/tenant-exit/requests/route.ts','components/tenant-exit/tenant-exit-panel.tsx'],
    evidence: ['lib/tenant-exit/__tests__/service.pglite.test.ts — component database RLS/context ports, fixed case/note/audit projection, mandatory-audit rollback, encrypted bytes, current release decision and raw-state/immutable receipt refusals; genuine canonical native qualification remains pending','lib/tenant-exit/__tests__/service.pglite.test.ts — a medical-flagged linked document is withheld from a requester without class authority and recorded by id, class, reason and required authority, as handoff packets record it; with that authority it is listed as included','lib/tenant-exit/__tests__/artifact-envelope.test.ts; receipt-proof.test.ts; client.test.ts; components/tenant-exit/tenant-exit-panel.test.tsx — real cryptographic binding, altered/foreign tuple refusals, bounded bytes and lost-ack retry; controlled UI/API ports, not served browser proof'],
    targetWave: 0,
    notes: 'Source foundation only, not institution-wide or attachment-complete export. One SQL snapshot captures bounded selected primary fields, member/staff notes and typed audit headers; capture/release require current per-case export/internal authority. Linked case documents are decided per reader by canonical document class authority (lib/documents/restricted-class-withholding.ts) and a withheld document is recorded only as id, class and reason (with its required authority), never title, file name, digest or content; case notes remain governed by visibility scope only, not by document class. Ciphertext and inner manifest must verify before use. A real download response carries a purpose token; acknowledgement is a signed immutable audit receipt, never a writable success phase. Adopted controller/retention/hold facts and wider inventory/deletion mechanism remain absent, so institution exit/deletion stays blocked. Draft0116/0083 are unregistered and canonical fresh/native/CI/served runtime/staging evidence is pending. No readiness promotion.',
  },
  {
    id:'UE-CANONICAL-MEMBER-DIRECTORY-BOOTSTRAP',
    title:'Canonical member contact projection after invitation acceptance',
    state:'LIMITED',
    ownedBy:['lib/members/own-directory-profile.ts','app/api/members/self/bootstrap/route.ts','components/members/member-directory-bootstrap.tsx'],
    evidence:['scripts/bootstrap-v2/member-letter-delivery.native.test.ts — actual canonical PostgreSQL roles, concurrent own-profile creation, revoked/foreign/platform refusal and mandatory-audit rollback'],
    targetWave:0,
    notes:'Canonical authentication remains membership authority. An explicit own-session POST creates missing contact data and the business FK anchor, with mandatory audit in one transaction. Existing inactive/deleted profiles are not revived. Exact-source CI, qualified staging rollout and the controlled invited account directory readback are pending. No staging acceptance claim.',
  },
  {
    id:'UE-APPROVED-LETTER-EMAIL',
    title:'In-app email for approved and signed letters',
    state:'LIMITED',
    ownedBy:['lib/correspondence/roles.ts','lib/correspondence/email-delivery.ts','lib/correspondence/email-intent.ts','lib/services/correspondence-service.ts','app/api/correspondence/[id]/dispatch/route.ts','app/api/correspondence/[id]/email-status/route.ts'],
    evidence:['app/api/__tests__/correspondence-clerk-auth.route.test.ts — real route/auth-wrapper composition with mocked tenant services; Clerk preparation/read/dispatch, member/platform refusals and Clerk approval/signing refusals; page and access tests retain tenant/case boundaries','scripts/bootstrap-v2/member-letter-delivery.native.test.ts — actual PostgreSQL outbox, provider-seam uncertainty, audited retry and receipt settlement; email-intent.test.ts — envelope and signer-summary integrity'],
    targetWave:0,
    notes:'Required for base by founder decision. Source implementation sends approved plain text with signer attribution separately to each recipient, using a sealed durable outbox and a stable provider key within23h. Provider acceptance is distinct from delivery and human receipt. Attachments are refused rather than omitted; existing signed letters need a verified summary through the approval/signing workflow. No private signature/profile visibility or new DB grant is added. The two attribution policy checks require separately qualified owner-operated compatibility repair before rollout. CI, actual provider delivery, controlled inbox receipt and final staging access proofs are pending. No PKI or staging GO claim.',
  },
  {
    id: 'UE-CASE-SEALED-EVIDENCE-EXPORT',
    title: 'Authorized case evidence PDF and sealed JSON download',
    state: 'LIMITED',
    ownedBy: ['app/api/cases/[caseId]/export/route.ts', 'lib/evidence-export.ts', 'lib/documents/restricted-class-withholding.ts', 'lib/utils/pdf-generator.ts', 'lib/cases/case-evidence-export-client.ts', 'components/claims/case-evidence-export.tsx', 'components/workbench/workbench-console.tsx'],
    evidence: [
      'lib/__tests__/evidence-export.test.ts — real PDF text, printed HMAC seal and independently parsed embedded exact sealed JSON envelope in EN/FR; tampering refused',
      'app/api/__tests__/cases-caseId-export.route.test.ts — fresh kernel authorization, mandatory preparation audit, private response and actual PDF byte digest; a medical-flagged document is withheld from an exporter without class authority and recorded by id, class and reason only, and included for an exporter with it',
      'lib/cases/case-evidence-export-client.test.ts; components/claims/case-evidence-export.test.tsx; components/workbench/workbench-console.test.tsx — explicit export authority, bounded verified download, denial, context cancellation and bilingual controls',
    ],
    targetWave: 0,
    notes: 'Local implementation only. The workbench uses the live case:export_sealed_evidence decision, with no rank or close-permission inference. Case documents are withheld by canonical document class authority (lib/documents/restricted-class-withholding.ts, shared with handoff packets and the tenant-exit capture) and recorded as withheld by id, class and reason only; internal notes remain governed by the case history visibility scope only, not by document class. PDF contains readable records, the server-verified HMAC seal and an embedded exact UTF-8 JSON envelope; this is not a PDF certificate signature. The browser independently checks file SHA-256 and context before download, but cannot verify the secret HMAC. JSON verifies artifact hashes and server seal result. Exact-source CI, Linux PDFKit/font packaging, authorized staging browser download, durable audit and refusal/recovery evidence remain pending. No staging acceptance claim.',
  },
  {
    id: 'UE-AUTOMATIC-CASE-ASSIGNMENT',
    title: 'Automatic representative matching by recorded expertise and live workload',
    state: 'LIMITED',
    ownedBy: ['lib/cases/automatic-assignment.ts', 'lib/cases/assignment-ranking.ts', 'lib/cases/assignment-capacity.ts', 'lib/cases/assignment-profiles.ts', 'app/api/assignment-profiles/route.ts', 'components/admin/representative-matching-profiles.tsx', 'components/workbench/workbench-console.tsx', 'components/steward-recommendations.tsx'],
    evidence: [
      'scripts/bootstrap-v2/automatic-assignment.native.test.ts — three local native PostgreSQL concurrency tests: last-slot refusal, balanced concurrent requests and shared manual/automatic capacity lock',
      'lib/cases/automatic-assignment.pglite.test.ts; assignment-profiles.pglite.test.ts — real SQL, canonical assignment, live workload, capacity, recusal, inactive membership and mandatory-audit rollback',
      'app/api/__tests__/cases-assign.route.test.ts; grievances-assign.route.test.ts; assignment-profiles.route.test.ts; components/admin/__tests__/representative-matching-profiles.test.tsx — server-bound authority, strict input, persistence controls and EN/FR actions',
    ],
    targetWave: 0,
    notes: 'Required for base by founder decision. The real claim/formal-grievance assignment routes call the canonical kernel; the legacy direct-write engine remains unused. Active representative profiles record expertise and capacity. Ranking uses actual open primary assignments, exact/family expertise before explicitly configured general practice, and stable tie resolution. Each grant still requires case-specific authority and an adopted rule. Organization administration alone cannot hold a representative assignment. Retry never silently replaces an existing primary assignee. New-source CI, admission and credentialed staging action proof are pending; local proof is not staging acceptance.',
  },
  {
    id: 'UE-ORGANIZATION-INVITATIONS',
    title: 'Organization administrator invitations, reissue, revocation and acceptance',
    state: 'LIMITED',
    ownedBy: ['app/api/auth/invite/create/route.ts', 'app/api/auth/invite/manage/route.ts', 'components/admin/organization-invitations.tsx', 'app/invite/accept/page.tsx'],
    evidence: [
      'scripts/bootstrap-v2/auth-invite-concurrency.native.test.ts — actual PostgreSQL scoped auth roles: creation/listing, hashed tokens, foreign-tenant refusal, single replacement under concurrent reissue, old/revoked/replayed bearer refusal, acceptance and mandatory-audit rollback',
      'app/api/__tests__/auth-invite-create.route.test.ts, auth-invite-manage.route.test.ts; components/admin/__tests__/organization-invitations.test.tsx; app/invite/accept/page.test.tsx — delivery uncertainty, direct-admin requirement, server-owned tenant and actor, EN/FR controls and required MFA settlement',
    ],
    targetWave: 0,
    notes: 'Source/local proof only. Provider submission is distinct from inbox receipt. The latest 100 invitations are listed without tokens or hashes. Reissue retires the previous bearer transactionally; a failed email leaves a recoverable invitation. Full controlled-inbox onboarding through first case, new-source staging qualification and Entra account-linking variants remain unverified. No production acceptance claim.',
  },
  {
    id: 'UE-ORGANIZATION-SETUP-CHECKLIST',
    title: 'Persistent organization setup checklist',
    state: 'LIMITED',
    ownedBy: ['app/api/pilot/onboarding/route.ts', 'app/[locale]/dashboard/admin/onboarding/page.tsx', 'lib/pilot/onboarding-checklist-evidence.ts'],
    evidence: ['app/api/__tests__/pilot-onboarding.route.test.ts; lib/pilot/__tests__/onboarding-invitation-evidence.test.ts — organization-scoped evidence and required atomic audit', 'app/[locale]/dashboard/pilot/onboarding/onboarding-console.test.tsx — read, verification and reload'],
    targetWave: 0,
    notes: 'The admin entry uses persisted setup evidence instead of the former browser-only wizard. Invitation steps read the tenant-auth invitation source; historical directory-derived flags are rechecked before display. Staff acceptance is a setup event, not proof of current resource authority. Demo controls and optional integration steps are absent from the base admin setup. Credentialed staging persistence and full bilingual/physical-device qualification remain pending.',
  },
  // ------------------------------------------------------------------------
  // Generated scaffold actions (UE-FINAL-CONVERGENCE-2026-10: 200 "accepted" → HTTP 501)
  //
  // These handlers read the request body and returned { status: 'accepted' } (and an empty list as a "status")
  // without performing or recording any work. They are now honest 501s. Implementing each is tracked in
  // docs/union-eyes/convergence/register/ue-convergence-register.json (UE-CONV-STUB-*). Anti-theatre rule R-9
  // fails the build if the scaffold shape reappears.
  // ------------------------------------------------------------------------
  {
    id: 'UE-ACTION-MEMBERS-MERGE-BULK-EXPORT',
    title: 'Member merge, bulk and export actions',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/members/merge/route.ts', 'app/api/members/bulk/route.ts', 'app/api/members/export/route.ts', 'app/api/admin/members/export/route.ts'],
    evidence: [
      'each route.ts throws ApiError.notImplemented → HTTP 501 on both POST and the status GET',
      'tooling/reality/anti-theatre-scan.ts — rule R-9 rejects the previous 200 { status: "accepted" } scaffold',
    ],
    targetWave: 5,
    notes: 'Member export and merge are consequential (member PII, record integrity) and need kernel authorization, classification and audit before implementation.',
  },
  {
    id: 'UE-ACTION-CLAIMS-BULK',
    title: 'Bulk claim actions',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/claims/bulk/route.ts'],
    evidence: ['app/api/claims/bulk/route.ts — throws ApiError.notImplemented → HTTP 501', 'rule R-9 in tooling/reality/anti-theatre-scan.ts'],
    targetWave: 5,
  },
  {
    id: 'UE-ACTION-CLC-REMITTANCE-SUBMIT-EXPORT',
    title: 'CLC remittance submission and export',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [
      'app/api/admin/clc/remittances/[id]/submit/route.ts',
      'app/api/admin/clc/remittances/[id]/export/route.ts',
      'app/api/admin/clc/remittances/export/route.ts',
    ],
    evidence: [
      'each route.ts throws ApiError.notImplemented → HTTP 501',
      'previously POST .../submit returned 200 { status: "accepted" } and submitted nothing to the CLC',
    ],
    targetWave: 5,
    notes: 'Financial submission: requires a governed remittance approval record (see the finance source findings) and an external acknowledgement before it may report success.',
  },
  {
    id: 'UE-ACTION-CARBON-ACCOUNTING',
    title: 'Carbon accounting: dashboard, infrastructure monitoring and claim validation',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/carbon/dashboard/route.ts', 'app/api/carbon/infrastructure/route.ts', 'app/api/carbon/validate/route.ts'],
    evidence: [
      'each route.ts throws ApiError.notImplemented → HTTP 501',
      'previously returned literal emissions totals, renewable percentages and a certification-eligibility verdict with success true and status 200 (DEF-0B4-CARBON-FABRICATED-MEASUREMENTS-RETURNED-200)',
    ],
    targetWave: 7,
    notes: 'No emissions data is collected. A measurement pipeline and a governed methodology must exist before any figure or certification outcome is returned.',
  },
  {
    id: 'UE-ACTION-TAX-DOCUMENTS',
    title: 'Tax slips, T106, RL-1 and COPE receipt generation',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/tax/slips/route.ts', 'app/api/tax/t106/route.ts', 'app/api/tax/rl-1/generate/route.ts', 'app/api/tax/cope/receipts/route.ts'],
    evidence: [
      'each route.ts throws ApiError.notImplemented → HTTP 501 on GET and POST',
      'previously a generic CRUD collection over per_capita_remittances readable by any member (DEF-0B12-CRUD-TAX-PATHS-SERVE-THE-PER-CAPITA-REMITTANCE-LEDGER-TO-ANY-MEMBER)',
    ],
    targetWave: 5,
    notes: 'Tax documents need a governed financial mandate, validated amounts and an audit record before generation. The per-capita remittance ledger is served by the finance routes under financial authority.',
  },
  {
    id: 'UE-ACTION-TAX-CRA-EXPORT',
    title: 'CRA tax export',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/tax/cra/export/route.ts'],
    evidence: ['app/api/tax/cra/export/route.ts — throws ApiError.notImplemented → HTTP 501', 'rule R-9 in tooling/reality/anti-theatre-scan.ts'],
    targetWave: 5,
  },
  {
    id: 'UE-ACTION-COMMUNICATIONS-EXPORTS',
    title: 'Campaign, distribution-list and survey exports',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [
      'app/api/communications/campaigns/[id]/analytics/export/route.ts',
      'app/api/communications/distribution-lists/[id]/export/route.ts',
      'app/api/communications/surveys/[surveyId]/export/route.ts',
    ],
    evidence: ['each route.ts throws ApiError.notImplemented → HTTP 501', 'rule R-9 in tooling/reality/anti-theatre-scan.ts'],
    targetWave: 5,
  },
  {
    id: 'UE-ACTION-ALERT-TEST-EXECUTION',
    title: 'Alert test execution',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/admin/alerts/executions/test/route.ts'],
    evidence: ['app/api/admin/alerts/executions/test/route.ts — throws ApiError.notImplemented → HTTP 501', 'rule R-9 in tooling/reality/anti-theatre-scan.ts'],
    targetWave: 5,
  },
  {
    id: 'UE-ACTION-ORG-HIERARCHY-SEED',
    title: 'Organization hierarchy seeding',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/admin/seed-test-data/route.ts'],
    evidence: [
      'app/api/admin/seed-test-data/route.ts — throws ApiError.notImplemented → HTTP 501 on GET and POST',
      'the former seeders were empty stubs that created nothing while the route reported success; the SQL replay seeds targeted the superseded replay schema and were retired (UE-CONV-H-005)',
    ],
    targetWave: 5,
    notes: 'A canonical, schema-checked seed does not exist; the development seed button in the union dashboard reports the 501.',
  },

  // ------------------------------------------------------------------------
  // Cron endpoints (Wave 0 P0 fix: 200-no-op → HTTP 501)
  // ------------------------------------------------------------------------
  {
    id: 'UE-CRON-MONTHLY-DUES',
    title: 'Monthly dues cron (main app)',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/cron/monthly-dues/route.ts'],
    evidence: [
      'app/api/cron/monthly-dues/route.ts — throws ApiError.notImplemented → HTTP 501',
      'lib/api/errors.ts:92 — ApiError.notImplemented factory',
      'lib/api/standardized-responses.ts:110 — NOT_IMPLEMENTED → 501 mapping',
    ],
    targetWave: 5,
    notes:
      'Pending real dues-calculation implementation in Wave 5 and Wave 7. NOTE (Phase 3A capability audit, ' +
      '2026-08-31): a SEPARATE, more mature implementation already exists and is scheduled in the ' +
      'financial-service microservice — see UE-FIN-DUES-CALCULATION-WORKFLOW below. That implementation is ' +
      'real and running but has its own defect (hardcoded single test tenant). This entry describes only the ' +
      'main-app stub route, which genuinely returns 501 and is not itself wired to the financial-service job. ' +
      'Intended cadence, removed from lib/operations/scheduled-jobs.json (a schedule for a 501 route only records a failed run every period): "0 6 1 * *" UTC, 300 s timeout.',
  },
  {
    id: 'UE-CRON-OVERDUE-NOTIFICATIONS',
    title: 'Overdue-notifications cron (main app)',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/cron/overdue-notifications/route.ts'],
    evidence: ['app/api/cron/overdue-notifications/route.ts — throws ApiError.notImplemented → HTTP 501'],
    targetWave: 3,
    notes:
      'NOTE (Phase 3A capability audit, 2026-08-31): real dues-reminder-sending code already exists at ' +
      'lib/jobs/dues-reminder-scheduler.ts (DuesReminderScheduler.runReminderJob — 7-day/1-day/overdue ' +
      'notices via lib/services/notification-service.ts) but no cron, queue, or route invokes it anywhere ' +
      'in the codebase. See UE-FIN-DUES-REMINDER-SCHEDULER below. ' +
      'Intended cadence, removed from lib/operations/scheduled-jobs.json (a schedule for a 501 route only records a failed run every period): "0 8 * * *" UTC, 100 s timeout.',
  },
  {
    id: 'UE-CRON-PROCESS-MESSAGES',
    title: 'Message-processing cron',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/cron/process-messages/route.ts'],
    evidence: ['app/api/cron/process-messages/route.ts — throws ApiError.notImplemented → HTTP 501'],
    targetWave: 4,
    notes: 'Intended cadence, removed from lib/operations/scheduled-jobs.json (a schedule for a 501 route only records a failed run every period): "*/5 * * * *" UTC, 100 s timeout.',
  },
  {
    id: 'UE-CRON-PROCESS-NOTIFICATIONS',
    title: 'Notification-processing cron',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/cron/process-notifications/route.ts'],
    evidence: ['app/api/cron/process-notifications/route.ts — throws ApiError.notImplemented → HTTP 501'],
    targetWave: 4,
    notes:
      'Depends on Wave 5 (real notification dispatcher). Intended cadence, removed from lib/operations/scheduled-jobs.json (a schedule for a 501 route only records a failed run every period): "*/5 * * * *" UTC, 100 s timeout.',
  },
  {
    id: 'UE-CRON-SCHEDULED-REPORTS',
    title: 'Scheduled-reports cron',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/cron/scheduled-reports/route.ts'],
    evidence: ['app/api/cron/scheduled-reports/route.ts — throws ApiError.notImplemented → HTTP 501'],
    targetWave: 8,
    notes: 'Intended cadence, removed from lib/operations/scheduled-jobs.json (a schedule for a 501 route only records a failed run every period): "0 * * * *" UTC, 300 s timeout.',
  },
  {
    id: 'UE-CRON-DAILY-METRICS',
    title: 'Daily analytics metrics cron',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/cron/analytics/daily-metrics/route.ts'],
    evidence: ['app/api/cron/analytics/daily-metrics/route.ts — throws ApiError.notImplemented → HTTP 501 (the earlier version returned a literal healthy status and did no work)'],
    targetWave: 8,
    notes: 'Intended cadence, removed from lib/operations/scheduled-jobs.json (a schedule for a 501 route only records a failed run every period): "30 2 * * *" UTC, 300 s timeout. No analytics collector has been designed or persisted.',
  },
  {
    id: 'UE-CRON-BILLING-LIFECYCLE',
    title: 'Billing lifecycle cron (period, invoices, finalization, overdue state)',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/cron/billing-lifecycle/route.ts'],
    evidence: ['app/api/cron/billing-lifecycle/route.ts — throws ApiError.notImplemented → HTTP 501: the lifecycle writes across organizations and the cron caller has no authorized SYSTEM cross-organization write authority (the final closure sprint authorizes cross-organization SELECT only)'],
    targetWave: 7,
    notes: 'Intended cadence, removed from lib/operations/scheduled-jobs.json (a schedule for a 501 route only records a failed run every period): "0 3 * * *" UTC, 300 s timeout. It returns when that write authority is designed, granted and proven.',
  },

  // ------------------------------------------------------------------------
  // Admin / observability
  // ------------------------------------------------------------------------
  {
    id: 'UE-ADMIN-PILOT-STATUS',
    title: 'Pilot readiness aggregator (/api/admin/pilot-status)',
    state: 'LIMITED',
    ownedBy: [
      'app/api/admin/pilot-status/route.ts',
      'lib/pilot-admin.ts',
    ],
    evidence: [
      'app/api/admin/pilot-status/route.ts — runs real DB counts for users/worksites; other checks returned as `null` (unknown)',
      'lib/pilot-admin.ts — `unknown` HealthCheckItem status + `remediation_in_progress` overall status introduced Wave 0',
      'app/api/__tests__/admin-pilot-status.route.test.ts — asserts unmeasured flags are `null`, not fabricated `true`',
    ],
    targetWave: 3,
    notes:
      'Vocabulary loaded, org configured, SLA thresholds set, and audit-trail freshness checks are still ' +
      'unmeasured — they return `unknown` and force overall status `remediation_in_progress`.',
  },

  // ------------------------------------------------------------------------
  // Operational probes of /api/admin/pilot-status (lib/pilot-admin-operational.ts). Each probe reports a `capabilityId`, and the id is an entry here. A probe that is not built
  // answers `unknown`, which the rollup treats as not healthy; the entry says so, so an operator can tell "not observed" from "healthy".
  // ------------------------------------------------------------------------
  {
    id: 'UE-DB-POSTGRES-PING',
    title: 'PostgreSQL round-trip probe',
    state: 'LIMITED',
    ownedBy: ['lib/pilot-admin-operational.ts', 'app/api/admin/pilot-status/route.ts'],
    evidence: ['lib/pilot-admin-operational.ts — probePostgresPing runs SELECT 1 through withSystemContext and reports pass or fail', 'lib/__tests__/pilot-admin-operational.test.ts'],
    targetWave: 3,
    notes: 'Unit-tested against a stub runner; not proven against a deployed database.',
  },
  {
    id: 'UE-REALITY-DEMO-GUARD',
    title: 'Demo profile enforcement probe',
    state: 'LIMITED',
    ownedBy: ['lib/pilot-admin-operational.ts', 'app/api/admin/pilot-status/route.ts'],
    evidence: ['lib/pilot-admin-operational.ts — probeDemoProfileEnforcement fails when a demo profile is active outside a development target', 'lib/__tests__/pilot-admin-operational.test.ts'],
    targetWave: 3,
    notes: 'Reads the environment only; it mirrors the boot-time guard and is not proven in a deployed environment.',
  },
  {
    id: 'UE-SECRET-DATABASE-URL',
    title: 'DATABASE_URL presence probe',
    state: 'LIMITED',
    ownedBy: ['lib/pilot-admin-operational.ts', 'app/api/admin/pilot-status/route.ts'],
    evidence: ['lib/pilot-admin-operational.ts — probeSecretPresence reports whether the variable is set and how long it is, never its value'],
    targetWave: 3,
    notes: 'Presence only: a set variable can still be wrong.',
  },
  {
    id: 'UE-SECRET-AUTH',
    title: 'AUTH_SECRET presence probe',
    state: 'LIMITED',
    ownedBy: ['lib/pilot-admin-operational.ts', 'app/api/admin/pilot-status/route.ts'],
    evidence: ['lib/pilot-admin-operational.ts — probeSecretPresence reports whether the variable is set and how long it is, never its value'],
    targetWave: 3,
    notes: 'Presence only: a set variable can still be wrong.',
  },
  {
    id: 'UE-SECRET-ENTRA-TENANT',
    title: 'AZURE_AD_TENANT_ID presence probe',
    state: 'LIMITED',
    ownedBy: ['lib/pilot-admin-operational.ts', 'app/api/admin/pilot-status/route.ts'],
    evidence: ['lib/pilot-admin-operational.ts — probeSecretPresence reports whether the variable is set and how long it is, never its value'],
    targetWave: 3,
    notes: 'Presence only: a set variable can still be wrong.',
  },
  {
    id: 'UE-DB-MIGRATIONS-APPLIED',
    title: 'Schema convergence probe',
    state: 'LIMITED',
    ownedBy: ['lib/operations/runtime-probes.ts', 'lib/pilot-admin-operational.ts', 'app/api/admin/pilot-status/route.ts'],
    evidence: ['lib/operations/runtime-probes.ts probeSchemaConvergence — reports the canonical catalog admission that /api/ready answers from (reviewed roles, policies, guards and geometry); a run that cannot complete is unknown'],
    targetWave: 3,
    notes: 'Measures the connected database against the reviewed catalog, not a migration journal. Not staging-proven.',
  },
  {
    id: 'UE-TENANT-ISOLATION',
    title: 'Runtime tenant-isolation probe',
    state: 'LIMITED',
    ownedBy: ['lib/operations/runtime-probes.ts', 'lib/pilot-admin-operational.ts', 'app/api/admin/pilot-status/route.ts'],
    evidence: ['db/__tests__/runtime-probes.postgres.test.ts — as the runtime role, a seeded tenant row is invisible to an organization that does not exist while its owner sees it, and a permissive policy that admits it fails the probe'],
    targetWave: 3,
    notes: 'A synthetic read on the tenant connection bound to a nonexistent organization across sentinel tables; a connection role that bypasses RLS also fails. Tenant isolation itself is proven by the native real-role tests and the tenant-context census. Not staging-proven.',
  },
  {
    id: 'UE-REDIS-PING',
    title: 'Redis reachability probe',
    state: 'LIMITED',
    ownedBy: ['lib/pilot-admin-operational.ts', 'app/api/admin/pilot-status/route.ts', 'lib/operations/service-probes.ts'],
    evidence: ['app/api/admin/pilot-status/route.ts reports the probeCache measurement /api/health already takes; lib/__tests__/pilot-admin-operational.test.ts and app/api/__tests__/admin-pilot-status.route.test.ts — not configured is unknown, unreachable warn, never pass without a PONG'],
    targetWave: 3,
    notes: 'Measured from the same probe as /api/health; not exercised against a deployed store. Not staging-proven.',
  },
  {
    id: 'UE-DJANGO-SIDECAR-HEALTH',
    title: 'Django sidecar health probe',
    state: 'LIMITED',
    ownedBy: ['lib/pilot-admin-operational.ts', 'app/api/admin/pilot-status/route.ts', 'lib/operations/service-probes.ts'],
    evidence: ['app/api/admin/pilot-status/route.ts reports the probeQueue readiness measurement /api/ready already takes (GET /api/auth_core/ready/); not configured is unknown, an error answer fails'],
    targetWave: 3,
    notes: 'Measures backend readiness, not each Celery worker. Not staging-proven.',
  },
  {
    id: 'UE-QUEUE-DEPTH',
    title: 'Job queue depth probe',
    state: 'LIMITED',
    ownedBy: ['lib/pilot-admin-operational.ts', 'app/api/admin/pilot-status/route.ts', 'lib/operations/service-probes.ts'],
    evidence: ['lib/pilot-admin-operational.ts probeReminderQueueDepth over the overdue deadline_reminders backlog measured by app/api/admin/pilot-status/route.ts; thresholds stated with every observation; unreadable backlog is unknown'],
    targetWave: 3,
    notes: 'Covers the deadline reminder queue; the Django Celery broker depth is not measured. Not staging-proven.',
  },
  {
    id: 'UE-WORKER-HEARTBEAT',
    title: 'Worker heartbeat probe',
    state: 'LIMITED',
    ownedBy: ['lib/pilot-admin-operational.ts', 'app/api/admin/pilot-status/route.ts', 'lib/operations/service-probes.ts'],
    evidence: ['lib/pilot-admin-operational.ts probeReminderWorkerHeartbeat: reminders overdue with no deadline_reminder_executions within 30 min fail; idle with nothing due passes; unreadable is unknown'],
    targetWave: 3,
    notes: 'Derived from recorded worker executions, not a heartbeat table; cron freshness for other jobs remains unmeasured. Not staging-proven.',
  },
  {
    id: 'UE-CRON-FRESHNESS',
    title: 'Cron freshness probe',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['lib/pilot-admin-operational.ts'],
    evidence: ['lib/pilot-admin-operational.ts — unmeasuredProbes() answers `unknown`; nothing compares each scheduled job\'s last run with its interval'],
    targetWave: 3,
    notes: 'Healthy would be: each configured cron ran within twice its interval.',
  },
  {
    id: 'UE-EMAIL-PROBE',
    title: 'E-mail deliverability probe',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['lib/pilot-admin-operational.ts'],
    evidence: ['lib/pilot-admin-operational.ts — unmeasuredProbes() answers `unknown`; nothing sends a test message'],
    targetWave: 3,
    notes: 'Healthy would be: a test message to the postmaster address is delivered through the mail provider.',
  },
  {
    id: 'UE-SMS-PROBE',
    title: 'SMS deliverability probe',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['lib/pilot-admin-operational.ts'],
    evidence: ['lib/pilot-admin-operational.ts — unmeasuredProbes() answers `unknown`; nothing reaches the SMS provider'],
    targetWave: 3,
    notes: 'Healthy would be: the SMS provider is reachable and quota is available.',
  },
  {
    id: 'UE-CLAMAV-PROBE',
    title: 'Malware scanner reachability probe',
    state: 'LIMITED',
    ownedBy: ['lib/pilot-admin-operational.ts', 'app/api/admin/pilot-status/route.ts', 'lib/operations/service-probes.ts'],
    evidence: ['app/api/admin/pilot-status/route.ts reports the probeScanner measurement /api/ready already takes; not configured is unknown'],
    targetWave: 3,
    notes: 'Not exercised against a deployed scanner. Not staging-proven.',
  },
  {
    id: 'UE-STORAGE-PROBE',
    title: 'Blob storage reachability probe',
    state: 'LIMITED',
    ownedBy: ['lib/pilot-admin-operational.ts', 'app/api/admin/pilot-status/route.ts', 'lib/operations/service-probes.ts'],
    evidence: ['app/api/admin/pilot-status/route.ts reports the probeStorage measurement /api/ready already takes (the document container exists); failure is fail, never pass'],
    targetWave: 3,
    notes: 'Checks the container, not a canary blob read. Not staging-proven.',
  },
  {
    id: 'UE-PAYMENT-PROBE',
    title: 'Payment provider reachability probe',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['lib/pilot-admin-operational.ts'],
    evidence: ['lib/pilot-admin-operational.ts — unmeasuredProbes() answers `unknown`; nothing calls the payment provider'],
    targetWave: 3,
    notes: 'Healthy would be: a balance read on the payment provider returns 200.',
  },
  {
    id: 'UE-SENTRY-PROBE',
    title: 'Error monitoring reachability probe',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['lib/pilot-admin-operational.ts'],
    evidence: ['lib/pilot-admin-operational.ts — unmeasuredProbes() answers `unknown`; nothing sends a synthetic event'],
    targetWave: 3,
    notes: 'Healthy would be: the DSN is valid and a synthetic message is acknowledged.',
  },
  {
    id: 'UE-SYNTHETIC-MONITORING',
    title: 'Synthetic monitoring probe',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['lib/pilot-admin-operational.ts'],
    evidence: ['lib/pilot-admin-operational.ts — unmeasuredProbes() answers `unknown`; no external probe is recorded'],
    targetWave: 3,
    notes: 'Healthy would be: at least one external probe every 5 minutes returning 200.',
  },
  {
    id: 'UE-AUDIT-SEAL',
    title: 'Audit log tamper-seal probe',
    state: 'LIMITED',
    ownedBy: ['lib/audit/daily-audit-seal-runtime.ts', 'app/api/cron/daily-audit-seal/route.ts'],
    evidence: ['lib/audit/daily-audit-seal-store.ts — canonical chain, keyed daily checkpoint, retry identity and freshness measurement; staging execution pending'],
    targetWave: 3,
    notes: 'Source implementation checks a daily checkpoint within 25 hours and retained canonical history. Native component and actual staging proofs remain distinct; no external immutable anchor is claimed. Legacy unmeasuredProbes() remains unknown.',
  },
  {
    id: 'UE-BACKUP-FRESHNESS',
    title: 'Backup freshness probe',
    state: 'LIMITED',
    ownedBy: ['lib/operations/arm-operational-probes.ts', 'app/api/cron/base-operations-monitor/route.ts'],
    evidence: ['lib/operations/arm-operational-probes.ts — resource-bound Azure automatic full-backup metadata and 26-hour freshness check; staging execution pending'],
    targetWave: 3,
    notes: 'Actual continuous scheduled execution and alert/recovery evidence are pending. Restore usability remains a separate gate; the legacy probe is not relabelled healthy.',
  },
  {
    id: 'UE-RESTORE-PROOF',
    title: 'Restore drill probe',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['lib/pilot-admin-operational.ts'],
    evidence: ['lib/pilot-admin-operational.ts — unmeasuredProbes() answers `unknown`; no restore drill is recorded'],
    targetWave: 3,
    notes: 'Healthy would be: the last successful restore drill is under 30 days old.',
  },
  {
    id: 'UE-REGISTRY-CONSISTENCY',
    title: 'Capability registry consistency probe',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['lib/pilot-admin-operational.ts'],
    evidence: ['lib/pilot-admin-operational.ts — unmeasuredProbes() answers `unknown`; the consistency is held by tests at build time, not probed at run time'],
    targetWave: 3,
    notes: 'Healthy would be: no route is discovered without a registry entry.',
  },
  {
    id: 'UE-DEPLOYMENT-REVISION',
    title: 'Deployed revision alignment probe',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['lib/pilot-admin-operational.ts'],
    evidence: ['lib/pilot-admin-operational.ts — unmeasuredProbes() answers `unknown`; nothing compares the active revision with the CI-recorded image digest'],
    targetWave: 3,
    notes: 'Healthy would be: the active revision matches the CI-recorded image digest.',
  },

  // ------------------------------------------------------------------------
  // Financial / FX
  // ------------------------------------------------------------------------
  {
    id: 'UE-FIN-BOC-EXCHANGE-RATE',
    title: 'Bank of Canada FX rate resolution',
    state: 'LIMITED',
    ownedBy: ['services/currency-enforcement-service.ts'],
    evidence: [
      'services/currency-enforcement-service.ts — getBankOfCanadaNoonRateWithProvenance returns BocRateResult with truthful source/cacheStatus',
      'services/__tests__/currency-enforcement-service.test.ts — asserts cached-fallback path returns source `bank_of_canada_cached`, cacheStatus `stale-fallback`',
    ],
    targetWave: 7,
    notes:
      'Fresh Valet fetches are labelled `bank_of_canada`; cached fallbacks are labelled `bank_of_canada_cached`. ' +
      'Downstream persistence must record `provenance.source` alongside the numeric rate.',
  },

  // ------------------------------------------------------------------------
  // Demo profile (physically separated as of Wave 0 §3 remediation)
  // ------------------------------------------------------------------------
  {
    id: 'UE-DEMO-SEPARATE-PACKAGE',
    title: 'Demo runtime is a separate npm package',
    state: 'REAL',
    ownedBy: [
      'apps/union-eyes-demo/',
      'apps/union-eyes/lib/config/env-validation.ts',
      'apps/union-eyes/lib/runtime/environment.ts',
    ],
    evidence: [
      'apps/union-eyes/lib/config/env-validation.ts — UE_DEMO_PROFILE, NEXT_PUBLIC_UE_DEMO_PROFILE, UE_DEMO_ORG_ID, NEXT_PUBLIC_UE_DEMO_ORG_SLUG all typed z.never().optional(); operational package refuses to boot when any is set',
      'apps/union-eyes/lib/runtime/environment.ts — UeEnvironment omits "demo"; UeDeploymentType omits "cupe4373-demo"; UeFeatureProfile omits "cupe4373"',
      'apps/union-eyes/app/api/health/route.ts — checkBackend() honours only generic demo/deployment tokens; no customer-branded feature-profile match',
    ],
    targetWave: 0,
    notes:
      'The operational package (@nzila/union-eyes) contains no customer-specific demo code. Demo fixtures, personas, ' +
      'navigation, and reference templates live exclusively in @nzila/union-eyes-demo. Boundary enforcement is the ' +
      'zod env schema (fail-closed at process start).',
  },

  // ------------------------------------------------------------------------
  // Build-time isolation (Wave 0 §8 — physically separated as of §3 remediation)
  // ------------------------------------------------------------------------
  {
    id: 'UE-BUILD-OPERATIONAL-ISOLATION',
    title: 'Operational build carries no customer-specific demo content',
    state: 'REAL',
    ownedBy: [
      'apps/union-eyes/lib/dashboard/role-experience.ts',
      'apps/union-eyes/lib/config/env-validation.ts',
      'apps/union-eyes/lib/runtime/environment.ts',
      'apps/union-eyes/components/sidebar.tsx',
      'apps/union-eyes/app/[locale]/dashboard/layout.tsx',
      'tooling/reality/operational-build-scan.ts',
    ],
    evidence: [
      'apps/union-eyes/lib/dashboard/role-experience.ts — CUPE4373_DEMO_* constants, readRuntimeMarker, isCupe4373DemoRuntime, and demo-branch helpers removed. Navigation returns only the operational default.',
      'apps/union-eyes/components/sidebar.tsx / app/[locale]/dashboard/layout.tsx — no isCupeDemo prop, no demo badge, no demo navigation branches.',
      'apps/union-eyes/components/auth/cupe4373-persona-picker.tsx and components/home/portal-home.tsx — DELETED.',
      'apps/union-eyes/lib/config/env-validation.ts — UE_DEMO_* env vars typed z.never().optional(); boot fails if any is set.',
      'apps/union-eyes/lib/runtime/environment.ts — UeEnvironment, UeDeploymentType, UeFeatureProfile enums omit demo/cupe4373 members.',
      'reports/wave-0-artifact-proof.operational.json / wave-0-artifact-proof.md — physical proof of the two-package split.',
      'apps/union-eyes/next.config.ts — outputFileTracingExcludes hard-blocks @vercel/nft from walking into the sibling union-eyes-demo package via pnpm workspace symlinks (Wave 0 Task F).',
      'reports/operational-build-demo-scan.json / .md — Wave 0 Task F verification: production build (`pnpm --filter @nzila/union-eyes build` after removing demo env pollution from .env.local) scanned with `pnpm reality:build-scan:with-bundle` produces 0 bundle hits (down from 6 pre-fix).',
      'reports/phase0/task-j/smoke.json — Wave 0 Task J live proof: image nzilacanadaacr.azurecr.io/nzila-os-union-eyes@sha256:73b4b7bd61909a7f8e484b5244840a2ea05a62838e9494b41a859df46e8aa811 (tags task-j-b328b38c4, staging-latest) built via ACR run cx6x with DOCKER_BUILDKIT=1, deployed to Container App nzila-os-union-eyes-staging revision --0000090 (Active, Healthy, Running). Live /api/version reports gitSha=b328b38c4b1e…, releaseId=wave0-task-j, demoProfile=null, featureProfile=internal.',
      'reports/phase0/task-j/README.md — full Task J trail (§11 build, §12 proof, §13 staging baseline, §14 deploy).',
    ],
    targetWave: 0,
    notes:
      'CORRECTED 2026-07-21 (see docs/union-eyes/reality-remediation/23_WAVE_0_CORRECTION.md). ' +
      'The prior allowlist model has been retired. Operational package now physically excludes customer-specific ' +
      'demo modules and rejects UE_DEMO_* env vars at boot via the zod schema. Any regression is caught at the ' +
      'boundary (env validation) or at compile time (removed types), not by a runtime scanner allowlist. ' +
      'Task F (bundle proof) additionally verified via next.config outputFileTracingExcludes plus a clean ' +
      '`pnpm reality:build-scan:with-bundle` after a full production build. ' +
      'Task J (2026-07-21) closes the loop end-to-end: the operational image was rebuilt cleanly in ACR (run ' +
      'cx6x, digest sha256:73b4b7bd6190…) and deployed to nzila-os-union-eyes-staging revision --0000090. ' +
      'The live /api/version endpoint reports gitSha=b328b38c4b1e…, featureProfile=internal, demoProfile=null — ' +
      'proving the runtime environment on staging carries no customer-fixture footprint.',
  },

  // ------------------------------------------------------------------------
  // Dashboard surfaces returning HTTP 404 (Wave 0 §7 reconciliation)
  // ------------------------------------------------------------------------
  {
    id: 'UE-DASH-REPORTS-INDEX',
    title: 'Reports dashboard index (/dashboard/reports) — REMOVED',
    state: 'REMOVED',
    ownedBy: [],
    evidence: [
      'app/[locale]/dashboard/reports/page.tsx — DELETED (Wave 0 Task G)',
      'app/[locale]/dashboard/reports/layout.tsx — DELETED (Wave 0 Task G)',
      'lib/dashboard/role-experience.ts — three "Institutional Intelligence Reports" nav entries REMOVED (staff/executive/governance) plus three /dashboard/reports allowed-prefix entries REMOVED',
      'components/sidebar.tsx — /dashboard/reports iconsByHref entry REMOVED',
      'components/dashboards/federation-dashboard.tsx — Reports quick-action tile REMOVED (the component itself was later deleted as unmounted UI)',
      'apps/union-eyes/lib/reality/__tests__/route-reconciliation.test.ts — new Task G invariant asserts no advertised nav href resolves to a pure notFound() page',
    ],
    targetWave: 5,
    notes:
      'CORRECTED 2026-07-21 (Wave 0 Task G, see docs/union-eyes/reality-remediation/23_WAVE_0_CORRECTION.md §4). ' +
      'The prior policy left the nav entries in place so the surface would "re-appear the moment the target-wave ' +
      'implementation lands". That policy created a permanent dead-link in every staff/executive/governance ' +
      'dashboard. Task G reverses it: no dead nav, no dead page. When the reports surface returns in a later wave ' +
      'it MUST be re-added by adding both the page file and the nav entries in the same commit, gated by a Task G ' +
      'invariant that forbids advertising a route whose page body reduces to notFound().',
  },
  {
    id: 'UE-DASH-DEBUG',
    title: 'Developer debug page (/dashboard/debug) — dev-only',
    state: 'DISABLED',
    ownedBy: ['app/[locale]/dashboard/debug/page.tsx'],
    evidence: [
      'app/[locale]/dashboard/debug/page.tsx:26 — process.env.NODE_ENV === "production" → notFound() (HTTP 404)',
      'app/[locale]/dashboard/debug/layout.tsx — auth guard requires System Admin (level 200) even in dev',
    ],
    targetWave: 0,
    notes: 'Deliberately never advertised in navigation. HTTP 404 in every deployed environment.',
  },
  {
    id: 'UE-DEV-SENTRY-EXAMPLE',
    title: 'Sentry example page (/sentry-example-page) — REMOVED',
    state: 'REMOVED',
    ownedBy: [],
    evidence: [
      'app/sentry-example-page/page.tsx — DELETED: a development-only page that answered 404 in every deployed environment and existed only to throw a test error.',
    ],
    targetWave: 0,
    notes: 'Sentry SDK wiring is validated by the SDK configuration, not by a page that ships in the bundle.',
  },

  // ------------------------------------------------------------------------
  // Wave 1 Phase A — Deadline Engine (durable reminder outbox)
  //
  // CORRECTION 2026-07-21 (after over-claim in commit 32de2ef67):
  //   The five broad capabilities below (CORE, REMINDERS, DELIVERY,
  //   OVERDUE, RECOVERY) were briefly marked PROVEN_IN_STAGING. That
  //   state string is not even a member of CapabilityState — the edit
  //   was type-broken — and, more importantly, the underlying evidence
  //   only covered the worker/provider slice.
  //
  //   The broad capabilities are restored to LIMITED. Four NARROW
  //   proven-slice capabilities have been added below to record exactly
  //   what the live-staging run of 2026-07-21 actually established:
  //     - UE-DEADLINE-WORKER-CLAIM
  //     - UE-DEADLINE-EXECUTION-PERSISTENCE
  //     - UE-DEADLINE-PROVIDER-ACCEPTANCE
  //     - UE-DEADLINE-DIRECT-DEAD-LETTER
  //
  //   NOT proven and therefore still LIMITED at broad level:
  //     - real deadline creation via app service (bypassed — rows inserted directly)
  //     - reminder calculation (scheduler service never invoked)
  //     - rescheduling / cancellation / stale-suppression
  //     - overdue detector transitioning an ACTIVE deadline to OVERDUE
  //     - recipient resolution (email fields set by hand)
  //     - retry / backoff / lease-recovery / restart recovery
  //     - concurrent-claim safety (single worker in test)
  //     - bounce-webhook reconciliation
  //     - timezone / DST battery
  //     - tenant isolation via application identities (test used privileged DB role)
  //     - real scheduled invocation (manual curl, not scheduler)
  // ------------------------------------------------------------------------
  {
    id: 'UE-CASE-DEADLINE-MANAGEMENT',
    title: 'Staff-entered case and grievance deadline management',
    state: 'LIMITED',
    ownedBy: ['lib/cases/case-deadlines.ts', 'app/api/cases/[caseId]/deadlines/route.ts', 'components/claims/case-deadlines.tsx'],
    evidence: ['lib/cases/case-deadlines.pglite.test.ts — actual PostgreSQL persistence, optimistic conflict, authority refusals, mandatory-audit rollback and terminal-record retention', 'db/__tests__/case-procedure-sources.postgres.test.ts — bounded owned native primary/formal creation, overdue handlers, current-recipient scheduling, cancellation/concurrency and controlled-provider recovery; no current staging qualification'],
    targetWave: 0,
    notes: 'Owner-required base capability. Manual due dates, rescheduling, completion and cancellation require handler eligibility plus explicit kernel draft-action/internal-case/member-disclosure authority. Dates use the organization zone; no legal filing-date calculation. Current source schedules both primary-case and formal-grievance reminders transactionally, subject to current recipient authority and archived/review/confirmation/delivery holds. Bounded owned native checks exercise the actual services, SQL and workers with controlled storage/provider/framework ports. Fresh current-candidate, scheduled-provider and serving/staging qualification remain pending; this entry does not claim deployed acceptance.',
  },
  {
    id: 'UE-DEADLINE-CORE',
    title: 'Deadline engine — core outbox schema',
    state: 'LIMITED',
    ownedBy: [
      'migrations/0045_union_eyes_deadline_engine.sql',
      'apps/union-eyes/db/schema/deadline-engine-schema.ts',
    ],
    evidence: [
      'migrations/0045_union_eyes_deadline_engine.sql — deadline_reminders, deadline_reminder_executions (append-only), deadline_audit_events (append-only), lease/fence indexes, tenant-isolation RLS',
      'apps/union-eyes/db/schema/deadline-engine-schema.ts — Drizzle mirror + typed enums',
      'reports/phase0/wave-1-phase-a/migration-0045-apply.log — migration 0045 applied to staging (nzila-staging-db) 2026-07-21T18:40Z; 3 tables + 3 immutability triggers verified',
    ],
    targetWave: 1,
    notes:
      'LIMITED: schema + immutability triggers are live on staging, but migration 0045 was applied MANUALLY with psql and is not yet recorded in the governed migration ledger. Application-level FK-integrity for source_deadline_id (polymorphic) is enforced only by convention — no service-level guard tested. Not yet proven end-to-end via the deadline-creation service path.',
  },
  {
    id: 'UE-DEADLINE-REMINDERS',
    title: 'Deadline engine — reminder scheduler',
    state: 'LIMITED',
    ownedBy: [
      'apps/union-eyes/lib/deadline-engine/reminder-scheduler.ts',
      'apps/union-eyes/lib/deadline-engine/recipient-resolver.ts',
    ],
    evidence: [
      'apps/union-eyes/lib/deadline-engine/reminder-scheduler.ts — atomic cancel-then-insert transaction; pending-uniqueness partial index prevents duplicates on reschedule',
      'apps/union-eyes/lib/deadline-engine/recipient-resolver.ts — snapshot resolution against grievances (grievor + assigned officer); tenant check via grievance.organizationId',
    ],
    targetWave: 1,
    notes:
      'LIMITED: scheduler code + partial index are in place, but the 2026-07-21 staging run did NOT invoke the scheduler service — it inserted deadline_reminders rows directly. Reminder calculation, rescheduling, cancellation, stale-suppression, timezone handling, and DST behaviour remain UNPROVEN in staging.',
  },
  {
    id: 'UE-DEADLINE-DELIVERY',
    title: 'Deadline engine — worker + at-least-once delivery',
    state: 'LIMITED',
    ownedBy: [
      'apps/union-eyes/lib/deadline-engine/reminder-worker.ts',
      'apps/union-eyes/lib/deadline-engine/email-adapter.ts',
      'apps/union-eyes/app/api/cron/deadline-reminders/route.ts',
    ],
    evidence: [
      'apps/union-eyes/lib/deadline-engine/reminder-worker.ts — FOR UPDATE SKIP LOCKED claim, lease/fence, retry with attempt increment, dead-letter after max_attempts, structured WorkerRunResult (never a boolean)',
      'apps/union-eyes/lib/deadline-engine/email-adapter.ts — Resend wrapper distinguishing transient (408/409/425/429/5xx, ECONNRESET, ETIMEDOUT) vs permanent failures',
      'apps/union-eyes/app/api/cron/deadline-reminders/route.ts — cron-authenticated endpoint invoking runDeadlineReminderWorker()',
    ],
    targetWave: 1,
    notes:
      'LIMITED: the worker end (claim → provider acceptance → execution write → audit) is proven by the narrow slice capabilities below. But retry classification, backoff, concurrent-claim safety (2+ workers), lease-recovery, and restart-recovery are all UNPROVEN in staging.',
  },
  {
    id: 'UE-DEADLINE-OVERDUE',
    title: 'Deadline engine — overdue detector',
    state: 'LIMITED',
    ownedBy: ['apps/union-eyes/app/api/cron/deadline-overdue/route.ts'],
    evidence: [
      'apps/union-eyes/app/api/cron/deadline-overdue/route.ts — scans grievance_deadlines for past-due rows without an in-flight overdue reminder; enqueues offset=0 reminders with reminder_kind=overdue; emits overdue.detected audit event',
    ],
    targetWave: 1,
    notes:
      'LIMITED: overdue processor code exists, but the 2026-07-21 staging run did NOT exercise it. The "overdue" scenario manually inserted a reminder row with reminder_kind=overdue rather than transitioning a real ACTIVE deadline to OVERDUE via the processor. Overdue detection, escalation, and pre-deadline reminder cancellation remain UNPROVEN.',
  },
  {
    id: 'UE-DEADLINE-RECOVERY',
    title: 'Deadline engine — lease recovery + append-only audit',
    state: 'LIMITED',
    ownedBy: [
      'apps/union-eyes/lib/deadline-engine/reminder-worker.ts',
      'apps/union-eyes/lib/deadline-engine/audit.ts',
      'migrations/0045_union_eyes_deadline_engine.sql',
    ],
    evidence: [
      'reminder-worker.ts — recovery pass: claimed rows whose lease_expires_at has passed transition back to pending with attempt_count preserved; emits reminder.lease_recovered',
      'migrations/0045 — trg_deadline_reminder_executions_immutable and trg_deadline_audit_events_immutable triggers reject UPDATE/DELETE; append-only enforced at DB layer',
      'audit.ts — AuditMetadataSchema rejects PII/secret keys (message_body, recipient_email, api_key, authorization)',
      'reports/phase0/wave-1-phase-a/migration-0045-apply.log — CREATE TRIGGER trg_deadline_reminder_executions_immutable + trg_deadline_audit_events_immutable executed on staging',
    ],
    targetWave: 1,
    notes:
      'LIMITED: immutability triggers are installed on staging. Lease recovery, restart recovery, retry+backoff on transient failures, and true concurrent-claim safety (2+ workers racing for the same row) are all UNPROVEN. The 2026-07-21 D3 dead-letter used max_attempts=1 and proves only immediate permanent-failure transition, not exhaustion after backoff.',
  },

  // -- Narrow proven-slice capabilities (added by 2026-07-21 correction) ----
  {
    id: 'UE-DEADLINE-WORKER-CLAIM',
    title: 'Deadline engine — worker claim under FOR UPDATE SKIP LOCKED',
    state: 'LIMITED',
    ownedBy: ['apps/union-eyes/lib/deadline-engine/reminder-worker.ts'],
    evidence: [
      'reminder-worker.ts — SELECT ... FOR UPDATE SKIP LOCKED claim loop with lease token + fence write',
      'reports/phase0/wave-1-phase-a/cron-run-1.json — single worker (deadline-worker-bba17019) atomically claimed 2 due rows and released 0 on lease expiry',
      'reports/phase0/wave-1-phase-a/d1-scenario.json — reminder.claimed audit event with actor_id=deadline-worker-bba17019, attempt_number=1',
    ],
    targetWave: 1,
    notes:
      'LIMITED: proven for a single worker claiming multiple due rows in one tick. Two concurrent workers racing the same row (real safety test) is NOT proven.',
  },
  {
    id: 'UE-DEADLINE-EXECUTION-PERSISTENCE',
    title: 'Deadline engine — append-only execution rows',
    state: 'LIMITED',
    ownedBy: [
      'apps/union-eyes/lib/deadline-engine/reminder-worker.ts',
      'migrations/0045_union_eyes_deadline_engine.sql',
    ],
    evidence: [
      'reports/phase0/wave-1-phase-a/d1-scenario.json — deadline_reminder_executions row: attempt_number=1, outcome=sent, provider=resend, duration_ms=187',
      'reports/phase0/wave-1-phase-a/d3-failure.json — permanent-failure execution row written before dead_lettered transition',
      'migrations/0045 — trg_deadline_reminder_executions_immutable installed and verified on staging DB',
    ],
    targetWave: 1,
    notes:
      'LIMITED: proven that the worker writes append-only executions on both success and permanent-failure paths. Immutability trigger REJECTION of UPDATE/DELETE was not exercised in the run — only its installation was verified.',
  },
  {
    id: 'UE-DEADLINE-PROVIDER-ACCEPTANCE',
    title: 'Deadline engine — provider acceptance via Resend',
    state: 'LIMITED',
    ownedBy: ['apps/union-eyes/lib/deadline-engine/email-adapter.ts'],
    evidence: [
      'reports/phase0/wave-1-phase-a/cron-run-1.json — 2 requests to Resend accepted synchronously; 2 provider_message_ids returned',
      'reports/phase0/wave-1-phase-a/d1-scenario.json — provider_message_id 86985eaf-0e9b-416c-8e0b-2619ab703239 captured',
      'reports/phase0/wave-1-phase-a/d2-bounce-scenario.json — provider_message_id b9f30817-e031-4cd4-811a-72d00a6321c4 captured (bounce sandbox — accepted synchronously; actual bounce webhook NOT verified)',
    ],
    targetWave: 1,
    notes:
      'LIMITED: proves the app can call Resend from the deployed staging image and persist the returned provider_message_id. Does NOT prove terminal delivery, bounce reconciliation, or webhook authenticity — those require a controlled inbox + verified webhook fixtures.',
  },
  {
    id: 'UE-DEADLINE-DIRECT-DEAD-LETTER',
    title: 'Deadline engine — immediate dead-letter on synchronous permanent failure',
    state: 'LIMITED',
    ownedBy: ['apps/union-eyes/lib/deadline-engine/reminder-worker.ts'],
    evidence: [
      'reports/phase0/wave-1-phase-a/d3-failure.json — reminder 4f000d24 with malformed recipient: attempt_count reached max_attempts=1, status transitioned to dead_letter, last_error_code=resend_no_message_id, reminder.dead_lettered audit event with reason=permanent_failure',
    ],
    targetWave: 1,
    notes:
      'LIMITED: proves the direct permanent-failure branch when max_attempts=1. Retry classification, exponential backoff, exhaustion-after-retries, manual replay, and lease-based recovery are all UNPROVEN in staging.',
  },

  // ------------------------------------------------------------------------
  // Member Dues Portal — truth reconciliation
  //
  // CORRECTION: the member-facing dues portal previously (a) queried
  // platform-level billing tables (platformCostLedgerEntries /
  // platformPayments — Nzila's own SaaS billing ledger, unrelated to union
  // member dues) instead of the native per-member dues ledger, (b) ignored
  // the authenticated userId and scoped some reads by organization only,
  // leaking cross-member payment/deduction data, (c) fabricated a fake
  // "healthy" balance ($0, active, next-due-in-30-days) on any load error
  // instead of surfacing failure, and (d) never persisted submitted
  // deduction-issue reports despite returning a fabricated success ack.
  // Native dues calculation, scheduling, and automated reminders remain
  // explicitly out of scope (non-blocking, optional) — the requirement
  // enforced here is that whatever balance/history/issue data IS shown to
  // a member is real, correctly scoped, and honestly absent when it can't
  // be loaded.
  //
  // OWNER DECISION (closed): dues and per-capita remittances are handled in
  // an external system. Union Eyes reflects the data it holds, read-only, and
  // at best: it does not collect, calculate, remit, reconcile, submit or
  // export dues, and it does not build a dues or remittance ledger of its own.
  // A dues or remittance screen is therefore either a reflection of rows that
  // exist (with an honest empty or failed state) or it is absent.
  // ------------------------------------------------------------------------
  {
    id: 'UE-DUES-PORTAL-BALANCE',
    title: "Member dues portal — balance summary (member's own view)",
    state: 'REAL',
    ownedBy: [
      'app/api/dues/balance/route.ts',
      'components/dues/dues-payment-portal.tsx',
      'db/schema/dues-finance-schema.ts',
    ],
    evidence: [
      'app/api/dues/balance/route.ts — computes balance from member_dues_ledger (charges − payments − credits − adjustments − write_offs) scoped by authenticated userId + organizationId, filtered to status=posted only',
      'app/api/dues/balance/route.ts — availability requires postedCount > 0 from the SAME status=posted aggregate query; a member whose only ledger activity is pending, reversed, or voided (zero posted rows) returns { available: false } exactly like a member with zero rows at all — "NO DATA != ZERO BALANCE" is never satisfied by non-authoritative activity',
      'app/api/__tests__/dues-balance.route.test.ts — 8 tests prove: missing auth context → available:false; zero ledger rows → available:false; pending-only rows → available:false; reversed-only rows → available:false; voided-only rows → available:false; posted rows summing to zero → genuine available:true/paid_up/$0; posted positive net → owing; posted payments exceeding posted charges → credit',
      'components/dues/dues-payment-portal.tsx — removed the catch-block that fabricated a $0/"active" balance on fetch failure; renders a distinct "no dues data on file" state (balance.available === false) versus a genuine fetch-error state (loadError)',
      'Balance sign convention is not invented in the read endpoint — it matches the two production writers of member_dues_ledger: app/api/portal/dues/pay/route.ts and app/api/dues/arrears/[id]/payment/route.ts, both of which store payment/credit/adjustment/write_off as positive magnitudes that reduce balance, and both of which scope balance calculation to status=posted (which already excludes pending/reversed/voided rows — no separate reversal-handling branch is required)',
      '`asOf` is documented and tested as calculation/query time, not a source-synchronization timestamp; the UI label reads "Balance calculated {date}" (not "Last synchronized") across all 6 locales to avoid implying a sync event that never occurred',
    ],
    targetWave: 0,
    notes:
      'Replaces the prior implementation, which read organization-level platform billing ledger data (platformCostLedgerEntries) and hardcoded membershipStatus/lastPaymentDate/nextDueDate. Dues scheduling ("next deduction expected") is intentionally not shown — no real per-member dues-rate/schedule table exists; this is a non-blocking, optional capability, not a truth defect. The response contract is a discriminated union (`available: true | false`) so a future `source: "integration"` provenance (an external, authoritative dues/membership system) can be added without re-introducing ambiguity between "no data" and "zero balance" — no such integration is implemented or fabricated today. If an integration source later provides a genuine synchronization timestamp, it must be exposed as a distinct field (e.g. `sourceUpdatedAt`) rather than overloading `asOf`.',
  },
  {
    id: 'UE-DUES-PORTAL-PAYMENT-HISTORY',
    title: 'Member dues portal — payment history',
    state: 'REAL',
    ownedBy: ['app/api/dues/payment-history/route.ts', 'app/api/dues/receipt/[id]/route.ts'],
    evidence: [
      'app/api/dues/payment-history/route.ts — queries member_dues_ledger filtered by transactionType=payment, userId, and organizationId (previously queried platformPayments with no userId scoping — a cross-member data leak)',
      'app/api/dues/receipt/[id]/route.ts — receipt lookup now scoped by id + organizationId + userId against member_dues_ledger (previously platformPayments, org-scoped only)',
    ],
    targetWave: 0,
    notes:
      'Receipt route returns the ledger entry as JSON, not a rendered PDF — a known, accepted, lower-priority gap distinct from the truth-fabrication issue this entry addresses.',
  },
  {
    id: 'UE-DUES-PORTAL-ISSUE-REPORTING',
    title: 'Member dues portal — deduction issue reporting',
    state: 'REAL',
    ownedBy: ['app/api/dues/issues/route.ts'],
    evidence: [
      'app/api/dues/issues/route.ts — persists to member_dues_issues via db.insert(); previously returned a fabricated success acknowledgement (crypto.randomUUID() id) with no database write at all',
    ],
    targetWave: 0,
  },
  {
    id: 'UE-DUES-PORTAL-DEDUCTIONS',
    title: 'Member dues portal — payroll deduction history',
    state: 'REAL',
    ownedBy: ['app/api/dues/deductions/route.ts'],
    evidence: [
      'app/api/dues/deductions/route.ts — userId now sourced from the authenticated withApi context; previously read from a client-supplied ?userId= query parameter, allowing any authenticated member to view another member\'s deduction records (IDOR)',
    ],
    targetWave: 0,
  },
  {
    id: 'UE-DUES-DIRECT-PAYMENT',
    title: 'Member dues portal — direct Stripe payment / autopay / saved payment methods',
    state: 'DISABLED',
    ownedBy: [
      'app/api/dues/create-payment-intent/route.ts',
      'app/api/dues/payment-methods/route.ts',
    ],
    evidence: [
      'components/dues/dues-payment-portal.tsx — reflects the member ledger only: it renders no payment form and no payment-method manager (both components were removed with the unmounted UI)',
      'app/api/dues/autopay/route.ts — confirmed does not exist (404)',
      'app/api/dues/payment-methods/[id]/route.ts (DELETE) and .../set-default/route.ts (POST) — confirmed do not exist (404)',
      'Settlement is refused: SYSTEM holds zero authority over dues_transactions and member_dues_ledger (ZERO_SYSTEM_MUTATION_TABLES), the verified Stripe webhook answers 501 for every member dues event with no database effect, and the native proof shows the database refuses the settlement writer run as SYSTEM (scripts/bootstrap-v2/launch-defects-native.test.ts). Member dues collection is NOT initial launch scope: the initiation routes answer 501, and UE_MEMBER_DUES_PAYMENTS=1 no longer switches them on: no source names the merchant account or records the member consent to disclose the organization and member ids to the processor (lib/dues/member-dues-flag.ts)',
    ],
    targetWave: 0,
    notes:
      'DISABLED, DORMANT. Owner decision (closed): dues are handled in an external system and Union Eyes reflects data at best, so member dues collection is not to be enabled and no member payment UI is to be built. The server-owned initiation (create-payment-intent, portal/dues/pay) remain implemented and off; no deployment flag switches initiation on. Webhook settlement into member_dues_ledger is unavailable (501), and the database denies it to SYSTEM.',
  },

  // ------------------------------------------------------------------------
  // Deadline continuity remediation (UE_DEADLINE_CONTINUITY) —
  // fix/deadline-continuity. Closes the representative-transition gap the
  // Wave 1 Phase A inventory explicitly flagged: reminder recipients are
  // snapshotted at schedule time and never re-resolved, so a grievance
  // reassignment left the outgoing representative as the reminder
  // recipient and the successor received nothing.
  // ------------------------------------------------------------------------
  {
    id: 'UE-DEADLINE-ASSIGNMENT-CONTINUITY',
    title: 'Deadline engine — recipient continuity across representative reassignment',
    state: 'LIMITED',
    ownedBy: [
      'apps/union-eyes/lib/deadline-engine/assignment-sync.ts',
      'apps/union-eyes/lib/deadline-engine/reminder-worker.ts',
      'apps/union-eyes/app/api/grievances/[id]/assign/route.ts',
    ],
    evidence: [
      'app/api/grievances/[id]/assign/route.ts — PATCH updates grievances.unionRepId and inserts a durable deadline_reassignment_convergence task in the SAME transaction (via the tx handle from withRLSContext), then attempts convergence immediately; previously the route never touched the deadline engine at all',
      'lib/deadline-engine/assignment-sync.ts — requestAssignmentConvergence()/processAssignmentConvergence()/sweepPendingAssignmentConvergence() close the partial-handoff risk at module level: an assignment change inserts deadline_reassignment_convergence in the caller transaction. The task stays "pending" (never a terminal failure) across attempts; refreshDeadlineRemindersForGrievance() reschedules every non-completed grievance_deadlines row and is idempotent (cancel-then-insert). Root migrations/0049 is not the tenant-isolation authority: its PUBLIC policy matches every row when app.current_org_id is empty. Scoped 0019 is the fail-closed source closure and is not staging proof',
      'lib/deadline-engine/reminder-worker.ts — runDeadlineReminderWorker() sweeps pending convergence tasks on every periodic run (sweepPendingAssignmentConvergence), so a handoff that failed to fully converge in-request (deadline N of M failed to reschedule) is retried automatically without requiring a human to re-hit the assign endpoint',
      'lib/deadline-engine/reminder-worker.ts — a dispatch-time revalidation query runs immediately before every delivery attempt: a reminder whose source deadline is now completed, or whose assigned_officer recipient no longer matches grievances.unionRepId, is fail-closed suppressed (status=cancelled, execution outcome=skipped_cancelled, audit event reminder.superseded_at_dispatch) instead of being sent — closing the race where a rep change or completion happens between claim and dispatch, up to leaseMs=60s later',
      'lib/deadline-engine/reminder-worker.ts — the reminder deep link is now built from the deadline\'s actual grievance_id (resolved via the same revalidation query), not the deadline row\'s own id; the prior default builder used source_deadline_id as if it were the grievance id',
      'migrations/0048_union_eyes_deadline_continuity_audit_events.sql — extends the deadline_audit_events.event_type CHECK constraint with reminder.recipients_refreshed and reminder.superseded_at_dispatch',
      'apps/union-eyes/db/migrations-cache/0019_deadline_reassignment_convergence.sql — canonical create-or-close for deadline_reassignment_convergence: drops the 0049 PUBLIC fallback, installs 0010 direct-org policies with FORCE RLS, grants SELECT/INSERT to union_eyes_runtime and SELECT/UPDATE to union_eyes_system, and rejects a later replay of the 0049 policy. Source-tested on PGlite. Not applied to staging by this change, and not a runtime isolation pass',
      'lib/deadline-engine/__tests__/assignment-sync.test.ts, reminder-worker.test.ts, grievance-continuity.integration.test.ts, app/api/__tests__/grievances-assign.route.test.ts — full test coverage for the reassignment-refresh path, the durable convergence task lifecycle (request/process/sweep, idempotent retry, never-strands-the-handoff), the dispatch-time suppression matrix (deadline completed / stale officer / missing source) and the deep-link fix',
    ],
    targetWave: 1,
    notes:
      'LIMITED, not REAL: the fix closes the recipient-continuity gap at the module level with unit + mock-level integration test coverage, matching the same evidentiary standard as the sibling UE-DEADLINE-* entries above. It has NOT been proven against a live staging database (no equivalent of the 2026-07-21 D1-D3 staging runs exists yet for the reassignment scenario, nor for the convergence-task retry path under real concurrent load) — true concurrent-worker races, real RLS tenant isolation at the SQL layer, and an actual successor inbox receiving the email are unproven. Claim deadlines (claim_deadlines table) are explicitly OUT OF SCOPE for this fix — see UE-CLAIM-DEADLINES-SURFACE below.',
  },
  {
    id: 'UE-CLAIM-DEADLINES-SURFACE',
    title: 'Claim deadlines (claim_deadlines table) — listed on Priorities, with no recipients, reminders, completion or extension',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [
      'apps/union-eyes/db/schema/deadlines-schema.ts',
      'apps/union-eyes/db/schema/domains/claims/deadlines.ts',
    ],
    evidence: [
      'db/schema/domains/claims/deadlines.ts — defines a fully-formed claim_deadlines table (deadlineRules, deadlineExtensions sidecar tables, its own organizationId FK) distinct from grievance_deadlines',
      'lib/deadline-engine/recipient-resolver.ts — resolveGrievanceDeadlineRecipients() explicitly throws "not yet supported (Phase A grievance-only)" when sourceTable === "claim_deadlines"',
      'lib/cases/deadline-window.ts (lib/cases/deadline-window.pglite.test.ts) — app/api/deadlines/overdue and upcoming list pending claim deadlines only on cases the canonical kernel lets the caller read (member-visible decisions see only the member-visible type); the generic own-rows collection they replaced refused every caller because claim_deadlines has no owner column. app/api/deadlines/route.ts remains the generic CRUD collection of claim_deadlines (steward write floor, no case relationship) and dashboard/route.ts summarises them; app/api/deadlines/[id]/complete and /extend were the generic item handler under those names (a DELETE deleted the deadline) and now answer 501 (app/api/__tests__/retired-routes.route.test.ts)',
      'components/priorities/priorities-console.tsx, served by app/[locale]/dashboard/priorities and listed as "Priorities" in components/workspace/workspace-config.ts, lists the overdue and upcoming claim deadlines; nothing in the application creates, completes, extends or sends a reminder for a claim deadline',
    ],
    targetWave: 99,
    notes:
      'Classification: the table is reachable through the Priorities console and the deadline dashboard (read) and through the generic create route, so it is a SEPARATE_SUPPORTED_SURFACE_REQUIRES_REMEDIATION and is no longer latent or unexposed. It has no recipient resolution, no reminder scheduling, no continuity-on-reassignment and no completion or extension, so it stays NOT_IMPLEMENTED for those; the two item routes that suggested otherwise are retired. It is kept OUT of the grievance-continuity fix in this PR, and it must be given that operational treatment, or its listing removed from Priorities, before overall SaaS readiness can pass.',
  },
  {
    id: 'UE-CLAIM-ANONYMOUS-FILING',
    title: 'Claims — opt-in anonymous filing, member identity withheld from readers who are not representing the member',
    state: 'LIMITED',
    ownedBy: [
      'apps/union-eyes/lib/cases/claim-identity.ts',
      'apps/union-eyes/components/claims/new-claim-form.tsx',
      'apps/union-eyes/backend/grievances/migrations/0010_claims_is_anonymous_default_false.py',
    ],
    evidence: [
      'components/claims/new-claim-form.tsx — an unticked-by-default "File anonymously" checkbox; the intake POST carries isAnonymous=false unless the member ticks it (components/claims/new-claim-form.test.tsx)',
      'lib/cases/claim-identity.ts — claimIdentitySelect() gates memberId, memberName, memberEmail and memberPhone in SQL: shown when is_anonymous IS FALSE, to the filer, or to a principal with a live, non-recused creator/owner/assignee/represented_member relationship to the case; NULL for everyone else (collaborators, mandates, delegations, emergency grants, other organizations). Unknown flag values count as anonymous',
      'Applied to every claim read that returns the member: lib/cases/claim-detail-query.ts (GET /api/claims/{id}), app/api/cases/route.ts (GET list), app/api/cases/[caseId]/route.ts, app/api/workbench/assigned/route.ts; lib/services/case-timeline-service.ts no longer puts the name of an anonymous filer into staff dashboard signals; lib/data-export-import.ts already omitted memberId for anonymous rows',
      'lib/cases/claim-identity.pglite.test.ts — real SQL on PGlite: filer, assignee, creator and owner see the member; collaborator, recused, revoked, expired, other-organization and unrelated readers get NULL identity with isAnonymous=true',
      'Defaults are opt-in everywhere: Django model + grievances 0010 (physical DEFAULT false, guarded, reversible), Drizzle schema, lib/validation.ts, @nzila/cupe-vocabulary intake schema, POST /api/claims and POST /api/cases',
    ],
    targetWave: 1,
    notes:
      'LIMITED, not REAL: source- and PGlite-proven only; 0010 has not been applied to staging, and no deployed browser session has filed an anonymous claim. Existing rows are not rewritten: rows stored with is_anonymous=true while no screen offered the choice (the old physical default) are now treated as anonymous, which hides identity from collaborators and oversight readers but never exposes it. Resetting those historical rows is an owner decision with its own change record. Not covered: identity inside free-text fields (description, witness details, attachments) is not redacted, and the member is told only that the representatives directly handling the case see their name.',
  },

  // ------------------------------------------------------------------------
  // Phase 3A capability registry reality audit (2026-08-31) — findings
  // discovered while classifying the 5 NOT_IMPLEMENTED cron entries above.
  // Not implemented/repaired here — flagged with evidence for a dedicated,
  // reviewed follow-up given the financial/notification blast radius.
  //
  // PRODUCT-BOUNDARY CORRECTION (2026-08-31, post-audit): Union Eyes does
  // not need to become a replacement dues-management system. Native
  // multi-tenant dues calculation and automated dues reminders (the two
  // entries immediately below) are OPTIONAL, NON-BLOCKING capabilities —
  // see `readinessImpact`/`disposition` on each. The member-facing dues
  // portal remains REQUIRED to be truthful regardless: it must never
  // display fabricated balances/dates, and must honestly distinguish "no
  // dues data on file" from "$0 owed" when a specialist external
  // dues/membership system is authoritative instead of Union Eyes' native
  // ledger. That truth-contract work is tracked separately (PR #721,
  // UE-DUES-PORTAL-* capability entries) and does not depend on either
  // capability below becoming REAL.
  // ------------------------------------------------------------------------
  {
    id: 'UE-FIN-DUES-CALCULATION-WORKFLOW',
    title: 'Monthly dues calculation (financial-service microservice)',
    state: 'LIMITED',
    ownedBy: ['services/financial-service/src/jobs/dues-calculation-workflow.ts'],
    evidence: [
      'services/financial-service/src/jobs/dues-calculation-workflow.ts:243-246 — monthlyDuesCalculationJob is a real node-cron schedule (0 2 1 * *, America/Toronto), genuinely registered and started.',
      'services/financial-service/src/index.ts — imports and calls startDuesCalculationWorkflow() at service startup.',
      'services/financial-service/src/jobs/dues-calculation-workflow.ts:249 — `const tenantId = \'11111111-1111-1111-1111-111111111111\'; // Test tenant` is HARDCODED inside the scheduled job callback; the code comment above it says "In production, iterate through all tenants" but does not do so.',
      'services/financial-service/src/jobs/dues-calculation-workflow.ts:135-137 — explicit code comment: COPE/PAC/surcharge add-ons are not implemented, only the flat base dues rate is applied.',
      'services/financial-service/src/tests/unit/dues-calculation-workflow.test.ts — unit-tests processMonthlyDuesCalculation() and job cancellation integration for a single supplied tenantId; does not test the scheduled job\'s multi-tenant behavior because there is none to test.',
    ],
    targetWave: 7,
    readinessImpact: 'non_blocking',
    disposition: 'OPTIONAL_NATIVE_CAPABILITY',
    notes:
      'LIMITED, not REAL: the job is genuinely scheduled and does create real dues_transactions rows for the ' +
      'one hardcoded test tenant, but every real customer organization silently receives ZERO monthly dues ' +
      'transactions from this scheduled run — the "iterate through all tenants" step described in the code\'s ' +
      'own comment was never implemented. This is materially different from UE-CRON-MONTHLY-DUES (the main-app ' +
      'stub, which is honestly 501) because this one runs, appears successful in logs, and produces no ' +
      'observable failure for real tenants — it just never processes them. ' +
      'PRODUCT-BOUNDARY DECISION (2026-08-31): native multi-tenant dues calculation is an OPTIONAL, ' +
      'NON-BLOCKING capability, not a requirement for Union Eyes to be SaaS-operational. Union Eyes does not ' +
      'need to become a replacement dues-management system — a specialist external dues/membership system may ' +
      'already be authoritative for a given tenant. This finding therefore must NOT be represented as an ' +
      '"implement to make SaaS operational" blocker. The recommended follow-up is: only productize this ' +
      '(fix the hardcoded tenant, add COPE/PAC/surcharge support) if/when native dues administration becomes ' +
      'an intentional Union Eyes module — it is not required for GA. It remains LIMITED (not REAL) so its ' +
      'current implementation is never mistaken for operational.',
  },
  {
    id: 'UE-FIN-DUES-REMINDER-SCHEDULER',
    title: 'Dues payment reminders (7-day / 1-day / overdue)',
    state: 'LIMITED',
    ownedBy: ['lib/jobs/dues-reminder-scheduler.ts'],
    evidence: [
      'lib/jobs/dues-reminder-scheduler.ts — DuesReminderScheduler.runReminderJob() queries duesTransactions for 7-day, 1-day, and overdue reminder windows and sends real notifications via lib/services/notification-service.ts.',
      'Repo-wide search found zero call sites for DuesReminderScheduler.runReminderJob or DuesReminderScheduler anywhere outside its own file — no cron route, queue consumer, or scheduled task invokes it.',
      'app/api/cron/overdue-notifications/route.ts — the main-app cron that would be the natural trigger for this class is registered NOT_IMPLEMENTED (see UE-CRON-OVERDUE-NOTIFICATIONS) and does not delegate to it.',
    ],
    targetWave: 3,
    readinessImpact: 'non_blocking',
    disposition: 'OPTIONAL_NATIVE_CAPABILITY',
    notes:
      'LIMITED: the reminder logic and notification dispatch are real, tested-in-isolation code, but nothing ' +
      'ever schedules or triggers a run, so no member has ever received a 7-day, 1-day, or overdue dues ' +
      'reminder in a deployed environment. ' +
      'PRODUCT-BOUNDARY DECISION (2026-08-31): automated native dues reminders are an OPTIONAL, NON-BLOCKING ' +
      'capability — not required for Union Eyes to be SaaS-operational, for the same reason as ' +
      'UE-FIN-DUES-CALCULATION-WORKFLOW above (a specialist external dues/membership system may already send ' +
      'these reminders). The recommended follow-up is: only productize this (wire ' +
      'app/api/cron/overdue-notifications/route.ts to call DuesReminderScheduler.runReminderJob() behind the ' +
      'existing cron-secret auth) if/when native dues administration becomes an intentional Union Eyes module ' +
      '— it is not required for GA. It remains LIMITED (not REAL) so its current implementation is never ' +
      'mistaken for operational.',
  },
  {
    id: 'UE-ANALYTICS-SCHEDULED-REPORTS-UI',
    title: 'Scheduled reports admin UI',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [
      'app/[locale]/dashboard/admin/scheduled-reports/page.tsx',
    ],
    evidence: [
      'app/[locale]/dashboard/admin/scheduled-reports/page.tsx — shows an explicit not-available notice (CapabilityUnavailable) and makes no request; the scheduled-report form was deleted.',
      'scheduled_reports has no storage authority (NONE) and no delivery job exists (UE-CRON-SCHEDULED-REPORTS above remains NOT_IMPLEMENTED).',
      'The orphaned components/analytics/scheduled-reports-manager.tsx (it fetched GET /api/v2/analytics/scheduled-reports, which the /api/v2 deprecation catch-all intercepts) was deleted with its hard-coded sample data.',
      'app/[locale]/dashboard/__tests__/unavailable-capability-pages.test.tsx',
    ],
    targetWave: 8,
    readinessImpact: 'non_blocking',
    disposition: 'LATENT_INTERNAL_CAPABILITY',
    notes:
      'The admin page does not pretend a schedule can be saved: no record store and no delivery exist. A scheduled-reports screen must not come back ' +
      'without a record store, a delivery job and an endpoint that is not under the retired /api/v2 tree.',
  },

  // ------------------------------------------------------------------------
  // Governance Officer 2.1 (UE-GOVERNANCE-OFFICER-CANONICAL-2.1) — containment
  // ------------------------------------------------------------------------
  {
    id: 'UE-PRIVACY-INCIDENT-WORKFLOW',
    title: 'Privacy incident (breach) management',
    state: 'LIMITED',
    ownedBy: ['app/api/privacy/breach/route.ts', 'lib/operations/incident-control.ts', 'components/operations/operational-controls.tsx'],
    evidence: [
      'lib/operations/__tests__/incident-control.pglite.test.ts — local accountable ownership, containment/remediation, version conflicts, review-required notice decisions, audit rollback and constrained closure',
      'app/api/privacy/__tests__/data-classification-policy-writerole.test.ts — dedicated incident service, tenant context and administrator boundary; no classification-policy CRUD',
    ],
    targetWave: 9,
    notes:
      'Bounded internal privacy-incident intake and accountable owner workflow with a human-recorded applicable-law and notice decision. ' +
      'Required or undetermined external notices remain unresolved and block closure here. No automated jurisdiction/legal determination, ' +
      'reporting-period calculation, notice/provider dispatch or compliance certification. Prospective source and local focused tests ' +
      'do not establish canonical migration activation, CI, deployed authentication, staging acceptance or enterprise readiness.',
  },
  {
    id: 'UE-PRIVACY-DSAR-WORKFLOW',
    title: 'Information-rights (DSAR) request handling',
    state: 'LIMITED',
    ownedBy: ['app/api/privacy/dsar/route.ts', 'lib/privacy/requests.ts', 'components/privacy/privacy-self-service.tsx'],
    evidence: [
      'lib/privacy/requests.pglite.test.ts — local request/response, ownership, assigned-handler, audit rollback and bounded account export regressions',
      'components/privacy/privacy-self-service.test.tsx — local English/French, reload, refusal, nonce and organization-switch regressions',
    ],
    notes: 'In-app submission, tracking, clarification, assigned-handler review and exact-response acknowledgement. Account JSON downloads cover reviewed name/email, own consents and request history only. Case records and other rights require an appropriate handler response; no automatic business-record deletion, legal determination or tenant-wide administrator access. Combined native-route, CI and deployed acceptance remain unproven for this source.',
    targetWave: 9,
  },
  {
    id: 'UE-PRIVACY-PROVINCIAL-CASES',
    title: 'Provincial / jurisdictional privacy cases',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/privacy/provincial/route.ts'],
    evidence: ['app/api/privacy/provincial/route.ts — throws ApiError.notImplemented → HTTP 501'],
    targetWave: 9,
  },
  {
    id: 'UE-PRIVACY-BREACH-ASSESSMENT',
    title: 'Breach notification determination (PIPEDA / provincial)',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/emergency/pipeda/route.ts'],
    evidence: [
      'app/api/emergency/pipeda/route.ts — returns LEGAL_REVIEW_REQUIRED / legalDetermination NOT_MADE; no threshold, deadline or channel is computed',
      'app/api/__tests__/emergency-pipeda-legal-review.route.test.ts',
    ],
    targetWave: 9,
    notes:
      'The route only acknowledges reported facts. It makes no legal determination, persists nothing and dispatches no notification.',
  },
  {
    id: 'UE-EMERGENCY-DECLARATION',
    title: 'Emergency declaration, break-glass activation, recovery and preparedness reporting',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/emergency/activate/route.ts', 'app/api/emergency/recovery/route.ts', 'app/api/emergency/dashboard/route.ts'],
    evidence: [
      'app/api/emergency/{activate,recovery,dashboard}/route.ts — return HTTP 501 through lib/emergency/not-implemented.ts',
      'app/api/__tests__/emergency-not-implemented.route.test.ts',
    ],
    targetWave: 9,
    notes:
      'The routes previously returned 200 with an invented declaration, an "activated" break-glass state, audit and notification ' +
      'claims and fabricated preparedness and compliance figures, with nothing persisted. ' +
      'The support-grant lifecycle exists but has no emergency purpose: the 0109 purpose check and the 0115 write-lock trigger accept only ' +
      'legacy_unspecified and operational_diagnostics, so an emergency grant with post-hoc review needs a platform migration and regenerated V2 contracts.',
  },
  {
    id: 'UE-GOV-INDEPENDENT-REVIEW',
    title: 'Independent governance review workflow (intake → finding → verified remediation)',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['lib/governance-officer/review-engine.ts'],
    evidence: [
      'lib/governance-officer/__tests__/review-engine.test.ts — pure domain core only (TEST_PROVEN); no persistence, HTTP surface or UI',
    ],
    targetWave: 9,
    notes:
      'Domain decision core exists; the capability is not operational until persisted state, server routes, audit trail and ' +
      'native acceptance exist (UE-GOVERNANCE-OFFICER-CANONICAL-2.1 §XV).',
  },
  {
    id: 'UE-GOV-ELECTION-VOTING-RESULTS',
    title: 'Council election vote casting, tabulation and published results',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/elections/[id]/vote/route.ts', 'components/elections/election-record-detail.tsx'],
    evidence: [
      'app/api/elections/[id]/vote/route.ts — throws ApiError.notImplemented → HTTP 501',
      'No results route exists for council elections: council_elections is system-only and holds recorded outcomes, not ballots.',
      'components/elections/__tests__/election-screens.test.tsx — the detail screen offers no ballot, no "already voted" state and no results tab, and says so with CapabilityUnavailable.',
    ],
    targetWave: 9,
    notes:
      'A qualified election engine has to exist first: electorate, one-member-one-vote, ballot secrecy and independent tabulation ' +
      '(UE-GOVERNANCE-OFFICER-CANONICAL-2.1 G11/G12). The detail screen shows the winners, votes and participation a staff member recorded, labelled as entered by staff.',
  },
  {
    id: 'UE-GOV-COUNCIL-ELECTION-RECORDS',
    title: 'Council election records (list, view, create)',
    state: 'LIMITED',
    ownedBy: ['app/api/elections/route.ts', 'app/api/elections/[id]/route.ts', 'components/elections/election-records-list.tsx', 'components/elections/election-record-form.tsx'],
    evidence: [
      'app/api/__tests__/elections-client-contract.route.test.ts — runs the real routes inside the real withApi and feeds their output to the client the screens use.',
      'app/api/__tests__/elections-certification.route.test.ts',
    ],
    targetWave: 9,
    notes:
      'A global platform record readable by platform staff only; not runtime-proven against PostgreSQL. A signed-in member who is not platform staff sees an explicit 403 state, not an empty list.',
  },
  {
    id: 'UE-GOV-GOVERNED-MATTERS',
    title: 'Governed matters: confidential specialized workflows kept apart from grievances (discipline, jurisdiction disputes, release from duty, essential services, workforce adjustment, staffing recourse, access requests, restricted investigations, accommodation, statutory notices, final binding decisions, parent referrals, delegated adjudication exceptions) and democratic governance events (meetings, conventions, committees, election conduct, office vacancies, referendum/amendment/oath/compensation records)',
    state: 'LIMITED',
    ownedBy: [
      'app/api/governed-matters/route.ts',
      'app/api/governed-matters/[id]/route.ts',
      'app/api/governed-matters/[id]/acts/route.ts',
      'app/api/investigations/route.ts',
      'app/api/governed-matters/report/route.ts',
      'app/[locale]/dashboard/governance/matters/page.tsx',
      'components/governed-matters/matter-console.tsx',
      'lib/governed-matters/definitions.ts',
      'lib/governed-matters/rules.ts',
      'lib/governed-matters/store.ts',
      'lib/governed-matters/http.ts',
      'lib/governed-matters/office-suspension.ts',
      'lib/governance/instrument-content.ts',
    ],
    evidence: [
      'lib/governed-matters/__tests__/rules.test.ts — decision refused without adopted authority or a named mandate; procedure order; service before filing with evidence; policy-grievance remedy restriction; classified material only by a designated handler; closed matters accept only a governed reopening; roster from acts; invalid policies refused',
      'db/__tests__/governed-matters.postgres.test.ts — discipline matter through the served routes on the canonical schema: party-only visibility (other member, steward, other organization read and list nothing), decision refused until adopted and without the decider\'s own mandate, recorded with it, revoked party loses the matter, respondent appeals but never decides, storage refuses UPDATE/DELETE; own release request decided by a named handler; notice filed only after service; stale revision refused (native, skipped without a database URL)',
      'lib/governed-matters/__tests__/rules.test.ts (democratic) — adopted notice period and quorum, special meeting confined to its agenda, delegates credentialed once, resolutions closed at the adopted deadline and only from credentialed delegates, no mixed election methods, acclamation only of a sole nominee, results only after the window, appeals within the adopted period, vacancy filled only after declaration by a nominee, committee powers end with its term',
      'db/__tests__/governed-matters.postgres.test.ts (democratic) — adopted parameters enforced through storage (quorum refused, out-of-agenda motion refused), a non-member nominee refused',
      'db/__tests__/governed-matters.postgres.test.ts (excluded management) — an excluded-management appointment suspends the subject\'s named office mandate through the kernel suspend rule under an adopted decision power, closes title-gated routes to them (membership routes still serve), keeps them on the roster, refuses self-reinstatement and an unempowered reinstatement, and reinstatement restores the office and the routes',
      'lib/api/__tests__/with-api-canonical.test.ts — a title gate above membership refuses a suspended officer and fails closed (503) when office standing cannot be read; membership routes do not consult it',
      'db/__tests__/governed-matters.postgres.test.ts (board and executive) — a policy binding board and national-executive decisions to one mandate kind is refused at append; the executive office cannot decide a board resolution or an equity-grant review, the board seat (an organization-scoped governance-review mandate, which the kernel keeps segregated from executive and financial authority) cannot decide an executive one',
      'db/__tests__/member-rights-policy.postgres.test.ts — an unreadable rights policy is refused when proposed (INSTRUMENT_CONTENT_INVALID), so nothing is adopted',
      'components/governed-matters/__tests__/matter-console.test.tsx — forms rendered from the enforced schemas, exact read-back of every act (controlled HTTP, not served browser evidence)',
    ],
    targetWave: 9,
    notes:
      'Storage: platform 0121 and cache 0086 (append-only matters, acts and party register; party-only visibility without self-referencing policies; roster changes must match a recorded act; mandatory same-transaction audit). ' +
      'Who decides is configuration: the adopted policy/governed-matters instrument names the mandate kind and power per decision; with none adopted, decisions are refused. ' +
      'Board/executive separation, signing delegation and parent trusteeship are kernel concerns tracked separately. /api/investigations serves restricted-investigation matters (its evidence, timeline and audit sub-routes stay 501: the matter act log is the record). A handler sees a de-identified report (counts by state, last act and decided outcome; no identity, title or content) over the matters of a type they handle; there is no organization-wide report across matters the caller does not handle. A convention delegate must be recorded eligible in the named session eligibility snapshot. Live voting, ballot casting and certification are not activated; election conduct records method, window, nominations, acclamation, counts, results and appeals. Not staging-proven; no served HTTP or browser run on the exact candidate.',
  },
  {
    id: 'UE-GOV-VOTING-ELIGIBILITY-AND-DECISION-RULES',
    title: 'Voting session eligibility snapshots, adopted decision thresholds and provider-neutral external vote records',
    state: 'LIMITED',
    ownedBy: [
      'app/api/voting/sessions/[id]/eligibility/route.ts',
      'app/api/voting/sessions/[id]/external-result/route.ts',
      'app/api/voting/sessions/[id]/results/route.ts',
      'lib/voting/eligibility-snapshot.ts',
      'lib/voting/decision-rule.ts',
      'lib/voting/external-vote-record.ts',
    ],
    evidence: [
      'db/__tests__/member-rights-policy.postgres.test.ts — a recorded membership_category fact (platform 0122: regular, student, term, casual, workforce_adjusted) decides a right under the adopted policy; an unrecorded category is escalated; a value outside the domain is refused by storage',
      'db/__tests__/member-rights-policy.postgres.test.ts — a laid-off (workforce-adjusted) member is not eligible under an active-only policy and is eligible for the event once a policy admitting that employment status is adopted; lib/membership/lifecycle/__tests__/rights-policy.test.ts — statuses outside the admissible set make the policy invalid',
      'lib/voting/__tests__/decision-rule.test.ts — no rule presumes no majority, integer supermajority at and below threshold, base of eligible voters, quorum before threshold, adopted tie rule, acclamation only when adopted',
      'db/__tests__/member-rights-policy.postgres.test.ts — draft snapshot at a cut-off by bargaining unit under the policy adopted then (none adopted refuses), undecided members escalated, once per session, unit exclusion, member refused; external result only for an externally conducted session, once, never from the future, decided against the adopted two-thirds threshold (native, skipped without a database URL)',
      'app/api/__tests__/voting-session-results.route.test.ts — results carry a decision; no adopted rule reads no_adopted_rule',
    ],
    targetWave: 9,
    notes:
      'Live electronic voting and certification are not activated in Step 2. Eligibility is derived from the adopted member-rights policy and employment as currently recorded ' +
      '(no employment history is kept). The decision applies the threshold, quorum, tie and acclamation rules fixed with the draft session; certification stays a separate human act. ' +
      'An external result records provider, reference, certifier and counts only. Not staging-proven; no served HTTP or browser run on the exact candidate.',
  },

  // ------------------------------------------------------------------------
  // Organization, members and health & safety screens whose backing capability does not exist (UE-CONV-H-018).
  // The screens say so (CapabilityUnavailable) or no longer offer the action; none of them calls a route that cannot serve it.
  // ------------------------------------------------------------------------
  {
    id: 'UE-ORG-SHARING-SETTINGS',
    title: 'Organization data-sharing settings and access log',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/organizations/[id]/sharing-settings/route.ts', 'app/api/organizations/[id]/access-logs/route.ts', 'app/[locale]/dashboard/settings/sharing/page.tsx'],
    evidence: [
      'app/api/organizations/[id]/sharing-settings/route.ts and access-logs/route.ts answer HTTP 501 by design; lib/__tests__/organization-facade-fail-closed.test.ts forbids a write method.',
      'app/[locale]/dashboard/__tests__/members-new-and-sharing-pages.test.tsx — the page shows an explicit not-available notice, makes no request, and the sharing form and access-log viewer no longer exist.',
    ],
    targetWave: 8,
    notes: 'The settings page used to sit on "Loading…" forever (it read an id from a route that has none) and then offered a form that could not save.',
  },
  {
    id: 'UE-MEMBERS-DIRECT-CREATE',
    title: 'Create a member record directly from the dashboard',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/[locale]/dashboard/members/new/page.tsx', 'app/api/organization/members/route.ts'],
    evidence: [
      'app/api/organization/members/route.ts serves GET only; organizations/{id}/members needs an identity-provider user_id and only creates a pending membership, so no route fits the form that was there.',
      'app/[locale]/dashboard/__tests__/members-new-and-sharing-pages.test.tsx — the page shows a not-available notice, and the "Add member" buttons are gone from the members console.',
    ],
    targetWave: 5,
    notes: 'A member joins through an invitation that binds an identity; a directory form that writes a row with no identity would create a member nobody can sign in as.',
  },
  {
    id: 'UE-HS-CORRECTIVE-ACTIONS',
    title: 'Health & safety corrective-action tracking',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [],
    evidence: [
      'corrective_actions has no table declaration and its storage-authority entry is LATENT_UNREACHABLE; the tracker component and its tab were removed from app/[locale]/dashboard/health-safety/hazards/page.tsx rather than left to read a relation that does not exist.',
      'app/[locale]/dashboard/health-safety/__tests__ — the hazards page offers no corrective-action tab.',
    ],
    targetWave: 8,
  },
  {
    id: 'UE-HS-REPORT-EXPORT',
    title: 'Health & safety dashboard and inspection report PDF export',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['components/health-safety/HealthSafetyDashboard.tsx', 'components/health-safety/InspectionReportViewer.tsx'],
    evidence: [
      'No export route exists; the Export PDF buttons (and four "Exporting…" buttons that did nothing) were removed.',
      'components/health-safety/__tests__/health-safety-dashboard.test.tsx and inspection-report-viewer.test.tsx — the screens show what the stored rows record and offer no export.',
    ],
    targetWave: 8,
  },
  {
    id: 'UE-ORG-MEMBERS-BULK-TRANSFER',
    title: 'Bulk transfer of members between organizations',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['components/organization/organization-members.tsx'],
    evidence: [
      'No transfer route exists; the transfer button, dialog and row selection were removed.',
      'components/organization/__tests__/organization-members.test.tsx — the roster reads every page, shows an error with Retry instead of an empty list, and exports CSV of the rows it loaded.',
    ],
    targetWave: 8,
    notes: 'Moving a member between organizations changes who may see their records and their dues obligations; it needs an authority decision and an audited server operation first.',
  },
  {
    id: 'UE-FIN-DUES-ADMIN-PAYMENTS',
    title: 'Dues payments administration (list and detail)',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [
      'app/api/admin/dues/payments/route.ts',
      'app/api/admin/dues/payments/[id]/route.ts',
      'app/[locale]/dashboard/admin/dues/payments/page.tsx',
      'app/[locale]/dashboard/admin/dues/payments/[id]/page.tsx',
    ],
    evidence: [
      'app/api/admin/dues/payments/route.ts answers HTTP 501; it used to return the member roster labelled as payments.',
      'app/[locale]/dashboard/__tests__/unavailable-capability-pages.test.tsx — both pages show an explicit not-available notice and make no request.',
    ],
    targetWave: 8,
    notes: 'The payment ledger a member sees (GET /api/dues/payment-history) is a different, per-member read; an administrator-level payments register needs its own authority and model.',
  },
  {
    id: 'UE-ACTION-ORG-BULK-IMPORT',
    title: 'Bulk import of organizations',
    state: 'LIMITED',
    ownedBy: ['app/api/admin/organizations/bulk-import/route.ts', 'components/organization/provisioning-import.tsx'],
    evidence: [
      'The platform.organization.manage authority gates preview and apply of a new hierarchy (maximum 100 organizations). The server binds apply to the reviewed content digest, preserves external codes and refuses existing records outside the unchanged plan.',
      'lib/organizations/__tests__/provisioning-plan.test.ts, app/api/__tests__/organization-provisioning.route.test.ts and components/organization/__tests__/provisioning-import.test.tsx cover deterministic identity, denied authority, review, error and retry paths with mocked request boundaries.',
      'db/__tests__/synthetic-institution-provisioning.postgres.test.ts includes native persistence, concurrency and audit rollback assertions; execution evidence is required independently of these assertions.',
    ],
    targetWave: 8,
    notes: 'Creates inactive tenancy metadata only. Membership, case populations, institutional activation, attachment of existing independent institutions and operational authority are separate workflows; no deployed qualification is asserted.',
  },
  {
    id: 'UE-ORGANIZER-IMPACT',
    title: 'Organizer impact measurement',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/organizer/impact/route.ts', 'app/[locale]/dashboard/organizer/impact/page.tsx'],
    evidence: [
      'app/api/organizer/impact/route.ts answers HTTP 501: no impact is measured anywhere.',
      'app/[locale]/dashboard/__tests__/unavailable-capability-pages.test.tsx — the page shows an explicit not-available notice and makes no request.',
    ],
    targetWave: 8,
  },
  {
    id: 'UE-ORGANIZING-FIELD-NOTES',
    title: 'Organizing field notes',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [
      'app/api/organizing/notes/route.ts',
      'app/api/organizing/notes/[id]/route.ts',
      'app/[locale]/dashboard/organizing/notes/page.tsx',
      'app/[locale]/dashboard/organizing/notes/new/page.tsx',
    ],
    evidence: [
      'app/api/organizing/notes/** answer HTTP 501: field_notes has no storage authority (NONE) and no note store is open to the application.',
      'app/[locale]/dashboard/__tests__/unavailable-capability-pages.test.tsx — the pages show an explicit not-available notice and make no request.',
    ],
    targetWave: 8,
    notes: 'Field notes about named workers are sensitive records; a store needs classification, retention and access rules before any screen may write one.',
  },
  {
    id: 'UE-MOVEMENT-INSIGHTS-CONSENT-REVOCATION',
    title: 'Revocation of data-aggregation consent',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['lib/movement-insights/consent-manager.ts'],
    evidence: [
      'data_aggregation_consent is SELECT-only for the runtime role, and /api/consent writes consent_records, a different table the feature does not read: a revoke control could only appear to work.',
      'app/[locale]/dashboard/settings/data-sharing/__tests__/data-sharing-page.test.tsx — the page is a read-only status page and shows CapabilityUnavailable for revocation.',
    ],
    targetWave: 8,
  },
  {
    id: 'UE-MOVEMENT-INSIGHTS-CONSENT-GRANT',
    title: 'Granting data-aggregation consent',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['lib/movement-insights/consent-manager.ts'],
    evidence: [
      'No route writes data_aggregation_consent and the runtime role may only SELECT it, so a consent form would record a consent the feature never reads.',
      'app/[locale]/dashboard/settings/data-sharing/__tests__/data-sharing-page.test.tsx — the page reads the stored consent in a tenant context and shows CapabilityUnavailable for granting.',
    ],
    targetWave: 8,
  },
  {
    id: 'UE-MOVEMENT-INSIGHTS-LEGISLATIVE-BRIEF',
    title: 'Legislative brief export (movement insights)',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/[locale]/dashboard/movement-insights/export/page.tsx'],
    evidence: [
      'app/[locale]/dashboard/movement-insights/export/page.tsx — renders CapabilityUnavailable for this id and makes no request.',
      'The page used to brief on the last thirty days of movement_trends, which nothing in the application populates, so it showed NaN and -Infinity figures and an "Export PDF" button that did nothing; no PDF is produced anywhere.',
    ],
    targetWave: 8,
    notes: 'A cross-union export of aggregated data needs the privacy thresholds of the aggregation service applied to rows that carry their contributing organizations.',
  },
  {
    id: 'UE-MEMBER-CASE-TIMELINE',
    title: 'Member case timeline (/dashboard/member/timeline/[caseId])',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/[locale]/dashboard/member/timeline/[caseId]/page.tsx'],
    evidence: [
      'app/[locale]/dashboard/member/timeline/[caseId]/page.tsx — renders CapabilityUnavailable for this id and makes no request.',
      'The page used to read `data.timeline`, a case-journey object /api/cases/{caseId}/timeline never sends (it answers { data: [updates] } and names the person who wrote each update), so every visit ended in notFound().',
    ],
    targetWave: 8,
    notes: 'It returns when a member-safe source of the case\'s stages exists. Nothing links to the page.',
  },
  {
    id: 'UE-BARGAINING-NEGOTIATION-DETAIL',
    title: 'Negotiation detail view (/dashboard/bargaining/negotiations/[id])',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/[locale]/dashboard/bargaining/negotiations/[id]/page.tsx'],
    evidence: [
      'app/[locale]/dashboard/bargaining/negotiations/[id]/page.tsx — renders CapabilityUnavailable for this id and makes no request.',
      'The page used to fetch /api/bargaining/negotiations/{id} without forwarding the credentials (the route refused it, so every visit ended in notFound()) and to read a combined answer (negotiation, proposals, tentativeAgreements, sessions, teamMembers, statistics) that no route sends.',
    ],
    targetWave: 8,
    notes: 'The negotiation, its proposals (/api/bargaining/proposals) and its tentative agreements (/api/bargaining/tentative-agreements) are separate routes; a view is built from them, with the person\'s own request, not from an aggregate that does not exist.',
  },
  {
    id: 'UE-PILOT-TRAINING-GUIDES',
    title: 'Pilot training guides (/docs/guides/*)',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [],
    evidence: [
      'app/[locale]/dashboard/admin/onboarding — the pilot onboarding console no longer shows a training-links panel.',
      'The panel linked to four guides under /docs/guides/ that the application does not serve (the folder is not part of the site); every link led to a 404.',
    ],
    targetWave: 8,
    notes: 'Training guides are a content deliverable. When they are written and published at an address the application serves, a panel of links can return; until then there is nothing to link to.',
  },
  {
    id: 'UE-COMPLIANCE-CHARTER-STATUS',
    title: 'Charter compliance status and reporting deadlines (/dashboard/compliance)',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [],
    evidence: [
      'app/[locale]/dashboard/compliance/page.tsx — the alerts and reports sections read /api/compliance/alerts and /api/compliance/reports (and say so when a read fails); the charter section renders CapabilityUnavailable for this id.',
      'The page used to show fixed green and amber checks for elections, financial reporting and member rights and fixed due dates ("March 31", "within 30 days"); nothing measured either, and the dates depend on the organization\'s jurisdiction and constitution.',
    ],
    targetWave: 8,
    notes: 'A charter status needs the organization\'s governing instrument and its dated obligations as data; the page is partly live, so it is not listed as the owner.',
  },
  {
    id: 'UE-COMPLIANCE-POSTURE-REPORTING',
    title: 'Compliance score, regulatory status, risk assessment and downloadable compliance reports (/dashboard/compliance-admin)',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [],
    evidence: [
      'app/[locale]/dashboard/compliance-admin/page.tsx — the audit trail reads /api/compliance/audit-logs through components/compliance/compliance-audit-trail.tsx (and says so when the read fails); the posture section renders CapabilityUnavailable for this id.',
      'The page used to show a computed "compliance score", fixed "Compliant" and "Passed" results with "2 hours ago" times, fixed risk bars and three download buttons with no action; its own read of the audit trail never sent the person\'s credentials and looked for a field the route does not return, so it always showed an empty trail.',
    ],
    targetWave: 8,
    notes: 'A compliance score or risk rating needs a defined, measured control set per organization and jurisdiction; reports need a generator and a stored result. None exists, and the page is partly live, so it is not listed as the owner.',
  },
  {
    id: 'UE-DOCUMENT-APPROVAL-WORKFLOW',
    title: 'Document approval workflow (reviewers, stages, approve and reject decisions)',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [],
    evidence: [
      'components/documents/documents-console.tsx — the console has no Approvals tab; components/documents/document-approval-workflow.tsx is deleted (see retiredPaths in lib/documents/UE_CURSOR_DOCUMENT_CONSUMER_MATRIX.json).',
      'The tab used to keep the workflow configuration and each reviewer decision in React state only: nothing was sent to a route, no table holds document approvals, and the decision was gone on reload. Its reviewers were the uploaders\' ids shown as names.',
    ],
    targetWave: 8,
    notes: 'A document approval needs stored stages and reviewers, a decision record with who decided and when, and the document\'s authority rules (who may review which privacy label). None exists; the console is a repository, a library, a search, templates, retention and bulk download.',
  },
  {
    id: 'UE-DOCUMENT-TEMPLATE-AUTHORING',
    title: 'Document template authoring (create, edit, delete, usage counts)',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [],
    evidence: [
      'components/documents/document-template-manager.tsx — offers New, Edit and Delete only when the caller supplies the handler; the documents console supplies none, so it lists the repository documents filed as templates and offers Use and Preview.',
      'The manager used to show New Template, Edit and Delete whatever the caller supplied (the dialogs closed as if the template were saved or deleted) and a usage count of 0 that the console wrote as a constant.',
    ],
    targetWave: 8,
    notes: 'A template library needs a template store (body, variables, owner, versions) and a count of uses; documents filed as templates are ordinary documents, so they cannot be edited or deleted as templates.',
  },
  {
    id: 'UE-ADMIN-SYSTEM-SETTINGS',
    title: 'Admin system settings',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [],
    evidence: ['app/[locale]/dashboard/admin/__tests__/admin-page.test.tsx — the admin page shows CapabilityUnavailable for the system-settings section; no settings route or store exists.'],
    targetWave: 8,
  },
  {
    id: 'UE-ADMIN-SECURITY-OVERVIEW',
    title: 'Admin security overview',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [],
    evidence: ['app/[locale]/dashboard/admin/__tests__/admin-page.test.tsx — the admin page shows CapabilityUnavailable for the security section; the security dashboard has its own page and owner.'],
    targetWave: 8,
  },
  {
    id: 'UE-ADMIN-REPORTS-HUB',
    title: 'Admin reports hub',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [],
    evidence: ['app/[locale]/dashboard/admin/__tests__/admin-page.test.tsx — the admin page shows CapabilityUnavailable for the reports section; no admin report store exists.'],
    targetWave: 8,
  },
  {
    id: 'UE-ADMIN-SYSTEM-CACHE-CLEAR',
    title: 'Admin "clear application cache" action — REMOVED',
    state: 'REMOVED',
    ownedBy: [],
    evidence: [
      'The admin system page offered a cache-clear action and an "Application Cache" card that showed the database size; both were removed. No cache-clear route exists.',
    ],
    targetWave: 8,
  },
  {
    id: 'UE-CLC-ANALYTICS-EXPORT',
    title: 'CLC analytics dashboard PDF export — REMOVED',
    state: 'REMOVED',
    ownedBy: [],
    evidence: ['components/admin/clc-analytics-dashboard.tsx — the Export PDF button and its handler were removed; no export route exists.'],
    targetWave: 8,
  },

  // ------------------------------------------------------------------------
  // Financial Officer 2.1 containment (UE-FINANCIAL-OFFICER-2.1-CONVERGENCE).
  // Source-level evidence only: state is NOT_IMPLEMENTED, never operational.
  // ------------------------------------------------------------------------
  {
    id: 'UE-FIN-UNION-BUDGETS-EXPENSES-VENDORS',
    title: 'Union budgets, expenses and vendors',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [
      'app/api/financial/budgets/route.ts',
      'app/api/financial/expenses/route.ts',
      'app/api/financial/vendors/route.ts',
      'lib/finance/retired-financial-route.ts',
    ],
    evidence: [
      'app/api/financial/{budgets,expenses,vendors}/** — all methods answer HTTP 501 via lib/finance/retired-financial-route.ts; previously a 200 deprecation payload.',
      'The budgets, expenses and vendors tables were never created (see lib/api/deprecation.ts registry).',
      'app/api/__tests__/financial-officer-containment.test.ts — asserts 501 and absence of any pointer to Nzila billing reports.',
    ],
    targetWave: 8,
    notes:
      'Nzila billing reports are not a union budget or expense record. A qualified union-finance record store, ' +
      'policy and migration are required before any replacement; do not create a generic schema to satisfy the UI.',
  },
  {
    id: 'UE-FIN-STRIKE-FUNDS',
    title: 'Strike funds, stipends, disbursements, eligibility, picket lines',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [
      'app/api/strike/funds/route.ts',
      'app/api/strike/disbursements/route.ts',
      'app/api/strike/stipends/route.ts',
      'app/api/strike/eligibility/route.ts',
      'app/api/strike/picket-lines/route.ts',
    ],
    evidence: [
      'These routes were bound to votingSessions via crudRoutes, serving voting records as fund data; they now answer HTTP 501 and import no database table.',
      'app/api/__tests__/financial-officer-containment.test.ts — asserts no votingSessions/crudRoutes import and a 501 result.',
    ],
    targetWave: 8,
    notes:
      'Only strike_fund_payment_audit exists in the schema; there is no qualified strike-fund balance, stipend or ' +
      'eligibility model. The strike-fund dashboard pages render an explicit not-available state.',
  },
  {
    id: 'UE-FIN-AFFILIATE-REMITTANCES',
    title: 'CLC / National / federation affiliate remittances',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/admin/clc/remittances/route.ts', 'lib/organizations/per-capita-standing.ts', 'services/clc/compliance-reports.ts',
      'app/api/admin/clc/analytics/forecast/route.ts', 'app/api/admin/clc/analytics/annual-report/route.ts',
      'app/api/admin/clc/analytics/multi-year-trends/route.ts', 'app/api/admin/clc/analytics/trends/route.ts'],
    evidence: [
      'app/api/admin/clc/remittances/** — previously bound to organizationMembers (membership rows served/mutated as remittances; export/submit stubs answered "accepted"); all now answer HTTP 501.',
      'app/api/__tests__/financial-officer-containment.test.ts — asserts no organizationMembers/crudRoutes import and no "accepted" stub.',
      'lib/reality/contained-storage.ts — the current canonical source contains per_capita_remittances (CONTAINED_NO_AUTHORITY: no runtime or system grant, lib/operations/catalog-v2-decisions.json). The remittance reflection (lib/organizations/per-capita-standing.ts, read by the federation and CLC dashboards) and the CLC remittance analytics (forecast, annual report, multi-year trends) answer 501 NOT_IMPLEMENTED with the reason before any statement; the dashboards show it as a failed read, never as zeros or a compliant position.',
      'db/__tests__/affiliate-pages.postgres.test.ts and admin-routes.postgres.test.ts — native PostgreSQL: the 501, no row written, and the database still refusing the table to both application roles.',
    ],
    targetWave: 8,
    notes:
      'Owner decision (closed): affiliate per-capita remittances are handled in an external system; Union Eyes does not collect, calculate, submit, reconcile or export them. No remittance ledger is to be built here. ' +
      'The read-only reflection of records that reach Union Eyes is also unavailable until the current source grants an application role a reviewed read of per_capita_remittances. ' +
      'Affiliate (per-capita) remittances are distinct from employer payroll-deduction remittances.',
  },
  {
    id: 'UE-FIN-PENSION-TRUSTEE-ADMIN',
    title: 'Pension trustee appointment and administration',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/pension/trustees/route.ts', 'app/api/pension/trustees/[id]/route.ts', 'components/pension/trustee-portal-page.tsx'],
    evidence: [
      'POST/PATCH/DELETE previously required only minRole steward; they now fail closed with HTTP 501 for every role.',
      'app/api/__tests__/financial-officer-containment.test.ts — asserts 501 for trustee create/update/delete.',
      'app/[locale]/dashboard/__tests__/unavailable-capability-pages.test.tsx — the trustee page shows an explicit not-available notice instead of a form that could only fail.',
    ],
    targetWave: 8,
    notes:
      'Trustee administration requires an independently verified trustee-administration authority and approval ' +
      'workflow. Secretary-Treasurer status does not imply it. GET (read) is unchanged.',
  },
  {
    id: 'UE-FIN-PENSION-REPORTS',
    title: 'Pension administration reports (T4A generation)',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['components/pension/pension-admin-console.tsx', 'app/api/pension/t4a/route.ts'],
    evidence: [
      'POST /api/pension/t4a answers HTTP 501: no T4A slip generator exists, so a "generate reports" control could only look as though it did something.',
      'components/pension/pension-consoles.test.tsx — the admin console shows CapabilityUnavailable for reports and offers no generate action.',
    ],
    targetWave: 8,
  },
  {
    id: 'UE-FIN-PENSION-BENEFIT-ESTIMATE',
    title: 'Pension benefit estimate for a member',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['components/pension/pension-member-console.tsx'],
    evidence: [
      'No accrual rules are stored, so an estimate would be an invented figure; the member console shows the stored contributions and eligibility and CapabilityUnavailable for the estimate.',
      'components/pension/pension-consoles.test.tsx — the member console shows CapabilityUnavailable for the benefit estimate.',
    ],
    targetWave: 8,
  },
  {
    id: 'UE-FIN-DUES-REPORTS',
    title: 'Dues reports (admin)',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/[locale]/dashboard/admin/dues/reports/page.tsx'],
    evidence: [
      'The dues report routes live under the retired /api/v2 tree and answer HTTP 410; the page showed fixed figures (94.2%, 67.7%, ...) that nothing measured.',
      'app/[locale]/dashboard/admin/dues/reports/page.tsx — shows CapabilityUnavailable and makes no request.',
    ],
    targetWave: 8,
  },
  {
    id: 'UE-FIN-DUES-BILLING-CYCLE-HISTORY',
    title: 'Billing cycle history (admin)',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/[locale]/dashboard/admin/dues/billing-cycles/page.tsx', 'app/api/admin/billing-cycles/route.ts'],
    evidence: [
      'GET /api/admin/billing-cycles answers HTTP 501: no billing-cycle history is stored, so the history list could only be empty or invented.',
      'app/[locale]/dashboard/admin/dues/billing-cycles/page.tsx — the page shows CapabilityUnavailable for the history; the preview and trigger controls that have routes stay.',
    ],
    targetWave: 8,
  },
  {
    id: 'UE-SURVEYS-RESPOND',
    title: 'Answering a survey',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/[locale]/surveys/[surveyId]/page.tsx'],
    evidence: [
      'There is no route that lists a survey\'s questions and none that records an answer, so a survey form could only appear to submit.',
      'app/[locale]/surveys/[surveyId]/page.tsx — shows CapabilityUnavailable and makes no request.',
    ],
    targetWave: 8,
  },
  {
    id: 'UE-ANALYTICS-OVERVIEW',
    title: 'Analytics overview console',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['components/analytics/analytics-overview-console.tsx'],
    evidence: [
      'The routes behind the overview are copy-paste lists or retired /api/v2 routes (HTTP 410); the console showed figures none of them produced.',
      'components/analytics/unavailable-consoles.test.tsx — the console shows CapabilityUnavailable and makes no request.',
    ],
    targetWave: 8,
  },
  {
    id: 'UE-ANALYTICS-COMPARATIVE',
    title: 'Comparative analytics',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['components/analytics/analytics-dashboard.tsx'],
    evidence: [
      'No route computes a comparison between organizations or periods; the dashboard\'s trends and insights are real (trend_analyses, insights) and stay.',
      'components/analytics/analytics-dashboard.test.tsx — the comparative section shows CapabilityUnavailable.',
    ],
    targetWave: 8,
  },
  {
    id: 'UE-CROSS-UNION-ANALYTICS',
    title: 'Cross-union analytics',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['components/cross-union-analytics/cross-union-analytics-console.tsx'],
    evidence: [
      'Cross-union benchmarking needs consent-based sharing between organizations that does not exist; the routes answer HTTP 410 or return lists no collector fills.',
      'components/analytics/unavailable-consoles.test.tsx — the console shows CapabilityUnavailable and makes no request.',
    ],
    targetWave: 8,
  },
  {
    id: 'UE-CLC-INTELLIGENCE',
    title: 'CLC labour intelligence',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['components/clc/clc-intelligence-console.tsx'],
    evidence: [
      'The labour-intelligence routes are retired (HTTP 410) or return lists nothing populates; the six panels showed invented figures.',
      'components/analytics/unavailable-consoles.test.tsx — the console shows CapabilityUnavailable and makes no request.',
    ],
    targetWave: 8,
  },
  {
    id: 'UE-SOCIAL-MEDIA-UI',
    title: 'Social media management screens',
    state: 'LIMITED',
    ownedBy: ['app/api/social-media/posts/route.ts', 'app/api/social-media/posts/review/route.ts', 'app/api/social-media/accounts/route.ts', 'app/api/social-media/campaigns/route.ts', 'app/api/social-media/analytics/route.ts'],
    evidence: [
      'The backend saves post drafts that need a second officer\'s approval, and the analytics route reads social_analytics rows that no collector writes; nothing publishes a post.',
      'The seven social-media screens (composer, scheduler, dashboard, analytics) were deleted: they implied publishing and metrics that do not exist.',
    ],
    targetWave: 8,
    notes: 'A screen may return only with a publisher job and an analytics collector; until then the routes are reachable by API for drafts and review only.',
  },
  {
    id: 'UE-ANALYTICS-ENGAGEMENT-DASHBOARDS',
    title: 'Engagement, benchmark and communication analytics dashboards — REMOVED',
    state: 'REMOVED',
    ownedBy: [],
    evidence: ['The engagement, benchmark and communication analytics components were deleted: they fetched retired /api/v2 routes (HTTP 410) and filled the screen with invented figures when those failed.'],
    targetWave: 8,
  },
  {
    id: 'UE-CLC-AGED-RECEIVABLES',
    title: 'CLC aged receivables report — REMOVED',
    state: 'REMOVED',
    ownedBy: [],
    evidence: ['The aged-receivables screen (components/financial/APAgingReport.tsx) was deleted: its route is retired (HTTP 410) and no receivables ledger exists to age.'],
    targetWave: 8,
  },
  {
    id: 'UE-FIN-EMPLOYER-REMITTANCE-INGESTION',
    title: 'Employer remittance upload (source preservation only)',
    state: 'LIMITED',
    ownedBy: ['app/api/dues/remittances/upload/route.ts'],
    evidence: [
      'app/api/dues/remittances/upload/route.ts — SHA-256 hashes and preserves the original bytes in blob storage before creating a record; a failed store creates no record; duplicate hashes are rejected.',
      'app/api/__tests__/dues-remittances-upload.route.test.ts — mocked storage/db only; no live storage was exercised.',
    ],
    targetWave: 8,
    notes:
      'Records are SOURCE_PRESERVED_UNPARSED: no parsing, member matching, employer-ownership validation or ' +
      'reconciliation occurs; zero totals are placeholders. PATCH /api/dues/remittances/[id] can no longer set ' +
      'reconciliation, completion or result fields (strict schema), so no remittance can become reconciled until ' +
      'an engine-driven transition exists.',
  },

  // ------------------------------------------------------------------------
  // Representative 2.2 convergence (UE-REP-2.2-CONVERGENCE). Source- and
  // test-level state only; none of this has runtime acceptance evidence.
  // ------------------------------------------------------------------------
  {
    id: 'UE-REP-CASE-AUTHORITY-SCOPING',
    title: 'Representative case, member-directory and document authority scoping',
    state: 'LIMITED',
    ownedBy: [
      'apps/union-eyes/lib/cases/grievance-list-scope.ts',
      'apps/union-eyes/lib/cases/workbench-projection.ts',
      'apps/union-eyes/lib/members/directory-access.ts',
    ],
    evidence: [
      'lib/cases/grievance-list-scope.pglite.test.ts and lib/cases/case-mandate-changes.pglite.test.ts — assignment, reassignment, expiry/revocation, demotion and cross-organization scoping asserted against PostgreSQL semantics (PGlite)',
      'app/api/__tests__/grievances-access.route.test.ts, grievances-status.route.test.ts, workbench-authorization.route.test.ts, members-directory-authorization.route.test.ts, claims-evidence-authorization.route.test.ts — route-level negative and positive authorization with mocked persistence',
    ],
    targetWave: 1,
    notes:
      'LIMITED, not REAL: an ordinary steward holds case-resource authority only through assignment, ownership, ' +
      'creation, or an explicit collaborator grant. Representative 2.2 also gave chief steward and above a ' +
      'role-derived supervisory read over every grievance; that cross-case read was deliberately NOT ' +
      'integrated (a supervisory scope needs an issued mandate with territory and expiry, UE-CONV-E-001). Proven ' +
      'only at source, unit and PGlite level — no deployed RLS probe, no native browser ' +
      'acceptance. Intake conversion still makes the converting steward the owner (an implicit self-assignment ' +
      'whose protocol per operating model needs stakeholder validation).',
  },
  {
    id: 'UE-REP-PROTOCOL-GOVERNANCE',
    title: 'Representation protocol: administrator-saved, separately approved, audited',
    state: 'LIMITED',
    ownedBy: [
      'apps/union-eyes/app/api/admin/representation-protocol/route.ts',
      'apps/union-eyes/lib/representation/protocol-service.ts',
    ],
    evidence: [
      'lib/representation/protocol-service.ts — saveRepresentationProtocol, submitLegacyRepresentationProtocolForApproval, approveRepresentationProtocol and resetRepresentationProtocol each write persistAtomicAudit in the same transaction as the protocol change',
      'lib/representation/protocol-service.ts approveRepresentationProtocol — SELF_APPROVAL_FORBIDDEN: a protocol is approved only by someone other than its author',
      'lib/representation/__tests__/protocol-resolution.test.ts, lib/__tests__/representation-protocol.test.ts and app/api/__tests__/admin-representation-protocol.route.test.ts — resolution, separation of duties and route behaviour with mocked persistence',
    ],
    targetWave: 1,
    notes:
      'LIMITED, not REAL: assignment, filing and escalation consume only an approved (executable) protocol, but the model is a single ' +
      'organization-wide setting. The GET read is logged by the API audit logger, not recorded atomically. There is no per-office, ' +
      'per-jurisdiction or per-affiliate protocol, and the protocol is not yet a mandate (UE-REP-MANDATE-RECUSAL-DELEGATION). ' +
      'Source and mocked-persistence evidence only; no native or browser run. Added so that a real, separation-of-duties flow is owned by ' +
      'a named capability (DEF-0B1-REP-PROTOCOL-NOT-IN-CAPABILITY-MODEL); the frozen register entry is unchanged.',
  },
  {
    id: 'UE-SSO-SIGN-IN',
    title: 'Enterprise SSO sign-in, token exchange, provisioning and SCIM driven by a stored provider',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [],
    evidence: [
      'app/api/enterprise/sso/providers/route.ts and [id]/route.ts — the only readers and writers of sso_providers; every response and audit record carries lib/reality/configuration-effect.ts SSO_SIGN_IN_EFFECT (inEffect: false)',
      'no sign-in, token-exchange, provisioning or SCIM code reads sso_providers, and the OIDC client-secret decryption helper has no caller',
    ],
    targetWave: 2,
    notes:
      'Provider configuration can be stored, and a provider is created disabled unless the administrator asks otherwise, but nothing consumes it: enabling a provider or auto-provisioning does not change how anyone signs in. A consumer needs the identity-provider protocol work and a real provider to qualify against; the stored configuration says so on every read and write rather than implying an effect.',
  },
  {
    id: 'UE-EXT-INTEGRATION-SYNC',
    title: 'Integration synchronization driven by a stored api_integrations configuration',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [],
    evidence: [
      'app/api/extensions/[id]/route.ts — reads, updates and deletes api_integrations rows; every response and audit record carries lib/reality/configuration-effect.ts INTEGRATION_SYNC_EFFECT (inEffect: false)',
      'no route creates a row and nothing outside that route and the schema reads the table or its apiEndpoint',
    ],
    targetWave: 2,
    notes:
      'Enabling an integration, setting a sync frequency or repointing an endpoint is recorded but starts and redirects nothing, because no synchronization runs from the configuration. A creation path was deliberately not added: it would store more configuration that nothing consumes. The synchronization worker and its provider qualification are the missing capability.',
  },
  {
    id: 'UE-REP-MANDATE-RECUSAL-DELEGATION',
    title: 'Representative mandate model: recusal, territory, privileged-matter restriction, temporary delegation',
    state: 'LIMITED',
    ownedBy: [
      'lib/authority/policies/case.ts',
      'lib/cases/case-authorization.ts',
      'lib/authority/store/lifecycle.ts',
      'app/api/governance/authority/delegations/route.ts',
      'app/api/governance/authority/delegations/[id]/accept/route.ts',
      'app/api/governance/authority/delegations/[id]/revoke/route.ts',
      'app/api/governance/authority/recusals/route.ts',
      'app/api/governance/authority/recusals/[id]/lift/route.ts',
    ],
    evidence: [
      'lib/authority/policies/case.ts; lib/cases/case-authorization.ts — every case read and action is a kernel decision over live relationships, supervisory mandates scoped by unit/territory/resource, validated delegations and recusals; caseReadScope lists only own or live non-recused kernel relationships; privileged matters need an explicit independent privileged-access grant',
      'lib/authority/__tests__/kernel-case.test.ts — territory scope, privileged-matter refusal for supervisors and delegates, recused assignee denied, lifted recusal, delegation revoked/expired/lapsed/self refused (pure kernel)',
      'db/__tests__/authority-kernel-lifecycle.pglite.test.ts — only a live office holder delegates delegable actions with acceptance; recusal lifted only by an authorised other, never the recused (PGlite)',
      'db/__tests__/governance-authority-routes.postgres.test.ts — served delegation, revocation and recusal/lift route handlers on a disposable native PostgreSQL (skipped without a database URL)',
    ],
    targetWave: 2,
    notes:
      'Previously NOT_IMPLEMENTED; recusal, territory-scoped supervisory mandates, privileged-matter restriction and temporary delegation are now ' +
      'enforced by the authority kernel and delegation/recusal are served by the governance authority routes (UE-GOV-AUTHORITY-STEWARD-APPOINTMENT). ' +
      'LIMITED, not REAL: HTTP routes only with no product screen; no operating-model policy has been stakeholder-validated or adopted for a customer; ' +
      'whether recorded case unit/territory facts are populated for real data is unverified. Not staging-proven; no served HTTP or browser run on the exact candidate.',
  },
  {
    id: 'UE-WORKAID-SPECIALIST-REFERRAL',
    title: 'WorkAid specialist referral, acknowledgement and milestone integration',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [],
    evidence: [
      'Union-side referral, consent and disclosure records exist (see UE-WORKAID-UNION-SIDE-DISCLOSURE); no counsel-side connector, transmission, acknowledgement, WSIB/WSIAT filing or Clio code exists',
      'Member and staff screens show union-side consent, document release and referral status. They do not show counsel progress, acknowledgement or a specialist feed',
    ],
    targetWave: 3,
    readinessImpact: 'non_blocking',
    disposition: 'OPTIONAL_NATIVE_CAPABILITY',
    notes:
      'WorkAid is an independent professional service with its own engagement, acceptance and filing authority. ' +
      'Prerequisites before any live progress is shown: an operational connector, referral authorization and ' +
      'member sharing consent, secure transmission with actual acknowledgement, WorkAid acceptance or rejection, ' +
      'purpose-limited document exchange, revocation and closure. Direct WorkAid engagement must not be ' +
      'visible to the union by membership alone. No Clio record, professional note or filing validity may be ' +
      'invented. Design reference only: the WorkAid v0.3 contracts under docs/union-eyes/workaid on the ' +
      'agents/workaid-prep-20261023 branch.',
  },
  {
    id: 'UE-WORKAID-UNION-SIDE-DISCLOSURE',
    title: 'WorkAid union-side consent, referral record, document authorisation and revocation',
    state: 'LIMITED',
    ownedBy: ['lib/authority/store/workaid-disclosure.ts', 'app/api/workaid/consents/route.ts', 'app/api/workaid/referrals/route.ts', 'components/workaid/workaid-journey.tsx'],
    evidence: [
      'db/__tests__/workaid-union-side.pglite.test.ts — consent scope, per-document authorisation, revocation, recusal and removed-representative denial, audit-fault rollback, cross-tenant isolation (PGlite on the real kernel storage; not a native or credentialed run)',
      'Counsel reads fail closed (COUNSEL_NOT_VERIFIABLE) because no CounselAssertionVerifier is configured',
    ],
    targetWave: 3,
    readinessImpact: 'non_blocking',
    disposition: 'OPTIONAL_NATIVE_CAPABILITY',
    notes:
      'A union-side record only: a referral is not delivery to counsel, and no counsel HTTP route or counsel UI exists. Member and staff screens call the union-side routes. ' +
      'Consent capture stays refused until a legally approved wording version is recorded. Two external gates stay separate and closed: ' +
      'counsel-side activation (a counsel-side system and its issuer allow-list) and key custody (UE-CONV-G-003).',
  },
  {
    id: 'UE-PLATFORM-USAGE-TELEMETRY',
    title: 'Platform usage telemetry: page views, sign-ins and feature adoption per organization',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['components/platform/usage-telemetry-notice.tsx'],
    evidence: [
      'No relation holds usage telemetry and nothing writes it: platform_login_events, platform_page_views and platform_feature_adoption exist in no migration, no Django model and no Drizzle declaration; the mismatch census (scripts/runtime/mismatch-census.ts, UE-CONV-H-013) found three dashboards querying them',
      'The analytics-admin, customer-success and sector-analytics dashboards no longer query them; they show the usage-telemetry notice instead of a zero (components/platform/usage-telemetry-notice.tsx)',
      'The customer-success health score is taken out of the signals that are recorded (status, active members, NPS, CLC affiliation, open grievances); it no longer awards points for logins or page views',
    ],
    targetWave: 5,
    notes:
      'Recording how union members move through the product is a privacy decision (purpose, consent, retention, who may see per-organization figures) that has not been made, ' +
      'and Microsoft Entra, not the application, issues sign-in events. The dashboards under app/[locale]/dashboard/{analytics-admin,customer-success,sector-analytics} are ' +
      'real pages over organization, member, grievance, agreement, ticket and NPS data, so they are not listed in ownedBy: an ownedBy page of a NOT_IMPLEMENTED entry is ' +
      'treated as an unconditional 404 by getRegistryTracked404DashboardRoutes.',
  },
  {
    id: 'UE-AI-SEMANTIC-SEARCH',
    title: 'Semantic search over the knowledge base: search, chatbot retrieval, targeted document ingest and exit-interview indexing (needs pgvector)',
    state: 'LIMITED',
    ownedBy: [
      'lib/ai/vector-readiness.ts',
      'lib/ai/knowledge-base-embeddings.ts',
      'lib/ai/chatbot-service.ts',
      'lib/services/ai/vector-search-service.ts',
      'lib/knowledge-transfer/indexing/semantic-indexer.ts',
      'lib/knowledge-transfer/search/hybrid-search.ts',
      'app/api/ai/search/route.ts',
      'app/api/ai/semantic-search/route.ts',
      'app/api/exit-interviews/[id]/index/route.ts',
      'app/api/ai/ingest/route.ts',
      'lib/ai/ingest-target.ts',
      'lib/ai/durable-ingest-index.ts',
      'lib/ai/retrieval-authorization.ts',
      'lib/ai/knowledge-source-governance.ts',
      'app/api/knowledge-base/[id]/revoke/route.ts',
    ],
    evidence: [
      'db/__tests__/semantic-search.postgres.test.ts (source governance) — an unlicensed or revoked source is never retrieved, a match carries its licence and attribution, and a revocation takes effect on the next retrieval with its reason kept; app/api/__tests__/ai-ingest.route.test.ts — a document is indexed only when it names its licence, approved purpose and attribution',
      'db/__tests__/semantic-search.postgres.test.ts — native, as union_eyes_runtime under FORCE row-level security: with no vector column the table still reads and writes through its declaration and search, write, chatbot retrieval and indexing all answer unavailable before anything is sent to the embedding service; with the column (PostgreSQL 15 and 16, pgvector installed on the disposable server by .github/workflows/ue-native-postgres.yml) the database scores and orders the matches, an expired, inactive or unembedded row is never returned, knowledge made from an exit interview is returned only for a level the reader may read and only with consent, one organization never sees another\'s rows, a vector of the wrong size is refused, and the indexer writes the row, its vector, the interview status and the audit record in one transaction',
      'lib/ai/vector-readiness.ts asks whether the vector extension and the column exist (cached for a minute); /api/ai/search and /api/ai/semantic-search answer 501 and the exit-interview index route answers 501 where they do not, and the chatbot answers without retrieved context',
      'knowledge_base.embedding is not declared in either Drizzle declaration of the table (a declared column is part of every select(), so it made every read of the table fail where pgvector is absent); it is read and written only through lib/ai/knowledge-base-embeddings.ts',
      'app/api/__tests__/ai-ingest.route.test.ts — an ingest naming no target is refused before the file is parsed; a case target needs the kernel case read and evidence-upload decisions and an agreement target needs agreement administration authority; rows are indexed under the caller organization, reported as stored without an embedding where none could be stored, and nothing is indexed when the audit record fails (mocked ports)',
      'lib/ai/__tests__/durable-ingest-index.test.ts — rows and per-chunk embeddings written under the admitted target; nothing written when the target write decision inside the transaction refuses; a failed audit fails the whole write',
      'lib/ai/__tests__/retrieval-authorization.test.ts — reference material and consented interview knowledge released, rows ingested without an admitted target (legacy ai_ingest) not released, case knowledge only on the kernel case decision for this caller, unrecognized sources fail closed',
    ],
    targetWave: 5,
    notes:
      'Source governance (SRC-03): every retrieval admits only sources carrying a licence, an approved purpose and an attribution, never a revoked one; an organization administrator revokes a source (POST /api/knowledge-base/[id]/revoke) and the revocation is kept with its reason. Existing rows without a licence are not retrievable until one is recorded. ' +
      'Works only where the deployment offers the pgvector extension, which is an operator decision: platform 0063 creates knowledge_base.embedding (vector(1536)) only on a server that offers it. ' +
      'Two paths write embeddings: the exit-interview indexer and the document ingest (POST /api/ai/ingest), which now requires a case/grievance or collective-agreement target, ' +
      'decided with the document write gates (kernel case read and evidence upload, or agreement administration authority) before the upload is parsed and again inside the write transaction, ' +
      'and stores its rows under that source, so retrieval releases case rows only on the case read decision. Legacy untargeted ai_ingest rows are no longer returned by retrieval. ' +
      'Other knowledge rows (bylaws, policies, summaries) are not embedded. ' +
      'cba_clauses.embedding and arbitration_decisions.embedding are text columns that nothing writes or converts, so clause and precedent semantic search answer unavailable on every database. ' +
      'The embedding model must produce 1536 numbers; any other size is refused. The match is an exact per-organization scan (no approximate index), which is correct at the current size of an organization\'s knowledge base. ' +
      'The native test runs in CI on PostgreSQL 15 and 16; where the extension is missing it fails (UE_NATIVE_REQUIRE_PGVECTOR) instead of skipping. ' +
      'The ingest target gate and retrieval release are proved by mocked-port route and unit tests only; not staging-proven.',
  },
  {
    id: 'UE-AI-PRECEDENT-MATCHING',
    title: 'AI matching of a claim to arbitration precedents',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/ai/match-precedents/route.ts', 'lib/services/ai/precedent-matching-service.ts'],
    evidence: [
      'app/api/__tests__/ai-match-precedents.route.test.ts — answers 501 in a canonical deployment, where arbitration decisions have no read authority, before any limit, entitlement or provider call; 501 where the precedent embedding is not a vector column; 501, not 500, when the search finds the precedent index unavailable',
      'app/api/ai/match-precedents/route.ts — requireContainedStorageAuthority(\'arbitration_decisions\') runs first (lib/reality/contained-storage.ts), then the vector readiness check for arbitration_decisions.embedding',
    ],
    targetWave: 5,
    notes:
      'Arbitration decisions have no application read authority in the canonical source and arbitration_decisions.embedding is a text column that nothing writes, ' +
      'so there is nothing to search: the route answers 501. The matching service code exists but no deployment reaches it. Needs a governed read authority for ' +
      'precedents and a real vector column before it can be anything other than NOT_IMPLEMENTED.',
  },
  {
    id: 'UE-AI-CASE-AGREEMENT-ASSISTANCE',
    title: 'AI case and agreement assistance (summarize, clause extraction, grievance triage, clause reasoning)',
    state: 'LIMITED',
    ownedBy: [
      'app/api/ai/summarize/route.ts',
      'app/api/ai/extract-clauses/route.ts',
      'app/api/ai/grievances/triage/route.ts',
      'app/api/ai/grievances/[id]/triage/route.ts',
      'app/api/ai/grievances/[id]/clause-reasoning/route.ts',
      'lib/ai/target-authorization.ts',
      'lib/ai/grievance-triage.ts',
      'lib/ai/clause-reasoning.ts',
      'lib/ai/retrieved-content.ts',
    ],
    evidence: [
      'app/api/__tests__/ai-summarize.route.test.ts — the knowledge row is looked up in the caller organization and its source decided by retrieval authorization before its text is read; crafted text is rendered inert inside the data block',
      'app/api/__tests__/ai-extract-clauses.route.test.ts — every target agreement (and every agreement of a batch) is decided on agreement administration authority before anything is extracted; a steward without live capacity and a foreign agreement extract nothing',
      'app/api/__tests__/ai-grievances-triage.route.test.ts; app/api/__tests__/ai-grievances-clause-reasoning.route.test.ts — a revoked case relationship and a foreign grievance answer 404 with nothing read, sent to a model or stored; crafted grievance text rendered inert',
      'lib/ai/__tests__/grievance-triage.test.ts; lib/ai/__tests__/clause-reasoning.test.ts — the kernel case read decision (lib/ai/target-authorization.ts) runs before any read or provider call; grievance text reaches the model only as escaped data; results persisted with their audit record in one transaction',
    ],
    targetWave: 0,
    notes:
      'Advisory output only. Triage and clause reasoning decide the grievance with the kernel case read decision before reading it and render its text through ' +
      'the retrieved-content isolation renderer; summarize decides the knowledge row source before reading its text and renders it the same way; clause extraction ' +
      'is decided on agreement administration authority before reading or calling a provider. A denied or absent target answers not found. Evidence is mocked-port ' +
      'route and unit tests; no real provider, native database or browser run. Not staging-proven; no served HTTP or browser run on the exact candidate.',
  },
  {
    id: 'UE-GOVERNANCE-POLICY-LIFECYCLE',
    title: 'Policy lifecycle governance: governed policies, approval chains, conflicts, replay, events and snapshots',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [
      'lib/governance/policy-lifecycle-unavailable.ts',
      'lib/governance/policy-approval-authority.ts',
      'app/api/governance/lifecycle/policies/route.ts',
      'app/api/governance/lifecycle/conflicts/route.ts',
      'app/api/governance/lifecycle/deprecation-watch/route.ts',
      'app/api/governance/lifecycle/policy-events/route.ts',
      'app/api/governance/lifecycle/snapshots/route.ts',
      'app/api/governance/lifecycle/policies/[id]/route.ts',
      'app/api/governance/lifecycle/policies/[id]/approvals/route.ts',
      'app/api/governance/lifecycle/policies/[id]/conflicts/route.ts',
      'app/api/governance/lifecycle/policies/[id]/lineage/route.ts',
      'app/api/governance/lifecycle/policies/[id]/replay/route.ts',
      'app/api/governance/lifecycle/policies/[id]/versions/route.ts',
      'app/api/governance/lifecycle/conflicts/[conflictId]/route.ts',
      'app/api/governance/lifecycle/snapshots/[at]/route.ts',
    ],
    evidence: [
      'The mismatch census (scripts/runtime/mismatch-census.ts, UE-CONV-H-013) found governed_policies, policy_approval_chains, policy_approval_actions, policy_conflicts, policy_replay_sessions, policy_governance_events and policy_governance_snapshots read and written through Union Eyes\' own database handle: they exist in no Union Eyes migration, Django model or Drizzle declaration (they are the platform\'s, @nzila/db/schema), so every call failed',
      'app/api/__tests__/governance-lifecycle-unavailable.contract.test.ts — all thirteen routes answer 501 for every method behind the administrator and entitlement gate, and import no database, audit or system-context code',
      'The pages (app/[locale]/dashboard/governance/lifecycle) and components (components/policy-governance) that called the routes were removed; nothing linked to them',
    ],
    targetWave: 6,
    notes:
      'What is missing is a decision, not a column: whose policies these are (the platform\'s or each organization\'s), who may approve them and where the record is kept. ' +
      'The handlers ran as the system role, so had the relations existed here an administrator of any one organization would have been writing policy for the whole platform, and the audit record would have sat in a different database from the change. ' +
      'lib/governance/policy-approval-authority.ts is the decision logic written for the approval path (identity and role from the session only; a body asserts neither) and stays, tested, until a store exists. ' +
      'apps/platform-admin reads policies and snapshots from these routes and shows the answer. Part of Governance Officer 2.1 G06 (policy creation, versioning, review and supersession), whose implementation is not certified.',
  },
  {
    id: 'UE-ACTION-SMS-SEND',
    title: 'Sending SMS messages and campaigns',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [
      'app/api/communications/sms/route.ts',
      'app/api/communications/sms/campaigns/route.ts',
      'app/api/communications/sms/conversations/route.ts',
      'components/communications/sms-console.tsx',
    ],
    evidence: [
      'POST on the three collection routes answers HTTP 501 (lib/api/records-a-send-only.ts): the rows record a send, and no route sends. The provider adapter that was in lib/services/messaging/sms-service.ts had no caller and was deleted; services/twilio-sms-service.ts sendSms is imported only by services/clc/remittance-notifications.ts, which nothing imports.',
      'sms_templates, sms_opt_outs and sms_campaign_recipients are CONTAINED_NO_AUTHORITY: there is no recipient list with recorded consent and no opt-out record, so the campaign builder and template editor were deleted rather than left to write nothing.',
      'components/communications/__tests__/sms-console.test.tsx — the console shows the stored messages and campaigns, offers no send and names this capability.',
    ],
    targetWave: 8,
    notes: 'A text to a member needs recorded consent and an honoured opt-out before the first one leaves; neither has an authority yet.',
  },
  {
    id: 'UE-ACTION-SMS-CONVERSATIONS',
    title: 'SMS inbox: marking conversations read and archiving them',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/communications/sms/conversations/[conversationId]/read/route.ts', 'components/communications/sms-inbox.tsx'],
    evidence: [
      'The read route answers HTTP 501; sms_conversations is open to the runtime role for SELECT and INSERT only (db/rls-storage-authority/communications-notifications.ts), so no update of a conversation can run, and no archive route exists.',
      'components/communications/__tests__/sms-inbox.test.tsx — the inbox lists what is stored, offers no state change and names this capability.',
    ],
    targetWave: 8,
  },
  {
    id: 'UE-ACTION-CHATBOT-MESSAGE-FEEDBACK',
    title: 'Chatbot message feedback (thumbs up / down)',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['components/ai/ai-chatbot.tsx'],
    evidence: [
      'chat_messages is open to the runtime role for SELECT and INSERT only (db/rls-storage-authority/communications-notifications.ts), so a rating cannot be stored on a message; the thumbs were removed rather than left to appear to record one.',
    ],
    targetWave: 8,
  },
  {
    id: 'UE-ACTION-CHATBOT-SESSION-ARCHIVE',
    title: 'Archive a chatbot session',
    state: 'LIMITED',
    ownedBy: ['app/api/chatbot/sessions/[sessionId]/archive/route.ts', 'components/ai/ai-chatbot.tsx'],
    evidence: [
      'POST archives the caller\'s own session (organization and user from the resolved session, never the body), moves it active to archived under a status predicate and writes its audit record in the same transaction; another member\'s or organization\'s session answers 404.',
      'app/api/__tests__/chatbot-session-archive.route.test.ts — the route against a mocked database; no native or staging proof of the row-level-security UPDATE path.',
    ],
    targetWave: 8,
    notes: 'Nothing is deleted: the transcript is kept. The UI no longer offers a "Delete" that only archived.',
  },
  {
    id: 'UE-ACTION-CALENDAR-ATTENDEES-RECURRENCE',
    title: 'Calendar event attendees and recurrence',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['components/calendar/EventDialog.tsx', 'app/api/events/[id]/occurrences/route.ts'],
    evidence: [
      'event_attendees is CONTAINED_NO_AUTHORITY (db/rls-storage-authority/reference-latent.ts) and /api/events/[id]/occurrences answers HTTP 501, so an attendee list or a recurrence rule would be stored or shown without ever taking effect; the event form offers neither.',
      'app/[locale]/calendar/__tests__/calendar-page.test.tsx and lib/calendar/event-form.test.ts — the form sends only the fields an event stores.',
    ],
    targetWave: 8,
  },
  {
    id: 'UE-ACTION-CALENDAR-SYNC',
    title: 'External calendar synchronization (Google, Outlook)',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['components/calendar/CalendarSyncManager.tsx', 'app/api/calendar-sync/connections/[id]/sync/route.ts', 'app/api/cron/calendar-sync/route.ts'],
    evidence: [
      'The provider OAuth callbacks create a connection with no calendar mapping, no route lists a provider\'s calendars or stores a mapping, the scheduled job answers "No calendar mappings configured", and a manual sync needs ids the screen cannot know: Connect, Sync now, Auto-sync and Direction would only look as though they did something.',
      'components/calendar/__tests__/calendar-sync-manager.test.tsx — the manager lists the real connections, disconnects them (reporting whether the provider revoked access) and shows CapabilityUnavailable for synchronization.',
    ],
    targetWave: 8,
    notes: 'A mapping step (choose the provider calendar and the local calendar) has to exist before Connect and Sync can return.',
  },
  {
    id: 'UE-ACTION-CAMPAIGN-SEND',
    title: 'Sending and scheduling communication campaigns',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/communications/campaigns/[id]/schedule/route.ts', 'app/api/communications/campaigns/[id]/send-test/route.ts'],
    evidence: [
      'schedule and send-test answer HTTP 501. The campaign sender (lib/services/messaging/campaign-service.ts) had no caller and was deleted, and no job reads a scheduled campaign: a campaign is a draft record and is never sent.',
      'The campaign pages create and show drafts and say that sending is not available in this release (CapabilityUnavailable capability="UE-ACTION-CAMPAIGN-SEND").',
      'The create route does not accept scheduledAt or sendImmediately and the item route blocks them in a PATCH (lib/api/__tests__/f12-communications.contract.test.ts): a body that scheduled or sent a campaign would be stored and never honoured.',
    ],
    targetWave: 8,
    notes: 'Sending needs recipients with recorded consent, an honoured unsubscribe and a delivery job; none exists. The one-click unsubscribe route (communications/unsubscribe/[recipientId]) is live and verifies a signed link, but nothing issues one.',
  },
  {
    id: 'UE-ACTION-NOTIFICATION-DELIVERY-PREFERENCES',
    title: 'Notification content categories, digest frequency and quiet hours',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/notifications/preferences/route.ts'],
    evidence: [
      'Content categories and a time zone have no column; digest frequency and quiet hours are stored but no sender reads them, so a control for them would only look as though it did something. app/[locale]/dashboard/settings/communications/page.tsx offers the per-channel switches the notification route reads and writes.',
      'app/[locale]/dashboard/settings/communications/__tests__ — the page reads and saves GET / PUT /api/notifications/preferences and shows the server\'s error when the save fails.',
    ],
    targetWave: 8,
  },
  {
    id: 'UE-HS-INSPECTION-SCHEDULING',
    title: 'Health & safety inspection scheduling',
    state: 'NOT_IMPLEMENTED',
    ownedBy: ['app/api/health-safety/inspections/route.ts'],
    evidence: [
      'POST /api/health-safety/inspections is the generic crud-factory create for safety_inspections, open to an administrator; no screen schedules an inspection, and the "Schedule Inspection" control that had no handler was removed from the inspections page rather than left dead.',
      'components/health-safety/__tests__ — the inspections list and stats show what is stored and offer no scheduling.',
    ],
    targetWave: 8,
  },
  {
    id: 'UE-HS-ATTACHMENTS',
    title: 'Hazard photos and incident attachments',
    state: 'NOT_IMPLEMENTED',
    ownedBy: [],
    evidence: [
      'No route stores an uploaded file for a hazard or an incident: the report forms had a draft and an attachment list that nothing saved, and both were removed. Fields the incidents route cannot store are written into the incident narrative instead of being dropped.',
      'components/health-safety/__tests__ — the hazard and incident forms submit what the routes accept and offer no attachment.',
    ],
    targetWave: 8,
  },
  // ------------------------------------------------------------------------
  // Served capability families that previously had no registry entry (registry truth).
  //
  // Each family below is served by route handlers in the current candidate. They are recorded as LIMITED because the
  // evidence is source, mocked-port route, PGlite and disposable native PostgreSQL tests only (native suites skip without
  // a database URL). None of them is staging-proven, browser-qualified or customer-adopted. Every route.ts under these
  // families must stay owned by an entry (lib/reality/__tests__/served-route-registry-coverage.test.ts).
  // ------------------------------------------------------------------------
  {
    id: 'UE-PROCEDURAL-RULES-CASE-PROCEDURE',
    title: 'Procedural rule administration and case procedure calculation',
    state: 'LIMITED',
    ownedBy: [
      'app/api/procedural-rules/sources/route.ts',
      'app/api/procedural-rules/rule-sets/route.ts',
      'app/api/procedural-rules/rule-sets/[id]/route.ts',
      'app/api/procedural-rules/rule-sets/[id]/lifecycle/route.ts',
      'app/api/procedural-rules/holiday-calendars/route.ts',
      'app/api/procedural-rules/holiday-calendars/[id]/lifecycle/route.ts',
      'app/api/cases/[caseId]/procedure/route.ts',
      'app/api/cases/[caseId]/procedure/calculate/route.ts',
      'app/api/cases/[caseId]/procedure/facts/route.ts',
      'app/api/cases/[caseId]/procedure/facts/[factId]/void/route.ts',
      'app/api/cases/[caseId]/procedure/exceptions/[exceptionId]/route.ts',
      'app/api/grievances/[id]/procedure/route.ts',
      'app/api/grievances/[id]/procedure/calculate/route.ts',
      'app/api/grievances/[id]/procedure/facts/route.ts',
      'app/api/grievances/[id]/procedure/facts/[factId]/void/route.ts',
      'app/api/grievances/[id]/procedure/exceptions/[exceptionId]/route.ts',
      'lib/services/cba-source-document.ts',
      'lib/procedural-rules/store.ts',
      'lib/procedural-rules/grievance-procedure.ts',
      'lib/procedural-rules/engine.ts',
      'lib/procedural-rules/route-support.ts',
      'components/procedure/rule-administration-console.tsx',
      'components/procedure/case-procedure-console.tsx',
    ],
    evidence: [
      'lib/procedural-rules/__tests__/procedural-store.pglite.test.ts — an open extraction-versus-rendering discrepancy of the agreement source refuses drafting and review until resolved; lib/services/__tests__/cba-source-document.pglite.test.ts — recorded by one source administrator, resolved only by another, each versioned and audited, nothing written when the audit fails (PATCH /api/cbas/[id]/source-document)',
      'app/api/__tests__/procedural-rules.route.test.ts — wrapper authentication, role floors, entitlement, body validation before service calls and caller-organization binding with mocked service ports',
      'lib/procedural-rules/__tests__/engine.golden.test.ts; lib/procedural-rules/__tests__/procedural-store.pglite.test.ts; lib/procedural-rules/__tests__/case-source.pglite.test.ts — day counting, versioned rule/calendar lifecycle and case-source binding against PGlite',
      'db/__tests__/procedural-rules.postgres.test.ts; db/__tests__/case-procedure-sources.postgres.test.ts — FORCE RLS tenant isolation and case procedure sources on a disposable native PostgreSQL (skipped without a database URL)',
      'components/procedure/__tests__/rule-administration-console.test.tsx; components/procedure/__tests__/case-procedure-console.test.tsx — controlled-port UI behaviour, not served browser evidence',
      'lib/procedural-rules/__tests__/procedure-extensions.golden.test.ts — hand-worked: reply and non-response escalation clocks from one presentation, per-level reply clocks, extension application/empowered decision/refusal/late grant/preserved timely application, joint mediation and empowered abeyance pauses, directive and statutory-classification tracks never falling back to the ordinary track; definitions refuse a late grant or abeyance without an authority',
      'lib/procedural-rules/__tests__/procedural-store.pglite.test.ts — an extension decision or abeyance is recorded only with the same-case mandate the adopted rule names (check wired; kernel mandate logic proven natively in representation tests), refusal writes nothing, an application alone leaves the deadline under review, a grant moves it',
    ],
    targetWave: 0,
    notes:
      'Rule sources, versioned rule sets and holiday calendars with independent review/adoption, and per-case procedural facts, exceptions and ' +
      'calculation. Extensions may follow an application/decision model with an empowered decision-maker, late grants only where the adopted rule permits; pauses may be governed (joint mediation by both parties, abeyance by an empowered mandate); separate tracks (directive, statutory classification) are selected by procedure route and never fall back. A calculated deadline is SYSTEM_CALCULATED and still goes through human confirmation; a recalculation never moves a confirmed date. ' +
      'No statutory rule content is adopted by the product for any customer. Not staging-proven; no served HTTP or browser run on the exact candidate.',
  },
  {
    id: 'UE-REP-WORKFLOWS-CASE-DECISIONS',
    title: 'Group grievance participants, representation records and source-bound case decisions',
    state: 'LIMITED',
    ownedBy: [
      'app/api/grievances/[id]/representation-records/route.ts',
      'app/api/grievances/[id]/group-participants/route.ts',
      'app/api/grievances/[id]/group-participants/[participantId]/withdraw/route.ts',
      'lib/representation-workflows/service.ts',
      'lib/representation-workflows/signing-delegation.ts',
      'lib/representation-workflows/case-decisions.ts',
      'components/procedure/representation-console.tsx',
    ],
    evidence: [
      'db/__tests__/governance-authority-routes.postgres.test.ts — a union signature needs a live, accepted case:sign_on_behalf delegation from a current executive office: refused without one, before acceptance, for another holder and after revocation (native); lib/representation-workflows/__tests__/service.pglite.test.ts — an executive title alone never signs a final-level handoff',
      'app/api/__tests__/representation-workflows.route.test.ts — wrapper membership/entitlement, body validation, caller-organization binding and service refusals mapped to 404/403/409 with mocked service ports',
      'lib/representation-workflows/__tests__/service.pglite.test.ts; lib/representation-workflows/__tests__/case-decisions.test.ts; lib/representation-workflows/__tests__/case-decisions-deadline-source.pglite.test.ts — consent per participant, approvals by distinct people, abandonment/beyond-control findings bound to the adopted source',
      'db/__tests__/representation-workflows.postgres.test.ts — FORCE RLS and cross-organization refusal on a disposable native PostgreSQL (skipped without a database URL)',
      'components/procedure/__tests__/representation-console.test.tsx — controlled-port UI behaviour, not served browser evidence',
    ],
    targetWave: 0,
    notes:
      'Records never close or change a grievance by themselves; grievance status and arbitration transitions consult the recorded decisions and recheck ' +
      'the adopted source and every required mandate. No decision calculates a legal conclusion. Not staging-proven; no served HTTP or browser run on the exact candidate.',
  },
  {
    id: 'UE-REP-HANDOFF-EXTERNAL-PACKETS',
    title: 'Final-level handoff packets, external packets and named external recipients',
    state: 'LIMITED',
    ownedBy: [
      'app/api/grievances/[id]/handoff-packets/route.ts',
      'app/api/grievances/[id]/handoff-packets/received/route.ts',
      'app/api/grievances/[id]/handoff-packets/[packetId]/attestation/route.ts',
      'app/api/grievances/[id]/handoff-packets/[packetId]/download/route.ts',
      'app/api/grievances/[id]/handoff-packets/[packetId]/lifecycle/route.ts',
      'app/api/grievances/[id]/handoff-packets/[packetId]/receipt/route.ts',
      'app/api/grievances/[id]/external-packets/route.ts',
      'app/api/grievances/[id]/external-recipients/route.ts',
      'app/api/representation/external-packets/route.ts',
      'app/api/representation/external-packets/[id]/route.ts',
      'app/api/representation/external-packets/[id]/actions/route.ts',
      'app/api/representation/external-packets/[id]/download/route.ts',
      'app/api/representation/recipient-code/route.ts',
      'lib/representation-workflows/handoff-packet.ts',
      'lib/representation-workflows/handoff-archive.ts',
      'lib/representation-workflows/packet-lifecycle.ts',
      'lib/representation-workflows/external-packet-prepare-service.ts',
      'lib/representation-workflows/external-packet-lifecycle-service.ts',
      'lib/representation-workflows/external-packet-release-service.ts',
      'lib/representation-workflows/external-recipient-link-service.ts',
      'lib/representation-workflows/external-recipient-service.ts',
      'components/procedure/packet-lifecycle-console.tsx',
      'components/procedure/handoff-archive-download.tsx',
      'components/procedure/received-handoff-archives.tsx',
      'components/procedure/external-packet-console.tsx',
      'components/procedure/external-packet-preparation-console.tsx',
      'components/procedure/external-recipient-console.tsx',
    ],
    evidence: [
      'app/api/__tests__/grievance-handoff-packets.route.test.ts; app/api/__tests__/packet-lifecycle.route.test.ts; app/api/__tests__/new-route-auth-denials.route.test.ts — wrapper/body/actor transport contract, injection refusal and unauthenticated denial with controlled ports',
      'lib/__tests__/external-packet-route-boundaries.test.ts — reviewed service delegation and audit binding of the external-packet routes (source evidence only)',
      'lib/representation-workflows/__tests__/handoff-packet.pglite.test.ts; lib/representation-workflows/__tests__/external-packet-lifecycle-program.pglite.test.ts; lib/representation-workflows/__tests__/external-recipient-service.pglite.test.ts — digest manifest, recipient-specific redaction, release and recipient-code lifecycle against PGlite',
      'db/__tests__/grievance-handoff-packets.postgres.test.ts; db/__tests__/packet-lifecycle-service.postgres.test.ts; db/__tests__/representation-packet-service.postgres.test.ts — disposable native PostgreSQL (skipped without a database URL)',
      'components/procedure/__tests__/packet-lifecycle-console.test.tsx; components/procedure/__tests__/external-packet-console.test.tsx; components/procedure/__tests__/external-recipient-console.test.tsx — controlled-port UI behaviour, not served browser evidence',
    ],
    targetWave: 0,
    notes:
      'Packets are assembled once for a named recipient with SHA-256 manifests, executive attestation, release and a receipt bound to an actual download. ' +
      'Linked documents are decided for the recipient by canonical document class authority (lib/documents/restricted-class-withholding.ts) and a withheld document is recorded by id, class and reason only; ' +
      'packet case records, timeline and representation records are not filtered by document class. No real external ' +
      'recipient, inbox or provider receipt has been exercised. Not staging-proven; no served HTTP or browser run on the exact candidate.',
  },
  {
    id: 'UE-GOV-AUTHORITY-STEWARD-APPOINTMENT',
    title: 'Governance authority routes (issuance rules, mandates, approvals, delegations, recusals, succession) and steward appointment',
    state: 'LIMITED',
    ownedBy: [
      'app/api/governance/authority/rules/route.ts',
      'app/api/governance/authority/rules/[id]/adoption/route.ts',
      'app/api/governance/authority/rules/[id]/activate/route.ts',
      'app/api/governance/authority/rules/[id]/retire/route.ts',
      'app/api/governance/authority/mandates/route.ts',
      'app/api/governance/authority/mandates/[id]/accept/route.ts',
      'app/api/governance/authority/mandates/[id]/approval-request/route.ts',
      'app/api/governance/authority/mandates/[id]/state/route.ts',
      'app/api/governance/authority/approvals/route.ts',
      'app/api/governance/authority/approvals/[id]/decisions/route.ts',
      'app/api/governance/authority/delegations/route.ts',
      'app/api/governance/authority/delegations/[id]/accept/route.ts',
      'app/api/governance/authority/delegations/[id]/revoke/route.ts',
      'app/api/governance/authority/recusals/route.ts',
      'app/api/governance/authority/recusals/[id]/lift/route.ts',
      'app/api/governance/authority/succession/route.ts',
      'app/api/stewards/route.ts',
      'app/api/stewards/[id]/activate/route.ts',
      'app/api/stewards/[id]/end/route.ts',
      'lib/governance/authority-route-support.ts',
      'lib/governance/authority-route-schemas.ts',
      'lib/authority/store/lifecycle.ts',
      'lib/authority/store/steward-appointment.ts',
      'lib/authority/store/governance-registry.ts',
      'lib/governance/authority-client.ts',
      'components/governance/authority-console.tsx',
      'app/[locale]/dashboard/governance/authority/page.tsx',
    ],
    evidence: [
      'db/__tests__/governance-authority-routes.postgres.test.ts — actual route handlers on a disposable native PostgreSQL (skipped without a database URL): rule register readable by any active member and by no other organization, approval queue visible to its requester and named approvers with the kernel verdict and never to an unnamed member or another tenant, recusal register shows the reason only to its declarer and lists others only to an office that may lift them, no active rule issues nothing, two independent adopters, independent mandate approval, title-only executive and non-delegable action refused, delegation revoke, recused approver refused until lifted by another office, atomic succession, wrong tenant and affiliated-parent administrator refused',
      'db/__tests__/authority-kernel-lifecycle.pglite.test.ts; db/__tests__/authority-kernel-revocation.pglite.test.ts — issuance, delegation, recusal and revocation lifecycle against PGlite',
      'e2e/runtime/14-governed-authority-contexts.spec.ts — runtime journey specification; not executed against staging',
      'components/governance/__tests__/authority-console.test.tsx — console over controlled HTTP transport: register display, approval decision read back, kernel refusal code shown without a success claim, unconfirmed write blocks further writes until reload, French, wrong organization refused; not served browser evidence',
    ],
    targetWave: 0,
    notes:
      'The governance authority console (/dashboard/governance/authority) drives these routes and reads every write back; it decides nothing itself. ' +
      'The steward route POST proposes an appointment that ' +
      'is effective only after the kernel governance:approve decision; GET remains the steward directory. Issuing authority is never the issued authority ' +
      'and with no active rule nothing is issued. No customer has adopted an instrument. Not staging-proven; no served HTTP or browser run on the exact candidate.',
  },
  {
    id: 'UE-GOV-TRUSTEESHIP',
    title: 'Trusteeship: proposal, independent activation, mandate suspension and reviewed ending',
    state: 'LIMITED',
    ownedBy: [
      'app/api/governance/trusteeships/route.ts',
      'app/api/governance/trusteeships/[id]/activate/route.ts',
      'app/api/governance/trusteeships/[id]/end-request/route.ts',
      'app/api/governance/trusteeships/[id]/end/route.ts',
      'lib/authority/store/trusteeship.ts',
      'components/governance/authority-console.tsx',
    ],
    evidence: [
      'db/__tests__/governance-trusteeship-routes.postgres.test.ts — actual route handlers on a disposable native PostgreSQL (skipped without a database URL): self-serving proposal and suspended approver refused, activation only on independent kernel approval pausing officer mandates in the same transaction, ending only on a second approval with each suspended mandate restored or revoked, database refusal of incomplete ending/rewrite/delete, wrong tenant refused',
    ],
    targetWave: 0,
    notes:
      'Trusteeship scope itself grants no kernel power. Proposed, activated and ended from the governance authority console. No customer has adopted a trusteeship instrument. ' +
      'Not staging-proven; no served HTTP or browser run on the exact candidate.',
  },
  {
    id: 'UE-GOV-INSTRUMENT-VERSIONS',
    title: 'Append-only versioned governance instruments (protocols, policies, authorized interpretations)',
    state: 'LIMITED',
    ownedBy: [
      'app/api/governance/instruments/[kind]/[key]/versions/route.ts',
      'app/api/governance/instruments/[kind]/[key]/versions/[versionId]/approve/route.ts',
      'lib/authority/store/governance-instruments.ts',
      'components/governance/authority-console.tsx',
    ],
    evidence: [
      'db/__tests__/governance-instrument-versions.postgres.test.ts — actual route handlers on a disposable native PostgreSQL (skipped without a database URL): append-only versions, kernel-only approval, revision never overwrites the approved version, revoked approver no longer counts, current version never moves backwards, wrong tenant refused',
    ],
    targetWave: 0,
    notes:
      'Saving appends an unapproved version; the current version is the highest approved one. Read, appended and put in force from the governance authority console. The general ' +
      'governance policy lifecycle routes remain NOT_IMPLEMENTED (UE-GOVERNANCE-POLICY-LIFECYCLE). Not staging-proven; no served HTTP or browser run on the exact candidate.',
  },
  {
    id: 'UE-SUPPORT-ACCESS-GRANTS',
    title: 'Customer-approved, time-boxed support access grants, aggregate support diagnostics and a scoped read-only support view',
    state: 'LIMITED',
    ownedBy: [
      'app/api/admin/support-access/route.ts',
      'app/api/admin/support-access/[id]/route.ts',
      'app/api/platform/support-access/route.ts',
      'app/api/platform/support-access/diagnostics/route.ts',
      'lib/support-access/support-access-service.ts',
      'lib/support-access/support-diagnostics.ts',
      'lib/support-access/support-view.ts',
      'components/operations/operational-controls.tsx',
    ],
    evidence: [
      'app/api/__tests__/support-access.route.test.ts — platform floor, platform title without a live mandate refused, expired/revoked/unapproved/foreign grant answered 404, with mocked ports',
      'lib/support-access/support-grant-authority.pglite.test.ts — actual lifecycle services against PGlite: raw title authority, forged actor/provenance and direct approval refused; distinct verified approver with a database-clock window; legacy approvals not promoted to the diagnostic reader',
      'lib/support-access/support-grant-authority.pglite.test.ts — scoped support view: configuration and queue metadata only; grant re-checked on the database clock under the grant lock before and after the read; refused after revocation, after expiry, without a platform mandate, from a customer-bound session, for another grantee or organization, and for legacy or unapproved grants; platform and consenting-organization audit rows written in the read transaction; an audit failure returns nothing',
      'db/__tests__/support-access.postgres.test.ts; db/__tests__/operational-controls.postgres.test.ts — request, distinct-administrator approval with database-clock expiry, requester/grantee approval refused, expiry, cross-organization refusal on a disposable native PostgreSQL (skipped without a database URL)',
      'components/operations/operational-controls.test.tsx — controlled-port UI behaviour, not served browser evidence',
    ],
    targetWave: 0,
    notes:
      'A grant serves no case content. A live operational_diagnostics grant serves two read projections: aggregate ingestion states through the ' +
      'platform-session-bound database reader, and a scoped support view (organization configuration and queue metadata) read under the system role ' +
      'after a separate platform-mandate check. Emergency break-glass access remains NOT_IMPLEMENTED (UE-EMERGENCY-DECLARATION). ' +
      'Not staging-proven; no served HTTP or browser run on the exact candidate.',
  },
  {
    id: 'UE-INBOUND-INTEGRATION',
    title: 'Signed inbound integration deliveries, source administration, mappings, quarantine and receipts',
    state: 'LIMITED',
    ownedBy: [
      'app/api/integrations/inbound/webhooks/route.ts',
      'app/api/admin/integrations/inbound/sources/route.ts',
      'app/api/admin/integrations/inbound/sources/[sourceKey]/overview/route.ts',
      'app/api/admin/integrations/inbound/sources/[sourceKey]/retention/route.ts',
      'app/api/admin/integrations/inbound/sources/[sourceKey]/revoke/route.ts',
      'app/api/admin/integrations/inbound/sources/[sourceKey]/credentials/route.ts',
      'app/api/admin/integrations/inbound/sources/[sourceKey]/deliveries/route.ts',
      'app/api/admin/integrations/inbound/sources/[sourceKey]/events/publish/route.ts',
      'app/api/admin/integrations/inbound/sources/[sourceKey]/mappings/route.ts',
      'app/api/admin/integrations/inbound/sources/[sourceKey]/mappings/[version]/adopt/route.ts',
      'app/api/admin/integrations/inbound/sources/[sourceKey]/mappings/[version]/preview/route.ts',
      'app/api/admin/integrations/inbound/credentials/[keyId]/revoke/route.ts',
      'app/api/admin/integrations/inbound/deliveries/execute/route.ts',
      'app/api/admin/integrations/inbound/receipts/[receiptId]/retry/route.ts',
      'app/api/admin/integrations/inbound/quarantine/[receiptId]/candidate/route.ts',
      'app/api/admin/integrations/inbound/quarantine/[receiptId]/resolve/route.ts',
      'lib/integrations/inbound/index.ts',
      'lib/integrations/inbound/signed-delivery.ts',
      'lib/integrations/inbound/durable-inbound-executor.ts',
      'lib/integrations/inbound/inbound-source-admin.ts',
      'lib/integrations/inbound/quarantine-resolution.ts',
      'components/admin/inbound-integration-console.tsx',
    ],
    evidence: [
      'db/__tests__/inbound-integration-execution.postgres.test.ts — retention (platform 0123): an executed payload expires only 180 days after execution, keeping digest, receipt and who expired it; storage refuses an early or restoring change and any deletion; a pending delivery is never expired; quarantine review then reports SOURCE_RECORD_EXPIRED (admin-observations unit)',
      'app/api/__tests__/integrations-inbound-signed.route.test.ts — signature verified before the body is read, schema validation, records only for the verified connection',
      'app/api/__tests__/admin-integrations-inbound.route.test.ts; app/api/__tests__/inbound-admin-journey.route.test.ts — administrator and organization context on every route, pinned receipt retry, foreign/altered receipt refusal, preview returns codes only',
      'lib/integrations/inbound/__tests__/signed-delivery.test.ts; lib/integrations/inbound/__tests__/delivery-recovery.test.ts; lib/integrations/inbound/__tests__/outbox-recovery.test.ts — delivery verification and recovery units',
      'db/__tests__/inbound-integration-execution.postgres.test.ts — valid inbound case with link, audit, receipt and pending event committed together; replay, reused-key refusal, malformed/unmappable receipts, audit-fault retry on a disposable native PostgreSQL (skipped without a database URL)',
      'components/admin/__tests__/inbound-integration-console.test.tsx — controlled-port UI behaviour, not served browser evidence',
    ],
    targetWave: 0,
    notes:
      'No real external source system or credential exchange has been exercised; outbound publication transport is not qualified against a provider. ' +
      'Distinct from the stored api_integrations configuration, which still drives nothing (UE-EXT-INTEGRATION-SYNC). Not staging-proven; no served HTTP or browser run on the exact candidate.',
  },
  {
    id: 'UE-INGEST-MANIFEST-CROSSWALK-PROVENANCE',
    title: 'Import source manifests, person-identity crosswalk and imported document digest verification',
    state: 'LIMITED',
    ownedBy: [
      'app/api/admin/ingest/manifests/route.ts',
      'app/api/admin/ingest/person-crosswalk/route.ts',
      'app/api/admin/ingest/documents/[documentId]/verify/route.ts',
      'lib/ingestion/source-manifest.ts',
      'lib/ingestion/person-identity.ts',
      'lib/ingestion/document-evidence.ts',
    ],
    evidence: [
      'app/api/__tests__/admin-ingest-manifests-evidence.route.test.ts — manifest declaration, person crosswalk declaration and digest verification as the caller in the tenant transaction, with mocked ports',
      'lib/ingestion/__tests__/document-admission.pglite.test.ts — a source reference is never admitted content; matching clean bytes admitted atomically',
      'db/__tests__/import-person-identity.postgres.test.ts — immutable evidence relations with FORCE RLS and foreign-tenant refusal on a disposable native PostgreSQL (skipped without a database URL)',
    ],
    targetWave: 0,
    notes:
      'Administrator HTTP surfaces only. A verified digest alone is not available content. Imports link people only through governed identity, never by name. ' +
      'Historical migration of real customer data is not performed. Not staging-proven; no served HTTP or browser run on the exact candidate.',
  },
  {
    id: 'UE-MEMBER-LIFECYCLE-TRANSFERS-IDENTITY-REVIEW',
    title: 'Member lifecycle facts, effective-dated transfers and member/case-person identity review',
    state: 'LIMITED',
    ownedBy: [
      'app/api/members/[id]/lifecycle/route.ts',
      'app/api/members/[id]/rights/route.ts',
      'app/api/membership-transfers/route.ts',
      'app/api/membership-transfers/[id]/route.ts',
      'app/api/member-identity-reviews/route.ts',
      'app/api/member-identity-reviews/[id]/route.ts',
      'app/api/admin/member-identity-reviews/route.ts',
      'app/api/grievances/[id]/person-identity-reviews/route.ts',
      'app/api/grievances/[id]/person-identity-reviews/receipts/[proposalId]/route.ts',
      'lib/membership/lifecycle/service.ts',
      'lib/membership/lifecycle/transfers.ts',
      'lib/membership/lifecycle/identity-reviews.ts',
      'lib/authority/store/case-person-review.ts',
      'lib/membership/lifecycle/rights-policy.ts',
      'lib/membership/lifecycle/rights.ts',
      'lib/services/member-access-revocation-service.ts',
      'app/api/governance/authority/dormant/route.ts',
      'components/members/member-lifecycle-console.tsx',
      'components/members/member-identity-review-console.tsx',
      'components/members/member-rights-panel.tsx',
    ],
    evidence: [
      'app/api/__tests__/member-lifecycle-routes.test.ts; app/api/__tests__/case-person-review-routes.test.ts — route adapter and validation with controlled service ports; denial and failed readback never become empty success',
      'db/__tests__/member-lifecycle-facts.postgres.test.ts; db/__tests__/case-person-reconciliation.postgres.test.ts; db/__tests__/membership-identity-evidence.postgres.test.ts — retained effective instants, replay, foreign/fabricated actor refusal, coupled audit and non-destructive identity resolution on a disposable native PostgreSQL (skipped without a database URL)',
      'components/members/__tests__/member-lifecycle-console.test.tsx; components/members/__tests__/member-identity-review-console.test.tsx; components/members/__tests__/member-rights-panel.test.tsx — controlled-port UI behaviour, not served browser evidence',
      'lib/membership/lifecycle/__tests__/rights-policy.test.ts; db/__tests__/member-rights-policy.postgres.test.ts — rights determination under a policy adopted through the versioned governance instrument: no policy presumes nothing, representation never conditioned on standing, missing deduction leaves representation, unknown or reviewable facts and unheld attestations escalated, bargaining-unit employment, own-or-administrator read, wrong tenant refused (native skipped without a database URL)',
      'lib/services/__tests__/member-access-revocation-service.test.ts; app/api/admin/users/[userId]/__tests__/route.offboarding-parity.test.ts; db/__tests__/governance-authority-routes.postgres.test.ts — reinstatement refused (409) while mandates, delegations or explicit case assignments from before the membership ended remain live, or when they cannot be counted; the count reads the kernel store natively; the dormant-authority register lists exactly that census, describing only what the caller could end',
    ],
    targetWave: 0,
    notes:
      'Lifecycle facts and transfers record allocation, standing and review; they never move cases or mint account or destination authority. ' +
      'Facts are documentary: they change no authority. Rights (representation, democratic vote, candidacy, strike/ratification vote) are a read-only determination ' +
      'under the organization\'s adopted policy/member-rights instrument; with no adopted policy nothing is presumed. A membership end leaves its mandates, delegations and case ' +
      'assignments denied by the kernel, and reinstatement is refused until each is ended through its own governed route (listed by the dormant-authority register); authority to be kept is issued afresh after reinstatement under the rules then in force, so authority is never revived silently. A grant racing a reinstatement cannot slip through: issuance refuses a holder or issuer whose membership is not active, so it either reads the membership inactive and is refused or follows the reinstatement as a fresh act. Identity review binds a source key to one existing membership and never merges people. ' +
      'Bulk organization member transfer remains NOT_IMPLEMENTED (UE-ORG-MEMBERS-BULK-TRANSFER). Not staging-proven; no served HTTP or browser run on the exact candidate.',
  },
  {
    id: 'UE-HS-GOVERNED-INCIDENT-WORKFLOW',
    title: 'Governed health-and-safety incident intake, committee case contexts and intake follow-ups',
    state: 'LIMITED',
    ownedBy: [
      'app/api/health-safety/incidents/route.ts',
      'app/api/health-safety/incidents/[id]/route.ts',
      'app/api/health-safety/incidents/[id]/close/route.ts',
      'app/api/health-safety/incidents/case-options/route.ts',
      'app/api/health-safety/incidents/stats/route.ts',
      'app/api/health-safety/incidents/trends/route.ts',
      'app/api/health-safety/committee-contexts/route.ts',
      'app/api/health-safety/committee-contexts/[id]/route.ts',
      'app/api/health-safety/committee-contexts/[id]/incidents/route.ts',
      'app/api/health-safety/intake-followups/route.ts',
      'app/api/health-safety/intake-followups/[id]/route.ts',
      'lib/health-safety/incident-authority.ts',
      'lib/health-safety/incident-intake.ts',
      'lib/health-safety/incident-records.ts',
      'lib/health-safety/workflows.ts',
      'components/health-safety/HealthSafetyWorkflowEntry.tsx',
      'components/health-safety/IntakeFollowupQueue.tsx',
      'components/health-safety/CaseCommitteeContextPanel.tsx',
    ],
    evidence: [
      'lib/health-safety/workflows.pglite.test.ts; lib/health-safety/incident-product.pglite.test.ts — actual services, canonical auth, forced RLS and audit with PGlite transport, not served HTTP',
      'db/__tests__/health-safety-workflows.postgres.test.ts — receipt-only member report, anonymous linking refused, designated representative with current case authority for clinical handling, on a disposable native PostgreSQL (skipped without a database URL)',
      'app/api/__tests__/health-safety-incident-anonymity.pglite.test.ts; app/api/__tests__/health-safety-close-transition.route.test.ts; app/api/__tests__/health-safety-incidents-trends-tenant.route.test.ts; app/api/health-safety/__tests__/hazards-incidents-submission.integration.test.ts — anonymity, close transition, tenant-bound trends, and 501 refusal when the canonical incident programme is absent',
      'components/health-safety/__tests__/workflow-entry-queue.test.tsx — controlled-port UI behaviour, not served browser evidence',
    ],
    targetWave: 0,
    notes:
      'Incident storage requires the canonical SQL programme and answers 501 without it. Clinical facts are handled only under current case authority; ' +
      'committee context is limited to the reviewed case scope. Hazards, inspections, ' +
      'corrective actions and attachments are separate entries. Not staging-proven; no served HTTP or browser run on the exact candidate.',
  },
  {
    id: 'UE-OPERATIONAL-INCIDENT-REGISTER',
    title: 'Operational and privacy incident register with accountable ownership',
    state: 'LIMITED',
    ownedBy: [
      'lib/operations/on-call-alert.ts',
      'app/api/admin/operations/incidents/route.ts',
      'app/api/admin/operations/incidents/[id]/route.ts',
      'lib/operations/incident-control.ts',
      'lib/operations/control-api.ts',
      'components/operations/operational-controls.tsx',
    ],
    evidence: [
      'db/__tests__/operational-controls.postgres.test.ts — a high incident commits, then pages a configured loopback on-call endpoint with an HMAC-signed body carrying identifiers, kind and severity only; delivered and refused (503) outcomes are each recorded as an audit fact; another organization cannot record against it. lib/operations/__tests__/on-call-alert.test.ts — threshold, https-only configuration, signature and truthful outcomes',
      'lib/operations/__tests__/incident-control.pglite.test.ts — accountable ownership, containment/remediation, version conflicts, audit rollback and constrained closure against PGlite',
      'db/__tests__/operational-controls.postgres.test.ts — FORCE RLS against foreign tenants, restricted intake, concurrent duplicate convergence on a disposable native PostgreSQL (skipped without a database URL)',
      'app/api/__tests__/new-route-auth-denials.route.test.ts — unauthenticated callers reach no effect port',
      'components/operations/operational-controls.test.tsx — controlled-port UI behaviour, not served browser evidence',
    ],
    targetWave: 0,
    notes:
      'Shares the incident service with UE-PRIVACY-INCIDENT-WORKFLOW, which keeps the privacy-specific review. Alert delivery to an on-call channel and ' +
      'dependency probes are not wired. Not staging-proven; no served HTTP or browser run on the exact candidate.',
  },
] as const;

/**
 * Look up a capability by id. Returns `undefined` if unknown — callers
 * must decide whether to treat the absence as `NOT_IMPLEMENTED` or fail.
 */
export function getCapability(id: string): Capability | undefined {
  return CAPABILITY_REGISTRY.find((c) => c.id === id);
}

/**
 * All capabilities whose state matches the predicate. Used by anti-theatre
 * CI checks to enumerate NOT_IMPLEMENTED and DEMO_ONLY entries.
 */
export function capabilitiesInState(state: CapabilityState): readonly Capability[] {
  return CAPABILITY_REGISTRY.filter((c) => c.state === state);
}

/**
 * Wave 0 §7 — Route reconciliation invariant.
 *
 * Return the set of dashboard route paths (as they appear in navigation
 * items — always beginning with `/dashboard/…`) whose owning capability
 * is `NOT_IMPLEMENTED` AND owns an `app/[locale]/dashboard/**` page.
 * These surfaces are guaranteed to render HTTP 404 in every deployed
 * environment (the page body reduces to `notFound()`).
 *
 * Consumers use this to enforce the §7 invariant: no navigation surface
 * may advertise an unconditional-404 route unless that route is
 * registry-tracked here.
 *
 * `DISABLED` routes are intentionally NOT included: they are only 404
 * in production (gated by `process.env.NODE_ENV === 'production'`) and
 * remain reachable in local dev. Use {@link getConditionalProduction404DashboardRoutes}
 * for that case.
 *
 * The returned strings are `/dashboard/…` prefixed and do NOT include
 * the `[locale]` segment (matches how navigation items are authored).
 */
export function getRegistryTracked404DashboardRoutes(): readonly string[] {
  return collectDashboardRoutesForStates(['NOT_IMPLEMENTED']);
}

/**
 * The NOT_IMPLEMENTED capabilities that own each tracked dashboard page, by route. A capability lists a dashboard page in `ownedBy` only when the page is
 * wholly its surface, and a page that stands in for a capability that does not exist must be honest about it: it is either a bare `notFound()` or it renders
 * `<CapabilityUnavailable capability="…">` naming the capability that owns it. A page that is partly live (a tab or a form was removed from it) is not listed:
 * its unavailable part is the component or route that was removed, not the page.
 */
export function getRegistryTrackedDashboardPageOwners(): ReadonlyMap<string, readonly string[]> {
  const owners = new Map<string, string[]>();
  for (const cap of CAPABILITY_REGISTRY) {
    if (cap.state !== 'NOT_IMPLEMENTED') continue;
    for (const owned of cap.ownedBy) {
      const m = owned.match(/^app\/\[locale\]\/(dashboard\/[^/]+(?:\/[^/]+)*)\/(?:page|layout)\.tsx$/);
      if (!m) continue;
      owners.set(`/${m[1]}`, [...(owners.get(`/${m[1]}`) ?? []), cap.id]);
    }
  }
  return owners;
}

/**
 * Return dashboard routes whose owning capability is `DISABLED` (i.e.
 * always 404 in production but reachable in local dev). Kept separate
 * from the NOT_IMPLEMENTED set because the two carry different
 * invariants: NOT_IMPLEMENTED pages MUST have a body of only
 * `notFound()`, while DISABLED pages have a real body guarded by a
 * `process.env.NODE_ENV === 'production'` check.
 */
export function getConditionalProduction404DashboardRoutes(): readonly string[] {
  return collectDashboardRoutesForStates(['DISABLED']);
}

function collectDashboardRoutesForStates(states: readonly CapabilityState[]): readonly string[] {
  const result: string[] = [];
  for (const cap of CAPABILITY_REGISTRY) {
    if (!states.includes(cap.state)) continue;
    for (const owned of cap.ownedBy) {
      const m = owned.match(/^app\/\[locale\]\/(dashboard\/[^/]+(?:\/[^/]+)*)\/(?:page|layout)\.tsx$/);
      if (!m) continue;
      const route = `/${m[1]}`;
      if (!result.includes(route)) result.push(route);
    }
  }
  return result;
}
