/** The fixed original six files alone use their independently qualified legacy clones.
 * Mixed current/historical files retain CURRENT and open separate additional handles. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, lstatSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
interface BoundFile { path: string; sha256: string }
const root = resolve(__dirname, '../../../..')
function read(reference: BoundFile) {
  assert(isAbsolute(reference.path)); assert.match(reference.sha256, /^[a-f0-9]{64}$/)
  const stat = lstatSync(reference.path); assert(stat.isFile() && (stat.mode & 0o077) === 0)
  const bytes = readFileSync(reference.path)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), reference.sha256)
  return JSON.parse(bytes.toString())
}
export async function installHistoricalNativeCaseDispatch(file: string | undefined) {
  const configPath = process.env.UE_NATIVE_HISTORICAL_CASE_BINDINGS
  const configSha = process.env.UE_NATIVE_HISTORICAL_CASE_BINDINGS_SHA256
  if (!configPath && !configSha) return () => {}
  assert(configPath && configSha && file, 'Complete historical dispatch binding is required')
  const config = read({ path: configPath, sha256: configSha })
  assert.equal(config.repoRoot, root)
  const api = await import(pathToFileURL(resolve(root, 'tooling/scripts/lib/ue-historical-native-bindings.mjs')).href)
  const binding = api.assertHistoricalNativeDispatch(config, file.replaceAll('\\', '/').split('/').at(-1))
  if (!binding) return () => {}
  const credential = read(binding.operatorCredential) as { connectionString: string }
  const profile = read(binding.caseProfile)
  const url = new URL(credential.connectionString)
  assert.equal(url.hostname, '127.0.0.1'); assert.equal(decodeURIComponent(url.username), 'uev2admin')
  assert.equal(decodeURIComponent(url.pathname.slice(1)), profile.cloneDatabase)
  const maintenance = new URL(url); maintenance.pathname = '/postgres'
  const changed: Record<string, string | undefined> = {
    UE_AUTHORITY_COMBINED_URL: url.toString(), UE_CENSUS_URL: url.toString(), UE_AUTHORITY_PG_URL: maintenance.toString(),
    DATABASE_URL: url.toString(), SYSTEM_DATABASE_URL: url.toString(), UE_CANONICAL_BOOTSTRAP_V2: '0',
    UE_HISTORICAL_CASE_PROFILE_PATH: binding.caseProfile.path, UE_HISTORICAL_CASE_PROFILE_SHA256: binding.caseProfile.sha256,
    UE_NATIVE_TEMPLATE_URL: undefined, UE_NATIVE_OPERATOR_URL: undefined, UE_NATIVE_RUNTIME_URL: undefined,
    UE_NATIVE_SYSTEM_URL: undefined, AUTH_DATABASE_URL: undefined, AUTH_SYSTEM_DATABASE_URL: undefined,
  }
  const prior = Object.fromEntries(Object.keys(changed).map(key => [key, process.env[key]]))
  for (const [key, value] of Object.entries(changed)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
  return () => { for (const [key, value] of Object.entries(prior)) { if (value === undefined) delete process.env[key]; else process.env[key] = value } }
}
