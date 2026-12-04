/** Filesystem publisher/verifier controls on synthetic declarations; no database or application proof. */
import {afterEach,describe,expect,it} from 'vitest'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {join,resolve,dirname} from 'node:path'

const ROOT=resolve(__dirname,'../..'),tsx=createRequire(join(ROOT,'package.json')).resolve('tsx')
const owned:string[]=[]
afterEach(()=>{for(const root of owned.splice(0))rmSync(root,{recursive:true,force:true})})
const domain='apps/union-eyes/db/schema/domains/infrastructure/fixture.ts'
const compatibility='apps/union-eyes/db/schema/fixture-compat.ts'
const declaration="export const fixture=pgTable('live_fixture',{id:uuid('id'),createdAt:timestamp('created_at')})\n"
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'canonical-schema-publisher-'));owned.push(root)
 const put=(name:string,text:string)=>{const p=join(root,name);mkdirSync(dirname(p),{recursive:true});writeFileSync(p,text)}
 put('package.json',JSON.stringify({type:'commonjs'}))
 for(const name of ['publish-from-runtime-oracle.ts','verify.ts'])put('tooling/db/canonical-schema/'+name,readFileSync(join(ROOT,'tooling/db/canonical-schema',name),'utf8'))
 put('reports/union-eyes-runtime-schema-authority-oracle.json',JSON.stringify({records:[{table:'live_fixture',canonicalRequirement:'REQUIRED',drizzleProjection:['fixture-compat.fixture','domains/infrastructure/fixture.fixture']}]}))
 put('reports/union-eyes/runtime-schema-lineage/disposition-cards-29.json',JSON.stringify({remainingCards:[]}))
 put(compatibility,"export * from './domains/infrastructure/fixture'\n");put(domain,declaration)
 const run=(name:string,...args:string[])=>spawnSync(process.execPath,['--import',tsx,join(root,'tooling/db/canonical-schema',name),...args],{cwd:ROOT,encoding:'utf8',timeout:30_000})
 const publish=()=>run('publish-from-runtime-oracle.ts'),check=()=>run('publish-from-runtime-oracle.ts','--check'),verify=()=>run('verify.ts')
 const manifestPath=join(root,'tooling/db/canonical-schema/manifest.json')
 const manifest=()=>JSON.parse(readFileSync(manifestPath,'utf8'))
 const mutate=(update:(value:ReturnType<typeof manifest>)=>void)=>{const value=manifest();update(value);writeFileSync(manifestPath,JSON.stringify(value))}
 return {put,publish,check,verify,manifest,mutate}
}
describe('oracle publisher declaration and full descriptor drift',()=>{
 it('publishes the actual oracle declaration behind a compatibility barrel and verifies unchanged output',()=>{
  const f=fixture();expect(f.publish().status).toBe(0)
  expect(f.manifest().tables.live_fixture).toEqual({source:domain,requiredColumns:['id','created_at'],authority:'RUNTIME_SCHEMA_AUTHORITY_ORACLE'})
  expect(f.check().status).toBe(0);expect(f.verify().status).toBe(0)
 })
 it('rejects a stale barrel source even when the published table set is unchanged',()=>{
  const f=fixture();expect(f.publish().status).toBe(0);f.mutate(m=>{m.tables.live_fixture.source=compatibility})
  expect(f.check().status).toBe(1);expect(f.verify().status).toBe(1)
 })
 it('rejects a missing required column in the published descriptor without lowering the table set',()=>{
  const f=fixture();expect(f.publish().status).toBe(0);f.mutate(m=>{m.tables.live_fixture.requiredColumns=['id']})
  expect(f.check().status).toBe(1)
 })
 it('rejects substituted descriptor authority and retains the existing verifier refusal',()=>{
  const f=fixture();expect(f.publish().status).toBe(0);f.mutate(m=>{m.tables.live_fixture.authority='UNREVIEWED_AUTHORITY'})
  expect(f.check().status).toBe(1);expect(f.verify().status).toBe(1)
 })
 it('retains actual missing-table and missing-source-column refusals',()=>{
  const f=fixture();expect(f.publish().status).toBe(0)
  f.put(domain,declaration.replace("'live_fixture'","'other_fixture'"));expect(f.check().status).toBe(1);expect(f.verify().status).toBe(1)
  f.put(domain,declaration.replace(",createdAt:timestamp('created_at')",''));expect(f.check().status).toBe(1);expect(f.verify().status).toBe(1)
 })
})
