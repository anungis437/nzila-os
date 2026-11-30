import { describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { sqlFromGuardedDump } from '../../../../tooling/scripts/lib/ue-guarded-postgres-dump.mjs'
import {
  FUNCTION_OWNER_ROLES,
  ISOLATED_EXTERNAL_READ_OWNER,
  ISOLATED_FUNCTION_OWNER_ROLES,
  transformReceiptDump,
  transformSchemaDump,
} from './prepare-bootstrap-restore'

const dump = [
  '--',
  '-- PostgreSQL database dump',
  '--',
  '',
  '\\restrict abc123',
  '',
  'SET statement_timeout = 0;',
  'CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;',
  'CREATE SCHEMA user_management;',
  'ALTER SCHEMA user_management OWNER TO ue_v2_owner;',
  'CREATE TABLE public.t (id int);',
  '',
  '\\unrestrict abc123',
  '',
].join('\n')

describe('bootstrap restore transform', () => {
  it('removes the extension, restores as the owner, and grants then revokes CREATE', () => {
    const out = transformSchemaDump(dump)
    const lines = out.split('\n')
    expect(out).not.toContain('CREATE EXTENSION')
    const restrict = lines.indexOf('\\restrict abc123')
    // The isolated external-read owner is granted to ue_v2_owner (SET only) by the operator login,
    // then the restore runs as ue_v2_owner.
    expect(lines[restrict + 1]).toContain(`GRANT ${ISOLATED_EXTERNAL_READ_OWNER} TO ue_v2_owner WITH ADMIN FALSE,INHERIT FALSE,SET TRUE`)
    expect(lines[restrict + 2]).toBe('SET ROLE ue_v2_owner;')
    for (const role of FUNCTION_OWNER_ROLES) {
      expect(out).toContain(role)
    }
    const grantPublic = lines.findIndex((l) => l.startsWith('GRANT CREATE ON SCHEMA public'))
    const grantUm = lines.findIndex((l) => l.startsWith('GRANT CREATE ON SCHEMA user_management'))
    const revokePublic = lines.findIndex((l) => l.startsWith('REVOKE CREATE ON SCHEMA public'))
    const revokeUm = lines.findIndex((l) => l.startsWith('REVOKE CREATE ON SCHEMA user_management'))
    const unrestrict = lines.findIndex((l) => l.startsWith('\\unrestrict'))
    expect(grantPublic).toBeGreaterThan(-1)
    expect(grantUm).toBeGreaterThan(
      lines.indexOf('ALTER SCHEMA user_management OWNER TO ue_v2_owner;') - 1,
    )
    // every grant is revoked before the dump ends
    expect(revokePublic).toBeGreaterThan(grantPublic)
    expect(revokeUm).toBeGreaterThan(grantUm)
    expect(unrestrict).toBeGreaterThan(revokeUm)
    // The external-read owner's CREATE and membership are restore-only too.
    expect(lines[grantPublic]).toContain(ISOLATED_EXTERNAL_READ_OWNER)
    expect(lines[revokePublic]).toContain(ISOLATED_EXTERNAL_READ_OWNER)
    const reset = lines.indexOf('RESET ROLE;')
    const revokeMembership = lines.indexOf(`REVOKE ${ISOLATED_EXTERNAL_READ_OWNER} FROM ue_v2_owner;`)
    expect(reset).toBeGreaterThan(revokeUm)
    expect(revokeMembership).toBe(reset + 1)
    expect(unrestrict).toBe(revokeMembership + 1)
  })

  it('applies ACLs of objects owned by the isolated external-read role as that role', () => {
    const fn = 'public.ue_external_payload_valid(payload jsonb)'
    const withExternal = dump.replace(
      'CREATE TABLE public.t (id int);',
      [
        'CREATE TABLE public.t (id int);',
        `ALTER FUNCTION ${fn} OWNER TO ${ISOLATED_EXTERNAL_READ_OWNER};`,
        '--',
        `-- Name: FUNCTION ue_external_payload_valid(payload jsonb); Type: ACL; Schema: public; Owner: ${ISOLATED_EXTERNAL_READ_OWNER}`,
        '--',
        '',
        `REVOKE ALL ON FUNCTION ${fn} FROM PUBLIC;`,
        `GRANT ALL ON FUNCTION ${fn} TO ${ISOLATED_EXTERNAL_READ_OWNER};`,
        '',
        '--',
        '-- Name: TABLE t; Type: ACL; Schema: public; Owner: ue_v2_owner',
        '--',
        '',
        'GRANT SELECT ON TABLE public.t TO union_eyes_runtime;',
      ].join('\n'),
    )
    const lines = transformSchemaDump(withExternal).split('\n')
    const enter = lines.indexOf(`SET ROLE ${ISOLATED_EXTERNAL_READ_OWNER};`)
    const revoke = lines.indexOf(`REVOKE ALL ON FUNCTION ${fn} FROM PUBLIC;`)
    const grant = lines.indexOf(`GRANT ALL ON FUNCTION ${fn} TO ${ISOLATED_EXTERNAL_READ_OWNER};`)
    const tableHeader = lines.findIndex((l) => l.startsWith('-- Name: TABLE t; Type: ACL'))
    expect(enter).toBeGreaterThan(-1)
    expect(revoke).toBeGreaterThan(enter)
    expect(grant).toBeGreaterThan(revoke)
    // The next TOC entry, owned by ue_v2_owner, is applied as ue_v2_owner again.
    expect(lines[tableHeader - 1]).toBe('SET ROLE ue_v2_owner;')
    expect(lines.slice(grant, tableHeader).filter((l) => l.startsWith('SET ROLE')).length).toBe(1)
    // An external-owned ACL entry that is the dump's last entry is closed before the CREATE revokes.
    const last = dump.replace(
      'CREATE TABLE public.t (id int);',
      [
        `ALTER FUNCTION ${fn} OWNER TO ${ISOLATED_EXTERNAL_READ_OWNER};`,
        `-- Name: FUNCTION ue_external_payload_valid(payload jsonb); Type: ACL; Schema: public; Owner: ${ISOLATED_EXTERNAL_READ_OWNER}`,
        `REVOKE ALL ON FUNCTION ${fn} FROM PUBLIC;`,
      ].join('\n'),
    )
    const lastLines = transformSchemaDump(last).split('\n')
    const revokeCreate = lastLines.findIndex((l) => l.startsWith('REVOKE CREATE ON SCHEMA public'))
    expect(lastLines[revokeCreate - 1]).toBe('SET ROLE ue_v2_owner;')
    // Externally owned objects with no owner-applied ACL entry are refused, not restored with defaults.
    expect(() =>
      transformSchemaDump(
        dump.replace('CREATE TABLE public.t (id int);', `ALTER FUNCTION ${fn} OWNER TO ${ISOLATED_EXTERNAL_READ_OWNER};`),
      ),
    ).toThrow(/WITHOUT_OWNER_ACLS/)
  })

  it('refuses a dump with CRLF endings, which corrupts function bodies', () => {
    expect(() => transformSchemaDump(dump.replace(/\n/g, '\r\n'))).toThrow(/CRLF/)
    expect(() => transformReceiptDump('\\restrict x\r\n')).toThrow(/CRLF/)
  })

  it('fails loudly when the dump does not have the expected shape', () => {
    expect(() =>
      transformSchemaDump(
        dump.replace('CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;', ''),
      ),
    ).toThrow(/EXTENSION/)
    expect(() =>
      transformSchemaDump(dump.replace('ALTER SCHEMA user_management OWNER TO ue_v2_owner;', '')),
    ).toThrow(/USER_MANAGEMENT/)
    expect(() => transformSchemaDump(dump.replace('\\unrestrict abc123', ''))).toThrow(/RESTRICT/)
  })

  it('prepares the receipt restore to run as the owner', () => {
    expect(transformReceiptDump('\\restrict r\nINSERT 1;\n\\unrestrict r\n')).toContain(
      'SET ROLE ue_v2_owner;',
    )
  })
  it('accepts a no-vector plan only when it explicitly expects no extension and rejects unexpected provisioning', () => {
    const withoutVector = dump.replace('CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;', '')
    expect(transformSchemaDump(withoutVector, { vectorExtensionExpected: false })).toContain('SET ROLE ue_v2_owner;')
    expect(() => transformSchemaDump(dump, { vectorExtensionExpected: false })).toThrow(/EXTENSION_COUNT/)
    expect(() => transformSchemaDump(withoutVector)).toThrow(/EXTENSION_COUNT/)
  })
})

const packetOwner='ue_external_packet_reader'
const ownedFunction=(owner:string,name:string)=>[
 `-- Name: ${name}(jsonb); Type: FUNCTION; Schema: public; Owner: ${owner}`,
 `CREATE FUNCTION public.${name}(payload jsonb) RETURNS integer LANGUAGE sql AS $fn$ SELECT 1 $fn$;`,
 `ALTER FUNCTION public.${name}(payload jsonb) OWNER TO ${owner};`,
 `-- Name: FUNCTION ${name}(payload jsonb); Type: ACL; Schema: public; Owner: ${owner}`,
 `REVOKE ALL ON FUNCTION public.${name}(payload jsonb) FROM PUBLIC;`,
 `GRANT ALL ON FUNCTION public.${name}(payload jsonb) TO ${owner};`,
].join('\n')
const sourceDump=(body:string)=>dump.replace('CREATE TABLE public.t (id int);','CREATE TABLE public.t (id int);\n'+body)

describe('complete isolated source-owner restore family',()=>{
 it('keeps the closed source owner list and preserves the PG15 fallback without inventing absent packet roles',()=>{
  expect(ISOLATED_FUNCTION_OWNER_ROLES).toEqual(['ue_external_read_reader','ue_external_packet_reader'])
  const legacy=transformSchemaDump(dump)
  expect(legacy).not.toContain(packetOwner)
  expect(legacy).toContain(`ELSE GRANT ${ISOLATED_EXTERNAL_READ_OWNER} TO ue_v2_owner; END IF`)
  expect(legacy).not.toMatch(/WITH ADMIN TRUE|INHERIT TRUE|CREATE ROLE|ALTER ROLE/)
 })
 it.each(ISOLATED_FUNCTION_OWNER_ROLES)('bounds source-owned %s function handoff and applies ACL before complete cleanup',owner=>{
  const out=transformSchemaDump(sourceDump(ownedFunction(owner,'owned_helper')))
  expect(out).toContain(`GRANT ${owner} TO ue_v2_owner WITH ADMIN FALSE,INHERIT FALSE,SET TRUE`)
  expect(out.indexOf(`SET ROLE ${owner};`)).toBeLessThan(out.indexOf('REVOKE ALL ON FUNCTION public.owned_helper'))
  expect(out.indexOf(`REVOKE ${owner} FROM ue_v2_owner;`)).toBeGreaterThan(out.indexOf('REVOKE CREATE ON SCHEMA public'))
  expect(out).not.toMatch(new RegExp(`GRANT CREATE ON SCHEMA user_management TO [^;]*${owner}`))
 })
 it('switches between mixed isolated owners and back to canonical ACL owner without carrying private authority across sections',()=>{
  const out=transformSchemaDump(sourceDump(ownedFunction(ISOLATED_EXTERNAL_READ_OWNER,'read_helper')+'\n'+ownedFunction(packetOwner,'packet_helper')+'\n-- Name: TABLE t; Type: ACL; Schema: public; Owner: ue_v2_owner\nGRANT SELECT ON TABLE public.t TO fixture_caller;'))
  expect(out).toContain(`SET ROLE ue_v2_owner;\n-- Name: packet_helper(jsonb); Type: FUNCTION; Schema: public; Owner: ${packetOwner}`)
  expect(out).toContain(`-- Name: FUNCTION packet_helper(payload jsonb); Type: ACL; Schema: public; Owner: ${packetOwner}\nSET ROLE ${packetOwner};`)
  expect(out).toContain('SET ROLE ue_v2_owner;\n-- Name: TABLE t; Type: ACL; Schema: public; Owner: ue_v2_owner')
  for(const owner of ISOLATED_FUNCTION_OWNER_ROLES)expect(out).toContain(`REVOKE ${owner} FROM ue_v2_owner;`)
 })
 it.each(ISOLATED_FUNCTION_OWNER_ROLES)('refuses each missing or substituted %s ACL even when another owner is correctly represented',owner=>{
  const complete=sourceDump(ownedFunction(owner,'owned_helper')+'\n'+ownedFunction(owner===packetOwner?ISOLATED_EXTERNAL_READ_OWNER:packetOwner,'other_helper'))
  expect(()=>transformSchemaDump(complete.replace(`-- Name: FUNCTION owned_helper(payload jsonb); Type: ACL; Schema: public; Owner: ${owner}`,'-- removed source ACL'))).toThrow(/WITHOUT_OWNER_ACLS/)
  expect(()=>transformSchemaDump(complete.replace(`-- Name: FUNCTION owned_helper(payload jsonb); Type: ACL; Schema: public; Owner: ${owner}`,`-- Name: FUNCTION owned_helper(payload jsonb); Type: ACL; Schema: public; Owner: ue_v2_owner`))).toThrow(/WITHOUT_OWNER_ACLS/)
 })
 it('refuses unknown owners, duplicate ACL identity, unapproved namespace, and mismatched guard tokens',()=>{
  expect(()=>transformSchemaDump(sourceDump(ownedFunction('unreviewed_owner','bad_helper')))).toThrow(/UNKNOWN_FUNCTION_OWNER/)
  const body=ownedFunction(packetOwner,'packet_helper')
  expect(()=>transformSchemaDump(sourceDump(body+'\n'+body))).toThrow(/DUPLICATE/)
  expect(()=>transformSchemaDump(sourceDump(body.replaceAll('public.','user_management.').replace('Schema: public','Schema: user_management')))).toThrow(/SCHEMA_REFUSED/)
  expect(()=>transformSchemaDump(dump.replace('\\unrestrict abc123','\\unrestrict other'))).toThrow(/RESTRICT/)
 })
 it('preserves quoted fake owner/TOC/guard text without interpreting it as source metadata',()=>{
  const body=`CREATE FUNCTION public.literal_metadata() RETURNS text LANGUAGE plpgsql AS $body$
BEGIN RETURN $text$
-- Name: FUNCTION counterfeit(); Type: ACL; Schema: public; Owner: ${packetOwner}
ALTER FUNCTION public.counterfeit() OWNER TO ${packetOwner};
\\unrestrict counterfeit
$text$; END;
$body$;`
  const out=transformSchemaDump(sourceDump(body))
  expect(out).toContain(body)
  expect(out).not.toContain(`GRANT ${packetOwner} TO ue_v2_owner`)
  expect(()=>transformSchemaDump(sourceDump(body.replace('$body$;','')))).toThrow(/UNTERMINATED/)
 })
 it('executes both owner handoffs with exact function ACLs and leaves no isolated membership or namespace CREATE lease',async()=>{
  const db=new PGlite()
  try{
   for(const role of ['ue_v2_owner','fixture_caller',...FUNCTION_OWNER_ROLES,...ISOLATED_FUNCTION_OWNER_ROLES])await db.exec(`CREATE ROLE ${role} NOLOGIN NOINHERIT`)
   const database=(await db.query<{name:string}>('SELECT current_database() AS name')).rows[0].name
   await db.exec('ALTER DATABASE "'+database.replaceAll('"','""')+'" OWNER TO ue_v2_owner')
   await db.exec('ALTER SCHEMA public OWNER TO ue_v2_owner')
   const probe=`DO $probe$ BEGIN IF EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid WHERE r.rolname IN ('ue_external_read_reader','ue_external_packet_reader') AND m.member='ue_v2_owner'::regrole AND (m.admin_option OR m.inherit_option OR NOT m.set_option)) THEN RAISE EXCEPTION 'LEASE_NOT_SET_ONLY'; END IF; END $probe$;`
   const current=sourceDump(ownedFunction(ISOLATED_EXTERNAL_READ_OWNER,'read_helper')+'\n'+ownedFunction(packetOwner,'packet_helper')+'\n'+probe+'\n-- Name: TABLE t; Type: ACL; Schema: public; Owner: ue_v2_owner\nGRANT SELECT ON TABLE public.t TO fixture_caller;').replace('CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;','')
   await db.exec(sqlFromGuardedDump(transformSchemaDump(current,{vectorExtensionExpected:false})))
   const owned=(await db.query<{name:string;owner:string;public_execute:boolean;installer_execute:boolean}>(`SELECT p.proname AS name,pg_get_userbyid(p.proowner) AS owner,EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute,has_function_privilege('ue_v2_owner',p.oid,'EXECUTE') AS installer_execute FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN ('read_helper','packet_helper') ORDER BY p.proname`)).rows
   expect(owned).toEqual([{name:'packet_helper',owner:packetOwner,public_execute:false,installer_execute:false},{name:'read_helper',owner:ISOLATED_EXTERNAL_READ_OWNER,public_execute:false,installer_execute:false}])
   expect((await db.query("SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid WHERE m.member='ue_v2_owner'::regrole AND r.rolname IN ('ue_external_read_reader','ue_external_packet_reader')")).rows).toEqual([])
   for(const role of [...FUNCTION_OWNER_ROLES,...ISOLATED_FUNCTION_OWNER_ROLES])expect((await db.query<{allowed:boolean}>(`SELECT has_schema_privilege('${role}','public','CREATE') OR has_schema_privilege('${role}','user_management','CREATE') AS allowed`)).rows[0].allowed).toBe(false)
   expect((await db.query<{allowed:boolean}>("SELECT has_table_privilege('fixture_caller','public.t','SELECT') AS allowed")).rows[0].allowed).toBe(true)
  }finally{await db.close()}
 })
})
