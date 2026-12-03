import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { partitionTypecheckPlan } from '../ci/run-typecheck-shard.mjs'
import { listWorkspacePackageDirs } from '../ci/affected-build-plan.mjs'
import { buildWorkspaceTypecheckGraph } from '../ci/affected-typecheck-plan.mjs'
import { scopedBuildPlan, selectBuildScope } from '../ci/run-scoped-build-shard.mjs'
import { createWorkerReceipt, validateShardReceipts, requireMatrixSuccess } from '../ci/ue-e2e-shard-receipts.mjs'

const ROOT = join(__dirname, '..', '..')
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8')

// The e2e matrix is a fromJSON expression whose two string literals are the pull_request
// and push cells. A job-level if cannot read the matrix context, so the workflow selects
// cells here instead.
function resolveE2eMatrix(job: { strategy: { matrix: { include: string } } }, event: 'pull_request' | 'push') {
  const literals = [...job.strategy.matrix.include.matchAll(/'(\[[^']*\])'/g)].map((match) =>
    JSON.parse(match[1]),
  )
  expect(literals).toHaveLength(2)
  return literals[event === 'pull_request' ? 0 : 1]
}

describe('CI feedback caching', () => {
  const turbo = JSON.parse(read('turbo.json'))
  const setup = parse(read('.github/actions/setup-monorepo/action.yml'))

  it('keeps preview builds in the active scope without duplicating canonical quality checks', () => {
    const preview = parse(read('.github/workflows/preview-deploy.yml'))
    const steps = preview.jobs.preview.steps
    const commands = steps.map((step: { run?: string }) => step.run ?? '').join('\n')
    expect(commands).toContain('node tooling/ci/run-scoped-build-shard.mjs 1 1')
    expect(commands).not.toMatch(/pnpm (?:lint|typecheck|test|build)\b/)
    const setupStep = steps.find(
      (step: { uses?: string }) => step.uses === './.github/actions/setup-monorepo',
    )
    expect(setupStep.with['turbo-cache-key']).toBe('preview-build')
    const ci = parse(read('.github/workflows/ci.yml'))
    expect(ci.jobs.lint.steps.some((step: { run?: string }) => step.run === 'pnpm lint')).toBe(true)
    expect(ci.jobs.typecheck).toBeDefined()
    expect(ci.jobs.test).toBeDefined()
  })

  it('persists the directory Turbo actually writes, scoped by runtime and lockfile', () => {
    const cache = setup.runs.steps.find(
      (step: { name?: string }) => step.name === 'Restore turbo cache',
    )
    expect(cache.with.path).toBe(turbo.cacheDir)
    expect(cache.with.key).toContain('inputs.node-version')
    expect(cache.with.key).toContain("hashFiles('pnpm-lock.yaml')")
    expect(cache.with['restore-keys'].trim().split('\n')).toHaveLength(1)
    expect(cache.with['restore-keys']).toContain("hashFiles('pnpm-lock.yaml')")
    expect(cache.env.SEGMENT_DOWNLOAD_TIMEOUT_MINS).toBe('1')
    const nodeSetup = setup.runs.steps.find(
      (step: { uses?: string }) => step.uses === 'actions/setup-node@v6',
    )
    expect(nodeSetup.env.SEGMENT_DOWNLOAD_TIMEOUT_MINS).toBe('1')
  })

  it('hashes all tracked package inputs, including actions, database and CLI sources', () => {
    for (const task of ['build', 'lint', 'typecheck']) {
      expect(turbo.tasks[task].inputs).toContain('$TURBO_DEFAULT$')
      expect(turbo.tasks[task].dependsOn).toContain('^build')
    }
    // UE CLI sources also read evidence JSON outside their workspace package.
    expect(turbo.tasks.typecheck.inputs).toContain('$TURBO_ROOT$/docs/**/*.json')
  })
})

describe('parallel lint/typecheck merge authority', () => {
  const ci = parse(read('.github/workflows/ci.yml'))
  const gate = ci.jobs['lint-and-typecheck'].steps.find(
    (step: { name?: string }) => step.name === 'Require both checks',
  )
  const bash =
    process.platform === 'win32'
      ? join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe')
      : 'bash'
  const outcomes = ['success', 'failure', 'cancelled', 'skipped']

  it('requires all four shards through the matrix job result', () => {
    expect(ci.jobs.typecheck.strategy.matrix.shard).toEqual([1, 2, 3, 4])
    expect(ci.jobs.typecheck.strategy['fail-fast']).toBe(false)
    const step = ci.jobs.typecheck.steps.find((candidate: { run?: string }) =>
      candidate.run?.includes('run-affected-typecheck.sh'),
    )
    expect(step.env.TYPECHECK_SHARD_INDEX).toBe('${{ matrix.shard }}')
    expect(step.env.TYPECHECK_SHARD_TOTAL).toBe('4')
    expect(ci.jobs['lint-and-typecheck'].needs).toContain('typecheck')
    expect(ci.jobs['build-worker'].needs).toEqual(['classify'])
    expect(ci.jobs['build-worker'].if).toBe("needs.classify.outputs.build == 'APPLICABLE'")
    expect(ci.jobs.build.needs).toEqual(['classify', 'build-worker'])
    expect(ci.jobs.build.name).toBe('Build All')
    expect(ci.jobs['build-worker'].strategy.matrix.shard).toEqual([1, 2, 3, 4])
    expect(ci.jobs.build.steps[0].run).toBe('test "$BUILD_RESULT" = success')
  })

  it.each(outcomes.flatMap((lint) => outcomes.map((typecheck) => [lint, typecheck])))(
    'lint=%s, typecheck=%s: only two successes pass',
    (lint, typecheck) => {
      const result = spawnSync(bash, ['-e', '-c', gate.run], {
        cwd: ROOT,
        env: { ...process.env, LINT_RESULT: lint, TYPECHECK_RESULT: typecheck },
        encoding: 'utf8',
      })
      expect(result.error).toBeUndefined()
      expect(result.status).toBe(lint === 'success' && typecheck === 'success' ? 0 : 1)
    },
  )
})

describe('parallel unit coverage authority', () => {
  const ci = parse(read('.github/workflows/ci.yml'))
  const worker = ci.jobs['test-workers']
  const gate = ci.jobs.test
  const coverage = worker.steps.find((step: { name?: string }) => step.name === 'Run tests with coverage')
  const bash = process.platform === 'win32'
    ? join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe')
    : 'bash'

  it('starts both complete coverage lanes after classification with isolated migrated databases', () => {
    expect(worker.needs).toEqual(['classify'])
    expect(worker.if).toBe("needs.classify.outputs.test == 'APPLICABLE'")
    expect(worker.strategy['fail-fast']).toBe(false)
    expect(worker.strategy.matrix.lane).toEqual(['shared', 'union-eyes'])
    expect(worker.services.postgres.image).toBe('postgres:16')
    expect(worker.steps.find((step: { name?: string }) => step.name === 'Run migrations').run)
      .toBe('pnpm --filter @nzila/db db:migrate')
    expect(worker.steps.find((step: { name?: string }) => step.name === 'Run transferred orphan merge-correctness tests').if)
      .toBe("matrix.lane == 'shared'")
    expect(gate.name).toBe('Unit Tests')
    expect(gate.needs).toEqual(['classify', 'test-workers'])
    expect(gate.if).toBe("always() && needs.classify.outputs.test == 'APPLICABLE'")
    expect(ci.jobs['reconcile-frozen-head'].needs).toContain('test-workers')
    const upload = worker.steps.find((step: { name?: string }) => step.name === 'Upload coverage reports')
    expect(upload.with.name).toContain('${{ matrix.lane }}')
  })

  it.each(['shared', 'union-eyes', 'unknown'])('executes only the exact %s lane and rejects unknown lanes', (lane) => {
    const result = spawnSync(bash, ['-e', '-c', 'pnpm() { printf "%s\\n" "$*"; }; export -f pnpm;\n' + coverage.run], {
      cwd: ROOT, env: { ...process.env, UNIT_LANE: lane }, encoding: 'utf8',
    })
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(lane === 'unknown' ? 1 : 0)
    if (lane !== 'unknown') {
      expect(result.stdout.trim()).toBe(`test:coverage --force --filter=${lane === 'shared' ? '!' : ''}@nzila/union-eyes`)
    }
  })

  it.each(['success', 'failure', 'cancelled', 'skipped'])('requires successful coverage workers: %s', (outcome) => {
    const result = spawnSync(bash, ['-e', '-c', gate.steps[0].run], {
      cwd: ROOT, env: { ...process.env, UNIT_RESULT: outcome }, encoding: 'utf8',
    })
    expect(result.status).toBe(outcome === 'success' ? 0 : 1)
  })

  it('propagates coverage command failures', () => {
    const result = spawnSync(bash, ['-e', '-c', 'pnpm() { return 7; }; export -f pnpm;\n' + coverage.run], {
      cwd: ROOT, env: { ...process.env, UNIT_LANE: 'union-eyes' }, encoding: 'utf8',
    })
    expect(result.status).toBe(7)
  })
})

describe('owner-declared routine build scope', () => {
  it('retains the seven chosen apps and partitions the entire selected build universe', () => {
    const plan = scopedBuildPlan(ROOT)
    expect(plan.ACTIVE_APPS).toEqual([
      'union-eyes',
      'cora',
      'civic',
      'web',
      'console',
      'control-plane',
      'orchestrator-api',
    ])
    expect(plan.AFFECTED_PACKAGES).toContain('@nzila/union-eyes')
    expect(plan.AFFECTED_PACKAGES).toContain('@nzila/web')
    expect(plan.AFFECTED_PACKAGES).not.toContain('@nzila/zonga')
    expect(plan.EXCLUDED_APP_PACKAGES).toContain('@nzila/zonga')
    expect(plan.EXCLUDED_APP_PACKAGES).toContain('@nzila/platform-admin')
    const all = [1, 2, 3, 4].flatMap(
      (index) => partitionTypecheckPlan(plan, index, 4).ASSIGNED_PACKAGES,
    )
    expect(all.length).toBe(plan.TASK_COUNT)
    expect(new Set(all).size).toBe(plan.TASK_COUNT)
    expect(all.sort()).toEqual(plan.AFFECTED_PACKAGES)
    const e2e = parse(read('.github/workflows/e2e.yml'))
    const e2eApps = [
      ...new Set<string>(
        [...resolveE2eMatrix(e2e.jobs.e2e, 'pull_request'), ...e2e.jobs['e2e-ue-pr'].strategy.matrix.include]
          .map((entry: { app: string }) => entry.app),
      ),
    ]
    expect(e2eApps.sort()).toEqual(['web', 'console', 'union-eyes', 'control-plane'].sort())
    expect(e2eApps.every((app: string) => plan.ACTIVE_APPS.includes(app))).toBe(true)
  })

  const entries = [
    { dir: 'apps/live', manifest: { name: '@test/live', scripts: { build: 'next build' } } },
    { dir: 'apps/dormant', manifest: { name: '@test/dormant', scripts: { build: 'next build' } } },
    { dir: 'packages/core', manifest: { name: '@test/core', scripts: { build: 'tsc' } } },
  ]
  const catalog = ['live', 'dormant']

  it('keeps shared builds while excluding dormant application roots', () => {
    expect(selectBuildScope(entries, ['live'], catalog)).toEqual({
      selected: ['@test/core', '@test/live'],
      excluded: ['@test/dormant'],
    })
  })

  it('refuses empty/unknown/duplicate scope and unclassified app workspaces', () => {
    for (const active of [[], ['unknown'], ['live', 'live']]) {
      expect(() => selectBuildScope(entries, active, catalog)).toThrow()
    }
    expect(() => selectBuildScope(entries.slice(1), ['live'], catalog)).toThrow(
      'workspace is missing',
    )
    expect(() => selectBuildScope(entries, ['live'], ['live'])).toThrow('Unclassified app')
    expect(() =>
      selectBuildScope(
        [
          ...entries.slice(1),
          {
            dir: 'apps/live/services/worker',
            manifest: { name: '@test/worker', scripts: { build: 'tsc' } },
          },
        ],
        ['live'],
        catalog,
      ),
    ).toThrow('workspace is missing')
  })
})

describe('Union Eyes E2E shard authority', () => {
  const workflow = parse(read('.github/workflows/e2e.yml'))
  const worker = workflow.jobs['e2e-ue-pr']
  const gate = workflow.jobs['union-eyes-result']
  const head = 'a'.repeat(40)
  const frozen = { repository: 'anungis437/nzila-os', headSha: head, headTree: 'b'.repeat(40), runId: 123, runAttempt: 2, mode: 'synthetic-pr' }
  const receipts = () => [1, 2, 3, 4].map((shard) => createWorkerReceipt({ ...frozen, shard, outcomes: { job: 'success', build: 'success', playwright: 'success', performance: shard === 1 ? 'success' : 'not-required' } }))

  it('runs all four shards in separate runner-local databases with one browser worker', () => {
    const entries = worker.strategy.matrix.include
    expect(entries.map((entry: { shard: number }) => entry.shard)).toEqual([1, 2, 3, 4])
    expect(entries.every((entry: { shards: number }) => entry.shards === 4)).toBe(true)
    expect(worker.strategy['fail-fast']).toBe(false)
    // Each shard provisions its own runner-local canonical runtime (owned disposable container, fresh database,
    // deterministic fixtures, production app), exactly as the production-build HTTP QA job does.
    const bootstrap = worker.steps.find((step: { name?: string }) =>
      step.name?.startsWith('Start the canonical synthetic Union Eyes runtime'),
    )
    expect(bootstrap.id).toBe('ue-runtime')
    expect(bootstrap.if).toBe("matrix.app == 'union-eyes'")
    expect(bootstrap.run).toContain("test -z \"$(docker ps -aq --filter name='^/ue-runtime-pg$')\"")
    expect(bootstrap.run).toContain('node --import tsx tooling/scripts/ue-runtime-up.mjs up --canonical-current --postgres-version 16 --prod --fresh --rebuild')
    expect(bootstrap.run).toContain('TSX_TSCONFIG_PATH=apps/union-eyes/tsconfig.json')
    expect(bootstrap.run).toContain('Synthetic Union Eyes E2E received privileged credentials')
    expect(JSON.stringify(bootstrap.env ?? {})).not.toMatch(/DATABASE_URL|PLAYWRIGHT_TEST_AUTH|UE_E2E_RISK_BYPASS/)
    const pointer = worker.steps.find((step: { name?: string }) =>
      step.name === 'Point Playwright at the owned canonical runtime without printing credentials',
    )
    // The workflow now delegates every binding and secret mask to one owned runtime contract.
    // Assert the delegation AND the concrete exporter/preflight, not an obsolete handwritten env list.
    expect(pointer.run.trim()).toBe('node tooling/scripts/ue-e2e-runtime-contract.mjs export')
    const exporter = read('tooling/scripts/ue-e2e-runtime-contract.mjs')
    const runtimeContract = read('tooling/scripts/lib/ue-e2e-runtime-contract.mjs')
    expect(exporter).toContain('mask(env)')
    expect(exporter).toContain('appendFileSync(githubEnv, githubEnvLines(env))')
    expect(exporter).toContain('readOwnedServiceBindings(')
    expect(exporter).toContain('probeContractPorts()')
    expect(runtimeContract).toContain('validateE2eRuntimeContract(env, { azuriteKey, requireFixture: true })')
    expect(runtimeContract).toContain("if (new Set(passwords).size !== passwords.length)")
    for (const required of [
      'PLAYWRIGHT_TEST_AUTH', 'UE_CANONICAL_BOOTSTRAP_V2',
      'AUTH_DATABASE_URL', 'AUTH_SYSTEM_DATABASE_URL', 'AUTH_MFA_ENCRYPTION_KEY',
      'EVIDENCE_SEAL_KEY', 'REDIS_URL', 'AZURE_STORAGE_BLOB_ENDPOINT', 'CLAMAV_URL',
    ]) expect(runtimeContract).toContain(`'${required}'`)
    const preflight = worker.steps.find((step: { name?: string }) =>
      step.name === 'Preflight the Playwright runtime contract',
    )
    expect(preflight.run.trim()).toBe('node tooling/scripts/ue-e2e-runtime-contract.mjs check')
    expect(worker.steps.indexOf(preflight)).toBeLessThan(worker.steps.findIndex((step: { id?: string }) => step.id === 'ue-playwright'))
    expect(read('apps/union-eyes/playwright.config.ts')).toContain('workers: 1')
    expect(read('apps/union-eyes/playwright.config.ts')).toContain('fullyParallel: false')
    const ueRun = worker.steps.find((step: { id?: string }) => step.id === 'ue-playwright')
    expect(ueRun.if).toBe("matrix.app == 'union-eyes'")
    expect(JSON.stringify(ueRun.env)).not.toMatch(/PLAYWRIGHT_TEST_AUTH|UE_E2E_RISK_BYPASS/)
    const command = ueRun.run
    expect(command).toContain('--shard=${{ matrix.shard }}/${{ matrix.shards }}')
    expect(command).not.toContain('--no-deps')
    expect(command).not.toContain('--grep')
    expect(gate.name).toBe('E2E · union-eyes')
    expect(gate.needs).toEqual(['e2e-ue-pr', 'e2e-canonical'])
    expect(workflow.permissions).toEqual({ contents: 'read' })
    expect(worker.environment).toBeUndefined()
    expect(worker.if).toBe("github.event_name == 'pull_request'")
    expect(resolveE2eMatrix(workflow.jobs.e2e, 'push').map((entry: { app: string }) => entry.app)).toEqual([
      'web',
      'console',
      'control-plane',
    ])
    expect(JSON.stringify(worker)).not.toContain('secrets.')
    const canonical = workflow.jobs['e2e-canonical']
    expect(worker.name).toBe("${{ format('UE PR E2E worker ({0}/4)', matrix.shard) }}")
    expect(canonical.name).toBe("${{ format('UE E2E worker ({0}/4)', matrix.shard) }}")
    // Fresh synthetic database on main too (owner decision 2026-11-04): no staging environment, no Azure token,
    // no secrets, and the same bootstrap step as the PR worker.
    expect(canonical.environment).toBeUndefined()
    expect(canonical.if).toBe("github.event_name == 'push' && github.ref == 'refs/heads/main'")
    expect(canonical.permissions).toEqual({ contents: 'read' })
    expect(canonical.steps.some((step: { uses?: string }) => step.uses === 'azure/login@v3')).toBe(false)
    expect(JSON.stringify(canonical)).not.toContain('secrets.')
    const runtimeStep = (job: { steps: Array<{ id?: string }> }) => job.steps.find((step) => step.id === 'ue-runtime') as { run: string; env: unknown }
    expect(runtimeStep(canonical).run).toBe(runtimeStep(worker).run)
    expect(runtimeStep(canonical).env).toEqual(runtimeStep(worker).env)
    const playwrightStep = (job: { steps: Array<{ id?: string }> }) => job.steps.find((step) => step.id === 'ue-playwright') as { run: string; env: unknown }
    expect(playwrightStep(canonical).run).toBe(playwrightStep(worker).run)
    expect(gate.if).toBe('always()')
    expect(gate.permissions).toEqual({ contents: 'read', actions: 'read' })
    expect(worker.steps).toEqual(workflow.jobs.e2e.steps)
    expect(gate.steps.find((step: { name?: string }) => step.name === 'Validate shard receipt contract').run)
      .toBe('node --test tooling/ci/ue-e2e-shard-receipts.test.mjs')
    const download = gate.steps.find((step: { uses?: string }) => step.uses === 'actions/download-artifact@v5')
    expect(download.with.pattern).toBe('ue-e2e-worker-${{ github.run_id }}-${{ github.run_attempt }}-*')
    expect(download.with['run-id']).toBe('${{ github.run_id }}')
    expect(download.with['merge-multiple']).toBe(false)
    const verify = gate.steps.find((step: { name?: string }) => step.name === 'Require every Union Eyes shard')
    expect(verify.run).toContain('tooling/ci/ue-e2e-shard-receipts.mjs verify')
    expect(verify.env.UE_MATRIX_RESULT).toContain('needs.e2e-ue-pr.result')
    expect(verify.env.UE_MATRIX_RESULT).not.toContain('needs.e2e.result')
    const outcome = worker.steps.find((step: { name?: string }) => step.name === 'Record Union Eyes shard outcome')
    expect(outcome.if).toBe("always() && matrix.app == 'union-eyes'")
    expect(outcome.env.UE_JOB_STATUS).toBe('${{ job.status }}')
    // The canonical runtime step builds the production app (--prod --rebuild); its outcome is the build outcome.
    expect(outcome.env.UE_BUILD_OUTCOME).toBe('${{ steps.ue-runtime.outcome }}')
    expect(outcome.env.UE_PLAYWRIGHT_OUTCOME).toBe('${{ steps.ue-playwright.outcome }}')
    for (const job of [worker, canonical]) {
      const install = job.steps.find((step: { name?: string }) => step.name === 'Install Playwright browsers')
      const dependencies = job.steps.find((step: { name?: string }) => step.name === 'Install Playwright operating system dependencies')
      expect(dependencies.run).toContain('sudo env "PATH=$PATH" timeout --kill-after=20s 15m')
      expect(dependencies.run).toContain('playwright install-deps chromium')
      expect(install.run).toContain('timeout --kill-after=20s 4m')
      expect(install.run).not.toContain('--with-deps')
      expect(install.run).toContain('exit 1')
    }
    for (const step of worker.steps.filter(
      (step: { uses?: string }) => step.uses === 'actions/upload-artifact@v4',
    )) {
      expect(step.with.name).toContain('matrix.shard')
      if (step.name === 'Upload Union Eyes worker receipt') {
        expect(step.with['if-no-files-found']).toBe('error')
        expect(step.with.overwrite).toBeUndefined()
      } else expect(step.with.overwrite).toBe(true)
    }
  })

  it('accepts four UE successes independently of an unrelated application failure', () => {
    expect(gate.needs).not.toContain('e2e')
    requireMatrixSuccess('success')
    expect(validateShardReceipts(receipts(), frozen).workers).toHaveLength(4)
  })

  it('rejects a failed selected matrix even when pre-cleanup receipts passed', () => {
    expect(() => requireMatrixSuccess('failure')).toThrow()
    expect(() => requireMatrixSuccess('cancelled')).toThrow()
  })

  const cases: Array<{ name: string; change: (rows: ReturnType<typeof createWorkerReceipt>[]) => void }> = [
    { name: 'missing worker', change: rows => { rows.pop() } },
    { name: 'duplicate worker', change: rows => { rows[3] = rows[0] } },
    { name: 'unexpected fifth worker', change: rows => { rows.push(rows[0]) } },
    { name: 'failed receipt', change: rows => { rows[0].status = 'failure' } },
    { name: 'failed test execution', change: rows => { rows[0].outcomes.playwright = 'failure' } },
    { name: 'skipped test execution', change: rows => { rows[0].outcomes.playwright = 'skipped' } },
    { name: 'failed build', change: rows => { rows[0].outcomes.build = 'failure' } },
    { name: 'failed required performance smoke', change: rows => { rows[0].outcomes.performance = 'failure' } },
    { name: 'foreign source', change: rows => { rows[0].headSha = 'c'.repeat(40) } },
    { name: 'foreign source tree', change: rows => { rows[0].headTree = 'c'.repeat(40) } },
    { name: 'earlier attempt', change: rows => { rows[0].runAttempt = 1 } },
    { name: 'foreign run', change: rows => { rows[0].runId = 122 } },
    { name: 'foreign qualification mode', change: rows => { rows[0].mode = 'canonical-main' } },
    ...['failure', 'cancelled', 'skipped', 'timed_out', 'neutral', 'in_progress', ''].map(result => ({
      name: 'worker result ' + result,
      change: (rows: ReturnType<typeof createWorkerReceipt>[]) => { rows[0].outcomes.job = result },
    })),
  ]
  it.each(cases)('executes the receipt validator: $name', ({ change }) => {
    const rows = receipts()
    change(rows)
    expect(() => validateShardReceipts(rows, frozen)).toThrow()
  })
})

describe('typecheck shard coverage', () => {
  const packages = ['@test/a', '@test/b', '@test/c', '@test/d', '@test/e']
  const plan = { MODE: 'FULL', AFFECTED_PACKAGES: packages, TASK_COUNT: 5, FULL_UNIVERSE: 5 }

  it('covers the actual full repository universe exactly once', () => {
    const graph = buildWorkspaceTypecheckGraph(ROOT, listWorkspacePackageDirs(ROOT))
    expect(graph.ok).toBe(true)
    if (!graph.ok) throw new Error(graph.reason)
    const universe = graph.typecheckPackages
    const full = {
      MODE: 'FULL',
      AFFECTED_PACKAGES: universe,
      TASK_COUNT: universe.length,
      FULL_UNIVERSE: universe.length,
    }
    const assigned = [1, 2, 3, 4].flatMap(
      (index) => partitionTypecheckPlan(full, index, 4).ASSIGNED_PACKAGES,
    )
    expect(assigned.length).toBe(universe.length)
    expect(new Set(assigned).size).toBe(universe.length)
    expect(assigned.sort()).toEqual([...universe].sort())
  })

  it('also preserves the affected closure and deterministic partition ordering', () => {
    const affected = { ...plan, MODE: 'AFFECTED', AFFECTED_PACKAGES: [...packages].reverse() }
    const shards = [1, 2, 3, 4].map((index) => partitionTypecheckPlan(affected, index, 4))
    expect(shards.flatMap((shard) => shard.ASSIGNED_PACKAGES).sort()).toEqual(packages)
    expect(shards[0].ASSIGNED_PACKAGES).toEqual(['@test/a', '@test/e'])
    for (const index of [1, 2, 3, 4]) {
      const singleton = { MODE: 'AFFECTED', AFFECTED_PACKAGES: ['@test/e'], TASK_COUNT: 1 }
      expect(partitionTypecheckPlan(singleton, index, 4).ASSIGNED_PACKAGES).toEqual(
        shards[index - 1].ASSIGNED_PACKAGES.filter((name: string) => name === '@test/e'),
      )
    }
  })

  it('allows a small closure to leave a shard empty, but never an empty executable plan', () => {
    expect(
      partitionTypecheckPlan({ MODE: 'AFFECTED', AFFECTED_PACKAGES: ['a'], TASK_COUNT: 1 }, 4, 4)
        .ASSIGNED_PACKAGES,
    ).toEqual([])
    expect(() =>
      partitionTypecheckPlan({ MODE: 'AFFECTED', AFFECTED_PACKAGES: [], TASK_COUNT: 0 }, 1, 4),
    ).toThrow('empty or incomplete')
  })

  it.each([
    [0, 4],
    [5, 4],
    [1, 0],
    [1, 17],
    [1.5, 4],
    [1, Number.NaN],
  ])('rejects invalid shard coordinates %s/%s', (index, total) => {
    expect(() => partitionTypecheckPlan(plan, index, total)).toThrow('coordinates')
  })

  it('rejects unknown, truncated, duplicate and wildcard package plans', () => {
    for (const invalid of [
      { ...plan, MODE: 'ERROR' },
      { ...plan, FULL_UNIVERSE: 6 },
      { ...plan, TASK_COUNT: 6 },
      { ...plan, AFFECTED_PACKAGES: ['a', 'a'], TASK_COUNT: 2, FULL_UNIVERSE: 2 },
      { ...plan, AFFECTED_PACKAGES: ['*'], TASK_COUNT: 1, FULL_UNIVERSE: 1 },
      { MODE: 'NOT_APPLICABLE', AFFECTED_PACKAGES: [], TASK_COUNT: 0 },
    ])
      expect(() => partitionTypecheckPlan(invalid, 1, 4)).toThrow()
  })
})


describe('Union Eyes canonical QA version authority',()=>{
  it('retains PostgreSQL 15 as an explicit resource-free denial and all positive suites on supported PostgreSQL 16',()=>{
    const native = parse(read('.github/workflows/ue-native-postgres.yml')).jobs['combined-schema']
    expect(native.strategy.matrix.pg).toEqual(['15','16'])
    expect(native.name).toContain('Unsupported PostgreSQL 15 canonical-version denial')
    const denial = native.steps.find((step:{name?:string})=>step.name?.startsWith('Refuse unsupported PostgreSQL 15'))
    expect(denial.if).toBe("matrix.pg == '15'")
    expect(denial.run).toContain('test "$result" = 1')
    expect(denial.run).toContain('UE_CANONICAL_QA_POSTGRES16_REQUIRED')
    expect(denial.run).toContain('test ! -e .ue-runtime')
    expect(denial.run).toContain('positiveNativeOrDjangoAcceptance:false')
    const build = native.steps.find((step:{name?:string})=>step.name?.startsWith('Build fresh combined Django'))
    expect(build.if).toBe("matrix.pg == '16'")
    expect(build.run).toContain('node --import tsx tooling/scripts/ue-runtime-up.mjs db --canonical-current --fresh --redis --postgres-version 16')
    expect(build.run).toContain('TSX_TSCONFIG_PATH=apps/union-eyes/tsconfig.json')
    for(const step of native.steps.filter((step:{run?:string})=>/python manage\.py test|UE_NATIVE_TEMPLATE_URL|vitest\.native\.config/.test(step.run??'')))expect(step.if).toBe("matrix.pg == '16'")
    expect(native.steps.find((step:{name?:string})=>step.name==='Upload exact-SHA, version-scoped evidence').if).toBe('always()')
  })
})
