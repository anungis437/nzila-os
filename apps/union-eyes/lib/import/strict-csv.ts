/** CSV record ordinals include the header and ignore blank records. They are not physical line numbers: quoted fields may contain newlines. */
import Papa from 'papaparse'
export const CSV_ROW_PROVENANCE = 'logical_record_including_header' as const
export class CsvInputError extends Error {}
export function strictCsvRecords(
  text: string,
  options: {
    allowedHeaders?: ReadonlySet<string>
    requiredHeaders?: readonly string[]
    semanticHeader?: (header: string) => string
  } = {},
): Array<Record<string, string>> {
  const parsed = Papa.parse<string[]>(text, {
    header: false,
    delimiter: ',',
    dynamicTyping: false,
    skipEmptyLines: 'greedy',
    quoteChar: '"',
    escapeChar: '"',
    comments: false,
  })
  if (parsed.errors.length) throw new CsvInputError('Malformed CSV quoting or record')
  const headers = (parsed.data[0] ?? []).map((h) => h.trim())
  if (!headers.length) throw new CsvInputError('CSV header is required')
  const semantic = headers.map((h) => options.semanticHeader?.(h) ?? h)
  if (
    headers.some((h) => !h || (options.allowedHeaders && !options.allowedHeaders.has(h))) ||
    new Set(semantic).size !== headers.length
  )
    throw new CsvInputError('CSV headers are empty, unsupported or ambiguous')
  if (options.requiredHeaders?.some((h) => !semantic.includes(h)))
    throw new CsvInputError('Required CSV headers are missing')
  return parsed.data.slice(1).map((values, index) => {
    if (values.length !== headers.length)
      throw new CsvInputError(
        `CSV logical record ${index + 2} has a different field count than its header`,
      )
    return Object.fromEntries(headers.map((h, i) => [h, values[i]]))
  })
}
