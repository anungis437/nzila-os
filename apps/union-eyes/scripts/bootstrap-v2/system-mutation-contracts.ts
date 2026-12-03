import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { compileSecurity, type SecurityRule } from './security'
import { hash, root, type V2Plan } from './source'

const callers = {
  alert_executions: 'services/observability/realtime-alerting-service.ts',
  alert_rules: 'services/observability/realtime-alerting-service.ts',
  audit_logs: 'backend/core/models.py',
  campaigns: 'app/api/communications/webhooks/resend/route.ts',
  communication_preferences: 'app/api/communications/unsubscribe/[recipientId]/route.ts',
  consent_records: 'app/api/communications/unsubscribe/[recipientId]/route.ts',
  contribution_rates: 'lib/services/external-data/wage-enrichment-service.ts',
  cost_of_living_data: 'lib/services/external-data/wage-enrichment-service.ts',
  council_elections: 'app/api/elections/[id]/route.ts',
  data_subject_access_requests: 'services/provincial-privacy-service.ts',
  domain_events: 'backend/services/events/dispatcher.py',
  external_data_sync_log: 'lib/services/external-data/wage-enrichment-service.ts',
  golden_shares: 'app/api/governance/golden-share/route.ts',
  holidays: 'lib/canadian-labour-standards/statutory-holidays.ts',
  integration_idempotency_keys: 'backend/services/integration_control_plane/views.py',
  integration_registry: 'backend/services/integration_control_plane/views.py',
  message_log: 'app/api/communications/unsubscribe/[recipientId]/route.ts',
  mission_audits: 'app/api/governance/mission-audits/route.ts',
  notification_delivery_log: 'lib/services/notification-service.ts',
  notification_queue: 'lib/services/notification-service.ts',
  organization_members: 'lib/services/member-access-revocation-service.ts',
  organizations: 'app/api/organizations/route.ts',
  pilot_applications: 'app/api/pilot/apply/[id]/commercial-transition/route.ts',
  // The signed inbound route records a verified delivery as the system principal (platform 0092).
  ue_integration_inbound_deliveries: 'lib/integrations/inbound/signed-delivery.ts',
  reserved_matter_votes: 'app/api/governance/reserved-matters/[id]/class-b-vote/route.ts',
  union_density: 'lib/services/external-data/wage-enrichment-service.ts',
  user_notification_preferences: 'app/api/notifications/preferences/route.ts',
  wage_benchmarks: 'lib/services/external-data/wage-enrichment-service.ts',
  deadline_audit_events: 'lib/deadline-engine/audit.ts',
  deadline_reassignment_convergence: 'lib/deadline-engine/assignment-sync.ts',
  deadline_reminder_executions: 'lib/deadline-engine/reminder-worker.ts',
  deadline_reminders: 'lib/deadline-engine/reminder-worker.ts',
  employer_execution_artifacts: 'lib/workers/employer-execution/process-evidence-seal.ts',
  employer_execution_compliance_events:
    'lib/workers/employer-execution/process-compliance-watchdog.ts',
  employer_execution_replays: 'lib/workers/employer-execution/process-replay-run.ts',
  fee_adjustments: 'services/platform-economics/transaction-fee-engine.ts',
  platform_payments: 'services/platform-economics/billing-service.ts',
  transaction_fee_events: 'services/platform-economics/transaction-fee-engine.ts',
  icra_assessment_answers: 'app/api/icra/[assessmentId]/answer/route.ts',
  icra_assessments: 'app/api/icra/start/route.ts',
  icra_continuity_scores: 'app/api/icra/submit/route.ts',
  icra_followup_recommendations: 'app/api/icra/submit/route.ts',
  icra_governance_flags: 'app/api/icra/submit/route.ts',
  icra_maturity_profiles: 'app/api/icra/submit/route.ts',
  icra_organizations: 'app/api/icra/start/route.ts',
  workbook_purchases: 'app/api/payments/webhooks/stripe/route.ts',
  workbooks: 'app/api/payments/webhooks/stripe/route.ts',
  // Relations whose SYSTEM mutation authority entered the plan with the 2026-10-29 (R-46) and 2026-11-04
  // regenerations. Each caller is the source file, listed in the relation's supportingCapability, that
  // performs the mutation under the system role or opens the system context in which it runs.
  contact_submissions: 'app/api/contact/route.ts',
  cookie_consents: 'app/api/gdpr/cookie-consent/route.ts',
  document_intakes: 'lib/documents/intake-lifecycle.ts',
  email_address_suppressions: 'lib/communications/address-suppression.ts',
  geofence_events: 'app/api/cron/location-retention/route.ts',
  in_app_notifications: 'app/api/rewards/cron/route.ts',
  location_deletion_log: 'app/api/cron/location-retention/route.ts',
  location_tracking: 'app/api/cron/location-retention/route.ts',
  member_location_consent: 'app/api/cron/location-retention/route.ts',
  member_roles: 'db/queries/enhanced-rbac-queries.ts',
  newsletter_list_subscribers: 'app/api/communications/webhooks/resend/route.ts',
  org_subscriptions: 'app/api/pilot/apply/[id]/commercial-transition/route.ts',
  payment_allocations: 'services/platform-economics/billing-service.ts',
  permission_exceptions: 'db/queries/enhanced-rbac-queries.ts',
  pilot_fixture_rows: 'app/api/pilot/bootstrap/cupe/route.ts',
  platform_invoice_line_items: 'app/api/pilot/apply/[id]/commercial-transition/route.ts',
  platform_invoices: 'services/platform-economics/billing-service.ts',
  public_intake_audit_events: 'lib/public-intake/intake-audit.ts',
  rbac_audit_log: 'db/queries/enhanced-rbac-queries.ts',
  role_definitions: 'db/queries/enhanced-rbac-queries.ts',
  scim_configurations: 'lib/scim/scim-token.ts',
  scim_events_log: 'lib/scim/events-log.ts',
  scim_provisioned_users: 'lib/scim/provisioned-members.ts',
  workbook_memory_holders: 'lib/workbook/access-control.ts',
  workbook_modules: 'app/api/workbook/start/route.ts',
  // Gate 0 final-residual relations. Each entry names the source that performs the mutation under SYSTEM
  // context; tenant-only writers are deliberately absent from this census.
  billing_automation_runs: 'app/api/cron/billing-lifecycle/route.ts',
  equity_purpose_consents: 'lib/equity/retention.ts',
  equity_self_identification_records: 'lib/equity/retention.ts',
  pilot_commercial_acceptances:
    'app/api/pilot/apply/[id]/commercial-offer/[offerId]/accept/route.ts',
  pilot_commercial_offers: 'app/api/pilot/apply/[id]/commercial-offer/route.ts',
  pilot_contact_verifications: 'app/api/pilot/apply/route.ts',
  pilot_evidence_assessments: 'app/api/pilot/apply/[id]/evidence-assessments/route.ts',
  sso_oidc_attempts: 'lib/sso/oidc-runtime.ts',
  workbook_checkout_intents: 'app/api/workbook/checkout/route.ts',
} as const

/** The exact number of relations the plan grants a SYSTEM INSERT, UPDATE or DELETE; one source caller each. */
export const SYSTEM_MUTATION_DENOMINATOR = Object.keys(callers).length
/** Removed positive callers remain mandatory denial boundaries. These are
 * explicit source decisions, never a census learned from database grants. */
export const ZERO_SYSTEM_MUTATION_TABLES = [
  'commercial_contracts',
  'dues_transactions',
  'member_dues_ledger',
  'payments',
  'per_capita_remittances',
  'recognition_awards',
  'reward_budget_envelopes',
  'reward_wallet_ledger',
  'webhook_receipts',
] as const

export interface SystemMutationContract {
  table: string
  caller: string
  callerDigest: string
  selector: string
  insertReturning: string[]
  preallocateInsertIdentity: boolean
  writeOwnedFeeResult: boolean
  updateReturning: string[]
  updateColumn: string
  updateValue: string
}

export const systemMutationRules = (plan: V2Plan): SecurityRule[] =>
  compileSecurity(plan).rules.filter((rule) =>
    rule.systemPrivileges.some((privilege) => ['INSERT', 'UPDATE', 'DELETE'].includes(privilege)),
  )

export function systemMutationContracts(plan: V2Plan): SystemMutationContract[] {
  for (const table of ZERO_SYSTEM_MUTATION_TABLES) {
    const source = plan.tables.find((candidate) => candidate.name === table)
    assert(source?.authority, `UE_V2_ZERO_SYSTEM_CURRENT_SOURCE_REQUIRED:${table}`)
    assert.deepEqual(
      source.authority.requiredSystemPrivileges,
      [],
      `UE_V2_ZERO_SYSTEM_AUTHORITY_REQUIRED:${table}`,
    )
  }
  const allRules = compileSecurity(plan).rules
  for (const table of ZERO_SYSTEM_MUTATION_TABLES) {
    const rule = allRules.find((rule) => rule.table === table)
    assert(rule && rule.status === 'COMPLETE', `UE_V2_ZERO_SYSTEM_CURRENT_SOURCE_REQUIRED:${table}`)
    assert.equal(rule.systemPrivileges.length, 0, `UE_V2_ZERO_SYSTEM_AUTHORITY_REQUIRED:${table}`)
    assert.equal(
      rule.systemSelectColumns?.length ?? 0,
      0,
      `UE_V2_ZERO_SYSTEM_COLUMN_AUTHORITY_REQUIRED:${table}`,
    )
  }
  const rules = systemMutationRules(plan)
  assert.equal(
    rules.length,
    SYSTEM_MUTATION_DENOMINATOR,
    'UE_V2_SYSTEM_MUTATION_EXACT_DENOMINATOR_REQUIRED',
  )
  assert.deepEqual(
    rules.map((rule) => rule.table).sort(),
    Object.keys(callers).sort(),
    'UE_V2_SYSTEM_MUTATION_SOURCE_CENSUS_DRIFT',
  )
  const feeHelper = 'apps/union-eyes/services/platform-economics/fee-adjustment-insert.ts'
  assert.equal(
    plan.sourceCommitments[feeHelper],
    hash(readFileSync(path.join(root, ...feeHelper.split('/')), 'utf8')),
    'UE_V2_SYSTEM_MUTATION_FEE_HELPER_SOURCE_DRIFT',
  )
  return rules.map((rule) => {
    const table = plan.tables.find((table) => table.name === rule.table)!
    const caller = callers[rule.table as keyof typeof callers]
    assert(
      table.authority?.supportingCapability.includes(caller),
      `UE_V2_SYSTEM_MUTATION_CALLER_AUTHORITY_REQUIRED:${rule.table}:${caller}`,
    )
    const absoluteCaller = path.join(root, 'apps', 'union-eyes', ...caller.split('/'))
    const callerDigest = hash(readFileSync(absoluteCaller, 'utf8'))
    const committed = plan.sourceCommitments[`apps/union-eyes/${caller}`]
    if (committed)
      assert.equal(callerDigest, committed, `UE_V2_SYSTEM_MUTATION_CALLER_SOURCE_DRIFT:${caller}`)
    const selector = rule.table === 'external_data_sync_log' ? 'sync_id' : 'id'
    assert(table.columns.some((column) => column.name === selector))
    // Returning shapes are SQL component projections, not proof that every caller was invoked.
    const insertReturning = rule.systemPrivileges.includes('SELECT') ? ['*'] : []
    const updateReturning =
      rule.table === 'external_data_sync_log'
        ? ['sync_id']
        : rule.systemPrivileges.includes('SELECT')
          ? ['*']
          : []
    const updateColumns: Record<string, string> = {
      icra_assessment_answers: 'note',
      icra_assessments: 'report_tier_id',
      icra_maturity_profiles: 'maturity_band_id',
    }
    // Relations without updated_at: a column and value the source caller's own system UPDATE sets. The component
    // proof sets one column, so it is one no check constraint ties to another (rbac_audit_log_review_consistent
    // pairs reviewed_at with reviewed_by; markAuditEntryReviewed sets both, and review_notes with them).
    const callerUpdates: Record<string, [column: string, value: string]> = {
      contact_submissions: ['crm_status', 'recorded'],
      document_intakes: ['status', 'expired'],
      equity_purpose_consents: ['status', 'expired'],
      pilot_commercial_offers: ['status', 'superseded'],
      pilot_evidence_assessments: ['superseded_at', '2026-10-13T12:00:00.000Z'],
      rbac_audit_log: ['review_notes', 'synthetic-system-update'],
      sso_oidc_attempts: ['claimed_at', '2026-10-13T12:00:00.000Z'],
    }
    const updateColumn =
      updateColumns[rule.table] ??
      callerUpdates[rule.table]?.[0] ??
      (rule.table === 'transaction_fee_events' || rule.table === 'external_data_sync_log'
        ? 'status'
        : 'updated_at')
    const updateValue =
      rule.table in updateColumns
        ? 'synthetic-system-update'
        : (callerUpdates[rule.table]?.[1] ??
          (rule.table === 'transaction_fee_events'
            ? 'reversed'
            : rule.table === 'external_data_sync_log'
              ? 'completed'
              : '2026-10-13T12:00:00.000Z'))
    if (rule.systemPrivileges.includes('UPDATE'))
      assert(
        table.columns.some((column) => column.name === updateColumn),
        `UE_V2_SYSTEM_MUTATION_UPDATE_SOURCE_COLUMN_REQUIRED:${rule.table}`,
      )
    return {
      table: rule.table,
      caller,
      callerDigest,
      selector,
      insertReturning,
      preallocateInsertIdentity: rule.table === 'alert_executions',
      writeOwnedFeeResult: rule.table === 'fee_adjustments',
      updateReturning,
      updateColumn,
      updateValue,
    }
  })
}
