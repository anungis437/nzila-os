/** Synthetic primary-claim workload fixture, inside an existing owned native clone only.
 * The older national provisioner writes grievances. These are distinct synthetic claims,
 * with their own identities and evidence digest, never an ungoverned conversion or mirror.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import type pg from 'pg'
import { assertDisposableTarget } from '../provisioning/disposable-target'
import { summarizeDataset, type SyntheticDataset } from '../provisioning/synthetic-dataset'

export const PRIMARY_CASE_MODEL = 'primary_claim' as const
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function fixtureUuid(key: string) {
  const bytes = createHash('sha256').update(key).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 15) | 80
  bytes[8] = (bytes[8] & 63) | 128
  const value = bytes.toString('hex')
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`
}

export function planEnterprisePrimaryClaims(dataset: SyntheticDataset) {
  const cases = dataset.tenants.flatMap((tenant) => {
    const members = new Map(tenant.members.map((member) => [member.id, member]))
    return tenant.cases.map((item) => {
      const member = members.get(item.grievantMemberId)
      assert.ok(
        member && member.organizationId === item.organizationId,
        'PRIMARY_FIXTURE_MEMBER_PARENT',
      )
      return {
        id: fixtureUuid(`enterprise-primary-row:${item.id}`),
        claimId: fixtureUuid(`enterprise-primary-public:${item.id}`),
        organizationId: item.organizationId,
        memberId: member.userId,
        claimNumber: `PRIMARY-${item.number}`,
        claimType:
          item.type === 'safety'
            ? 'workplace_safety'
            : item.type === 'discipline'
              ? 'grievance_discipline'
              : 'other',
        status:
          item.status === 'settled'
            ? 'resolved'
            : item.status === 'investigating'
              ? 'investigation'
              : item.status === 'acknowledged'
                ? 'under_review'
                : 'submitted',
        priority: item.priority === 'urgent' ? 'critical' : item.priority,
        description: item.description,
        filedOn: item.filedOn,
        language: item.language,
        tenant: tenant.key,
        datasetRecordId: item.id,
      }
    })
  })
  const byOrganization = Object.fromEntries(
    dataset.tenants.flatMap((tenant) =>
      tenant.organizations.map((org) => [
        org.id,
        cases.filter((item) => item.organizationId === org.id).length,
      ]),
    ),
  )
  const source = summarizeDataset(dataset)
  const evidence = {
    caseModel: PRIMARY_CASE_MODEL,
    datasetTag: dataset.tag,
    sourceDatasetDigest: source.digest,
    profile: dataset.profile.name,
    nationalClaims: cases.filter((item) => item.tenant === 'national').length,
    unrelatedClaims: cases.filter((item) => item.tenant === 'unrelated').length,
    byOrganization,
    claimsDigest: digest(cases),
  }
  assert.equal(new Set(cases.map((item) => item.claimId)).size, cases.length)
  const oldIds = new Set(dataset.tenants.flatMap((tenant) => tenant.cases.map((item) => item.id)))
  assert.ok(
    cases.every((item) => !oldIds.has(item.claimId)),
    'NO_AMBIGUOUS_PARENT_ID',
  )
  return { cases, evidence, digest: digest(evidence) }
}

/** Same fixture-only operator insertion used by seedAuthenticatedCaseworkFixtures; no database creation, migration, or role relaxation. */
export async function seedEnterprisePrimaryClaims(
  seed: pg.Client,
  input: { dataset: SyntheticDataset; ownedCloneUrl: string; confirmDatabase: string },
) {
  const target = assertDisposableTarget(input.ownedCloneUrl, {
    confirmDatabase: input.confirmDatabase,
  })
  const actual = (
    await seed.query<{ database: string; host: string }>(
      'SELECT current_database() AS database, inet_server_addr()::text AS host',
    )
  ).rows[0]
  assert.equal(actual.database, target.database, 'CONNECTED_FIXTURE_DATABASE_MISMATCH')
  assert.equal(
    (seed as pg.Client & { host: string }).host,
    new URL(input.ownedCloneUrl).hostname,
    'CONNECTED_FIXTURE_SERVER_MISMATCH',
  )
  assert.equal(
    (seed as pg.Client & { port: number }).port,
    Number(new URL(input.ownedCloneUrl).port || 5432),
    'CONNECTED_FIXTURE_PORT_MISMATCH',
  )
  const plan = planEnterprisePrimaryClaims(input.dataset)
  await seed.query('BEGIN')
  try {
    for (let offset = 0; offset < plan.cases.length; offset += 250) {
      const batch = plan.cases.slice(offset, offset + 250)
      await seed.query(
        `INSERT INTO public.claims
        (id,claim_id,organization_id,member_id,claim_number,claim_type,status,priority,description,filed_date,is_anonymous,metadata,created_at,updated_at)
        SELECT x.id,x.claim_id,x.organization_id,x.member_id,x.claim_number,x.claim_type,x.status,x.priority,x.description,x.filed_date,false,x.metadata,now(),now()
        FROM jsonb_populate_recordset(NULL::public.claims,$1::jsonb) AS x`,
        [
          JSON.stringify(
            batch.map((item) => ({
              id: item.id,
              claim_id: item.claimId,
              organization_id: item.organizationId,
              member_id: item.memberId,
              claim_number: item.claimNumber,
              claim_type: item.claimType,
              status: item.status,
              priority: item.priority,
              description: item.description,
              filed_date: `${item.filedOn}T12:00:00Z`,
              metadata: {
                synthetic: true,
                fixtureCaseModel: PRIMARY_CASE_MODEL,
                datasetTag: input.dataset.tag,
                datasetRecordId: item.datasetRecordId,
                preferredLanguage: item.language,
              },
            })),
          ),
        ],
      )
    }
    const receipt = await observeEnterpriseParentCounts(seed, input.dataset)
    assert.deepEqual(
      receipt.primaryClaimsByOrganization,
      plan.evidence.byOrganization,
      'PRIMARY_CLAIM_DISTRIBUTION_MISMATCH',
    )
    assert.equal(receipt.primaryClaims, plan.cases.length, 'PRIMARY_CLAIM_COUNT_MISMATCH')
    const observed = (
      await seed.query<{ id: string }>(
        `SELECT claim_id::text AS id FROM public.claims WHERE metadata->>'fixtureCaseModel'=$1 AND metadata->>'datasetTag'=$2 ORDER BY claim_id`,
        [PRIMARY_CASE_MODEL, input.dataset.tag],
      )
    ).rows.map((row) => row.id)
    assert.deepEqual(
      observed,
      plan.cases.map((item) => item.claimId).sort(),
      'PRIMARY_CLAIM_IDENTITY_MISMATCH',
    )
    await seed.query('COMMIT')
    return { ...plan.evidence, planDigest: plan.digest, observed: receipt }
  } catch (error) {
    await seed.query('ROLLBACK')
    throw error
  }
}

/** Positive base-case module eligibility for the workload tenant is fixture data (as in the browser and
 * health-safety acceptance fixtures), not a bypass: the unrelated tenant stays unentitled and an existing
 * revoked or inactive entitlement is never reactivated. */
export async function seedEnterpriseCaseModuleEligibility(
  seed: Pick<pg.Client, 'query'>,
  dataset: SyntheticDataset,
) {
  const organizationIds = dataset.tenants[0].organizations.map((organization) => organization.id)
  const granted = await seed.query<{ organizationId: string }>(
    `INSERT INTO public.org_entitlements(id,organization_id,feature_key,status,granted_by,metadata)
     SELECT gen_random_uuid(),o,'grievance_case_suite','active','owned-enterprise-load-fixture',$2::jsonb
     FROM unnest($1::uuid[]) AS o
     ON CONFLICT(organization_id,feature_key) DO NOTHING
     RETURNING organization_id::text AS "organizationId"`,
    [organizationIds, JSON.stringify({ synthetic: true, datasetTag: dataset.tag })],
  )
  return { organizations: organizationIds.length, granted: granted.rows.length }
}

/** Parent kinds are separate totals. Neither sum nor a renamed grievance count can qualify the primary-case target. */
export async function observeEnterpriseParentCounts(seed: pg.Client, dataset: SyntheticDataset) {
  const ids = dataset.tenants.flatMap((tenant) => tenant.organizations.map((org) => org.id))
  const counts = (
    await seed.query<{
      organizationId: string
      claims: number
      grievances: number
      allClaims: number
      allGrievances: number
    }>(
      `
    SELECT o.id::text AS "organizationId",
      (SELECT count(*)::int FROM public.claims c WHERE c.organization_id=o.id AND c.metadata->>'fixtureCaseModel'=$2 AND c.metadata->>'datasetTag'=$3) AS claims,
      (SELECT count(*)::int FROM public.grievances g WHERE g.organization_id=o.id AND g.id=ANY($4::uuid[])) AS grievances,
      (SELECT count(*)::int FROM public.claims c WHERE c.organization_id=o.id) AS "allClaims",
      (SELECT count(*)::int FROM public.grievances g WHERE g.organization_id=o.id) AS "allGrievances"
    FROM public.organizations o WHERE o.id=ANY($1::uuid[]) ORDER BY o.id`,
      [
        ids,
        PRIMARY_CASE_MODEL,
        dataset.tag,
        dataset.tenants.flatMap((tenant) => tenant.cases.map((item) => item.id)),
      ],
    )
  ).rows
  assert.equal(counts.length, ids.length, 'NATIONAL_ORGANIZATION_FIXTURE_MISSING')
  const byOrganization = Object.fromEntries(
    counts.map((row) => [row.organizationId, Number(row.claims)]),
  )
  return {
    caseModel: PRIMARY_CASE_MODEL,
    primaryClaims: counts.reduce((sum, row) => sum + Number(row.claims), 0),
    legacyGrievances: counts.reduce((sum, row) => sum + Number(row.grievances), 0),
    allPrimaryClaims: counts.reduce((sum, row) => sum + Number(row.allClaims), 0),
    allFormalGrievances: counts.reduce((sum, row) => sum + Number(row.allGrievances), 0),
    primaryClaimsByOrganization: byOrganization,
    legacyGrievancesByOrganization: Object.fromEntries(
      counts.map((row) => [row.organizationId, Number(row.grievances)]),
    ),
  }
}
