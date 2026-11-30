import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The overdue sweep records each organization's own zone on the overdue reminder it schedules (never a hard-coded UTC). */
const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  schedule: vi.fn(),
  audit: vi.fn(),
}));

vi.mock('@/lib/api/framework', () => ({ withApi: (_config: unknown, handler: () => Promise<unknown>) => handler }));
vi.mock('@/lib/db/with-rls-context', () => ({
  withSystemContext: async (fn: (tx: { execute: typeof mocks.execute }) => Promise<unknown>) => fn({ execute: mocks.execute }),
}));
vi.mock('@nzila/os-core/telemetry', () => ({ createLogger: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn() }) }));
vi.mock('@/lib/deadline-engine', async () => {
  const day = await vi.importActual<typeof import('@/lib/deadline-engine/deadline-day')>('@/lib/deadline-engine/deadline-day');
  return {
    organizationTimeZone: day.organizationTimeZone,
    scheduleGrievanceDeadlineReminders: mocks.schedule,
    writeDeadlineAuditEvent: mocks.audit,
  };
});

const { POST } = await import('@/app/api/cron/deadline-overdue/route');

const row = (overrides: Record<string, unknown>) => ({
  id: 'd-1',
  source_table: 'grievance_deadlines',
  grievance_id: 'g-1',
  organization_id: 'org-1',
  due_date: '2026-03-05T04:59:00.000Z',
  org_settings: {},
  org_province_territory: null,
  org_address: null,
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.schedule.mockResolvedValue({ scheduled: [] });
});

describe('POST /api/cron/deadline-overdue', () => {
  it('reads the organization zone facts with each overdue deadline and passes the zone to the scheduler', async () => {
    mocks.execute.mockResolvedValueOnce([
      row({ id: 'd-1', org_settings: { timezone: 'America/Winnipeg' }, org_province_territory: 'ON' }),
      row({ id: 'd-2', source_table: 'claim_deadlines', org_province_territory: 'NL' }),
      row({ id: 'd-3', org_settings: null }),
    ]);

    await POST(new NextRequest('http://localhost/api/cron/deadline-overdue', {method:'POST'}));

    const query = mocks.execute.mock.calls[0][0];
    const text = new PgDialect().sqlToQuery(query).sql;
    expect(text).toContain('LEFT JOIN organizations o ON o.id=s.organization_id');
    expect(text).toContain('gd.due_date<now()');
    expect(text).toContain('cd.due_date<now()');
    expect(text).toContain("cd.confirmation_status IN('SYSTEM_CALCULATED','HUMAN_CONFIRMED','OVERRIDDEN')");
    expect(text).toContain('r.organization_id=s.organization_id AND r.source_table=s.source_table AND r.source_deadline_id=s.id');
    expect(mocks.schedule.mock.calls.map(([input]) => [input.sourceDeadlineId, input.sourceTable, input.organizationId, input.grievanceId, input.timezone, input.reminderKind])).toEqual([
      ['d-1', 'grievance_deadlines', 'org-1', 'g-1', 'America/Winnipeg', 'overdue'],
      ['d-2', 'claim_deadlines', 'org-1', 'g-1', 'America/St_Johns', 'overdue'],
      ['d-3', 'grievance_deadlines', 'org-1', 'g-1', 'America/Toronto', 'overdue'],
    ]);
    for (const [input,tx] of mocks.schedule.mock.calls) {
      expect(tx).toMatchObject({execute:mocks.execute});
      expect(input.actor).toEqual({type:'system',id:'cron:deadline-overdue'});
      expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({organizationId:input.organizationId,sourceTable:input.sourceTable,sourceDeadlineId:input.sourceDeadlineId,eventType:'overdue.detected'}),tx);
    }
  });
});
