/**
 * Argument and target checks for the synthetic national runner (./synthetic-national.ts), kept free of side effects so they can be tested.
 *
 * The runner never writes to the database it is given. It is given a TEMPLATE, which must be a loopback PostgreSQL server (an owned local
 * container), and it writes only into a fresh `ue_native_*` clone of that template, which it then checks with assertDisposableTarget before
 * any write. A remote, managed or production-looking target is refused here, before a connection is opened.
 */
import { DisposableTargetRefusedError } from './disposable-target'
import { SYNTHETIC_PROFILES, normalizeSeed, type SyntheticProfile } from './synthetic-dataset'

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
const FORBIDDEN_MODES = /^(prod|production|staging|stage|preprod|pilot-live|live)$/i

export interface RunnerArguments {
  command: 'plan' | 'apply'
  seed: string
  profile: SyntheticProfile
  templateUrl?: string
  keep: boolean
}

export function parseRunnerArguments(argv: readonly string[]): RunnerArguments {
  const option = (name: string) => {
    const index = argv.indexOf(`--${name}`)
    return index >= 0 ? argv[index + 1] : undefined
  }
  const command = argv[0]
  if (command !== 'plan' && command !== 'apply') throw new Error('usage: synthetic-national.ts plan|apply --seed <seed> [--profile national|ci]')
  const seedValue = option('seed')
  if (!seedValue) throw new Error('--seed is required')
  const profileName = option('profile') ?? 'national'
  const profile = SYNTHETIC_PROFILES[profileName]
  if (!profile) throw new Error('--profile must be national or ci')
  const templateUrl = option('template-url')
  if (command === 'apply' && !templateUrl) throw new Error('--template-url (a loopback template database) is required')
  return { command, seed: normalizeSeed(seedValue), profile, templateUrl, keep: argv.includes('--keep') }
}

/** The template the runner clones: loopback PostgreSQL only, outside a production or staging runtime mode. */
export function assertTemplateTarget(templateUrl: string, env: Record<string, string | undefined> = process.env): void {
  let url: URL
  try {
    url = new URL(templateUrl)
  } catch {
    throw new DisposableTargetRefusedError('the template URL is not a URL')
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new DisposableTargetRefusedError('only PostgreSQL URLs are accepted')
  if (!LOOPBACK.has(url.hostname)) throw new DisposableTargetRefusedError('the template server is not on the loopback interface')
  if (url.searchParams.size) throw new DisposableTargetRefusedError('query-string options on the template URL are not accepted')
  if (env.NODE_ENV === 'production') throw new DisposableTargetRefusedError('NODE_ENV is production')
  for (const key of ['UE_RUNTIME_MODE', 'UE_DEPLOYMENT_ENVIRONMENT', 'APP_ENV', 'DEPLOY_ENV']) {
    const value = env[key]
    if (value && FORBIDDEN_MODES.test(value.trim())) throw new DisposableTargetRefusedError(`${key} names a non-disposable environment`)
  }
}
