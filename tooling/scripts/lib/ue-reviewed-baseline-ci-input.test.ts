import { it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { decodeReviewedBaselineInput } from './ue-reviewed-baseline-ci-input'
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
function fixture() {
  const plain = { manifest: 'controlled manifest bytes', metadata: 'controlled metadata bytes', roles: 'controlled role source bytes' }
  const expected = Object.fromEntries(Object.entries(plain).map(([name, value]) => [name, hash(value)])) as Record<keyof typeof plain, string>
  const value: Record<string, unknown> = { version: 'UE_REVIEWED_BASELINE_CI_INPUT/1', ...Object.fromEntries(Object.entries(plain).map(([name, value]) => [name + 'Base64', Buffer.from(value).toString('base64')])) }
  const run = () => decodeReviewedBaselineInput(JSON.stringify(value), expected)
  return { plain, expected, value, run }
}
it('returns only exact source-pinned decoded bytes without a source witness or extra payload fields', () => {
  const f = fixture(), actual = f.run()
  assert.deepEqual(Object.keys(actual).sort(), ['manifest', 'metadata', 'roles'])
  for (const name of ['manifest', 'metadata', 'roles'] as const) assert.equal(actual[name].toString(), f.plain[name])
})
for (const mode of ['missing', 'extra', 'wrong-version', 'malformed-base64', 'noncanonical-base64', 'changed-metadata', 'changed-roles', 'changed-manifest', 'oversize'] as const)
it(`refuses ${mode} private input without echoing its bytes`, () => {
  const f = fixture()
  if (mode === 'missing') delete f.value.metadataBase64
  if (mode === 'extra') f.value.privateKey = 'synthetic private extra field'
  if (mode === 'wrong-version') f.value.version = 'other'
  if (mode === 'malformed-base64') f.value.rolesBase64 = '!not-base64!'
  if (mode === 'noncanonical-base64') f.value.rolesBase64 += '\n'
  if (mode === 'changed-metadata') f.value.metadataBase64 = Buffer.from('private changed metadata contents').toString('base64')
  if (mode === 'changed-roles') f.value.rolesBase64 = Buffer.from('private changed role contents').toString('base64')
  if (mode === 'changed-manifest') f.value.manifestBase64 = Buffer.from('private changed manifest contents').toString('base64')
  if (mode === 'oversize') f.value.metadataBase64 = 'a'.repeat(42 * 1024)
  assert.throws(f.run, error => error instanceof Error && /^UE_BASELINE_INPUT_[A-Z0-9_]+$/.test(error.message) && !error.message.includes('private changed'))
})
