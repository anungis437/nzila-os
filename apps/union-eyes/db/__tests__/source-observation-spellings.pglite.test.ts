import {PGlite} from '@electric-sql/pglite'
import {afterAll,beforeAll,expect,it} from 'vitest'
import {sourceObservationSpellingRules,sourceObservationValueSql} from '../../../../tooling/scripts/lib/union-eyes-source-observation-spellings'

type Row=Record<string,unknown>
let db:PGlite
beforeAll(async()=>{db=new PGlite();await db.waitReady})
afterAll(async()=>{await db?.close()})
async function read(name:string,source:Row[],actual:Row){
 const columns=Object.keys(actual).map(key=>`input.value->'${key.replaceAll("'","''")}' AS "${key.replaceAll('"','""')}"`).join(',')
 return (await db.query<{value:Row}>(`SELECT ${sourceObservationValueSql(name,source)} AS value FROM (SELECT ${columns} FROM (SELECT $1::jsonb AS value) input) source_row`,[JSON.stringify(actual)])).rows[0].value
}
const original="(code = ANY ((ARRAY['a'::character varying, 'b'::character varying])::text[]))"
const restored="(code = ANY (ARRAY[('a'::character varying)::text, ('b'::character varying)::text]))"
const policy=():Row=>({schema_name:'public',table_name:'protected_records',polname:'reader',polcmd:'r',polpermissive:false,roles:['purpose_reader'],qual:original,with_check:null})

it('derives exact spelling pairs from source and keeps original and restored rows equal',async()=>{
 const source=policy()
 expect(sourceObservationSpellingRules('complete:policies',[source])).toEqual([{identity:{schema_name:'public',table_name:'protected_records',polname:'reader'},path:['qual'],original,canonical:restored}])
 expect(await read('complete:policies',[source],source)).toEqual(source)
 expect(await read('complete:policies',[source],{...source,qual:restored})).toEqual(source)
})
it('does not rewrite changed literals, OR, omitted clauses, roles, flags or extra fields',async()=>{
 const source=policy()
 for(const actual of [
  {...source,qual:restored.replace("'b'::character varying","'foreign'::character varying")},
  {...source,qual:restored+' OR true'},
  {...source,qual:'true'},
  {...source,qual:restored,roles:['PUBLIC']},
  {...source,qual:restored,polpermissive:true},
  {...source,qual:restored,extra_flag:true},
 ])expect(await read('complete:policies',[source],actual)).not.toEqual(source)
})
it('binds each rewrite to the source row identity and exact JSON leaf',async()=>{
 const expression='(((length(code) >= 1) AND (length(code) <= 50)) AND (code = btrim(code)))'
 const flat='((length(code) >= 1) AND (length(code) <= 50) AND (code = btrim(code)))'
 const source={schema:'public',table:'records',columns:[{name:'code',notNull:true}],constraints:[{name:'receipt',validated:true,expression}],other_expression:flat}
 const actual={...source,constraints:[{name:'receipt',validated:true,expression:flat}]}
 expect(await read('complete:geometry',[source],actual)).toEqual(source)
 const foreign={...actual,table:'foreign_records'}
 expect(await read('complete:geometry',[source],foreign)).toEqual(foreign)
 for(const changed of [
  {...actual,constraints:[{name:'receipt',validated:true,expression:flat.replace('<= 50','<= 500')}]},
  {...actual,constraints:[{name:'receipt',validated:false,expression:flat}]},
  {...actual,constraints:[{name:'receipt',validated:true}]},
  {...actual,constraints:[{name:'receipt',validated:true,expression:null}]},
 ])expect(await read('complete:geometry',[source],changed)).not.toEqual(source)
})
it('refuses ambiguous source identities and leaves function bodies and unsupported facets untouched',async()=>{
 const source=policy()
 expect(()=>sourceObservationSpellingRules('complete:policies',[source,source])).toThrow('DUPLICATE_ROW_IDENTITY')
 expect(()=>sourceObservationSpellingRules('complete:policies',[{...source,table_name:null}])).toThrow('ROW_IDENTITY_REQUIRED')
 const fn={body:restored,qual:restored,owner:'protected_reader'}
 expect(await read('public:currentFunctions',[{...fn,body:original}],fn)).toEqual(fn)
})
