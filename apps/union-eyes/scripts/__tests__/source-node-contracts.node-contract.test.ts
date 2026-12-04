import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const app = fileURLToPath(new URL('../..', import.meta.url))
const contracts = [
  { file: '../../tooling/scripts/lib/ue-v2-export-native-image.test.mjs', minimum: 3, loader: ['--import', 'tsx'] },
  { file: 'db/auth/enterprise-workflow-guards.test.cjs', minimum: 4, loader: ['--import', 'tsx'] },
  { file: 'scripts/codemods/migration-registration.test.cjs', minimum: 14, loader: ['--experimental-strip-types'] },
] as const

for (const contract of contracts) {
  it(`executes ${contract.file} with the actual Node runner and no skipped assertions`, () => {
    const env: NodeJS.ProcessEnv = { ...process.env, TSX_TSCONFIG_PATH: path.join(app, 'tsconfig.json') }
    // Test repository source, rather than an earlier private compiler fixture.
    delete env.ENTERPRISE_WORKFLOW_GUARD_SOURCE
    delete env.REGISTRATION_SOURCE
    const result = spawnSync(
      process.execPath,
      [
        ...contract.loader,
        '--test',
        '--test-reporter=tap',
        path.join(app, contract.file),
      ],
      { cwd: app, env, encoding: 'utf8', timeout: 120_000 },
    )
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
    expect(result.error, output).toBeUndefined()
    expect(result.status, output).toBe(0)
    const count = (name: string) => {
      const found = output.match(new RegExp(`^# ${name} (\\d+)$`, 'm'))
      expect(found, `Missing Node ${name} result\n${output}`).not.toBeNull()
      return Number(found![1])
    }
    expect(count('tests'), output).toBeGreaterThanOrEqual(contract.minimum)
    expect(count('pass'), output).toBe(count('tests'))
    for (const field of ['fail', 'cancelled', 'skipped', 'todo'])
      expect(count(field), output).toBe(0)
  }, 130_000)
}
