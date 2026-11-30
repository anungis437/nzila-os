/** Exact array branches remain inspectable; an unproven branch never closes an answer. */
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { RouteResponseReader, type Shape } from '../lib/frontend-census/route-response'
import { TypeShapes } from '../lib/frontend-census/type-shapes'
import { judgeRead } from '../runtime/response-shape-census'

const root = path.join(process.cwd(), 'virtual-array-spread-application')
const prelude = `
  declare const withApi: any
  interface Internal { claimId: string; memberName: string | null; formalGrievanceId: string | null }
  interface Queued { claimId: string; triageOnly: true }
  declare const full: Internal[]
  declare const queued: Queued[]
  declare const unknownRows: unknown[]
  declare const unresolvedRows: any
  declare const mixed: Internal[] | { unexpected: string }
  declare const condition: boolean
`
const fixtures: Record<string, string> = {
  typed: `return { data: [...full, ...queued.filter(row => row.claimId !== 'seen')] }`,
  empty: `return { data: [...[], ...full, ...[]] }`,
  literal: `return { data: [...[{ claimId: 'one' }], { triageOnly: true }] }`,
  unknownFirst: `return { data: [...unknownRows, ...full] }`,
  unknownLast: `return { data: [...full, ...unknownRows] }`,
  unresolved: `return { data: [...full, ...unresolvedRows] }`,
  mixed: `return { data: [...full, ...mixed] }`,
  conditional: `return { data: [...full, ...(condition ? queued : unknownRows)] }`,
}
const files = Object.fromEntries(Object.entries(fixtures).map(([name, body]) => [
  `app/api/${name}/route.ts`, `${prelude}\nexport const GET = withApi({}, async () => { ${body} })`,
]))
const types = TypeShapes.forFiles(root, files)
const reader = new RouteResponseReader({ read: file => files[file] ?? null, resolve: () => null }, types)
const answer = (name: string): Shape => reader.shapesOf(`app/api/${name}/route.ts`).get('GET') ?? null
const rows = (name: string): Shape => {
  const envelope = answer(name)
  if (envelope?.kind !== 'object') throw new Error('Expected route envelope')
  const data = envelope.keys.get('data')
  if (data?.kind !== 'object') throw new Error('Expected handler data')
  return data.keys.get('data') ?? null
}

describe('source array spreads in route answers', () => {
  it('combines exact declared internal/queued rows and still detects a missing reader field', () => {
    const list = rows('typed')
    expect(list?.kind).toBe('array')
    if (list?.kind !== 'array' || list.element?.kind !== 'object') throw new Error('Expected source-owned row shape')
    expect([...list.element.keys.keys()].sort()).toEqual(['claimId', 'formalGrievanceId', 'memberName', 'triageOnly'])
    expect(list.element.open).toBe(false)
    expect(judgeRead({ alternatives: [{ level: 'data.data', key: '[]' }], file: 'screen.tsx', line: 1, text: 'rows.map' }, [answer('typed')])).toBeNull()
    expect(judgeRead({ alternatives: [{ level: 'data', key: 'notReturned' }], file: 'screen.tsx', line: 1, text: 'body.data.notReturned' }, [answer('typed')])).toBe('DATA_KEY_NOT_RETURNED')
  })

  it('does not let literal empty spreads erase a known element', () => {
    const list = rows('empty')
    if (list?.kind !== 'array' || list.element?.kind !== 'object') throw new Error('Expected declared row shape')
    expect([...list.element.keys.keys()].sort()).toEqual(['claimId', 'formalGrievanceId', 'memberName'])
  })

  it('combines literal source branches without a checker', () => {
    const plain = new RouteResponseReader({ read: file => files[file] ?? null, resolve: () => null })
    const envelope = plain.shapesOf('app/api/literal/route.ts').get('GET')
    const data = envelope?.kind === 'object' ? envelope.keys.get('data') : null
    const list = data?.kind === 'object' ? data.keys.get('data') : null
    if (list?.kind !== 'array' || list.element?.kind !== 'object') throw new Error('Expected literal row shape')
    expect([...list.element.keys.keys()].sort()).toEqual(['claimId', 'triageOnly'])
  })

  it.each(['unknownFirst', 'unknownLast', 'unresolved', 'mixed', 'conditional'])('keeps %s elements unknown despite another known branch', name => {
    expect(rows(name)).toEqual({ kind: 'array', element: null })
  })
})
