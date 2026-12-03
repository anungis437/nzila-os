/** Explicit per-case dispatch. Current beforeAll/admission and all current
 * assertions keep their own clients; no environment or shared-client switch. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, lstatSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import pg from 'pg'
import { root } from '../../../scripts/bootstrap-v2/source'

interface FileReference { path: string; sha256: string }
interface ProtocolCase { file: string; fullName: string; profile: string; beforePhase: string; afterPhase: string }
interface CaseBinding { profileId: string; sourceProfile: FileReference; basePreimage: FileReference; operatorCredential: FileReference }
interface BoundConfiguration { version: string; repoRoot: string; applicationReady: false; bindings: CaseBinding[] }
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
function privateBytes(reference: FileReference) {
  assert(isAbsolute(reference.path)); assert.match(reference.sha256, /^[a-f0-9]{64}$/)
  const stat = lstatSync(reference.path); assert(stat.isFile() && (stat.mode & 0o077) === 0)
  const bytes = readFileSync(reference.path); assert.equal(hash(bytes), reference.sha256)
  return bytes
}
async function openState(profileId: string) {
  const configPath = process.env.UE_ADDITIONAL_HISTORICAL_BINDINGS
  const configSha256 = process.env.UE_ADDITIONAL_HISTORICAL_BINDINGS_SHA256
  assert(configPath && configSha256, 'Independent additional historical profile bindings are mandatory before any connection or fixture write')
  const config = JSON.parse(privateBytes({ path: configPath, sha256: configSha256 }).toString()) as BoundConfiguration
  assert.equal(config.version, 'UE_SOURCE_QUALIFIED_ADDITIONAL_CASE_DISPATCH/1'); assert.equal(config.repoRoot, root); assert.equal(config.applicationReady, false)
  const matches = config.bindings.filter(binding => binding.profileId === profileId); assert.equal(matches.length, 1)
  const binding = matches[0]
  const api = await import(pathToFileURL(join(root, 'tooling/scripts/lib/ue-additional-historical-context-v1.mjs')).href)
  const source = api.compileAdditionalDefinition(root), programme = await api.compileAdditionalCommentProgramme(root)
  const profile = api.readAdditionalSourceProfile(source, programme, privateBytes(binding.sourceProfile), binding.sourceProfile.sha256)
  const credential = JSON.parse(privateBytes(binding.operatorCredential).toString()) as { connectionString: string }
  const url = new URL(credential.connectionString); assert.equal(url.hostname, '127.0.0.1'); assert.equal(decodeURIComponent(url.username), 'uev2admin')
  const client = new pg.Client({ connectionString: credential.connectionString }); await client.connect()
  try {
    const context = await api.issueAdditionalCaseContext(source, profile, binding, client, { repoRoot: root, basePreimageBytes: privateBytes(binding.basePreimage), basePreimageSha256: binding.basePreimage.sha256 })
    return { api, source, profile, binding, client, context }
  } catch (error) { await client.end(); throw error }
}
type State = Awaited<ReturnType<typeof openState>>
const states = new Map<string, Promise<State>>()
export interface AdditionalCaseHandle {
  readonly client: pg.Client
  readonly fullName: string
  readonly releasedAfter: readonly Record<string, unknown>[]
  readonly sourceProfile: unknown
  asProtectedInstaller<T>(work: (client: pg.Client) => Promise<T>): Promise<T>
  prepareReminderConflict(parameters: { organizationId: string; sourceId: string }): Promise<unknown>
  measurePublishedSource(purpose: 'convergence' | 'declared'): Promise<unknown>
  partitionPublishedConvergence(phase: string, findings: readonly unknown[]): { residual: unknown[]; protocol: unknown[]; residualKeys: string[] }
}
/** Exact original fullName is passed by the test registration, never guessed
 * from a missing relation, database error, caller flag or current receipt. */
export async function withAdditionalHistoricalCase<T>(file: string, fullName: string, work: (handle: AdditionalCaseHandle) => Promise<T>) {
  const api = await import(pathToFileURL(join(root, 'tooling/scripts/lib/ue-additional-historical-context-v1.mjs')).href)
  const source = api.compileAdditionalDefinition(root)
  const matches = (source.definition.cases as ProtocolCase[]).filter(row => row.file === file && row.fullName === fullName); assert.equal(matches.length, 1)
  const spec = matches[0]
  let promise = states.get(spec.profile)
  if (!promise) { promise = openState(spec.profile).catch(error => { states.delete(spec.profile); throw error }); states.set(spec.profile, promise) }
  const state = await promise
  await state.api.verifyAdditionalCasePhase(state.context, file, fullName, state.client, 'before')
  const result = await work({ client: state.client, fullName, releasedAfter: state.source.releasedAfter, sourceProfile: state.profile.artifact,
    asProtectedInstaller: operation => state.api.withAdditionalProtectedInstaller(state.context, file, fullName, state.client, operation),
    prepareReminderConflict: parameters => state.api.prepareAdditionalReminderConflict(state.context, file, fullName, state.client, parameters),
    measurePublishedSource: purpose => state.api.measureAdditionalPublishedSource(state.context, file, fullName, state.client, purpose),
    partitionPublishedConvergence: (phase, findings) => state.api.partitionAdditionalConvergence(state.context, file, fullName, state.client, phase, findings),
  })
  await state.api.verifyAdditionalCasePhase(state.context, file, fullName, state.client, 'after')
  return result
}
/** End only this helper's clients. Evidence databases/roles/containers remain. */
export async function closeAdditionalHistoricalCases() {
  const results = await Promise.allSettled([...states.values()].map(async promise => {
    const state = await promise
    try { await state.api.closeAdditionalHistoricalContext(state.context) } finally { await state.client.end() }
  }))
  states.clear()
  const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected')
  if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Additional historical clients did not all close')
}
