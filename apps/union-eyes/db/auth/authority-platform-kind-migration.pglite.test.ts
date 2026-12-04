/** Actual forward SQL/catalog proof in a disposable component database; native admission is separate. */
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AUTHORITY_ISSUER_BODY } from './authority-issuer-guards'

const migration=readFileSync(resolve(__dirname,'../migrations-platform/0110_authority_platform_kind_parity.sql'),'utf8')
//0110 owns its frozen historical postimage. Later programmes legitimately
// change the current compiler body and must never become0110's fixture input.
const installedBodies=[...migration.matchAll(/AS \$issuer_body\$([\s\S]*?)\$issuer_body\$/g)]
if(installedBodies.length!==1)throw new Error('Exact0110 issuer body required')
const historicalIssuerBody=installedBodies[0][1]!
if(createHash('sha256').update(historicalIssuerBody).digest('hex')!=='9ec2d542afd04568f74df2a456789ecddeef53980317c47cd1f73138a377b563')throw new Error('Frozen0110 issuer postimage changed')
async function fixture(){
 const pg=new PGlite()
 await pg.exec(`CREATE ROLE ue_v2_owner;CREATE ROLE union_eyes_runtime;CREATE ROLE union_eyes_system;
   GRANT CREATE ON SCHEMA public TO ue_v2_owner;SET ROLE ue_v2_owner;
   CREATE TABLE public.ue_authority_issuance_rules(id uuid);
   CREATE TABLE public.ue_authority_mandates(id integer PRIMARY KEY,retained text);
   CREATE TABLE public.ue_authority_delegations(id integer PRIMARY KEY,retained text);
   CREATE TABLE public.ue_authority_resource_relationships(id integer PRIMARY KEY,retained text);
   CREATE FUNCTION public.ue_authority_guard_issuer() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER
     SET search_path=pg_catalog,public,pg_temp AS $body$${historicalIssuerBody}$body$;
   REVOKE ALL ON FUNCTION public.ue_authority_guard_issuer() FROM PUBLIC;`)
 for(const name of ['ue_authority_mandates','ue_authority_delegations','ue_authority_resource_relationships']){
  await pg.exec(`INSERT INTO public.${name} VALUES(7,'retained evidence');
    ALTER TABLE public.${name} ENABLE ROW LEVEL SECURITY;ALTER TABLE public.${name} FORCE ROW LEVEL SECURITY;
    CREATE TRIGGER ue_authority_guard_issuer BEFORE INSERT OR UPDATE ON public.${name} FOR EACH ROW EXECUTE FUNCTION public.ue_authority_guard_issuer()`)
 }
 await pg.exec('RESET ROLE')
 return pg
}
async function retained(pg:PGlite){
 return (await pg.query(`SELECT c.relname,t.oid::text AS trigger_oid,p.oid::text AS function_oid,
   (SELECT retained FROM public.ue_authority_mandates WHERE id=7) AS retained
   FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_proc p ON p.oid=t.tgfoid
   WHERE p.proname='ue_authority_guard_issuer' ORDER BY c.relname`)).rows
}
describe('exact preserving platform-kind forward migration',()=>{
 it('preserves rows and function/trigger identities when the exact0110 historical postimage is installed',async()=>{
  const pg=await fixture();try{
   const before=await retained(pg);await pg.exec(migration);await pg.exec(migration)
   expect(await retained(pg)).toEqual(before)
   expect((await pg.query<{prosrc:string}>(`SELECT prosrc FROM pg_proc WHERE oid='public.ue_authority_guard_issuer()'::regprocedure`)).rows[0].prosrc).toBe(historicalIssuerBody)
  }finally{await pg.close()}
 })
 it('refuses to replay0110 over the actual later Clerk programme without regressing its body',async()=>{
  const pg=await fixture();try{
   expect(AUTHORITY_ISSUER_BODY).not.toBe(historicalIssuerBody)
   await pg.exec(`SET ROLE ue_v2_owner;CREATE OR REPLACE FUNCTION public.ue_authority_guard_issuer() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp AS $body$${AUTHORITY_ISSUER_BODY}$body$;RESET ROLE`)
   const before=await retained(pg)
   await expect(pg.exec(migration)).rejects.toThrow('Platform kind exact issuer body/metadata/ACL differs')
   expect(await retained(pg)).toEqual(before)
   expect((await pg.query<{prosrc:string}>(`SELECT prosrc FROM pg_proc WHERE oid='public.ue_authority_guard_issuer()'::regprocedure`)).rows[0].prosrc).toBe(AUTHORITY_ISSUER_BODY)
  }finally{await pg.close()}
 })
 it('refuses divergent bodies, metadata, ACLs, overloads and trigger paths without modifying evidence',async()=>{
  const pg=await fixture();try{
   const before=await retained(pg)
   const mutations=[
    `CREATE OR REPLACE FUNCTION public.ue_authority_guard_issuer() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp AS $body$${historicalIssuerBody}\n-- unreviewed body$body$`,
    'ALTER FUNCTION public.ue_authority_guard_issuer() SECURITY DEFINER',
    'ALTER FUNCTION public.ue_authority_guard_issuer() STABLE',
    'ALTER FUNCTION public.ue_authority_guard_issuer() STRICT',
    'ALTER FUNCTION public.ue_authority_guard_issuer() SET search_path=public,pg_catalog',
    'GRANT EXECUTE ON FUNCTION public.ue_authority_guard_issuer() TO PUBLIC',
    'GRANT EXECUTE ON FUNCTION public.ue_authority_guard_issuer() TO union_eyes_runtime',
    'GRANT EXECUTE ON FUNCTION public.ue_authority_guard_issuer() TO union_eyes_system WITH GRANT OPTION',
    'ALTER FUNCTION public.ue_authority_guard_issuer() OWNER TO postgres',
    `CREATE FUNCTION public.ue_authority_guard_issuer(text DEFAULT 'unexpected') RETURNS boolean LANGUAGE sql AS $$ SELECT false $$`,
    'ALTER TABLE public.ue_authority_mandates DISABLE TRIGGER ue_authority_guard_issuer',
    `DROP TRIGGER ue_authority_guard_issuer ON public.ue_authority_mandates;CREATE TRIGGER ue_authority_guard_issuer BEFORE UPDATE OF retained ON public.ue_authority_mandates FOR EACH ROW EXECUTE FUNCTION public.ue_authority_guard_issuer()`,
    'CREATE TRIGGER unreviewed BEFORE INSERT ON public.ue_authority_mandates FOR EACH ROW EXECUTE FUNCTION public.ue_authority_guard_issuer()',
    'ALTER TABLE public.ue_authority_mandates NO FORCE ROW LEVEL SECURITY',
   ]
   for(const mutation of mutations){
    await pg.exec('BEGIN');await pg.exec(mutation)
    await expect(pg.exec(migration),mutation).rejects.toThrow(/Platform kind/)
    await pg.exec('ROLLBACK');expect(await retained(pg)).toEqual(before)
   }
  }finally{await pg.close()}
 })
 it('defers an uninitialized fresh compiler but refuses a partial canonical install',async()=>{
  const pg=new PGlite();try{
   await pg.exec(migration)
   await pg.exec(`CREATE SCHEMA user_management;CREATE FUNCTION user_management.ue_authority_membership_rows(uuid,text[]) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$`)
   await expect(pg.exec(migration)).rejects.toThrow('partial canonical installation')
  }finally{await pg.close()}
 })
})
