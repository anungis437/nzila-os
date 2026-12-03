import { appendFileSync, mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { ownedRuntimeOperatorUrl, runtimeFixtureAuthPath } from './fixture-auth'
import pg from 'pg'

/**
 * Persistence inspection for runtime acceptance: reads the application and platform databases directly, outside the
 * application, to prove what the HTTP route actually committed. Dev tooling only (apps/union-eyes/scripts is exempt from the
 * raw-driver boundary because it is not application runtime).
 */
export interface FilingEvidence {
  claim: { status: string; member_id: string; organization_id: string } | undefined
  audit: Array<{
    storage_type: string | null
    immutable: boolean | null
    previous_hash: string | null
  }>
  /** V2: the signed decision proofs in the canonical tenant audit chain (canonical-nar-proof.ts). */
  canonicalProofs: Array<{
    proof_storage: string | null
    seal_hash: string | null
    signature: string | null
  }>
}

export async function inspectFiling(
  claimId: string,
  organizationId: string,
): Promise<FilingEvidence> {
  const appUrl = ownedRuntimeOperatorUrl()
  const platformUrl = process.env.PLATFORM_DATABASE_URL
  if (!appUrl || !platformUrl)
    throw new Error('DATABASE_URL and PLATFORM_DATABASE_URL are required to inspect persistence')
  const app = new pg.Client({ connectionString: appUrl })
  const platform = new pg.Client({ connectionString: platformUrl })
  await app.connect()
  await platform.connect()
  try {
    const claim = (
      await app.query('SELECT status, member_id, organization_id FROM claims WHERE claim_id = $1', [
        claimId,
      ])
    ).rows[0]
    const audit = (
      await platform.query(
        'SELECT storage_type, immutable, previous_hash FROM audit_records WHERE organization_id = $1 AND payload::text LIKE $2',
        [organizationId, `%${claimId}%`],
      )
    ).rows
    const canonicalProofs = (
      await app.query(
        `SELECT details->>'proofStorage' AS proof_storage, details->'narRecord'->'seal'->>'hash' AS seal_hash,
                details->'narRecord'->'seal'->>'signature' AS signature
           FROM public.audit_logs WHERE organization_id = $1 AND action = 'nar.decision.proof' AND details::text LIKE $2`,
        [organizationId, `%${claimId}%`],
      )
    ).rows
    return { claim, audit, canonicalProofs }
  } finally {
    await app.end()
    await platform.end()
  }
}

async function withApp<T>(work: (client: pg.Client) => Promise<T>): Promise<T> {
  const url = ownedRuntimeOperatorUrl()
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}

/** Current canonical stack only: inspect committed case ownership and sealed
 * decision proof through the guarded owned-fixture operator, not a legacy
 * platform database or an application credential without request context. */
export async function inspectCanonicalFiling(claimId: string, organizationId: string): Promise<Pick<FilingEvidence, 'claim' | 'canonicalProofs'>> {
  return withApp(async db => {
    const claim = (await db.query(
      'SELECT status,member_id,organization_id FROM public.claims WHERE claim_id=$1 AND organization_id=$2',
      [claimId, organizationId],
    )).rows[0]
    const canonicalProofs = (await db.query(
      `SELECT details->>'proofStorage' AS proof_storage,details->'narRecord'->'seal'->>'hash' AS seal_hash,
              details->'narRecord'->'seal'->>'signature' AS signature
         FROM public.audit_logs WHERE organization_id=$1 AND action='nar.decision.proof' AND details::text LIKE $2`,
      [organizationId, `%${claimId}%`],
    )).rows
    return { claim, canonicalProofs }
  })
}

const QA_CASE = /^aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa[12]$/

export interface QaClaimClosureSnapshot {
  claim: {
    id: string
    status: string
    closed_at: string | null
    resolved_at: string | null
    status_changed_at: string | null
    write_xid: string
  }
  transitions: Array<{
    id: string
    from_status: string
    to_status: string
    changed_by: string
    transaction_id: string
    write_xid: string
  }>
  history: Array<{
    id: string
    transition_id: string
    created_by: string
    message: string
    metadata: Record<string, unknown>
    is_internal: boolean
    visibility_scope: string
    write_xid: string
  }>
  audit: Array<{
    id: string
    user_id: string
    details: Record<string, unknown>
    content_hash: string
    previous_hash: string | null
    write_xid: string
  }>
}

/** Privileged fixture preparation/readback only, outside application runtime.
 * Both the exact seeded case and the private loopback database are mandatory.
 * The HTTP journey still performs every application transition itself. */
export async function createQaClaimClosureProbe(claimId: string) {
  if (!QA_CASE.test(claimId)) throw new Error('Exact seeded QA closure case required')
  const organizationId = '11111111-1111-4111-8111-111111111111'
  const memberId = 'ue-qa-member-primary'
  const failpoint = `ue_runtime_closure_audit_${randomUUID().replaceAll('-', '')}`
  const db = new pg.Client({ connectionString: ownedRuntimeOperatorUrl() })
  let closed = false
  const snapshot = async (): Promise<QaClaimClosureSnapshot> => {
    const claim = (
      await db.query<QaClaimClosureSnapshot['claim']>(
        `SELECT id, status, closed_at::text, resolved_at::text, status_changed_at::text, xmin::text AS write_xid
           FROM public.claims WHERE claim_id=$1 AND organization_id=$2 AND member_id=$3`,
        [claimId, organizationId, memberId],
      )
    ).rows[0]
    if (!claim) throw new Error('Exact owned QA closure case must exist')
    const transitions = (
      await db.query<QaClaimClosureSnapshot['transitions'][number]>(
        `SELECT id, from_status, to_status, changed_by, transaction_id::text, xmin::text AS write_xid
           FROM public.claim_status_transitions WHERE claim_id=$1 AND organization_id=$2 ORDER BY id`,
        [claim.id, organizationId],
      )
    ).rows
    const history = (
      await db.query<QaClaimClosureSnapshot['history'][number]>(
        `SELECT id, transition_id, created_by, message, metadata, is_internal, visibility_scope, xmin::text AS write_xid
           FROM public.claim_updates WHERE claim_id=$1 AND update_type='status_change' ORDER BY id`,
        [claim.id],
      )
    ).rows
    const audit = (
      await db.query<QaClaimClosureSnapshot['audit'][number]>(
        `SELECT id, user_id, details, content_hash, previous_hash, xmin::text AS write_xid
           FROM public.audit_logs WHERE organization_id=$1 AND resource_id=$2 AND action='case.transition' ORDER BY id`,
        [organizationId, claimId],
      )
    ).rows
    return { claim, transitions, history, audit }
  }
  const removeAuditFailure = async () => {
    // Exact random fixture-owned identifiers make cleanup idempotent even if a
    // setup statement committed before its response was lost.
    await db.query(`DROP TRIGGER IF EXISTS "${failpoint}" ON public.audit_logs`)
    await db.query(`DROP FUNCTION IF EXISTS public."${failpoint}"()`)
  }
  try {
    await db.connect()
    await snapshot()
  } catch (error) {
    await db.end().catch(() => undefined)
    throw error
  }
  return {
    snapshot,
    async installAuditFailure() {
      await snapshot()
      await db.query(`CREATE FUNCTION public."${failpoint}"() RETURNS trigger LANGUAGE plpgsql AS $body$
        BEGIN
          IF NEW.organization_id='${organizationId}'::uuid AND NEW.resource_id='${claimId}' AND NEW.action='case.transition'
            AND NEW.details->>'from'='resolved' AND NEW.details->>'to'='closed'
          THEN RAISE EXCEPTION 'OWNED_QA_CLOSURE_AUDIT_FAILURE'; END IF;
          RETURN NEW;
        END $body$`)
      await db.query(
        `CREATE TRIGGER "${failpoint}" BEFORE INSERT ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public."${failpoint}"()`,
      )
    },
    removeAuditFailure,
    async failureObjects() {
      return (
        await db.query<{ triggers: number; functions: number }>(
          `SELECT (SELECT count(*)::int FROM pg_trigger WHERE tgrelid='public.audit_logs'::regclass AND tgname=$1) AS triggers,
             (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
              WHERE n.nspname='public' AND p.proname=$1 AND p.pronargs=0) AS functions`,
          [failpoint],
        )
      ).rows[0]
    },
    async close() {
      if (closed) return
      try {
        await removeAuditFailure()
      } finally {
        closed = true
        await db.end()
      }
    },
  }
}

/** Returns a seeded QA case to its seeded state so a journey is repeatable. Refuses any case that is not a QA fixture. */
export async function resetQaCase(claimId: string): Promise<void> {
  if (!QA_CASE.test(claimId)) throw new Error('resetQaCase only touches the seeded QA cases')
  await withApp(async (db) => {
    const owned = (
      await db.query(
        `SELECT metadata FROM public.claims WHERE claim_id=$1 AND organization_id='11111111-1111-4111-8111-111111111111' AND member_id='ue-qa-member-primary'`,
        [claimId],
      )
    ).rows
    if (owned.length !== 1) throw new Error('Exact represented member fixture case required')
    if (
      owned[0].metadata?.escalatedGrievanceId ||
      (
        await db.query(
          'SELECT 1 FROM public.case_authority_scopes WHERE case_id=$1 AND grievance_mirror_id IS NOT NULL',
          [claimId],
        )
      ).rowCount
    )
      throw new Error(
        'Protected escalation history is preserved; use a new owned runtime or explicit fresh setup',
      )
    await db.query(
      `UPDATE claims SET status = 'submitted', assigned_to = NULL, assigned_at = NULL, resolution_outcome = NULL, closed_at = NULL,
              metadata = metadata - 'escalatedGrievanceId' - 'escalatedGrievanceNumber', updated_at = created_at
        WHERE claim_id = $1 AND claim_id::text LIKE 'aaaaaaaa%'`,
      [claimId],
    )
  })
}

/**
 * Simulates elapsed time in the current status for QA only. The FSM reads status_changed_at, never updated_at.
 *
 * The clock is kept by the claims trigger ue_claims_stamp_status_changed (platform 0049), which ignores any write to it that does not come
 * with a change of status, so that no caller can move it. This fixture is the one place that does: the harness connects as the database
 * superuser, and writes the clock inside one transaction with triggers off (session_replication_role is reset when it ends). The latest
 * recorded transition moves with it, so the history and the clock still agree about when the status last changed.
 *
 * The write is read back: a journey is never reported as aged when the persisted clock does not say so (for example a connection that is not
 * allowed to switch triggers off), because acceptance would then pass or fail for the wrong reason. The boundary is the designated QA
 * organization and exact fixture member, not a list of seeded cases: a journey also ages the case it filed itself.
 * This privileged data preparation does not prove an ordinary caller can alter the clock.
 */
export async function ageQaCase(claimId: string, hours: number): Promise<void> {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(claimId))
    throw new Error('Exact fixture case UUID required')
  if (!Number.isSafeInteger(hours) || hours < 1 || hours > 8760)
    throw new Error('Invalid QA case age')
  const state = path.dirname(runtimeFixtureAuthPath())
  mkdirSync(state, { recursive: true, mode: 0o700 })
  await withApp(async (db) => {
    await db.query('BEGIN')
    try {
      await db.query('SET LOCAL session_replication_role = replica')
      const result = await db.query(
        `UPDATE claims SET status_changed_at = now() - make_interval(hours => $2::int)
          WHERE claim_id = $1 AND organization_id = '11111111-1111-4111-8111-111111111111' AND member_id='ue-qa-member-primary'
          RETURNING claim_id, id, status_changed_at`,
        [claimId, hours],
      )
      if (result.rowCount !== 1 || result.rows[0]?.claim_id !== claimId)
        throw new Error('QA case not found in the designated QA organization')
      const observed = new Date(result.rows[0]?.status_changed_at).getTime()
      const target = Date.now() - hours * 60 * 60 * 1000
      if (!Number.isFinite(observed) || Math.abs(observed - target) > 120_000) {
        throw new Error(
          'QA status clock was not backdated: database trigger preserved the authoritative clock; lifecycle acceptance remains unverified',
        )
      }
      await db.query(
        `UPDATE claim_status_transitions SET changed_at = now() - make_interval(hours => $2::int)
          WHERE id = (SELECT id FROM claim_status_transitions WHERE claim_id = $1 ORDER BY changed_at DESC LIMIT 1)`,
        [result.rows[0].id, hours],
      )
      await db.query('SET LOCAL session_replication_role = origin')
      await db.query('COMMIT')
      appendFileSync(
        path.join(state, 'privileged-state-preparation.jsonl'),
        JSON.stringify({
          setup: 'PRIVILEGED_HISTORICAL_STATUS_DURATION',
          scope: 'DATA_PREPARATION_ONLY',
          claimId,
          organizationId: '11111111-1111-4111-8111-111111111111',
          hours,
          observedStatusChangedAt: new Date(observed).toISOString(),
          operator: 'uev2admin',
          transactionLocal: true,
          ordinaryClockImmutabilityProven: false,
          at: new Date().toISOString(),
        }) + '\n',
        { mode: 0o600 },
      )
    } catch (error) {
      await db.query('ROLLBACK').catch(() => undefined)
      throw error
    }
  })
}

/** The audit details recorded for the assignments of one case, newest first. */
export async function assignmentAudit(
  claimId: string,
): Promise<Array<{ action: string; user_id: string | null; metadata: Record<string, unknown> }>> {
  return withApp(
    async (db) =>
      (
        await db.query(
          `SELECT action, user_id, details AS metadata FROM public.audit_logs WHERE resource_id = $1 AND action = 'case.assign' ORDER BY created_at DESC`,
          [claimId],
        )
      ).rows,
  )
}

export async function inspectCase(claimId: string): Promise<{
  status: string | null
  assignedTo: string | null
  resolutionOutcome: string | null
  grievances: number
  grievanceEvents: number
}> {
  return withApp(async (db) => {
    const claim = (
      await db.query(
        'SELECT status, assigned_to, resolution_outcome, metadata FROM claims WHERE claim_id = $1',
        [claimId],
      )
    ).rows[0]
    const grievanceId: string | undefined = claim?.metadata?.escalatedGrievanceId
    const grievances = grievanceId
      ? Number(
          (await db.query('SELECT count(*) FROM grievances WHERE id = $1', [grievanceId])).rows[0]
            .count,
        )
      : 0
    const events = grievanceId
      ? Number(
          (
            await db.query('SELECT count(*) FROM grievance_events WHERE grievance_id = $1', [
              grievanceId,
            ])
          ).rows[0].count,
        )
      : 0
    const primary = (
      await db.query(
        "SELECT principal_user_id FROM public.ue_authority_resource_relationships WHERE resource_type='case' AND resource_id=$1 AND organization_id=(SELECT organization_id FROM public.claims WHERE claim_id=$1) AND relation='assignee' AND origin='explicit' AND status='active' AND revoked_at IS NULL AND effective_at<=clock_timestamp() AND (expires_at IS NULL OR expires_at>clock_timestamp())",
        [claimId],
      )
    ).rows
    if (primary.length > 1) throw new Error('Conflicting governed fixture primary handlers')
    return {
      status: claim?.status ?? null,
      assignedTo: primary[0]?.principal_user_id ?? null,
      resolutionOutcome: claim?.resolution_outcome ?? null,
      grievances,
      grievanceEvents: events,
    }
  })
}

/** Exact source events and coupled audit actions for one owned synthetic primary/formal identity. */
export async function inspectCaseFormalizationHistory(claimId: string, expectedActorUserId: string) {
  return withApp(async (db) => {
    const [claim] = (await db.query('SELECT organization_id,metadata FROM public.claims WHERE claim_id=$1', [claimId])).rows
    if (!claim) throw new Error('Exact fixture primary case required')
    const grievanceId = claim.metadata?.escalatedGrievanceId ?? claimId
    const [events] = (await db.query(`SELECT count(*)::int AS total,
      count(*) FILTER(WHERE event_type='created')::int AS created,
      count(*) FILTER(WHERE event_type='status_changed' AND notes='Status changed: draft → filed')::int AS filed,
      coalesce(bool_and(actor_user_id=$2),true) AS expected_actors
      FROM public.grievance_events WHERE grievance_id=$1`, [grievanceId, expectedActorUserId])).rows
    const [audits] = (await db.query(`SELECT
      count(*) FILTER(WHERE resource_type='claims' AND resource_id=$1 AND action='case.escalate_to_grievance')::int AS escalation,
      count(*) FILTER(WHERE resource_type='grievances' AND resource_id=$2 AND action='grievance.status_change'
        AND details->'previousState'->>'status'='draft' AND details->'newState'->>'status'='filed')::int AS filing,
      coalesce(bool_and(user_id=$4),true) AS expected_actors
      FROM public.audit_logs WHERE organization_id=$3
        AND ((resource_type='claims' AND resource_id=$1 AND action='case.escalate_to_grievance')
          OR (resource_type='grievances' AND resource_id=$2 AND action='grievance.status_change'))`,
      [claimId, grievanceId, claim.organization_id, expectedActorUserId])).rows
    return { totalEvents: events.total, createdEvents: events.created, filedEvents: events.filed,
      expectedEventActors: events.expected_actors, escalationAudits: audits.escalation,
      filingAudits: audits.filing, expectedAuditActors: audits.expected_actors }
  })
}

/** Counts every grievance in the QA organization, to prove a refused escalation left nothing behind. */
export async function countGrievances(organizationId: string): Promise<number> {
  return withApp(async (db) =>
    Number(
      (
        await db.query('SELECT count(*) FROM grievances WHERE organization_id = $1', [
          organizationId,
        ])
      ).rows[0].count,
    ),
  )
}

/** A shared (non-organization) testimonial row, for proving that no organization administrator can delete it. */
export async function seedTestimonial(id: string): Promise<void> {
  await withApp(async (db) => {
    await db.query('DELETE FROM testimonials WHERE id = $1', [id])
    await db.query(
      `INSERT INTO testimonials (id, updated_at, type, quote, author, role, featured, visibility, created_at)
       VALUES ($1, now(), 'member', 'QA shared testimonial', 'QA', 'member', false, 'internal', now())`,
      [id],
    )
  })
}

export async function testimonialState(
  id: string,
): Promise<{ exists: boolean; visibility: string | null }> {
  return withApp(async (db) => {
    const row = (await db.query('SELECT visibility FROM testimonials WHERE id = $1', [id])).rows[0]
    return { exists: Boolean(row), visibility: row?.visibility ?? null }
  })
}

/**
 * Read or change persisted fixture state through the owned operator. Specs call this instead of importing a database
 * driver: the operator URL is accepted only for the canonical loopback fixture, and a missing or foreign credential throws.
 */
export async function queryOwnedRuntime<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  values: readonly unknown[] = [],
): Promise<T[]> {
  return withApp(async (client) => (await client.query<T>(text, [...values])).rows)
}
