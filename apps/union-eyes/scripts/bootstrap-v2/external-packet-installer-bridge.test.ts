/** Real SQL role/schema handoff component. Does not install/qualify the full114 product or a native LOGIN. */
import {compileExternalPacketCurrentInstallationSql} from '../../db/auth/external-packet-companion'
import {readFileSync} from 'node:fs'
import {parseSql} from '../lib/sql-census/parse'
import {compileMinimumRoleProvisioningSql} from './minimum-installer'
import {compileSyntheticAuthFixtureSql} from './auth-fixture'
import {EXTERNAL_PACKET_SOURCE_TABLES,EXTERNAL_PACKET_RESPONDENT_COLUMNS} from '../../lib/representation-workflows/external-packet-source-policies'
import {PGlite} from '@electric-sql/pglite'
import {describe,expect,it} from 'vitest'
import {compileExternalPacketRolePreparationSql,compileExternalPacketRoleFinalizationSql,compileExternalPacketInstallerBridge,externalPacketAtomicStatement,assertExternalPacketInstallerBridge} from './external-packet-installer-bridge'
import {INSTALLER_OWNER_CONTEXT_QUERY} from '../../db/auth/installer-owner-context'
async function fixture(canonicalOwner:boolean){
 const db=new PGlite()
 await db.exec('CREATE ROLE ue_v2_owner NOLOGIN INHERIT;CREATE ROLE nzila_auth_org_authority_reader NOLOGIN NOINHERIT;CREATE ROLE ue_external_packet_reader NOLOGIN NOINHERIT;CREATE SCHEMA user_management;')
 if(canonicalOwner){const name=String((await db.query<{name:string}>('SELECT current_database() AS name')).rows[0].name);await db.exec('ALTER DATABASE "'+name.replaceAll('"','""')+'" OWNER TO ue_v2_owner')}
 return db
}
/** Exact current table CREATE/type statements and actual compiled predecessor functions.
 * Foreign-key/index/full-geometry and application behaviour are separate source/native gates. */
async function atomicFixture(){
 const db=new PGlite()
 try{
  await db.exec(compileMinimumRoleProvisioningSql({postgresMajor:16}))
  await db.exec(`ALTER DATABASE postgres OWNER TO ue_v2_owner;CREATE ROLE ue_v2_fixture_installer LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
   GRANT ue_v2_owner TO ue_v2_fixture_installer WITH ADMIN FALSE,INHERIT FALSE,SET TRUE;REVOKE ALL ON SCHEMA public FROM PUBLIC;`)
  await db.exec(compileSyntheticAuthFixtureSql())
  const bridge=await compileExternalPacketInstallerBridge('postgres')
  const physical=JSON.parse(readFileSync(new URL('../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json',import.meta.url),'utf8')) as {statements:Array<{sql:string}>}
  const required=new Set<string>([...EXTERNAL_PACKET_SOURCE_TABLES,'ue_external_packet_requests','ue_external_packet_events','ue_authority_requests','audit_logs'])
  for(const programme of [...bridge.prerequisiteProgrammes,bridge.programme])for(const match of programme.matchAll(/\b(?:public\.)?([a-z][a-z0-9_]+)%ROWTYPE/gi))required.add(match[1])
  for(const statement of physical.statements){
   if(/^CREATE TYPE\b/i.test(statement.sql.trim()))await db.exec(statement.sql)
  }
  for(const statement of physical.statements){
   if(!/^CREATE TABLE\b/i.test(statement.sql.trim()))continue
   const parsed=await parseSql(statement.sql);if(!parsed.ok)throw Error('Current constructor source table must parse')
   const relation=parsed.statements[0]?.CreateStmt?.relation
   if(!relation||relation.schemaname&&relation.schemaname!=='public'||!required.has(relation.relname))continue
   await db.exec(statement.sql)
   await db.exec(`ALTER TABLE public."${relation.relname}" OWNER TO ue_v2_owner;ALTER TABLE public."${relation.relname}" ENABLE ROW LEVEL SECURITY;ALTER TABLE public."${relation.relname}" FORCE ROW LEVEL SECURITY;`)
   required.delete(relation.relname)
  }
  if(required.size)throw Error('Missing actual source constructor tables: '+[...required].join(','))
  for(const programme of bridge.prerequisiteProgrammes){
   const parsed=await parseSql(programme);if(!parsed.ok)throw Error('Actual constructor predecessor must parse')
   for(const [index,node] of parsed.statements.entries())if(node.CreateFunctionStmt||node.AlterOwnerStmt?.objectType==='OBJECT_FUNCTION'||node.GrantStmt?.objtype==='OBJECT_FUNCTION')await db.exec(parsed.texts[index])
  }
  await db.exec(bridge.provisionSql)
  const execute=async(sql:string)=>(await db.query(sql)).rows as Record<string,unknown>[]
  await assertExternalPacketInstallerBridge(bridge,execute)
  return{db,bridge,execute}
 }catch(error){await db.close();throw error}
}
describe('fixed114 private-role construction handoff',()=>{
 it.each([false,true])('preserves actual database/schema/owner CREATE topology and removes every temporary edge (canonical owner=%s)',async canonical=>{
  const db=await fixture(canonical)
  try{
   // Intended permanent USAGE is declared explicitly; only CREATE and SET membership are borrowed.
   await db.exec('GRANT USAGE ON SCHEMA public,user_management TO ue_external_packet_reader')
   const before=(await db.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows
   await db.exec('BEGIN')
   await db.exec(compileExternalPacketRolePreparationSql({rolesPreprovisioned:true}))
   expect((await db.query<{can_create:boolean}>("SELECT has_schema_privilege('ue_external_packet_reader','public','CREATE') AS can_create")).rows[0].can_create).toBe(true)
   await db.exec(compileExternalPacketRoleFinalizationSql());await db.exec('COMMIT')
   expect((await db.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows).toEqual(before)
   expect((await db.query<{n:number}>("SELECT count(*)::integer AS n FROM pg_auth_members m JOIN pg_roles r ON r.oid IN(m.roleid,m.member) WHERE r.rolname='ue_external_packet_reader'")).rows[0].n).toBe(0)
   for(const role of ['ue_external_packet_reader','nzila_auth_org_authority_reader'])expect((await db.query<{allowed:boolean}>('SELECT has_schema_privilege($1,\'public\',\'CREATE\') AS allowed',[role])).rows[0].allowed).toBe(false)
  }finally{await db.close()}
 })
 it('refuses a login-capable or already-privileged role without adopting or masking its authority',async()=>{
  for(const mutation of ['ALTER ROLE ue_external_packet_reader LOGIN','GRANT CREATE ON SCHEMA public TO ue_external_packet_reader','GRANT ue_external_packet_reader TO union_eyes_test_holder']){
   const db=await fixture(false)
   try{
    await db.exec('CREATE ROLE union_eyes_test_holder NOLOGIN NOINHERIT');await db.exec(mutation)
    const before=(await db.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows
    await db.exec('BEGIN')
    try{await db.exec(compileExternalPacketRolePreparationSql({rolesPreprovisioned:true}));throw Error('Malformed role was adopted')}catch(error){await db.exec('ROLLBACK');expect(String(error)).toMatch(/EXACT_UNUSED_OWNER_REQUIRED|initially have no CREATE/)}
    expect((await db.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows).toEqual(before)
   }finally{await db.close()}
  }
 })
 it('removes only the source-attested leading role AST node and rejects subsequent control statements',async()=>{
  const programme=compileExternalPacketCurrentInstallationSql()
  expect(await externalPacketAtomicStatement(programme)).toBe(programme.replace(/^\s*SET LOCAL ROLE ue_v2_owner;/,''))
  for(const control of ['RESET ROLE','SET SESSION AUTHORIZATION postgres','SET LOCAL ROLE ue_v2_owner','BEGIN','COMMIT','DISCARD ALL','DO $$ BEGIN NULL; END $$'])
   await expect(externalPacketAtomicStatement(programme+';'+control+';')).rejects.toThrow('session-control')
  for(const prefix of ['SET ROLE ue_v2_owner;','SET LOCAL ROLE postgres;','SELECT 1;'])
   await expect(externalPacketAtomicStatement(prefix+programme)).rejects.toThrow('leading')
 })
 it('publishes exactly one fixed nonparameterized source-attested endpoint with no split privilege-lease calls',async()=>{
  const bridge=await compileExternalPacketInstallerBridge('postgres')
  expect(bridge.helperFunctions).toHaveLength(1)
  expect(bridge.helperFunctions[0].signature).toBe('ue_v2_packet_installer.construct_packet()')
  expect(bridge.helperFunctions[0].owner).toBe('postgres')
  expect(bridge.helperFunctions[0].executeAcl.map(grant=>grant.role).sort()).toEqual(['postgres','ue_v2_fixture_installer'])
  expect(bridge.constructSql).toBe('SELECT ue_v2_packet_installer.construct_packet();')
  expect(bridge.provisionSql).not.toMatch(/CREATE FUNCTION ue_v2_packet_installer\.(?:prepare|finalize)/)
  expect(bridge.provisionSql).not.toMatch(/GRANT CREATE ON SCHEMA public TO (?:ue_external_packet_reader|nzila_auth_org_authority_reader)/)
 })
 it('executes the entire fixed constructor in implicit autocommit and leaves no callable privileged endpoint or role/CREATE lease',async()=>{
  const {db,bridge}=await atomicFixture()
  try{
   await db.exec('SET SESSION AUTHORIZATION ue_v2_fixture_installer')
   // Deliberately no BEGIN: a split prepare lease would commit here.
   try{await db.query(bridge.constructSql)}catch(error){throw Error('Actual atomic constructor failed: '+String(error)+'; metadata='+String((error as {detail?:unknown}).detail),{cause:error})}
   await expect(db.query(bridge.constructSql)).rejects.toMatchObject({code:'42501'})
   await db.exec('SET ROLE ue_v2_owner');await db.exec(bridge.cleanupSql);await db.exec('RESET ROLE;SET SESSION AUTHORIZATION postgres')
   expect((await db.query<{schema:string|null}>("SELECT to_regnamespace('ue_v2_packet_installer')::text AS schema")).rows[0].schema).toBeNull()
   expect((await db.query<{n:number}>("SELECT count(*)::integer AS n FROM pg_auth_members m JOIN pg_roles r ON r.oid IN(m.roleid,m.member) WHERE r.rolname='ue_external_packet_reader'")).rows[0].n).toBe(0)
   expect((await db.query<{allowed:boolean}>("SELECT has_schema_privilege('ue_external_packet_reader','public','CREATE') AS allowed")).rows[0].allowed).toBe(false)
   expect((await db.query<{n:number}>("SELECT count(*)::integer AS n FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE r.rolname='ue_external_packet_reader'")).rows[0].n).toBe(bridge.sourceFunctions.filter(fn=>fn.owner==='ue_external_packet_reader').length)
   const respondentColumns=(await db.query<{attname:string}>("SELECT attname FROM pg_attribute WHERE attrelid='public.case_respondents'::regclass AND attnum>0 AND NOT attisdropped ORDER BY attname")).rows.map(row=>row.attname)
   expect(respondentColumns).toContain('recorded_by');expect(EXTERNAL_PACKET_RESPONDENT_COLUMNS).not.toContain('recorded_by')
   for(const column of respondentColumns){
    const allowed=(await db.query<{allowed:boolean}>("SELECT has_column_privilege('ue_external_packet_reader','public.case_respondents',$1,'SELECT') AS allowed",[column])).rows[0].allowed
    expect(allowed,column).toBe(EXTERNAL_PACKET_RESPONDENT_COLUMNS.some(required=>required===column))
   }
   for(const role of ['union_eyes_runtime','union_eyes_system'])for(const table of ['ue_external_packet_requests','ue_external_packet_events']){
    expect((await db.query<{allowed:boolean}>("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege($1,$2,'SELECT,INSERT,UPDATE,REFERENCES') AS allowed",[role,'public.'+table])).rows[0].allowed).toBe(false)
    await db.exec('SET SESSION AUTHORIZATION '+role)
    await expect(db.query('SELECT count(*) FROM public.'+table)).rejects.toMatchObject({code:'42501'})
    await db.exec('RESET ROLE;SET SESSION AUTHORIZATION postgres')
   }
  }finally{await db.close()}
 },30000)
 it('refuses ordinary callers and altered source preimages in implicit autocommit without changing functions, ACLs, roles or helper ownership',async()=>{
  const {db,bridge,execute}=await atomicFixture()
  try{
   await db.exec('SET SESSION AUTHORIZATION union_eyes_runtime')
   await expect(db.query(bridge.constructSql)).rejects.toMatchObject({code:'42501'})
   await db.exec('RESET ROLE;SET SESSION AUTHORIZATION postgres')
   const fn=bridge.prerequisiteFunctions[0]
   await db.exec('ALTER FUNCTION '+fn.signature+' SET search_path=public')
   const before=(await db.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows
   await db.exec('SET SESSION AUTHORIZATION ue_v2_fixture_installer')
   await expect(db.query(bridge.constructSql)).rejects.toThrow('EXACT_SOURCE_PREIMAGE')
   await db.exec('RESET ROLE;SET SESSION AUTHORIZATION postgres')
   expect((await db.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows).toEqual(before)
   expect((await db.query<{n:number}>("SELECT count(*)::integer AS n FROM pg_auth_members m JOIN pg_roles r ON r.oid IN(m.roleid,m.member) WHERE r.rolname='ue_external_packet_reader'")).rows[0].n).toBe(0)
   expect((await db.query<{n:number}>("SELECT count(*)::integer AS n FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE r.rolname='ue_external_packet_reader'")).rows[0].n).toBe(0)
   await assertExternalPacketInstallerBridge(bridge,execute)
  }finally{await db.close()}
 },30000)
 it.each(['ALTER TABLE public.case_respondents ADD COLUMN unapproved_probe text','ALTER TABLE public.case_respondents DROP COLUMN recorded_by'])('refuses changed full respondent geometry outside the narrow read grant (%s)',async mutation=>{
  const {db,bridge,execute}=await atomicFixture()
  try{
   await db.exec(mutation)
   const before=(await db.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows
   await db.exec('SET SESSION AUTHORIZATION ue_v2_fixture_installer')
   await expect(db.query(bridge.constructSql)).rejects.toThrow('EXACT_SOURCE_PREIMAGE')
   await db.exec('RESET ROLE;SET SESSION AUTHORIZATION postgres')
   expect((await db.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows).toEqual(before)
   expect((await db.query<{n:number}>("SELECT count(*)::integer AS n FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE r.rolname='ue_external_packet_reader'")).rows[0].n).toBe(0)
   await assertExternalPacketInstallerBridge(bridge,execute)
  }finally{await db.close()}
 },30000)
 it('rolls back every constructed function and grant when actual late DDL adds an unauthorized raw privilege',async()=>{
  const {db,bridge,execute}=await atomicFixture()
  try{
   // Controlled SQL-engine failure port; no production compiler changes or authority bypass.
   await db.exec(`CREATE FUNCTION public.packet_constructor_failure_port() RETURNS event_trigger LANGUAGE plpgsql AS $$BEGIN GRANT DELETE ON public.audit_logs TO ue_external_packet_reader;END$$;
    CREATE EVENT TRIGGER packet_constructor_failure_port ON ddl_command_end WHEN TAG IN ('CREATE FUNCTION') EXECUTE FUNCTION public.packet_constructor_failure_port();`)
   const before=(await db.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows
   await db.exec('SET SESSION AUTHORIZATION ue_v2_fixture_installer')
   await expect(db.query(bridge.constructSql)).rejects.toThrow('EXACT_SOURCE_POSTIMAGE')
   await db.exec('RESET ROLE;SET SESSION AUTHORIZATION postgres')
   expect((await db.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows).toEqual(before)
   expect((await db.query<{allowed:boolean}>("SELECT has_table_privilege('ue_external_packet_reader','public.audit_logs','DELETE') AS allowed")).rows[0].allowed).toBe(false)
   expect((await db.query<{n:number}>("SELECT count(*)::integer AS n FROM pg_auth_members m JOIN pg_roles r ON r.oid IN(m.roleid,m.member) WHERE r.rolname='ue_external_packet_reader'")).rows[0].n).toBe(0)
   expect((await db.query<{n:number}>("SELECT count(*)::integer AS n FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE r.rolname='ue_external_packet_reader'")).rows[0].n).toBe(0)
   await assertExternalPacketInstallerBridge(bridge,execute)
  }finally{await db.close()}
 },30000)
 it('uses the actual canonical minimum-provisioned role without duplicate creation or adoption in the operator source path',async()=>{
  const db=new PGlite()
  try{
   await db.exec(compileMinimumRoleProvisioningSql({postgresMajor:16}))
   await db.exec('ALTER DATABASE postgres OWNER TO ue_v2_owner;CREATE SCHEMA user_management;GRANT USAGE ON SCHEMA public TO nzila_auth_org_authority_reader;BEGIN')
   const before=(await db.query<{topology:{ownerPublicCreate:boolean}}>(INSTALLER_OWNER_CONTEXT_QUERY)).rows
   await db.exec(compileExternalPacketRolePreparationSql({rolesPreprovisioned:true}))
   expect((await db.query<{n:number}>("SELECT count(*)::integer AS n FROM pg_roles WHERE rolname='ue_external_packet_reader'")).rows[0].n).toBe(1)
   await db.exec(compileExternalPacketRoleFinalizationSql());await db.exec('COMMIT')
   expect((await db.query<{allowed:boolean}>("SELECT has_schema_privilege('ue_external_packet_reader','public','CREATE') AS allowed")).rows[0].allowed).toBe(false)
   // Preparation explicitly adds intended permanent USAGE, with the original owner CREATE context preserved.
   expect((await db.query<{topology:{ownerPublicCreate:boolean}}>(INSTALLER_OWNER_CONTEXT_QUERY)).rows[0].topology.ownerPublicCreate).toBe(before[0].topology.ownerPublicCreate)
  }finally{await db.close()}
 })
 it('has no arbitrary database/SQL/role construction input',async()=>{
  for(const name of ['outside; SELECT 1','postgres://outside','UPPER',''])await expect(compileExternalPacketInstallerBridge(name)).rejects.toThrow('exact database binding')
 })
})
