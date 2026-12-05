/**
 * The procedural rule store and grievance integration against PGlite running the real platform migration 0090 SQL (tables,
 * CHECKs, lifecycle, append-only and same-organization triggers). The authority kernel decision and the canonical audit writer
 * are stubbed; everything else is the production code. RLS itself (scoped 0063) is proven by the native PostgreSQL suite.
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { regimeA, SYNTHETIC_HOLIDAYS_2027 } from './synthetic-regimes';

const state = vi.hoisted(() => ({
  db: null as unknown,
  deny: new Map<string, 'read' | 'action'>(),
  audits: [] as Array<{ action: string; outcome: string }>,
  failAuditAction: null as string | null,
  failSchedule: false,
  schedules: [] as Array<{ sourceDeadlineId: string; dueDate: Date }>,
  /** Accepted same-case mandates for the empowered-decision check (its kernel logic is proven natively elsewhere). */
  mandates: new Set<string>(),
  mandateChecks: [] as Array<{ caseId: string; mandateId: unknown; power: string }>,
}));

vi.mock('@/lib/deadline-engine/reminder-scheduler', () => ({ scheduleGrievanceDeadlineReminders: vi.fn(async (input: { sourceDeadlineId: string; dueDate: Date }) => { if (state.failSchedule) throw new Error('injected scheduler failure'); state.schedules.push(input); }) }));
vi.mock('@/lib/auth/canonical-bootstrap', () => ({ currentStateContextEnabled: () => false }));
vi.mock('@/lib/db/with-rls-context', () => ({
  withRLSContext: async (...a: unknown[]) => {
    const db = state.db as { transaction: (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown> };
    return db.transaction((tx) => (a[a.length - 1] as (tx: unknown) => Promise<unknown>)(tx));
  },
}));
vi.mock('@/lib/audit/atomic-audit', () => ({
  persistAtomicAudit: vi.fn(async (_tx: unknown, entry: { action: string }, outcome = 'success') => {
    if (state.failAuditAction === entry.action) throw new Error('injected audit failure');
    state.audits.push({ action: entry.action, outcome });
  }),
}));
vi.mock('@/lib/authority/store/route-adapter', () => ({
  decideCase: vi.fn(async (_tx: unknown, input: { caseId: string; action: string }) => {
    const denied = state.deny.get(input.caseId);
    if (denied === 'read') return { effect: 'deny' };
    if (denied === 'action' && input.action !== 'case:read') return { effect: 'deny' };
    return { effect: 'allow' };
  }),
}));
vi.mock('@/lib/representation-workflows/case-decisions', async (original) => ({
  ...(await original<typeof import('@/lib/representation-workflows/case-decisions')>()),
  requireDecisionMandateIn: vi.fn(async (_tx: unknown, _actor: unknown, caseId: string, _principal: string, mandateId: unknown, requirement: { power: string }) => {
    state.mandateChecks.push({ caseId, mandateId, power: requirement.power });
    if (typeof mandateId !== 'string' || !state.mandates.has(mandateId)) {
      const { ApiError } = await import('@/lib/api/errors');
      throw ApiError.forbidden('A current independent, accepted, same-case institutional mandate is required.');
    }
    return mandateId;
  }),
}));
vi.mock('@/lib/deadline-engine/organization-time-zone', () => ({ loadOrganizationTimeZone: async () => ({ timeZone: 'America/Toronto', source: 'settings' }) }));

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const G_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const G_B = 'bbbbbbbb-0000-4000-8000-000000000001';
const CBA_A = 'cccccccc-0000-4000-8000-000000000001';
const CBA_B = 'cccccccc-0000-4000-8000-000000000002';
const AGREEMENT_HASH = 'a'.repeat(64);
const sourceFixtures = [[ORG_A, CBA_A, '1'], [ORG_B, CBA_B, '2']].map(([org, cba, suffix]) => {
  const documentId = `faaaaaaa-0000-4000-8000-00000000000${suffix}`;
  const versionId = `fbbbbbbb-0000-4000-8000-00000000000${suffix}`;
  const intakeId = `fccccccc-0000-4000-8000-00000000000${suffix}`;
  const key = `documents/${org}/intake/${intakeId}/0123456789abcdef`;
  // Existing admitted-source fixtures: these tests exercise source linkage, not byte/scanner qualification.
  return { org, cba, key, source: { documentId, versionId, versionNo: 1, intakeId, contentHash: AGREEMENT_HASH,
    storageKeyDigest: createHash('sha256').update(key).digest('hex'), sizeBytes: 1, mimeType: 'application/pdf',
    scan: { status: 'clean', engine: 'clamav', scannedAt: '2026-01-01T00:00:00Z' }, attachedBy: 'synthetic-source-fixture', attachedAt: '2026-01-01T00:00:00Z' } };
});
const DRAFTER = 'user-drafter';
const REVIEWER = 'user-reviewer';
const actorA = { userId: 'user-handler', organizationId: ORG_A };

let pg: PGlite;

function migrationStatements(): string[] {
  const file = path.resolve(__dirname, '../../../db/migrations-platform/0094_procedural_rules.sql');
  return readFileSync(file, 'utf8').split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean);
}

beforeAll(async () => {
  const { createTableDatabase } = await import('@/app/api/__tests__/support/pglite-tables');
  const created = await createTableDatabase([], [
    'CREATE TABLE organizations (id uuid primary key)',
    "CREATE TABLE claims(id uuid primary key,claim_id uuid unique,organization_id uuid,status text,metadata jsonb DEFAULT '{}')",
    "CREATE TABLE grievances (id uuid primary key, organization_id uuid not null references organizations(id), cba_id uuid, employer_id uuid, type text default 'individual', is_group_grievance boolean default false, status text default 'draft')",
    "CREATE TABLE deadline_reminders (id uuid primary key default gen_random_uuid(), organization_id uuid, source_table text default 'grievance_deadlines', source_deadline_id uuid, status text, cancelled_reason text, lease_owner text, lease_expires_at timestamptz)",
    'CREATE TABLE documents (id uuid primary key, organization_id uuid, status text, privacy_label text, deleted_at timestamptz)',
    'CREATE TABLE document_versions (id uuid primary key, organization_id uuid, document_id uuid, version_no integer, storage_key text, content_hash text)',
    'CREATE TABLE document_intakes (id uuid primary key, organization_id uuid, accepted_document_id uuid, accepted_version_id uuid, storage_key text, content_hash text, status text, object_state text, operation text, target_document_id uuid, size_bytes bigint, mime_type text, matter_type text, matter_id uuid)',
    'CREATE TABLE document_links (document_id uuid, organization_id uuid, linked_entity_type text, linked_entity_id uuid)',
    'CREATE TABLE collective_agreements (id uuid primary key, organization_id uuid, cba_number text, title text, jurisdiction text, language text, employer_id text, effective_date timestamptz, expiry_date timestamptz, document_hash text, raw_text text, version integer, structured_data jsonb)',
    'CREATE SCHEMA user_management',
    'CREATE TABLE user_management.users (user_id text primary key, is_active boolean, lifecycle_state text)',
    'CREATE TABLE user_management.organization_users (user_id text, organization_id uuid, role text, is_active boolean)',
    'CREATE TABLE organization_members (organization_id uuid, user_id text, role text, status text, deleted_at timestamptz)',
    `CREATE TABLE grievance_deadlines (
       id uuid primary key default gen_random_uuid(), grievance_id uuid not null references grievances(id),
       deadline_type varchar(100) not null, description varchar(500), due_date timestamptz not null,
       status varchar(50) not null default 'pending', confirmation_status varchar(32) not null default 'SYSTEM_CALCULATED',
       calculated_due_date timestamptz, calculation_provenance jsonb default '{}', override_due_date timestamptz,
       superseded_at timestamptz, reminder_days integer[], created_at timestamptz not null default now(), updated_at timestamptz not null default now())`,
  ]);
  pg = created.pg;
  state.db = created.db;
  for (const statement of migrationStatements()) await pg.exec(statement);
  const representation = path.resolve(__dirname, '../../../db/migrations-platform/0095_representation_workflows.sql');
  for (const statement of readFileSync(representation, 'utf8').split('--> statement-breakpoint').map(s => s.trim()).filter(Boolean)) await pg.exec(statement);
  // Current record reads project the nullable server-owned ordinal. This
  // component exercises ordinary filing approvals, not guarded REP14/15 decisions.
  await pg.exec('ALTER TABLE grievance_representation_records ADD COLUMN decision_sequence bigint');
  // Component fixture includes both real parent models; no primary row is fabricated for a formal case.
  // The supported0104 upgrade/current native guards are exercised by the canonical native suite.
  for(const table of ['grievance_procedure_bindings','grievance_procedural_facts','grievance_procedural_exceptions','grievance_group_participants','grievance_representation_records'])await pg.exec(`ALTER TABLE ${table} ADD COLUMN case_kind text NOT NULL DEFAULT 'grievance', ADD COLUMN claim_id uuid REFERENCES claims(claim_id)`);
  await pg.exec('ALTER TABLE grievance_procedure_bindings ADD COLUMN agreement_id uuid REFERENCES collective_agreements(id)');
  await pg.exec(`INSERT INTO organizations VALUES ('${ORG_A}'), ('${ORG_B}');
    INSERT INTO collective_agreements VALUES ('${CBA_A}', '${ORG_A}', 'SYNTH-A', 'Synthetic Agreement A', 'federal', 'en', 'employer-1', '2026-01-01T05:00:00Z', '2029-12-31T05:00:00Z', '${AGREEMENT_HASH}', 'Synthetic authoritative text', 1, '{}'::jsonb),
      ('${CBA_B}', '${ORG_B}', 'SYNTH-B', 'Synthetic Agreement B', 'federal', 'en', 'employer-1', '2026-01-01T05:00:00Z', '2029-12-31T05:00:00Z', '${AGREEMENT_HASH}', 'Synthetic authoritative text', 1, '{}'::jsonb);
    INSERT INTO grievances (id, organization_id, cba_id) VALUES ('${G_A}', '${ORG_A}', '${CBA_A}'), ('${G_B}', '${ORG_B}', '${CBA_B}');
    INSERT INTO organization_members VALUES ('${ORG_A}', 'president-1', 'president', 'active', null), ('${ORG_A}', 'vp-1', 'vice_president', 'active', null),
      ('${ORG_A}', 'm1', 'member', 'active', null), ('${ORG_A}', 'm2', 'member', 'active', null);`);
  await pg.exec(`INSERT INTO user_management.users SELECT DISTINCT user_id,true,'active' FROM organization_members;
    INSERT INTO user_management.organization_users SELECT user_id,organization_id,role,status='active' FROM organization_members;`);
  for (const fixture of sourceFixtures) {
    const { source, org, cba, key } = fixture;
    await pg.query('INSERT INTO documents VALUES ($1,$2,$3,$4,NULL)', [source.documentId, org, 'active', 'public_internal']);
    await pg.query('INSERT INTO document_versions VALUES ($1,$2,$3,1,$4,$5)', [source.versionId, org, source.documentId, key, AGREEMENT_HASH]);
    await pg.query("INSERT INTO document_intakes VALUES ($1,$2,$3,$4,$5,$6,'accepted','attached','create_document',NULL,1,'application/pdf',NULL,NULL)", [source.intakeId, org, source.documentId, source.versionId, key, AGREEMENT_HASH]);
    await pg.query("INSERT INTO document_links VALUES ($1,$2,'collective_agreement',$3)", [source.documentId, org, cba]);
    await pg.query('UPDATE collective_agreements SET structured_data=$1::jsonb WHERE id=$2', [JSON.stringify({ proceduralSource: source }), cba]);
  }

});

afterAll(async () => {
  await pg.close();
});

beforeEach(async () => {
  state.deny.clear();
  state.mandates.clear();
  state.mandateChecks.length = 0;
  state.audits.length = 0;
  state.failAuditAction = null;
  state.failSchedule = false;
  state.schedules.length = 0;
  await pg.exec(`ALTER TABLE grievance_group_participants DISABLE TRIGGER USER; ALTER TABLE grievance_representation_records DISABLE TRIGGER USER;
    DELETE FROM grievance_group_participants; DELETE FROM grievance_representation_records;
    ALTER TABLE grievance_group_participants ENABLE TRIGGER USER; ALTER TABLE grievance_representation_records ENABLE TRIGGER USER;
    UPDATE grievances SET type = 'individual', is_group_grievance = false, status = 'draft', employer_id = null, cba_id = CASE WHEN organization_id = '${ORG_A}' THEN '${CBA_A}'::uuid ELSE '${CBA_B}'::uuid END;
    UPDATE collective_agreements SET version = 1, document_hash = '${AGREEMENT_HASH}', raw_text = 'Synthetic authoritative text', title = CASE WHEN id = '${CBA_A}' THEN 'Synthetic Agreement A' ELSE 'Synthetic Agreement B' END, language = 'en';
    UPDATE organization_members SET status = 'active'; UPDATE user_management.organization_users SET is_active = true;
    ALTER TABLE grievance_procedural_facts DISABLE TRIGGER USER; ALTER TABLE grievance_procedure_bindings DISABLE TRIGGER USER;
    ALTER TABLE grievance_procedural_exceptions DISABLE TRIGGER USER; ALTER TABLE procedural_rule_sets DISABLE TRIGGER USER;
    ALTER TABLE procedural_holiday_calendars DISABLE TRIGGER USER; ALTER TABLE procedural_rule_sources DISABLE TRIGGER USER;
    ALTER TABLE procedural_rule_lifecycle_events DISABLE TRIGGER USER;
    DELETE FROM grievance_procedural_facts; DELETE FROM grievance_procedure_bindings; DELETE FROM grievance_procedural_exceptions;
    DELETE FROM deadline_reminders; DELETE FROM grievance_deadlines; DELETE FROM procedural_rule_lifecycle_events; DELETE FROM procedural_rule_sets;
    DELETE FROM procedural_holiday_calendars; DELETE FROM procedural_rule_sources;
    ALTER TABLE grievance_procedural_facts ENABLE TRIGGER USER; ALTER TABLE grievance_procedure_bindings ENABLE TRIGGER USER;
    ALTER TABLE grievance_procedural_exceptions ENABLE TRIGGER USER; ALTER TABLE procedural_rule_sets ENABLE TRIGGER USER;
    ALTER TABLE procedural_holiday_calendars ENABLE TRIGGER USER; ALTER TABLE procedural_rule_sources ENABLE TRIGGER USER;
    ALTER TABLE procedural_rule_lifecycle_events ENABLE TRIGGER USER;`);
  for (const fixture of sourceFixtures) {
    await pg.query('UPDATE collective_agreements SET structured_data=$1::jsonb WHERE id=$2', [JSON.stringify({ proceduralSource: fixture.source }), fixture.cba]);
    await pg.query("UPDATE documents SET status='active', privacy_label='public_internal', deleted_at=NULL WHERE id=$1", [fixture.source.documentId]);
  }
});

const human = (userId: string) => ({ userId, kind: 'human' as const });

async function adoptedRegimeA(org = ORG_A, over: { status?: 'draft' | 'reviewed' | 'adopted'; workflow?: import('../types').ProcedureWorkflow; ruleSet?: Partial<import('../types').RuleSet> } = {}) {
  const store = await import('../store');
  const rs = regimeA(over.ruleSet);
  const source = await store.createRuleSource(org, DRAFTER, {
    kind: 'collective_agreement', title: rs.source.title, edition: rs.source.edition, language: 'en', reference: rs.source.reference,
    effectiveFrom: '2026-01-01', effectiveTo: null, supersedesSourceId: null,
  });
  const draft = await store.createRuleSetDraft(org, DRAFTER, {
    ruleKey: rs.key, sourceId: source.id, origin: 'human_authored', applicability: rs.applicability, effectiveFrom: rs.effectiveFrom, effectiveTo: null,
    definition: { stages: rs.stages, transitions: rs.transitions, clocks: rs.clocks, requiredDeterminations: rs.requiredDeterminations, distinctDecisionMakerPerLevel: rs.distinctDecisionMakerPerLevel, agreementEdition: { agreementId: org === ORG_A ? CBA_A : CBA_B, version: 1, documentHash: AGREEMENT_HASH }, ...(over.workflow ? { workflow: over.workflow } : {}), ...(rs.pauseGovernance ? { pauseGovernance: rs.pauseGovernance } : {}) },
  });
  const calendar = await store.createHolidayCalendarDraft(org, DRAFTER, {
    calendarKey: SYNTHETIC_HOLIDAYS_2027.calendarKey, origin: 'human_authored', sourceReference: SYNTHETIC_HOLIDAYS_2027.sourceReference,
    coverageFrom: SYNTHETIC_HOLIDAYS_2027.coverageFrom, coverageTo: SYNTHETIC_HOLIDAYS_2027.coverageTo, days: SYNTHETIC_HOLIDAYS_2027.days,
  });
  const target = over.status ?? 'adopted';
  for (const step of ['reviewed', 'adopted'] as const) {
    if (target === 'draft' || (target === 'reviewed' && step === 'adopted')) break;
    await store.transitionRuleSet(org, human(REVIEWER), draft.id, step, `${step} by an independent reviewer`);
  }
  await store.transitionHolidayCalendar(org, human(REVIEWER), calendar.id, 'reviewed', 'checked');
  await store.transitionHolidayCalendar(org, human(REVIEWER), calendar.id, 'adopted', 'adopted');
  return { source, ruleSetId: draft.id, calendarId: calendar.id };
}

const binding = { regime: 'synthetic-a', procedureRoute: 'individual', employerRef: 'employer-1', bargainingGroup: 'group-x', classification: 'class-1', matterCategory: null, referenceDay: '2027-03-01', determinations: {} };

describe('rule store and adoption lifecycle (real SQL)', () => {
  it('returns the actual calendar origin, decision actors and content digest for browser lifecycle review', async () => {
    const store = await import('../store');
    const { calendarId } = await adoptedRegimeA();
    const calendars = await store.listHolidayCalendars(ORG_A);
    const item = calendars.find(row => row.id === calendarId)!;
    expect(item).toMatchObject({ origin: 'human_authored', draftedBy: DRAFTER, reviewedBy: REVIEWER, adoptedBy: REVIEWER, status: 'adopted' });
    expect(item.contentDigest).toMatch(/^[a-f0-9]{64}$/);
    const { CalendarView } = await import('../client/model');
    expect(CalendarView.parse(item)).toMatchObject({ reviewedBy: REVIEWER, adoptedBy: REVIEWER });
  });

  it('drafts version 1, then version 2 of the same key, both as drafts with a content digest', async () => {
    const store = await import('../store');
    const { source } = await adoptedRegimeA();
    const rs = regimeA();
    const v2 = await store.createRuleSetDraft(ORG_A, DRAFTER, {
      ruleKey: rs.key, sourceId: source.id, origin: 'ai_assisted_extraction', applicability: rs.applicability, effectiveFrom: '2027-06-01', effectiveTo: null,
      definition: { stages: rs.stages, transitions: rs.transitions, clocks: rs.clocks, requiredDeterminations: [], distinctDecisionMakerPerLevel: true },
    });
    expect(v2).toMatchObject({ version: 2, status: 'draft', origin: 'ai_assisted_extraction' });
    expect(v2.contentDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(v2.source.edition).toBe('2026-2029');
  });

  it('refuses self-review and records the refusal', async () => {
    const store = await import('../store');
    const { source } = await adoptedRegimeA();
    const rs = regimeA();
    const d = await store.createRuleSetDraft(ORG_A, DRAFTER, { ruleKey: 'synthetic-a/other', sourceId: source.id, origin: 'human_authored', applicability: rs.applicability, effectiveFrom: '2026-01-01', effectiveTo: null,
      definition: { stages: rs.stages, transitions: rs.transitions, clocks: rs.clocks, requiredDeterminations: [], distinctDecisionMakerPerLevel: true } });
    await expect(store.transitionRuleSet(ORG_A, human(DRAFTER), d.id, 'reviewed', 'self')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(state.audits.at(-1)).toEqual({ action: 'procedural_rule_set.reviewed', outcome: 'failure' });
    await expect(store.transitionRuleSet(ORG_A, { userId: 'extractor', kind: 'automated' }, d.id, 'reviewed', 'bot')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(store.transitionRuleSet(ORG_A, human(REVIEWER), d.id, 'adopted', 'skip review')).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('records each lifecycle step as an append-only event', async () => {
    const store = await import('../store');
    const { ruleSetId } = await adoptedRegimeA();
    const events = await store.listLifecycleEvents(ORG_A, ruleSetId);
    expect(events.map((e) => [e.from_status, e.to_status])).toEqual([[null, 'draft'], ['draft', 'reviewed'], ['reviewed', 'adopted']]);
    await expect(pg.exec(`UPDATE procedural_rule_lifecycle_events SET reason = 'rewritten'`)).rejects.toThrow(/append-only/);
    await expect(pg.exec(`DELETE FROM procedural_rule_lifecycle_events`)).rejects.toThrow(/append-only/);
  });

  it('the database freezes content after review and refuses an illegal status move or self-adoption', async () => {
    const { ruleSetId } = await adoptedRegimeA();
    await expect(pg.exec(`UPDATE procedural_rule_sets SET definition = '{}'::jsonb WHERE id = '${ruleSetId}'`)).rejects.toThrow(/frozen/);
    await expect(pg.exec(`UPDATE procedural_rule_sets SET status = 'draft' WHERE id = '${ruleSetId}'`)).rejects.toThrow(/cannot move from adopted to draft/);
    await expect(pg.exec(`DELETE FROM procedural_rule_sets WHERE id = '${ruleSetId}'`)).rejects.toThrow(/append-only/);
    await expect(
      pg.exec(`INSERT INTO procedural_rule_sets (organization_id, rule_key, version, status, origin, source_id, regime, procedure_route, applicability, effective_from, definition, content_digest, drafted_by, reviewed_by, reviewed_at, adopted_by, adopted_at)
        SELECT organization_id, 'synthetic-a/self', 1, 'adopted', 'human_authored', source_id, regime, procedure_route, applicability, effective_from, definition, content_digest, 'same', 'other', now(), 'same', now()
        FROM procedural_rule_sets WHERE id = '${ruleSetId}'`),
    ).rejects.toThrow(/independent_adoption/);
  });

  it('rule sources are append-only', async () => {
    const { source } = await adoptedRegimeA();
    await expect(pg.exec(`UPDATE procedural_rule_sources SET edition = 'x' WHERE id = '${source.id}'`)).rejects.toThrow(/append-only/);
  });

  it("another organization's rule sets are not selected", async () => {
    const store = await import('../store');
    await adoptedRegimeA(ORG_B);
    expect(await store.listRuleSets(ORG_A)).toEqual([]);
    expect(await store.listRuleSets(ORG_B)).toHaveLength(1);
  });
});

describe('grievance integration: calculated_due_date with evidence, or an exception', () => {
  it('fills calculated_due_date with the evidence when one adopted rule set governs', async () => {
    const gp = await import('../grievance-procedure');
    const { ruleSetId, calendarId } = await adoptedRegimeA();
    await gp.recordProcedureBinding(actorA, G_A, binding);
    await gp.recordProceduralFact(actorA, G_A, 'trigger', { event: 'presentation', receivedAt: '2027-03-01T15:00:00Z' });
    const out = await gp.computeGrievanceDeadline(actorA, G_A, 'reply_l1');
    expect(out).toMatchObject({ status: 'computed', dueDay: '2027-03-15', dueAt: '2027-03-16T03:59:00.000Z', written: 'unchanged' });
    const { rows } = await pg.query<{ calculated_due_date: Date; due_date: Date; confirmation_status: string; calculation_provenance: { ruleSet: { id: string }; holidayCalendar: { id: string }; engineVersion: string }; deadline_type: string }>(
      `SELECT * FROM grievance_deadlines WHERE grievance_id = '${G_A}'`);
    expect(rows).toHaveLength(1);
    expect(rows[0].calculated_due_date.toISOString()).toBe('2027-03-16T03:59:00.000Z');
    expect(rows[0].due_date.toISOString()).toBe('2027-03-16T03:59:00.000Z');
    expect(rows[0].confirmation_status).toBe('SYSTEM_CALCULATED');
    expect(rows[0].deadline_type).toBe('procedural:reply_l1');
    expect(state.schedules).toHaveLength(1);
    expect(state.schedules[0].dueDate.toISOString()).toBe('2027-03-16T03:59:00.000Z');
    expect(rows[0].calculation_provenance.ruleSet.id).toBe(ruleSetId);
    expect(rows[0].calculation_provenance.holidayCalendar.id).toBe(calendarId);
    expect(rows[0].calculation_provenance.engineVersion).toBe('procedural-engine/1');
    expect(state.audits.some((a) => a.action === 'grievance_procedure.deadline.calculate')).toBe(true);
  });

  it('recalculating unchanged facts leaves the row unchanged; a new pause recalculates it', async () => {
    const gp = await import('../grievance-procedure');
    await adoptedRegimeA();
    await gp.recordProcedureBinding(actorA, G_A, binding);
    await gp.recordProceduralFact(actorA, G_A, 'trigger', { event: 'presentation', receivedAt: '2027-03-01T15:00:00Z' });
    const first = await gp.computeGrievanceDeadline(actorA, G_A, 'reply_l1');
    expect(await gp.computeGrievanceDeadline(actorA, G_A, 'reply_l1')).toMatchObject({ written: 'unchanged' });
    await gp.recordProceduralFact(actorA, G_A, 'pause', { startDay: '2027-03-08', endDay: '2027-03-12', reason: 'joint abeyance', authority: 'both parties' });
    expect(state.schedules).toHaveLength(2);
    const immediate = await pg.query<{ due_date: Date }>('SELECT due_date FROM grievance_deadlines');
    expect(immediate.rows[0].due_date.toISOString()).toBe('2027-03-23T03:59:00.000Z');
    const { persistAtomicAudit } = await import('@/lib/audit/atomic-audit');
    expect(persistAtomicAudit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ details: expect.objectContaining({ written: 'recalculated', previousCalculation: expect.objectContaining({ evidenceDigest: expect.any(String) }) }) }));
    const again = await gp.computeGrievanceDeadline(actorA, G_A, 'reply_l1');
    expect(again).toMatchObject({ status: 'computed', dueDay: '2027-03-22', written: 'unchanged' });
    expect(again.status === 'computed' && first.status === 'computed' && again.deadlineId === first.deadlineId).toBe(true);
  });

  it('never moves a human-confirmed date: a different recalculation becomes an exception', async () => {
    const gp = await import('../grievance-procedure');
    await adoptedRegimeA();
    await gp.recordProcedureBinding(actorA, G_A, binding);
    await gp.recordProceduralFact(actorA, G_A, 'trigger', { event: 'presentation', receivedAt: '2027-03-01T15:00:00Z' });
    await gp.computeGrievanceDeadline(actorA, G_A, 'reply_l1');
    await pg.exec(`UPDATE grievance_deadlines SET confirmation_status = 'HUMAN_CONFIRMED'`);
    await gp.recordProceduralFact(actorA, G_A, 'pause', { startDay: '2027-03-08', endDay: '2027-03-12', reason: 'abeyance', authority: 'both parties' });
    const out = await gp.computeGrievanceDeadline(actorA, G_A, 'reply_l1');
    expect(out).toMatchObject({ status: 'exception', exceptions: [{ code: 'confirmed_deadline_differs' }] });
    const { rows } = await pg.query<{ due_date: Date }>(`SELECT due_date FROM grievance_deadlines`);
    expect(rows[0].due_date.toISOString()).toBe('2027-03-16T03:59:00.000Z');
  });

  it('an unadopted rule set raises one open exception and writes no deadline', async () => {
    const gp = await import('../grievance-procedure');
    await adoptedRegimeA(ORG_A, { status: 'reviewed' });
    await gp.recordProcedureBinding(actorA, G_A, binding);
    await gp.recordProceduralFact(actorA, G_A, 'trigger', { event: 'presentation', receivedAt: '2027-03-01T15:00:00Z' });
    const out = await gp.computeGrievanceDeadline(actorA, G_A, 'reply_l1');
    expect(out).toMatchObject({ status: 'exception', exceptions: [{ code: 'rule_set_not_adopted' }] });
    const again = await gp.computeGrievanceDeadline(actorA, G_A, 'reply_l1');
    expect(again.status === 'exception' && out.status === 'exception' && again.exceptionId === out.exceptionId).toBe(true);
    expect((await pg.query(`SELECT 1 FROM grievance_deadlines`)).rows).toHaveLength(0);
    expect((await pg.query(`SELECT status FROM grievance_procedural_exceptions`)).rows).toEqual([{ status: 'open' }]);
  });

  it('no binding at all is an exception, not a guessed date', async () => {
    const gp = await import('../grievance-procedure');
    await adoptedRegimeA();
    const out = await gp.computeGrievanceDeadline(actorA, G_A, 'reply_l1');
    expect(out).toMatchObject({ status: 'exception', exceptions: [{ code: 'missing_reference_day' }] });
  });

  it('a later computed deadline supersedes the open exception; a reviewer can resolve an exception', async () => {
    const gp = await import('../grievance-procedure');
    await adoptedRegimeA();
    await gp.recordProcedureBinding(actorA, G_A, binding);
    const ex = await gp.computeGrievanceDeadline(actorA, G_A, 'reply_l1');
    expect(ex).toMatchObject({ status: 'exception', exceptions: [{ code: 'missing_trigger' }] });
    await gp.recordProceduralFact(actorA, G_A, 'trigger', { event: 'presentation', receivedAt: '2027-03-01T15:00:00Z' });
    await gp.computeGrievanceDeadline(actorA, G_A, 'reply_l1');
    expect((await pg.query(`SELECT status FROM grievance_procedural_exceptions`)).rows).toEqual([{ status: 'superseded' }]);
    const missing = await gp.computeGrievanceDeadline(actorA, G_A, 'filing');
    if (missing.status !== 'exception') throw new Error('expected exception');
    await gp.resolveProceduralException(actorA, G_A, missing.exceptionId, 'filing limit tracked manually after review');
    await expect(gp.resolveProceduralException(actorA, G_A, missing.exceptionId, 'again')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(pg.exec(`UPDATE grievance_procedural_exceptions SET evidence = '{}'::jsonb`)).rejects.toThrow(/resolved exception cannot change|only the resolution/);
  });
});

describe('employer decision-maker per level and level waivers', () => {
  it('refuses the same employer decision-maker at a second level (409) and records the refusal', async () => {
    const gp = await import('../grievance-procedure');
    await adoptedRegimeA();
    await gp.recordProcedureBinding(actorA, G_A, binding);
    expect(await gp.recordProceduralFact(actorA, G_A, 'level_hearing', { stageKey: 'L1', employerDecisionMakerRef: 'mgr-1' })).toMatchObject({ decisionMakerCheck: 'passed' });
    await expect(gp.recordProceduralFact(actorA, G_A, 'level_hearing', { stageKey: 'L2', employerDecisionMakerRef: 'mgr-1' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(state.audits.at(-1)).toEqual({ action: 'grievance_procedure.fact.level_hearing', outcome: 'failure' });
    expect(await gp.recordProceduralFact(actorA, G_A, 'level_hearing', { stageKey: 'L2', employerDecisionMakerRef: 'mgr-2' })).toMatchObject({ decisionMakerCheck: 'passed' });
  });

  it('an empowered extension decision or abeyance needs the same-case mandate the adopted rule set names; an application alone extends nothing', async () => {
    const gp = await import('../grievance-procedure');
    const authority = { power: 'procedure.extension.decide', sourceInstrument: 'Synthetic statute s. 7 (invented)' };
    const base = regimeA();
    await adoptedRegimeA(ORG_A, { ruleSet: {
      clocks: base.clocks.map((c) => (c.key === 'reply_l1' ? { ...c, extension: { ...c.extension, decisionAuthority: authority, lateGrantPermitted: true } } : c)),
      pauseGovernance: { kinds: ['joint_mediation', 'abeyance'], abeyanceAuthority: { power: 'procedure.abeyance.grant', sourceInstrument: 'Synthetic Art. 18.9 (invented)' } },
    } });
    await gp.recordProcedureBinding(actorA, G_A, binding);
    await gp.recordProceduralFact(actorA, G_A, 'trigger', { event: 'presentation', receivedAt: '2027-03-01T15:00:00Z' });
    const facts = async () => (await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM grievance_procedural_facts WHERE grievance_id = '${G_A}'`)).rows[0].n
    const before = await facts();
    const extension = { agreedOnDay: '2027-03-10', unionPartyRef: 'u', employerPartyRef: 'e', parentPartyRef: null, form: 'written', additionalDays: 5, clockKey: 'reply_l1', applicationDay: '2027-03-09' };
    // No such mandate: the decision is refused and nothing is written.
    await expect(gp.recordProceduralFact(actorA, G_A, 'extension', { ...extension, decision: { kind: 'granted', decidedOnDay: '2027-03-10', mandateId: '00000000-0000-4000-8000-0000000000aa' } }))
      .rejects.toMatchObject({ code: expect.stringMatching(/CONFLICT|FORBIDDEN/) });
    await expect(gp.recordProceduralFact(actorA, G_A, 'pause', { startDay: '2027-03-03', endDay: '2027-03-05', reason: 'Synthetic', authority: 'x', kind: 'abeyance', mandateId: '00000000-0000-4000-8000-0000000000aa' }))
      .rejects.toMatchObject({ code: expect.stringMatching(/CONFLICT|FORBIDDEN/) });
    expect(await facts()).toBe(before);
    // The application is recorded; it leaves the deadline under review rather than moving it.
    await gp.recordProceduralFact(actorA, G_A, 'extension', extension);
    expect(await gp.computeGrievanceDeadline(actorA, G_A, 'reply_l1')).toMatchObject({ status: 'exception', exceptions: [{ code: 'extension_decision_pending' }] });
    expect(state.mandateChecks).toEqual([
      { caseId: G_A, mandateId: '00000000-0000-4000-8000-0000000000aa', power: 'procedure.extension.decide' },
      { caseId: G_A, mandateId: '00000000-0000-4000-8000-0000000000aa', power: 'procedure.abeyance.grant' },
    ]);
    // The empowered decision-maker's grant is recorded and moves the deadline by five business days.
    state.mandates.add('00000000-0000-4000-8000-0000000000bb');
    await gp.recordProceduralFact(actorA, G_A, 'extension', { ...extension, decision: { kind: 'granted', decidedOnDay: '2027-03-10', mandateId: '00000000-0000-4000-8000-0000000000bb' } });
    const { rows: [pending] } = await pg.query<{ id: string }>(`SELECT id::text FROM grievance_procedural_facts WHERE grievance_id = '${G_A}' AND fact_kind = 'extension' AND payload->'decision' IS NULL`);
    await gp.voidProceduralFact(actorA, G_A, pending.id, 'superseded by the decision');
    expect(await gp.computeGrievanceDeadline(actorA, G_A, 'reply_l1')).toMatchObject({ status: 'computed', dueDay: '2027-03-22' });
    // A joint mediation request names both parties and needs no mandate.
    await expect(gp.recordProceduralFact(actorA, G_A, 'pause', { startDay: '2027-03-03', endDay: '2027-03-05', reason: 'Synthetic', authority: 'x', kind: 'joint_mediation', unionPartyRef: 'u', employerPartyRef: 'e' })).resolves.toMatchObject({ factId: expect.any(String) });
  });

  it('a decision recorded against a rule set that names no empowered authority is refused', async () => {
    const gp = await import('../grievance-procedure');
    await adoptedRegimeA();
    await gp.recordProcedureBinding(actorA, G_A, binding);
    await expect(gp.recordProceduralFact(actorA, G_A, 'extension', { agreedOnDay: '2027-03-10', unionPartyRef: 'u', employerPartyRef: 'e', parentPartyRef: null, form: 'written', additionalDays: 5, clockKey: 'reply_l1', decision: { kind: 'granted', decidedOnDay: '2027-03-10', mandateId: '00000000-0000-4000-8000-0000000000aa' } }))
      .rejects.toMatchObject({ code: 'CONFLICT', details: { code: 'decision_authority_not_defined' } });
  });

  it('records a hearing but says the check was unavailable when no rule set governs', async () => {
    const gp = await import('../grievance-procedure');
    expect(await gp.recordProceduralFact(actorA, G_A, 'level_hearing', { stageKey: 'L1', employerDecisionMakerRef: 'mgr-1' })).toMatchObject({
      decisionMakerCheck: 'unavailable',
      unavailableReason: 'missing_reference_day',
    });
  });

  it('accepts a waiver of a waivable level and refuses a waiver the rule set does not define', async () => {
    const gp = await import('../grievance-procedure');
    await adoptedRegimeA();
    await gp.recordProcedureBinding(actorA, G_A, binding);
    await expect(gp.recordProceduralFact(actorA, G_A, 'level_waiver', { fromStageKey: 'L1', toStageKey: 'L3', unionPartyRef: 'u', employerPartyRef: 'e', agreedOnDay: '2027-03-02' })).resolves.toMatchObject({ factId: expect.any(String) });
    await expect(gp.recordProceduralFact(actorA, G_A, 'level_waiver', { fromStageKey: 'L2', toStageKey: 'L3', unionPartyRef: 'u', employerPartyRef: 'e', agreedOnDay: '2027-03-02' })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('a voided fact stays as history and no longer counts', async () => {
    const gp = await import('../grievance-procedure');
    await adoptedRegimeA();
    await gp.recordProcedureBinding(actorA, G_A, binding);
    const { factId } = await gp.recordProceduralFact(actorA, G_A, 'level_hearing', { stageKey: 'L1', employerDecisionMakerRef: 'mgr-1' });
    await gp.voidProceduralFact(actorA, G_A, factId, 'recorded against the wrong level');
    expect(await gp.recordProceduralFact(actorA, G_A, 'level_hearing', { stageKey: 'L2', employerDecisionMakerRef: 'mgr-1' })).toMatchObject({ decisionMakerCheck: 'passed' });
    const view = await gp.readGrievanceProcedure(actorA, G_A);
    expect(view.facts).toHaveLength(2);
    await expect(pg.exec(`UPDATE grievance_procedural_facts SET payload = '{}'::jsonb WHERE id = '${factId}'`)).rejects.toThrow(/closed record cannot change/);
    await expect(pg.exec(`DELETE FROM grievance_procedural_facts`)).rejects.toThrow(/append-only/);
  });
});

describe('tenant and authority negatives', () => {
  it('projects current management denial separately from internal read access without changing the record', async () => {
    const gp = await import('../grievance-procedure');
    const { decideCase } = await import('@/lib/authority/store/route-adapter');
    vi.mocked(decideCase).mockResolvedValueOnce({ effect: 'allow' } as never).mockResolvedValueOnce({ effect: 'allow' } as never).mockResolvedValueOnce({ effect: 'allow' } as never).mockResolvedValueOnce({ effect: 'deny' } as never);
    const view = await gp.readGrievanceProcedure(actorA, G_A);
    expect(view.permissions).toEqual({ canManage: false, primaryArchived: false });
    expect(view.binding).toBeNull();
    expect((await pg.query('SELECT 1 FROM grievance_procedure_bindings')).rows).toHaveLength(0);
    expect((await gp.readGrievanceProcedure(actorA, G_A)).permissions.canManage).toBe(true);
  });

  it("another organization's grievance answers 404 and nothing is written", async () => {
    const gp = await import('../grievance-procedure');
    await expect(gp.recordProceduralFact(actorA, G_B, 'trigger', { event: 'presentation', receivedAt: '2027-03-01T15:00:00Z' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(gp.computeGrievanceDeadline(actorA, G_B, 'reply_l1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await pg.query(`SELECT 1 FROM grievance_procedural_facts`)).rows).toHaveLength(0);
  });

  it('the database refuses a grievance-scoped row whose organization is not the grievance organization', async () => {
    await expect(pg.exec(`INSERT INTO grievance_procedural_facts (organization_id, grievance_id, fact_kind, payload, recorded_by)
      VALUES ('${ORG_A}', '${G_B}', 'trigger', '{}'::jsonb, 'x')`)).rejects.toThrow(/is not in organization/);
  });

  it('an actor the kernel will not let read the grievance gets 404; one who may read but not act gets 403', async () => {
    const gp = await import('../grievance-procedure');
    state.deny.set(G_A, 'read');
    await expect(gp.readGrievanceProcedure(actorA, G_A)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    state.deny.set(G_A, 'action');
    await expect(gp.recordProcedureBinding(actorA, G_A, binding)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(gp.computeGrievanceDeadline(actorA, G_A, 'reply_l1')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await pg.query(`SELECT 1 FROM grievance_procedure_bindings`)).rows).toHaveLength(0);
  });

  it('rejects a malformed fact before any write', async () => {
    const gp = await import('../grievance-procedure');
    await expect(gp.recordProceduralFact(actorA, G_A, 'pause', { startDay: '2027-03-09', endDay: '2027-03-01', reason: 'x', authority: 'y' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});

const workflow = {
  statusStages: { filed: 'L1', investigating: 'L1', escalated: 'L3' },
  statusClocks: { filed: ['reply_l1'], investigating: ['reply_l1'], escalated: [] },
  policyApprovalOffices: ['president', 'vice_president'],
};
const prepared = { id: G_A, status: 'draft', type: 'individual' };
async function prepare(status = 'filed', grievance = prepared) {
  const { prepareGrievanceWorkflowIn } = await import('../case-workflow');
  return (state.db as { transaction: (fn: (tx: never) => Promise<unknown>) => Promise<unknown> }).transaction(tx => prepareGrievanceWorkflowIn(tx, actorA, grievance, status));
}

describe('actual case workflow preparation (real SQL)', () => {
  it('retains legacy behavior without an adopted tenant procedure; an unrelated tenant does not change it', async () => {
    expect(await prepare()).toMatchObject({ allowed: true, mode: 'legacy' });
    await adoptedRegimeA(ORG_B);
    expect(await prepare()).toMatchObject({ allowed: true, mode: 'legacy' });
  });

  it('cannot bypass adopted rules by omitting the applicability binding', async () => {
    await adoptedRegimeA();
    await expect(prepare()).rejects.toMatchObject({ details: { code: 'procedure_binding_required' } });
  });

  it('requires an operational mapping on the actual adopted version; does not infer it from engine-only data', async () => {
    await adoptedRegimeA();
    const gp = await import('../grievance-procedure');
    await gp.recordProcedureBinding(actorA, G_A, binding);
    await expect(prepare()).rejects.toMatchObject({ details: { code: 'procedure_workflow_required' } });
  });

  it('persists a reviewable missing-trigger exception and does not pretend a case status proves employer receipt', async () => {
    await adoptedRegimeA(ORG_A, { workflow });
    const gp = await import('../grievance-procedure');
    await gp.recordProcedureBinding(actorA, G_A, binding);
    expect(await prepare()).toMatchObject({ allowed: false, calculations: [{ status: 'exception', exceptions: [{ code: 'missing_trigger' }] }] });
    expect((await pg.query('SELECT status FROM grievance_procedural_exceptions')).rows).toEqual([{ status: 'open' }]);
    expect((await pg.query('SELECT status FROM grievances WHERE id = $1', [G_A])).rows).toEqual([{ status: 'draft' }]);
    await gp.recordProceduralFact(actorA, G_A, 'trigger', { event: 'presentation', receivedAt: '2027-03-01T15:00:00Z' });
    expect(await prepare()).toMatchObject({ allowed: true, mode: 'adopted', calculations: [{ status: 'computed', dueDay: '2027-03-15' }] });
  });

  it('a real stage advance requires a stored waiver or an adopted qualifying direct route', async () => {
    await adoptedRegimeA(ORG_A, { workflow });
    const gp = await import('../grievance-procedure');
    await gp.recordProcedureBinding(actorA, G_A, binding);
    await expect(prepare('escalated', { ...prepared, status: 'filed' })).rejects.toMatchObject({ details: { code: 'waiver_agreement_required' } });
    await gp.recordProceduralFact(actorA, G_A, 'level_waiver', { fromStageKey: 'L1', toStageKey: 'L3', unionPartyRef: 'union-signer', employerPartyRef: 'employer-signer', agreedOnDay: '2027-03-01' });
    expect(await prepare('escalated', { ...prepared, status: 'filed' })).toMatchObject({ allowed: true, mode: 'adopted' });
  });

  it('recording a trigger and its computed deadline rolls back together if the calculation audit fails', async () => {
    await adoptedRegimeA(ORG_A, { workflow });
    const gp = await import('../grievance-procedure');
    await gp.recordProcedureBinding(actorA, G_A, binding);
    state.failAuditAction = 'grievance_procedure.deadline.calculate';
    await expect(gp.recordProceduralFact(actorA, G_A, 'trigger', { event: 'presentation', receivedAt: '2027-03-01T15:00:00Z' })).rejects.toThrow('injected audit failure');
    expect((await pg.query('SELECT * FROM grievance_procedural_facts')).rows).toHaveLength(0);
    expect((await pg.query('SELECT * FROM grievance_deadlines')).rows).toHaveLength(0);
  });

  it('group consent is a filing gate, while withdrawal/closure remains possible', async () => {
    await pg.exec(`UPDATE grievances SET type = 'group', is_group_grievance = true WHERE id = '${G_A}'`);
    const group = { ...prepared, type: 'group', isGroupGrievance: true };
    await expect(prepare('filed', group)).rejects.toMatchObject({ details: { code: 'group_not_ready_to_file' } });
    expect(await prepare('withdrawn', group)).toMatchObject({ allowed: true, mode: 'draft_or_closure' });
    const repr = await import('@/lib/representation-workflows/service');
    for (const member of ['m1', 'm2']) await repr.addGroupParticipant(actorA, G_A, { memberUserId: member, employerPortionRef: 'unit-a', consentForm: 'written_signature', consentEvidenceRef: 'consent-' + member, consentedAt: '2027-03-01T15:00:00Z' });
    expect(await prepare('filed', group)).toMatchObject({ allowed: true, mode: 'legacy' });
  });

  it('policy approval offices come from the adopted version and are rechecked at filing after membership revocation', async () => {
    await adoptedRegimeA(ORG_A, { workflow: { ...workflow, statusStages: { filed: 'L3' }, statusClocks: { filed: [] } } });
    const gp = await import('../grievance-procedure');
    await gp.recordProcedureBinding(actorA, G_A, { ...binding, matterCategory: 'termination' });
    await pg.exec(`UPDATE grievances SET type = 'policy' WHERE id = '${G_A}'`);
    const repr = await import('@/lib/representation-workflows/service');
    await expect(repr.recordRepresentation(actorA, G_A, 'policy_filing', { routeToFinalLevel: true, requiredApprovals: 1, summary: 'Synthetic policy matter' }, null)).rejects.toMatchObject({ details: { code: 'policy_approval_count_mismatch' } });
    const filing = await repr.recordRepresentation(actorA, G_A, 'policy_filing', { routeToFinalLevel: true, summary: 'Synthetic policy matter' }, null);
    await expect(prepare('filed', { ...prepared, type: 'policy' })).rejects.toMatchObject({ details: { code: 'policy_approval_missing' } });
    for (const userId of ['president-1', 'vp-1']) await repr.recordRepresentation({ ...actorA, userId }, G_A, 'filing_approval', { decision: 'approve', note: null }, filing.recordId);
    expect(await prepare('filed', { ...prepared, type: 'policy' })).toMatchObject({ allowed: true, mode: 'adopted' });
    await pg.exec("UPDATE user_management.organization_users SET is_active = false WHERE user_id = 'vp-1'");
    await expect(prepare('filed', { ...prepared, type: 'policy' })).rejects.toMatchObject({ details: { code: 'policy_approval_missing', office: 'vice_president' } });
  });
  it('a scheduling failure rolls back the new fact and deadline, and retry can schedule it', async () => {
    await adoptedRegimeA(ORG_A, { workflow });
    const gp = await import('../grievance-procedure');
    await gp.recordProcedureBinding(actorA, G_A, binding);
    state.failSchedule = true;
    await expect(gp.recordProceduralFact(actorA, G_A, 'trigger', { event: 'presentation', receivedAt: '2027-03-01T15:00:00Z' })).rejects.toThrow('injected scheduler failure');
    expect((await pg.query('SELECT * FROM grievance_procedural_facts')).rows).toHaveLength(0);
    expect((await pg.query('SELECT * FROM grievance_deadlines')).rows).toHaveLength(0);
    state.failSchedule = false;
    await gp.recordProceduralFact(actorA, G_A, 'trigger', { event: 'presentation', receivedAt: '2027-03-01T15:00:00Z' });
    expect(state.schedules).toHaveLength(1);
  });

  it('an open pause retires pending and claimed reminders on an unconfirmed procedural deadline without touching legacy reminders', async () => {
    await adoptedRegimeA(ORG_A, { workflow });
    const gp = await import('../grievance-procedure');
    await gp.recordProcedureBinding(actorA, G_A, binding);
    await gp.recordProceduralFact(actorA, G_A, 'trigger', { event: 'presentation', receivedAt: '2027-03-01T15:00:00Z' });
    const [deadline] = (await pg.query<{ id: string }>('SELECT id FROM grievance_deadlines')).rows;
    await pg.exec(`INSERT INTO deadline_reminders (organization_id, source_deadline_id, status) VALUES
      ('${ORG_A}', '${deadline.id}', 'pending'), ('${ORG_A}', '${deadline.id}', 'claimed'), ('${ORG_A}', '99999999-9999-4999-8999-999999999999', 'pending')`);
    const pause = await gp.recordProceduralFact(actorA, G_A, 'pause', { startDay: '2027-03-02', endDay: null, reason: 'Recorded open pause', authority: 'joint-parties' });
    expect((await pg.query('SELECT status, cancelled_reason FROM deadline_reminders WHERE source_deadline_id = $1', [deadline.id])).rows)
      .toEqual([{ status: 'cancelled', cancelled_reason: 'procedural_review_required' }, { status: 'cancelled', cancelled_reason: 'procedural_review_required' }]);
    expect((await pg.query("SELECT status FROM deadline_reminders WHERE source_deadline_id = '99999999-9999-4999-8999-999999999999'")).rows).toEqual([{ status: 'pending' }]);
    expect(state.schedules).toHaveLength(1);
    await gp.voidProceduralFact(actorA, G_A, pause.factId, 'Pause cancelled by agreement');
    expect(state.schedules).toHaveLength(2);
    expect((await pg.query('SELECT status FROM grievance_procedural_exceptions')).rows).toEqual([{ status: 'superseded' }]);
  });

});

async function newAgreementDraft(pointer?: { agreementId: string; version: number; documentHash: string }, sourceLanguage = 'en') {
  const store = await import('../store');
  const rs = regimeA();
  const source = await store.createRuleSource(ORG_A, DRAFTER, { kind: 'collective_agreement', title: 'Synthetic recorded agreement', edition: 'Human readable edition label', language: sourceLanguage,
    reference: 'Synthetic clause18', effectiveFrom: '2026-01-01', effectiveTo: null, supersedesSourceId: null });
  return store.createRuleSetDraft(ORG_A, DRAFTER, { ruleKey: 'synthetic-linked/rules', sourceId: source.id, origin: 'human_authored', applicability: rs.applicability, effectiveFrom: rs.effectiveFrom, effectiveTo: null,
    definition: { stages: rs.stages, transitions: rs.transitions, clocks: rs.clocks, requiredDeterminations: [], distinctDecisionMakerPerLevel: true,
      ...(pointer ? { agreementEdition: pointer } : {}) } });
}
const editionPointer = () => ({ agreementId: CBA_A, version: 1, documentHash: AGREEMENT_HASH });

describe('authoritative agreement edition and actual case linkage', () => {
  it('hydrates the immutable snapshot from the tenant agreement record and rejects client snapshot fields', async () => {
    const draft = await newAgreementDraft(editionPointer());
    expect(draft.agreementEdition).toMatchObject({ agreementId: CBA_A, version: 1, documentHash: AGREEMENT_HASH,
      number: 'SYNTH-A', title: 'Synthetic Agreement A', language: 'en', employerRef: 'employer-1', effectiveFromDay: '2026-01-01', expiryDay: '2029-12-31', timeZone: 'America/Toronto', snapshotDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
    const { RuleDefinitionSchema } = await import('../definition-schema');
    expect(RuleDefinitionSchema.safeParse({ stages: draft.stages, transitions: draft.transitions, clocks: draft.clocks, requiredDeterminations: [], distinctDecisionMakerPerLevel: true,
      agreementEdition: { ...editionPointer(), snapshotDigest: 'forged' } }).success).toBe(false);
  });

  it('refuses foreign, stale-version, wrong-hash and undocumented agreement references', async () => {
    await expect(newAgreementDraft({ ...editionPointer(), agreementId: CBA_B })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(newAgreementDraft({ ...editionPointer(), version: 2 })).rejects.toMatchObject({ details: { code: 'agreement_edition_changed' } });
    await expect(newAgreementDraft({ ...editionPointer(), documentHash: 'b'.repeat(64) })).rejects.toMatchObject({ details: { code: 'agreement_edition_changed' } });
    await pg.exec(`UPDATE collective_agreements SET document_hash = NULL WHERE id = '${CBA_A}'`);
    await expect(newAgreementDraft(editionPointer())).rejects.toMatchObject({ details: { code: 'agreement_content_evidence_required' } });
    expect((await pg.query('SELECT id FROM procedural_rule_sets')).rows).toHaveLength(0);
  });

  it('cannot review or adopt a collective-agreement rule from only a free-text edition label', async () => {
    const draft = await newAgreementDraft();
    const store = await import('../store');
    await expect(store.transitionRuleSet(ORG_A, human(REVIEWER), draft.id, 'reviewed', 'review attempt')).rejects.toMatchObject({ details: { code: 'agreement_edition_required' } });
    expect((await store.getRuleSet(ORG_A, draft.id))?.status).toBe('draft');
  });

  it('refuses source metadata changes between draft and review, and between review and adoption', async () => {
    const store = await import('../store');
    const draft = await newAgreementDraft(editionPointer());
    await pg.exec(`UPDATE collective_agreements SET raw_text = 'Different recorded text' WHERE id = '${CBA_A}'`);
    await expect(store.transitionRuleSet(ORG_A, human(REVIEWER), draft.id, 'reviewed', 'review attempt')).rejects.toMatchObject({ details: { code: 'agreement_snapshot_changed' } });
    await pg.exec(`UPDATE collective_agreements SET raw_text = 'Synthetic authoritative text' WHERE id = '${CBA_A}'`);
    await store.transitionRuleSet(ORG_A, human(REVIEWER), draft.id, 'reviewed', 'reviewed pinned edition');
    await pg.exec(`UPDATE collective_agreements SET title = 'Changed edition metadata' WHERE id = '${CBA_A}'`);
    await expect(store.transitionRuleSet(ORG_A, human(REVIEWER), draft.id, 'adopted', 'adoption attempt')).rejects.toMatchObject({ details: { code: 'agreement_snapshot_changed' } });
    expect((await store.getRuleSet(ORG_A, draft.id))?.status).toBe('reviewed');
  });

  it('refuses a rule source language which is absent from the recorded agreement edition', async () => {
    await expect(newAgreementDraft(editionPointer(), 'fr')).rejects.toMatchObject({ details: { code: 'agreement_source_language_mismatch' } });
  });

  it('accepts a regional French source for a recorded bilingual edition and refuses unrelated languages', async () => {
    await pg.exec(`UPDATE collective_agreements SET language = 'bilingual' WHERE id = '${CBA_A}'`);
    expect((await newAgreementDraft(editionPointer(), 'fr-CA')).agreementEdition?.language).toBe('bilingual');
    await expect(newAgreementDraft(editionPointer(), 'es')).rejects.toMatchObject({ details: { code: 'agreement_source_language_mismatch' } });
  });

  it('refuses a binding whose selected agreement is not recorded on the actual case', async () => {
    await adoptedRegimeA();
    const gp = await import('../grievance-procedure');
    await pg.exec(`UPDATE grievances SET cba_id = NULL WHERE id = '${G_A}'`);
    await expect(gp.recordProcedureBinding(actorA, G_A, binding)).rejects.toMatchObject({ details: { code: 'case_agreement_mismatch' } });
    expect((await pg.query('SELECT id FROM grievance_procedure_bindings')).rows).toHaveLength(0);
  });

  it('checks the actual case employer even when supplied labels avoid rule selection', async () => {
    const gp = await import('../grievance-procedure');
    await pg.exec(`UPDATE grievances SET employer_id = 'eeeeeeee-0000-4000-8000-000000000001' WHERE id = '${G_A}'`);
    await expect(gp.recordProcedureBinding(actorA, G_A, { ...binding, regime: 'unknown-regime' })).rejects.toMatchObject({ details: { code: 'case_employer_mismatch' } });
    expect((await pg.query('SELECT id FROM grievance_procedure_bindings')).rows).toHaveLength(0);
  });

  it('refuses applicability beyond the recorded edition rather than inventing an extension of its legal scope', async () => {
    await adoptedRegimeA();
    const gp = await import('../grievance-procedure');
    await expect(gp.recordProcedureBinding(actorA, G_A, { ...binding, referenceDay: '2030-01-02' })).rejects.toMatchObject({ details: { code: 'agreement_reference_day_outside_edition' } });
  });

  it('retains the authoritative edition in calculation evidence and holds an unconfirmed clock after source drift', async () => {
    const { ruleSetId } = await adoptedRegimeA();
    const gp = await import('../grievance-procedure');
    await gp.recordProcedureBinding(actorA, G_A, binding);
    await gp.recordProceduralFact(actorA, G_A, 'trigger', { event: 'presentation', receivedAt: '2027-03-01T15:00:00Z' });
    const [original] = (await pg.query<{ id: string; calculation_provenance: { ruleSet: { agreementEdition: { snapshotDigest: string } } }; due_date: Date }>('SELECT id, calculation_provenance, due_date FROM grievance_deadlines')).rows;
    const store = await import('../store');
    expect(original.calculation_provenance.ruleSet.agreementEdition).toEqual((await store.getRuleSet(ORG_A, ruleSetId))?.agreementEdition);
    await pg.exec(`INSERT INTO deadline_reminders (organization_id, source_deadline_id, status) VALUES ('${ORG_A}', '${original.id}', 'claimed');
      UPDATE collective_agreements SET raw_text = 'Source changed without a version bump' WHERE id = '${CBA_A}'`);
    const out = await gp.computeGrievanceDeadline(actorA, G_A, 'reply_l1');
    expect(out).toMatchObject({ status: 'exception', exceptions: [{ code: 'agreement_source_requires_review', detail: { cause: 'agreement_snapshot_changed' } }] });
    const [current] = (await pg.query<{ due_date: Date; calculation_provenance: unknown }>('SELECT due_date, calculation_provenance FROM grievance_deadlines')).rows;
    expect(current.due_date).toEqual(original.due_date);
    expect(current.calculation_provenance).toEqual(original.calculation_provenance);
    expect((await pg.query('SELECT status, cancelled_reason FROM deadline_reminders')).rows).toEqual([{ status: 'cancelled', cancelled_reason: 'procedural_review_required' }]);
    expect((await pg.query('SELECT status FROM grievance_procedural_exceptions')).rows).toEqual([{ status: 'open' }]);
  });
  it('a recorded agreement hash without an admitted source cannot pass collective agreement review', async () => {
    await pg.exec(`UPDATE collective_agreements SET structured_data = '{}'::jsonb WHERE id = '${CBA_A}'`);
    const draft = await newAgreementDraft(editionPointer());
    const store = await import('../store');
    await expect(store.transitionRuleSet(ORG_A, human(REVIEWER), draft.id, 'reviewed', 'admission required')).rejects.toMatchObject({ details: { code: 'agreement_edition_required' } });
    expect((await store.getRuleSet(ORG_A, draft.id))?.status).toBe('draft');
  });

  it('an open extraction-versus-rendering discrepancy quarantines the source: no rule is drafted, reviewed or bound until it is resolved', async () => {
    const draft = await newAgreementDraft(editionPointer());
    const discrepancy = { state: 'open', description: 'Rendered table differs from extraction', recordedBy: 'steward-a', recordedAt: '2026-12-05T00:00:00Z', resolution: null, resolvedBy: null, resolvedAt: null };
    await pg.query(`UPDATE collective_agreements SET structured_data = jsonb_set(COALESCE(structured_data,'{}'::jsonb), '{sourceDiscrepancy}', $2::jsonb) WHERE id = $1`, [CBA_A, JSON.stringify(discrepancy)]);
    const store = await import('../store');
    await expect(store.transitionRuleSet(ORG_A, human(REVIEWER), draft.id, 'reviewed', 'review while quarantined')).rejects.toMatchObject({ details: { code: 'agreement_source_discrepancy_open' } });
    expect((await store.getRuleSet(ORG_A, draft.id))?.status).toBe('draft');
    await expect(newAgreementDraft(editionPointer())).rejects.toMatchObject({ details: { code: 'agreement_source_discrepancy_open' } });
    await pg.query(`UPDATE collective_agreements SET structured_data = jsonb_set(structured_data, '{sourceDiscrepancy,state}', '"resolved"') WHERE id = $1`, [CBA_A]);
    await expect(store.transitionRuleSet(ORG_A, human(REVIEWER), draft.id, 'reviewed', 'reviewed after resolution')).resolves.toBeTruthy();
  });

  it('refuses a stale clean-scan record when the source document no longer passes current classification', async () => {
    const { ruleSetId } = await adoptedRegimeA();
    await pg.query("UPDATE documents SET privacy_label='privileged' WHERE id=$1", [sourceFixtures[0].source.documentId]);
    const gp = await import('../grievance-procedure');
    await expect(gp.recordProcedureBinding(actorA, G_A, binding)).rejects.toMatchObject({ details: { code: 'agreement_source_admission_unavailable' } });
    const store = await import('../store');
    expect((await store.getRuleSet(ORG_A, ruleSetId))?.status).toBe('adopted');
    expect((await pg.query('SELECT id FROM grievance_procedure_bindings')).rows).toHaveLength(0);
  });

});
