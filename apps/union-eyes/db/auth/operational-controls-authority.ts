/** Supporting source closure. The post-auth producer is the exact marked, reviewed V7 prospective0109 programme. */
import frozenSql from './operational-frozen-sql.json'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { PhysicalGuardContract } from './physical-guard-catalog'
import { projectCurrentCompilerSecurity, type CurrentFunctionDescriptor } from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import { compileAuthBootstrapSql } from '../../scripts/bootstrap-v2/auth-sql'
import { compileAuthorityMembershipReaderSql } from '../../lib/authority/store/platform-identity'
import { compileCaseDomainSupportSql } from './case-primary-domain-guards'
import { compileExternalReadRolePreparationSql } from '../../lib/external-resource-read/source'
const hash=(value:string)=>createHash('sha256').update(value).digest('hex')
const literal=(value:string)=>`'${value.replaceAll("'","''")}'`
export const OPERATIONAL_SQL_PATH='apps/union-eyes/db/migrations-platform/0109_operational_controls.sql'
export const OPERATIONAL_SQL_SHA256='7d72fc24065e8e4ae4ef9115bfe48363e1309d991bff591f0f82559e2b4bb84b'
export const OPERATIONAL_RLS_PATH='apps/union-eyes/db/migrations-cache/0080_operational_controls_rls_closure.sql'
export const OPERATIONAL_RLS_V7_SHA256='ab454f9e242d88fc5a5d6131ef8818e712e5082fed2ccf64011dfa615c90a3d2'
// Packaged immutable source bytes keep filesystem URLs out of the health-route bundle.
if(frozenSql.version!=='UE_OPERATIONAL_FROZEN_SQL/1')throw Error('Exact operational frozen source version required')
const source=frozenSql.platform0109
const rls=frozenSql.cache0080
if(hash(source)!==OPERATIONAL_SQL_SHA256||hash(rls)!==OPERATIONAL_RLS_V7_SHA256)throw new Error('Exact reviewed operational SQL source changed; supporting contract review required')
const begin='-- BEGIN OPERATIONAL_DIAGNOSTIC_AUTHORITY_PROGRAM',end='-- END OPERATIONAL_DIAGNOSTIC_AUTHORITY_PROGRAM'
if(source.split(begin).length!==2||source.split(end).length!==2)throw new Error('Exact operational post-auth boundaries required')
export const OPERATIONAL_PREAUTH_SQL=source.slice(0,source.indexOf(begin))
export function compileOperationalDiagnosticsSql():string{return source.slice(source.indexOf(begin)+begin.length,source.indexOf(end))}
const helperMatch=compileOperationalDiagnosticsSql().match(/DECLARE expected jsonb:='((?:''|[^'])*)'::jsonb/)
if(!helperMatch)throw new Error('Exact operational prerequisite helper source profiles absent')
export const OPERATIONAL_HELPER_PREIMAGES=JSON.parse(helperMatch[1].replaceAll("''","'")) as CurrentFunctionDescriptor[]
const guardFunctions=[...OPERATIONAL_PREAUTH_SQL.matchAll(/CREATE FUNCTION public\.([a-z_]+)\(\) RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS (\$[a-z_]+\$)([\s\S]*?)\2;/g)]
const guardTriggers=[...OPERATIONAL_PREAUTH_SQL.matchAll(/CREATE TRIGGER ([a-z_]+) BEFORE ((?:INSERT OR )?UPDATE(?: OR DELETE)?) ON public\.([a-z_]+) FOR EACH ROW EXECUTE FUNCTION public\.([a-z_]+)\(\);/g)]
if(guardFunctions.length!==2||guardTriggers.length!==2)throw new Error('Exact pre-auth operational guard source differs')
/** Register separately as current physical guards. They already exist after PLATFORM0109; no duplicate CREATE occurs. */
export const OPERATIONAL_PREAUTH_GUARDS:PhysicalGuardContract={
 source:'apps/union-eyes/db/auth/operational-controls-authority.ts',references:[{path:OPERATIONAL_SQL_PATH,sha256:OPERATIONAL_SQL_SHA256}],
 tables:guardTriggers.map(match=>match[3]),
 functions:guardFunctions.map(match=>({name:match[1],body:match[3],returns:'trigger',args:'',volatility:'v',language:'plpgsql',path:'pg_catalog',callable:false})),constraints:[],
 triggers:guardTriggers.map(match=>({table_name:match[3],name:match[1],function_name:match[4],tgtype:19+(match[2].includes('DELETE')?8:0)+(match[2].includes('INSERT')?4:0),tgdeferrable:false,tginitdeferred:false,definition:match[0].slice(0,-1),args_hex:''})),
}
const names=[...source.matchAll(/CREATE FUNCTION public\.([a-z_]+)\(/g)].map(match=>match[1])
const helpers=OPERATIONAL_HELPER_PREIMAGES.map(fn=>`(n.nspname=${literal(fn.schema)} AND p.proname=${literal(fn.name)})`).join(' OR ')
if(names.length!==3||new Set(names).size!==3)throw new Error('Exact operational function source census differs')
let expectedPromise:Promise<CurrentFunctionDescriptor[]>|undefined
export function operationalCurrentFunctions(){return expectedPromise??=(async()=>{
 const own=(await projectCurrentCompilerSecurity([OPERATIONAL_PREAUTH_SQL,compileOperationalDiagnosticsSql()])).functions
 const central=(await projectCurrentCompilerSecurity([compileAuthBootstrapSql({rolesPreprovisioned:true}),compileAuthorityMembershipReaderSql(),compileCaseDomainSupportSql(),compileExternalReadRolePreparationSql({rolesPreprovisioned:true})])).functions
 const normal=(value:CurrentFunctionDescriptor)=>({...value,executeAcl:[...value.executeAcl].sort((a,b)=>a.role.localeCompare(b.role))})
 for(const required of OPERATIONAL_HELPER_PREIMAGES){
  const matches=central.filter(fn=>fn.schema===required.schema&&fn.name===required.name)
  if(matches.length!==1||!isDeepStrictEqual(normal(matches[0]),normal(required)))throw new Error('Frozen operational helper preimage differs from the current central source contract: '+required.signature)
 }
 if(own.length!==3||own.some(fn=>!names.includes(fn.name)))throw new Error('Operational SQL parser/projector source identities differ')
 return [...own,...OPERATIONAL_HELPER_PREIMAGES]
})()}
export interface OperationalPolicyContract{table:string;name:string;command:string;permissive:boolean;roles:readonly string[];using:string|null;check:string|null}
/** Filled from source-created PostgreSQL deparse and tested independently; no body/name-only admission. */
export const OPERATIONAL_POLICY_CATALOG:readonly OperationalPolicyContract[]=[
  {
    "table": "alert_executions",
    "name": "ue_operational_alert_execution_authority",
    "command": "a",
    "permissive": false,
    "roles": [
      "union_eyes_runtime"
    ],
    "using": null,
    "check": "(((triggered_by)::text = 'manual'::text) AND ((trigger_data ->> 'signal'::text) = 'controlled_test'::text) AND ((trigger_data ->> 'actorId'::text) = NULLIF(current_setting('app.current_user_id'::text, true), ''::text)) AND ((trigger_data ->> 'organizationId'::text) = NULLIF(current_setting('app.current_org_id'::text, true), ''::text)) AND ((trigger_data ->> 'requestId'::text) ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'::text) AND (EXISTS ( SELECT\n   FROM alert_rules r\n  WHERE ((r.id = alert_executions.alert_rule_id) AND ((r.organization_id)::text = NULLIF(current_setting('app.current_org_id'::text, true), ''::text)) AND (r.created_by = NULLIF(current_setting('app.current_user_id'::text, true), ''::text)) AND ((r.name)::text = ('realtime:controlled_test:'::text || encode(sha256(convert_to(r.created_by, 'UTF8'::name)), 'hex'::text))) AND ((r.category)::text = 'controlled-operational-test'::text) AND (((r.organization_id <> '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(r.organization_id, ARRAY['admin'::text, 'president'::text])) OR ((r.organization_id = '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(r.organization_id, ARRAY['executive'::text])))))))"
  },
  {
    "table": "alert_executions",
    "name": "ue_operational_alert_execution_insert",
    "command": "a",
    "permissive": true,
    "roles": [
      "union_eyes_runtime"
    ],
    "using": null,
    "check": "(((triggered_by)::text = 'manual'::text) AND ((trigger_data ->> 'signal'::text) = 'controlled_test'::text) AND ((trigger_data ->> 'actorId'::text) = NULLIF(current_setting('app.current_user_id'::text, true), ''::text)) AND ((trigger_data ->> 'organizationId'::text) = NULLIF(current_setting('app.current_org_id'::text, true), ''::text)) AND ((trigger_data ->> 'requestId'::text) ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'::text) AND (EXISTS ( SELECT\n   FROM alert_rules r\n  WHERE ((r.id = alert_executions.alert_rule_id) AND ((r.organization_id)::text = NULLIF(current_setting('app.current_org_id'::text, true), ''::text)) AND (r.created_by = NULLIF(current_setting('app.current_user_id'::text, true), ''::text)) AND ((r.name)::text = ('realtime:controlled_test:'::text || encode(sha256(convert_to(r.created_by, 'UTF8'::name)), 'hex'::text))) AND ((r.category)::text = 'controlled-operational-test'::text) AND (((r.organization_id <> '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(r.organization_id, ARRAY['admin'::text, 'president'::text])) OR ((r.organization_id = '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(r.organization_id, ARRAY['executive'::text])))))))"
  },
  {
    "table": "alert_rules",
    "name": "ue_operational_alert_rule_authority",
    "command": "a",
    "permissive": false,
    "roles": [
      "union_eyes_runtime"
    ],
    "using": null,
    "check": "((((organization_id <> '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(organization_id, ARRAY['admin'::text, 'president'::text])) OR ((organization_id = '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(organization_id, ARRAY['executive'::text]))) AND (created_by = NULLIF(current_setting('app.current_user_id'::text, true), ''::text)) AND ((name)::text = ('realtime:controlled_test:'::text || encode(sha256(convert_to(created_by, 'UTF8'::name)), 'hex'::text))) AND ((category)::text = 'controlled-operational-test'::text) AND ((trigger_type)::text = 'threshold'::text) AND (trigger_config = '{\"kind\": \"controlled_test\", \"source\": \"operator:controlled-alert-test\"}'::jsonb) AND ((severity)::text = 'high'::text) AND ((frequency)::text = 'every_occurrence'::text) AND (is_enabled = true) AND (is_deleted = false))"
  },
  {
    "table": "alert_rules",
    "name": "ue_operational_alert_rule_insert",
    "command": "a",
    "permissive": true,
    "roles": [
      "union_eyes_runtime"
    ],
    "using": null,
    "check": "((((organization_id <> '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(organization_id, ARRAY['admin'::text, 'president'::text])) OR ((organization_id = '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(organization_id, ARRAY['executive'::text]))) AND (created_by = NULLIF(current_setting('app.current_user_id'::text, true), ''::text)) AND ((name)::text = ('realtime:controlled_test:'::text || encode(sha256(convert_to(created_by, 'UTF8'::name)), 'hex'::text))) AND ((category)::text = 'controlled-operational-test'::text) AND ((trigger_type)::text = 'threshold'::text) AND (trigger_config = '{\"kind\": \"controlled_test\", \"source\": \"operator:controlled-alert-test\"}'::jsonb) AND ((severity)::text = 'high'::text) AND ((frequency)::text = 'every_occurrence'::text) AND (is_enabled = true) AND (is_deleted = false))"
  },
  {
    "table": "ingestion_batches",
    "name": "ue_ingestion_diagnostic_reader",
    "command": "r",
    "permissive": true,
    "roles": [
      "nzila_auth_org_authority_reader"
    ],
    "using": "((organization_id)::text = NULLIF(current_setting('ue.support_target_org'::text, true), ''::text))",
    "check": null
  },
  {
    "table": "ue_operational_incidents",
    "name": "ue_operational_incidents_insert",
    "command": "a",
    "permissive": true,
    "roles": [
      "union_eyes_runtime"
    ],
    "using": null,
    "check": "((((organization_id <> '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(organization_id, ARRAY['admin'::text, 'president'::text])) OR ((organization_id = '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(organization_id, ARRAY['executive'::text]))) AND (created_by = NULLIF(current_setting('app.current_user_id'::text, true), ''::text)) AND (owner_user_id = created_by) AND (status = 'open'::text) AND (version = 1))"
  },
  {
    "table": "ue_operational_incidents",
    "name": "ue_operational_incidents_read",
    "command": "r",
    "permissive": true,
    "roles": [
      "union_eyes_runtime"
    ],
    "using": "(((organization_id <> '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(organization_id, ARRAY['admin'::text, 'president'::text])) OR ((organization_id = '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(organization_id, ARRAY['executive'::text])))",
    "check": null
  },
  {
    "table": "ue_operational_incidents",
    "name": "ue_operational_incidents_update",
    "command": "w",
    "permissive": true,
    "roles": [
      "union_eyes_runtime"
    ],
    "using": "(((organization_id <> '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(organization_id, ARRAY['admin'::text, 'president'::text])) OR ((organization_id = '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(organization_id, ARRAY['executive'::text])))",
    "check": "(((organization_id <> '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(organization_id, ARRAY['admin'::text, 'president'::text])) OR ((organization_id = '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(organization_id, ARRAY['executive'::text])))"
  },
  {
    "table": "ue_operational_incidents",
    "name": "ue_operational_intake_authority",
    "command": "a",
    "permissive": false,
    "roles": [
      "union_eyes_runtime"
    ],
    "using": null,
    "check": "((((organization_id <> '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(organization_id, ARRAY['admin'::text, 'president'::text])) OR ((organization_id = '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(organization_id, ARRAY['executive'::text]))) AND (created_by = NULLIF(current_setting('app.current_user_id'::text, true), ''::text)) AND (owner_user_id = created_by) AND (status = 'open'::text) AND (version = 1))"
  },
  {
    "table": "ue_operational_incidents",
    "name": "ue_operational_runtime_authority",
    "command": "*",
    "permissive": false,
    "roles": [
      "union_eyes_runtime"
    ],
    "using": "(((organization_id <> '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(organization_id, ARRAY['admin'::text, 'president'::text])) OR ((organization_id = '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(organization_id, ARRAY['executive'::text])))",
    "check": "(((organization_id <> '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(organization_id, ARRAY['admin'::text, 'president'::text])) OR ((organization_id = '00000000-0000-0000-0000-000000000000'::uuid) AND user_management.auth_business_org_authorized(organization_id, ARRAY['executive'::text])))"
  },
  {
    "table": "ue_support_access_grants",
    "name": "ue_support_access_diagnostic_reader",
    "command": "r",
    "permissive": true,
    "roles": [
      "nzila_auth_org_authority_reader"
    ],
    "using": "(((organization_id)::text = NULLIF(current_setting('ue.support_target_org'::text, true), ''::text)) AND ((id)::text = NULLIF(current_setting('ue.support_grant'::text, true), ''::text)) AND (grantee_user_id = NULLIF(current_setting('app.current_user_id'::text, true), ''::text)))",
    "check": null
  }
]
export const OPERATIONAL_AUTHORITY_CATALOG_QUERY=`SELECT n.nspname AS schema,p.proname AS name,
 n.nspname||'.'||p.proname||'('||array_to_string(ARRAY(SELECT format_type(t,NULL) FROM unnest(p.proargtypes::oid[]) t),',')||')' AS signature,
 pg_get_userbyid(p.proowner) AS owner,p.prosrc AS body,l.lanname AS language,p.provolatile AS volatility,p.prosecdef AS definer,p.proisstrict AS strict,p.proleakproof AS leakproof,
 format_type(p.prorettype,NULL) AS returns,p.proretset AS "returnsSet",p.proargnames::text[] AS "argumentNames",p.proargmodes::text[] AS "argumentModes",
 ARRAY(SELECT format_type(t,NULL) FROM unnest(COALESCE(p.proallargtypes,p.proargtypes::oid[])) t) AS "allArgumentTypes",
 p.pronargdefaults AS "defaultCount",pg_get_expr(p.proargdefaults,0) AS defaults,p.proconfig::text[] AS config,
 (SELECT jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC'::text ELSE pg_get_userbyid(a.grantee)::text END,'grantable',a.is_grantable))
  FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE a.privilege_type='EXECUTE') AS "executeAcl",
 reader.rolsuper,reader.rolbypassrls,reader.rolcanlogin,reader.rolinherit,reader.rolcreatedb,reader.rolcreaterole,
 has_schema_privilege(reader.oid,'public','USAGE') AS reader_public_usage,has_schema_privilege(reader.oid,'public','CREATE') AS reader_public_create,
 has_schema_privilege(reader.oid,'public','USAGE WITH GRANT OPTION') AS reader_public_grant_option,
 pg_has_role('union_eyes_runtime',reader.oid,'MEMBER') AS runtime_reader_member,pg_has_role('union_eyes_system',reader.oid,'MEMBER') AS system_reader_member,
 (SELECT jsonb_agg(jsonb_build_object('table',c.relname,'owner',pg_get_userbyid(c.relowner),'rls',c.relrowsecurity,'forceRls',c.relforcerowsecurity,
  'readerColumns',ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum<>0 AND NOT a.attisdropped AND has_column_privilege(reader.oid,c.oid,a.attnum,'SELECT') ORDER BY a.attname),
  'readerPrivileges',ARRAY(SELECT privilege FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) privilege WHERE has_table_privilege(reader.oid,c.oid,privilege)),
  'runtimePrivileges',ARRAY(SELECT privilege FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) privilege WHERE has_table_privilege('union_eyes_runtime',c.oid,privilege)),
  'systemPrivileges',ARRAY(SELECT privilege FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) privilege WHERE has_table_privilege('union_eyes_system',c.oid,privilege)),
  'systemAny',has_table_privilege('union_eyes_system',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege('union_eyes_system',c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
  FROM pg_class c WHERE c.oid IN(to_regclass('public.ue_operational_incidents'),to_regclass('public.ue_support_access_grants'),to_regclass('public.ingestion_batches'),to_regclass('public.alert_rules'),to_regclass('public.alert_executions'))) AS protected_tables,
 (SELECT COALESCE(jsonb_agg(jsonb_build_object('table',c.relname,'name',policy.polname,'command',policy.polcmd,'permissive',policy.polpermissive,
  'roles',ARRAY(SELECT CASE WHEN role_id=0 THEN 'PUBLIC'::text ELSE pg_get_userbyid(role_id)::text END FROM unnest(policy.polroles) role_id),
  'using',pg_get_expr(policy.polqual,policy.polrelid),'check',pg_get_expr(policy.polwithcheck,policy.polrelid))),'[]'::jsonb)
  FROM pg_policy policy JOIN pg_class c ON c.oid=policy.polrelid WHERE c.oid IN(to_regclass('public.ue_operational_incidents'),to_regclass('public.alert_rules'),to_regclass('public.alert_executions'))
   OR (c.oid IN(to_regclass('public.ue_support_access_grants'),to_regclass('public.ingestion_batches')) AND (reader.oid=ANY(policy.polroles) OR 0=ANY(policy.polroles)))) AS programme_policies,
 (SELECT COALESCE(jsonb_agg(jsonb_build_object('table',c.relname,'name',t.tgname,'schema',pn.nspname,'function',fp.proname,'type',t.tgtype,'enabled',t.tgenabled,'deferrable',t.tgdeferrable,'deferred',t.tginitdeferred,
  'constraint',t.tgconstraint<>0,'internal',t.tgisinternal,'condition',pg_get_expr(t.tgqual,t.tgrelid),'columns',t.tgattr::text,'args',encode(t.tgargs,'hex'),'oldTable',t.tgoldtable,'newTable',t.tgnewtable)),'[]'::jsonb)
  FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_proc fp ON fp.oid=t.tgfoid JOIN pg_namespace pn ON pn.oid=fp.pronamespace
  WHERE (pn.nspname='public' AND fp.proname IN(${names.map(literal).join(',')})) OR t.tgname IN(${guardTriggers.map(match=>literal(match[1])).join(',')})) AS programme_triggers
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang CROSS JOIN pg_roles reader
 WHERE ((n.nspname='public' AND p.proname IN(${names.map(literal).join(',')})) OR ${helpers}) AND reader.rolname='nzila_auth_org_authority_reader' ORDER BY n.nspname,p.proname,p.oid`
/** Additional policies must be complete source-derived descriptors supplied by central integration, never a name allowlist. */
export async function operationalControlsAuthorityViolations(rows:Record<string,unknown>[],additionalSourcePolicies:readonly OperationalPolicyContract[]=[]):Promise<string[]>{
 const {currentFunctionViolations}=await import('../../lib/operations/catalog-admission-core.mjs')
 const violations=currentFunctionViolations(await operationalCurrentFunctions(),rows),first=rows[0]
 if(!first)return [...violations,'Operational authority programme absent']
 if(['rolsuper','rolbypassrls','rolcanlogin','rolinherit','rolcreatedb','rolcreaterole','reader_public_create','reader_public_grant_option','runtime_reader_member','system_reader_member'].some(key=>first[key]!==false)||first.reader_public_usage!==true)violations.push('Operational protected reader role/schema differs')
 const tables=first.protected_tables as Array<Record<string,unknown>>|undefined
 const grants={ue_support_access_grants:['created_at','decided_at','duration_minutes','expires_at','grantee_user_id','id','organization_id','purpose','revoked_at','scope','status'],ingestion_batches:['organization_id','status'],ue_operational_incidents:[],alert_rules:[],alert_executions:[]}
 for(const [name,columns] of Object.entries(grants)){
  const table=tables?.find(row=>row.table===name)
  if(!table||table.owner!=='ue_v2_owner'||table.rls!==true||table.forceRls!==true||!isDeepStrictEqual(table.readerColumns,columns)||!isDeepStrictEqual(table.readerPrivileges,[]))violations.push(`${name}: operational exact owner/RLS/reader grants differ`)
  if(['alert_rules','alert_executions'].includes(name)&&(!isDeepStrictEqual(table?.runtimePrivileges,['SELECT','INSERT'])||!isDeepStrictEqual(table?.systemPrivileges,name==='alert_rules'?['SELECT','INSERT']:['INSERT'])))violations.push(name+': controlled producer exact runtime/existing SYSTEM privileges differ')
  if(name==='ue_operational_incidents'&&(!isDeepStrictEqual(table?.runtimePrivileges,['SELECT','INSERT','UPDATE'])||table?.systemAny!==false))violations.push('Operational store runtime/SYSTEM privileges differ')
 }
 const actualPolicies=first.programme_policies as OperationalPolicyContract[]|undefined,expected=[...OPERATIONAL_POLICY_CATALOG,...additionalSourcePolicies]
 const text=(value:string|null)=>value===null?null:value.replace(/\s+/g,' ').trim()
 if(!actualPolicies||actualPolicies.length!==expected.length)violations.push('Operational whole policy set requires exact central source reconciliation')
 for(const policy of expected){const actual=actualPolicies?.filter(row=>row.table===policy.table&&row.name===policy.name)
  if(actual?.length!==1||actual[0].command!==policy.command||actual[0].permissive!==policy.permissive||!isDeepStrictEqual(actual[0].roles,policy.roles)||text(actual[0].using)!==text(policy.using)||text(actual[0].check)!==text(policy.check))violations.push(`${policy.name}: exact operational policy geometry differs`)
 }
 const actualTriggers=first.programme_triggers as Array<Record<string,unknown>>|undefined
 if(actualTriggers?.length!==guardTriggers.length)violations.push('Operational complete trigger attachment set differs')
 for(const expected of OPERATIONAL_PREAUTH_GUARDS.triggers){const actual=actualTriggers?.find(row=>row.table===expected.table_name&&row.name===expected.name)
  if(!actual||actual.schema!=='public'||actual.function!==expected.function_name||actual.type!==expected.tgtype||actual.enabled!=='O'||actual.deferrable!==false||actual.deferred!==false||actual.constraint!==false||actual.internal!==false||actual.condition!==null||actual.columns!==''||actual.args!==''||actual.oldTable!==null||actual.newTable!==null)violations.push(`${expected.name}: exact operational trigger attachment differs`)
 }
 return violations
}
