/** Construction scope only. A source-accounted absence never proves a capability works. */
export interface CanonicalStorageDecision {
  table: string
  classification: string
  runtime: readonly string[]
  system: readonly string[]
}
const qualified = (name: string) => {
  if (!/^[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?$/.test(name))
    throw Error('CURRENT_COVERAGE_RELATION_ID_INVALID:' + name)
  return name.includes('.') ? name : 'public.' + name
}
const unique = (names: readonly string[], label: string) => {
  const out = names.map(qualified)
  if (new Set(out).size !== out.length) throw Error('CURRENT_COVERAGE_DUPLICATE_' + label)
  return out
}
export function assessCurrentPhysicalCoverage(input: {
  plannedTables: readonly string[]
  physicalTables: readonly string[]
  legacySkipped: readonly string[]
  decisions: readonly CanonicalStorageDecision[]
}) {
  const planned = unique(input.plannedTables, 'PLANNED')
  const physical = new Set(unique(input.physicalTables, 'PHYSICAL'))
  const skipped = unique(input.legacySkipped, 'LEGACY_SKIPPED')
  const decisionNames = unique(input.decisions.map(decision => decision.table), 'DECISION')
  const decisions = new Map(decisionNames.map((name, index) => [name, input.decisions[index]]))
  const selected = new Set(planned)
  const accounted: { table: string; sourceDecision: CanonicalStorageDecision; scope: 'CONSTRUCTION_ABSENCE_ONLY' }[] = []
  const unexpected: string[] = []
  for (const name of skipped) {
    const decision = decisions.get(name)
    if (decision?.classification === 'CONTAINED_NO_AUTHORITY' &&
        Array.isArray(decision.runtime) && decision.runtime.length === 0 &&
        Array.isArray(decision.system) && decision.system.length === 0 &&
        !selected.has(name) && !physical.has(name)) {
      accounted.push({ table: name, sourceDecision: decision, scope: 'CONSTRUCTION_ABSENCE_ONLY' })
    } else unexpected.push(name)
  }
  return {
    rawLegacySkipped: input.legacySkipped,
    selectedMissing: planned.filter(name => !physical.has(name)),
    accounted,
    unexpected,
    selectedCount: planned.length,
    capabilityStatus: 'NOT_ASSESSED' as const,
  }
}
