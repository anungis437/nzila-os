/** Invocable extension of the existing owned-clone/qualified-Next harness; never bootstraps another database or server.
 * prepare --context-file <owner-only harness JSON> --state-file <new owner-only file>
 * run     --context-file <same harness JSON> --state-file <prepared file> --report-file <new evidence JSON>
 * The owning Next/native runner supplies its exact clone URLs and source commitments privately.
 */
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import {
  lstatSync,
  existsSync,
  readFileSync,
  writeFileSync,
  openSync,
  closeSync,
  writeSync,
  ftruncateSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { hashPassword } from '../../../../packages/platform-auth/src/password/password'
import { encryptSecret } from '../../../../packages/platform-auth/src/mfa/encryption'
import { generateTotpSecret } from '../../../../packages/platform-auth/src/mfa/totp'
import { assertDisposableTarget } from '../provisioning/disposable-target'
import { buildSyntheticDataset, NATIONAL_PROFILE } from '../provisioning/synthetic-dataset'
import { assertOwnedLocalOrigin } from './authenticated-casework-load'
import {
  seedEnterpriseCaseModuleEligibility,
  seedEnterprisePrimaryClaims,
} from './enterprise-primary-fixture'
import { planEnterprisePrincipals, seedEnterprisePrincipals } from './enterprise-principal-fixture'
import { ENTERPRISE_LOAD_PROFILES } from './enterprise-load-profiles'
import { runEnterpriseAuthenticatedLoad } from './enterprise-authenticated-load'

export interface Context {
  origin: string
  nextPid: number
  ownedCloneUrl: string
  runtimeUrl: string
  authUrl: string
  confirmDatabase: string
  seed: string
  profile: string
  mfaEncryptionKey: string
  sourceProvenance: { candidateSha: string; sourceSnapshotDigest: string; sourcePlanDigest: string }
}

export function readPrivateWorkloadJson<T>(file: string): T {
  assert.ok(path.isAbsolute(file), 'PRIVATE_HARNESS_FILE_MUST_BE_ABSOLUTE')
  const info = lstatSync(file)
  assert.ok(
    info.isFile() && !info.isSymbolicLink() && info.size <= 65536,
    'BOUNDED_REGULAR_HARNESS_FILE_REQUIRED',
  )
  assert.equal(info.uid, process.getuid?.(), 'HARNESS_FILE_OWNER_MISMATCH')
  assert.equal(info.mode & 0o077, 0, 'HARNESS_FILE_MUST_BE_OWNER_ONLY')
  return JSON.parse(readFileSync(file, 'utf8')) as T
}

/** The database assigns directory ids; provisioning binds each row to its plan member through metadata
 * (reconcileProvisionedMemberRows). Legacy rows without that binding keep the plan id as their row id. */
export async function observeNationalRosterDistribution(
  seed: Pick<pg.Client, 'query'>,
  members: readonly { id: string }[],
  datasetTag: string,
): Promise<Map<string, number>> {
  const rows = (
    await seed.query<{ organizationId: string; n: number }>(
      `SELECT organization_id::text AS "organizationId",count(*)::int AS n
      FROM public.organization_members
      WHERE (metadata->>'syntheticMemberId'=ANY($1::text[]) AND metadata->>'datasetTag'=$2)
        OR (metadata->>'syntheticMemberId' IS NULL AND metadata->>'datasetTag' IS NULL AND id::text=ANY($1::text[]))
      GROUP BY organization_id`,
      [members.map((member) => member.id), datasetTag],
    )
  ).rows
  return new Map(rows.map((row) => [row.organizationId, row.n]))
}

export async function runEnterpriseLoadCommand(argv: readonly string[]) {
  const command = argv[0]
  assert.ok(command === 'prepare' || command === 'run', 'EXPECTED_PREPARE_OR_RUN_COMMAND')
  const option = (name: string) => {
    const index = argv.indexOf(`--${name}`)
    assert.ok(index >= 1 && argv[index + 1], `MISSING_${name.toUpperCase()}`)
    return path.resolve(argv[index + 1])
  }
  const context = readPrivateWorkloadJson<Context>(option('context-file'))
  assertOwnedLocalOrigin(context.origin)
  for (const url of [context.ownedCloneUrl, context.runtimeUrl, context.authUrl])
    assertDisposableTarget(url, { confirmDatabase: context.confirmDatabase })
  for (const url of [context.runtimeUrl, context.authUrl]) {
    assert.equal(
      new URL(url).host,
      new URL(context.ownedCloneUrl).host,
      'HARNESSED_DATABASE_SERVER_MISMATCH',
    )
    assert.equal(
      new URL(url).pathname,
      new URL(context.ownedCloneUrl).pathname,
      'HARNESSED_DATABASE_NAME_MISMATCH',
    )
  }
  assert.ok(
    /^[a-f0-9]{40}$/.test(context.sourceProvenance.candidateSha),
    'EXACT_CANDIDATE_REQUIRED',
  )
  assert.ok(
    /^[a-f0-9]{64}$/.test(context.sourceProvenance.sourceSnapshotDigest) &&
      /^[a-f0-9]{64}$/.test(context.sourceProvenance.sourcePlanDigest),
    'EXISTING_NEXT_SOURCE_COMMITMENTS_REQUIRED',
  )
  assert.ok(/^[0-9a-f]{64}$/i.test(context.mfaEncryptionKey), 'EXISTING_NEXT_MFA_KEY_REQUIRED')
  const profile = ENTERPRISE_LOAD_PROFILES.find((item) => item.id === context.profile)
  assert.ok(profile, 'UNKNOWN_ENTERPRISE_PROFILE')
  const dataset = buildSyntheticDataset(context.seed, NATIONAL_PROFILE)
  const stateFile = option('state-file')
  const seed = new pg.Client({ connectionString: context.ownedCloneUrl })
  await seed.connect()
  try {
    if (command === 'prepare') {
      // National provisioning is the existing source for roster/hierarchy. Do not fabricate a 12,500-member claim from primary case count.
      for (const tenant of dataset.tenants) {
        const counts = await observeNationalRosterDistribution(seed, tenant.members, dataset.tag)
        for (const organization of tenant.organizations)
          assert.equal(
            counts.get(organization.id) ?? 0,
            tenant.members.filter((member) => member.organizationId === organization.id).length,
            'EXISTING_NATIONAL_ROSTER_DISTRIBUTION_REQUIRED',
          )
      }
      const password = randomBytes(32).toString('base64url'),
        mfaSecret = generateTotpSecret()
      const previousKey = process.env.AUTH_MFA_ENCRYPTION_KEY
      let encryptedMfaSecret: string
      try {
        process.env.AUTH_MFA_ENCRYPTION_KEY = context.mfaEncryptionKey
        encryptedMfaSecret = encryptSecret(mfaSecret)
      } finally {
        if (previousKey === undefined) delete process.env.AUTH_MFA_ENCRYPTION_KEY
        else process.env.AUTH_MFA_ENCRYPTION_KEY = previousKey
      }
      const stateDescriptor = openSync(stateFile, 'wx', 0o600)
      const privateState = {
        status: 'PREPARING_HTTP_UNEXECUTED',
        caseModel: 'primary_claim',
        datasetTag: dataset.tag,
        profile: profile.id,
        sourceProvenance: context.sourceProvenance,
        password,
        mfaSecret,
      }
      try {
        writeFileSync(stateDescriptor, JSON.stringify(privateState))
        const primary = await seedEnterprisePrimaryClaims(seed, {
          dataset,
          ownedCloneUrl: context.ownedCloneUrl,
          confirmDatabase: context.confirmDatabase,
        })
        const principals = await seedEnterprisePrincipals(seed, {
          dataset,
          concurrency: profile.concurrency,
          passwordHash: await hashPassword(password),
          encryptedMfaSecret,
          ownedCloneUrl: context.ownedCloneUrl,
          confirmDatabase: context.confirmDatabase,
        })
        const caseModuleEligibility = await seedEnterpriseCaseModuleEligibility(seed, dataset)
        // Exclusive creation: never replace credentials/state from an earlier fixture run.
        const completedState = JSON.stringify({
          ...privateState,
          status: 'FIXTURE_PREPARED_HTTP_UNEXECUTED',
          primary,
          principalPlanDigest: principals.digest,
        })
        writeSync(stateDescriptor, completedState, 0, 'utf8')
        ftruncateSync(stateDescriptor, Buffer.byteLength(completedState))
        return {
          status: 'FIXTURE_PREPARED_HTTP_UNEXECUTED',
          caseModel: 'primary_claim',
          primary: primary.observed,
          canonicalWorkloadPrincipals: principals.people.length,
          governancePreparers: principals.leaders.length,
          caseModuleEligibility,
        }
      } finally {
        closeSync(stateDescriptor)
      }
    }
    const state = readPrivateWorkloadJson<{
      status: string
      caseModel: string
      datasetTag: string
      profile: string
      principalPlanDigest: string
      password: string
      mfaSecret: string
      sourceProvenance: Context['sourceProvenance']
    }>(stateFile)
    assert.equal(
      state.status,
      'FIXTURE_PREPARED_HTTP_UNEXECUTED',
      'FIXTURE_PREPARATION_NOT_QUALIFIED',
    )
    assert.equal(state.caseModel, 'primary_claim')
    assert.equal(state.datasetTag, dataset.tag, 'PREPARED_DATASET_MISMATCH')
    assert.equal(state.profile, profile.id, 'PREPARED_PROFILE_MISMATCH')
    assert.deepEqual(
      state.sourceProvenance,
      context.sourceProvenance,
      'QUALIFIED_CANDIDATE_CHANGED_AFTER_PREPARATION',
    )
    const principals = planEnterprisePrincipals(dataset, profile.concurrency)
    assert.equal(state.principalPlanDigest, principals.digest, 'PREPARED_PRINCIPAL_PLAN_CHANGED')
    // Retain safe actual response evidence even if authentication fails before workload measurement.
    // Exclusive creation preserves earlier attempts and prevents accidental evidence replacement.
    assert.ok(!existsSync(option('report-file')), 'WORKLOAD_REPORT_ALREADY_EXISTS')
    const journal = openSync(option('report-file') + '.authentication.jsonl', 'wx', 0o600)
    let result: Awaited<ReturnType<typeof runEnterpriseAuthenticatedLoad>>
    try {
      result = await runEnterpriseAuthenticatedLoad({
        ...context,
        profile,
        dataset,
        seed,
        people: principals.people,
        leaders: principals.leaders,
        password: state.password,
        mfaSecret: state.mfaSecret,
        authentication: {
          deadlineAt: performance.now() + 20 * 60_000,
          maxRetries: 2,
          maxWaitMs: 60_000,
          observe: (attempt) =>
            writeSync(
              journal,
              JSON.stringify({ kind: 'AUTHENTICATION_ATTEMPT', ...attempt }) + '\n',
            ),
        },
      })
      writeSync(
        journal,
        JSON.stringify({ kind: 'WORKLOAD_RETURNED', authenticationCompleted: true }) + '\n',
      )
    } catch (error) {
      const supplied = (error as { code?: unknown })?.code
      const code =
        typeof supplied === 'string' && /^[A-Z0-9_]{1,40}$/.test(supplied)
          ? supplied
          : 'WORKLOAD_EXECUTION_FAILED'
      writeSync(
        journal,
        JSON.stringify({ kind: 'RUN_ABORTED', acceptanceClaim: false, code }) + '\n',
      )
      throw Object.assign(
        new Error('Owned workload failed; safe authentication evidence retained'),
        { code },
      )
    } finally {
      closeSync(journal)
    }
    const report = JSON.stringify(result, null, 2) + '\n'
    for (const secret of [
      state.password,
      state.mfaSecret,
      context.mfaEncryptionKey,
      context.ownedCloneUrl,
      context.runtimeUrl,
      context.authUrl,
    ])
      assert.ok(!report.includes(secret), 'SECRET_IN_WORKLOAD_REPORT')
    writeFileSync(option('report-file'), report, { mode: 0o600, flag: 'wx' })
    return {
      status: result.assessment.passed
        ? 'MEASURED_ENGINEERING_TARGETS_MET'
        : 'MEASURED_ENGINEERING_TARGETS_MISSED',
      profile: profile.id,
      canonicalPrincipals: result.canonicalPrincipals,
      sourceProvenance: result.sourceProvenance,
    }
  } finally {
    await seed.end()
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runEnterpriseLoadCommand(process.argv.slice(2))
    .then((result) => {
      process.stdout.write(JSON.stringify(result) + '\n')
      if (result.status === 'MEASURED_ENGINEERING_TARGETS_MISSED') process.exitCode = 1
    })
    .catch((error: unknown) => {
      // Underlying auth/database errors can contain connection credentials. Full diagnostics stay in the owning harness, never printed here.
      const code = (error as { code?: unknown })?.code
      const safeCode =
        typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code)
          ? code
          : 'WORKLOAD_COMMAND_FAILED'
      process.stderr.write(
        `Enterprise workload command refused or failed (${safeCode}); no acceptance claim.\n`,
      )
      process.exitCode = 1
    })
}
