/**
 * The synthetic dataset is written only to a database that is disposable by construction.
 *
 * "Disposable" is not a claim a caller makes; it is a property this check can verify from the connection itself:
 *   - the server is on the loopback interface (an owned local container or a CI service), never a managed or remote host;
 *   - the database is an owned native clone (`ue_native_*`, created from a template by scripts/runtime/native-canonical-fixture.ts and
 *     dropped by it), whose name the caller also repeats, exactly, as confirmation;
 *   - the process is not running in a production or staging runtime mode.
 * Anything else is refused before a connection is opened. There is deliberately no override flag.
 */
export class DisposableTargetRefusedError extends Error {
  constructor(readonly reason: string) {
    super(`Refusing to provision synthetic data: ${reason}`)
    this.name = 'DisposableTargetRefusedError'
  }
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
const DISPOSABLE_DATABASE = /^ue_native_[a-z0-9_]{1,54}$/
const FORBIDDEN_MODES = /^(prod|production|staging|stage|preprod|pilot-live|live)$/i

export interface DisposableTarget {
  database: string
  host: string
}

export function assertDisposableTarget(
  databaseUrl: string | undefined,
  options: { confirmDatabase?: string; env?: Record<string, string | undefined> } = {},
): DisposableTarget {
  const env = options.env ?? process.env
  if (!databaseUrl) throw new DisposableTargetRefusedError('no database URL was given')
  let url: URL
  try {
    url = new URL(databaseUrl)
  } catch {
    throw new DisposableTargetRefusedError('the database URL is not a URL')
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new DisposableTargetRefusedError('only PostgreSQL URLs are accepted')
  if (!LOOPBACK.has(url.hostname)) throw new DisposableTargetRefusedError('the database server is not on the loopback interface')
  if (url.searchParams.has('host')) throw new DisposableTargetRefusedError('a host override in the query string is not accepted')
  const database = decodeURIComponent(url.pathname.slice(1))
  if (!DISPOSABLE_DATABASE.test(database)) throw new DisposableTargetRefusedError('the database is not an owned native clone (ue_native_*)')
  if (options.confirmDatabase !== database) throw new DisposableTargetRefusedError('the confirmation does not name the target database exactly')
  if (env.NODE_ENV === 'production') throw new DisposableTargetRefusedError('NODE_ENV is production')
  for (const key of ['UE_RUNTIME_MODE', 'UE_DEPLOYMENT_ENVIRONMENT', 'APP_ENV', 'DEPLOY_ENV']) {
    const value = env[key]
    if (value && FORBIDDEN_MODES.test(value.trim())) throw new DisposableTargetRefusedError(`${key} names a non-disposable environment`)
  }
  return { database, host: url.hostname }
}
