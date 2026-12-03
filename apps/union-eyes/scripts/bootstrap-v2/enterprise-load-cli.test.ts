import { mkdtempSync, writeFileSync, chmodSync, symlinkSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { readPrivateWorkloadJson, runEnterpriseLoadCommand } from './enterprise-load-cli'

it('accepts only bounded owner-only regular harness files, refusing a shared credential file or symlink', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'ue-enterprise-private-contract-'))
  try {
    const file = path.join(directory, 'context.json'),
      link = path.join(directory, 'link.json')
    writeFileSync(file, '{"synthetic":true}', { mode: 0o600 })
    expect(readPrivateWorkloadJson(file)).toEqual({ synthetic: true })
    chmodSync(file, 0o644)
    expect(() => readPrivateWorkloadJson(file)).toThrow(/OWNER_ONLY/)
    chmodSync(file, 0o600)
    symlinkSync(file, link)
    expect(() => readPrivateWorkloadJson(link)).toThrow(/REGULAR/)
    writeFileSync(file, ' '.repeat(65537))
    expect(() => readPrivateWorkloadJson(file)).toThrow(/BOUNDED/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('has an invocable command boundary which refuses remote/staging contexts before any database connection', async () => {
  await expect(runEnterpriseLoadCommand([])).rejects.toThrow(/COMMAND/)
  const directory = mkdtempSync(path.join(os.tmpdir(), 'ue-enterprise-command-contract-'))
  try {
    const file = path.join(directory, 'context.json')
    writeFileSync(file, JSON.stringify({ origin: 'https://staging.example.test' }), { mode: 0o600 })
    await expect(
      runEnterpriseLoadCommand([
        'prepare',
        '--context-file',
        file,
        '--state-file',
        path.join(directory, 'state.json'),
      ]),
    ).rejects.toThrow(/Disposable HTTP/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
