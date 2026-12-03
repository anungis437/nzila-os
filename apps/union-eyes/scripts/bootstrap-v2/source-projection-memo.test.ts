import assert from 'node:assert/strict'
import { it, vi } from 'vitest'
import { sourceProjectionMemo as memo } from '../lib/source-projection-memo'

const frozen = () => Object.freeze(['CREATE TABLE public.example (id integer);'])

it('invalidates mutable source inputs and remaining arguments by their current bytes', async () => {
  let calls = 0
  const compile = memo(async (source: readonly string[], scope: { tables: string[] }) => {
    calls++
    return { source, scope }
  })
  const source = ['a'], scope = { tables: ['a'] }
  assert.deepEqual((await compile(source, scope)).source, ['a'])
  source[0] = 'b'
  assert.deepEqual((await compile(source, scope)).source, ['b'])
  const immutable = frozen()
  await compile(immutable, scope)
  scope.tables[0] = 'b'
  assert.deepEqual((await compile(immutable, scope)).scope, { tables: ['b'] })
  assert.equal(calls, 4)
})

it('shares compilation for equal immutable source bytes across distinct array objects', async () => {
  let calls = 0
  const compile = memo(async (source: readonly string[]) => { calls++; return [...source] })
  assert.deepEqual(await compile(frozen()), await compile(frozen()))
  assert.equal(calls, 1)
})

it('does not treat a frozen outer array containing mutable objects as immutable source', async () => {
  let calls = 0
  const item = { value: 'a' }, source = Object.freeze([item])
  const compile = memo(async (input: readonly { value: string }[]) => { calls++; return input })
  assert.equal((await compile(source))[0].value, 'a')
  item.value = 'b'
  assert.equal((await compile(source))[0].value, 'b')
  assert.equal(calls, 2)
})

it('does not retain an accessor result as a frozen source fingerprint', async () => {
  let value = 'a', calls = 0
  const source: string[] = []
  Object.defineProperty(source, '0', { get: () => value, enumerable: true })
  Object.freeze(source)
  const compile = memo(async (input: readonly string[]) => { calls++; return input })
  assert.deepEqual(await compile(source), ['a'])
  value = 'b'
  assert.deepEqual(await compile(source), ['b'])
  assert.equal(calls, 2)
})

it('keeps full-byte invalidation for frozen arrays with custom serialization', async () => {
  let value = 'a', calls = 0
  const source = ['fixed']
  Object.defineProperty(source, 'toJSON', { value: () => [value] })
  Object.freeze(source)
  const compile = memo(async (input: readonly string[]) => { calls++; return input })
  assert.deepEqual(await compile(source), ['fixed'])
  value = 'b'
  assert.deepEqual(await compile(source), ['fixed'])
  assert.equal(calls, 2)
})

it('isolates returned caller mutations from retained compiler results', async () => {
  let calls = 0
  const compile = memo(async (_source: readonly string[]) => { calls++; return { columns: ['id'] } })
  const source = frozen(), first = await compile(source)
  first.columns.push('forged')
  assert.deepEqual(await compile(source), { columns: ['id'] })
  assert.equal(calls, 1)
})

it('shares pending work while binding an input snapshot before asynchronous compilation', async () => {
  let release!: () => void, calls = 0
  const gate = new Promise<void>(resolve => { release = resolve })
  const compile = memo(async (source: readonly string[], scope: readonly string[]) => {
    calls++
    await gate
    return { source, scope }
  })
  const source = frozen(), scope = ['a']
  const first = compile(source, scope), same = compile(source, ['a'])
  scope[0] = 'b'
  release()
  assert.deepEqual((await first).scope, ['a'])
  assert.deepEqual(await same, await first)
  assert.equal(calls, 1)
  assert.deepEqual((await compile(source, scope)).scope, ['b'])
  assert.equal(calls, 2)
})

it('retries a failed compiler without retaining failure as a source result', async () => {
  let calls = 0
  const compile = memo(async (_source: readonly string[]) => {
    if (++calls === 1) throw Error('first compilation failed')
    return 'second compilation'
  })
  const source = frozen()
  await assert.rejects(compile(source), /first compilation failed/)
  assert.equal(await compile(source), 'second compilation')
  assert.equal(calls, 2)
})

it('preserves the 64-entry bound across immutable source scopes', async () => {
  let calls = 0
  const compile = memo(async (_source: readonly string[], scope: number) => { calls++; return scope })
  const source = frozen()
  for (let index = 0; index < 65; index++) assert.equal(await compile(source, index), index)
  assert.equal(await compile(source, 0), 0)
  assert.equal(calls, 66)
})

it('preserves the eight-MiB result bound instead of retaining oversized source results', async () => {
  let calls = 0
  const compile = memo(async (_source: readonly string[]) => { calls++; return 'x'.repeat(8 * 1024 * 1024) })
  const source = frozen()
  assert.equal((await compile(source)).length, 8 * 1024 * 1024)
  assert.equal((await compile(source)).length, 8 * 1024 * 1024)
  assert.equal(calls, 2)
})

it('refuses a proxy instead of using a trusted result to bypass input cloning', async () => {
  const source = frozen()
  const compile = memo(async (input: readonly string[]) => [...input])
  await compile(source)
  await assert.rejects(compile(new Proxy(source, {})), { name: 'DataCloneError' })
})

// Deterministic varied bytes exercise actual compressed-key storage, not a
// highly repetitive fixture that would compress below the cache allowance.
function variedText(length: number, seed: number): string {
  let state = seed
  const characters: string[] = []
  for (let index = 0; index < length; index++) {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5
    characters.push(String.fromCharCode(33 + (state >>> 0) % 90))
  }
  return characters.join('')
}

it('distinguishes complete large compressed keys and argument boundaries losslessly', async () => {
  let calls = 0
  const compile = memo(async (source: readonly string[], scope: readonly string[]) => { calls++; return { source, scope } })
  const prefix = 'SQL source '.repeat(2048)
  const first = Object.freeze([prefix + ':a', 'b']), second = Object.freeze([prefix, 'a:b'])
  assert.deepEqual(await compile(first, ['c:d']), { source: first, scope: ['c:d'] })
  assert.deepEqual(await compile(second, ['c:d']), { source: second, scope: ['c:d'] })
  assert.deepEqual(await compile(first, ['c', 'd']), { source: first, scope: ['c', 'd'] })
  assert.deepEqual(await compile(Object.freeze([...first]), ['c:d']), { source: first, scope: ['c:d'] })
  assert.equal(calls, 3)
})

it('keeps distinct Unicode JSON bytes separate without normalization', async () => {
  let calls = 0
  const compile = memo(async (source: readonly string[]) => { calls++; return source })
  for (const value of ['\ud800', '\ufffd', 'é', 'e\u0301']) assert.deepEqual(await compile(Object.freeze([value])), [value])
  assert.equal(calls, 4)
})

it('does not retain oversized lossless keys or repeatedly encode the same immutable source', async () => {
  let calls = 0
  const source = Object.freeze([variedText(2 * 1024 * 1024, 71)])
  const compile = memo(async (_source: readonly string[]) => ++calls)
  const writes = vi.spyOn(JSON, 'stringify')
  try {
    assert.equal(await compile(source), 1)
    assert.equal(await compile(source), 2)
    assert.equal(writes.mock.calls.filter(([input]) => Array.isArray(input) && input.length === 1 && input[0] === source).length, 1)
  } finally { writes.mockRestore() }
})

it('bounds total retained compressed key bytes before the entry-count limit', async () => {
  let calls = 0
  const compile = memo(async (_source: readonly string[]) => ++calls)
  const sources = Array.from({ length: 10 }, (_, index) => Object.freeze([variedText(512 * 1024, index + 100)]))
  for (const source of sources) await compile(source)
  await compile(sources[0])
  assert.equal(calls, 11)
})

it('bounds weak fingerprint count while sharing equal bytes across distinct live arrays', async () => {
  let calls = 0
  const compile = memo(async (_source: readonly string[]) => ++calls)
  const sources = Array.from({ length: 65 }, frozen), writes = vi.spyOn(JSON, 'stringify')
  try {
    for (const source of sources) assert.equal(await compile(source), 1)
    assert.equal(await compile(sources[0]), 1)
    assert.equal(calls, 1)
    assert.equal(writes.mock.calls.filter(([input]) => Array.isArray(input) && input.length === 1 && input[0] === sources[0]).length, 2)
  } finally { writes.mockRestore() }
})

it('bounds retained weak fingerprint bytes across large live immutable arrays', async () => {
  const compile = memo(async (_source: readonly string[]) => true)
  const sources = Array.from({ length: 10 }, (_, index) => Object.freeze([variedText(512 * 1024, index + 200)]))
  const writes = vi.spyOn(JSON, 'stringify')
  try {
    for (const source of sources) assert.equal(await compile(source), true)
    assert.equal(await compile(sources[0]), true)
    assert.equal(writes.mock.calls.filter(([input]) => Array.isArray(input) && input.length === 1 && input[0] === sources[0]).length, 2)
  } finally { writes.mockRestore() }
})

it('bounds retained pending snapshots independently of compressed key and result sizes', async () => {
  let release!: () => void, calls = 0
  const gate = new Promise<void>(resolve => { release = resolve })
  const source = Object.freeze(['p'.repeat(6 * 1024 * 1024)])
  const compile = memo(async (input: readonly string[], scope: number) => { calls++; await gate; return { size: input[0].length, scope } })
  const pending = [compile(source, 0), compile(source, 1), compile(source, 2)]
  await Promise.resolve()
  const retried = compile(source, 0)
  await Promise.resolve()
  try { assert.equal(calls, 4) } finally { release() }
  assert.deepEqual((await Promise.all([...pending, retried])).map(value => value.scope), [0, 1, 2, 0])
})

it('preserves the 64-entry bound for work that is still pending', async () => {
  let release!: () => void, calls = 0
  const gate = new Promise<void>(resolve => { release = resolve })
  const source = frozen()
  const compile = memo(async (_source: readonly string[], scope: number) => { calls++; await gate; return scope })
  const pending = Array.from({ length: 65 }, (_, index) => compile(source, index))
  await Promise.resolve()
  const retried = compile(source, 0)
  await Promise.resolve()
  try { assert.equal(calls, 66) } finally { release() }
  assert.deepEqual(await Promise.all([...pending, retried]), [...Array.from({ length: 65 }, (_, index) => index), 0])
})

it('does not reuse a mutable-array result to bypass proxy cloning refusal', async () => {
  const source = ['plain']
  const compile = memo(async (input: readonly string[]) => [...input])
  await compile(source)
  await assert.rejects(compile(new Proxy(source, {})), { name: 'DataCloneError' })
})

it('does not retain opaque structured-clone values under an incomplete JSON key', async () => {
  let calls = 0
  const compile = memo(async (source: Map<string, string>) => { calls++; return source.get('value') })
  const source = new Map([['value', 'a']])
  assert.equal(await compile(source), 'a')
  source.set('value', 'b')
  assert.equal(await compile(source), 'b')
  assert.equal(calls, 2)
})

it('preserves serialization indices and errors before asynchronous compilation', async () => {
  const indices: string[] = [], selector = { value: 'a' }
  Object.defineProperty(selector, 'toJSON', { value: (key: string) => { indices.push(key); return { value: selector.value, key } } })
  const compile = memo(async (_source: readonly string[], _middle: string, input: { value: string }) => input.value)
  const source = frozen(), first = compile(source, 'middle', selector)
  selector.value = 'b'
  assert.equal(await first, 'a')
  assert.equal(await compile(source, 'middle', selector), 'b')
  assert.deepEqual(indices, ['2', '2'])
  const cyclic: { self?: unknown } = {}; cyclic.self = cyclic
  const other = memo(async (_input: object) => true)
  await assert.rejects(other(cyclic), TypeError)
  delete cyclic.self
  assert.equal(await other(cyclic), true)
})
