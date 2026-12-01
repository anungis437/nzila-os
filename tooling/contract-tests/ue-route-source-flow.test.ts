/** Static mutation controls: no route, auth profile, SQL, application or provider is executed. */
import {describe,it,expect} from 'vitest'
import {readFileSync,readdirSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {hasInstitutionExitBoundary,hasUnusedBoundedTenantExitBody,hasWithApiTenantRls,isOwnedRuntimeReadOnlyProbe,type SourceReader} from './ue-route-source-flow'
const ROOT=resolve(__dirname,'../..'),UE='apps/union-eyes/'
const read:SourceReader=path=>readFileSync(join(ROOT,path),'utf8')
const route=(path:string)=>({path:join(ROOT,UE+path),content:read(UE+path)})
const mutate=(path:string,before:string,after:string):SourceReader=>name=>{
 const source=read(name);if(name!==UE+path)return source
 expect(source.includes(before),'actual source mutation anchor must exist').toBe(true)
 return source.replace(before,after)
}
const institution=route('app/api/institution-exit/requests/route.ts')
const cancel=route('app/api/tenant-exit/requests/[id]/cancel/route.ts')
const preview=route('app/api/admin/integrations/inbound/sources/[sourceKey]/mappings/[version]/preview/route.ts')
const authority=route('e2e/runtime/14-governed-authority-contexts.spec.ts'),session=route('e2e/runtime/15-current-session-context.spec.ts')
describe('closed actual institution-exit route delegation',()=>{
 it('recognizes all seven thin routes through real auth, organization and transaction source',()=>{
  const collect=(folder:string):string[]=>readdirSync(folder,{withFileTypes:true}).flatMap(e=>e.isDirectory()?collect(join(folder,e.name)):e.name==='route.ts'?[join(folder,e.name)]:[])
  const files=collect(join(ROOT,UE+'app/api/institution-exit'));expect(files).toHaveLength(7)
  for(const file of files)expect(hasInstitutionExitBoundary(ROOT,file,readFileSync(file,'utf8')),file).toBe(true)
 })
 it('refuses lookalike origin, unsupported action and an unwrapped HTTP export',()=>{
  for(const source of [institution.content.replace('@/lib/institution-exit/http','@/lib/untrusted/http'),institution.content.replace("institutionExitRoute('open')","institutionExitRoute('unknown')"),institution.content+'\nexport async function DELETE(){return Response.json({ok:true})}'])expect(hasInstitutionExitBoundary(ROOT,institution.path,source)).toBe(false)
 })
 it('refuses missing wrapper authentication, actor guard or scoped dispatch',()=>{
  const changes:[string,string,string][]=[['lib/institution-exit/http.ts','auth: { required: true }','auth: { required: false }'],['lib/institution-exit/http.ts','if (!ctx.userId || !ctx.organizationId)','if (false)'],['lib/institution-exit/http.ts','const value = await withRLSContext(','const value = await unscoped(']]
  for(const [path,before,after]of changes)expect(hasInstitutionExitBoundary(ROOT,institution.path,institution.content,mutate(path,before,after))).toBe(false)
 })
})
describe('ignored tenant-exit JSON transport is not a consumed schema-free body',()=>{
 it('recognizes only the actual ignored bounded JSON reader',()=>expect(hasUnusedBoundedTenantExitBody(ROOT,cancel.path,cancel.content)).toBe(true))
 it('refuses wrong reader origin, a consumed result or an additional body read',()=>{
  for(const source of [cancel.content.replace('@/lib/tenant-exit/http','@/lib/untrusted/http'),cancel.content.replace('await readTenantExitJson(request)','const body = await readTenantExitJson(request)'),cancel.content.replace('await readTenantExitJson(request)','await readTenantExitJson(request); await request.json()')])expect(hasUnusedBoundedTenantExitBody(ROOT,cancel.path,source)).toBe(false)
 })
 it('refuses removed type, same-origin, byte-bound or JSON-parse reader guards',()=>{
  const changes:[string,string,string][]=[['lib/tenant-exit/http.ts',"type !== 'application/json'",'false'],['lib/tenant-exit/http.ts',"request.headers.get('sec-fetch-site') === 'cross-site' || (origin && origin !== expected)",'false'],['lib/api/bounded-json.ts','if (bytes > maxBytes)','if (false)'],['lib/api/bounded-json.ts','return JSON.parse(text) as unknown','return text']]
  for(const [path,before,after]of changes)expect(hasUnusedBoundedTenantExitBody(ROOT,cancel.path,cancel.content,mutate(path,before,after))).toBe(false)
 })
})
describe('verified withApi tenant-RLS source callback',()=>{
 it('recognizes the actual admin preview with every DB call in its guarded callback',()=>expect(hasWithApiTenantRls(ROOT,preview.path,preview.content)).toBe(true))
 it('refuses wrong origin, missing RLS, public auth and out-of-scope DB work',()=>{
  for(const source of [preview.content.replace('@/lib/api/framework','@/lib/untrusted/framework'),preview.content.replace('export const POST','const unused'),preview.content.replace('rlsOrgContext: true','rlsOrgContext: false'),preview.content.replace("auth: { minRole: 'admin' }","auth: { required:false,minRole: 'admin' }"),preview.content+'\nvoid db.execute(sql`SELECT 1`)'])expect(hasWithApiTenantRls(ROOT,preview.path,source)).toBe(false)
 })
 it('refuses removed framework, canonical transaction, role or active-DB proxy safeguards',()=>{
  const changes:[string,string,string][]=[['lib/api/with-api.ts','return withRLSContext({ organizationId: resolvedOrganizationId }, runHandler)','return runHandler()'],['lib/api/with-api.ts','if (userLevel < minRoleLevel) {','if (false) {'],['lib/db/with-rls-context.ts','return withCanonicalTenantScope(tx, binding, operation)','return operation(tx)'],['db/db.ts','const activeTenantDb = getActiveTenantDb();','const activeTenantDb = undefined;']]
  for(const [path,before,after]of changes)expect(hasWithApiTenantRls(ROOT,preview.path,preview.content,mutate(path,before,after))).toBe(false)
 })
})
describe('owned runtime observation is a test classification, not an app exemption',()=>{
 it('recognizes both actual Playwright read-only owned observers',()=>{
  expect(isOwnedRuntimeReadOnlyProbe(ROOT,authority.path,authority.content)).toBe(true)
  expect(isOwnedRuntimeReadOnlyProbe(ROOT,session.path,session.content)).toBe(true)
 })
 it('refuses route paths, untrusted origin, raw-target substitution and removed read-only mode',()=>{
  expect(isOwnedRuntimeReadOnlyProbe(ROOT,preview.path,session.content)).toBe(false)
  for(const source of [session.content.replace('../../scripts/runtime/fixture-auth','../../scripts/runtime/untrusted'),session.content.replace('connectionString:ownedRuntimeOperatorUrl()','connectionString:untrustedTarget'),session.content.replace('BEGIN READ ONLY','BEGIN READ WRITE')])expect(isOwnedRuntimeReadOnlyProbe(ROOT,session.path,source)).toBe(false)
 })
 it('refuses removed loopback and initialized private fixture requirements',()=>{
  for(const [before,after]of [["url.hostname !== '127.0.0.1' ||",''],['if (!readRuntimeFixtureAuth(value))','if (false)'],['return value','return process.env.DATABASE_URL']])expect(isOwnedRuntimeReadOnlyProbe(ROOT,session.path,session.content,mutate('scripts/runtime/fixture-auth.ts',before,after))).toBe(false)
 })
})

describe('complete DB reference and executed-guard census',()=>{
 it('refuses chained, bracketed, aliased and detached preview DB escapes',()=>{
  for(const addition of ["void db.query.privateTable.findMany()","void db['execute'](sql`SELECT 1`)","const alias=db;void alias.execute(sql`SELECT 1`)","const execute=db.execute;void execute(sql`SELECT 1`)","consume(db)"])expect(hasWithApiTenantRls(ROOT,preview.path,preview.content+'\n'+addition),addition).toBe(false)
 })
 it('refuses unused guard clones and duplicate actual dispatch bindings',()=>{
  const changes:[string,string,string][]=[
   ['lib/api/with-api.ts','if (userLevel < minRoleLevel) {',"const unused=()=>{if(userLevel < minRoleLevel)return null};if (false) {"],
   ['lib/api/with-api.ts','const runHandler = async () => handler(ctx);','const runHandler = async () => handler(ctx); const runHandler = async () => handler(ctx);'],
   ['lib/api/with-api.ts','return withRLSContext({ organizationId: resolvedOrganizationId }, runHandler)',"const unused=()=>{return withRLSContext({ organizationId: resolvedOrganizationId }, runHandler)};return runHandler()"],
   ['db/db.ts','const activeTenantDb = getActiveTenantDb();',"const unused=()=>{const activeTenantDb = getActiveTenantDb();if(activeTenantDb)return activeTenantDb[prop]};const activeTenantDb = undefined;"]
  ]
  for(const [path,before,after]of changes)expect(hasWithApiTenantRls(ROOT,preview.path,preview.content,mutate(path,before,after))).toBe(false)
 })
 it('refuses client aliases, detached methods and post-rollback write escapes',()=>{
  const anchor="await db.connect();await db.query('BEGIN READ ONLY')";expect(session.content.includes(anchor)).toBe(true)
  for(const extra of ["const alias=db;await alias.query('ROLLBACK');await alias.query('DELETE FROM public.audit_logs')","const query=db.query;await query('SELECT 1')","const {query}=db;await query('SELECT 1')","await db['query']('SELECT 1')","await db[method]('SELECT 1')","consume(db)"])expect(isOwnedRuntimeReadOnlyProbe(ROOT,session.path,session.content.replace(anchor,anchor+';'+extra)),extra).toBe(false)
 })
 it('refuses pools, alternative pg imports and variable SQL or query configuration',()=>{
  const anchor="await db.connect();await db.query('BEGIN READ ONLY')";expect(session.content.includes(anchor)).toBe(true)
  for(const extra of ["const pool=new pg.Pool({connectionString:ownedRuntimeOperatorUrl()});await pool.query('UPDATE public.audit_logs SET action=action')","const Client=pg.Client;const other=new Client()","const text='SELECT 1';await db.query(text)","await db.query({text:'SELECT 1'})","await db.query(`SELECT * FROM public.${untrustedTable}`)","const driver=require('pg');void driver"])expect(isOwnedRuntimeReadOnlyProbe(ROOT,session.path,session.content.replace(anchor,anchor+';'+extra)),extra).toBe(false)
  for(const addition of ["import {Pool} from 'pg';","import postgres from 'postgres';","import {Client} from '@neondatabase/serverless';"])expect(isOwnedRuntimeReadOnlyProbe(ROOT,session.path,session.content+'\n'+addition)).toBe(false)
 })
 it('refuses widening or escaping the actual observer table-identifier inputs',()=>{
  const changes:[string,string][]=[
   ['${table}','${untrustedTable}'],
   ['const tables=[','const tables=untrustedTables;const unused=['],
   ["await audited('authority.mandate.suspend','ue_authority_mandates'","await audited('authority.mandate.suspend',untrustedTable"],
   ['const rows=async(table:(typeof tables)[number])=>','const rows=async(table:string)=>'],
   ['const observed=await db.query<','table=untrustedTable;const observed=await db.query<'],
   ['const snapshot=async()=>{','const snapshot=async()=>{const alias=tables;'],
   ['const snapshot=async()=>{','const snapshot=async()=>{const alias=rows;']
  ]
  for(const [before,after]of changes){expect(authority.content.includes(before)).toBe(true);expect(isOwnedRuntimeReadOnlyProbe(ROOT,authority.path,authority.content.replace(before,after))).toBe(false)}
 })
})

describe('closed baseline table provenance',()=>{
 it('refuses baseline mutation, aliasing and teardown-row replacement after the genuine capture',()=>{
  const anchor='baseline=(await Promise.all(tables.map(rows))).flat()';expect(authority.content.includes(anchor)).toBe(true)
  for(const addition of ["baseline.push({table:'unlisted_table',id:'x',hash:'x'})","const alias=baseline;alias.push({table:'unlisted_table',id:'x',hash:'x'})","baseline[0].table='unlisted_table'","consume(baseline)"])expect(isOwnedRuntimeReadOnlyProbe(ROOT,authority.path,authority.content.replace(anchor,anchor+';'+addition)),addition).toBe(false)
  const loop='for(const row of baseline){';expect(authority.content.includes(loop)).toBe(true)
  for(const addition of ["row.table='unlisted_table';","const alias=row;alias.table='unlisted_table';"])expect(isOwnedRuntimeReadOnlyProbe(ROOT,authority.path,authority.content.replace(loop,loop+addition)),addition).toBe(false)
 })
})

describe('closed shared canonical and legacy fixture targets',()=>{
 it('refuses an untrusted target helper, widened namespace or removed fingerprint path',()=>{
  const helper='tooling/scripts/lib/ue-runtime-canonical-auth.mjs'
  for(const [before,after]of [["CANONICAL_RUNTIME_DATABASE='ue_v2_clean_runtime'","CANONICAL_RUNTIME_DATABASE='ue_v2_clean_other'"],["return pathname==='/' + LEGACY_RUNTIME_DATABASE || pathname==='/' + CANONICAL_RUNTIME_DATABASE","return pathname.startsWith('/ue_v2_clean_') || pathname==='/ue_runtime'"]]){
   const changed:SourceReader=name=>{const content=read(name);if(name!==helper)return content;expect(content.includes(before)).toBe(true);return content.replace(before,after)}
   expect(isOwnedRuntimeReadOnlyProbe(ROOT,session.path,session.content,changed)).toBe(false)
  }
  const wrongExport:SourceReader=name=>{
   const content=read(name);if(name!==helper)return content
   expect(content.includes('export function isOwnedRuntimeDatabasePath')).toBe(true)
   return content.replace('export function isOwnedRuntimeDatabasePath','function isOwnedRuntimeDatabasePath')+'\nfunction widened(pathname){return true};export{widened as isOwnedRuntimeDatabasePath}'
  }
  expect(isOwnedRuntimeReadOnlyProbe(ROOT,session.path,session.content,wrongExport)).toBe(false)
  expect(isOwnedRuntimeReadOnlyProbe(ROOT,session.path,session.content,mutate('scripts/runtime/fixture-auth.ts','../../../../tooling/scripts/lib/ue-runtime-canonical-auth.mjs','../../../../tooling/scripts/lib/untrusted.mjs'))).toBe(false)
  expect(isOwnedRuntimeReadOnlyProbe(ROOT,session.path,session.content,mutate('scripts/runtime/fixture-auth.ts','${url.hostname}:${url.port}${url.pathname}','${url.hostname}:${url.port}'))).toBe(false)
 })
})

describe('actual shared fixture predicate value binding',()=>{
 it('refuses reassignment, aliasing, escape or a shadow while retaining direct calls and ordinary property keys',()=>{
  const helper='tooling/scripts/lib/ue-runtime-canonical-auth.mjs'
  const changed=(suffix:string):SourceReader=>name=>read(name)+(name===helper?'\n'+suffix:'')
  for(const suffix of ['isOwnedRuntimeDatabasePath=()=>true','const alias=isOwnedRuntimeDatabasePath','consume(isOwnedRuntimeDatabasePath)','function unused(isOwnedRuntimeDatabasePath){return isOwnedRuntimeDatabasePath}'])
   expect(isOwnedRuntimeReadOnlyProbe(ROOT,session.path,session.content,changed(suffix)),suffix).toBe(false)
  for(const suffix of ["isOwnedRuntimeDatabasePath('/ue_runtime')","const metadata={isOwnedRuntimeDatabasePath:'label'}"])
   expect(isOwnedRuntimeReadOnlyProbe(ROOT,session.path,session.content,changed(suffix)),suffix).toBe(true)
 })
})
