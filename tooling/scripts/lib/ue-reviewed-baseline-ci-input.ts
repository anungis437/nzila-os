import { createHash } from 'node:crypto'
const VERSION = 'UE_REVIEWED_BASELINE_CI_INPUT/1'
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
function refuse(condition: unknown, code: string): asserts condition { if (!condition) throw Error(code) }
function object(value: unknown): Record<string, unknown> {
  refuse(value && typeof value === 'object' && !Array.isArray(value), 'UE_BASELINE_INPUT_OBJECT_REQUIRED')
  return value as Record<string, unknown>
}
export function decodeReviewedBaselineInput(input: string, expected: { manifest: string; metadata: string; roles: string }) {
  refuse(Buffer.byteLength(input) <= 40 * 1024, 'UE_BASELINE_INPUT_SIZE_REFUSED')
  const value = object(JSON.parse(input))
  refuse(JSON.stringify(Object.keys(value).sort()) === JSON.stringify(['manifestBase64', 'metadataBase64', 'rolesBase64', 'version']), 'UE_BASELINE_INPUT_FIELDS_REQUIRED')
  refuse(value.version === VERSION, 'UE_BASELINE_INPUT_VERSION_REQUIRED')
  const decoded: Record<string, Buffer> = {}
  for (const name of ['manifest', 'metadata', 'roles'] as const) {
    const encoded = value[name + 'Base64']
    refuse(typeof encoded === 'string' && encoded.length > 0, 'UE_BASELINE_INPUT_BASE64_REQUIRED')
    const bytes = Buffer.from(encoded, 'base64')
    refuse(bytes.toString('base64') === encoded, 'UE_BASELINE_INPUT_CANONICAL_BASE64_REQUIRED')
    refuse(sha(bytes) === expected[name], 'UE_BASELINE_INPUT_SOURCE_DIGEST_REFUSED')
    decoded[name] = bytes
  }
  return decoded
}
