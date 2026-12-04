/** Component proof of strict index intent matching; no tenant/native claim. */
import { PGlite } from '@electric-sql/pglite'
import { afterEach, expect, it } from 'vitest'
import { requireNativeSourceIndex } from './native-index-contract'
let db: PGlite | undefined
const expected = {table:'source_index',keys:['external_event_id','event'],unique:true,predicate:'external_event_id IS NOT NULL'}
afterEach(async () => { await db?.close(); db=undefined })
it('accepts an exact canonical index intent across identifier renaming',async()=>{
 db=new PGlite();await db.exec('CREATE TABLE source_index(external_event_id text,event text,metadata text)')
 await db.exec('CREATE UNIQUE INDEX canonical_source_index_name ON source_index(external_event_id,event) WHERE external_event_id IS NOT NULL')
 expect(await requireNativeSourceIndex(db,expected)).toBe('canonical_source_index_name')
},20_000)
it('refuses narrower predicates, INCLUDE columns, changed opclasses and duplicate semantic identities',async()=>{
 db=new PGlite();await db.exec('CREATE TABLE source_index(external_event_id text,event text,metadata text)')
 for(const definition of [
  "CREATE UNIQUE INDEX bad_index ON source_index(external_event_id,event) WHERE external_event_id='subset'",
  'CREATE UNIQUE INDEX bad_index ON source_index(external_event_id,event) INCLUDE(metadata) WHERE external_event_id IS NOT NULL',
  'CREATE UNIQUE INDEX bad_index ON source_index(external_event_id text_pattern_ops,event) WHERE external_event_id IS NOT NULL',
 ]){
  await db.exec(definition);await expect(requireNativeSourceIndex(db,expected)).rejects.toThrow();await db.exec('DROP INDEX bad_index')
 }
 await db.exec('CREATE UNIQUE INDEX first_index ON source_index(external_event_id,event) WHERE external_event_id IS NOT NULL;CREATE UNIQUE INDEX second_index ON source_index(external_event_id,event) WHERE external_event_id IS NOT NULL')
 await expect(requireNativeSourceIndex(db,expected)).rejects.toThrow('Exactly one source index semantic identity')
},20_000)
