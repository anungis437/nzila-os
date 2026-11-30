/** Preserving 0117 family only. All predecessors are source-published exact profiles,
 * never a target-learned body, role exception or broad legacy identity recertification. */
import {historicalCasePersonSourceInputs} from './case-person-identity-historical-inputs'
import {compileAuthOrgBindingSql} from '../../../../packages/db/src/auth-storage-authority'
import {compileAuthorityMembershipReaderSql} from '../../lib/authority/store/platform-identity'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {currentSecuritySourceInputs,loadCurrentSecurityPlan} from '../../../../tooling/scripts/lib/union-eyes-current-security-programs'
import {assertPolicySourceBinding,policySourceInputs,CURRENT_POLICY_SOURCE_VERSION,type PolicySourceBinding} from '../../../../tooling/scripts/lib/union-eyes-policy-source-contract'
import type {V2Plan} from '../../scripts/bootstrap-v2/source'
import prior from './case-person-identity-preimage.json'
import priorGrants from './case-person-identity-prior-grants.json'
import priorPolicies from './case-person-identity-prior-policies.json'
import {readFileSync} from 'node:fs'
import forwardProgramme from './case-person-identity-forward-programme.json'
import referencePhase from './case-person-identity-reference-phase.json'
import {compileFormalPersonIdentitySql} from './formal-person-identity'
import {compileCasePersonReviewAuthoritySql} from './case-person-review-authority'
import {CASE_PERSON_REVIEW_GUARDS} from './case-person-review-guards'
import {FORMAL_PERSON_IDENTITY_GUARDS} from './formal-person-identity-guards'
import {CASE_PRIMARY_DOMAIN_GUARDS,compileCaseDomainSupportSql} from './case-primary-domain-guards'
import {CASE_SCOPE_PHYSICAL_GUARDS} from './case-scope-physical-guards'
import {compileGuardFunction} from './physical-guard-catalog'
import {compileDeadlineReminderAuthoritySql} from './deadline-reminder-authority'
import {compileExternalReadSql} from '../../lib/external-resource-read/source'
import {compilePacketReceiptAuthoritySql} from './packet-lifecycle-authority'
import {CASE_PERSON_REVIEW_OPERATION} from '../../lib/authority/case-person-review-contract'
import {projectCurrentCompilerSecurity} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import {projectFunctionExecutionAttributes} from '../../../../tooling/scripts/lib/union-eyes-function-execution-attributes'
const literal=(s:string)=>"'"+s.replaceAll("'","''")+"'"
const identifier=(s:string)=>'"'+s.replaceAll('"','""')+'"'
const hash=(s:string)=>createHash('sha256').update(s).digest('hex')
const physical=(contracts:readonly typeof CASE_PRIMARY_DOMAIN_GUARDS[])=>contracts.flatMap(c=>c.functions).map(fn=>compileGuardFunction(fn).join('\n')+`\nALTER FUNCTION public.${identifier(fn.name)}(${fn.args}) OWNER TO ue_v2_owner;`).join('\n')
/** A complete literal observation, including fields omitted by older body-only guards.
 * This protocol is the frozen113 observation extended only to its explicit source profile list. */
const observe=`
 FOR item IN SELECT value FROM jsonb_array_elements(profiles) LOOP
  IF (item->>'signature')=${literal(prior.optional112Signature)} AND NOT optional112 THEN CONTINUE; END IF;
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure((item->>'signature'));
  IF NOT FOUND OR (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname=(item->>'schema') AND p.proname=(item->>'name'))<>1 THEN
   RAISE EXCEPTION 'CASE_PERSON_EXACT_FUNCTION_OR_OVERLOAD_DIFFERS: %',(item->>'signature'); END IF;
  observed:=jsonb_build_object('schema',(item->>'schema'),'name',f.proname,'signature',(item->>'signature'),
   'owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
   'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,'leakproof',f.proleakproof,
   'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),
   'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(a.type_oid,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) a(type_oid))),
   'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig),'parallel',f.proparallel::text,
   'kind',f.prokind::text,'variadic',f.provariadic::regtype::text,'cost',f.procost,'rows',f.prorows,'support',f.prosupport::regproc::text);
  SELECT coalesce(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb)
   INTO observed_acl FROM aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  IF observed IS DISTINCT FROM (item-'executeAcl') OR NOT(observed_acl @> (item->'executeAcl') AND (item->'executeAcl') @> observed_acl)
   OR jsonb_array_length(observed_acl)<>jsonb_array_length(item->'executeAcl') THEN
   RAISE EXCEPTION 'CASE_PERSON_EXACT_FUNCTION_PROFILE_DIFFERS: %',(item->>'signature'); END IF;
 END LOOP;`
const policyObservation=`SELECT coalesce(jsonb_agg(jsonb_build_object('schema',n.nspname,'table',c.relname,'name',p.polname,'command',p.polcmd::text,'permissive',p.polpermissive,
 'roles',ARRAY(SELECT CASE WHEN r=0 THEN 'PUBLIC' ELSE pg_get_userbyid(r) END FROM unnest(p.polroles) r ORDER BY CASE WHEN r=0 THEN 'PUBLIC' ELSE pg_get_userbyid(r) END)::text[],
 'using',pg_get_expr(p.polqual,p.polrelid),'check',pg_get_expr(p.polwithcheck,p.polrelid)) ORDER BY p.polname),'[]'::jsonb)
 FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname='ue_authority_requests'`
export const CASE_PERSON_RESERVED_PROBE_SQL=`
 IF to_regclass('public.ue_authority_requests') IS NOT NULL THEN
  IF NOT EXISTS(SELECT FROM pg_class WHERE oid='public.ue_authority_requests'::regclass AND relkind='r' AND pg_get_userbyid(relowner)='ue_v2_owner')
   THEN RAISE EXCEPTION 'CASE_PERSON_OWNED_LEDGER_REQUIRED'; END IF;
  LOCK TABLE public.ue_authority_requests IN SHARE ROW EXCLUSIVE MODE;
  IF canonical_exists THEN
   IF NOT EXISTS(SELECT FROM pg_class WHERE oid='public.ue_authority_requests'::regclass AND relrowsecurity AND relforcerowsecurity)
    THEN RAISE EXCEPTION 'CASE_PERSON_FORCED_LEDGER_REQUIRED'; END IF;
   ${policyObservation} INTO observed;
   IF observed IS DISTINCT FROM ${literal(JSON.stringify(prior.ledgerPolicySource.policies))}::jsonb THEN
    RAISE EXCEPTION 'CASE_PERSON_EXACT_PRIOR_LEDGER_POLICY_GEOMETRY_REQUIRED'; END IF;
  ELSE
   IF EXISTS(SELECT FROM pg_policy WHERE polrelid='public.ue_authority_requests'::regclass) THEN
    RAISE EXCEPTION 'CASE_PERSON_FRESH_LEDGER_POLICY_STATE_UNSUPPORTED'; END IF;
  END IF;
  IF EXISTS(SELECT FROM pg_policy p WHERE p.polrelid='public.ue_authority_requests'::regclass AND NOT p.polpermissive AND p.polcmd IN('r','*')
   AND EXISTS(SELECT FROM unnest(p.polroles) r WHERE r=0 OR pg_has_role(current_user,r,'USAGE'))) THEN
   RAISE EXCEPTION 'CASE_PERSON_OWNER_PROBE_CAN_BE_HIDDEN'; END IF;
  IF EXISTS(SELECT FROM pg_policy WHERE polrelid='public.ue_authority_requests'::regclass AND polname IN('ue_case_person_adoption_probe','ue_case_person_adoption_probe_bound')) THEN
   RAISE EXCEPTION 'CASE_PERSON_PROBE_NAME_COLLISION'; END IF;
  CREATE POLICY ue_case_person_adoption_probe ON public.ue_authority_requests FOR SELECT TO ue_v2_owner
   USING(operation='${CASE_PERSON_REVIEW_OPERATION}' OR idempotency_key LIKE 'case-person:%');
  CREATE POLICY ue_case_person_adoption_probe_bound ON public.ue_authority_requests AS RESTRICTIVE FOR SELECT TO ue_v2_owner
   USING(operation='${CASE_PERSON_REVIEW_OPERATION}' OR idempotency_key LIKE 'case-person:%');
  SELECT EXISTS(SELECT FROM public.ue_authority_requests WHERE operation='${CASE_PERSON_REVIEW_OPERATION}' OR idempotency_key LIKE 'case-person:%') INTO reserved_exists;
  DROP POLICY ue_case_person_adoption_probe_bound ON public.ue_authority_requests;
  DROP POLICY ue_case_person_adoption_probe ON public.ue_authority_requests;
  IF reserved_exists THEN RAISE EXCEPTION 'CASE_PERSON_RESERVED_HISTORY_REQUIRES_REVIEW'; END IF;
 END IF;`
function functionStatements(programmes:readonly string[]){
 const map=new Map<string,string>()
 for(const sql of programmes)for(const match of sql.matchAll(/CREATE FUNCTION\s+(public\."?[a-z_][a-z0-9_]*"?)\(([\s\S]*?)\)\s+RETURNS\s+[\s\S]*?\s+AS\s+\$([a-zA-Z0-9_]*)\$([\s\S]*?)\$\3\$;/g)){
  const name=match[1].replaceAll('"','').slice(7)
  if(map.has(name))throw Error('CASE_PERSON_DUPLICATE_REPLACEMENT_PRODUCER:'+name)
  map.set(name,match[0])
 }
 return map
}
/** Produces unregistered forward SQL only; callers still need the existing attested
 * installer owner preparation/finalization and final canonical source registration. */
export async function compileCasePersonIdentityReviewedSourceSql(){
 const inputs=historicalCasePersonSourceInputs(),programmes=inputs.programmes,EXTERNAL_READ_OWNER=inputs.externalReadOwner
 const projected=await projectCurrentCompilerSecurity(programmes),attributes=await projectFunctionExecutionAttributes(programmes)
 const before=prior.functions,changed=before.filter(old=>{const next=projected.functions.find(f=>f.signature===old.signature);return next&&next.bodyDigest!==old.bodyDigest})
 if(changed.length!==11||changed.find(f=>f.name==='ue_load_deadline_reminder')?.bodyDigest!==prior.post113LoaderSha256)throw Error('CASE_PERSON_EXACT_FORWARD_FAMILY_REVIEW_REQUIRED')
 const statements=functionStatements(programmes)
 const nextProfiles=changed.map(old=>{
  const fn=projected.functions.find(f=>f.signature===old.signature)!,attr=attributes.find(a=>a.signature===old.signature)!
  // Current complete programme grants may be additive; shared source identities retain their exact old ACL.
  if(fn.owner!==old.owner||JSON.stringify(fn.executeAcl)!==JSON.stringify(old.executeAcl))throw Error('CASE_PERSON_EXISTING_OWNER_OR_ACL_CHANGE_REQUIRES_REVIEW:'+old.signature)
  return{...fn,parallel:attr.parallel,kind:attr.functionKind,cost:attr.cost,rows:attr.rows,variadic:attr.variadic??'-',support:attr.support??'-'}
 })
 const replace=changed.map(old=>{const statement=statements.get(old.name);if(!statement)throw Error('CASE_PERSON_REPLACEMENT_SOURCE_MISSING:'+old.name)
  return `${old.signature===prior.optional112Signature?'IF optional112 THEN ':''}${old.owner===EXTERNAL_READ_OWNER?`GRANT CREATE ON SCHEMA public TO ${EXTERNAL_READ_OWNER}; SET LOCAL ROLE ${EXTERNAL_READ_OWNER}; `:''}EXECUTE ${literal(statement.replace(/^CREATE FUNCTION/,'CREATE OR REPLACE FUNCTION'))};${old.owner===EXTERNAL_READ_OWNER?` SET LOCAL ROLE ue_v2_owner; REVOKE CREATE ON SCHEMA public FROM ${EXTERNAL_READ_OWNER};`:''}${old.signature===prior.optional112Signature?' END IF;':''}`}).join('\n')
 const grants=inputs.grants,newGuards=inputs.newGuards
 // Collision helper creation comes from the same reviewed external programme, including its complete literal body/header.
 const collision=statements.get('ue_external_source_person_id_v1');if(!collision)throw Error('CASE_PERSON_COLLISION_SOURCE_REQUIRED')
 const actualInstall=programmes[2]+'\n'+programmes[7]+'\n'+grants+'\n'+`GRANT CREATE ON SCHEMA public TO ${EXTERNAL_READ_OWNER};`+'\n'+collision+`
 -- Attach the source predicate while the genuine installer still owns it,
 -- exactly like the existing fresh external programme. Transfer only afterwards.
 CREATE POLICY ue_external_reader ON public.ue_authority_requests FOR SELECT TO ${EXTERNAL_READ_OWNER} USING(${inputs.externalPersonFinalPolicy});
 CREATE POLICY ue_external_reader ON public.organization_members FOR SELECT TO ${EXTERNAL_READ_OWNER} USING(organization_id::text=NULLIF(current_setting('ue.external_read_org',true),''));
 CREATE POLICY ue_external_person_collision ON public.organization_members FOR SELECT TO ${EXTERNAL_READ_OWNER} USING(${inputs.externalPersonCollisionPolicy});
 ALTER FUNCTION public.ue_external_source_person_id_v1(uuid) OWNER TO ${EXTERNAL_READ_OWNER};
 SET LOCAL ROLE ${EXTERNAL_READ_OWNER};
 REVOKE ALL ON FUNCTION public.ue_external_source_person_id_v1(uuid) FROM PUBLIC,union_eyes_runtime,union_eyes_system,ue_v2_owner;
 SET LOCAL ROLE ue_v2_owner;
 REVOKE CREATE ON SCHEMA public FROM ${EXTERNAL_READ_OWNER};
 `+newGuards
 const priorColumns=(rows:typeof priorGrants.columnGrants)=>rows.flatMap(g=>g.columns.map(column=>({schema:g.schema,table:g.table,role:g.role,privilege:g.privilege,column,grantable:g.grantable}))).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))
 const triggers=[...prior.physicalTriggers,...priorGrants.externalTriggers.map(t=>({table_name:t.table,name:t.name,function_name:t.fn,tgtype:3+(t.events.includes('INSERT')?4:0)+(t.events.includes('DELETE')?8:0)+(t.events.includes('UPDATE')?16:0),tgdeferrable:false,tginitdeferred:false,args_hex:'',definition:''}))]
 const directDigest=hash(actualInstall+'\n'+replace)
 return `-- PLATFORM_SQL 0117_formal_person_identity_reconciliation\n-- Exact preserving source constructor; no identity backfill, historic row rewrite or registration.\nDO $case_person_117$
 DECLARE canonical_exists boolean:=to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NOT NULL;
 optional112 boolean;reserved_exists boolean;profiles jsonb:=${literal(JSON.stringify(before))}::jsonb;item jsonb;observed jsonb;observed_acl jsonb;f record;
 before_oids jsonb;after_oids jsonb;expected_columns jsonb;expected_policies jsonb;trigger_profile jsonb;actual_trigger record;
 BEGIN
 IF current_user<>'ue_v2_owner' THEN RAISE EXCEPTION 'CASE_PERSON_CANONICAL_INSTALLER_REQUIRED'; END IF;
 ${CASE_PERSON_RESERVED_PROBE_SQL}
 IF NOT canonical_exists THEN
  IF to_regprocedure('public.ue_case_domain_authorized(uuid,uuid,text)') IS NOT NULL THEN RAISE EXCEPTION 'CASE_PERSON_PARTIAL_CANONICAL_STATE'; END IF;
  RETURN; -- Fresh canonical companions/guards are installed later from the same current source.
 END IF;
 optional112:=to_regprocedure(${literal(prior.optional112Signature)}) IS NOT NULL;
 IF NOT optional112 AND EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='ue_packet_receipt_authorized') THEN
  RAISE EXCEPTION 'CASE_PERSON_OPTIONAL112_OVERLOAD_DIFFERS'; END IF;
 ${observe}
 IF (SELECT count(*) FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE r.rolname IN('nzila_auth_org_authority_reader','ue_external_read_reader'))
  <> ${prior.functions.filter(f=>['nzila_auth_org_authority_reader','ue_external_read_reader'].includes(f.owner)).length}-(CASE WHEN optional112 THEN 0 ELSE 1 END) THEN
  RAISE EXCEPTION 'CASE_PERSON_PRIVATE_OWNER_FUNCTION_CENSUS_DIFFERS'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('schema',n.nspname,'table',c.relname,'name',p.polname,'command',p.polcmd::text,'permissive',p.polpermissive,
  'roles',ARRAY(SELECT CASE WHEN r=0 THEN 'PUBLIC' ELSE pg_get_userbyid(r) END FROM unnest(p.polroles) r ORDER BY CASE WHEN r=0 THEN 'PUBLIC' ELSE pg_get_userbyid(r) END)::text[],
  'using',pg_get_expr(p.polqual,p.polrelid),'check',pg_get_expr(p.polwithcheck,p.polrelid))),'[]'::jsonb) INTO observed
 FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relname=ANY(ARRAY[${priorGrants.scopes.map(literal).join(',')}]);
 expected_policies:=CASE WHEN optional112 THEN ${literal(JSON.stringify(priorPolicies.with112.policies))}::jsonb ELSE ${literal(JSON.stringify(priorPolicies.base.policies))}::jsonb END;
 IF NOT(observed @> expected_policies AND expected_policies @> observed) OR jsonb_array_length(observed)<>jsonb_array_length(expected_policies) THEN
  RAISE EXCEPTION 'CASE_PERSON_COMPLETE_PRIOR_READER_POLICY_CONTEXT_DIFFERS'; END IF;
 -- The existing NOLOGIN purpose owners remain isolated. The sole tolerated temporary
 -- membership is the attested installer's existing SET-only ownership-transfer lease;
 -- this programme creates no membership edge and preserves the caller's exact lease.
 IF EXISTS(SELECT FROM pg_roles r WHERE r.rolname IN('nzila_auth_org_authority_reader','ue_external_read_reader')
  AND (r.rolsuper OR r.rolbypassrls OR r.rolcanlogin OR r.rolinherit OR r.rolcreatedb OR r.rolcreaterole
   OR has_schema_privilege(r.oid,'public','CREATE') OR has_schema_privilege(r.oid,'public','USAGE WITH GRANT OPTION')
   OR has_schema_privilege(r.oid,'user_management','CREATE') OR has_schema_privilege(r.oid,'user_management','USAGE WITH GRANT OPTION')
   OR NOT has_schema_privilege(r.oid,'public','USAGE') OR NOT has_schema_privilege(r.oid,'user_management','USAGE')))
  OR (SELECT count(*) FROM pg_roles WHERE rolname IN('nzila_auth_org_authority_reader','ue_external_read_reader'))<>2 THEN
  RAISE EXCEPTION 'CASE_PERSON_PRIVATE_OWNER_PROFILE_DIFFERS'; END IF;
 IF EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid OR r.oid=m.member
  WHERE r.rolname IN('nzila_auth_org_authority_reader','ue_external_read_reader')
   AND NOT(m.roleid=r.oid AND m.member=(SELECT oid FROM pg_roles WHERE rolname='ue_v2_owner') AND NOT m.admin_option
    AND coalesce((to_jsonb(m)->>'set_option')::boolean,true)
    AND coalesce((to_jsonb(m)->>'inherit_option')::boolean,false)=(r.rolname='nzila_auth_org_authority_reader'))) THEN
  RAISE EXCEPTION 'CASE_PERSON_PRIVATE_OWNER_MEMBERSHIP_DIFFERS'; END IF;
 IF EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  CROSS JOIN unnest(ARRAY['nzila_auth_org_authority_reader','ue_external_read_reader']) role_name
  CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) privilege
  WHERE n.nspname='public' AND c.relname=ANY(ARRAY[${priorGrants.scopes.map(literal).join(',')}]) AND has_table_privilege(role_name,c.oid,privilege)) THEN
  RAISE EXCEPTION 'CASE_PERSON_UNEXPECTED_PRIVATE_TABLE_GRANT'; END IF;
 expected_columns:=CASE WHEN optional112 THEN ${literal(JSON.stringify(priorColumns(priorGrants.columnGrantsWith112)))}::jsonb ELSE ${literal(JSON.stringify(priorColumns(priorGrants.columnGrants)))}::jsonb END;
 SELECT coalesce(jsonb_agg(entry ORDER BY entry::text),'[]'::jsonb) INTO observed FROM (
  SELECT jsonb_build_object('schema',n.nspname,'table',c.relname,'role',role_name,'privilege',privilege,'column',a.attname,'grantable',has_column_privilege(role_name,c.oid,a.attnum,privilege||' WITH GRANT OPTION')) AS entry
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum<>0 AND NOT a.attisdropped
   CROSS JOIN unnest(ARRAY['nzila_auth_org_authority_reader','ue_external_read_reader']) role_name CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) privilege
  WHERE n.nspname='public' AND c.relname=ANY(ARRAY[${priorGrants.scopes.map(literal).join(',')}]) AND has_column_privilege(role_name,c.oid,a.attnum,privilege)
 ) columns;
 -- JSONB canonical key ordering differs from JS: compare sets in both directions AND cardinality.
 IF NOT(observed @> expected_columns AND expected_columns @> observed) OR jsonb_array_length(observed)<>jsonb_array_length(expected_columns) THEN
  RAISE EXCEPTION 'CASE_PERSON_EXACT_PRIVATE_COLUMN_GRANTS_DIFFER'; END IF;
 FOR trigger_profile IN SELECT value FROM jsonb_array_elements(${literal(JSON.stringify(triggers))}::jsonb) LOOP
  SELECT t.*,p.proname,n.nspname AS function_schema,c.relrowsecurity,c.relforcerowsecurity,pg_get_userbyid(c.relowner) AS relation_owner
   INTO actual_trigger FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE t.tgrelid=to_regclass('public.'||((trigger_profile->>'table_name'))) AND t.tgname=(trigger_profile->>'name');
  IF NOT FOUND OR actual_trigger.proname<>(trigger_profile->>'function_name') OR actual_trigger.function_schema<>'public'
   OR actual_trigger.relation_owner<>'ue_v2_owner' OR NOT actual_trigger.relrowsecurity OR NOT actual_trigger.relforcerowsecurity
   OR actual_trigger.tgtype<>((trigger_profile->>'tgtype'))::integer OR actual_trigger.tgenabled<>'O' OR actual_trigger.tgisinternal
   OR actual_trigger.tgdeferrable<>((trigger_profile->>'tgdeferrable'))::boolean OR actual_trigger.tginitdeferred<>((trigger_profile->>'tginitdeferred'))::boolean
   OR (actual_trigger.tgconstraint<>0) IS DISTINCT FROM (((trigger_profile->>'definition')) LIKE 'CREATE CONSTRAINT%')
   OR actual_trigger.tgqual IS NOT NULL OR actual_trigger.tgattr::text<>'' OR encode(actual_trigger.tgargs,'hex')<>(trigger_profile->>'args_hex')
   OR actual_trigger.tgoldtable IS NOT NULL OR actual_trigger.tgnewtable IS NOT NULL THEN
   RAISE EXCEPTION 'CASE_PERSON_EXACT_TRIGGER_ATTACHMENT_DIFFERS: %',(trigger_profile->>'name'); END IF;
 END LOOP;
 IF EXISTS(SELECT FROM (SELECT ((entry.value->>'function_name')) AS function_name,count(*) AS required_count
  FROM jsonb_array_elements(${literal(JSON.stringify(triggers))}::jsonb) entry(value) GROUP BY ((entry.value->>'function_name'))) attachment
  WHERE (SELECT count(*) FROM pg_trigger t WHERE t.tgfoid=to_regprocedure('public.'||attachment.function_name||'()'))<>attachment.required_count) THEN
  RAISE EXCEPTION 'CASE_PERSON_EXACT_TRIGGER_ATTACHMENT_CENSUS_DIFFERS'; END IF;
 SELECT jsonb_object_agg((e.value->>'signature'),to_regprocedure((e.value->>'signature'))::oid::text) INTO before_oids FROM jsonb_array_elements(profiles) e(value)
  WHERE (e.value->>'signature')<>${literal(prior.optional112Signature)} OR optional112;
 -- Reviewed direct source SHA256 ${directDigest}
 EXECUTE ${literal(actualInstall)};
 ${replace}
 profiles:=${literal(JSON.stringify(nextProfiles))}::jsonb;
 ${observe}
 SELECT jsonb_object_agg((e.value->>'signature'),to_regprocedure((e.value->>'signature'))::oid::text) INTO after_oids FROM jsonb_array_elements(${literal(JSON.stringify(before))}::jsonb) e(value)
  WHERE (e.value->>'signature')<>${literal(prior.optional112Signature)} OR optional112;
 IF before_oids IS DISTINCT FROM after_oids THEN RAISE EXCEPTION 'CASE_PERSON_EXISTING_FUNCTION_OID_CHANGED'; END IF;
 END $case_person_117$;\n`
}

/** Immutable historical117 executor. The independent reviewed source asset is pinned
 * here, never loaded from the raw migration/target database or regenerated from later
 * effective compilers. Current admission intentionally remains a separate projection. */
export async function compileCasePersonIdentityUpgradeSql(){
 const expected='29654455a56516889d11f760f66941f06c1094bbbe86f44a858d445b9c0b48e7'
 if(forwardProgramme.version!==1||forwardProgramme.tag!=='0117_formal_person_identity_reconciliation'
  ||forwardProgramme.sha256!==expected||hash(forwardProgramme.sql)!==expected)
  throw Error('CASE_PERSON_IMMUTABLE_FORWARD_SOURCE_DIFFERS')
 return forwardProgramme.sql
}

/** Same full predecessor admission as the forward constructor, ending before feature
 * DDL and before the trusted operator's temporary owner lease. Run as the genuine
 * installer in a transaction the caller rolls back; the bounded ledger probe creates
 * and drops only its two temporary policies under the same source-owned lock. */
export async function compileCasePersonIdentityReviewedPredecessorSourceSql(){
 const source=await compileCasePersonIdentityUpgradeSql()
 const boundary=' -- Reviewed direct source SHA256 '
 if(source.split(boundary).length!==2)throw Error('CASE_PERSON_EXACT_ADMISSION_BOUNDARY_REQUIRED')
 const admission=source.slice(0,source.indexOf(boundary))
 const entry=" IF current_user<>'ue_v2_owner' THEN RAISE EXCEPTION 'CASE_PERSON_CANONICAL_INSTALLER_REQUIRED'; END IF;"
 if(admission.split(entry).length!==2)throw Error('CASE_PERSON_EXACT_INSTALLER_ENTRY_REQUIRED')
 return admission.replace(entry,()=>entry+`
 IF EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid IN(m.roleid,m.member) WHERE r.rolname='ue_external_read_reader') THEN
  RAISE EXCEPTION 'CASE_PERSON_PRELEASE_EXTERNAL_MEMBERSHIP_DIFFERS'; END IF;`)
  +' END $case_person_117$;\n'
}

/** Existing protected external-purpose owner lease, narrowed to ownership transfer only.
 * The trusted operator executes preparation/finalization; the ordinary constructor still
 * executes as the genuine ue_v2_owner installer. No role is created and no data privilege
 * or permanent membership is granted. The enclosing caller must always finalize in finally. */
export function compileCasePersonIdentityOwnerPreparationSql(){return `DO $case_person_owner$ BEGIN
 IF current_user IN('ue_v2_owner','union_eyes_runtime','union_eyes_system','nzila_auth_org_authority_reader','ue_external_read_reader')
  OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname='ue_external_read_reader' AND NOT(rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolcanlogin OR rolbypassrls))
  OR EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid IN(m.roleid,m.member) WHERE r.rolname='ue_external_read_reader')
  OR has_schema_privilege('ue_external_read_reader','public','CREATE') THEN
  RAISE EXCEPTION 'CASE_PERSON_EXACT_EXISTING_EXTERNAL_OWNER_PREPARATION_REQUIRED'; END IF;
 IF current_setting('server_version_num')::integer NOT BETWEEN 160000 AND 169999 THEN
  RAISE EXCEPTION 'CASE_PERSON_PG16_SOURCE_PROFILE_REQUIRED'; END IF;
 GRANT ue_external_read_reader TO ue_v2_owner WITH ADMIN FALSE,INHERIT FALSE,SET TRUE;
END $case_person_owner$;`}
export function compileCasePersonIdentityOwnerFinalizationSql(){return `DO $case_person_owner$ BEGIN
 IF current_user IN('ue_v2_owner','union_eyes_runtime','union_eyes_system','nzila_auth_org_authority_reader','ue_external_read_reader') THEN
  RAISE EXCEPTION 'CASE_PERSON_TRUSTED_OWNER_FINALIZATION_REQUIRED'; END IF;
 IF EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid IN(m.roleid,m.member) WHERE r.rolname='ue_external_read_reader'
   AND NOT(m.roleid=r.oid AND m.member=(SELECT oid FROM pg_roles WHERE rolname='ue_v2_owner') AND NOT m.admin_option
    AND coalesce((to_jsonb(m)->>'set_option')::boolean,true) AND NOT coalesce((to_jsonb(m)->>'inherit_option')::boolean,false))) THEN
  RAISE EXCEPTION 'CASE_PERSON_EXTERNAL_OWNER_LEASE_DRIFT'; END IF;
 REVOKE ue_external_read_reader FROM ue_v2_owner;
 IF EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid IN(m.roleid,m.member) WHERE r.rolname='ue_external_read_reader')
  OR has_schema_privilege('ue_external_read_reader','public','CREATE') OR has_schema_privilege('nzila_auth_org_authority_reader','public','CREATE') THEN
  RAISE EXCEPTION 'CASE_PERSON_PRIVATE_OWNER_NOT_FINAL'; END IF;
END $case_person_owner$;`}

export const CASE_PERSON_CURRENT_POLICY_SOURCE_VERSION='UE_117_COMPLETE_CURRENT_POLICY_SOURCE/2'
const currentPolicyPath='apps/union-eyes/db/auth/case-person-identity-current-policies.json'
const currentRoot=fileURLToPath(new URL('../../../../',import.meta.url))
const privateReaderOwners=['nzila_auth_org_authority_reader','ue_external_read_reader']
export interface CasePersonCurrentPolicySourceArtifact {
 version:typeof CASE_PERSON_CURRENT_POLICY_SOURCE_VERSION
 classification:'INDEPENDENT_COMPLETE_CURRENT_SOURCE_PG16_SCOPED_POLICY_PROJECTION'
 fullSourceProgrammeSha256:string
 scope:readonly string[]
 sourceVariant:'CURRENT_COMPLETE_WITH_PACKET112'
 base:null
 with112:PolicySourceBinding
}
/** Authoring only: current source inputs never consume their expected policy artifact. */
export async function casePersonCurrentPolicySourceInputs(plan:V2Plan){
 const source=await currentSecuritySourceInputs(plan,{postgresMajor:16})
 if(source.functions.filter(fn=>fn.signature===prior.optional112Signature).length!==1)throw Error('CASE_PERSON_CURRENT_COMPLETE_SOURCE_PACKET112_PRODUCER_REQUIRED')
 const scope=priorGrants.scopes.map(table=>'public.'+table).sort()
 const policy=await policySourceInputs(source.sourcePrograms,scope,plan.tables)
 return {source,scope,policy,fullSourceProgrammeSha256:hash(JSON.stringify(source.sourcePrograms))}
}
/** Project only after the existing COMPLETE global source-policy binding has passed.
 * global is the separately source-created constructor output, never a target read.
 * Complete current source has packet112; no missing-stage base profile is invented. */
export async function projectCasePersonCurrentPolicySourceArtifact(plan:V2Plan,global:PolicySourceBinding):Promise<CasePersonCurrentPolicySourceArtifact>{
 const input=await casePersonCurrentPolicySourceInputs(plan)
 await assertPolicySourceBinding(input.source.sourcePrograms,input.source.policyTables,plan.tables,global)
 const scoped:PolicySourceBinding={version:CURRENT_POLICY_SOURCE_VERSION,postgresMajor:16,sourceSha256:input.policy.sourceSha256,
  schemaTypesSha256:input.policy.schemaTypesSha256,policies:global.policies.filter(row=>input.scope.includes(row.schema+'.'+row.table))}
 await assertPolicySourceBinding(input.source.sourcePrograms,input.scope,plan.tables,scoped)
 return {version:CASE_PERSON_CURRENT_POLICY_SOURCE_VERSION,classification:'INDEPENDENT_COMPLETE_CURRENT_SOURCE_PG16_SCOPED_POLICY_PROJECTION',
  fullSourceProgrammeSha256:input.fullSourceProgrammeSha256,scope:input.scope,sourceVariant:'CURRENT_COMPLETE_WITH_PACKET112',base:null,with112:scoped}
}
/** Read-only effective-current admission for committed117 / lease-cleanup recovery.
 * Every expected policy comes from the separately source-created PG16 artifact;
 * no target value becomes its own expectation. No row read, DDL or GRANT occurs. */
export async function compileCasePersonIdentityReviewedCurrentSourceSql(){
 const currentPolicies:CasePersonCurrentPolicySourceArtifact=JSON.parse(readFileSync(new URL('./case-person-identity-current-policies.json',import.meta.url),'utf8'))
 if(currentPolicies.version!==CASE_PERSON_CURRENT_POLICY_SOURCE_VERSION||currentPolicies.classification!=='INDEPENDENT_COMPLETE_CURRENT_SOURCE_PG16_SCOPED_POLICY_PROJECTION'
  ||currentPolicies.sourceVariant!=='CURRENT_COMPLETE_WITH_PACKET112'||currentPolicies.base!==null)
  throw Error('CASE_PERSON_CURRENT_POLICY_SOURCE_RECONCILIATION_REQUIRED')
 const plan=loadCurrentSecurityPlan(currentRoot),input=await casePersonCurrentPolicySourceInputs(plan)
 if(JSON.stringify(currentPolicies.scope)!==JSON.stringify(input.scope)||currentPolicies.fullSourceProgrammeSha256!==input.fullSourceProgrammeSha256)
  throw Error('CASE_PERSON_CURRENT_POLICY_SOURCE_RECONCILIATION_REQUIRED')
 await assertPolicySourceBinding(input.source.sourcePrograms,input.scope,plan.tables,currentPolicies.with112)
 const familyProgrammes=[compileAuthOrgBindingSql(),compileAuthorityMembershipReaderSql(),compileFormalPersonIdentitySql(),compileCaseDomainSupportSql(),
  physical([CASE_PRIMARY_DOMAIN_GUARDS,CASE_SCOPE_PHYSICAL_GUARDS,FORMAL_PERSON_IDENTITY_GUARDS,CASE_PERSON_REVIEW_GUARDS]),
  compileDeadlineReminderAuthoritySql(),compileExternalReadSql(),compileCasePersonReviewAuthoritySql(),compilePacketReceiptAuthoritySql()]
 const family=await projectCurrentCompilerSecurity(familyProgrammes),projected=input.source
 const profile=(fn:typeof projected.functions[number])=>{
  const a=projected.executionAttributes.find(a=>a.signature===fn.signature)
  if(!a)throw Error('CASE_PERSON_CURRENT_EXECUTION_ATTRIBUTES_REQUIRED:'+fn.signature)
  return{...fn,parallel:a.parallel,kind:a.functionKind,cost:a.cost,rows:a.rows,variadic:a.variadic??'-',support:a.support??'-'}
 }
 const priorSignatures=new Set(prior.functions.map(f=>f.signature))
 const addedNames=new Set(['ue_case_scope_mirror_completion','ue_case_primary_mirror_authorized_v1','ue_case_person_source_v1','ue_case_person_projection_read_v1','ue_case_represented_identity_v1','ue_case_person_review_context_v1',
  'ue_external_source_person_id_v1','ue_guard_directory_person_identity','ue_guard_case_person_review','ue_check_case_person_review_audit'])
 const added=family.functions.filter(f=>!priorSignatures.has(f.signature))
 if(added.length!==addedNames.size||added.some(f=>!addedNames.has(f.name)))throw Error('CASE_PERSON_CURRENT_FUNCTION_SCOPE_REVIEW_REQUIRED')
 const initialAttachments=projected.requiredPhysicalTriggers.filter(t=>input.scope.includes(t.schema+'.'+t.table_name))
 const attachmentFunctions=new Set(initialAttachments.map(t=>t.function_schema+'.'+t.function_name))
 // A shared trigger function's complete attachment census includes its other source tables.
 const currentAttachments=projected.requiredPhysicalTriggers.filter(t=>attachmentFunctions.has(t.function_schema+'.'+t.function_name))
 // The independently source-created catalogue supplies PostgreSQL's exact
 // deparsed definition, including WHEN, transition and schema metadata. The
 // existing generic physical contract validates every row before selection.
 const {loadCurrentAdmissionPhysicalTriggerSource}=await import('../../../../tooling/scripts/lib/union-eyes-current-admission-source')
 const triggerSource=await loadCurrentAdmissionPhysicalTriggerSource(plan)
 const nextTriggers=currentAttachments
 const currentTriggerRows=triggerSource.rows.filter(row=>attachmentFunctions.has(row.function_schema+'.'+row.function_name))
 if(currentTriggerRows.length!==currentAttachments.length||currentAttachments.some(spec=>currentTriggerRows.filter(row=>row.table_schema===spec.schema&&row.table_name===spec.table_name&&row.name===spec.name).length!==1))
  throw Error('CASE_PERSON_CURRENT_EXACT_ATTACHMENT_SOURCE_REQUIRED')
 const mirrorCompletion=nextTriggers.filter(t=>t.table_name==='grievances'&&t.name==='grievances_canonical_mirror_completion')
 if(mirrorCompletion.length!==1||mirrorCompletion[0].function_name!=='ue_case_scope_mirror_completion'||!mirrorCompletion[0].tgdeferrable||!mirrorCompletion[0].tginitdeferred)
  throw Error('CASE_PERSON_CURRENT_MIRROR_COMPLETION_SOURCE_REQUIRED')
 const currentFunctions=projected.functions.filter(fn=>privateReaderOwners.includes(fn.owner)||attachmentFunctions.has(fn.schema+'.'+fn.name)||addedNames.has(fn.name))
 const profiles=[...prior.functions.map(old=>{
  const current=currentFunctions.find(f=>f.signature===old.signature)
  return current?profile(current):old
 }),...currentFunctions.filter(fn=>!priorSignatures.has(fn.signature)).map(profile)]
 const flatten=(rows:typeof priorGrants.columnGrants)=>rows.flatMap(g=>g.columns.map(column=>({schema:g.schema,table:g.table,role:g.role,privilege:g.privilege,column,grantable:g.grantable}))).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))
 const currentColumns=projected.columnGrants.filter(g=>priorGrants.scopes.includes(g.table)&&g.schema==='public'&&privateReaderOwners.includes(g.role))
  .flatMap(g=>g.columns.map(column=>({schema:g.schema,table:g.table,role:g.role,privilege:g.privilege,column,grantable:g.grantable})))
  .sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))
 // Reuse exactly the independently native-proven complete observation protocol,
 // replacing only its SOURCE expectations, not its target reads or refusal checks.
 const draft=await compileCasePersonIdentityReviewedSourceSql(),start=' optional112:=to_regprocedure(',end=' SELECT jsonb_object_agg((e.value->>'
 if(draft.split(start).length!==2||draft.split(end).length!==3)throw Error('CASE_PERSON_CURRENT_ADMISSION_SOURCE_BOUNDARY_REQUIRED')
 const first=draft.indexOf(start),last=draft.indexOf(end,first)
 let checks=draft.slice(first,last)
 const replaceOne=(before:string,after:string)=>{
  if(checks.split(before).length!==2)throw Error('CASE_PERSON_CURRENT_EXACT_OBSERVATION_SEAM_REQUIRED')
  checks=checks.replace(before,()=>after)
 }
 replaceOne(String(prior.functions.filter(f=>['nzila_auth_org_authority_reader','ue_external_read_reader'].includes(f.owner)).length)+'-(CASE WHEN optional112',
  String(profiles.filter(f=>['nzila_auth_org_authority_reader','ue_external_read_reader'].includes(f.owner)).length)+'-(CASE WHEN optional112')
 replaceOne(literal(JSON.stringify(priorPolicies.base.policies)),literal(JSON.stringify(currentPolicies.with112.policies)))
 replaceOne(literal(JSON.stringify(priorPolicies.with112.policies)),literal(JSON.stringify(currentPolicies.with112.policies)))
 replaceOne(literal(JSON.stringify(flatten(priorGrants.columnGrants))),literal(JSON.stringify(currentColumns)))
 replaceOne(literal(JSON.stringify(flatten(priorGrants.columnGrantsWith112))),literal(JSON.stringify(currentColumns)))
 const sourcePacketAnchor=` optional112:=to_regprocedure('${prior.optional112Signature}') IS NOT NULL;`
 replaceOne(sourcePacketAnchor,sourcePacketAnchor+"\n IF NOT optional112 THEN RAISE EXCEPTION 'CASE_PERSON_CURRENT_COMPLETE_SOURCE_PACKET112_REQUIRED'; END IF;")
 const attachmentStart=' FOR trigger_profile IN SELECT value FROM jsonb_array_elements('
 if(checks.split(attachmentStart).length!==2)throw Error('CASE_PERSON_CURRENT_EXACT_ATTACHMENT_SCOPE_REQUIRED')
 // Replace only the historical attachment observer. Its public/no-WHEN
 // restriction remains frozen in historical117; CURRENT observes every field
 // of the independently constructed full shared-function attachment closure.
 const sourceFunctions=[...attachmentFunctions].sort().map(name=>{
  const [schema,function_name]=name.split('.')
  return {schema,function_name}
 })
 const attachmentFunctionsSql=literal(JSON.stringify(sourceFunctions))+'::jsonb'
 const expectedAttachmentsSql=literal(JSON.stringify(currentTriggerRows))+'::jsonb'
 checks=checks.slice(0,checks.indexOf(attachmentStart))+`
 SELECT coalesce(jsonb_agg(to_jsonb(source_row) ORDER BY to_jsonb(source_row)::text COLLATE "C"),'[]'::jsonb) INTO observed
 FROM (${triggerSource.sql}) source_row
 WHERE EXISTS(SELECT FROM jsonb_array_elements(${attachmentFunctionsSql}) expected
  WHERE source_row.function_schema=expected->>'schema' AND source_row.function_name=expected->>'function_name');
 IF observed IS DISTINCT FROM (SELECT coalesce(jsonb_agg(value ORDER BY value::text COLLATE "C"),'[]'::jsonb)
  FROM jsonb_array_elements(${expectedAttachmentsSql}) value) THEN
  RAISE EXCEPTION 'CASE_PERSON_EXACT_TRIGGER_ATTACHMENT_DIFFERS'; END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(${attachmentFunctionsSql}) expected
  WHERE (SELECT count(*) FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname=expected->>'schema' AND p.proname=expected->>'function_name')<>
  (SELECT count(*) FROM jsonb_array_elements(${expectedAttachmentsSql}) attachment
   WHERE attachment->>'function_schema'=expected->>'schema' AND attachment->>'function_name'=expected->>'function_name')) THEN
  RAISE EXCEPTION 'CASE_PERSON_EXACT_TRIGGER_ATTACHMENT_CENSUS_DIFFERS'; END IF;
 `
 return `-- READ_ONLY_CURRENT_117_ADMISSION; no historical constructor rerun or source stamping.
 DO $case_person_current$
 DECLARE profiles jsonb:=${literal(JSON.stringify(profiles))}::jsonb;optional112 boolean;item jsonb;observed jsonb;observed_acl jsonb;f record;
 expected_columns jsonb;expected_policies jsonb;trigger_profile jsonb;actual_trigger record;
 BEGIN
 IF current_user<>'ue_v2_owner' OR to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL THEN
  RAISE EXCEPTION 'CASE_PERSON_CURRENT_CANONICAL_INSTALLER_REQUIRED'; END IF;
 IF current_setting('server_version_num')::integer NOT BETWEEN 160000 AND 169999 THEN RAISE EXCEPTION 'CASE_PERSON_CURRENT_PG16_REQUIRED'; END IF;
 ${checks}
 END $case_person_current$;\n`
}

/** Provisional source-verified historical reference mode only. Complete actual
 * predecessor/final contributions and source-attested canonical bootstrap mode
 * remain a separate adoption increment; unsupported phases refuse before lease. */
export const CASE_PERSON_IDENTITY_PHASE_CONTEXT_VERSION='UE_SOURCE_VERIFIED_MIGRATION_PHASE/1'
async function referenceSourcePhase(phase:unknown,require117:boolean){
 const {assertSourceVerifiedMigrationPhase,hasAppliedSourceMigration}=await import('../../../../tooling/scripts/lib/union-eyes-migration-phase-context.mjs')
 const context=assertSourceVerifiedMigrationPhase(phase)
 if(context.version!==CASE_PERSON_IDENTITY_PHASE_CONTEXT_VERSION)throw Error('CASE_PERSON_EXACT_SOURCE_PHASE_VERSION_REQUIRED')
 const allowed=new Map<string,string>()
 for(const journal of referencePhase.journals)for(const entry of journal.entries)allowed.set(journal.stream+':'+entry.tag,entry.sha256)
 for(const entry of referencePhase.extra)allowed.set(entry.stream+':'+entry.tag,entry.sha256)
 for(const journal of context.journals)for(const entry of journal.appliedPrefix)
  if(allowed.get(journal.stream+':'+entry.tag)!==entry.sha256)throw Error('CASE_PERSON_COMPLETE_SOURCE_PHASE_RECONCILIATION_REQUIRED')
 if(context.ledger.rowCount===0)throw Error('CASE_PERSON_SOURCE_ATTESTED_CANONICAL_MODE_REQUIRED')
 const own=referencePhase.extra.find(e=>e.tag==='0117_formal_person_identity_reconciliation')!
 if(own.sha256!==forwardProgramme.sha256)throw Error('CASE_PERSON_IMMUTABLE_PHASE_REFERENCE_DIFFERS')
 for(const tag of ['0110_authority_platform_kind_parity','0113_local_member_capacity_convergence']){
  const entry=referencePhase.extra.find(e=>e.tag===tag)!
  if(!hasAppliedSourceMigration(context,entry))throw Error('CASE_PERSON_EXACT_PREDECESSOR_PHASE_REQUIRED')
 }
 if(hasAppliedSourceMigration(context,own)!==require117)throw Error('CASE_PERSON_EXACT_RECORDED_PHASE_REQUIRED')
 const packet=referencePhase.extra.find(e=>e.tag==='0112_packet_lifecycle')!
 const declares112=context.journals.find((j:{stream:string})=>j.stream==='platform').entries.some((e:{tag:string})=>e.tag===packet.tag)
 return declares112?hasAppliedSourceMigration(context,packet):false
}
function bindPacketSourcePhase(sql:string,with112:boolean){
 const anchor=` optional112:=to_regprocedure('${prior.optional112Signature}') IS NOT NULL;`
 if(sql.split(anchor).length!==2)throw Error('CASE_PERSON_EXACT_VERIFIED_PHASE_SEAM_REQUIRED')
 return sql.replace(anchor,()=>anchor+`\n IF optional112 IS DISTINCT FROM ${with112?'true':'false'} THEN RAISE EXCEPTION 'CASE_PERSON_SOURCE_PHASE_CATALOGUE_DIFFERS'; END IF;`)
}
export async function compileCasePersonIdentityPredecessorAdmissionSql(phase:unknown){
 const with112=await referenceSourcePhase(phase,false)
 return bindPacketSourcePhase(await compileCasePersonIdentityReviewedPredecessorSourceSql(),with112)
}
export async function compileCasePersonIdentityCurrentAdmissionSql(phase:unknown){
 const with112=await referenceSourcePhase(phase,true)
 if(!with112)throw Error('CASE_PERSON_CURRENT_COMPLETE_SOURCE_PACKET112_PHASE_REQUIRED')
 return bindPacketSourcePhase(await compileCasePersonIdentityReviewedCurrentSourceSql(),with112)
}
