/** A helper transports one response's JSON; only a real corresponding codec certifies its wire fields. */
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { extractFromSource } from '../lib/frontend-census/client-calls'
import { readsOfRequest, type DeclaredAnswer, type SourceLoader } from '../lib/frontend-census/response-reads'
import { objectOf, type Shape } from '../lib/frontend-census/route-response'
import { TypeShapes } from '../lib/frontend-census/type-shapes'
import { describeGap, gapsAgainst } from '../runtime/response-shape-census'

const plainHelper = `async function bodyOf(response: Response): Promise<unknown> { try { return await response.json() } catch { return null } }`
const analyze = (code: string, modules: Record<string, string> = {}, types?: TypeShapes, file = 'screen.ts') => {
  const sources = Object.fromEntries(Object.entries({ [file]: code, ...modules }).map(([file, text]) => [file, ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)]))
  const source = sources[file]
  const [call] = extractFromSource(file, source)
  const loader: SourceLoader = {
    load: (_from, specifier) => sources[specifier.replace(/^\.\//, '') + '.ts'] ?? null,
    codecShape: call => types?.shapeOfCodec(call) ?? null,
  }
  const declared: DeclaredAnswer[] = []
  const reads = readsOfRequest(call.node, loader, false, declared)
  return { reads: reads.map(read => read.alternatives.map(({ level, key }) => `${level}.${key}`).join(' | ')), declared }
}

const request = (read: string) => `async function load() { const response = await fetch('/api/x'); ${read} }`
describe('source-resolved Response-to-JSON helper transport', () => {
  it('follows the exact returned body and its real downstream reads', () => {
    expect(analyze(`${plainHelper}\n${request('const body = await bodyOf(response); use(body.id)')}`).reads).toEqual(['root.id'])
  })
  it('follows an imported helper alias and a source re-export', () => {
    const helper = plainHelper.replace('async function', 'export async function')
    const code = `import { bodyOf as decode } from './helper';\n${request('const body = await decode(response); use(body.id)')}`
    expect(analyze(code, { 'helper.ts': helper }).reads).toEqual(['root.id'])
    expect(analyze(code.replace('./helper', './barrel'), { 'barrel.ts': `export { bodyOf } from './helper'`, 'helper.ts': helper }).reads).toEqual(['root.id'])
  })
  it('does not count an unknown helper body declaration as certified wire fields', () => {
    const result = analyze(`${plainHelper}\n${request('const body = await bodyOf(response); use(body)')}`)
    expect(result.reads).toEqual([])
    expect(result.declared).toHaveLength(1)
    expect(result.declared[0].requiresKnownShape).toBe(true)
  })
  it.each([
    `async function bodyOf(response) { if (changed) return { id: 'other' }; return response.json() }`,
    `async function bodyOf(response) { if (changed) return null; return response.json() }`,
    `async function bodyOf(response) { response = another; return response.json() }`,
    `async function bodyOf(response) { response.json = fake; return response.json() }`,
    `async function bodyOf(response) { return another.json() }`,
    `async function bodyOf(response) { return bodyOf(response) }`,
    `async function bodyOf(response) { return other(response) } async function other(response) { return bodyOf(response) }`,
    `async function bodyOf(response) { if (changed) return response.json() }`,
    `async function bodyOf(response) { try { return response.json() } catch { return { id: 'fallback' } } }`,
  ])('refuses mixed, changed, unrelated or unbounded transport: %s', helper => {
    expect(analyze(`${helper}\n${request('const body = await bodyOf(response); use(body.id)')}`).reads).toEqual([])
  })
  it('refuses shadowed helper names and shadowed response parameters', () => {
    expect(analyze(`${plainHelper}\nasync function load(bodyOf) { const response = await fetch('/api/x'); const body = await bodyOf(response); use(body.id) }`).reads).toEqual([])
    expect(analyze(`${plainHelper}\n${request('const bodyOf = opaque; const body = await bodyOf(response); use(body.id)')}`).reads).toEqual([])
    expect(analyze(`${plainHelper}\n${request('function unrelated(response) { const body = bodyOf(response); use(body.id) }')}`).reads).toEqual([])
  })
  it.each([
    'response = another;',
    'response.json = fake;',
    'const alias = response; alias.json = fake;',
  ])('does not attach another caller body/parser to the original route: %s', change => {
    expect(analyze(`${plainHelper}\nasync function load() { let response = await fetch('/api/x'); ${change} const body = await bodyOf(response); use(body.id) }`).reads).toEqual([])
  })
  it('keeps a failed response helper call out of success reads', () => {
    expect(analyze(`${plainHelper}\n${request('if (!response.ok) { const body = await bodyOf(response); use(body.reason) }')}`).reads).toEqual([])
  })
})

const codecPrelude = `import { z } from 'zod';\n${plainHelper}`
const schema = `const Receipt = z.object({ success: z.literal(true), data: z.object({ id: z.string() }).strict() }).strict()`
const codecFixtures = {
  valid: `${codecPrelude}\n${schema}\n${request('const body = await bodyOf(response); const parsed = Receipt.safeParse(body); if (!parsed.success) throw Error(); use(parsed.data)')}`,
  parse: `${codecPrelude}\n${schema}\n${request('const body = await bodyOf(response); use(Receipt.parse(body))')}`,
  lookalike: `${plainHelper}\nconst Receipt = { safeParse: (value: unknown) => ({ success: true, data: { id: 'invented' } }) };\n${request('const body = await bodyOf(response); use(Receipt.safeParse(body))')}`,
  transformed: `${codecPrelude}\nconst Receipt = z.object({ before: z.string() }).transform(row => ({ after: row.before }));\n${request('const body = await bodyOf(response); use(Receipt.safeParse(body))')}`,
  unknown: `${codecPrelude}\nasync function load(Receipt: z.ZodType) { const response = await fetch('/api/x'); const body = await bodyOf(response); use(Receipt.safeParse(body)) }`,
}
const codecRoot = path.join(process.cwd(), 'virtual-json-helper-codecs')
const codecTypes = TypeShapes.forFiles(codecRoot, Object.fromEntries(Object.entries(codecFixtures).map(([name, code]) => [`${name}.ts`, code + '\nexport {}'])))
const codecShapes = (name: keyof typeof codecFixtures): Shape[] => analyze(codecFixtures[name], {}, codecTypes, `${name}.ts`).declared
  .filter(answer => answer.codec && ts.isCallExpression(answer.node)).map(answer => codecTypes.shapeOfCodec(answer.node as ts.CallExpression))

describe('actual wire codec correspondence', () => {
  it.each(['valid', 'parse'] as const)('certifies %s only from the actual Zod signature and corresponding input/output keys', name => {
    const expected = codecShapes(name)
    expect(expected).toHaveLength(1)
    const route = objectOf({ success: null, data: objectOf({ id: null }) })
    expect(gapsAgainst(expected[0], [route], ['root'])).toEqual([])
    const wrongRoute = objectOf({ success: null, data: objectOf({ otherId: null }) })
    expect(gapsAgainst(expected[0], [wrongRoute], ['root']).map(describeGap)).toEqual(['data.id'])
    expect(gapsAgainst(expected[0], [objectOf({ success: null, id: null })], ['root']).map(describeGap)).toEqual(['data'])
  })
  it.each(['lookalike', 'transformed', 'unknown'] as const)('keeps %s codec output unproven', name => {
    expect(codecShapes(name)).toEqual([])
  })
})
