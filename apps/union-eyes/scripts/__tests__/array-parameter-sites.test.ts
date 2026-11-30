import { describe, expect, it } from 'vitest'
import { anyInterpolationSites } from '../lib/sql-census/array-parameter-sites'
const sites = (text: string) => anyInterpolationSites('source.ts', text)
describe('ANY interpolation in tagged SQL ancestry', () => {
  it.each([
    'sql`SELECT * FROM rows WHERE id = ANY(${ids})`',
    'query`SELECT * FROM rows WHERE id = ANY(${ids}::uuid[])`',
    'const alias = sql; alias`SELECT * FROM rows WHERE id = ANY(${ids})`',
    'client.sql`SELECT * FROM rows WHERE id = ANY(${ids})`',
    'sql`SELECT * FROM rows WHERE id = ANY(\n ${ids}\n)`',
    'sql`SELECT ${sql`id = ANY(${ids})`}`',
    'sql`SELECT ${sql.raw(`id = ANY(${ids})`)}`',
    'sql`SELECT ${condition ? `id = ANY(${ids})` : raw}`',
  ])('flags actual or nested tagged interpolation: %s', text => {
    expect(sites(text)).toEqual([{ line: text.includes('\n') ? 2 : 1, text: 'ANY(${ids})' }])
  })
  it.each([
    'const statement = `SELECT * FROM rows WHERE id = ANY(${escapedSqlArray})`',
    'const program = `BEGIN IF value=ANY(${sourceSqlArray}) THEN RETURN true;END IF;END`',
    'const source = "ANY(${ids})"',
    '// sql`ANY(${ids})`',
    'sql`SELECT * FROM rows WHERE id = ANY(ARRAY[1,2])`',
    'sql`SELECT * FROM rows WHERE id = ANY($1::uuid[])`',
  ])('does not invent tagged expansion in ordinary source text: %s', text => {
    expect(sites(text)).toEqual([])
  })
  it('retains exact real column expressions for the existing reviewed pins', () => {
    expect(sites('sql`${id} = ANY(${organizations.hierarchyPath})`')).toEqual([
      { line: 1, text: 'ANY(${organizations.hierarchyPath})' },
    ])
  })
  it('checks each separate interpolation and preserves multiline locations', () => {
    expect(sites('sql`a=ANY(${first}) AND b=ANY(\n${second}\n)`')).toEqual([
      { line: 1, text: 'ANY(${first})' }, { line: 2, text: 'ANY(${second})' },
    ])
  })
})
