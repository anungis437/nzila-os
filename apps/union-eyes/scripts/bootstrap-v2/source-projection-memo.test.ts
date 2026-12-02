import assert from 'node:assert/strict'
import { it } from 'vitest'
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
