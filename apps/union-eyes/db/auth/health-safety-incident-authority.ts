/** Case-governed H&S records. Historical/unbound reports never acquire a case binding implicitly. */
import { isDeepStrictEqual } from 'node:util'
import {projectCurrentCompilerSecurity,type CurrentFunctionDescriptor} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import {compileAuthBootstrapSql} from '../../scripts/bootstrap-v2/auth-sql'
import {compileAuthorityMembershipReaderSql} from '../../lib/authority/store/platform-identity'
import {compileExternalReadRolePreparationSql} from '../../lib/external-resource-read/source'
import {compileCaseDomainSupportSql} from './case-primary-domain-guards'
import { createHash } from 'node:crypto'
import { CASE_DOMAIN_AUTHORIZED_BODY } from './case-primary-domain-guards'
import { CASE_AUTHORITY_READER_ROLE } from './case-authority-reader-schema'
import {INSTALLER_OWNER_CONTEXT_QUERY,preservingSchemaCreateHandoff,type InstallerOwnerContext} from './installer-owner-context'
import {projectFunctionExecutionAttributes} from '../../../../tooling/scripts/lib/union-eyes-function-execution-attributes'
import type {CurrentPolicyDescriptor} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import {completePolicySourceViolations} from '../../../../tooling/scripts/lib/union-eyes-policy-source-contract'
import {currentFunctionProfileSql} from './current-function-profile'
const literal=(value:string)=>`'${value.replaceAll("'","''")}'`
/** Derived from the actual canonical current compilers; constructors and full verifiers reject helper drift/overloads. */
export const HS_HELPER_PREIMAGES:CurrentFunctionDescriptor[]=[
  {
    "schema": "public",
    "name": "ue_case_domain_row_current",
    "signature": "public.ue_case_domain_row_current(xid)",
    "owner": "nzila_auth_org_authority_reader",
    "bodyDigest": "4c8b95f65928162a5ddc571447f4ebd2807d613e1cb4b22ad49f8602ab8a1334",
    "language": "plpgsql",
    "volatility": "v",
    "definer": true,
    "strict": false,
    "leakproof": false,
    "returns": "boolean",
    "returnsSet": false,
    "argumentNames": [
      "row_xmin"
    ],
    "argumentModes": null,
    "allArgumentTypes": [
      "xid"
    ],
    "defaultCount": 0,
    "defaults": null,
    "config": [
      "search_path=pg_catalog"
    ],
    "executeAcl": [
      {
        "role": "nzila_auth_org_authority_reader",
        "grantable": false
      },
      {
        "role": "ue_v2_owner",
        "grantable": false
      },
      {
        "role": "union_eyes_runtime",
        "grantable": false
      }
    ]
  },
  {
    "schema": "user_management",
    "name": "auth_business_org_authorized",
    "signature": "user_management.auth_business_org_authorized(uuid,text[])",
    "owner": "nzila_auth_org_authority_reader",
    "bodyDigest": "67a8eb4ad6807424d80a3d48db30243c7e4e89a08a94a6b3bd92e194694c2f14",
    "language": "sql",
    "volatility": "v",
    "definer": true,
    "strict": false,
    "leakproof": false,
    "returns": "boolean",
    "returnsSet": false,
    "argumentNames": [
      "row_org",
      "required_roles"
    ],
    "argumentModes": null,
    "allArgumentTypes": [
      "uuid",
      "text[]"
    ],
    "defaultCount": 1,
    "defaults": "NULL::text[]",
    "config": [
      "search_path=pg_catalog"
    ],
    "executeAcl": [
      {
        "role": "nzila_auth_org_authority_reader",
        "grantable": false
      },
      {
        "role": "ue_external_read_reader",
        "grantable": false
      },
      {
        "role": "union_eyes_runtime",
        "grantable": false
      }
    ]
  }
]
const oldActions="requested_action NOT IN ('case:transition','case:close','case:disclose_to_member','case:comment','case:write_notes','case:assign')"
const originBoundary='  IF NOT has_claim AND NOT has_grievance THEN EXIT decision; END IF;'
if(CASE_DOMAIN_AUTHORIZED_BODY.split(oldActions).length!==2||CASE_DOMAIN_AUTHORIZED_BODY.split(originBoundary).length!==2)throw new Error('Exact canonical case action/origin boundary changed: H&S programme requires review')
/** Every canonical session, locking, origin, recusal, adversity, privilege, scope, acceptance and delegation check is retained. */
export const HS_TYPED_ORIGIN_GATE="\n  IF (requested_kind='claim' AND NOT has_claim) OR (requested_kind='grievance' AND (has_claim OR NOT has_grievance)) THEN EXIT decision; END IF;"
export const HS_CASE_AUTHORIZED_BODY=CASE_DOMAIN_AUTHORIZED_BODY.replace(oldActions,"(requested_kind NOT IN ('claim','grievance') OR requested_kind IS NULL OR requested_action NOT IN ('case:read_third_party_restricted','case:write_notes','case:transition'))")
 .replace(originBoundary,originBoundary+HS_TYPED_ORIGIN_GATE)
export const HS_CASE_SOURCE_DIGEST=createHash('sha256').update(CASE_DOMAIN_AUTHORIZED_BODY).digest('hex')
const owner=CASE_AUTHORITY_READER_ROLE
const scope=`organization_id::text=NULLIF(current_setting('ue.hs.org',true),'')`
const restore=`PERFORM set_config('ue.hs.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hs.incident',COALESCE(prior_incident,''),true);`
export const HS_INCIDENT_AUTHORIZED_BODY=`
DECLARE binding record; allowed boolean:=false; prior_org text:=current_setting('ue.hs.org',true);prior_incident text:=current_setting('ue.hs.incident',true);
BEGIN
 IF requested_action NOT IN('case:read_third_party_restricted','case:write_notes','case:transition')
   OR user_management.auth_business_org_authorized(row_org,NULL::text[]) IS NOT TRUE THEN RETURN false; END IF;
 PERFORM set_config('ue.hs.org',row_org::text,true);PERFORM set_config('ue.hs.incident',target_incident_id::text,true);
 SELECT claim_id,grievance_id INTO binding FROM public.ue_health_safety_incident_bindings WHERE organization_id=row_org AND incident_id=target_incident_id;
 IF FOUND THEN
  allowed:=public.ue_hs_case_authorized(row_org,COALESCE(binding.claim_id,binding.grievance_id),'case:read_third_party_restricted',CASE WHEN binding.claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END)
    AND (requested_action='case:read_third_party_restricted' OR public.ue_hs_case_authorized(row_org,COALESCE(binding.claim_id,binding.grievance_id),requested_action,CASE WHEN binding.claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END));
 END IF;
 ${restore} RETURN allowed;
EXCEPTION WHEN OTHERS THEN ${restore} RAISE;
END;
`
export const HS_INCIDENT_NUMBER_BODY=`
DECLARE prefix text:='INC-'||to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY')||'-';last_sequence bigint;answer text;
 prior_org text:=current_setting('ue.hs.org',true);prior_incident text:=current_setting('ue.hs.incident',true);
BEGIN
 IF user_management.auth_business_org_authorized(row_org,NULL::text[]) IS NOT TRUE THEN RAISE EXCEPTION 'LIVE_HS_ACTOR_REQUIRED' USING ERRCODE='42501'; END IF;
 IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'Incident allocation requires READ COMMITTED' USING ERRCODE='25001'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('record_number:workplace_incidents:'||row_org::text||':'||prefix,0));
 IF user_management.auth_business_org_authorized(row_org,NULL::text[]) IS NOT TRUE THEN RAISE EXCEPTION 'LIVE_HS_ACTOR_REQUIRED' USING ERRCODE='42501'; END IF;
 PERFORM set_config('ue.hs.org',row_org::text,true);PERFORM set_config('ue.hs.incident','',true);
 SELECT COALESCE(MAX(CAST(substring(incident_number FROM length(prefix)+1) AS bigint)),0) INTO last_sequence
   FROM public.workplace_incidents WHERE organization_id=row_org AND incident_number ~ ('^'||prefix||'[0-9]{1,18}$');
 answer:=prefix||CASE WHEN length((last_sequence+1)::text)<4 THEN lpad((last_sequence+1)::text,4,'0') ELSE (last_sequence+1)::text END;
 ${restore} RETURN answer;
EXCEPTION WHEN OTHERS THEN ${restore} RAISE;
END;
`
export const HS_BINDING_GUARD_BODY=`
DECLARE report record; actor text:=NULLIF(current_setting('app.current_user_id',true),'');
 prior_org text:=current_setting('ue.hs.org',true);prior_incident text:=current_setting('ue.hs.incident',true);
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'HS_BINDING_IMMUTABLE' USING ERRCODE='42501'; END IF;
 IF actor IS NULL OR NEW.bound_by IS DISTINCT FROM actor OR num_nonnulls(NEW.claim_id,NEW.grievance_id)<>1
   OR user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]) IS NOT TRUE THEN RAISE EXCEPTION 'LIVE_HS_BINDER_REQUIRED' USING ERRCODE='42501'; END IF;
 IF NOT public.ue_hs_case_authorized(NEW.organization_id,COALESCE(NEW.claim_id,NEW.grievance_id),'case:read_third_party_restricted',CASE WHEN NEW.claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END)
   OR NOT public.ue_hs_case_authorized(NEW.organization_id,COALESCE(NEW.claim_id,NEW.grievance_id),'case:write_notes',CASE WHEN NEW.claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END) THEN RAISE EXCEPTION 'RESTRICTED_CASE_HANDLING_REQUIRED' USING ERRCODE='42501'; END IF;
 PERFORM set_config('ue.hs.org',NEW.organization_id::text,true);PERFORM set_config('ue.hs.incident',NEW.incident_id::text,true);
 SELECT organization_id,is_anonymous,created_by,created_at,xmin INTO report FROM public.workplace_incidents WHERE id=NEW.incident_id;
 IF NOT FOUND OR report.organization_id IS DISTINCT FROM NEW.organization_id OR report.is_anonymous IS DISTINCT FROM false
   OR report.created_by IS DISTINCT FROM actor OR NOT public.ue_case_domain_row_current(report.xmin)
   OR report.created_at<transaction_timestamp() THEN RAISE EXCEPTION 'NEW_ATTRIBUTED_HS_INTAKE_REQUIRED: historical or anonymous reports cannot be linked' USING ERRCODE='42501'; END IF;
 NEW.bound_at:=clock_timestamp();${restore} RETURN NEW;
EXCEPTION WHEN OTHERS THEN ${restore} RAISE;
END;
`
const mutable=['incident_type','severity','incident_date','location_description','description','department_name','what_happened','task_being_performed','equipment_involved','materials_involved','witnesses_present','witness_names','witness_statements','injured_person_name','body_part_affected','injury_nature','treatment_provided','root_cause_analysis','corrective_actions_summary','immediate_actions_taken','status','closed_date','investigation_completed_date','updated_at','updated_by']
export const HS_INCIDENT_GUARD_BODY=`
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'HS_REPORT_RETAINED: archive through governed handling' USING ERRCODE='42501'; END IF;
 IF actor IS NULL OR user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]) IS NOT TRUE THEN RAISE EXCEPTION 'LIVE_HS_ACTOR_REQUIRED' USING ERRCODE='42501'; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.status IS DISTINCT FROM 'reported' OR NEW.closed_date IS NOT NULL OR NEW.claim_id IS NOT NULL
    OR NEW.investigator_id IS NOT NULL OR NEW.investigation_completed_date IS NOT NULL OR NEW.reported_by_id IS NOT NULL OR NEW.injured_person_id IS NOT NULL
    OR (NEW.is_anonymous IS TRUE AND (NEW.created_by IS DISTINCT FROM 'anonymous' OR NEW.reported_by_id IS NOT NULL OR NEW.reported_by_name IS NOT NULL))
    OR (NEW.is_anonymous IS DISTINCT FROM true AND NEW.created_by IS DISTINCT FROM actor)
    THEN RAISE EXCEPTION 'HS_INTAKE_PROVENANCE_REQUIRED' USING ERRCODE='42501'; END IF;
  IF NEW.incident_number IS DISTINCT FROM public.ue_hs_next_incident_number(NEW.organization_id) THEN RAISE EXCEPTION 'SERVER_HS_INCIDENT_NUMBER_REQUIRED' USING ERRCODE='42501'; END IF;
  NEW.is_anonymous:=COALESCE(NEW.is_anonymous,false);NEW.updated_by:=CASE WHEN NEW.is_anonymous THEN NULL ELSE actor END;
  NEW.created_at:=clock_timestamp();NEW.reported_date:=NEW.created_at;NEW.updated_at:=NEW.created_at;
  RETURN NEW;
 END IF;
 IF (to_jsonb(NEW)-ARRAY[${mutable.map(literal).join(',')}]) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY[${mutable.map(literal).join(',')}])
   THEN RAISE EXCEPTION 'HS_IDENTITY_AND_PROVENANCE_IMMUTABLE' USING ERRCODE='42501'; END IF;
 IF OLD.status='archived' OR NOT public.ue_hs_incident_authorized(NEW.organization_id,NEW.id,'case:write_notes') THEN RAISE EXCEPTION 'RESTRICTED_CASE_HANDLING_REQUIRED' USING ERRCODE='42501'; END IF;
 IF NEW.status IS DISTINCT FROM OLD.status THEN
  IF NOT public.ue_hs_incident_authorized(NEW.organization_id,NEW.id,'case:transition')
    OR NOT ((OLD.status IN('reported','investigating') AND NEW.status='closed') OR NEW.status='archived') THEN RAISE EXCEPTION 'HS_TRANSITION_AUTHORITY_REQUIRED' USING ERRCODE='42501'; END IF;
  IF NEW.status='closed' THEN NEW.closed_date:=clock_timestamp();NEW.investigation_completed_date:=COALESCE(OLD.investigation_completed_date,NEW.closed_date); END IF;
 ELSIF NEW.closed_date IS DISTINCT FROM OLD.closed_date OR NEW.investigation_completed_date IS DISTINCT FROM OLD.investigation_completed_date THEN RAISE EXCEPTION 'HS_CLOSURE_CLOCK_IMMUTABLE' USING ERRCODE='42501'; END IF;
 NEW.updated_at:=clock_timestamp();NEW.updated_by:=actor;RETURN NEW;
END;
`
export const HS_INCIDENT_AUDIT_BODY=`
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');expected_action text;
 prior_org text:=current_setting('ue.hs.org',true);prior_incident text:=current_setting('ue.hs.incident',true);
BEGIN
 IF actor IS NULL OR user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]) IS NOT TRUE THEN RAISE EXCEPTION 'LIVE_HS_AUDIT_ACTOR_REQUIRED' USING ERRCODE='42501';END IF;
 IF (TG_OP='INSERT' AND NEW.is_anonymous IS DISTINCT FROM true AND NEW.created_by IS DISTINCT FROM actor)
  OR (TG_OP='UPDATE' AND NEW.updated_by IS DISTINCT FROM actor) THEN RAISE EXCEPTION 'HS_AUDIT_ACTOR_BOUNDARY_REQUIRED' USING ERRCODE='42501';END IF;
 expected_action:=CASE WHEN TG_OP='INSERT' THEN 'health_safety.incident.submitted' WHEN NEW.status IS DISTINCT FROM OLD.status THEN 'health_safety.incident.'||NEW.status ELSE 'health_safety.incident.corrected' END;
 PERFORM set_config('ue.hs.org',NEW.organization_id::text,true);PERFORM set_config('ue.hs.incident',NEW.id::text,true);
 IF NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=NEW.organization_id AND a.resource_type='workplace_incidents' AND a.resource_id=NEW.id::text
   AND a.action=expected_action AND public.ue_case_domain_row_current(a.xmin) AND isfinite(a.created_at) AND a.created_at>=NEW.updated_at AND a.created_at<=clock_timestamp()
   AND a.content_hash IS NOT NULL AND a.details->>'outcome' IS DISTINCT FROM 'failure'
   AND (CASE WHEN TG_OP='INSERT' AND NEW.is_anonymous THEN a.user_id IS NULL
      AND a.details='{"reportingMode":"anonymous","caseBound":false}'::jsonb
     ELSE a.user_id=actor END)
   AND (TG_OP<>'INSERT' OR (a.details->>'reportingMode'=CASE WHEN NEW.is_anonymous THEN 'anonymous' ELSE 'attributed' END
    AND a.details->'caseBound'=to_jsonb(EXISTS(SELECT FROM public.ue_health_safety_incident_bindings b WHERE b.incident_id=NEW.id AND b.organization_id=NEW.organization_id))))) THEN
  RAISE EXCEPTION 'HS_ATOMIC_AUDIT_REQUIRED' USING ERRCODE='23514'; END IF;
 ${restore} RETURN NULL;
EXCEPTION WHEN OTHERS THEN ${restore} RAISE;
END;
`
export const HS_INCIDENT_AUDIT_IMMUTABLE_BODY=`
BEGIN
 IF OLD.resource_type='workplace_incidents' OR (TG_OP='UPDATE' AND NEW.resource_type='workplace_incidents')
  THEN RAISE EXCEPTION 'HS_INCIDENT_AUDIT_IMMUTABLE' USING ERRCODE='23000';END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
END;
`
export const HS_FUNCTIONS=[
 {name:'ue_hs_case_authorized',args:'row_org uuid, target_case_id uuid, requested_action text, requested_kind text',returns:'boolean',body:HS_CASE_AUTHORIZED_BODY,definer:true,callable:true},
 {name:'ue_hs_incident_authorized',args:'row_org uuid, target_incident_id uuid, requested_action text',returns:'boolean',body:HS_INCIDENT_AUTHORIZED_BODY,definer:true,callable:true},
 {name:'ue_hs_next_incident_number',args:'row_org uuid',returns:'text',body:HS_INCIDENT_NUMBER_BODY,definer:true,callable:true},
 {name:'ue_hs_guard_binding',args:'',returns:'trigger',body:HS_BINDING_GUARD_BODY,definer:true,callable:false},
 {name:'ue_hs_guard_incident',args:'',returns:'trigger',body:HS_INCIDENT_GUARD_BODY,definer:false,callable:false},
 {name:'ue_hs_check_incident_audit',args:'',returns:'trigger',body:HS_INCIDENT_AUDIT_BODY,definer:true,callable:false},
 {name:'ue_hs_incident_audit_immutable',args:'',returns:'trigger',body:HS_INCIDENT_AUDIT_IMMUTABLE_BODY,definer:false,callable:false},
] as const
export const HS_POLICIES=[
 {table:'workplace_incidents',name:'ue_hs_restricted_read',command:'SELECT',permissive:false,role:'union_eyes_runtime',using:"public.ue_hs_incident_authorized(organization_id,id,'case:read_third_party_restricted')",check:null},
 {table:'workplace_incidents',name:'ue_hs_restricted_update',command:'UPDATE',permissive:false,role:'union_eyes_runtime',using:"public.ue_hs_incident_authorized(organization_id,id,'case:write_notes')",check:"public.ue_hs_incident_authorized(organization_id,id,'case:write_notes')"},
 {table:'workplace_incidents',name:'ue_hs_no_hard_delete',command:'DELETE',permissive:false,role:'union_eyes_runtime',using:'false',check:null},
 {table:'workplace_incidents',name:'ue_hs_no_system',command:'ALL',permissive:false,role:'union_eyes_system',using:'false',check:'false'},
 {table:'workplace_incidents',name:'ue_hs_metadata_reader',command:'SELECT',permissive:true,role:owner,using:scope,check:null},
 {table:'ue_health_safety_incident_bindings',name:'ue_hs_binding_reader',command:'SELECT',permissive:true,role:owner,using:`${scope} AND incident_id::text=NULLIF(current_setting('ue.hs.incident',true),'')`,check:null},
 {table:'ue_health_safety_incident_bindings',name:'ue_hs_binding_read',command:'SELECT',permissive:true,role:'union_eyes_runtime',using:"public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:read_third_party_restricted',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END)",check:null},
 {table:'ue_health_safety_incident_bindings',name:'ue_hs_binding_insert',command:'INSERT',permissive:true,role:'union_eyes_runtime',using:null,check:"bound_by=NULLIF(current_setting('app.current_user_id',true),'') AND public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:write_notes',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END) AND public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:read_third_party_restricted',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END)"},
 {table:'ue_health_safety_incident_bindings',name:'ue_hs_binding_no_system',command:'ALL',permissive:false,role:'union_eyes_system',using:'false',check:'false'},
 {table:'audit_logs',name:'ue_hs_audit_reader',command:'SELECT',permissive:true,role:owner,using:`${scope} AND resource_type='workplace_incidents' AND resource_id=NULLIF(current_setting('ue.hs.incident',true),'')`,check:null},
] as const
const bindingRead=HS_POLICIES.find(policy=>policy.name==='ue_hs_binding_read')!,bindingInsert=HS_POLICIES.find(policy=>policy.name==='ue_hs_binding_insert')!
export const HS_EFFECTIVE_POLICIES=[...HS_POLICIES,{...bindingRead,name:'ue_hs_binding_read_authority',permissive:false},{...bindingInsert,name:'ue_hs_binding_intake_authority',permissive:false}]
const HS_HELPER_PROFILE_SQL=()=>`DO $hs_helper_profiles$
DECLARE expected jsonb:=${literal(JSON.stringify(HS_HELPER_PREIMAGES))}::jsonb; item jsonb; f record; actual jsonb; observed_acl jsonb;
BEGIN
 FOR item IN SELECT value FROM jsonb_array_elements(expected) LOOP
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN
   RAISE EXCEPTION 'H&S canonical helper overload source differs: %',item->>'signature'; END IF;
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND THEN RAISE EXCEPTION 'H&S canonical helper absent: %',item->>'signature'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb)
    INTO observed_acl FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  actual:=jsonb_build_object('schema',item->>'schema','name',f.proname,'signature',item->>'signature','owner',pg_get_userbyid(f.proowner),
   'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,
   'strict',f.proisstrict,'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
   'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),
   'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(x,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) x)),
   'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig));
  IF actual IS DISTINCT FROM item-'executeAcl' OR jsonb_array_length(observed_acl)<>jsonb_array_length(item->'executeAcl')
     OR NOT(observed_acl @> (item->'executeAcl') AND (item->'executeAcl') @> observed_acl) THEN
   RAISE EXCEPTION 'H&S canonical helper exact body/metadata/ACL source differs: %',item->>'signature'; END IF;
  IF f.prokind<>'f' OR f.proparallel<>'u' OR f.procost<>100 OR f.prorows<>(CASE WHEN f.proretset THEN 1000 ELSE 0 END) OR f.provariadic<>0 OR f.prosupport<>0 THEN RAISE EXCEPTION 'H&S exact source execution header differs: %',item->>'signature';END IF;
 END LOOP;
END $hs_helper_profiles$;`
export function compileHealthSafetyIncidentAuthoritySql():string{
 const handoff=preservingSchemaCreateHandoff(owner,'ue.hs.install_topology')
 return `DO $hs_prerequisites$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='${owner}' AND NOT(rolsuper OR rolbypassrls OR rolcanlogin OR rolinherit OR rolcreatedb OR rolcreaterole))
   OR NOT has_schema_privilege('${owner}','public','USAGE') OR has_schema_privilege('${owner}','public','CREATE') THEN RAISE EXCEPTION 'Bounded canonical H&S reader required'; END IF;
 IF to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL OR to_regprocedure('public.ue_case_domain_row_current(xid)') IS NULL THEN RAISE EXCEPTION 'Canonical H&S case authority prerequisites absent'; END IF;
 IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN(${HS_FUNCTIONS.map(fn=>literal(fn.name)).join(',')})) THEN RAISE EXCEPTION 'Partial H&S authority programme requires reconciliation'; END IF;
 END $hs_prerequisites$;
 ${HS_HELPER_PROFILE_SQL()}
 ${handoff.prepare}
 GRANT SELECT(id,organization_id,incident_number,is_anonymous,created_by,created_at,xmin) ON public.workplace_incidents TO ${owner};
 GRANT SELECT(organization_id,incident_id,claim_id,grievance_id,bound_by,bound_at) ON public.ue_health_safety_incident_bindings TO ${owner};
 GRANT SELECT(organization_id,user_id,action,resource_type,resource_id,details,created_at,content_hash,xmin) ON public.audit_logs TO ${owner};
 ${HS_FUNCTIONS.map(fn=>`CREATE FUNCTION public.${fn.name}(${fn.args}) RETURNS ${fn.returns} LANGUAGE plpgsql VOLATILE SECURITY ${fn.definer?'DEFINER':'INVOKER'} SET search_path=pg_catalog AS $hs_body$${fn.body}$hs_body$;
 ALTER FUNCTION public.${fn.name}(${fn.args}) OWNER TO ${fn.definer?owner:'ue_v2_owner'};
 REVOKE ALL ON FUNCTION public.${fn.name}(${fn.args}) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 ${fn.definer?`GRANT EXECUTE ON FUNCTION public.${fn.name}(${fn.args}) TO ue_v2_owner;`:''}
 ${fn.callable?`GRANT EXECUTE ON FUNCTION public.${fn.name}(${fn.args}) TO union_eyes_runtime;`:''}`).join('\n')}
 ${handoff.restore}
 ${HS_EFFECTIVE_POLICIES.map(p=>`CREATE POLICY ${p.name} ON public.${p.table} AS ${p.permissive?'PERMISSIVE':'RESTRICTIVE'} FOR ${p.command} TO ${p.role}${p.using?` USING (${p.using})`:''}${p.check?` WITH CHECK (${p.check})`:''};`).join('\n')}
 CREATE TRIGGER ue_hs_binding_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ue_health_safety_incident_bindings FOR EACH ROW EXECUTE FUNCTION public.ue_hs_guard_binding();
 CREATE TRIGGER ue_hs_incident_guard BEFORE INSERT OR UPDATE OR DELETE ON public.workplace_incidents FOR EACH ROW EXECUTE FUNCTION public.ue_hs_guard_incident();
 CREATE CONSTRAINT TRIGGER ue_hs_incident_audit AFTER INSERT OR UPDATE ON public.workplace_incidents DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_hs_check_incident_audit();
 CREATE TRIGGER ue_hs_incident_audit_immutable BEFORE UPDATE OR DELETE ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.ue_hs_incident_audit_immutable();
 ${currentFunctionProfileSql([...HS_CURRENT_FUNCTIONS,...HS_HELPER_PREIMAGES] as CurrentFunctionDescriptor[],'hs_final_profiles')}`
}

export const HS_CURRENT_FUNCTIONS=HS_FUNCTIONS.map(fn=>{
 const args=fn.args?fn.args.split(',').map(arg=>arg.trim().split(/\s+/)):[]
 const role=fn.definer?owner:'ue_v2_owner'
 return {schema:'public',name:fn.name,signature:`public.${fn.name}(${args.map(arg=>arg[1]).join(',')})`,owner:role,
  bodyDigest:createHash('sha256').update(fn.body).digest('hex'),language:'plpgsql',volatility:'v',definer:fn.definer,strict:false,leakproof:false,returns:fn.returns,returnsSet:false,
  argumentNames:args.length?args.map(arg=>arg[0]):null,argumentModes:null,allArgumentTypes:args.map(arg=>arg[1]),defaultCount:0,defaults:null,config:['search_path=pg_catalog'],
  executeAcl:[{role,grantable:false},...(fn.definer?[{role:'ue_v2_owner',grantable:false}]:[]),...(fn.callable?[{role:'union_eyes_runtime',grantable:false}]:[])]}
})
let currentPromise:Promise<CurrentFunctionDescriptor[]>|undefined
const executionDefaults=(fn:CurrentFunctionDescriptor)=>({signature:fn.signature,functionKind:'f',parallel:'u',cost:100,rows:fn.returnsSet?1000:0,variadic:null,support:null})
export async function healthSafetyExecutionAttributes(){
 const source=await projectFunctionExecutionAttributes([compileAuthBootstrapSql({rolesPreprovisioned:true}),compileAuthorityMembershipReaderSql(),compileCaseDomainSupportSql(),compileExternalReadRolePreparationSql({rolesPreprovisioned:true}),compileHealthSafetyIncidentAuthoritySql()])
 return [...HS_CURRENT_FUNCTIONS,...HS_HELPER_PREIMAGES].map(fn=>{const actual=source.find(item=>item.signature===fn.signature);if(!actual||!isDeepStrictEqual(actual,executionDefaults(fn as CurrentFunctionDescriptor)))throw Error('H&S current source execution header differs: '+fn.signature);return actual})
}
export function healthSafetyCurrentFunctions(){return currentPromise??=(async()=>{
 const actual=(await projectCurrentCompilerSecurity([compileAuthBootstrapSql({rolesPreprovisioned:true}),compileAuthorityMembershipReaderSql(),compileCaseDomainSupportSql(),compileExternalReadRolePreparationSql({rolesPreprovisioned:true})])).functions
 const normal=(fn:CurrentFunctionDescriptor)=>({...fn,executeAcl:[...fn.executeAcl].sort((a,b)=>a.role.localeCompare(b.role))})
 for(const helper of HS_HELPER_PREIMAGES){const matches=actual.filter(fn=>fn.schema===helper.schema&&fn.name===helper.name);if(matches.length!==1||!isDeepStrictEqual(normal(matches[0]),normal(helper)))throw new Error('H&S exact canonical helper source preimage differs: '+helper.signature)}
 const own=(await projectCurrentCompilerSecurity([compileHealthSafetyIncidentAuthoritySql()])).functions
 if(own.length!==HS_CURRENT_FUNCTIONS.length)throw Error('H&S exact current own source function census differs')
 for(const expected of HS_CURRENT_FUNCTIONS){const matches=own.filter(fn=>fn.signature===expected.signature);if(matches.length!==1||!isDeepStrictEqual(normal(matches[0]),normal(expected as CurrentFunctionDescriptor)))throw Error('H&S current own source function descriptor differs: '+expected.signature)}
 await healthSafetyExecutionAttributes()
 return [...HS_CURRENT_FUNCTIONS,...HS_HELPER_PREIMAGES] as CurrentFunctionDescriptor[]
})()}
/** One read-only source/capability inventory; every overload and private grant/policy/trigger remains visible. */
export const HS_AUTHORITY_CATALOG_QUERY=`SELECT n.nspname AS schema,p.proname AS name,
 n.nspname||'.'||p.proname||'('||array_to_string(ARRAY(SELECT format_type(a.type_oid,NULL) FROM unnest(p.proargtypes::oid[]) a(type_oid)),',')||')' AS signature,
 pg_get_userbyid(p.proowner) AS owner,p.prosrc AS body,l.lanname AS language,p.provolatile AS volatility,p.prosecdef AS definer,p.proisstrict AS strict,p.proleakproof AS leakproof,
 format_type(p.prorettype,NULL) AS returns,p.proretset AS "returnsSet",p.proargnames::text[] AS "argumentNames",p.proargmodes::text[] AS "argumentModes",
 ARRAY(SELECT format_type(a.type_oid,NULL) FROM unnest(COALESCE(p.proallargtypes,p.proargtypes::oid[])) a(type_oid)) AS "allArgumentTypes",
 p.prokind::text AS "functionKind",p.proparallel::text AS parallel,p.procost::float8 AS cost,p.prorows::float8 AS rows,
 CASE WHEN p.provariadic=0 THEN NULL ELSE format_type(p.provariadic,NULL) END AS variadic,CASE WHEN p.prosupport=0 THEN NULL ELSE p.prosupport::regproc::text END AS support,
 p.pronargdefaults AS "defaultCount",pg_get_expr(p.proargdefaults,0) AS defaults,p.proconfig::text[] AS config,
 (SELECT jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)) FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE a.privilege_type='EXECUTE') AS "executeAcl",
 reader.rolsuper,reader.rolbypassrls,reader.rolcanlogin,reader.rolinherit,reader.rolcreatedb,reader.rolcreaterole,
 has_schema_privilege(reader.oid,'public','USAGE') AS reader_public_usage,has_schema_privilege(reader.oid,'public','CREATE') AS reader_public_create,
 has_schema_privilege(reader.oid,'public','USAGE WITH GRANT OPTION') AS reader_public_grant_option,
 pg_has_role('union_eyes_runtime',reader.oid,'MEMBER') AS runtime_reader_member,pg_has_role('union_eyes_system',reader.oid,'MEMBER') AS system_reader_member,
 (SELECT jsonb_agg(jsonb_build_object('table',c.relname,'owner',pg_get_userbyid(c.relowner),'rls',c.relrowsecurity,'forceRls',c.relforcerowsecurity,
  'readerColumns',ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum<>0 AND NOT a.attisdropped AND has_column_privilege(reader.oid,c.oid,a.attnum,'SELECT') ORDER BY a.attname),
  'readerTablePrivileges',ARRAY(SELECT privilege FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) privilege WHERE has_table_privilege(reader.oid,c.oid,privilege)),
  'runtimePrivileges',ARRAY(SELECT privilege FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) privilege WHERE has_table_privilege('union_eyes_runtime',c.oid,privilege)),
  'systemAny',has_table_privilege('union_eyes_system',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege('union_eyes_system',c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
  FROM pg_class c WHERE c.oid IN(to_regclass('public.workplace_incidents'),to_regclass('public.ue_health_safety_incident_bindings'),to_regclass('public.audit_logs'))) AS protected_tables,
 (SELECT COALESCE(jsonb_agg(jsonb_build_object('schema',ns.nspname,'table',c.relname,'name',policy.polname,'command',policy.polcmd,'permissive',policy.polpermissive,
   'roles',ARRAY(SELECT CASE WHEN role_id=0 THEN 'PUBLIC'::text ELSE pg_get_userbyid(role_id)::text END FROM unnest(policy.polroles) role_id),
   'using',pg_get_expr(policy.polqual,policy.polrelid),'check',pg_get_expr(policy.polwithcheck,policy.polrelid),
   'functions',ARRAY(SELECT DISTINCT pn.nspname||'.'||fp.proname FROM pg_depend d JOIN pg_proc fp ON fp.oid=d.refobjid JOIN pg_namespace pn ON pn.oid=fp.pronamespace
     WHERE d.classid='pg_policy'::regclass AND d.objid=policy.oid AND d.refclassid='pg_proc'::regclass ORDER BY 1))),'[]'::jsonb)
   FROM pg_policy policy JOIN pg_class c ON c.oid=policy.polrelid JOIN pg_namespace ns ON ns.oid=c.relnamespace WHERE ns.nspname='public' AND c.relname IN('workplace_incidents','ue_health_safety_incident_bindings','audit_logs')) AS programme_policies,
 (SELECT jsonb_agg(jsonb_build_object('table',c.relname,'name',t.tgname,'functionSchema',pn.nspname,'function',fp.proname,'type',t.tgtype,'enabled',t.tgenabled,
  'deferrable',t.tgdeferrable,'deferred',t.tginitdeferred,'constraint',t.tgconstraint<>0,'internal',t.tgisinternal,'condition',pg_get_expr(t.tgqual,t.tgrelid),'columns',t.tgattr::text,
  'args',encode(t.tgargs,'hex'),'oldTable',t.tgoldtable,'newTable',t.tgnewtable)) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_proc fp ON fp.oid=t.tgfoid JOIN pg_namespace pn ON pn.oid=fp.pronamespace
  WHERE t.tgname IN('ue_hs_binding_guard','ue_hs_incident_guard','ue_hs_incident_audit') OR fp.proname IN(${HS_FUNCTIONS.map(fn=>literal(fn.name)).join(',')})) AS programme_triggers
 ,(SELECT jsonb_agg(jsonb_build_object('name',k.conname,'type',k.contype,'validated',k.convalidated,'deferrable',k.condeferrable,'deferred',k.condeferred,
   'columns',ARRAY(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY key(attnum,ord) JOIN pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=key.attnum ORDER BY key.ord),
   'targetSchema',pn.nspname,'targetTable',pc.relname,'targetColumns',ARRAY(SELECT a.attname::text FROM unnest(k.confkey) WITH ORDINALITY key(attnum,ord) JOIN pg_attribute a ON a.attrelid=k.confrelid AND a.attnum=key.attnum ORDER BY key.ord),
   'onUpdate',k.confupdtype,'onDelete',k.confdeltype,'match',k.confmatchtype,'expression',pg_get_expr(k.conbin,k.conrelid))) FROM pg_constraint k
   LEFT JOIN pg_class pc ON pc.oid=k.confrelid LEFT JOIN pg_namespace pn ON pn.oid=pc.relnamespace WHERE k.conrelid=to_regclass('public.ue_health_safety_incident_bindings') AND k.contype IN('p','f','c')) AS binding_constraints
 ,(${INSTALLER_OWNER_CONTEXT_QUERY}) AS owner_topology
 ,(SELECT jsonb_object_agg(a.attname,jsonb_build_object('type',format_type(a.atttypid,a.atttypmod),'required',a.attnotnull,'default',pg_get_expr(d.adbin,d.adrelid)))
   FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=to_regclass('public.ue_health_safety_incident_bindings') AND a.attnum>0 AND NOT a.attisdropped) AS binding_columns
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang CROSS JOIN pg_roles reader
 WHERE ((n.nspname='public' AND p.proname IN(${HS_FUNCTIONS.map(fn=>literal(fn.name)).join(',')})) OR ${HS_HELPER_PREIMAGES.map(fn=>`(n.nspname=${literal(fn.schema)} AND p.proname=${literal(fn.name)})`).join(' OR ')}) AND reader.rolname='${owner}' ORDER BY p.proname,p.oid`
export interface HealthSafetyPolicyContract{table:string;name:string;command:string;permissive:boolean;roles:readonly string[];using:string|null;check:string|null;functions?:readonly string[]}
export async function healthSafetyIncidentObjectViolations(rows:Record<string,unknown>[],expectedTopology?:InstallerOwnerContext,effectiveProgrammes?:readonly string[]):Promise<string[]>{
 const {currentFunctionViolations}=await import('../../lib/operations/catalog-admission-core.mjs')
 const violations=currentFunctionViolations(await healthSafetyCurrentFunctions(),rows),first=rows[0]
 if(!first)return [...violations,'H&S authority programme absent']
 if(['rolsuper','rolbypassrls','rolcanlogin','rolinherit','rolcreatedb','rolcreaterole','runtime_reader_member','system_reader_member'].some(key=>first[key]!==false)
   ||first.reader_public_usage!==true||first.reader_public_create!==false||first.reader_public_grant_option!==false)violations.push('H&S canonical reader role/schema differs')
 if(expectedTopology&&!isDeepStrictEqual(first.owner_topology,expectedTopology))violations.push('H&S declared complete installer owner/schema/expanded ACL context differs')
 for(const expected of await healthSafetyExecutionAttributes()){const actual=rows.find(row=>row.signature===expected.signature);if(!actual||Object.entries(expected).some(([key,value])=>!isDeepStrictEqual(actual[key],value)))violations.push(expected.signature+': exact source execution attributes differ')}
 const tables=first.protected_tables as Array<Record<string,unknown>>|undefined
 const columns={workplace_incidents:['created_at','created_by','id','incident_number','is_anonymous','organization_id','xmin'],ue_health_safety_incident_bindings:['bound_at','bound_by','claim_id','grievance_id','incident_id','organization_id'],audit_logs:['action','content_hash','created_at','details','organization_id','resource_id','resource_type','user_id','xmin']}
 // Historical standalone facets retain their minimum contract. Composed current
 // installations derive the exact shared-reader union from their real compilers.
 const effective=effectiveProgrammes?await projectCurrentCompilerSecurity(effectiveProgrammes):undefined
 for(const [name,minimumColumns] of Object.entries(columns)){
  const wanted=effective?effective.columnGrants.filter(grant=>grant.schema==='public'&&grant.table===name&&grant.role===owner&&grant.privilege==='SELECT'&&!grant.grantable).flatMap(grant=>grant.columns).sort():minimumColumns
  if(minimumColumns.some(column=>!wanted.includes(column)))violations.push(name+': effective source omits required H&S purpose columns')
  const actual=tables?.find(table=>table.table===name)
  if(name==='ue_health_safety_incident_bindings'&&(JSON.stringify(actual?.runtimePrivileges)!=='["SELECT","INSERT"]'||actual?.systemAny!==false))violations.push('H&S exact binding runtime/SYSTEM grants differ')
  if(!actual||actual.owner!=='ue_v2_owner'||actual.rls!==true||actual.forceRls!==true||JSON.stringify(actual.readerColumns)!==JSON.stringify(wanted)||JSON.stringify(actual.readerTablePrivileges)!=='[]')violations.push(`${name}: exact H&S owner/RLS/private metadata grants differ`)
 }
 const triggers=first.programme_triggers as Array<Record<string,unknown>>|undefined
 const expectedTriggers=[['ue_health_safety_incident_bindings','ue_hs_binding_guard','ue_hs_guard_binding',31,false],['workplace_incidents','ue_hs_incident_guard','ue_hs_guard_incident',31,false],['workplace_incidents','ue_hs_incident_audit','ue_hs_check_incident_audit',21,true],['audit_logs','ue_hs_incident_audit_immutable','ue_hs_incident_audit_immutable',27,false]] as const
 if(triggers?.length!==expectedTriggers.length)violations.push('H&S complete trigger set differs')
 for(const [table,name,fn,type,deferred] of expectedTriggers){const actual=triggers?.find(trigger=>trigger.table===table&&trigger.name===name)
  if(!actual||actual.functionSchema!=='public'||actual.function!==fn||actual.type!==type||actual.enabled!=='O'||actual.deferrable!==deferred||actual.deferred!==deferred||actual.constraint!==deferred||actual.internal!==false||actual.condition!==null||actual.columns!==''||actual.args!==''||actual.oldTable!==null||actual.newTable!==null)violations.push(`${name}: exact H&S trigger contract differs`)
 }
 const constraints=first.binding_constraints as Array<Record<string,unknown>>|undefined
 if(constraints?.length!==6||constraints.some(c=>c.validated!==true||c.deferrable!==false||c.deferred!==false))violations.push('H&S exact retained binding constraints differ')
 for(const [column,parent,parentColumn] of [['incident_id','workplace_incidents','id'],['organization_id','organizations','id'],['claim_id','claims','claim_id'],['grievance_id','grievances','id']]){
  const actual=constraints?.find(c=>c.name===`ue_health_safety_incident_bindings_${column}_fkey`)
  if(!actual||actual.type!=='f'||actual.targetSchema!=='public'||actual.targetTable!==parent||JSON.stringify(actual.columns)!==JSON.stringify([column])||JSON.stringify(actual.targetColumns)!==JSON.stringify([parentColumn])||actual.onUpdate!=='a'||actual.onDelete!=='a'||actual.match!=='s')violations.push(`${column}: exact typed H&S binding parent differs`)
 }
 const key=constraints?.find(c=>c.name==='ue_health_safety_incident_bindings_pkey'),check=constraints?.find(c=>c.name==='ue_hs_binding_exactly_one_case')
 if(key?.type!=='p'||JSON.stringify(key.columns)!=='["incident_id"]'||check?.type!=='c'||check.expression!=='(num_nonnulls(claim_id, grievance_id) = 1)')violations.push('H&S single typed binding key/check differs')
 const bindingColumns=first.binding_columns as Record<string,Record<string,unknown>>|undefined
 if(!bindingColumns||Object.keys(bindingColumns).length!==6)violations.push('H&S exact binding column set differs')
 for(const [name,type,required,defaultValue] of [['incident_id','uuid',true,null],['organization_id','uuid',true,null],['claim_id','uuid',false,null],['grievance_id','uuid',false,null],['bound_by','text',true,null],['bound_at','timestamp with time zone',true,'clock_timestamp()']] as const){
  const actual=bindingColumns?.[name]
  if(!actual||actual.type!==type||actual.required!==required||actual.default!==defaultValue)violations.push(`${name}: exact H&S binding column type/nullability/default differs`)
 }
 return violations
}


export const HS_POLICY_TABLES=['public.workplace_incidents','public.ue_health_safety_incident_bindings','public.audit_logs'] as const
/** Full admission requires the same independent whole-source policy and declared topology contracts as every companion. */
export async function healthSafetyIncidentAuthorityViolations(rows:Record<string,unknown>[],expectedPolicies?:readonly CurrentPolicyDescriptor[],expectedTopology?:InstallerOwnerContext,effectiveProgrammes?:readonly string[]){
 const violations=await healthSafetyIncidentObjectViolations(rows,expectedTopology,effectiveProgrammes)
 if(!expectedPolicies)return [...violations,'Complete independently source-bound H&S policy context required']
 if(!expectedTopology)return [...violations,'Complete declared H&S installer owner topology required']
 const actual=rows[0]?.programme_policies as CurrentPolicyDescriptor[]|undefined
 if(!actual)return [...violations,'Complete H&S policy catalogue absent']
 return [...violations,...completePolicySourceViolations(expectedPolicies,actual,HS_POLICY_TABLES)]
}
