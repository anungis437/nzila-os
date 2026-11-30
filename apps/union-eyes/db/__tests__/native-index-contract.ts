/** Canonical source deliberately renames INDEX identifiers. Data-integrity
 * proof binds the complete source index semantics, with exactly one match. */
import assert from 'node:assert/strict'
interface Query { query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> }
const predicates = new Map([
  ['accepted_version_id IS NOT NULL', '(accepted_version_id IS NOT NULL)'],
  ["status = 'open'", "(status = 'open'::text)"],
  ["object_state IN ('present', 'deletion_pending', 'deletion_failed')", "(object_state = ANY (ARRAY['present'::text, 'deletion_pending'::text, 'deletion_failed'::text]))"],
  ['external_event_id IS NOT NULL', '(external_event_id IS NOT NULL)'],
])
export interface NativeSourceIndex { table: string; keys: string[]; unique: boolean; predicate: string | null }
const text = (value: unknown) => typeof value === 'string' ? value.replace(/\s+/g,' ').trim() : null
export async function requireNativeSourceIndex(database: Query, expected: NativeSourceIndex): Promise<string> {
  const expectedPredicate = expected.predicate === null ? null : predicates.get(expected.predicate)
  assert.notEqual(expectedPredicate, undefined, 'An independently reviewed source predicate is required')
  const rows = (await database.query(`SELECT i.relname::text AS name,k.indisunique AS unique,k.indisvalid,k.indisready,k.indislive,
    am.amname,k.indnkeyatts,k.indnatts,k.indnullsnotdistinct,k.indexprs IS NULL AS no_expressions,pg_get_expr(k.indpred,k.indrelid) AS predicate,
    ARRAY(SELECT a.attname::text FROM unnest(k.indkey::smallint[]) WITH ORDINALITY x(attnum,ord)
      JOIN pg_attribute a ON a.attrelid=k.indrelid AND a.attnum=x.attnum ORDER BY x.ord) AS keys,
    NOT EXISTS(SELECT FROM unnest(k.indclass::oid[]) AS source_opcode(operator_class_oid) JOIN pg_opclass op ON op.oid=source_opcode.operator_class_oid
      JOIN pg_namespace n ON n.oid=op.opcnamespace WHERE NOT op.opcdefault OR n.nspname<>'pg_catalog') AS default_operator_classes,
    NOT EXISTS(SELECT FROM unnest(k.indkey::smallint[],k.indcollation::oid[]) x(attnum,collation_oid)
      JOIN pg_attribute a ON a.attrelid=k.indrelid AND a.attnum=x.attnum WHERE x.collation_oid IS DISTINCT FROM a.attcollation) AS default_collations,
    NOT EXISTS(SELECT FROM unnest(k.indoption::smallint[]) AS source_ordering(ordering_bits) WHERE source_ordering.ordering_bits<>0) AS default_order
    FROM pg_index k JOIN pg_class i ON i.oid=k.indexrelid JOIN pg_class relation ON relation.oid=k.indrelid
      JOIN pg_namespace n ON n.oid=relation.relnamespace JOIN pg_am am ON am.oid=i.relam
    WHERE n.nspname='public' AND relation.relname=$1`,[expected.table])).rows
  const matches = rows.filter(row => row.unique === expected.unique && JSON.stringify(row.keys) === JSON.stringify(expected.keys)
    && text(row.predicate) === text(expectedPredicate))
  assert.equal(matches.length,1,'Exactly one source index semantic identity required: '+JSON.stringify(expected))
  const actual = matches[0]
  for (const field of ['indisvalid','indisready','indislive','no_expressions','default_operator_classes','default_collations','default_order'])
    assert.equal(actual[field],true,'Source index property differs: '+field)
  assert.equal(actual.amname,'btree');assert.equal(actual.indnullsnotdistinct,false)
  assert.equal(actual.indnkeyatts,expected.keys.length);assert.equal(actual.indnatts,expected.keys.length,'No hidden INCLUDE columns')
  assert.equal(typeof actual.name,'string')
  return actual.name as string
}
