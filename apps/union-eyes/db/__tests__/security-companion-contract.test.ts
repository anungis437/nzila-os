import { projectCurrentCompilerSecurity } from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import { projectFunctionExecutionAttributes } from '../../../../tooling/scripts/lib/union-eyes-function-execution-attributes'
import { projectSourcePhysicalTriggers } from '../../scripts/bootstrap-v2/physical-trigger-source'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, describe, expect, it } from 'vitest'
import { registeredSecurityCompanions, type SecurityCompanion } from '../auth/security-companions'
import { NOTIFICATION_PROVIDER_GUARD } from '../auth/notification-provider-identity'
import { CASE_AUTHORITY_READER_ROLE } from '../auth/case-authority-reader-schema'
import { assertSecurityCompanionRegistration, qualifyRegisteredSecurityCompanions, matchesVerifiedSecurityCompanion, SECURITY_COMPANION_POLICY_CATALOG_QUERY } from '../../../../tooling/scripts/lib/union-eyes-security-companion-contract'

let db:PGlite|undefined
const provider=registeredSecurityCompanions().find(entry=>entry.id==='notification-provider')!
const member=registeredSecurityCompanions().find(entry=>entry.id==='member-access-projection')!
const tables=[{name:'notification_delivery_log'}]
const snapshot=()=>({schema:'public',name:NOTIFICATION_PROVIDER_GUARD,signature:NOTIFICATION_PROVIDER_GUARD+'()',owner:CASE_AUTHORITY_READER_ROLE,language:'plpgsql',definer:true,config:['search_path=pg_catalog, public'],extension:null,publicExecute:false,runtimeExecute:false,systemExecute:false})
afterEach(async()=>{await db?.close();db=undefined})
async function fixture(){
 db=new PGlite()
 await db.exec(`CREATE ROLE ue_v2_owner NOLOGIN;CREATE ROLE union_eyes_runtime NOLOGIN;CREATE ROLE union_eyes_system NOLOGIN;
 CREATE ROLE ${CASE_AUTHORITY_READER_ROLE} NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
 CREATE TABLE notification_delivery_log(id uuid PRIMARY KEY,organization_id uuid NOT NULL,external_event_id text,event text);
 ALTER TABLE notification_delivery_log OWNER TO ue_v2_owner;ALTER TABLE notification_delivery_log ENABLE ROW LEVEL SECURITY;ALTER TABLE notification_delivery_log FORCE ROW LEVEL SECURITY;`)
 await db.exec(provider.compile())
}
const verify=()=>qualifyRegisteredSecurityCompanions(tables,async query=>(await db!.query<Record<string,unknown>>(query)).rows,[provider])

describe('single source security companion registration',()=>{
 it('registers every existing compiler with a full verifier and derives its exact function identities',async()=>{
  const registry=registeredSecurityCompanions()
  // Synthetic registration fixture only: include each programme's declared
  // scope. Production still receives the independently collected actual table
  // graph; this unit witness is never catalogue-admission evidence.
  const registrationTables=[...new Set([...tables.map(table=>table.name),...registry.flatMap(entry=>entry.policyTables??[])])].map(name=>({name}))
  const compiled=await assertSecurityCompanionRegistration(registrationTables,registry.map(entry=>entry.compile()),registry)
  expect(compiled.map(({entry})=>entry.id)).toEqual(registry.map(entry=>entry.id))
  // Keep independently pinned historical function counts. New programmes have
  // their own source/physical contracts and must not require editing a global
  // seven-programme total whenever the reviewed registry grows.
  const historicalCore=new Map<string,number>([
   ['member-access-projection',0],['case-assignee',1],['conversation-assignee',1],['queued-case-mail',5],['case-domain',6],['deadline-reminder',6],['notification-provider',1],
  ])
  for(const [id,count] of historicalCore){
   const matches=compiled.filter(({entry})=>entry.id===id)
   expect(matches,id).toHaveLength(1)
   expect(matches[0].functions,id).toHaveLength(count)
  }
 })
 it('refuses a declared programme scope absent from the actual supplied table graph',async()=>{
  const scoped={...provider,policyTables:['notification_delivery_log']}
  await expect(assertSecurityCompanionRegistration([], [scoped.compile()], [scoped])).rejects.toThrow('POLICY_SCOPE_REQUIRED:notification-provider')
 })
 it('refuses an unregistered programme, missing verifier, function hidden in policy-only registration and duplicate producers',async()=>{
  await expect(assertSecurityCompanionRegistration(tables,[provider.compile(),'CREATE FUNCTION public.unreviewed() RETURNS int LANGUAGE sql AS $$SELECT 1$$;'],[provider])).rejects.toThrow('REGISTRATION_INCOMPLETE')
  await expect(assertSecurityCompanionRegistration(tables,[provider.compile()],[provider],{})).rejects.toThrow('SOURCE_COMMITMENT_REQUIRED')
  const missing={...provider,inspect:undefined} as unknown as SecurityCompanion
  await expect(assertSecurityCompanionRegistration(tables,[missing.compile()],[missing])).rejects.toThrow('REGISTRATION_INCOMPLETE')
  const policy={...provider,kind:'POLICY_ONLY'} as SecurityCompanion
  await expect(assertSecurityCompanionRegistration(tables,[policy.compile()],[policy])).rejects.toThrow('FUNCTION_VERIFIER_REQUIRED')
  await expect(assertSecurityCompanionRegistration(tables,[provider.compile(),provider.compile()],[provider,{...provider,id:'other-programme'}])).rejects.toThrow('DUPLICATE_FUNCTION')
 })
 it('admits only source-exact verified function metadata, with no name-only exemption',async()=>{
  await fixture();const result=await verify()
  expect(result.failures).toEqual([])
  expect(result.verifiedFunctions.size).toBe(1)
  expect(matchesVerifiedSecurityCompanion(snapshot(),result.verifiedFunctions)).toBe(true)
  for(const mutation of[{owner:'ue_v2_owner'},{schema:'other'},{definer:false},{config:['search_path=public']},{runtimeExecute:true},{systemExecute:true},{publicExecute:true},{extension:'unreviewed'},{signature:NOTIFICATION_PROVIDER_GUARD+'(uuid)'}])
   expect(matchesVerifiedSecurityCompanion({...snapshot(),...mutation},result.verifiedFunctions),JSON.stringify(mutation)).toBe(false)
 },20000)
 it.each([
  ['body',`CREATE OR REPLACE FUNCTION public.${NOTIFICATION_PROVIDER_GUARD}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$BEGIN RETURN NEW; END;$$`],
  ['ACL',`GRANT EXECUTE ON FUNCTION public.${NOTIFICATION_PROVIDER_GUARD}() TO union_eyes_runtime`],
  ['owner',`ALTER FUNCTION public.${NOTIFICATION_PROVIDER_GUARD}() OWNER TO ue_v2_owner`],
  ['role',`ALTER ROLE ${CASE_AUTHORITY_READER_ROLE} LOGIN`],
  ['policy',`ALTER POLICY ue_notification_provider_identity_reader ON notification_delivery_log USING(true)`],
  ['column grant',`GRANT SELECT(event) ON notification_delivery_log TO ${CASE_AUTHORITY_READER_ROLE}`],
  ['trigger',`ALTER TABLE notification_delivery_log DISABLE TRIGGER notification_delivery_log_provider_owner`],
  ['overload',`CREATE FUNCTION public.${NOTIFICATION_PROVIDER_GUARD}(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT true$$`],
 ])('refuses source %s drift before issuing any generic-admission eligibility',async(_name,mutation)=>{
  await fixture();await db!.exec(mutation);const result=await verify()
  expect(result.failures.length).toBeGreaterThan(0)
  expect(result.verifiedFunctions.size).toBe(0)
  expect(matchesVerifiedSecurityCompanion(snapshot(),result.verifiedFunctions)).toBe(false)
 },20000)
 it('verifies the policy-only membership programme and refuses extra OR-widening policies',async()=>{
  db=new PGlite()
  await db.exec(`CREATE ROLE union_eyes_runtime NOLOGIN;CREATE ROLE union_eyes_system NOLOGIN;
   CREATE ROLE nzila_auth_system_mutation NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
   CREATE TABLE organization_members(id uuid PRIMARY KEY,user_id text,organization_id uuid,status text,updated_at timestamptz);
   ALTER TABLE organization_members ENABLE ROW LEVEL SECURITY;ALTER TABLE organization_members FORCE ROW LEVEL SECURITY;`)
  await db.exec(member.compile())
  const inspect=()=>qualifyRegisteredSecurityCompanions([{name:'organization_members'}],async query=>(await db!.query<Record<string,unknown>>(query)).rows,[member])
  expect((await inspect()).failures).toEqual([])
  await db.exec('CREATE POLICY unreviewed_or ON organization_members FOR SELECT TO nzila_auth_system_mutation USING(true)')
  expect((await inspect()).failures).toEqual(['member-access-projection: member-access projection exact private policy purpose differs'])
 },20000)
})


describe('effective whole-source companion context',()=>{
 it('accepts a shared core trigger graph only with every source-owned function and attachment, then refuses tampering',async()=>{
  await fixture()
  const shared=`CREATE TABLE other_source(id uuid);ALTER TABLE other_source OWNER TO ue_v2_owner;
   ALTER TABLE other_source ENABLE ROW LEVEL SECURITY;ALTER TABLE other_source FORCE ROW LEVEL SECURITY;
   CREATE FUNCTION public.ue_component_shared_event() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$BEGIN RETURN NEW;END$$;
   ALTER FUNCTION public.ue_component_shared_event() OWNER TO ue_v2_owner;REVOKE ALL ON FUNCTION public.ue_component_shared_event() FROM PUBLIC;
   CREATE TRIGGER source_known_shared AFTER INSERT ON other_source FOR EACH ROW EXECUTE FUNCTION public.ue_component_shared_event();`
  const attachment='CREATE TRIGGER registered_shared AFTER INSERT ON notification_delivery_log FOR EACH ROW EXECUTE FUNCTION public.ue_component_shared_event();'
  await db!.exec(shared+attachment)
  const programme={...provider,compile:()=>provider.compile()+attachment}
  const execute=async(query:string)=>(await db!.query<Record<string,unknown>>(query)).rows
  const isolated=await qualifyRegisteredSecurityCompanions([...tables,{name:'other_source'}],execute,[programme])
  expect(isolated.failures.some(failure=>failure.includes('trigger'))).toBe(true)
  const programs=[shared,programme.compile()]
  const source={functions:(await projectCurrentCompilerSecurity(programs)).functions,executionAttributes:await projectFunctionExecutionAttributes(programs),
   requiredPhysicalTriggers:await projectSourcePhysicalTriggers([],programs,{'public.notification_delivery_log':'ue_v2_owner','public.other_source':'ue_v2_owner'})}
  const complete=()=>qualifyRegisteredSecurityCompanions([...tables,{name:'other_source'}],execute,[programme],source)
  expect((await complete()).failures).toEqual([])
  const incomplete=await qualifyRegisteredSecurityCompanions([...tables,{name:'other_source'}],execute,[programme],{...source,executionAttributes:undefined})
  expect(incomplete.failures).toContain('complete current function execution source contract is missing')
  expect(incomplete.verifiedFunctions.size).toBe(0)
  await db!.exec('ALTER TABLE other_source DISABLE TRIGGER source_known_shared')
  expect((await complete()).verifiedFunctions.size).toBe(0)
  await db!.exec('ALTER TABLE other_source ENABLE TRIGGER source_known_shared;CREATE TRIGGER unknown_attachment AFTER UPDATE ON other_source FOR EACH ROW EXECUTE FUNCTION public.ue_component_shared_event();')
  expect((await complete()).failures.some(failure=>failure.includes('undeclared attachment'))).toBe(true)
  await db!.exec(`DROP TRIGGER unknown_attachment ON other_source;CREATE OR REPLACE FUNCTION public.ue_component_shared_event() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$BEGIN RAISE EXCEPTION 'changed';END$$;`)
  expect((await complete()).failures.some(failure=>failure.includes('current function differs'))).toBe(true)
 },20000)
})

it('uses the final reviewed ACL after later source grants and refuses an unreviewed caller',async()=>{
 db=new PGlite()
 await db.exec('CREATE ROLE ue_v2_owner NOLOGIN;CREATE ROLE union_eyes_runtime NOLOGIN;CREATE ROLE union_eyes_system NOLOGIN;')
 const base='CREATE FUNCTION public.effective_acl_probe() RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public AS $$SELECT true$$;ALTER FUNCTION public.effective_acl_probe() OWNER TO ue_v2_owner;REVOKE ALL ON FUNCTION public.effective_acl_probe() FROM PUBLIC;'
 const grant='GRANT EXECUTE ON FUNCTION public.effective_acl_probe() TO union_eyes_runtime;'
 await db.exec(base+grant)
 // A pure boolean component has no auxiliary private role/policy contract;
 // this test isolates complete-source function/ACL composition, not business authority.
 const entry:SecurityCompanion={id:'effective-acl-component',source:'synthetic-component.ts',kind:'FUNCTIONS',compile:()=>base,catalogQuery:'SELECT true AS source_component',inspect:()=>[]}
 const execute=async(query:string)=>(await db!.query<Record<string,unknown>>(query)).rows
 expect((await qualifyRegisteredSecurityCompanions([],execute,[entry])).verifiedFunctions.size).toBe(0)
 const source={functions:(await projectCurrentCompilerSecurity([base,grant])).functions,executionAttributes:await projectFunctionExecutionAttributes([base,grant]),requiredPhysicalTriggers:[]}
 const complete=()=>qualifyRegisteredSecurityCompanions([],execute,[entry],source)
 expect((await complete()).failures).toEqual([])
 expect((await complete()).verifiedFunctions.size).toBe(1)
 await db.exec('GRANT EXECUTE ON FUNCTION public.effective_acl_probe() TO union_eyes_system')
 expect((await complete()).verifiedFunctions.size).toBe(0)
},20000)

it('gates companion eligibility on every source policy, including mixed PUBLIC roles and unrelated OR-widening policies',async()=>{
 db=new PGlite()
 await db.exec(`CREATE ROLE ue_v2_owner NOLOGIN;CREATE ROLE union_eyes_runtime NOLOGIN;CREATE ROLE union_eyes_system NOLOGIN;
  CREATE TABLE policy_scope(id uuid);ALTER TABLE policy_scope ENABLE ROW LEVEL SECURITY;ALTER TABLE policy_scope FORCE ROW LEVEL SECURITY;`)
 const base='CREATE FUNCTION public.policy_scope_probe() RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public AS $$SELECT true$$;ALTER FUNCTION public.policy_scope_probe() OWNER TO ue_v2_owner;REVOKE ALL ON FUNCTION public.policy_scope_probe() FROM PUBLIC;'
 const generic='CREATE POLICY tenant_read ON public.policy_scope FOR SELECT TO PUBLIC,union_eyes_runtime USING(id IS NOT NULL);'
 const purpose='CREATE POLICY purpose_fence ON public.policy_scope AS RESTRICTIVE FOR INSERT TO union_eyes_runtime WITH CHECK(id IS NOT NULL);'
 await db.exec(base+generic+purpose)
 const entry:SecurityCompanion={id:'complete-policy-component',source:'synthetic-component.ts',kind:'FUNCTIONS',compile:()=>base+purpose,
  catalogQuery:'SELECT true AS component',inspect:()=>[],policyTables:['policy_scope']}
 const execute=async(query:string)=>(await db!.query<Record<string,unknown>>(query)).rows
 const source={functions:(await projectCurrentCompilerSecurity([base,generic,purpose])).functions,executionAttributes:await projectFunctionExecutionAttributes([base,generic,purpose]),requiredPhysicalTriggers:[],policyTables:['policy_scope'],policies:[
  {schema:'public',table:'policy_scope',name:'tenant_read',command:'r',permissive:true,roles:['PUBLIC'],using:'(id IS NOT NULL)',check:null},
  {schema:'public',table:'policy_scope',name:'purpose_fence',command:'a',permissive:false,roles:['union_eyes_runtime'],using:null,check:'(id IS NOT NULL)'},
 ]}
 await expect(qualifyRegisteredSecurityCompanions([{name:'policy_scope'}],execute,[entry])).rejects.toThrow('COMPLETE_POLICY_SOURCE_REQUIRED')
 const verify=()=>qualifyRegisteredSecurityCompanions([{name:'policy_scope'}],execute,[entry],source)
 expect((await execute(SECURITY_COMPANION_POLICY_CATALOG_QUERY)).find(row=>row.polname==='tenant_read')?.roles).toEqual(['PUBLIC'])
 expect((await verify()).verifiedFunctions.size).toBe(1)
 await db.exec('CREATE POLICY unknown_or ON public.policy_scope FOR SELECT TO union_eyes_runtime USING(true)')
 expect((await verify()).verifiedFunctions.size).toBe(0)
 await db.exec('DROP POLICY unknown_or ON public.policy_scope;ALTER POLICY purpose_fence ON public.policy_scope WITH CHECK(true)')
 expect((await verify()).verifiedFunctions.size).toBe(0)
 await db.exec('ALTER POLICY purpose_fence ON public.policy_scope WITH CHECK(id IS NOT NULL);ALTER POLICY tenant_read ON public.policy_scope TO union_eyes_runtime')
 expect((await verify()).verifiedFunctions.size).toBe(0)
},20000)


it.each(['COST 301','PARALLEL SAFE'])('refuses same-body %s header drift before generic companion eligibility',async mutation=>{
 await fixture()
 expect((await verify()).verifiedFunctions.size).toBe(1)
 await db!.exec(`ALTER FUNCTION public.${NOTIFICATION_PROVIDER_GUARD}() ${mutation}`)
 const result=await verify()
 expect(result.failures).toContain(`current function execution differs: public.${NOTIFICATION_PROVIDER_GUARD}()`)
 expect(result.verifiedFunctions.size).toBe(0)
},20000)

it('refuses same-body ROWS drift in a source-declared set-returning companion',async()=>{
 db=new PGlite()
 await db.exec('CREATE ROLE ue_v2_owner NOLOGIN;CREATE ROLE union_eyes_runtime NOLOGIN;CREATE ROLE union_eyes_system NOLOGIN;')
 const program='CREATE FUNCTION public.header_rows_probe() RETURNS SETOF integer LANGUAGE sql PARALLEL SAFE COST 23 ROWS 7 SET search_path=pg_catalog,public AS $$SELECT 1$$;ALTER FUNCTION public.header_rows_probe() OWNER TO ue_v2_owner;REVOKE ALL ON FUNCTION public.header_rows_probe() FROM PUBLIC;'
 await db.exec(program)
 const entry:SecurityCompanion={id:'source-header-component',source:'synthetic-header-component.ts',kind:'FUNCTIONS',compile:()=>program,catalogQuery:'SELECT true AS component',inspect:()=>[]}
 const programs=[program],source={functions:(await projectCurrentCompilerSecurity(programs)).functions,executionAttributes:await projectFunctionExecutionAttributes(programs),requiredPhysicalTriggers:[]}
 const execute=async(query:string)=>(await db!.query<Record<string,unknown>>(query)).rows
 const verifyHeader=()=>qualifyRegisteredSecurityCompanions([],execute,[entry],source)
 expect((await verifyHeader()).verifiedFunctions.size).toBe(1)
 await db.exec('ALTER FUNCTION public.header_rows_probe() ROWS 11')
 const result=await verifyHeader()
 expect(result.failures).toContain('current function execution differs: public.header_rows_probe()')
 expect(result.verifiedFunctions.size).toBe(0)
},20000)
