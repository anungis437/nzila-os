import { mkdtempSync, writeFileSync, chmodSync, symlinkSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import {
  observeNationalRosterDistribution,
  readPrivateWorkloadJson,
  runEnterpriseLoadCommand,
} from './enterprise-load-cli'
import { seedEnterpriseCaseModuleEligibility } from './enterprise-primary-fixture'
import { buildSyntheticDataset, NATIONAL_PROFILE } from '../provisioning/synthetic-dataset'

it('accepts only bounded owner-only regular harness files, refusing a shared credential file or symlink', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'ue-enterprise-private-contract-'))
  try {
    const file = path.join(directory, 'context.json'),
      link = path.join(directory, 'link.json')
    writeFileSync(file, '{"synthetic":true}', { mode: 0o600 })
    expect(readPrivateWorkloadJson(file)).toEqual({ synthetic: true })
    chmodSync(file, 0o644)
    expect(() => readPrivateWorkloadJson(file)).toThrow(/OWNER_ONLY/)
    chmodSync(file, 0o600)
    symlinkSync(file, link)
    expect(() => readPrivateWorkloadJson(link)).toThrow(/REGULAR/)
    writeFileSync(file, ' '.repeat(65537))
    expect(() => readPrivateWorkloadJson(file)).toThrow(/BOUNDED/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('has an invocable command boundary which refuses remote/staging contexts before any database connection', async () => {
  await expect(runEnterpriseLoadCommand([])).rejects.toThrow(/COMMAND/)
  const directory = mkdtempSync(path.join(os.tmpdir(), 'ue-enterprise-command-contract-'))
  try {
    const file = path.join(directory, 'context.json')
    writeFileSync(file, JSON.stringify({ origin: 'https://staging.example.test' }), { mode: 0o600 })
    await expect(
      runEnterpriseLoadCommand([
        'prepare',
        '--context-file',
        file,
        '--state-file',
        path.join(directory, 'state.json'),
      ]),
    ).rejects.toThrow(/Disposable HTTP/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('counts the provisioned roster through its plan binding when the database assigned directory ids', async () => {
  const db = new PGlite()
  try {
    await db.exec(`CREATE TABLE public.organization_members(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id uuid NOT NULL, metadata jsonb)`)
    const branch = '00000000-0000-4000-8000-0000000000b1'
    const members = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000003']
    for (const id of members.slice(0, 2))
      await db.query(`INSERT INTO public.organization_members(organization_id,metadata) VALUES($1,$2)`, [
        branch, JSON.stringify({ syntheticMemberId: id, datasetTag: 'tag-a' }),
      ])
    // Legacy rows keep the plan id; another dataset's binding never counts.
    await db.query(`INSERT INTO public.organization_members(id,organization_id,metadata) VALUES($1,$2,'{}')`, [members[2], branch])
    await db.query(`INSERT INTO public.organization_members(organization_id,metadata) VALUES($1,$2)`, [
      branch, JSON.stringify({ syntheticMemberId: members[0], datasetTag: 'tag-b' }),
    ])
    const counts = await observeNationalRosterDistribution(
      db as unknown as Parameters<typeof observeNationalRosterDistribution>[0],
      members.map((id) => ({ id })),
      'tag-a',
    )
    expect(Object.fromEntries(counts)).toEqual({ [branch]: 3 })
  } finally {
    await db.close()
  }
})

it('entitles only the workload tenant to the case module and never reactivates a revoked entitlement', async () => {
  const db = new PGlite()
  try {
    await db.exec(`CREATE TABLE public.org_entitlements(id uuid PRIMARY KEY, organization_id uuid NOT NULL, feature_key text NOT NULL,
      status text NOT NULL, granted_by text, metadata jsonb, UNIQUE(organization_id,feature_key))`)
    const dataset = buildSyntheticDataset('enterprise-module-eligibility', NATIONAL_PROFILE)
    const [national, unrelated] = dataset.tenants
    const revoked = national.organizations[1].id
    await db.query(`INSERT INTO public.org_entitlements VALUES(gen_random_uuid(),$1,'grievance_case_suite','revoked',null,null)`, [revoked])
    const result = await seedEnterpriseCaseModuleEligibility(
      db as unknown as Parameters<typeof seedEnterpriseCaseModuleEligibility>[0],
      dataset,
    )
    expect(result).toEqual({ organizations: national.organizations.length, granted: national.organizations.length - 1 })
    const rows = (await db.query<{ organization_id: string; status: string }>('SELECT organization_id,status FROM public.org_entitlements')).rows
    const status = new Map(rows.map((row) => [row.organization_id, row.status]))
    expect(status.get(revoked)).toBe('revoked')
    for (const organization of national.organizations.filter((item) => item.id !== revoked))
      expect(status.get(organization.id)).toBe('active')
    for (const organization of unrelated.organizations) expect(status.has(organization.id)).toBe(false)
  } finally {
    await db.close()
  }
})
