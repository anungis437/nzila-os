/**
 * Institution-neutral provisioning of a synthetic national structure, written through the canonical tables under their real roles.
 *
 * Authority is split the way the application splits it (and the way the pilot bootstrap does, without depending on it):
 *   - Platform phase, as the system role: find or create each organization of a tenant (affiliated parent, national component, branches;
 *     or the unrelated tenant) with its canonical hierarchy (parent_id, hierarchy_path, hierarchy_level), and mark it in the origin ledger
 *     (pilot_fixture_rows, resource_type 'organization', fixture_source SYNTHETIC_PROVISIONING_SOURCE). The system role cannot write a member,
 *     a case, an employer, a bargaining group or a committee, so nothing tenant-owned is a platform-role write.
 *   - Tenant phase, as the runtime role bound to each organization: members, cases, employers, bargaining groups and governance terms are
 *     inserted under the same row-level security as any tenant data, and every member and case is recorded in the ledger.
 *
 * Idempotent by semantic source identity: directory business IDs come from the server; other row IDs come from the seeded dataset (scripts/provisioning/synthetic-dataset.ts), inserts skip ids that
 * already exist, and a re-run inserts nothing. It fails closed: an organization at a synthetic slug that this provisioning did not create,
 * or one whose hierarchy or branch code has drifted from the plan, is refused (the refusal is audited and nothing is written), and a row
 * the plan names that cannot be seen in its organization after the insert (an id or case number held elsewhere) aborts the transaction.
 *
 * Contexts are injected, so the same code runs in the application (withSystemContext / withRLSContext) and in native tests or the
 * disposable-database CLI (real roles on an owned clone). Governance offices are provisioned vacant: holding an office is a governance act
 * that this module never performs.
 */
import {createHash} from 'node:crypto'
import { sql, type SQL } from 'drizzle-orm'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { sqlIn } from '@/lib/db/sql-in'
import {
  SYNTHETIC_PROVISIONING_SOURCE,
  type SyntheticDataset,
  type SyntheticOrganization,
  type SyntheticTenant,
} from './synthetic-dataset'

export interface ProvisioningContexts {
  /** One transaction as the platform system role. */
  platform<T>(work: (tx: RLSTx) => Promise<T>): Promise<T>
  /** One transaction as the runtime role, bound to the organization for the operator. */
  tenant<T>(organizationId: string, work: (tx: RLSTx) => Promise<T>): Promise<T>
}

export interface ProvisioningOptions {
  operatorUserId: string
  runtimeMode: string
  /** Rows per INSERT statement. */
  batchSize?: number
}

export type OrganizationRefusalReason = 'not_a_synthetic_organization' | 'drifted_from_plan' | 'parent_missing'

export class ProvisioningRefusedError extends Error {
  constructor(readonly reason: OrganizationRefusalReason | 'rows_not_visible', readonly detail: Record<string, unknown>) {
    super(`Synthetic provisioning refused: ${reason}`)
    this.name = 'ProvisioningRefusedError'
  }
}

export interface OrganizationPhaseResult {
  tenant: SyntheticTenant['key']
  created: string[]
  alreadyPresent: string[]
}

export interface TenantRowsResult {
  organizationId: string
  inserted: { members: number; cases: number; employers: number; bargainingGroups: number; governanceTerms: number }
  expected: { members: number; cases: number; employers: number; bargainingGroups: number; governanceTerms: number }
  memberIdentity: {semanticSha256:string;physicalSha256:string;rows:Array<{sourceMemberId:string;directoryId:string;userId:string}>}
}

const rowsOf = <T,>(result: unknown): T[] => (Array.isArray(result) ? (result as T[]) : ((result as { rows?: T[] })?.rows ?? []))
const exec = async <T,>(tx: RLSTx, statement: SQL): Promise<T[]> => rowsOf<T>(await tx.execute(statement))
const json = (value: unknown) => sql`${JSON.stringify(value)}::jsonb`
const textArray = (values: readonly string[]) => sql`${`{${values.map((v) => `"${v.replace(/["\\]/g, '\\$&')}"`).join(',')}}`}::text[]`

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

async function lock(tx: RLSTx, key: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`)
}

// ── Platform phase ───────────────────────────────────────────────────────────

interface ExistingOrganization {
  id: string
  slug: string
  parent_id: string | null
  charter_number: string | null
  organization_type: string
  hierarchy_level: number
  marked: boolean
}

function drift(org: SyntheticOrganization, row: ExistingOrganization): string[] {
  const differences: string[] = []
  if (row.id !== org.id || row.slug !== org.slug) differences.push('identity')
  if ((row.parent_id ?? null) !== org.parentId) differences.push('parent')
  if ((row.charter_number ?? null) !== org.externalCode) differences.push('externalCode')
  if (row.organization_type !== org.organizationType) differences.push('organizationType')
  if (Number(row.hierarchy_level) !== org.hierarchyLevel) differences.push('hierarchyLevel')
  return differences
}

/**
 * Creates (or finds, unchanged) every organization of one tenant in a single system-role transaction: all of them or none. A refusal
 * writes only its audit record.
 */
export async function provisionTenantOrganizations(
  ctx: ProvisioningContexts,
  dataset: SyntheticDataset,
  tenant: SyntheticTenant,
  options: ProvisioningOptions,
): Promise<OrganizationPhaseResult> {
  const refusal = await ctx.platform(async (tx) => {
    const ordered = [...tenant.organizations].sort((a, b) => a.order - b.order)
    for (const org of ordered) await lock(tx, `synthetic-provisioning-org:${org.slug}`)
    const existing = await exec<ExistingOrganization>(
      tx,
      sql`SELECT o.id::text AS id, o.slug, o.parent_id::text AS parent_id, o.charter_number, o.organization_type::text AS organization_type,
                 o.hierarchy_level,
                 EXISTS (SELECT 1 FROM pilot_fixture_rows f WHERE f.organization_id = o.id AND f.resource_type = 'organization'
                          AND f.resource_id = o.id AND f.fixture_source = ${SYNTHETIC_PROVISIONING_SOURCE}) AS marked
            FROM organizations o
           WHERE ${sqlIn(sql`o.slug`, ordered.map((o) => o.slug))} OR ${sqlIn(sql`o.id`, ordered.map((o) => o.id))}`,
    )
    const bySlug = new Map(existing.map((row) => [row.slug, row]))
    const byId = new Map(existing.map((row) => [row.id, row]))

    for (const org of ordered) {
      const row = bySlug.get(org.slug) ?? byId.get(org.id)
      if (!row) {
        // A parent outside this tenant's plan must already exist and be ours.
        if (org.parentId && !ordered.some((o) => o.id === org.parentId)) {
          return { reason: 'parent_missing' as const, organizationId: null, detail: { slug: org.slug } }
        }
        continue
      }
      if (!row.marked || row.id !== org.id) {
        return { reason: 'not_a_synthetic_organization' as const, organizationId: row.id, detail: { slug: org.slug } }
      }
      const differences = drift(org, row)
      if (differences.length) return { reason: 'drifted_from_plan' as const, organizationId: row.id, detail: { slug: org.slug, differences } }
    }

    const created: string[] = []
    const alreadyPresent: string[] = []
    for (const org of ordered) {
      if (bySlug.has(org.slug)) {
        alreadyPresent.push(org.id)
        continue
      }
      await tx.execute(sql`
        INSERT INTO organizations (id, name, slug, display_name, organization_type, parent_id, hierarchy_path, hierarchy_level,
          province_territory, sectors, clc_affiliated, charter_number, member_count, active_member_count, settings, features_enabled,
          status, created_at, updated_at, created_by, remittance_day)
        VALUES (${org.id}::uuid, ${org.name}, ${org.slug}, ${org.name}, ${org.organizationType}, ${org.parentId}::uuid,
          ${textArray(org.hierarchyPath)}, ${org.hierarchyLevel}, ${org.provinceTerritory}, '{}', false, ${org.externalCode}, 0, 0,
          ${json({ synthetic: true, provisioningSource: SYNTHETIC_PROVISIONING_SOURCE, datasetTag: dataset.tag, role: org.role, language: org.language, externalBranchCode: org.externalCode })},
          '{}', 'active', now(), now(), ${options.operatorUserId}, 15)`)
      await tx.execute(sql`
        INSERT INTO pilot_fixture_rows (organization_id, fixture_source, resource_type, resource_id, seeded_by)
        VALUES (${org.id}::uuid, ${SYNTHETIC_PROVISIONING_SOURCE}, 'organization', ${org.id}::uuid, ${options.operatorUserId})`)
      await persistAtomicAudit(tx, {
        organizationId: org.id,
        userId: options.operatorUserId,
        action: 'provisioning.synthetic_institution.organization_created',
        resourceType: 'organizations',
        resourceId: org.id,
        details: { slug: org.slug, role: org.role, externalCode: org.externalCode, datasetTag: dataset.tag, profile: dataset.profile.name, runtimeMode: options.runtimeMode },
      })
      created.push(org.id)
    }
    return { reason: null, created, alreadyPresent }
  })

  if (refusal.reason !== null) {
    if (refusal.organizationId) {
      const organizationId = refusal.organizationId
      await ctx.platform((tx) =>
        persistAtomicAudit(
          tx,
          {
            organizationId,
            userId: options.operatorUserId,
            action: 'provisioning.synthetic_institution.denied',
            resourceType: 'organizations',
            resourceId: organizationId,
            details: { reason: refusal.reason, ...refusal.detail, datasetTag: dataset.tag, runtimeMode: options.runtimeMode },
          },
          'failure',
        ),
      )
    }
    throw new ProvisioningRefusedError(refusal.reason, refusal.detail)
  }
  return { tenant: tenant.key, created: refusal.created, alreadyPresent: refusal.alreadyPresent }
}

// ── Tenant phase ─────────────────────────────────────────────────────────────

async function insertReturningIds(tx: RLSTx, statement: SQL): Promise<string[]> {
  return (await exec<{ id: string }>(tx, statement)).map((row) => String(row.id))
}

/** Independent readback binds actual directory IDs to the controlled semantic source plan.
 * Historical fixture rows retain exact prior-ID + original ledger compatibility. */
export function reconcileProvisionedMemberRows(
 planned:readonly {id:string;userId:string;membershipNumber:string}[],
 actual:readonly {id:string;user_id:string;membership_number:string|null;metadata:Record<string,unknown>|null;owned_origin:boolean}[],datasetTag:string){
 const rows=planned.map(member=>{
  const matches=actual.filter(row=>row.user_id===member.userId),row=matches[0]
  if(matches.length!==1||!row||row.owned_origin!==true||row.membership_number!==member.membershipNumber||row.metadata?.synthetic!==true
   ||row.metadata.provisioningSource!==SYNTHETIC_PROVISIONING_SOURCE
   ||!((row.metadata.syntheticMemberId===member.id&&row.metadata.datasetTag===datasetTag)
     ||(row.metadata.syntheticMemberId==null&&row.metadata.datasetTag==null&&row.id===member.id)))
   throw new ProvisioningRefusedError('rows_not_visible',{kind:'member_source_readback',sourceMemberId:member.id})
  return{sourceMemberId:member.id,directoryId:row.id,userId:row.user_id}
 }).sort((a,b)=>a.sourceMemberId.localeCompare(b.sourceMemberId))
 if(new Set(rows.map(row=>row.directoryId)).size!==rows.length)throw new ProvisioningRefusedError('rows_not_visible',{kind:'duplicate_member_directory_id'})
 const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
 return{semanticSha256:hash(rows.map(({sourceMemberId,userId})=>({sourceMemberId,userId}))),physicalSha256:hash(rows),rows}
}

async function countVisible(tx: RLSTx, table: 'organization_members' | 'grievances' | 'employers' | 'bargaining_units' | 'committees', organizationId: string, ids: string[]) {
  if (!ids.length) return 0
  const [row] = await exec<{ n: number }>(
    tx,
    sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)} WHERE organization_id = ${organizationId}::uuid AND ${sqlIn(sql`id`, ids)}`,
  )
  return Number(row?.n ?? 0)
}

/** Seeds every tenant-owned row the plan assigns to one organization, as the runtime role bound to it, in one transaction. */
export async function provisionOrganizationRows(
  ctx: ProvisioningContexts,
  dataset: SyntheticDataset,
  tenant: SyntheticTenant,
  organizationId: string,
  options: ProvisioningOptions,
): Promise<TenantRowsResult> {
  const batch = options.batchSize ?? 500
  const members = tenant.members.filter((m) => m.organizationId === organizationId)
  const cases = tenant.cases.filter((c) => c.organizationId === organizationId)
  const employers = tenant.employers.filter((e) => e.organizationId === organizationId)
  const groups = tenant.bargainingGroups.filter((g) => g.organizationId === organizationId)
  const terms = tenant.governanceTerms.filter((t) => t.organizationId === organizationId)
  const memberById = new Map(tenant.members.map((m) => [m.id, m]))
  const groupCode = new Map(tenant.bargainingGroups.map((g) => [g.id, g.code]))
  const expected = { members: members.length, cases: cases.length, employers: employers.length, bargainingGroups: groups.length, governanceTerms: terms.length }

  return ctx.tenant(organizationId, async (tx) => {
    await lock(tx, `synthetic-provisioning-rows:${organizationId}`)
    const inserted = { members: 0, cases: 0, employers: 0, bargainingGroups: 0, governanceTerms: 0 }
    const ledger: Array<{ type: 'organization_member' | 'grievance'; id: string }> = []

    for (const part of chunks(employers, batch)) {
      inserted.employers += (await insertReturningIds(tx, sql`
        INSERT INTO employers (id, organization_id, name, employer_type, status, custom_fields, created_at, updated_at)
        VALUES ${sql.join(part.map((e) => sql`(${e.id}::uuid, ${organizationId}::uuid, ${e.name}, ${e.employerType}, 'active',
          ${json({ synthetic: true, provisioningSource: SYNTHETIC_PROVISIONING_SOURCE })}, now(), now())`), sql`, `)}
        ON CONFLICT DO NOTHING RETURNING id`)).length
    }
    for (const part of chunks(groups, batch)) {
      inserted.bargainingGroups += (await insertReturningIds(tx, sql`
        INSERT INTO bargaining_units (id, organization_id, employer_id, name, unit_number, unit_type, status, member_count, custom_fields, created_at, updated_at)
        VALUES ${sql.join(part.map((g) => sql`(${g.id}::uuid, ${organizationId}::uuid, ${g.employerId}::uuid, ${g.name}, ${g.code}, ${g.unitType}, 'active',
          ${g.memberCount}, ${json({ synthetic: true, provisioningSource: SYNTHETIC_PROVISIONING_SOURCE, scope: 'national' })}, now(), now())`), sql`, `)}
        ON CONFLICT DO NOTHING RETURNING id`)).length
    }
    for (const part of chunks(terms, batch)) {
      inserted.governanceTerms += (await insertReturningIds(tx, sql`
        INSERT INTO committees (id, organization_id, name, committee_type, status, is_organization_wide, mandate, requires_election,
          requires_appointment, term_length, max_members, current_member_count, custom_fields, created_at, updated_at)
        VALUES ${sql.join(part.map((t) => sql`(${t.id}::uuid, ${organizationId}::uuid, ${t.name}, 'executive', ${t.status}, true,
          ${'Synthetic executive governance term. Offices are defined and vacant; holders are appointed or elected by governance, not provisioning.'},
          true, false, ${t.termLengthMonths}, ${t.offices.reduce((n, o) => n + o.seats, 0)}, 0,
          ${json({ synthetic: true, provisioningSource: SYNTHETIC_PROVISIONING_SOURCE, governanceTerm: { number: t.number, startsOn: t.startsOn, endsOn: t.endsOn }, offices: t.offices })},
          now(), now())`), sql`, `)}
        ON CONFLICT DO NOTHING RETURNING id`)).length
    }
    for (const part of chunks(members, batch)) {
      const ids = await insertReturningIds(tx, sql`
        INSERT INTO organization_members (id, user_id, organization_id, role, status, membership_number, is_primary, exempt_from_per_capita,
          name, email, metadata, joined_at, created_at, updated_at)
        VALUES ${sql.join(part.map((m) => sql`(${m.id}::uuid, ${m.userId}, ${organizationId}::uuid, ${m.role}, 'active', ${m.membershipNumber}, true, false,
          ${m.name}, ${m.email}, ${json({ synthetic: true, provisioningSource: SYNTHETIC_PROVISIONING_SOURCE, datasetTag:dataset.tag,syntheticMemberId:m.id,preferredLanguage: m.language, bargainingGroupCode: groupCode.get(m.bargainingGroupId) })},
          now(), now(), now())`), sql`, `)}
        ON CONFLICT DO NOTHING RETURNING id`)
      inserted.members += ids.length
      ledger.push(...ids.map((id) => ({ type: 'organization_member' as const, id })))
    }
    for (const part of chunks(cases, batch)) {
      const ids = await insertReturningIds(tx, sql`
        INSERT INTO grievances (id, organization_id, grievance_number, type, status, priority, title, description, grievant_name, grievant_email,
          filed_date, is_group_grievance, is_arbitration_eligible, has_legal_implications, is_confidential, source_system, created_at, updated_at)
        VALUES ${sql.join(part.map((c) => {
          const grievant = memberById.get(c.grievantMemberId)
          return sql`(${c.id}::uuid, ${organizationId}::uuid, ${c.number}, ${c.type}, ${c.status}, ${c.priority}, ${c.title}, ${c.description},
            ${grievant?.name ?? null}, ${grievant?.email ?? null}, ${`${c.filedOn}T12:00:00Z`}::timestamptz, false, false, false, false,
            ${SYNTHETIC_PROVISIONING_SOURCE}, now(), now())`
        }), sql`, `)}
        ON CONFLICT DO NOTHING RETURNING id`)
      inserted.cases += ids.length
      ledger.push(...ids.map((id) => ({ type: 'grievance' as const, id })))
    }
    for (const part of chunks(ledger, batch)) {
      await tx.execute(sql`
        INSERT INTO pilot_fixture_rows (organization_id, fixture_source, resource_type, resource_id, seeded_by)
        VALUES ${sql.join(part.map((row) => sql`(${organizationId}::uuid, ${SYNTHETIC_PROVISIONING_SOURCE}, ${row.type}, ${row.id}::uuid, ${options.operatorUserId})`), sql`, `)}`)
    }

    const actualMembers=members.length?await exec<{id:string;user_id:string;membership_number:string|null;metadata:Record<string,unknown>|null;owned_origin:boolean}>(tx,sql`
      SELECT m.id::text,m.user_id,m.membership_number,m.metadata,EXISTS(SELECT FROM pilot_fixture_rows f
       WHERE f.organization_id=m.organization_id AND f.resource_type='organization_member' AND f.resource_id=m.id
        AND f.fixture_source=${SYNTHETIC_PROVISIONING_SOURCE}) AS owned_origin
       FROM organization_members m WHERE m.organization_id=${organizationId}::uuid AND m.user_id=ANY(${textArray(members.map(m=>m.userId))})`):[]
    const memberIdentity=reconcileProvisionedMemberRows(members,actualMembers,dataset.tag)

    // Fail closed: every planned row must now be visible in this organization. A skipped insert whose id or case number is held
    // elsewhere (another tenant, or a row this provisioning did not create) would otherwise pass silently as "already present".
    const visible = {
      members: memberIdentity.rows.length,
      cases: await countVisible(tx, 'grievances', organizationId, cases.map((c) => c.id)),
      employers: await countVisible(tx, 'employers', organizationId, employers.map((e) => e.id)),
      bargainingGroups: await countVisible(tx, 'bargaining_units', organizationId, groups.map((g) => g.id)),
      governanceTerms: await countVisible(tx, 'committees', organizationId, terms.map((t) => t.id)),
    }
    const missing = Object.entries(expected).filter(([key, n]) => visible[key as keyof typeof visible] !== n)
    if (missing.length) {
      throw new ProvisioningRefusedError('rows_not_visible', { organizationId, missing: Object.fromEntries(missing.map(([k, n]) => [k, { expected: n, visible: visible[k as keyof typeof visible] }])) })
    }

    await persistAtomicAudit(tx, {
      organizationId,
      userId: options.operatorUserId,
      action: 'provisioning.synthetic_institution.rows_seeded',
      resourceType: 'organizations',
      resourceId: organizationId,
      details: { datasetTag: dataset.tag, profile: dataset.profile.name, tenant: tenant.key, inserted, expected, runtimeMode: options.runtimeMode,
        memberSemanticSha256:memberIdentity.semanticSha256,memberPhysicalSha256:memberIdentity.physicalSha256 },
    })
    return { organizationId, inserted, expected,memberIdentity }
  })
}

export interface ProvisioningReport {
  datasetTag: string
  profile: string
  organizations: OrganizationPhaseResult[]
  rows: TenantRowsResult[]
}

/**
 * Provisions the whole dataset: both tenants' organizations (platform phase), then each organization's rows (tenant phase).
 * `beforeTenantPhase` runs between the two with every organization id; the operator must hold an active membership in each organization
 * before its tenant phase, exactly as for any other tenant write (the binding refuses otherwise).
 */
export async function provisionSyntheticInstitution(
  ctx: ProvisioningContexts,
  dataset: SyntheticDataset,
  options: ProvisioningOptions & { beforeTenantPhase?: (organizationIds: string[]) => Promise<void> },
): Promise<ProvisioningReport> {
  const organizations: OrganizationPhaseResult[] = []
  for (const tenant of dataset.tenants) organizations.push(await provisionTenantOrganizations(ctx, dataset, tenant, options))
  const all = dataset.tenants.flatMap((t) => [...t.organizations].sort((a, b) => a.order - b.order).map((o) => o.id))
  await options.beforeTenantPhase?.(all)
  const rows: TenantRowsResult[] = []
  for (const tenant of dataset.tenants) {
    for (const org of [...tenant.organizations].sort((a, b) => a.order - b.order)) {
      rows.push(await provisionOrganizationRows(ctx, dataset, tenant, org.id, options))
    }
  }
  return { datasetTag: dataset.tag, profile: dataset.profile.name, organizations, rows }
}
