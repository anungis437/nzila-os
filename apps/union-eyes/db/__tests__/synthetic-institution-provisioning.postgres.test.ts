/**
 * OPS-01 / SEC-08 on real PostgreSQL: institution-neutral provisioning of a synthetic national structure (CI profile).
 *
 * The provisioning library runs unmodified; only its two contexts are supplied, so each statement runs as the real role on the combined
 * Django + Drizzle schema: the platform phase as union_eyes_system, the tenant phase as union_eyes_runtime inside the operator's verified
 * business session in each organization. This proves that
 *   - the platform phase writes the canonical hierarchy (affiliated parent → national component → 22 branches) and an unrelated tenant,
 *     and the system role cannot write a single tenant row, so members, cases, employers, bargaining groups and terms are tenant writes;
 *   - every population lands exactly as planned, and external branch codes keep their leading zeros as text;
 *   - a re-run is idempotent: nothing is inserted, the ledger and every count are unchanged;
 *   - the two tenants stay isolated under row-level security, for reads and for writes;
 *   - an organization at a planned slug that provisioning did not create, a provisioned branch whose code has drifted, and a planned case
 *     number held by another tenant are each refused, with nothing partial left behind.
 *
 * Skipped unless UE_AUTHORITY_COMBINED_URL points at an ADMIN connection to a disposable, fully bootstrapped database.
 */
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { installNativeBusinessContext, withNativeCanonicalActor } from '../../scripts/runtime/native-canonical-fixture'
import { seedDeclaredCanonicalActor } from './native-declared-actor'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { buildProvisioningPlan } from '@/lib/organizations/provisioning-plan'
import { executeProvisioningPlan } from '@/lib/organizations/provisioning'
import { CI_PROFILE, SYNTHETIC_PROVISIONING_SOURCE, buildSyntheticDataset, type SyntheticDataset } from '@/scripts/provisioning/synthetic-dataset'
import {
  ProvisioningRefusedError,
  provisionSyntheticInstitution,
  type ProvisioningContexts,
} from '@/scripts/provisioning/provision-synthetic-institution'

const URL = process.env.UE_AUTHORITY_COMBINED_URL
type Role = 'union_eyes_runtime' | 'union_eyes_system'

describe.skipIf(!URL)('institution-neutral synthetic provisioning on the combined schema, as the real roles', () => {
  const OPERATOR = `synthetic-operator-${randomUUID().slice(0, 8)}`
  const previousFlag = process.env.UE_CANONICAL_BOOTSTRAP_V2
  let admin: pg.Client
  let pool: pg.Pool

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped admin probe rows
  const q = async (query: string, params: unknown[] = []) => (await admin.query(query, params)).rows as Array<Record<string, any>>
  const one = async (query: string, params: unknown[] = []) => (await q(query, params))[0]
  const count = async (query: string, params: unknown[] = []) => Number((await one(query, params)).n)

  async function inRole<T>(role: Role, organizationId: string | null, work: (tx: RLSTx) => Promise<T>, binding?: Parameters<typeof installNativeBusinessContext>[1]): Promise<T> {
    const client = await pool.connect()
    try {
      return await drizzle(client).transaction(async (tx) => {
        await tx.execute(sql.raw(`SET LOCAL ROLE ${role}`))
        await tx.execute(sql`SELECT set_config('app.current_org_id', ${organizationId ?? ''}, true), set_config('app.current_user_id', ${organizationId ? OPERATOR : ''}, true)`)
        if (binding) await installNativeBusinessContext((statement) => tx.execute(statement), binding)
        const execute = tx.execute.bind(tx)
        ;(tx as unknown as { execute: unknown }).execute = async (query: never) => (await execute(query)).rows
        return work(tx as unknown as RLSTx)
      })
    } finally {
      client.release()
    }
  }

  const contexts: ProvisioningContexts = {
    platform: (work) => inRole('union_eyes_system', null, work),
    tenant: (organizationId, work) =>
      withNativeCanonicalActor(OPERATOR, organizationId, (binding) => inRole('union_eyes_runtime', organizationId, work, binding)),
  }
  const options = {
    operatorUserId: OPERATOR,
    runtimeMode: 'native-test',
    beforeTenantPhase: async (organizationIds: string[]) => {
      for (const organizationId of organizationIds) await seedDeclaredCanonicalActor(admin, OPERATOR, organizationId, 'admin')
    },
  }
  const provision = (dataset: SyntheticDataset) => provisionSyntheticInstitution(contexts, dataset, options)

  const deniedAs = async (role: Role, statement: string) => {
    await admin.query('BEGIN')
    try {
      await admin.query(`SET LOCAL ROLE ${role}`)
      await admin.query(statement)
      return false
    } catch (error) {
      return /permission denied|row-level security/i.test((error as Error).message)
    } finally {
      await admin.query('ROLLBACK')
    }
  }

  const dataset = buildSyntheticDataset(`native-${randomUUID().slice(0, 8)}`, CI_PROFILE)
  const [national, unrelated] = dataset.tenants
  const nationalOrgIds = national.organizations.map((o) => o.id)
  const branchIds = national.organizations.filter((o) => o.role === 'branch').map((o) => o.id)
  const component = national.organizations.find((o) => o.role === 'national_component')!
  const unrelatedId = unrelated.organizations[0].id
  const allOrgIds = [...nationalOrgIds, unrelatedId]

  const snapshot = async () => ({
    organizations: await count(`SELECT count(*) AS n FROM organizations WHERE id = ANY($1::uuid[])`, [allOrgIds]),
    members: await count(`SELECT count(*) AS n FROM organization_members WHERE organization_id = ANY($1::uuid[])`, [allOrgIds]),
    cases: await count(`SELECT count(*) AS n FROM grievances WHERE organization_id = ANY($1::uuid[])`, [allOrgIds]),
    employers: await count(`SELECT count(*) AS n FROM employers WHERE organization_id = ANY($1::uuid[])`, [allOrgIds]),
    bargainingUnits: await count(`SELECT count(*) AS n FROM bargaining_units WHERE organization_id = ANY($1::uuid[])`, [allOrgIds]),
    committees: await count(`SELECT count(*) AS n FROM committees WHERE organization_id = ANY($1::uuid[])`, [allOrgIds]),
    ledger: await count(`SELECT count(*) AS n FROM pilot_fixture_rows WHERE organization_id = ANY($1::uuid[]) AND fixture_source = $2`, [allOrgIds, SYNTHETIC_PROVISIONING_SOURCE]),
  })

  let first: Awaited<ReturnType<typeof provision>>

  beforeAll(async () => {
    process.env.UE_CANONICAL_BOOTSTRAP_V2 = '1'
    admin = new pg.Client({ connectionString: URL })
    await admin.connect()
    pool = new pg.Pool({ connectionString: URL, max: 4 })
    first = await provision(dataset)
  }, 180_000)

  afterAll(async () => {
    if (previousFlag === undefined) delete process.env.UE_CANONICAL_BOOTSTRAP_V2
    else process.env.UE_CANONICAL_BOOTSTRAP_V2 = previousFlag
    await pool?.end().catch(() => undefined)
    await admin?.end().catch(() => undefined)
  })

  describe('the first run', () => {
    it('creates every organization once, with the canonical hierarchy', async () => {
      expect(first.organizations.flatMap((o) => o.created).sort()).toEqual([...allOrgIds].sort())
      const rows = await q(`SELECT id::text AS id, parent_id::text AS parent_id, hierarchy_path, hierarchy_level, organization_type::text AS type
                              FROM organizations WHERE id = ANY($1::uuid[])`, [allOrgIds])
      const byId = new Map(rows.map((r) => [r.id, r]))
      for (const org of [...national.organizations, ...unrelated.organizations]) {
        const row = byId.get(org.id)!
        expect(row).toBeDefined()
        expect(row.parent_id).toBe(org.parentId)
        expect(row.hierarchy_path).toEqual(org.hierarchyPath)
        expect(Number(row.hierarchy_level)).toBe(org.hierarchyLevel)
        expect(row.type).toBe(org.organizationType)
      }
      expect(await count(`SELECT count(*) AS n FROM organizations WHERE parent_id = $1`, [component.id])).toBe(22)
    })

    it('writes every population exactly as planned', async () => {
      expect(await snapshot()).toEqual({
        organizations: 25,
        members: CI_PROFILE.national.members + CI_PROFILE.unrelated.members,
        cases: CI_PROFILE.national.cases + CI_PROFILE.unrelated.cases,
        employers: CI_PROFILE.national.bargainingGroups + CI_PROFILE.unrelated.bargainingGroups,
        bargainingUnits: CI_PROFILE.national.bargainingGroups + CI_PROFILE.unrelated.bargainingGroups,
        committees: CI_PROFILE.national.governanceTerms + CI_PROFILE.unrelated.governanceTerms,
        // One marker per organization, one ledger row per member and per case.
        ledger: 25 + CI_PROFILE.national.members + CI_PROFILE.unrelated.members + CI_PROFILE.national.cases + CI_PROFILE.unrelated.cases,
      })
      for (const branch of national.organizations.filter((o) => o.role === 'branch')) {
        const planned = national.members.filter((m) => m.organizationId === branch.id).length
        expect(await count(`SELECT count(*) AS n FROM organization_members WHERE organization_id = $1`, [branch.id])).toBe(planned)
      }
      expect(await count(`SELECT count(*) AS n FROM bargaining_units WHERE organization_id = $1`, [component.id])).toBe(5)
      expect(await count(`SELECT count(*) AS n FROM committees WHERE organization_id = $1 AND committee_type = 'executive'`, [component.id])).toBe(3)
      const languages = await q(`SELECT metadata->>'preferredLanguage' AS lang, count(*)::int AS n FROM organization_members
                                  WHERE organization_id = ANY($1::uuid[]) GROUP BY 1 ORDER BY 1`, [branchIds])
      expect(languages.map((r) => r.lang)).toEqual(['en', 'fr'])
    })

    it('keeps external branch codes with their leading zeros, as text', async () => {
      const rows = await q(`SELECT id::text AS id, charter_number, settings->>'externalBranchCode' AS settings_code, slug
                              FROM organizations WHERE id = ANY($1::uuid[])`, [branchIds])
      expect(rows).toHaveLength(22)
      for (const row of rows) {
        const planned = national.organizations.find((o) => o.id === row.id)!.externalCode!
        expect(row.charter_number).toBe(planned)
        expect(row.charter_number).toMatch(/^0\d{4}$/)
        expect(String(Number(row.charter_number))).not.toBe(row.charter_number)
        expect(row.settings_code).toBe(planned)
        expect(row.slug.endsWith(`-${planned}`)).toBe(true)
      }
      // The code is found by its exact text, leading zeros included, and not by its numeric value alone.
      const code = rows[0].charter_number as string
      expect(await count(`SELECT count(*) AS n FROM organizations WHERE charter_number = $1 AND id = ANY($2::uuid[])`, [code, branchIds])).toBe(1)
      expect(await count(`SELECT count(*) AS n FROM organizations WHERE charter_number = $1 AND id = ANY($2::uuid[])`, [String(Number(code)), branchIds])).toBe(0)
    })

    it('records each creation and seed in the audit ledger', async () => {
      const created = await count(`SELECT count(*) AS n FROM public.audit_logs WHERE organization_id = ANY($1::uuid[]) AND action = 'provisioning.synthetic_institution.organization_created'`, [allOrgIds])
      const seeded = await count(`SELECT count(*) AS n FROM public.audit_logs WHERE organization_id = ANY($1::uuid[]) AND action = 'provisioning.synthetic_institution.rows_seeded'`, [allOrgIds])
      expect(created).toBe(25)
      expect(seeded).toBe(25)
    })
  })

  describe('roles and row-level security', () => {
    it('leaves the system role unable to write any tenant row, so the seed is genuinely tenant-side', async () => {
      const org = branchIds[0]
      expect(await deniedAs('union_eyes_system', `INSERT INTO organization_members (id, user_id, organization_id, role, status, is_primary, exempt_from_per_capita, name, email, created_at, updated_at) VALUES (gen_random_uuid(), 'x', '${org}', 'member', 'active', false, false, 'x', 'x@synthetic.example', now(), now())`)).toBe(true)
      expect(await deniedAs('union_eyes_system', `INSERT INTO bargaining_units (id, organization_id, employer_id, name, unit_type, status, created_at, updated_at) VALUES (gen_random_uuid(), '${org}', gen_random_uuid(), 'x', 'mixed', 'active', now(), now())`)).toBe(true)
      expect(await deniedAs('union_eyes_system', `INSERT INTO committees (id, organization_id, name, committee_type, status, created_at, updated_at) VALUES (gen_random_uuid(), '${org}', 'x', 'executive', 'active', now(), now())`)).toBe(true)
      expect(await deniedAs('union_eyes_system', `INSERT INTO employers (id, organization_id, name, employer_type, status, created_at, updated_at) VALUES (gen_random_uuid(), '${org}', 'x', 'public', 'active', now(), now())`)).toBe(true)
    })

    it('shows a tenant only its own rows, and refuses a write into the other tenant', async () => {
      const seenFromUnrelated = await contexts.tenant(unrelatedId, async (tx) => {
        const [row] = (await tx.execute(sql`SELECT
            (SELECT count(*)::int FROM organization_members WHERE organization_id = ANY(${`{${nationalOrgIds.join(',')}}`}::uuid[])) AS foreign_members,
            (SELECT count(*)::int FROM grievances WHERE organization_id = ANY(${`{${nationalOrgIds.join(',')}}`}::uuid[])) AS foreign_cases,
            (SELECT count(*)::int FROM organization_members WHERE organization_id = ${unrelatedId}::uuid) AS own_members`)) as unknown as Array<Record<string, number>>
        return row
      })
      expect(seenFromUnrelated).toEqual({ foreign_members: 0, foreign_cases: 0, own_members: CI_PROFILE.unrelated.members })

      const seenFromBranch = await contexts.tenant(branchIds[0], async (tx) => {
        const [row] = (await tx.execute(sql`SELECT
            (SELECT count(*)::int FROM organization_members WHERE organization_id = ${unrelatedId}::uuid) AS foreign_members,
            (SELECT count(*)::int FROM organization_members WHERE organization_id = ${branchIds[1]}::uuid) AS sibling_members`)) as unknown as Array<Record<string, number>>
        return row
      })
      expect(seenFromBranch).toEqual({ foreign_members: 0, sibling_members: 0 })

      await expect(
        contexts.tenant(unrelatedId, (tx) =>
          tx.execute(sql`INSERT INTO organization_members (id, user_id, organization_id, role, status, is_primary, exempt_from_per_capita, name, email, created_at, updated_at)
                         VALUES (gen_random_uuid(), 'synthetic:intruder', ${branchIds[0]}::uuid, 'member', 'active', false, false, 'Intruder', 'intruder@synthetic.example', now(), now())`),
        ),
      ).rejects.toThrow()
      expect(await count(`SELECT count(*) AS n FROM organization_members WHERE user_id = 'synthetic:intruder'`)).toBe(0)
    })
  })

  describe('a re-run', () => {
    it('inserts nothing and leaves every count and the ledger unchanged', async () => {
      const before = await snapshot()
      const again = await provision(buildSyntheticDataset(dataset.seed, CI_PROFILE))
      expect(again.organizations.flatMap((o) => o.created)).toEqual([])
      expect(again.organizations.flatMap((o) => o.alreadyPresent).sort()).toEqual([...allOrgIds].sort())
      for (const row of again.rows) {
        expect(row.inserted).toEqual({ members: 0, cases: 0, employers: 0, bargainingGroups: 0, governanceTerms: 0 })
      }
      expect(await snapshot()).toEqual(before)
    })
  })

  describe('refusals', () => {
    it('refuses an organization at a planned slug that provisioning did not create, and writes nothing', async () => {
      const other = buildSyntheticDataset(`native-squat-${randomUUID().slice(0, 8)}`, CI_PROFILE)
      const squatted = other.tenants[1].organizations[0]
      const squatter = randomUUID()
      await admin.query(`INSERT INTO organizations (id, name, slug, organization_type, hierarchy_path, hierarchy_level, sectors, clc_affiliated, member_count, active_member_count, settings, features_enabled, status, created_at, updated_at, remittance_day)
         VALUES ($1,'A real organization',$2,'union','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),15)`, [squatter, squatted.slug])

      await expect(provision(other)).rejects.toMatchObject({ reason: 'not_a_synthetic_organization' })
      // The national tenant of that dataset was provisioned first; the unrelated tenant created nothing and the squatter is untouched.
      expect(await count(`SELECT count(*) AS n FROM organization_members WHERE organization_id = $1`, [squatter])).toBe(0)
      expect(await count(`SELECT count(*) AS n FROM pilot_fixture_rows WHERE organization_id = $1`, [squatter])).toBe(0)
      expect(await count(`SELECT count(*) AS n FROM public.audit_logs WHERE organization_id = $1 AND action = 'provisioning.synthetic_institution.denied'`, [squatter])).toBe(1)
    })

    it('refuses a provisioned branch whose external code has drifted (leading zeros stripped), and changes nothing', async () => {
      const branch = national.organizations.find((o) => o.role === 'branch')!
      const before = await snapshot()
      await admin.query(`UPDATE organizations SET charter_number = $1 WHERE id = $2`, [String(Number(branch.externalCode)), branch.id])
      try {
        const error = await provision(buildSyntheticDataset(dataset.seed, CI_PROFILE)).catch((e) => e)
        expect(error).toBeInstanceOf(ProvisioningRefusedError)
        expect(error).toMatchObject({ reason: 'drifted_from_plan', detail: { differences: ['externalCode'] } })
        expect(await snapshot()).toEqual(before)
      } finally {
        await admin.query(`UPDATE organizations SET charter_number = $1 WHERE id = $2`, [branch.externalCode, branch.id])
      }
    })

    it('fails closed when a planned case number is already held by another tenant, leaving that organization unseeded', async () => {
      const other = buildSyntheticDataset(`native-clash-${randomUUID().slice(0, 8)}`, CI_PROFILE)
      const clash = other.tenants[0].cases[0]
      await admin.query(`INSERT INTO grievances (id, organization_id, created_at, updated_at, has_legal_implications, is_arbitration_eligible, is_confidential, is_group_grievance, priority, status, grievance_number, title, type, description)
         VALUES (gen_random_uuid(), $1, now(), now(), false, false, false, false, 'medium', 'filed', $2, 'Held elsewhere', 'other', 'A case another tenant really holds')`, [unrelatedId, clash.number])

      await expect(provision(other)).rejects.toMatchObject({ reason: 'rows_not_visible' })
      expect(await count(`SELECT count(*) AS n FROM organization_members WHERE organization_id = $1`, [clash.organizationId])).toBe(0)
      expect(await count(`SELECT count(*) AS n FROM grievances WHERE organization_id = $1`, [clash.organizationId])).toBe(0)
      expect(await count(`SELECT count(*) AS n FROM grievances WHERE grievance_number = $1`, [clash.number])).toBe(1)
    })
  })
  describe('generic administrator hierarchy provisioning, real system-role persistence', () => {
    const genericPlan = (tag: string) => {
      const rootId = randomUUID()
      return buildProvisioningPlan([
        { id: rootId, name: 'Synthetic parent', slug: `generic-parent-${tag}`, organizationType: 'union', parentId: null, externalCode: `PAR-${tag}`, provinceTerritory: 'ON' },
        ...Array.from({ length: 22 }, (_, index) => ({ id: randomUUID(), name: `Synthetic branch ${index + 1}`, slug: `generic-${tag}-${index + 1}`, organizationType: 'local' as const, parentId: rootId, externalCode: `${tag}-${String(index + 1).padStart(3, '0')}`, provinceTerritory: index % 2 ? 'QC' : 'ON' })),
      ])
    }
    const applyGeneric = (plan: ReturnType<typeof genericPlan>, mode: 'preview' | 'apply' = 'apply') => contexts.platform(tx => executeProvisioningPlan(tx, plan, { userId: OPERATOR, organizationId: component.id }, mode))
    const present = (ids: string[]) => count('SELECT count(*) AS n FROM organizations WHERE id = ANY($1::uuid[])', [ids])

    it('previews without writes and preserves canonical codes and inactive hierarchy through retry', async () => {
      const plan = genericPlan(randomUUID().slice(0, 8))
      const ids = plan.organizations.map(row => row.id)
      expect((await applyGeneric(plan, 'preview')).toCreate).toHaveLength(23)
      expect(await present(ids)).toBe(0)
      expect((await applyGeneric(plan)).toCreate).toHaveLength(23)
      const persisted = await q('SELECT id::text, charter_number, parent_id::text, status, hierarchy_path, hierarchy_level FROM organizations WHERE id = ANY($1::uuid[])', [ids])
      for (const expected of plan.organizations) expect(persisted.find(row => row.id === expected.id)).toMatchObject({
        charter_number: expected.externalCode, parent_id: expected.parentId, status: 'inactive', hierarchy_path: expected.hierarchyPath, hierarchy_level: expected.hierarchyLevel,
      })
      expect((await applyGeneric(plan)).toCreate).toEqual([])
      expect(await present(ids)).toBe(23)
      expect(await count('SELECT count(*) AS n FROM organization_members WHERE organization_id = ANY($1::uuid[])', [ids])).toBe(0)
      expect(await count('SELECT count(*) AS n FROM ue_authority_mandates WHERE organization_id = ANY($1::uuid[])', [ids])).toBe(0)
      expect(await count("SELECT count(*) AS n FROM audit_logs WHERE organization_id = $1 AND action = 'organization.hierarchy.provision'", [component.id])).toBeGreaterThanOrEqual(2)
      const changed = buildProvisioningPlan(plan.organizations.map(({ hierarchyPath: _path, hierarchyLevel: _level, ...row }) => ({ ...row, name: row.parentId ? row.name : 'Changed name' })))
      await expect(applyGeneric(changed)).rejects.toThrow('outside this unchanged provisioning plan')
      expect(await present(ids)).toBe(23)
    })

    it('serializes concurrent overlapping plans without duplicate organizations', async () => {
      const plan = genericPlan(randomUUID().slice(0, 8))
      const result = await Promise.all([applyGeneric(plan), applyGeneric(plan)])
      expect(result.map(row => row.toCreate.length).sort((a, b) => a - b)).toEqual([0, 23])
      expect(await present(plan.organizations.map(row => row.id))).toBe(23)
    })

    it('rolls every organization back when its mandatory audit append fails', async () => {
      const plan = genericPlan(randomUUID().slice(0, 8))
      await admin.query(`CREATE FUNCTION public.generic_provisioning_audit_fault() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.action = 'organization.hierarchy.provision' THEN RAISE EXCEPTION 'synthetic provisioning audit fault'; END IF; RETURN NEW; END $$;
        CREATE TRIGGER generic_provisioning_audit_fault BEFORE INSERT ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.generic_provisioning_audit_fault()`)
      try {
        const failure: unknown = await applyGeneric(plan).then(() => null, error => error)
        expect(failure).toBeInstanceOf(Error)
        const messages: string[] = []
        let cause: unknown = failure
        for (let depth = 0; depth < 8 && cause instanceof Error; depth++) {
          messages.push(cause.message)
          cause = (cause as Error & { cause?: unknown }).cause
        }
        expect(messages.join('\n')).toContain('synthetic provisioning audit fault')
        expect(await present(plan.organizations.map(row => row.id))).toBe(0)
      } finally {
        await admin.query('DROP TRIGGER generic_provisioning_audit_fault ON public.audit_logs; DROP FUNCTION public.generic_provisioning_audit_fault()')
      }
    })
  })

})
