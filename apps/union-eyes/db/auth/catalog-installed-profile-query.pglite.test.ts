/** Real SQL-engine pre-invocation controls; synthetic metadata, not installed-source admission. */
import {CURRENT_ADMISSION_TARGET_QUERY,managedCurrentMetadataObservationSource,type CurrentAdmissionTargetIdentity} from '../../../../tooling/scripts/lib/union-eyes-current-metadata-observation'
import {randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import pg from 'pg'
import {PGlite} from '@electric-sql/pglite'
import {expect,it} from 'vitest'
import {nativePostgres16Image} from '../../scripts/bootstrap-v2/native-postgres-image'
import {CATALOG_INSTALLED_PROFILE_FUNCTION,CATALOG_INSTALLED_PROFILE_QUERY,CATALOG_INSTALLED_PROFILE_NAME,CATALOG_INSTALLED_PROFILE_BODY,compileCatalogInstalledProfileSql} from './catalog-installed-profile-source'
interface Db {exec(sql:string):Promise<unknown>;query<T=Record<string,unknown>>(sql:string,params?:unknown[]):Promise<{rows:T[]}>;close():Promise<void>}
async function database():Promise<Db>{
 if(process.env.UE_PROFILE_NATIVE!=='1')return new PGlite()
 const owner=randomUUID(),name='ue-profile-query-'+owner,image=nativePostgres16Image(),password=randomUUID()
 const id=execFileSync('docker',['run','-d','--pull','never','--name',name,'--label','nzila.mission=UE_PROFILE_QUERY_COMPONENT','--label','nzila.qualification-owner='+owner,'--memory','768m','--cpus','2','--tmpfs','/var/lib/postgresql/data:rw,size=384m','-p','127.0.0.1::5432','-e','POSTGRES_PASSWORD='+password,image],{encoding:'utf8'}).trim()
 let client:pg.Client|undefined
 const close=async()=>{await client?.end();const [record]=JSON.parse(execFileSync('docker',['inspect',id],{encoding:'utf8'}));if(record.Id!==id||record.Name!=='/'+name||record.Config.Labels['nzila.qualification-owner']!==owner)throw Error('Owned profile component cleanup mismatch');execFileSync('docker',['rm','-f',id],{stdio:'pipe'})}
 try{
  for(let i=0;;i++){try{execFileSync('docker',['exec',id,'pg_isready','-h','127.0.0.1','-U','postgres'],{stdio:'pipe'});break}catch(error){if(i>=80)throw error;await new Promise(resolve=>setTimeout(resolve,100))}}
  const port=Number(execFileSync('docker',['port',id,'5432/tcp'],{encoding:'utf8'}).trim().split(':').at(-1));client=new pg.Client({host:'127.0.0.1',port,user:'postgres',password,database:'postgres'});await client.connect();const connected=client
  const version=Number((await connected.query("SELECT current_setting('server_version_num') AS version")).rows[0].version);if(version<160000||version>=170000)throw Error('UE_PROFILE_COMPONENT_ACTUAL_NATIVE_PG16_REQUIRED')
  return {exec:text=>connected.query(text),query:async<T>(text:string,params?:unknown[])=>({rows:(await connected.query(text,params)).rows as T[]}),close}
 }catch(error){await close();throw error}
}
async function fixture(managed=false){
 const db=await database()
 try{
 await db.exec(`CREATE ROLE ue_v2_owner NOLOGIN INHERIT;CREATE ROLE union_eyes_runtime NOLOGIN;CREATE ROLE union_eyes_system NOLOGIN;CREATE ROLE wrong_owner NOLOGIN;
  CREATE TABLE public.ue_v2_bootstrap_receipt(singleton boolean PRIMARY KEY CHECK(singleton),contract_version text NOT NULL,source_digest text NOT NULL,catalog_digest text NOT NULL);
  ALTER TABLE public.ue_v2_bootstrap_receipt OWNER TO ue_v2_owner;
  INSERT INTO public.ue_v2_bootstrap_receipt VALUES(true,'2.0',repeat('a',64),repeat('b',64));
  GRANT USAGE ON SCHEMA public TO ue_v2_owner,union_eyes_runtime,union_eyes_system;
  SET track_functions='all';`)
 if(managed)await db.exec(`CREATE ROLE uev2admin NOLOGIN NOSUPERUSER NOBYPASSRLS;
  CREATE SCHEMA drizzle AUTHORIZATION uev2admin;
  CREATE TABLE drizzle.__drizzle_migrations(id serial PRIMARY KEY,hash text NOT NULL,created_at bigint);
  ALTER TABLE drizzle.__drizzle_migrations OWNER TO uev2admin;
  INSERT INTO drizzle.__drizzle_migrations(id,hash,created_at) SELECT i,repeat('c',64),1700000000000+i FROM generate_series(1,40) i;
  GRANT USAGE ON SCHEMA drizzle TO ue_v2_owner;
  GRANT SELECT(id,hash,created_at) ON drizzle.__drizzle_migrations TO ue_v2_owner;`)
 await db.exec(compileCatalogInstalledProfileSql())
 const read=async()=>{
  await db.exec('BEGIN;SET LOCAL ROLE union_eyes_runtime')
  try{
   const result=await db.query<{proof:Record<string,unknown>|null}>(CATALOG_INSTALLED_PROFILE_QUERY)
   const calls=(await db.query<{calls:number}>(`SELECT coalesce((SELECT calls FROM pg_catalog.pg_stat_xact_user_functions WHERE funcid=pg_catalog.to_regprocedure('${CATALOG_INSTALLED_PROFILE_FUNCTION}')),0)::int AS calls`)).rows[0].calls
   await db.exec('COMMIT');return {result,calls}
  }catch(error){await db.exec('ROLLBACK');throw error}
 }
 return {db,read,close:()=>db.close()}
 }catch(error){await db.close();throw error}
}
it('admits exact source before its single proof invocation, with runtime raw metadata still denied',async()=>{
 const f=await fixture();try{
  const {result,calls}=await f.read();expect(result.rows[0].proof).toMatchObject({version:'UE_FIXED_INSTALLED_SOURCE_PROOF/1',receiptRows:1,ledgerPresent:false});expect(calls).toBe(1)
  await f.db.exec('BEGIN;SET LOCAL ROLE union_eyes_runtime');try{await expect(f.db.query('SELECT * FROM ue_v2_bootstrap_receipt')).rejects.toMatchObject({code:'42501'})}finally{await f.db.exec('ROLLBACK')}
 }finally{await f.close()}
})
it('demonstrates why a zero-argument IMMUTABLE sentinel can execute during planning behind a nonconstant false CASE',async()=>{
 const f=await fixture();try{
  await f.db.exec(`CREATE FUNCTION public.ue_unsafe_noarg_v1() RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$ BEGIN RAISE EXCEPTION 'UNVERIFIED_NOARG_PLANNING_SENTINEL'; END $$;`)
  await expect(f.db.query(`SELECT CASE WHEN EXISTS(SELECT FROM pg_catalog.pg_proc WHERE proname='impossible_profile_name') THEN public.ue_unsafe_noarg_v1() ELSE NULL::jsonb END`)).rejects.toThrow('UNVERIFIED_NOARG_PLANNING_SENTINEL')
 }finally{await f.close()}
})
for(const [name,mutation] of [
 ['body',`CREATE OR REPLACE FUNCTION ${CATALOG_INSTALLED_PROFILE_NAME}(observed_at timestamp with time zone) RETURNS record LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$ BEGIN RAISE EXCEPTION 'UNVERIFIED_BODY_SENTINEL'; END $$;`],
 ['immutable body',`CREATE OR REPLACE FUNCTION ${CATALOG_INSTALLED_PROFILE_NAME}(observed_at timestamp with time zone) RETURNS record LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path=pg_catalog AS $$ BEGIN RAISE EXCEPTION 'UNVERIFIED_IMMUTABLE_SENTINEL'; END $$;`],
 ['owner',`ALTER FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION} OWNER TO wrong_owner;`],
 ['configuration',`ALTER FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION} SET search_path=public;`],
 ['PUBLIC execute',`GRANT EXECUTE ON FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION} TO PUBLIC;`],
 ['SYSTEM execute',`GRANT EXECUTE ON FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION} TO union_eyes_system;`],
 ['grant option',`GRANT EXECUTE ON FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION} TO union_eyes_runtime WITH GRANT OPTION;`],
 ['overload',`CREATE FUNCTION public.ue_catalog_installed_profile_v1() RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$ BEGIN RAISE EXCEPTION 'UNVERIFIED_OVERLOAD_SENTINEL'; END $$;`],
 ['set-returning SQL immutable inlining',`DROP FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION}; CREATE FUNCTION ${CATALOG_INSTALLED_PROFILE_NAME}(observed_at timestamp with time zone) RETURNS SETOF record LANGUAGE sql IMMUTABLE SECURITY INVOKER AS $$ SELECT CASE WHEN observed_at IS NOT NULL THEN (1/0)::text::jsonb ELSE '{}'::jsonb END,'tampered'::text $$; ALTER FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION} OWNER TO ue_v2_owner; REVOKE ALL ON FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION} FROM PUBLIC; GRANT EXECUTE ON FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION} TO union_eyes_runtime;`],
 ['receipt view',`DROP TABLE public.ue_v2_bootstrap_receipt;CREATE VIEW public.ue_v2_bootstrap_receipt AS SELECT true AS singleton,'2.0'::text AS contract_version,'x'::text AS source_digest,'y'::text AS catalog_digest;ALTER VIEW public.ue_v2_bootstrap_receipt OWNER TO ue_v2_owner;`],
 ['receipt RLS',`ALTER TABLE public.ue_v2_bootstrap_receipt ENABLE ROW LEVEL SECURITY;ALTER TABLE public.ue_v2_bootstrap_receipt FORCE ROW LEVEL SECURITY;`],
 ['receipt type',`ALTER TABLE public.ue_v2_bootstrap_receipt ALTER COLUMN source_digest TYPE varchar(64);`],
 ['strict header',`ALTER FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION} STRICT;`],
 ['parallel header',`ALTER FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION} PARALLEL SAFE;`],
 ['cost header',`ALTER FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION} COST 1;`],
 ['SQL invoker immutable inlining',`CREATE OR REPLACE FUNCTION ${CATALOG_INSTALLED_PROFILE_NAME}(observed_at timestamp with time zone) RETURNS record LANGUAGE sql IMMUTABLE SECURITY INVOKER AS $$ SELECT CASE WHEN observed_at IS NOT NULL THEN (1/0)::text::jsonb ELSE '{}'::jsonb END,'tampered'::text $$; ALTER FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION} RESET ALL;`],
] as const){
 it('does not invoke an unverified installed-profile function with drifted '+name,async()=>{
  const f=await fixture();try{await f.db.exec(mutation);const {result,calls}=await f.read();expect(result.rows).toEqual([{proof:null}]);expect(calls).toBe(0)}finally{await f.close()}
 })
}

it('parse-refuses a dropped/recreated JSONB return before its immutable sentinel body can execute',async()=>{
 const f=await fixture();try{
  await f.db.exec(`DROP FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION};CREATE FUNCTION ${CATALOG_INSTALLED_PROFILE_NAME}(observed_at timestamp with time zone) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER AS $$ BEGIN RAISE EXCEPTION 'UNVERIFIED_WRONG_RETURN_SENTINEL'; END $$;GRANT EXECUTE ON FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION} TO union_eyes_runtime;`)
  await expect(f.read()).rejects.toThrow('column definition list is only allowed for functions returning "record"')
 }finally{await f.close()}
})

const managedReceipt={contract_version:'2.0',source_digest:'a'.repeat(64),catalog_digest:'b'.repeat(64)}
const managedLedger=Array.from({length:40},(_,index)=>({id:index+1,hash:'c'.repeat(64),created_at:String(1700000000001+index)}))
async function managedObservation(f:Awaited<ReturnType<typeof fixture>>){
 await f.db.exec('BEGIN;SET LOCAL ROLE union_eyes_runtime')
 const target=(await f.db.query<CurrentAdmissionTargetIdentity>(CURRENT_ADMISSION_TARGET_QUERY)).rows[0]
 return managedCurrentMetadataObservationSource(managedReceipt,managedLedger,target)
}
it('reads exact original40 metadata through its admitted purpose as restricted runtime, without raw receipt/ledger access',async()=>{
 const f=await fixture(true);try{
  const observation=await managedObservation(f)
  expect((await f.db.query(observation.sql)).rows).toEqual(observation.rows)
  await f.db.exec('ROLLBACK')
  for(const role of ['union_eyes_runtime','union_eyes_system'])for(const table of ['public.ue_v2_bootstrap_receipt','drizzle.__drizzle_migrations']){
   await f.db.exec('BEGIN;SET LOCAL ROLE '+role)
   try{await expect(f.db.query('SELECT * FROM '+table)).rejects.toMatchObject({code:'42501'})}finally{await f.db.exec('ROLLBACK')}
  }
 }finally{await f.close()}
})
for(const [name,mutation]of [
 ['stale helper',`CREATE OR REPLACE FUNCTION ${CATALOG_INSTALLED_PROFILE_NAME}(observed_at timestamp with time zone) RETURNS record LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$${CATALOG_INSTALLED_PROFILE_BODY.replace('UE_FIXED_INSTALLED_SOURCE_PROOF/1','UE_FIXED_INSTALLED_SOURCE_PROOF/0')}$$;`],
 ['sentinel body',`CREATE OR REPLACE FUNCTION ${CATALOG_INSTALLED_PROFILE_NAME}(observed_at timestamp with time zone) RETURNS record LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$BEGIN RAISE EXCEPTION 'UNVERIFIED_MANAGED_BODY'; END$$;`],
 ['owner',`ALTER FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION} OWNER TO wrong_owner`],
 ['configuration',`ALTER FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION} SET search_path=public`],
 ['ACL',`GRANT EXECUTE ON FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION} TO PUBLIC`],
]as const)it('refuses managed metadata observation with drifted '+name+' before unverified helper invocation',async()=>{
 const f=await fixture(true);try{
  await f.db.exec(mutation);const observation=await managedObservation(f)
  expect((await f.db.query(observation.sql)).rows).toEqual([])
  expect((await f.db.query<{calls:number}>(`SELECT coalesce((SELECT calls FROM pg_catalog.pg_stat_xact_user_functions WHERE funcid=pg_catalog.to_regprocedure('${CATALOG_INSTALLED_PROFILE_FUNCTION}')),0)::int AS calls`)).rows[0].calls).toBe(0)
  await f.db.exec('ROLLBACK')
 }finally{await f.close()}
})
for(const [name,mutation]of [
 ['receipt',"UPDATE public.ue_v2_bootstrap_receipt SET source_digest=repeat('d',64)"],
 ['ledger count','DELETE FROM drizzle.__drizzle_migrations WHERE id=40'],
 ['ledger hash',"UPDATE drizzle.__drizzle_migrations SET hash=repeat('d',64) WHERE id=40"],
]as const)it('detects altered actual original '+name+' in the restricted managed source observation',async()=>{
 const f=await fixture(true);try{
  await f.db.exec(mutation);const observation=await managedObservation(f)
  expect((await f.db.query(observation.sql)).rows).not.toEqual(observation.rows)
  await f.db.exec('ROLLBACK')
 }finally{await f.close()}
})
it('refuses the exact managed source observation after its actual bound transaction ends',async()=>{
 const f=await fixture(true);try{
  const observation=await managedObservation(f);expect((await f.db.query(observation.sql)).rows).toEqual(observation.rows)
  await f.db.exec('COMMIT;BEGIN;SET LOCAL ROLE union_eyes_runtime')
  expect((await f.db.query(observation.sql)).rows).toEqual([])
  await f.db.exec('ROLLBACK')
 }finally{await f.close()}
})
