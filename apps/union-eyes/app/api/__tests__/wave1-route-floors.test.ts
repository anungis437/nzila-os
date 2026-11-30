import { describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

// Wave 1 release-blocking floors. These pin the role each route requires so that a route cannot quietly be lowered back
// to the member floor: DEF-0B10-ORG-CAMPAIGN-ROWS-..., DEF-0B12-CRUD-TESTIMONIAL-ITEM-WRITES-..., DEF-0B8-HS-INCIDENT-ITEM-READ-...,
// DEF-0B8-HS-ANONYMOUS-REPORTER-STAMPED-IN-CREATED-BY.

const captured = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock('@/lib/api/crud-factory', () => ({
  crudRoutes: (opts: Record<string, unknown>) => {
    captured.calls.push(opts);
    return { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn(), PUT: vi.fn() };
  },
}));

const API = resolve(__dirname, '..');

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return entry === '__tests__' ? [] : routeFiles(full);
    return entry === 'route.ts' ? [full] : [];
  });
}

describe('organizing campaign routes', () => {
  const files = routeFiles(join(API, 'organizing')).filter((f) => {
    const source = readFileSync(f, 'utf8');
    return source.includes('organizingCampaigns') && source.includes('crudRoutes(');
  });

  it('finds the campaign routes', () => {
    expect(files.map((p) => p.slice(API.length))).toHaveLength(1);
  });

  it.each(files.map((f) => [f.slice(API.length)]))('%s reads and writes at the officer floor', (rel) => {
    const source = readFileSync(join(API, rel), 'utf8');
    expect(source).toMatch(/readRole:\s*'officer'/);
    expect(source).toMatch(/writeRole:\s*'officer'/);
    expect(source).not.toMatch(/(read|write)Role:\s*'member'/);
  });
});

describe('reviewed organizing form generation', () => {
  it('requires a steward and reads only its organization campaign', () => {
    const source = readFileSync(join(API, 'organizing/forms/generate/route.ts'), 'utf8');
    expect(source).toMatch(/minRole:\s*'steward'/);
    expect(source).toContain('eq(organizingCampaigns.organizationId, organizationId)');
    expect(source).not.toContain('export const GET');
  });
});

describe('organizing routes that are not campaign operations', () => {
  const others = routeFiles(join(API, 'organizing')).filter((f) => !readFileSync(f, 'utf8').includes('organizingCampaigns'));

  it.each(others.map((f) => [f.slice(API.length)]))('%s answers 501 and keeps the officer floor', (rel) => {
    const source = readFileSync(join(API, rel), 'utf8');
    expect(source).toContain('ApiError.notImplemented');
    expect(source).toMatch(/minRole:\s*'officer'/);
    expect(source).not.toContain('crudRoutes');
  });
});

describe('testimonial item route', () => {
  it('writes only with a content-management role', async () => {
    captured.calls.length = 0;
    await import('../testimonials/[id]/route');
    expect(captured.calls.at(-1)).toMatchObject({ writeRole: 'content_manager', itemRoute: true });
  });
});

describe('health and safety incident routes', () => {
  it('requires a canonical session and delegates sensitive item reads to governed case authority',()=>{
    const source=readFileSync(join(API,'health-safety/incidents/[id]/route.ts'),'utf8');expect(source).toContain("auth:{required:true}");expect(source).not.toContain("minRole");expect(source).toContain('readIncident({organizationId,userId},params.id)');
  });

  it('marks only a report filed as anonymous for anonymous attribution', async () => {
    captured.calls.length = 0;
    const mod = await import('@/lib/health-safety/incident-input');
    // beforeCreate also issues the organization's record number inside the creating transaction; the anonymity rules it
    // applies are buildIncidentCreateValues, which is what these assertions exercise.
    const build = mod.buildIncidentCreateValues;
    const base = { description: 'd', locationDescription: 'l', organizationId: 'o', createdBy: 'user-1', incidentType: 'near_miss', severity: 'minor', incidentDate: '2026-03-01T10:00:00Z' };
    expect(build({ ...base, isAnonymous: true }).isAnonymous).toBe(true);
    expect(build({ ...base, isAnonymous: false }).isAnonymous).toBe(false);
    expect(() => build({ ...base, isAnonymous: 'true' })).toThrow('isAnonymous must be a boolean');
    expect(build(base).isAnonymous).toBe(false);
    expect(readFileSync(join(API,'health-safety/incidents/route.ts'),'utf8')).toContain('submitIncident');
  });

  it('drops the reporter identity from an anonymous report', async () => {
    captured.calls.length = 0;
    vi.resetModules();
    const { buildIncidentCreateValues: build } = await import('@/lib/health-safety/incident-input');
    const valid = { description: 'd', locationDescription: 'l', incidentType: 'near_miss', severity: 'minor', incidentDate: '2026-03-01T10:00:00Z', reportedByName: 'Jo' };
    const anonymous = build({ ...valid, isAnonymous: true });
    expect(anonymous.isAnonymous).toBe(true);
    expect(anonymous.reportedByName).toBeUndefined();
    expect(build({ ...valid, isAnonymous: false }).reportedByName).toBe('Jo');
  });
});
