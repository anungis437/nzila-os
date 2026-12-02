/** Lightweight existing-CLI evidence contract. No database, network, backup or restore is performed. */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { runRestoreCommand, restoreCommandAvailable } from '../../../../scripts/db/restore-command'
import { classifyDrillEvidence } from '../../../../scripts/dr/restore-drill-evidence'
const root = fileURLToPath(new URL('../../../../', import.meta.url))
it('keeps legacy execute and supplied migration timestamps separate from actual recovery measurements', () => {
  const legacy = {
    mode: 'execute',
    timing: { restoreDurationMs: 90000 },
    rtoActual: '90s',
    restoreExecuted: true,
  }
  expect(classifyDrillEvidence(legacy)).toEqual({
    evidenceClass: 'MIGRATION_REHEARSAL',
    restoreExecuted: false,
    rtoActual: null,
    rpoActual: null,
    readinessState: 'restore-unmeasured',
    migrationRehearsalDurationMs: 90000,
  })
  for (const mode of ['evidence', 'dry-run', 'migration-rehearsal'])
    expect(classifyDrillEvidence({ mode, timing: { restoreDurationMs: NaN } })).toMatchObject({
      restoreExecuted: false,
      rtoActual: null,
      rpoActual: null,
      migrationRehearsalDurationMs: null,
    })
})
it('refuses the unsupported legacy execute command before any rehearsal or evidence directory is created', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ue-recovery-cli-denial-'))
  const output = path.join(dir, 'should-not-exist')
  try {
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        path.join(root, 'scripts/db/restore-drill.ts'),
        '--execute',
        '--output-dir',
        output,
      ],
      { cwd: root, env: process.env, encoding: 'utf8', timeout: 10000 },
    )
    expect(result.error).toBeUndefined()
    expect(result.status, result.stderr).toBe(2)
    expect(result.stderr).toContain('cannot execute or attest a backup restore')
    expect(existsSync(output)).toBe(false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
it('renders an old falsely measured migration report as unmeasured recovery through the actual report CLI', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ue-recovery-report-contract-'))
  const input = path.join(dir, 'legacy.json')
  const output = path.join(dir, 'reports')
  writeFileSync(
    input,
    JSON.stringify({
      drillId: 'synthetic-legacy',
      timestamp: '2026-11-29T10:00:00Z',
      mode: 'execute',
      environment: 'local',
      backupSources: [],
      checks: [],
      timing: { totalDurationMs: 90000, restoreDurationMs: 90000, healthCheckDurationMs: 0 },
      overallStatus: 'pass',
      rtoTarget: '4 hours',
      rtoActual: '90s',
      rpoTarget: '1 hour',
      operator: 'synthetic',
      migrationCount: 1,
      schemaVersion: 1,
    }),
  )
  try {
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        path.join(root, 'scripts/dr/drill-report.ts'),
        '--input',
        input,
        '--output-dir',
        output,
      ],
      { cwd: root, env: process.env, encoding: 'utf8', timeout: 10000 },
    )
    expect(result.error).toBeUndefined()
    expect(result.status, result.stderr).toBe(0)
    const report = JSON.parse(
      readFileSync(path.join(output, 'restore-drill-2026-11-29.json'), 'utf8'),
    )
    expect(report).toMatchObject({
      evidenceClass: 'MIGRATION_REHEARSAL',
      restoreExecuted: false,
      rtoActual: null,
      rpoActual: null,
      readinessState: 'restore-unmeasured',
      migrationRehearsalDurationMs: 90000,
    })
    const markdown = readFileSync(path.join(output, 'restore-drill-2026-11-29.md'), 'utf8')
    expect(markdown).not.toContain('Live RTO measured')
    expect(markdown).toContain('Backup restored | No')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('records evidence-only source checks without database execution or measured recovery', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ue-source-evidence-contract-'))
  const output = path.join(dir, 'reports')
  try {
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        path.join(root, 'scripts/db/restore-drill.ts'),
        '--evidence',
        '--output-dir',
        output,
      ],
      { cwd: root, env: process.env, encoding: 'utf8', timeout: 10000 },
    )
    expect(result.error).toBeUndefined()
    expect([0, 1], result.stderr).toContain(result.status)
    const report = JSON.parse(
      readFileSync(
        path.join(output, 'restore-drill-' + new Date().toISOString().slice(0, 7) + '.json'),
        'utf8',
      ),
    )
    expect(report).toMatchObject({
      mode: 'evidence',
      evidenceClass: 'DOCUMENTATION_ONLY',
      restoreExecuted: false,
      rtoActual: null,
      rpoActual: null,
      timing: { restoreDurationMs: null, migrationRehearsalDurationMs: null },
    })
    expect(report.checks.some((item: { check: string }) => item.check === 'db-connectivity')).toBe(
      false,
    )
    expect(
      report.backupSources.find((item: { type: string }) => item.type === 'pitr'),
    ).toMatchObject({ exists: false, verification: 'UNVERIFIED' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('passes recovery probe arguments and environment values literally without shell execution', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ue-recovery-argv-'))
  const sentinel = path.join(dir, 'must-not-be-created')
  const literal = 'path with spaces; touch "' + sentinel + '"; $(touch "' + sentinel + '")'
  try {
    const result = runRestoreCommand([
      process.execPath, '-e',
      'console.log(JSON.stringify({argument:process.argv[1],environment:process.env.DR_PROBE_VALUE}))',
      literal,
    ], 10000, { ...process.env, DR_PROBE_VALUE: literal })
    expect(result.ok).toBe(true)
    expect(JSON.parse(result.stdout)).toEqual({ argument: literal, environment: literal })
    expect(existsSync(sentinel)).toBe(false)
    expect(restoreCommandAvailable(process.execPath)).toBe(true)
    expect(restoreCommandAvailable(literal)).toBe(false)
    expect(existsSync(sentinel)).toBe(false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('retains a failed recovery probe outcome without returning its credential-bearing output', () => {
  const result = spawnSync(process.execPath, [
    '--import', 'tsx', '-e',
    'const {runRestoreCommand}=require(' + JSON.stringify(path.join(root, 'scripts/db/restore-command.ts')) + ');' +
    'console.log(JSON.stringify(runRestoreCommand([process.execPath,"-e",' +
    JSON.stringify("console.log('synthetic-private-probe-output');console.error('synthetic-private-probe-error');process.exit(7)") + '])))',
  ], { cwd: root, env: process.env, encoding: 'utf8', timeout: 10000 })
  expect(result.error).toBeUndefined()
  expect(result.status).toBe(0)
  expect(result.stderr).toBe('')
  const outcome = JSON.parse(result.stdout)
  expect(outcome).toMatchObject({ ok: false, stdout: '' })
  expect(outcome.durationMs).toBeGreaterThanOrEqual(0)
})
