/** Distinct canonical users for the enterprise extension. No copied sessions, impersonation, auth bypass or live-account password changes. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import type pg from 'pg'
import type { SyntheticDataset } from '../provisioning/synthetic-dataset'
import { assertDisposableTarget } from '../provisioning/disposable-target'
import { planEnterprisePrimaryClaims } from './enterprise-primary-fixture'
import {
  enterprisePrincipalRequirements,
  type EnterpriseLoadPerson,
} from './enterprise-authenticated-load'

export const ENTERPRISE_GOVERNANCE_ROLES = [
  'president',
  'vice_president',
  'secretary_treasurer',
  'chief_steward',
] as const
export interface EnterpriseGovernancePerson {
  userId: string
  email: string
  organizationId: string
  role: (typeof ENTERPRISE_GOVERNANCE_ROLES)[number]
}

function roundRobin<T>(groups: T[][]): T[] {
  const result: T[] = []
  for (let offset = 0; groups.some((group) => offset < group.length); offset++)
    for (const group of groups) if (offset < group.length) result.push(group[offset])
  return result
}

export function planEnterprisePrincipals(dataset: SyntheticDataset, concurrency: number) {
  const claims = planEnterprisePrimaryClaims(dataset).cases
  const national = dataset.tenants[0],
    unrelated = dataset.tenants[1]
  const foreign = claims.find((item) => item.tenant === 'unrelated')
  assert.ok(foreign && unrelated.organizations.length)
  const requirements = enterprisePrincipalRequirements(concurrency)
  const branches = national.organizations.filter((item) => item.role === 'branch')
  const byBranch = roundRobin(
    branches.map((branch) => claims.filter((item) => item.organizationId === branch.id)),
  )
  const members = new Map(national.members.map((member) => [member.userId, member]))
  // A principal may legitimately see every case in which they are the represented member.
  const ownClaims = new Map<string, string[]>()
  for (const item of claims) ownClaims.set(item.memberId, [...(ownClaims.get(item.memberId) ?? []), item.claimId])
  // A steward represents someone else: never the member of the case they are assigned, and holding no case of their own.
  const representatives = new Map<string, typeof national.members>()
  for (const member of national.members)
    if (!ownClaims.has(member.userId))
      representatives.set(member.organizationId, [...(representatives.get(member.organizationId) ?? []), member])
  const used = new Set<string>(),
    people: EnterpriseLoadPerson[] = []
  for (const persona of ['member', 'steward', 'branch_admin'] as const) {
    for (const item of byBranch) {
      if (people.filter((person) => person.persona === persona).length >= requirements[persona])
        break
      const member = members.get(item.memberId)
      if (!member || used.has(member.userId)) continue
      const actor =
        persona === 'steward'
          ? (representatives.get(item.organizationId) ?? []).find((candidate) => !used.has(candidate.userId))
          : member
      if (!actor) continue
      used.add(member.userId)
      used.add(actor.userId)
      const visible = (ownClaims.get(actor.userId) ?? []).filter((claimId) => claimId !== item.claimId)
      people.push({
        userId: actor.userId,
        email: actor.email,
        organizationId: item.organizationId,
        persona,
        caseId: item.claimId,
        representedMemberUserId: item.memberId,
        foreignCaseId: foreign.claimId,
        allowedDirectoryOrganizationIds: [],
        ...(visible.length ? { allowedCaseIds: visible } : {}),
      })
    }
  }
  for (let i = 0; i < requirements.national_staff; i++) {
    const userId = `enterprise-national-${dataset.tag}-${i}`
    people.push({
      userId,
      email: `${userId}@synthetic.example`,
      organizationId: national.governingOrganizationId,
      persona: 'national_staff',
      caseId: byBranch[0].claimId,
      representedMemberUserId: byBranch[0].memberId,
      foreignCaseId: foreign.claimId,
      // This title does not create direct membership in each child: only filtered directory entries may be visible.
      allowedDirectoryOrganizationIds: branches.map((branch) => branch.id),
    })
  }
  assert.equal(people.length, concurrency, 'INSUFFICIENT_NATIONAL_DISTINCT_CASE_MEMBERS')
  assert.equal(new Set(people.map((person) => person.userId)).size, concurrency)
  const leaders: EnterpriseGovernancePerson[] = branches.flatMap((branch, index) =>
    ENTERPRISE_GOVERNANCE_ROLES.map((role) => {
      const userId = `enterprise-governance-${dataset.tag}-${index}-${role}`
      return { userId, email: `${userId}@synthetic.example`, organizationId: branch.id, role }
    }),
  )
  return {
    people,
    leaders,
    requirements,
    digest: createHash('sha256').update(JSON.stringify({ people, leaders })).digest('hex'),
  }
}

/** Fixture-only account creation in the already owned native clone. Duplicate users are refused, never reset or promoted in place. */
export async function seedEnterprisePrincipals(
  seed: pg.Client,
  input: {
    dataset: SyntheticDataset
    concurrency: number
    passwordHash: string
    encryptedMfaSecret: string
    ownedCloneUrl: string
    confirmDatabase: string
  },
) {
  assertDisposableTarget(input.ownedCloneUrl, { confirmDatabase: input.confirmDatabase })
  const connection = (
    await seed.query<{ database: string; host: string }>(
      'SELECT current_database() AS database, inet_server_addr()::text AS host',
    )
  ).rows[0]
  assert.equal(connection.database, input.confirmDatabase, 'CONNECTED_FIXTURE_DATABASE_MISMATCH')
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
  assert.ok(
    input.passwordHash.length >= 20 && input.encryptedMfaSecret.length >= 20,
    'CANONICAL_CREDENTIAL_FIXTURE_REQUIRED',
  )
  const plan = planEnterprisePrincipals(input.dataset, input.concurrency)
  await seed.query('BEGIN')
  try {
    for (const person of [...plan.people, ...plan.leaders]) {
      await seed.query(
        `INSERT INTO user_management.users(user_id,email,password_hash,is_active,lifecycle_state) VALUES($1,$2,$3,true,'active')`,
        [person.userId, person.email, input.passwordHash],
      )
      const role =
        'role' in person
          ? person.role
          : person.persona === 'national_staff'
            ? 'officer'
            : person.persona === 'branch_admin'
              ? 'admin'
              : person.persona
      await seed.query(
        `INSERT INTO user_management.organization_users(user_id,organization_id,role,is_primary,is_active,joined_at) VALUES($1,$2,$3,true,true,now())`,
        [person.userId, person.organizationId, role],
      )
      await seed.query(
        `INSERT INTO user_management.mfa_totp(user_id,secret_encrypted,enabled_at) VALUES($1,$2,now())`,
        [person.userId, input.encryptedMfaSecret],
      )
    }
    await seed.query('COMMIT')
    return plan
  } catch (error) {
    await seed.query('ROLLBACK')
    throw error
  }
}
