/** Hoist an existing immediate companion UNIQUE into fresh source construction.
 * The descriptor and named arbiter stay unchanged; no target catalogue is read. */
import { sourceTableShapes } from './source-schema-shape'
import { currentUniqueConstraintIndexes } from './current-index-semantics'

interface ModelOwner {
  table: string; source: string; sourceDigest: string
  columns: Array<{ name: string; type: string; notNull: boolean }>
}
interface UniqueSourceContract {
  source: string
  constraints: readonly { table_name: string; name: string; type: string; definition: string; createDefinition?: string }[]
}
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`

export async function currentUniqueOwnerPromotions(input: {
  contract: UniqueSourceContract; sourceDigest: string; selectedTables: readonly string[]
  models: readonly ModelOwner[]; baseProgrammes: readonly string[]
}) {
  const { contract, selectedTables } = input
  if (!/^[a-f0-9]{64}$/.test(input.sourceDigest) || !contract.source.startsWith('apps/union-eyes/db/auth/') ||
    new Set(selectedTables).size !== selectedTables.length || !selectedTables.length)
    throw new Error('UE_V2_UNIQUE_OWNER_SOURCE_CONTRACT_REQUIRED')
  const specs = contract.constraints.filter(spec => selectedTables.includes(spec.table_name) && spec.type === 'u')
  if (specs.length !== selectedTables.length || selectedTables.some(table => specs.filter(spec => spec.table_name === table).length !== 1))
    throw new Error('UE_V2_UNIQUE_OWNER_EXACT_SELECTED_SPECS_REQUIRED')
  const canonical = await currentUniqueConstraintIndexes(input.baseProgrammes)
  const physical = await sourceTableShapes(input.baseProgrammes, selectedTables)
  const result: Array<{ canonicalId: string; sql: string; source: string; sourceDigest: string }> = []
  for (const spec of specs) {
    const owners = input.models.filter(model => model.table === spec.table_name)
    if (owners.length !== 1 || !/^[a-f0-9]{64}$/.test(owners[0].sourceDigest))
      throw new Error(`UE_V2_UNIQUE_OWNER_CURRENT_MODEL_REQUIRED:${spec.table_name}`)
    const sql = `ALTER TABLE public.${quote(spec.table_name)} ADD CONSTRAINT ${quote(spec.name)} ${spec.createDefinition ?? spec.definition};`
    const indexes = await currentUniqueConstraintIndexes([sql])
    if (indexes.length !== 1 || !indexes[0].constraintColumns?.length)
      throw new Error(`UE_V2_UNIQUE_OWNER_IMMEDIATE_CONSTRAINT_REQUIRED:${spec.name}`)
    const index = indexes[0], model = owners[0]
    for (const name of index.constraintColumns!) {
      const fields = model.columns.filter(column => column.name === name)
      if (fields.length !== 1) throw new Error(`UE_V2_UNIQUE_OWNER_SOURCE_COLUMN_REQUIRED:${spec.table_name}.${name}`)
      const column = fields[0]
      const expected = await sourceTableShapes([
        `CREATE TABLE ${quote(model.table)} (${quote(name)} ${column.type}${column.notNull ? ' NOT NULL' : ''});`,
      ], [model.table])
      if (JSON.stringify(physical[model.table]?.columns[name]) !== JSON.stringify(expected[model.table].columns[name]))
        throw new Error(`UE_V2_UNIQUE_OWNER_PHYSICAL_SOURCE_COLUMN_REQUIRED:${spec.table_name}.${name}`)
    }
    const same = canonical.filter(owner => JSON.stringify(owner.semantics) === JSON.stringify(index.semantics))
    const named = canonical.find(owner => owner.identity === index.identity)
    if (named && JSON.stringify(named.semantics) !== JSON.stringify(index.semantics))
      throw new Error(`UE_V2_UNIQUE_OWNER_NAMED_CONFLICT:${index.identity}`)
    if (same.some(owner => owner.identity !== index.identity))
      throw new Error(`UE_V2_UNIQUE_OWNER_EXISTING_ARBITER_CONTRACT:${index.identity}`)
    if (!named) result.push({ canonicalId: `CURRENT_PHYSICAL_UNIQUE_OWNER:${spec.table_name}:${spec.name}`,
      sql, source: contract.source, sourceDigest: input.sourceDigest })
  }
  return result
}
