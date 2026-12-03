import { describe, it, expect } from 'vitest'
import { strictCsvRecords, CsvInputError, CSV_ROW_PROVENANCE } from './strict-csv'
const options = {
  allowedHeaders: new Set(['email', 'name', 'external_member_id']),
  requiredHeaders: ['email'],
}
describe('strict string-preserving CSV records', () => {
  it('preserves quoted commas, multiline fields, escaped quotes, leading-zero IDs, BOM and CRLF without shifting columns', () => {
    const rows = strictCsvRecords(
      '\uFEFFemail,name,external_member_id\r\na@example.test,"Doe, Jane",000123\r\nb@example.test,"Line one\r\nLine ""two""",0000456\r\n',
      options,
    )
    expect(rows).toEqual([
      { email: 'a@example.test', name: 'Doe, Jane', external_member_id: '000123' },
      { email: 'b@example.test', name: 'Line one\r\nLine "two"', external_member_id: '0000456' },
    ])
    expect(CSV_ROW_PROVENANCE).toBe('logical_record_including_header')
  })
  it.each([
    'email,name\na@example.test,"unterminated',
    'email,name\na@example.test,"closed"junk',
    'email,name\na@example.test,Valid,shifted',
    'email,name\na@example.test',
    'email,,name\na@example.test,,Valid',
    'email,email\na@example.test,b@example.test',
    'name,other\nValid,unsupported',
  ])('refuses a malformed complete file before exposing any partial records: %s', (text) => {
    expect(() => strictCsvRecords(text, options)).toThrow(CsvInputError)
  })
  it('rejects semantic alias conflicts and reports logical rather than physical row provenance', () => {
    expect(() =>
      strictCsvRecords('email,Email\na@example.test,b@example.test', {
        semanticHeader: (h) => h.toLowerCase(),
      }),
    ).toThrow(/ambiguous/)
    expect(() =>
      strictCsvRecords(
        'email,name\na@example.test,"one\ntwo"\nb@example.test,Three,extra',
        options,
      ),
    ).toThrow('CSV logical record 3')
  })
  it('keeps source values as text, including numeric-looking identifiers and booleans', () => {
    expect(strictCsvRecords('external_member_id,value\n000123,false\n0000456,true')).toEqual([
      { external_member_id: '000123', value: 'false' },
      { external_member_id: '0000456', value: 'true' },
    ])
    expect(strictCsvRecords('email,name\r\n\r\n', options)).toEqual([])
  })
})
