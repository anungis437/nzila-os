/** Actual fixture persistence, never a claim that authenticated HTTP capacity has been measured. */
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hashPassword } from '../../../../packages/platform-auth/src/password/password'
import { encryptSecret } from '../../../../packages/platform-auth/src/mfa/encryption'
import { generateTotpSecret } from '../../../../packages/platform-auth/src/mfa/totp'
import {
  NATIONAL_PROFILE,
  buildSyntheticDataset,
} from '../../scripts/provisioning/synthetic-dataset'
import {
  observeEnterpriseParentCounts,
  seedEnterprisePrimaryClaims,
  planEnterprisePrimaryClaims,
} from '../../scripts/bootstrap-v2/enterprise-primary-fixture'
import { seedEnterprisePrincipals } from '../../scripts/bootstrap-v2/enterprise-principal-fixture'

const URL = process.env.UE_AUTHORITY_COMBINED_URL
describe.skipIf(!URL)(
  'national primary workload fixtures on an existing canonical native clone',
  () => {
    const dataset = buildSyntheticDataset(`primary-load-native-${randomUUID()}`, NATIONAL_PROFILE)
    const plan = planEnterprisePrimaryClaims(dataset)
    let seed: pg.Client
    let observed: Awaited<ReturnType<typeof seedEnterprisePrimaryClaims>>
    beforeAll(async () => {
      seed = new pg.Client({ connectionString: URL })
      await seed.connect()
      for (const organization of dataset.tenants.flatMap((tenant) => tenant.organizations)) {
        await seed.query(
          `INSERT INTO public.organizations(id,name,slug,organization_type,hierarchy_path,hierarchy_level,sectors,clc_affiliated,member_count,active_member_count,settings,features_enabled,status,remittance_day,created_at,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,ARRAY[]::varchar[],false,0,0,'{}',ARRAY[]::text[],'active',15,now(),now())`,
          [
            organization.id,
            organization.name,
            organization.slug,
            organization.organizationType,
            organization.hierarchyPath,
            organization.hierarchyLevel,
          ],
        )
      }
      observed = await seedEnterprisePrimaryClaims(seed, {
        dataset,
        ownedCloneUrl: URL!,
        confirmDatabase: decodeURIComponent(new globalThis.URL(URL!).pathname.slice(1)),
      })
    })
    afterAll(async () => {
      await seed?.end()
    })

    it('persists all 5,000 national and 100 unrelated primary claims, with no ambiguous grievance parent or renamed count', async () => {
      expect(observed).toMatchObject({
        caseModel: 'primary_claim',
        nationalClaims: 5000,
        unrelatedClaims: 100,
        planDigest: plan.digest,
      })
      expect(observed.observed).toMatchObject({ primaryClaims: 5100, legacyGrievances: 0 })
      expect(observed.observed.primaryClaimsByOrganization).toEqual(plan.evidence.byOrganization)
      const collision = await seed.query(
        'SELECT count(*)::int AS n FROM claims c JOIN grievances g ON g.id=c.claim_id WHERE c.claim_id=ANY($1::uuid[])',
        [plan.cases.map((item) => item.claimId)],
      )
      expect(collision.rows[0].n).toBe(0)
      expect(await observeEnterpriseParentCounts(seed, dataset)).toEqual(observed.observed)
    })

    it('creates 1,000 distinct real password/MFA canonical accounts and 88 governance preparers without creating a session or authority grant', async () => {
      const previous = process.env.AUTH_MFA_ENCRYPTION_KEY
      process.env.AUTH_MFA_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('hex')
      let encryptedMfaSecret: string
      try {
        encryptedMfaSecret = encryptSecret(generateTotpSecret())
      } finally {
        if (previous === undefined) delete process.env.AUTH_MFA_ENCRYPTION_KEY
        else process.env.AUTH_MFA_ENCRYPTION_KEY = previous
      }
      const passwordHash = await hashPassword(`Owned-synthetic-${randomUUID()}`)
      const people = await seedEnterprisePrincipals(seed, {
        dataset,
        concurrency: 1000,
        passwordHash,
        encryptedMfaSecret,
        ownedCloneUrl: URL!,
        confirmDatabase: decodeURIComponent(new globalThis.URL(URL!).pathname.slice(1)),
      })
      expect(people.people).toHaveLength(1000)
      expect(people.leaders).toHaveLength(88)
      const ids = [...people.people, ...people.leaders].map((person) => person.userId)
      const result = await seed.query(
        `SELECT count(*)::int AS users,count(*) FILTER (WHERE m.enabled_at IS NOT NULL)::int AS mfa
      FROM user_management.users u JOIN user_management.mfa_totp m ON m.user_id=u.user_id
      WHERE u.user_id=ANY($1::text[]) AND u.password_hash=$2 AND u.is_active AND u.lifecycle_state='active'`,
        [ids, passwordHash],
      )
      expect(result.rows[0]).toEqual({ users: 1088, mfa: 1088 })
      expect(
        (
          await seed.query(
            'SELECT count(*)::int AS n FROM user_management.user_sessions WHERE user_id=ANY($1::text[])',
            [ids],
          )
        ).rows[0].n,
      ).toBe(0)
      // A duplicate fixture seed refuses and rolls back rather than resetting a password or promoting existing actors.
      await expect(
        seedEnterprisePrincipals(seed, {
          dataset,
          concurrency: 1000,
          passwordHash,
          encryptedMfaSecret,
          ownedCloneUrl: URL!,
          confirmDatabase: decodeURIComponent(new globalThis.URL(URL!).pathname.slice(1)),
        }),
      ).rejects.toThrow()
      expect(
        (
          await seed.query(
            'SELECT count(*)::int AS n FROM user_management.users WHERE user_id=ANY($1::text[])',
            [ids],
          )
        ).rows[0].n,
      ).toBe(1088)
    })
  },
)
