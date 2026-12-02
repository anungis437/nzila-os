import {describe,it,expect} from 'vitest'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {ROOT} from './governance-helpers'
import {moduleMapStoreFindings,isClosedNativeCatalogDbPort} from '../ga-check/source-boundaries'
const NATIVE='apps/union-eyes/db/__tests__/catalog-admission-native-check.ts'
const TRANSPORT='apps/union-eyes/db/__tests__/catalog-admission-transport.postgres.test.ts'
const read=(file:string)=>readFileSync(join(ROOT,file),'utf8')
const native=read(NATIVE),transport=read(TRANSPORT)
describe('GA module Map lexical scope and closed schema metadata (source controls only)',()=>{
 it('recognizes actual function-local maps independently of indentation',()=>{
  for(const source of ['function f(){\nconst rows=new Map<string,string>()\nreturn rows\n}','const f=()=>{\n const rows=new Map()\nreturn rows\n}','async function f(){\n  const rows=new Map()\n}'])expect(moduleMapStoreFindings('source.ts',source)).toEqual([])
 })
 it('detects real module stores even with indentation or a multiline declaration',()=>{
  for(const source of ['  const rows=new Map<string,string>()','\tconst rows =\n new Map()','\n  const rows = new Map()\n'])expect(moduleMapStoreFindings('source.ts',source)).toHaveLength(1)
 })
 it('retains typed module stores and every store in one declaration statement',()=>{
  expect(moduleMapStoreFindings('source.ts','let rows:Map<string,string>;const first=new Map(),second=new Map()')).toHaveLength(3)
 })
 it('refuses to classify unparseable source as clean',()=>expect(moduleMapStoreFindings('source.ts','const rows = new Map(')).toHaveLength(1))
 it('preserves existing explicit configuration/comment rules without adding one',()=>{
  for(const source of ['const RouteMap=new Map()','// ga-check:exempt existing reviewed rationale\nconst rows=new Map()'])expect(moduleMapStoreFindings('source.ts',source)).toEqual([])
 })
 it('recognizes the actual constant schema identity map by literal entries and its complete lookup references',()=>expect(moduleMapStoreFindings('fixture.ts',read('apps/union-eyes/scripts/bootstrap-v2/runtime-guarded-case-fixtures.ts'))).toEqual([]))
 it('refuses schema-map mutation, aliases, escaping, detached/computed methods and non-schema row values',()=>{
  const prefix="import {getTableName}from'drizzle-orm';import {binding}from'./db/schema/tables';const ids=new Map([[getTableName(binding),binding.id.name]]);"
  expect(moduleMapStoreFindings('source.ts',prefix+'ids.get(name)')).toEqual([])
  for(const suffix of ["ids.set(name,'x')","const alias=ids;alias.set(name,'x')","consume(ids)","const get=ids.get","ids['get'](name)"])
   expect(moduleMapStoreFindings('source.ts',prefix+suffix)).toHaveLength(1)
  expect(moduleMapStoreFindings('source.ts',prefix.replace('binding.id.name','{id:1}')+'ids.get(name)')).toHaveLength(1)
 })
})
describe('GA explicit source-closed native default-pool ports (not an authentication exemption)',()=>{
 it('recognizes both actual read-only proof and cleanup source ports',()=>{
  expect(isClosedNativeCatalogDbPort(NATIVE,native,read)).toBe(true)
  expect(isClosedNativeCatalogDbPort(TRANSPORT,transport,read)).toBe(true)
 })
 it('refuses an arbitrary production or test path even with the same source',()=>{
  for(const name of ['apps/union-eyes/app/api/raw/route.ts','apps/union-eyes/db/__tests__/anything.test.ts'])expect(isClosedNativeCatalogDbPort(name,native,read)).toBe(false)
 })
 it('refuses raw pool writes, aliases, computed or detached receivers and unknown reads',()=>{
  for(const suffix of ["db.insert(rows)","const alias=db;alias.execute(query)","db['execute'](query)","const execute=db.execute","consume(db)","db.execute(sql.raw('SELECT * FROM public.claims'))"])
   expect(isClosedNativeCatalogDbPort(NATIVE,native+'\n'+suffix,read),suffix).toBe(false)
 })
 it('requires the actual read-only repeatable-read transaction and runtime role',()=>{
  for(const [before,after]of [["accessMode:'read only'","accessMode:'read write'"],["isolationLevel:'repeatable read'","isolationLevel:'read committed'"],["SET LOCAL ROLE union_eyes_runtime","SET LOCAL ROLE union_eyes_owner"],["SET LOCAL jit=off","SET LOCAL jit=on"],["SET LOCAL jit=off","SET jit=off"],["SET LOCAL jit=off","SET LOCAL ROLE union_eyes_runtime"]]){
   expect(native.includes(before)).toBe(true);expect(isClosedNativeCatalogDbPort(NATIVE,native.replace(before,after),read)).toBe(false)
  }
 })
 it('refuses a transaction escape or extra SQL beyond the closed source executor',()=>{
  for(const injected of ["const alias=tx;","consume(tx);","await tx.execute(sql.raw('DELETE FROM public.claims')); "]){const value=native.replace('return db.transaction(async tx=>{','return db.transaction(async tx=>{'+injected);expect(value).not.toBe(native);expect(isClosedNativeCatalogDbPort(NATIVE,value,read)).toBe(false)}
 })
 it('refuses shadowing the imported SQL constructor',()=>expect(isClosedNativeCatalogDbPort(NATIVE,native.replace('const facts=async()=>','const sql={raw:()=>"DELETE FROM public.claims"};const facts=async()=>'),read)).toBe(false))
 it('requires owned loopback setup and the actual denied business-read observation',()=>{
  for(const before of ["assert.ok(['127.0.0.1','localhost'].includes(url.hostname),'Owned local database required')","assert.equal(denied,true,'Unscoped login must remain unable to read business relations')"]){expect(native.includes(before)).toBe(true);expect(isClosedNativeCatalogDbPort(NATIVE,native.replace(before,'void 0'),read)).toBe(false)}
 })
 it('refuses cleanup wrappers with a raw query or an unproved source helper',()=>{
  expect(isClosedNativeCatalogDbPort(TRANSPORT,transport+"\ndb.execute(query)",read)).toBe(false)
  expect(isClosedNativeCatalogDbPort(TRANSPORT,transport,()=>native.replace("accessMode:'read only'","accessMode:'read write'"))).toBe(false)
 })
})

describe('GA reviewed binding and executable-proof regression controls',()=>{
 const metadata="import {getTableName}from'drizzle-orm';import {binding}from'./db/schema/tables';"
 const host="assert.ok(['127.0.0.1','localhost'].includes(url.hostname),'Owned local database required')"
 const denial="assert.equal(denied,true,'Unscoped login must remain unable to read business relations')"
 it('refuses a module-block shadow of getTableName in schema metadata',()=>expect(moduleMapStoreFindings('source.ts',metadata+"const rows=new Map((()=>{const getTableName=()=> 'rows';return [[getTableName(binding),binding.id.name]]})());rows.get(name)")).toHaveLength(1))
 it('refuses a module-block shadow of the imported schema table binding',()=>expect(moduleMapStoreFindings('source.ts',metadata+"const rows=new Map((()=>{const binding={id:{name:'rows'}};return [[getTableName(binding),binding.id.name]]})());rows.get(name)")).toHaveLength(1))
 it('refuses an owned-host assertion replaced only by a comment',()=>expect(isClosedNativeCatalogDbPort(NATIVE,native.replace(host,'/* '+host+' */'),read)).toBe(false))
 it('refuses a denied-business-read assertion replaced only by a comment',()=>expect(isClosedNativeCatalogDbPort(NATIVE,native.replace(denial,'/* '+denial+' */'),read)).toBe(false))
 it('refuses a proof parameter shadowing the imported production admission evaluator',()=>expect(isClosedNativeCatalogDbPort(NATIVE,native.replace('function proveNativeCatalogReadTransport()','function proveNativeCatalogReadTransport(evaluateCatalogAdmission:any)'),read)).toBe(false))
 it('refuses unreachable nested or after-return proof markers',()=>{
  for(const marker of [host,denial])for(const replacement of ['if(false){'+marker+'}','return {};'+marker])expect(isClosedNativeCatalogDbPort(NATIVE,native.replace(marker,replacement),read)).toBe(false)
 })
 it('refuses a shadow or mutation of the real imported assertion port',()=>{
  for(const addition of ['const assert={ok:()=>{},equal:()=>{},deepEqual:()=>{}};','assert.ok=()=>{};'])expect(isClosedNativeCatalogDbPort(NATIVE,native.replace('const login=',addition+'const login='),read)).toBe(false)
 })
})

describe('GA imported SQL-constructor receiver closure',()=>{
 it('refuses the observed SQL method mutation and alias, detached or escaped SQL receivers',()=>{
  expect(native).toContain('query.sql')
  expect(isClosedNativeCatalogDbPort(NATIVE,native+"\nconst metadata={sql:'source label'}",read)).toBe(true)
  for(const addition of ['sql.raw=()=>sql`DELETE FROM public.claims`;','const raw=sql.raw;','const alias=sql;','consume(sql);','const escaped={sql};']){
   const value=native.replace('const login=',addition+'const login=');expect(value).not.toBe(native)
   expect(isClosedNativeCatalogDbPort(NATIVE,value,read),addition).toBe(false)
  }
 })
})

describe('GA original lexical scope and closed readonly metadata regressions',()=>{
 it('distinguishes const and let block/loop bindings from real module or hoisted var stores',()=>{
  for(const source of ['if(enabled){const rows=new Map()}','if(enabled){}else{let rows=new Map()}','for(let index=0;index<1;index++){const rows=new Map()}'])expect(moduleMapStoreFindings('source.ts',source)).toEqual([])
  for(const source of ['  const rows=new Map()','if(enabled){var rows=new Map()}'])expect(moduleMapStoreFindings('source.ts',source)).toHaveLength(1)
 })
 it('recognizes all four actual constant metadata or block-local analysis declarations without file exemptions',()=>{
  for(const file of ['apps/control-plane/lib/services/authority/policy-lifecycle.ts','apps/flow/scripts/flow-lockdown-check.ts','apps/union-eyes/lib/icra-ai/systemPromptRegistry.ts','apps/union-eyes/scripts/bootstrap-v2/live-declarations.ts'])expect(moduleMapStoreFindings(file,read(file)),file).toEqual([])
 })
 it('requires const readonly metadata with closed direct read references and fixed source inputs',()=>{
  const start="const catalogue:ReadonlyMap<string,string>=new Map([['key','value']]);"
  expect(moduleMapStoreFindings('source.ts',start+"catalogue.get(key);catalogue.has(key);catalogue.values();catalogue.size")).toEqual([])
  for(const suffix of ["catalogue.set(key,'row')","catalogue.delete(key)","catalogue.clear()","const alias=catalogue","consume(catalogue)","const get=catalogue.get","(catalogue as Map<string,string>).set(key,'row')","catalogue['get'](key)","catalogue.size=1","catalogue.size++"])
   expect(moduleMapStoreFindings('source.ts',start+suffix),suffix).toHaveLength(1)
  expect(moduleMapStoreFindings('source.ts',start.replace('const catalogue','let catalogue')+'catalogue.get(key)')).toHaveLength(1)
  expect(moduleMapStoreFindings('source.ts',start.replace("[['key','value']]",'incomingRows')+'catalogue.get(key)')).toHaveLength(1)
 })
})

describe('GA observed readonly-metadata input provenance regressions',()=>{
 it('refuses literal-source transforms capturing a free runtime record',()=>{
  for(const callback of ['()=>[incomingRecord.id,incomingRecord.payload]','p=>[incomingRecord.id,p]'])expect(moduleMapStoreFindings('source.ts',"const input=['seed'];const catalogue:ReadonlyMap<string,string>=new Map(input.map("+callback+"));catalogue.get(key)")).toHaveLength(1)
 })
 it('requires actual unshadowed metadata Set and Map constructors',()=>{
  for(const prefix of ['class Set { constructor(_values:unknown[]){} }',"import {Set}from'unknown-runtime'",'class Map { constructor(_values:unknown[]){} }'])expect(moduleMapStoreFindings('source.ts',prefix+"const catalogue:ReadonlyMap<string,Set>=new Map([['key',new Set(['value'])]]);catalogue.get(key)")).toHaveLength(1)
 })
})
