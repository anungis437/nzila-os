import { describe, expect, it } from 'vitest'
import { databaseResultRows } from './result-rows'

describe('strict raw database rows', () => {
  it('keeps postgres-js rows and real empty result arrays', () => {
    const rows = [{ content_hash: null }]
    expect(databaseResultRows(rows)).toBe(rows)
    expect(databaseResultRows([])).toEqual([])
  })
  it('keeps node-postgres and PGlite row envelopes without using rowCount as authority', () => {
    const rows = [{ content_hash: 'a'.repeat(64) }]
    expect(databaseResultRows({ command: 'SELECT', rowCount: 1, rows, fields: [] })).toBe(rows)
    expect(databaseResultRows({ rows: [], rowCount: null })).toEqual([])
  })
  it.each([undefined, null, false, 0, '', {}, { rowCount: 0 }, { rows: undefined }, { rows: {} }, { rows: '[]' }])(
    'refuses unknown envelopes instead of inventing an empty result (%j)', result => {
      expect(() => databaseResultRows(result)).toThrow('UE_DATABASE_RESULT_ROWS_REQUIRED')
    },
  )
  it.each([[null], [undefined], [1], ['hash'], [[]], { rows: [null] }, { rows: [1] }, Array<unknown>(1)].map(result => [result]))(
    'refuses malformed rows (%j)', result => {
      expect(() => databaseResultRows(result)).toThrow('UE_DATABASE_RESULT_ROWS_REQUIRED')
    },
  )
})
