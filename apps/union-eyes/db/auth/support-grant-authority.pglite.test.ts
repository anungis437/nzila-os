/** Entire constructor refusal and source/object admission tests, distinct from actual service journeys. */
import {describe,expect,it} from 'vitest'
import {supportGrantAuthorityFixture} from '../__tests__/support-grant-authority-testkit'
import {SUPPORT_GRANT_AUTHORITY_CATALOG_QUERY,SUPPORT_GRANT_FINAL_FUNCTIONS,supportGrantObjectViolations,supportGrantAuthorityViolations} from './support-grant-authority'
import {compileSupportGrantFreshPostAuthSql,SUPPORT_GRANT_FINAL_PREAUTH_GUARDS,SUPPORT_GRANT_PREDECESSOR_INCIDENT_GUARD} from './support-grant-fresh-source'
import {projectCurrentCompilerSecurity} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
describe('preserving support authority full constructor and complete admission',()=>{
 it('emits only the two final additive post-auth functions and assigns each final invoker/attachment to one pre-auth producer',async()=>{
  const sql=compileSupportGrantFreshPostAuthSql(),projection=await projectCurrentCompilerSecurity([sql])
  expect(sql).not.toContain('CREATE OR REPLACE FUNCTION')
  expect(projection.functions.map(fn=>fn.signature).sort()).toEqual(['public.ue_support_diagnostic_snapshot(uuid,uuid)','public.ue_support_grant_audit_guard()'])
  for(const fn of projection.functions)expect(fn).toEqual(SUPPORT_GRANT_FINAL_FUNCTIONS.find(expected=>expected.signature===fn.signature))
  expect(SUPPORT_GRANT_FINAL_PREAUTH_GUARDS.functions.map(fn=>fn.name)).toEqual(['ue_support_grant_write_lock','ue_support_grant_audit_immutable'])
  expect(SUPPORT_GRANT_FINAL_PREAUTH_GUARDS.triggers.map(trigger=>trigger.name)).toEqual(['ue_support_grant_write_lock','ue_support_grant_no_delete','ue_support_grant_audit_immutable'])
  expect(SUPPORT_GRANT_PREDECESSOR_INCIDENT_GUARD.functions.map(fn=>fn.name)).toEqual(['ue_operational_incident_guard'])
 })
 it('executes the entire current forward constructor, retains old identities/data, and refuses admission without an independently source-bound policy context',async()=>{
  const f=await supportGrantAuthorityFixture()
  try{
   expect(f.ownerTopology.databaseOwner).toBe('postgres')
   expect(f.ownerTopology.ownerPublicCreate).toBe(false)
   const rows=(await f.db.query(SUPPORT_GRANT_AUTHORITY_CATALOG_QUERY)).rows
   expect(rows).toHaveLength(8)
   expect(await supportGrantObjectViolations(rows,f.ownerTopology,f.effectiveAuthorityProgrammes)).toEqual([])
   expect(await supportGrantAuthorityViolations(rows,undefined,f.ownerTopology,f.effectiveAuthorityProgrammes)).toEqual(['Complete independently source-bound support policy context required'])
   expect((await f.db.query('SELECT count(*)::int AS n FROM ue_support_access_grants WHERE authority_protocol_version IS NOT NULL')).rows).toEqual([{n:0}])
  }finally{await f.db.close()}
 },60000)
 it('preserves the genuine database owner implicit CREATE context and full expanded schema ACL without granting a persistent new edge',async()=>{
  const f=await supportGrantAuthorityFixture({databaseOwner:'ue_v2_owner'})
  try{
   expect(f.ownerTopology.databaseOwner).toBe('ue_v2_owner')
   expect(f.ownerTopology.ownerPublicCreate).toBe(true)
   const rows=(await f.db.query(SUPPORT_GRANT_AUTHORITY_CATALOG_QUERY)).rows
   expect(rows[0].owner_topology).toEqual(f.ownerTopology)
   expect(await supportGrantObjectViolations(rows,f.ownerTopology,f.effectiveAuthorityProgrammes)).toEqual([])
   expect(await supportGrantObjectViolations(rows,{...f.ownerTopology,ownerPublicCreate:false},f.effectiveAuthorityProgrammes)).toContain('Support declared complete database/schema owner/expanded ACL topology differs')
   expect(rows[0].reader_public_create).toBe(false)
  }finally{await f.db.close()}
 },60000)
 it.each([
  ['old function body',"CREATE OR REPLACE FUNCTION public.ue_support_grant_write_lock() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$BEGIN RETURN NEW;END$$",'body/metadata/ACL'],
  ['old function ACL','GRANT EXECUTE ON FUNCTION public.ue_support_grant_write_lock() TO union_eyes_runtime','body/metadata/ACL'],
  ['old function execution cost','ALTER FUNCTION public.ue_support_grant_write_lock() COST 1','execution header'],
  ['old function parallel contract','ALTER FUNCTION public.ue_support_grant_write_lock() PARALLEL SAFE','execution header'],
  ['extra overload','CREATE FUNCTION public.ue_support_grant_write_lock(text) RETURNS boolean LANGUAGE sql AS $$SELECT true$$','overload'],
  ['extra attachment','CREATE TRIGGER undeclared_grant_trigger BEFORE DELETE ON ue_support_access_grants FOR EACH ROW EXECUTE FUNCTION ue_support_grant_write_lock()','trigger attachment'],
  ['partial new programme','CREATE FUNCTION public.ue_support_grant_audit_guard() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RETURN NULL;END$$','absent audit programme preimage'],
  ['private reader CREATE','GRANT CREATE ON SCHEMA public TO nzila_auth_org_authority_reader','purpose reader/owner'],
 ])('refuses %s before installing the forward authority programme',async(_label,sql,message)=>{
  await expect(supportGrantAuthorityFixture({beforeAuthorityInstall:async f=>{await f.db.exec(sql)}})).rejects.toThrow(message)
 },60000)
 it('detects final extra function attachments, changed ownership, provenance defaults and extra policies without ignoring names',async()=>{
  const f=await supportGrantAuthorityFixture()
  try{
   for(const sql of ['CREATE TRIGGER extra_grant_audit_attachment BEFORE DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION ue_support_grant_audit_immutable()',
    'ALTER FUNCTION public.ue_support_grant_audit_immutable() OWNER TO postgres',
    'ALTER TABLE ue_support_access_grants ALTER COLUMN authority_protocol_version SET DEFAULT 1',
    'ALTER FUNCTION ue_support_grant_audit_guard() COST 1',
    'ALTER FUNCTION ue_support_diagnostic_snapshot(uuid,uuid) PARALLEL SAFE']){
    await f.db.exec('BEGIN')
    try{await f.db.exec(sql);expect((await supportGrantObjectViolations((await f.db.query(SUPPORT_GRANT_AUTHORITY_CATALOG_QUERY)).rows,f.ownerTopology,f.effectiveAuthorityProgrammes)).length).toBeGreaterThan(0)}finally{await f.db.exec('ROLLBACK')}
   }
   // No policy expectation is manufactured from the target. Absence of the independent source context always refuses.
   await f.db.exec('CREATE POLICY support_unreviewed_or ON ue_support_access_grants FOR SELECT TO union_eyes_runtime USING(true)')
   expect(await supportGrantAuthorityViolations((await f.db.query(SUPPORT_GRANT_AUTHORITY_CATALOG_QUERY)).rows,undefined,f.ownerTopology,f.effectiveAuthorityProgrammes)).toContain('Complete independently source-bound support policy context required')
  }finally{await f.db.close()}
 },60000)
})

it('requires the exact final source column union while retaining historical facet and minimum projections',async()=>{
 const f=await supportGrantAuthorityFixture()
 try{
  const programmes=f.effectiveAuthorityProgrammes
  const rows=(await f.db.query(SUPPORT_GRANT_AUTHORITY_CATALOG_QUERY)).rows
  expect(await supportGrantObjectViolations(rows,f.ownerTopology)).toContain('audit_logs: exact support purpose-reader ownership/RLS/column grants differ')
  expect(await supportGrantObjectViolations(rows,f.ownerTopology,programmes)).toEqual([])
  await f.db.exec('ALTER TABLE public.audit_logs ADD COLUMN unreviewed_extra text;GRANT SELECT(unreviewed_extra) ON public.audit_logs TO nzila_auth_org_authority_reader')
  expect(await supportGrantObjectViolations((await f.db.query(SUPPORT_GRANT_AUTHORITY_CATALOG_QUERY)).rows,f.ownerTopology,programmes)).toContain('audit_logs: exact support purpose-reader ownership/RLS/column grants differ')
  expect(await supportGrantObjectViolations(rows,f.ownerTopology,[])).toContain('audit_logs: effective source omits required support purpose columns')
 }finally{await f.db.close()}
},60000)
