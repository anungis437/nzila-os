/**
 * Synthetic national dataset: plan it, or provision it into a disposable database.
 *
 *   pnpm exec tsx scripts/provisioning/synthetic-national.ts plan  --seed <seed> [--profile national|ci]
 *   pnpm exec tsx scripts/provisioning/synthetic-national.ts apply --seed <seed> [--profile national|ci] --template-url <loopback template> [--keep]
 *
 * `plan` prints the dataset summary (counts and digest) and touches no database.
 *
 * `apply` never writes to the database it is given. It creates a fresh owned clone (`ue_native_*`) of that loopback template with its own
 * restricted logins (scripts/runtime/native-canonical-fixture.ts), checks the clone with ./disposable-target.ts, provisions
 * the dataset into the clone as the real roles, and drops the clone afterwards unless `--keep` is given (then it prints the clone's name,
 * never a credential). Any target that is not such a clone is refused; there is no flag to point it elsewhere.
 */
import pg from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { sql } from 'drizzle-orm'

import {
  installNativeBusinessContext,
  installNativeCloneEnvironment,
  openNativeCanonicalClone,
  withNativeCanonicalActor,
  closeNativeCanonicalSessions,
} from '../runtime/native-canonical-fixture'
import { seedDeclaredCanonicalActor } from '../../db/__tests__/native-declared-actor'
import type { RLSTx } from '../../lib/db/with-rls-context'
import { assertDisposableTarget } from './disposable-target'
import { assertTemplateTarget, parseRunnerArguments } from './national-runner-guard'
import { buildSyntheticDataset, summarizeDataset } from './synthetic-dataset'
import { provisionSyntheticInstitution, type ProvisioningContexts } from './provision-synthetic-institution'

async function main() {
  const { command, seed, profile, templateUrl, keep } = parseRunnerArguments(process.argv.slice(2))
  const dataset = buildSyntheticDataset(seed, profile)
  const summary = summarizeDataset(dataset)

  if (command === 'plan') {
    console.log(JSON.stringify(summary, null, 2))
    return
  }
  assertTemplateTarget(templateUrl!)
  const clone = await openNativeCanonicalClone(templateUrl!)
  const restore = installNativeCloneEnvironment(clone)
  const database = decodeURIComponent(new URL(clone.operatorUrl).pathname.slice(1))
  let pool: pg.Pool | undefined
  let operator: pg.Client | undefined
  try {
    assertDisposableTarget(clone.operatorUrl, { confirmDatabase: database })
    const operatorUserId = `synthetic-provisioner-${dataset.tag}`
    pool = new pg.Pool({ connectionString: clone.operatorUrl, max: 4 })
    operator = new pg.Client({ connectionString: clone.operatorUrl })
    await operator.connect()
    const activePool = pool
    const inRole = async <T,>(role: 'union_eyes_runtime' | 'union_eyes_system', organizationId: string | null, work: (tx: RLSTx) => Promise<T>,
      binding?: Parameters<typeof installNativeBusinessContext>[1]): Promise<T> => {
      const client = await activePool.connect()
      try {
        return await drizzle(client).transaction(async (tx) => {
          await tx.execute(sql.raw(`SET LOCAL ROLE ${role}`))
          await tx.execute(sql`SELECT set_config('app.current_org_id', ${organizationId ?? ''}, true), set_config('app.current_user_id', ${organizationId ? operatorUserId : ''}, true)`)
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
      tenant: (organizationId, work) => withNativeCanonicalActor(operatorUserId, organizationId, (binding) => inRole('union_eyes_runtime', organizationId, work, binding)),
    }
    const started = Date.now()
    process.stderr.write(`provisioning ${summary.profile} dataset ${summary.tag} into a disposable clone\n`)
    const report = await provisionSyntheticInstitution(contexts, dataset, {
      operatorUserId,
      runtimeMode: 'disposable-clone',
      beforeTenantPhase: async (ids) => {
        for (const id of ids) await seedDeclaredCanonicalActor(operator!, operatorUserId, id, 'admin')
      },
    })
    const inserted = report.rows.reduce(
      (n, r) => ({ members: n.members + r.inserted.members, cases: n.cases + r.inserted.cases }),
      { members: 0, cases: 0 },
    )
    console.log(JSON.stringify({ summary, database: keep ? database : '(dropped)', createdOrganizations: report.organizations.flatMap((o) => o.created).length, inserted, seconds: (Date.now() - started) / 1000 }, null, 2))
  } finally {
    await operator?.end().catch(() => undefined)
    await pool?.end().catch(() => undefined)
    await closeNativeCanonicalSessions().catch(() => undefined)
    restore()
    if (!keep) await clone.dispose()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : error)
  process.exit(1)
})
