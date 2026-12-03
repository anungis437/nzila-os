/** Actual CLI file boundary with explicit mocked workload/connection; this is not HTTP load evidence. */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, statSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import pg from 'pg'
import { afterEach, expect, it, vi } from 'vitest'
import { runEnterpriseLoadCommand } from './enterprise-load-cli'
import * as workload from './enterprise-authenticated-load'
import { ENTERPRISE_LOAD_PROFILES } from './enterprise-load-profiles'
import { planEnterprisePrincipals } from './enterprise-principal-fixture'
import { buildSyntheticDataset, NATIONAL_PROFILE } from '../provisioning/synthetic-dataset'

afterEach(() => vi.restoreAllMocks())
function harness(directory: string) {
  const profile = ENTERPRISE_LOAD_PROFILES[0]
  const seed = 'synthetic-authentication-journal'
  const dataset = buildSyntheticDataset(seed, NATIONAL_PROFILE)
  const provenance = {
    candidateSha: 'a'.repeat(40),
    sourceSnapshotDigest: 'b'.repeat(64),
    sourcePlanDigest: 'c'.repeat(64),
  }
  const context = path.join(directory, 'context.json'),
    state = path.join(directory, 'state.json'),
    report = path.join(directory, 'report.json')
  writeFileSync(
    context,
    JSON.stringify({
      origin: 'http://127.0.0.1:43210',
      nextPid: process.pid,
      ownedCloneUrl:
        'postgresql://owner:private-owner-password@127.0.0.1:55476/ue_native_auth_journal',
      runtimeUrl:
        'postgresql://runtime:private-runtime-password@127.0.0.1:55476/ue_native_auth_journal',
      authUrl: 'postgresql://auth:private-auth-password@127.0.0.1:55476/ue_native_auth_journal',
      confirmDatabase: 'ue_native_auth_journal',
      seed,
      profile: profile.id,
      mfaEncryptionKey: 'd'.repeat(64),
      sourceProvenance: provenance,
    }),
    { mode: 0o600 },
  )
  writeFileSync(
    state,
    JSON.stringify({
      status: 'FIXTURE_PREPARED_HTTP_UNEXECUTED',
      caseModel: 'primary_claim',
      datasetTag: dataset.tag,
      profile: profile.id,
      principalPlanDigest: planEnterprisePrincipals(dataset, profile.concurrency).digest,
      password: 'private-password-synthetic',
      mfaSecret: 'private-mfa-secret',
      sourceProvenance: provenance,
    }),
    { mode: 0o600 },
  )
  return {
    report,
    journal: report + '.authentication.jsonl',
    argv: ['run', '--context-file', context, '--state-file', state, '--report-file', report],
  }
}
it('retains safe429 and failure evidence before a report exists, even when the workload aborts', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'ue-auth-failed-command-'))
  try {
    const files = harness(directory)
    vi.spyOn(pg.Client.prototype, 'connect').mockImplementation(async () => undefined)
    const end = vi.spyOn(pg.Client.prototype, 'end').mockImplementation(async () => undefined)
    vi.spyOn(workload, 'runEnterpriseAuthenticatedLoad').mockImplementation(async (input) => {
      assert.ok(input.authentication)
      input.authentication.observe({
        principalDigest: 'e'.repeat(64),
        stage: 'login',
        attempt: 1,
        status: 429,
        elapsedMs: 5,
        retryAfterMs: 3_600_000,
        waitMs: 0,
        retryScheduled: false,
      })
      throw Object.assign(new Error('private-password-synthetic and private-mfa-secret'), {
        code: 'AUTH_TEST_REFUSED',
      })
    })
    await expect(runEnterpriseLoadCommand(files.argv)).rejects.toMatchObject({
      code: 'AUTH_TEST_REFUSED',
    })
    expect(end).toHaveBeenCalledOnce()
    expect(existsSync(files.report)).toBe(false)
    expect(statSync(files.journal).mode & 0o077).toBe(0)
    const text = readFileSync(files.journal, 'utf8')
    const rows = text
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(rows).toEqual([
      expect.objectContaining({
        kind: 'AUTHENTICATION_ATTEMPT',
        stage: 'login',
        status: 429,
        retryScheduled: false,
      }),
      { kind: 'RUN_ABORTED', acceptanceClaim: false, code: 'AUTH_TEST_REFUSED' },
    ])
    for (const secret of [
      'private-password',
      'private-mfa',
      'postgresql:',
      'nzila_session',
      'd'.repeat(64),
    ])
      expect(text).not.toContain(secret)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
it('refuses an existing report before starting another workload or replacing its evidence', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'ue-auth-existing-report-'))
  try {
    const files = harness(directory)
    writeFileSync(files.report, 'preserved previous evidence', { mode: 0o600 })
    vi.spyOn(pg.Client.prototype, 'connect').mockImplementation(async () => undefined)
    vi.spyOn(pg.Client.prototype, 'end').mockImplementation(async () => undefined)
    const run = vi.spyOn(workload, 'runEnterpriseAuthenticatedLoad')
    await expect(runEnterpriseLoadCommand(files.argv)).rejects.toThrow(
      'WORKLOAD_REPORT_ALREADY_EXISTS',
    )
    expect(run).not.toHaveBeenCalled()
    expect(existsSync(files.journal)).toBe(false)
    expect(readFileSync(files.report, 'utf8')).toBe('preserved previous evidence')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
