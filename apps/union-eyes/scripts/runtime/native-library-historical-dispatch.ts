/** Named legacy library fixture, disjoint from CURRENT and the original54/additional12 cohorts. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, lstatSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type pg from 'pg'
import { root } from '../bootstrap-v2/source'
interface Reference { path: string; sha256: string }
export interface EnhancedLibraryContext {
  readonly mode: 'SOURCE_QUALIFIED_LEGACY_LIBRARY'
  readonly cohort: 'ENHANCED_RBAC_LIBRARY_0076_26'
  readonly cases: 26
  readonly applicationReady: false
}
const api = () => import(pathToFileURL(path.join(root, 'tooling/scripts/lib/ue-historical-library-native-v1.mjs')).href)
function bindingReference(): Reference {
  const file = process.env.UE_ENHANCED_LIBRARY_BINDING_PATH, digest = process.env.UE_ENHANCED_LIBRARY_BINDING_SHA256
  assert(file && path.isAbsolute(file) && digest && /^[a-f0-9]{64}$/.test(digest), 'Independent26 library binding is mandatory')
  const stat = lstatSync(file); assert(stat.isFile() && (stat.mode & 0o077) === 0)
  assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'), digest)
  return { path: file, sha256: digest }
}
/** Called after CURRENT allocation, before importing exactly this one library file. No flag selects a weaker context. */
export async function installLibraryHistoricalNativeCaseDispatch(testPath: string): Promise<() => Promise<void>> {
  if (path.basename(testPath) !== 'enhanced-rbac.postgres.test.ts') return async () => undefined
  const reference = bindingReference(), source = await api(), cohort = source.readEnhancedLibraryCohort(root)
  const binding = JSON.parse(readFileSync(reference.path, 'utf8'))
  source.assertEnhancedLibraryBinding(binding, cohort, binding.operatorUrl)
  const previous = process.env.UE_AUTHORITY_COMBINED_URL
  process.env.UE_AUTHORITY_COMBINED_URL = binding.operatorUrl
  return async () => {
    try { await source.cleanupEnhancedLibraryClone({ repoRoot: root, bindingReference: reference }) }
    finally {
      if (previous === undefined) delete process.env.UE_AUTHORITY_COMBINED_URL
      else process.env.UE_AUTHORITY_COMBINED_URL = previous
    }
  }
}
/** Admission runs before any organization/member/role fixture write. */
export async function qualifyNativeEnhancedLibrary(client: pg.Client, operatorUrl: string): Promise<EnhancedLibraryContext> {
  const source = await api()
  return source.qualifyEnhancedLibraryContext(client, { repoRoot: root, operatorUrl, bindingReference: bindingReference() })
}
export async function assertNativeEnhancedLibraryCase(context: EnhancedLibraryContext, fullName: string | undefined, role: string): Promise<void> {
  const source = await api()
  source.assertEnhancedLibraryCase(context, fullName, role)
}
export async function assertNativeEnhancedLibrarySourceUnchanged(context: EnhancedLibraryContext, client: pg.Client): Promise<void> {
  const source = await api()
  await source.assertEnhancedLibrarySourceUnchanged(context, client)
}
