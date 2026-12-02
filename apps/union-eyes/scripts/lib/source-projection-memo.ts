/** Reuse only pure source compilation, keyed by every exact input byte.
 * No database observations or admission verdicts enter this bounded memo.
 * Snapshots isolate asynchronous input changes and returned caller mutations.
 */
import { createHash } from 'node:crypto'
import { types } from 'node:util'

export function sourceProjectionMemo<Inputs extends readonly unknown[], Result>(
  compile: (...inputs: Inputs) => Promise<Result>,
): (...inputs: Inputs) => Promise<Result> {
  // A frozen dense array of string values has immutable JSON bytes. Reject
  // accessors, proxies, custom prototypes and serialization hooks before reuse.
  // Weak keys retain no source arrays; only their fingerprints are reused.
  const sourceFingerprints = new WeakMap<readonly string[], string>()
  const fingerprint = (source: unknown): string | undefined => {
    if (!Array.isArray(source) || !Object.isFrozen(source) || types.isProxy(source) ||
        Object.getPrototypeOf(source) !== Array.prototype || 'toJSON' in source) return
    const retained = sourceFingerprints.get(source)
    if (retained) return retained
    const descriptors = Object.getOwnPropertyDescriptors(source)
    if (Reflect.ownKeys(source).length !== source.length + 1) return
    for (let index = 0; index < source.length; index++) {
      const property = descriptors[String(index)]
      if (!property || !('value' in property) || typeof property.value !== 'string') return
    }
    const digest = createHash('sha256').update(JSON.stringify([source])).digest('hex')
    sourceFingerprints.set(source, digest)
    return digest
  }
  const entries = new Map<string, Promise<Result>>()
  const sizes = new Map<string, number>()
  let retainedBytes = 0
  const discard = (key: string) => {
    entries.delete(key)
    retainedBytes -= sizes.get(key) ?? 0
    sizes.delete(key)
  }
  const trim = () => {
    // Retain the complete family of source scopes without retaining unbounded
    // alternate source versions. Pending work is also bounded by entry count.
    while (entries.size > 64 || retainedBytes > 8 * 1024 * 1024)
      discard(entries.keys().next().value!)
  }
  return async (...inputs) => {
    const first = fingerprint(inputs[0])
    // Keep remaining argument indices intact for JSON serialization hooks.
    // Mutable or unsupported inputs retain the original full-byte key path.
    const key = first === undefined
      ? createHash('sha256').update(JSON.stringify(inputs)).digest('hex')
      : 'frozen-source/1:' + first + ':' + createHash('sha256')
        .update(JSON.stringify([null, ...inputs.slice(1)])).digest('hex')
    let pending = entries.get(key)
    if (pending) {
      entries.delete(key)
      entries.set(key, pending)
    } else {
      // Bind current input bytes synchronously; copy only a miss before work starts.
      const snapshot = structuredClone(inputs)
      pending = Promise.resolve().then(() => compile(...snapshot)).then(value => {
        if (entries.get(key) === pending) {
          const bytes = Buffer.byteLength(JSON.stringify(value))
          sizes.set(key, bytes)
          retainedBytes += bytes
          trim()
        }
        return value
      }).catch(error => {
        if (entries.get(key) === pending) discard(key)
        throw error
      })
      entries.set(key, pending)
      trim()
    }
    return structuredClone(await pending)
  }
}
