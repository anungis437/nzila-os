/** Controlled real SQL-engine transport components, not native TCP LOGIN or whole catalogue qualification. */
import {PGlite} from '@electric-sql/pglite'
import {drizzle} from 'drizzle-orm/pglite'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {compileCatalogInstalledProfileSql,CATALOG_INSTALLED_PROFILE_QUERY,CATALOG_INSTALLED_TARGET_QUERY} from '../auth/catalog-installed-profile-source'
const state=vi.hoisted(()=>({transaction:undefined as undefined|((operation:unknown,config:unknown)=>Promise<unknown>)}))
vi.mock('@nzila/db',()=>({db:{transaction:(operation:unknown,config:unknown)=>{if(!state.transaction)throw Error('Real SQL transport fixture is not open');return state.transaction(operation,config)}}}))
import {collectNativeCatalogSourceSnapshot,withNativeCatalogReadOnlySnapshot,NATIVE_CATALOG_TRANSACTION_IDENTITY_QUERY} from './catalog-admission-native-check'
let engine:PGlite,transactions=0
beforeEach(async()=>{
 engine=new PGlite();transactions=0
 await engine.exec(`CREATE ROLE ue_v2_owner NOLOGIN;ALTER DATABASE postgres OWNER TO ue_v2_owner;CREATE ROLE union_eyes_runtime NOLOGIN;CREATE ROLE union_eyes_system NOLOGIN;
  CREATE ROLE purpose_login LOGIN NOINHERIT;GRANT union_eyes_runtime TO purpose_login WITH ADMIN FALSE,INHERIT FALSE,SET TRUE;
  REVOKE ALL ON SCHEMA public FROM PUBLIC;GRANT USAGE ON SCHEMA public TO union_eyes_runtime;
  CREATE TABLE public.claims(id uuid);CREATE TABLE public.transport_write_probe(id integer);GRANT INSERT ON public.transport_write_probe TO union_eyes_runtime;
  CREATE TABLE public.ue_v2_bootstrap_receipt(singleton boolean,contract_version text,source_digest text,catalog_digest text);
  INSERT INTO public.ue_v2_bootstrap_receipt VALUES(true,'2.0',repeat('a',64),repeat('b',64));
  ALTER TABLE public.ue_v2_bootstrap_receipt OWNER TO ue_v2_owner;`)
 await engine.exec(compileCatalogInstalledProfileSql())
 await engine.exec('SET SESSION AUTHORIZATION purpose_login')
 const orm=drizzle(engine)
 state.transaction=async(operation,config)=>{
  transactions++
  if(typeof operation!=='function')throw Error('Actual transaction callback required')
  return orm.transaction(async tx=>operation({execute:async(statement:Parameters<typeof tx.execute>[0])=>(await tx.execute(statement)).rows}),config as Parameters<typeof orm.transaction>[1])
 }
})
afterEach(async()=>{state.transaction=undefined;await engine.close()})
async function outside(){return(await engine.query("SELECT session_user::text AS login,current_user::text AS role,current_setting('transaction_read_only') AS read_only")).rows}
async function businessDenied(){await expect(engine.query('SELECT id FROM public.claims LIMIT 0')).rejects.toMatchObject({code:'42501'})}
describe('one real read-only catalogue transport snapshot',()=>{
 it('retains actual installed metadata/backend/transaction identity for all ordered reads and restores the purpose login',async()=>{
  const before=await outside();const statements=[CATALOG_INSTALLED_PROFILE_QUERY,CATALOG_INSTALLED_TARGET_QUERY,CATALOG_INSTALLED_PROFILE_QUERY]
  const snapshot=await withNativeCatalogReadOnlySnapshot(async execute=>{
   const calls:string[]=[]
   const replay=await collectNativeCatalogSourceSnapshot(async statement=>{calls.push(statement);return execute(statement)},statements)
   expect(calls).toHaveLength(3)
   const first=await replay(CATALOG_INSTALLED_PROFILE_QUERY),target=await replay(CATALOG_INSTALLED_TARGET_QUERY),again=await replay(CATALOG_INSTALLED_PROFILE_QUERY)
   expect(first).toEqual(again)
   expect(first[0].proof).toMatchObject({version:'UE_FIXED_INSTALLED_SOURCE_PROOF/1',receiptRows:1,ledgerPresent:false,target:target[0].target})
   await expect(replay('SELECT 123 AS unplanned')).rejects.toThrow('unplanned')
   return(await execute(NATIVE_CATALOG_TRANSACTION_IDENTITY_QUERY))[0]
  })
  expect(snapshot.value).toEqual(snapshot.identity);expect(snapshot.identity.role).toBe('union_eyes_runtime')
  expect(transactions).toBe(1);expect(await outside()).toEqual(before);await businessDenied()
 })
 it('rolls back a real read-only write refusal and restores the unscoped purpose identity',async()=>{
  const before=await outside()
  await expect(withNativeCatalogReadOnlySnapshot(execute=>execute('INSERT INTO public.transport_write_probe VALUES(1)'))).rejects.toMatchObject({cause:{code:'25006'}})
  expect(transactions).toBe(1);expect(await outside()).toEqual(before);await businessDenied()
  await engine.exec('SET SESSION AUTHORIZATION postgres')
  expect((await engine.query('SELECT count(*)::integer AS n FROM public.transport_write_probe')).rows).toEqual([{n:0}])
 })
 it('rolls back an interrupted operation without leaking SET LOCAL or a success receipt',async()=>{
  const before=await outside()
  await expect(withNativeCatalogReadOnlySnapshot(async execute=>{await execute(CATALOG_INSTALLED_PROFILE_QUERY);throw Error('controlled interrupted transport')})).rejects.toThrow('controlled interrupted transport')
  expect(transactions).toBe(1);expect(await outside()).toEqual(before);await businessDenied()
 })
 it('refuses a real role escalation and restores the original restricted context',async()=>{
  const before=await outside()
  await expect(withNativeCatalogReadOnlySnapshot(execute=>execute('SET LOCAL ROLE ue_v2_owner'))).rejects.toMatchObject({cause:{code:'42501'}})
  expect(transactions).toBe(1);expect(await outside()).toEqual(before);await businessDenied()
 })
})
