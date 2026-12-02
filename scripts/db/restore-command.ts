/** Recovery probes execute an executable and literal arguments, never shell text. */
import { execFileSync } from 'node:child_process'

export function restoreCommandAvailable(command: string): boolean {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [command], {
      stdio: 'ignore',
      timeout: 30_000,
    })
    return true
  } catch {
    return false
  }
}

export function runRestoreCommand(
  command: readonly [string, ...string[]],
  timeout = 30_000,
  env: NodeJS.ProcessEnv = process.env,
): { stdout: string; ok: boolean; durationMs: number } {
  const start = Date.now()
  try {
    const stdout = execFileSync(command[0], command.slice(1), {
      encoding: 'utf8', timeout, env, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
    return { stdout, ok: true, durationMs: Date.now() - start }
  } catch {
    // Probe errors can contain database credentials; return only the failed outcome.
    return { stdout: '', ok: false, durationMs: Date.now() - start }
  }
}
