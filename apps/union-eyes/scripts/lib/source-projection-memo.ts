/** Reuse only pure source compilation, keyed by every exact JSON input byte.
 * No database observations or admission verdicts enter this bounded memo.
 * Snapshots isolate asynchronous input changes and returned caller mutations.
 */
import { deflateRawSync } from 'node:zlib'
import { types } from 'node:util'

const MAX_ENTRIES = 64
const MAX_RESULT_BYTES = 8 * 1024 * 1024
const MAX_KEY_BYTES = 2 * 1024 * 1024
const MAX_RETAINED_KEY_BYTES = 8 * 1024 * 1024
const MAX_PENDING_BYTES = 32 * 1024 * 1024
const MAX_ENCODING_BYTES = 32 * 1024 * 1024

interface SourceFingerprint { key: string | undefined; snapshotBytes: number }

// Tags distinguish literal JSON from its lossless compressed representation.
// UTF-16 storage accounting also bounds ordinary one-byte JavaScript strings.
function exactKey(json: string): string | undefined {
  if (json.length * 2 > MAX_ENCODING_BYTES) return
  const key = json.length <= 4096 ? 'json/1:' + json
    : 'deflate/1:' + deflateRawSync(json, { level: 1 }).toString('base64')
  return key.length * 2 <= MAX_KEY_BYTES ? key : undefined
}

/** Conservative cache-owned snapshot allowance. Non-JSON shapes, accessors and
 * proxies are compiled without retention; JSON bytes alone cannot bound them.
 * This reads descriptors without invoking serialization hooks or getters. */
function snapshotAllowance(value: unknown, budget = MAX_PENDING_BYTES): number | undefined {
  let bytes = 0
  const seen = new Set<object>()
  const visit = (item: unknown, depth: number): boolean => {
    bytes += 32
    if (bytes > budget || depth > 256) return false
    if (item === null || item === undefined || typeof item === 'boolean' || typeof item === 'number') return true
    if (typeof item === 'string') { bytes += item.length * 2; return bytes <= budget }
    if (typeof item !== 'object' || types.isProxy(item) || seen.has(item) || 'toJSON' in item) return false
    const array = Array.isArray(item)
    if (Object.getPrototypeOf(item) !== (array ? Array.prototype : Object.prototype) && Object.getPrototypeOf(item) !== null) return false
    seen.add(item)
    const descriptors = Object.getOwnPropertyDescriptors(item)
    if (array && Reflect.ownKeys(item).length !== item.length + 1) return false
    for (const key of Reflect.ownKeys(descriptors)) {
      if (array && key === 'length') continue
      if (typeof key !== 'string') return false
      const property = descriptors[key]
      if (!property.enumerable || !('value' in property)) return false
      bytes += 32 + key.length * 2
      if (bytes > budget || !visit(property.value, depth + 1)) return false
    }
    seen.delete(item)
    return true
  }
  return visit(value, 0) ? bytes : undefined
}

export function sourceProjectionMemo<Inputs extends readonly unknown[], Result>(
  compile: (...inputs: Inputs) => Promise<Result>,
): (...inputs: Inputs) => Promise<Result> {
  // Weak keys retain no caller arrays. Reset the weak epoch before either
  // fingerprint count or retained key bytes can grow past the cache allowance.
  let sourceFingerprints = new WeakMap<readonly string[], SourceFingerprint>()
  let fingerprintCount = 0, fingerprintBytes = 0
  const fingerprint = (source: unknown): SourceFingerprint | undefined => {
    if (!Array.isArray(source) || types.isProxy(source) || !Object.isFrozen(source) ||
        Object.getPrototypeOf(source) !== Array.prototype || 'toJSON' in source) return
    const retained = sourceFingerprints.get(source)
    if (retained) return retained
    const descriptors = Object.getOwnPropertyDescriptors(source)
    if (Reflect.ownKeys(source).length !== source.length + 1) return
    for (let index = 0; index < source.length; index++) {
      const property = descriptors[String(index)]
      if (!property || !('value' in property) || typeof property.value !== 'string') return
    }
    const json = JSON.stringify([source])
    const value = { key: exactKey(json), snapshotBytes: json.length * 2 + source.length * 64 + 64 }
    const bytes = (value.key?.length ?? 0) * 2 + 64
    if (fingerprintCount >= MAX_ENTRIES || fingerprintBytes + bytes > MAX_RETAINED_KEY_BYTES) {
      sourceFingerprints = new WeakMap(); fingerprintCount = 0; fingerprintBytes = 0
    }
    sourceFingerprints.set(source, value); fingerprintCount++; fingerprintBytes += bytes
    return value
  }
  interface Group { key: string; keyBytes: number; values: Map<string, Entry>; owner: Map<string, Group> }
  interface Entry { group: Group; selector: string; pending: Promise<Result>; keyBytes: number; pendingBytes: number; resultBytes: number }
  // Keep a large immutable SQL key once per source group, rather than copying
  // its bytes into every scope key. The two maps are distinct key namespaces.
  const frozenGroups = new Map<string, Group>(), wholeGroups = new Map<string, Group>()
  const entries = new Set<Entry>()
  let retainedKeyBytes = 0, retainedPendingBytes = 0, retainedResultBytes = 0
  const discard = (entry: Entry) => {
    if (!entries.delete(entry)) return
    entry.group.values.delete(entry.selector)
    retainedKeyBytes -= entry.keyBytes; retainedPendingBytes -= entry.pendingBytes; retainedResultBytes -= entry.resultBytes
    if (!entry.group.values.size) {
      entry.group.owner.delete(entry.group.key); retainedKeyBytes -= entry.group.keyBytes
    }
  }
  const trim = () => {
    while (entries.size > MAX_ENTRIES || retainedKeyBytes > MAX_RETAINED_KEY_BYTES ||
        retainedPendingBytes > MAX_PENDING_BYTES || retainedResultBytes > MAX_RESULT_BYTES)
      discard(entries.values().next().value!)
  }
  return async (...inputs) => {
    const first = fingerprint(inputs[0])
    // Keep remaining argument indices intact for JSON serialization hooks.
    const selector = first ? exactKey(JSON.stringify([null, ...inputs.slice(1)])) : ''
    const groupKey = first ? first.key : exactKey(JSON.stringify(inputs))
    const remainderBytes = groupKey === undefined || selector === undefined ? undefined
      : snapshotAllowance(first ? inputs.slice(1) : inputs)
    const snapshotBytes = remainderBytes === undefined ? undefined : remainderBytes + (first?.snapshotBytes ?? 0)
    const admissible = groupKey !== undefined && selector !== undefined && snapshotBytes !== undefined && snapshotBytes <= MAX_PENDING_BYTES
    const owner = first ? frozenGroups : wholeGroups
    let group = admissible ? owner.get(groupKey) : undefined
    let current = group?.values.get(selector!)
    if (current) {
      entries.delete(current); entries.add(current)
    } else {
      // Bind the snapshot synchronously. Work too large or opaque for this
      // cache still compiles for its caller, without retaining a cache entry.
      const snapshot = structuredClone(inputs)
      if (!admissible) return structuredClone(await Promise.resolve().then(() => compile(...snapshot)))
      if (!group) {
        group = { key: groupKey!, keyBytes: groupKey!.length * 2 + 64, values: new Map(), owner }
        owner.set(groupKey!, group); retainedKeyBytes += group.keyBytes
      }
      const selectedGroup = group, selectedKey = selector!
      const pending: Promise<Result> = Promise.resolve().then(() => compile(...snapshot)).then(value => {
        const entry = selectedGroup.values.get(selectedKey)
        if (entry?.pending === pending) {
          retainedPendingBytes -= entry.pendingBytes; entry.pendingBytes = 0
          const bytes = Buffer.byteLength(JSON.stringify(value))
          entry.resultBytes = bytes; retainedResultBytes += bytes; trim()
        }
        return value
      }).catch(error => {
        const entry = selectedGroup.values.get(selectedKey)
        if (entry?.pending === pending) discard(entry)
        throw error
      })
      current = { group, selector: selectedKey, pending, keyBytes: selectedKey.length * 2 + 64, pendingBytes: snapshotBytes!, resultBytes: 0 }
      group.values.set(selectedKey, current); entries.add(current)
      retainedKeyBytes += current.keyBytes; retainedPendingBytes += current.pendingBytes; trim()
    }
    return structuredClone(await current.pending)
  }
}
