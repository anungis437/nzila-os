/** Source-declared exclusions remain visible as raw findings, never baseline additions. */
export interface CensusFinding {
  table: string
  defects: ('TABLE_ABSENT' | 'COLUMNS_MISSING' | 'REQUIRED_UNDECLARED')[]
  columnsMissing: string[]
  requiredUndeclared: string[]
}
export interface CensusShape { table: string; columns: readonly string[] }
const qualified = (table: string) => table.includes('.') ? table : 'public.' + table
const same = (a: readonly string[], b: readonly string[]) =>
  JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())

export function projectCanonicalCensus(input: {
  findings: readonly CensusFinding[]
  declared: readonly CensusShape[]
  physical: readonly CensusShape[]
  plannedTables: readonly string[]
  exclusions: readonly { table: string; reason: string }[]
  canonicalAuth: readonly CensusShape[]
}) {
  const shapes = (rows: readonly CensusShape[]) => {
    const result = new Map<string, readonly string[]>()
    for (const row of rows) {
      const name = qualified(row.table)
      if (result.has(name) || new Set(row.columns).size !== row.columns.length)
        throw Error('CENSUS_SOURCE_SHAPE_DUPLICATED:' + name)
      result.set(name, row.columns)
    }
    return result
  }
  const declared = shapes(input.declared), physical = shapes(input.physical)
  const canonicalAuth = shapes(input.canonicalAuth)
  const planned = new Set(input.plannedTables.map(qualified))
  const exclusions = new Map<string, string>()
  for (const entry of input.exclusions) {
    const name = qualified(entry.table)
    if (!entry.reason || exclusions.has(name)) throw Error('CENSUS_SOURCE_EXCLUSION_INVALID:' + name)
    exclusions.set(name, entry.reason)
  }
  const integrity: string[] = []
  for (const name of declared.keys()) {
    if (!exclusions.has(name)) continue
    const shared = canonicalAuth.get(name)
    if (shared) {
      if (!planned.has(name)) integrity.push('CANONICAL_AUTH_SOURCE_NOT_PLANNED:' + name)
      if (!same(physical.get(name) ?? [], shared)) integrity.push('CANONICAL_AUTH_SOURCE_COLUMNS_DIFFER:' + name)
    } else if (!planned.has(name) && physical.has(name)) integrity.push('EXCLUDED_SOURCE_RELATION_PRESENT:' + name)
  }
  const seen = new Set<string>()
  const accounted: { finding: CensusFinding; sourceTable: string; reason: string }[] = []
  const unexpected: CensusFinding[] = []
  for (const finding of input.findings) {
    const name = qualified(finding.table)
    if (seen.has(name)) throw Error('CENSUS_FINDING_DUPLICATED:' + name)
    seen.add(name)
    const reason = exclusions.get(name), legacy = declared.get(name), shared = canonicalAuth.get(name)
    if (reason && legacy && (shared ? planned.has(name) : !planned.has(name))) {
      const missing = shared ? legacy.filter(column => !shared.includes(column)) : []
      const expectedDefects = shared ? (missing.length ? ['COLUMNS_MISSING'] : []) : ['TABLE_ABSENT']
      const sourceShapeMatches = shared ? same(physical.get(name) ?? [], shared) : !physical.has(name)
      if (sourceShapeMatches && same(finding.defects, expectedDefects) &&
          same(finding.columnsMissing, missing) && finding.requiredUndeclared.length === 0) {
        accounted.push({ finding, sourceTable: name, reason })
        continue
      }
    }
    unexpected.push(finding)
  }
  return { rawFindings: input.findings, accounted, unexpected, integrity }
}
