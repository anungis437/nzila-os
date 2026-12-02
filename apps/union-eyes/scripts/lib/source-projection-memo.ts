/** Reuse only pure source compilation, keyed by every exact input byte.
 * No database observations or admission verdicts enter this bounded memo.
 * Snapshots isolate asynchronous input changes and returned caller mutations.
 */
import { createHash } from 'node:crypto'

export function sourceProjectionMemo<Inputs extends readonly unknown[], Result>(
  compile: (...inputs: Inputs) => Promise<Result>,
): (...inputs: Inputs) => Promise<Result> {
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
    const key = createHash('sha256').update(JSON.stringify(inputs)).digest('hex')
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
