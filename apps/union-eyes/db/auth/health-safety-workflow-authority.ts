/** Operational metadata and source-reviewed committee filters; no new clinical entitlement. */
import {createHash} from 'node:crypto'
import type {CurrentFunctionDescriptor} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import {currentFunctionProfileSql} from './current-function-profile'
import {CASE_AUTHORITY_READER_ROLE} from './case-authority-reader-schema'
import {preservingSchemaCreateHandoff} from './installer-owner-context'
const owner=CASE_AUTHORITY_READER_ROLE
export const HS_WORKFLOW_POLICY_TABLES=['public.workplace_incidents','public.ue_health_safety_incident_bindings','public.audit_logs','public.joint_hs_committees','public.ue_hs_committee_case_contexts','public.ue_hs_intake_followups'] as const
const literal=(value:string)=>`'${value.replaceAll("'","''")}'`
const casePower=(org:string,id:string,kind:string)=>`public.ue_hs_case_authorized(${org},${id},'case:read_third_party_restricted',${kind}) AND public.ue_hs_case_authorized(${org},${id},'case:write_notes',${kind})`
const rowCase=(alias='')=>{const p=alias?alias+'.':'';return casePower(p+'organization_id',`COALESCE(${p}claim_id,${p}grievance_id)`,`CASE WHEN ${p}claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END`)}
const oldScope=`prior_org text:=current_setting('ue.hs.org',true);prior_incident text:=current_setting('ue.hs.incident',true);`
const setIncident=(org:string,id:string)=>`PERFORM set_config('ue.hs.org',${org}::text,true);PERFORM set_config('ue.hs.incident',${id}::text,true);`
const restoreIncident=`PERFORM set_config('ue.hs.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hs.incident',COALESCE(prior_incident,''),true);`
const administrator=(org:string)=>`((${org}<>'00000000-0000-0000-0000-000000000000'::uuid AND user_management.auth_business_org_authorized(${org},ARRAY['admin','president'])) OR (${org}='00000000-0000-0000-0000-000000000000'::uuid AND user_management.auth_business_org_authorized(${org},ARRAY['executive'])))`

export const HS_METADATA_ADMIN_BODY=`
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');
BEGIN
 IF actor IS NULL OR user_management.auth_business_org_authorized(row_org,NULL::text[]) IS NOT TRUE THEN RETURN false;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||actor,0));
 RETURN ${administrator('row_org')} IS TRUE;
END;
`
export const HS_COMMITTEE_CURRENT_BODY=`
DECLARE allowed boolean;prior_org text:=current_setting('ue.hscommittee.org',true);prior_id text:=current_setting('ue.hscommittee.id',true);
BEGIN
 IF (${casePower('row_org','target_case','requested_kind')}) IS NOT TRUE THEN RETURN false;END IF;
 PERFORM set_config('ue.hscommittee.org',row_org::text,true);PERFORM set_config('ue.hscommittee.id',target_committee::text,true);
 SELECT EXISTS(SELECT FROM public.joint_hs_committees WHERE organization_id=row_org AND id=target_committee AND is_active IS TRUE) INTO allowed;
 PERFORM set_config('ue.hscommittee.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hscommittee.id',COALESCE(prior_id,''),true);RETURN allowed;
EXCEPTION WHEN OTHERS THEN PERFORM set_config('ue.hscommittee.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hscommittee.id',COALESCE(prior_id,''),true);RAISE;
END;
`
export const HS_COMMITTEE_OPTIONS_BODY=`
DECLARE answer jsonb;prior_org text:=current_setting('ue.hscommittee.org',true);prior_id text:=current_setting('ue.hscommittee.id',true);
BEGIN
 IF (${casePower('row_org','target_case','requested_kind')}) IS NOT TRUE THEN RETURN '[]'::jsonb;END IF;
 PERFORM set_config('ue.hscommittee.org',row_org::text,true);PERFORM set_config('ue.hscommittee.id','',true);
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'name',committee_name,'workplace',workplace_name) ORDER BY committee_name,id),'[]'::jsonb) INTO answer
 FROM (SELECT id,committee_name,workplace_name FROM public.joint_hs_committees WHERE organization_id=row_org AND is_active IS TRUE ORDER BY committee_name,id LIMIT 50) committee;
 PERFORM set_config('ue.hscommittee.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hscommittee.id',COALESCE(prior_id,''),true);RETURN answer;
EXCEPTION WHEN OTHERS THEN PERFORM set_config('ue.hscommittee.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hscommittee.id',COALESCE(prior_id,''),true);RAISE;
END;
`
export const HS_CONTEXT_WRITE_BODY=`
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');kind text;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'HS_CONTEXT_RETAINED' USING ERRCODE='42501';END IF;
 kind:=CASE WHEN NEW.claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END;
 IF actor IS NULL OR num_nonnulls(NEW.claim_id,NEW.grievance_id)<>1 OR (${rowCase('NEW')}) IS NOT TRUE THEN RAISE EXCEPTION 'CURRENT_RESTRICTED_CASE_HANDLING_REQUIRED' USING ERRCODE='42501';END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.status IS DISTINCT FROM 'proposed' OR NEW.proposed_by IS DISTINCT FROM actor OR NEW.version IS DISTINCT FROM 1
   OR NEW.reviewed_by IS NOT NULL OR NEW.reviewed_at IS NOT NULL OR NEW.revoked_by IS NOT NULL OR NEW.revoked_at IS NOT NULL
   OR public.ue_hs_committee_current(NEW.organization_id,NEW.committee_id,COALESCE(NEW.claim_id,NEW.grievance_id),kind) IS NOT TRUE
   THEN RAISE EXCEPTION 'NEW_SOURCE_BACKED_COMMITTEE_CONTEXT_REQUIRED' USING ERRCODE='42501';END IF;
  NEW.proposed_at:=clock_timestamp();NEW.updated_at:=NEW.proposed_at;RETURN NEW;
 END IF;
 IF (to_jsonb(NEW)-ARRAY['status','reviewed_by','reviewed_at','revoked_by','revoked_at','version','updated_at']) IS DISTINCT FROM
    (to_jsonb(OLD)-ARRAY['status','reviewed_by','reviewed_at','revoked_by','revoked_at','version','updated_at']) OR NEW.version IS DISTINCT FROM OLD.version
   THEN RAISE EXCEPTION 'HS_CONTEXT_SOURCE_AND_IDENTITY_IMMUTABLE' USING ERRCODE='42501';END IF;
 IF OLD.status='proposed' AND NEW.status='reviewed' THEN
  IF public.ue_hs_committee_current(NEW.organization_id,NEW.committee_id,COALESCE(NEW.claim_id,NEW.grievance_id),kind) IS NOT TRUE
   OR NEW.reviewed_by IS DISTINCT FROM actor OR NEW.revoked_by IS NOT NULL OR NEW.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'CURRENT_COMMITTEE_SOURCE_REVIEW_REQUIRED' USING ERRCODE='42501';END IF;
  NEW.reviewed_at:=clock_timestamp();
 ELSIF OLD.status IN('proposed','reviewed') AND NEW.status='revoked' THEN
  IF NEW.revoked_by IS DISTINCT FROM actor OR NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at THEN RAISE EXCEPTION 'HS_CONTEXT_REVOCATION_PROVENANCE_REQUIRED' USING ERRCODE='42501';END IF;
  NEW.revoked_at:=clock_timestamp();
 ELSE RAISE EXCEPTION 'HS_CONTEXT_TRANSITION_UNAVAILABLE' USING ERRCODE='42501';END IF;
 NEW.version:=OLD.version+1;NEW.updated_at:=clock_timestamp();RETURN NEW;
END;
`
export const HS_FOLLOWUP_WRITE_BODY=`
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');report record;${oldScope}
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'HS_FOLLOWUP_RETAINED' USING ERRCODE='42501';END IF;
 IF actor IS NULL OR user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]) IS NOT TRUE THEN RAISE EXCEPTION 'LIVE_HS_ACTOR_REQUIRED' USING ERRCODE='42501';END IF;
 IF TG_OP='INSERT' THEN
  ${setIncident('NEW.organization_id','NEW.incident_id')}
  SELECT organization_id,incident_number,created_by,is_anonymous,created_at,xmin INTO report FROM public.workplace_incidents WHERE id=NEW.incident_id;
  IF NOT FOUND OR report.organization_id IS DISTINCT FROM NEW.organization_id OR report.incident_number IS DISTINCT FROM NEW.incident_number
   OR NOT public.ue_case_domain_row_current(report.xmin) OR report.created_at<transaction_timestamp()
   OR (report.is_anonymous IS NOT TRUE AND report.created_by IS DISTINCT FROM actor)
   OR NEW.authority_state IS DISTINCT FROM 'authority_pending' OR NEW.protocol_version IS DISTINCT FROM 1 OR NEW.version IS DISTINCT FROM 1
   OR NEW.owner_user_id IS NOT NULL OR NEW.claimed_at IS NOT NULL OR NEW.acknowledged_by IS NOT NULL OR NEW.acknowledged_at IS NOT NULL
   THEN RAISE EXCEPTION 'NEW_UNBOUND_HS_FOLLOWUP_REQUIRED' USING ERRCODE='42501';END IF;
  ${restoreIncident} NEW.created_at:=clock_timestamp();NEW.updated_at:=NEW.created_at;RETURN NEW;
 END IF;
 IF public.ue_hs_metadata_administrator(NEW.organization_id) IS NOT TRUE THEN RAISE EXCEPTION 'CURRENT_OPERATIONAL_ADMINISTRATOR_REQUIRED' USING ERRCODE='42501';END IF;
 IF (to_jsonb(NEW)-ARRAY['owner_user_id','claimed_at','acknowledged_by','acknowledged_at','version','updated_at']) IS DISTINCT FROM
    (to_jsonb(OLD)-ARRAY['owner_user_id','claimed_at','acknowledged_by','acknowledged_at','version','updated_at']) OR NEW.version IS DISTINCT FROM OLD.version
  THEN RAISE EXCEPTION 'HS_FOLLOWUP_RECEIPT_AND_AUTHORITY_STATE_IMMUTABLE' USING ERRCODE='42501';END IF;
 IF NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id THEN
  IF NEW.owner_user_id IS DISTINCT FROM actor THEN RAISE EXCEPTION 'HS_FOLLOWUP_OWNER_MUST_BE_CURRENT_ACTOR' USING ERRCODE='42501';END IF;
  NEW.claimed_at:=clock_timestamp();NEW.acknowledged_by:=NULL;NEW.acknowledged_at:=NULL;
 ELSIF NEW.owner_user_id=actor AND OLD.acknowledged_by IS NULL AND NEW.acknowledged_by=actor THEN
  IF NEW.claimed_at IS DISTINCT FROM OLD.claimed_at THEN RAISE EXCEPTION 'HS_FOLLOWUP_CLAIM_CLOCK_IMMUTABLE' USING ERRCODE='42501';END IF;
  NEW.acknowledged_at:=clock_timestamp();
 ELSE RAISE EXCEPTION 'HS_FOLLOWUP_TRANSITION_UNAVAILABLE' USING ERRCODE='42501';END IF;
 NEW.version:=OLD.version+1;NEW.updated_at:=clock_timestamp();RETURN NEW;
EXCEPTION WHEN OTHERS THEN ${restoreIncident} RAISE;
END;
`
export const HS_INTAKE_COMPLETION_BODY=`
DECLARE bound boolean;queued boolean;${oldScope}prior_queue_org text:=current_setting('ue.hsworkflow.org',true);prior_queue_incident text:=current_setting('ue.hsworkflow.incident',true);
BEGIN
 ${setIncident('NEW.organization_id','NEW.id')}
 PERFORM set_config('ue.hsworkflow.org',NEW.organization_id::text,true);PERFORM set_config('ue.hsworkflow.incident',NEW.id::text,true);
 SELECT EXISTS(SELECT FROM public.ue_health_safety_incident_bindings WHERE organization_id=NEW.organization_id AND incident_id=NEW.id) INTO bound;
 SELECT EXISTS(SELECT FROM public.ue_hs_intake_followups WHERE organization_id=NEW.organization_id AND incident_id=NEW.id AND public.ue_case_domain_row_current(xmin)) INTO queued;
 IF bound=queued THEN RAISE EXCEPTION 'HS_EXACTLY_ONE_HANDLING_OR_FOLLOWUP_REQUIRED' USING ERRCODE='23514';END IF;
 ${restoreIncident} PERFORM set_config('ue.hsworkflow.org',COALESCE(prior_queue_org,''),true);PERFORM set_config('ue.hsworkflow.incident',COALESCE(prior_queue_incident,''),true);RETURN NULL;
EXCEPTION WHEN OTHERS THEN ${restoreIncident} PERFORM set_config('ue.hsworkflow.org',COALESCE(prior_queue_org,''),true);PERFORM set_config('ue.hsworkflow.incident',COALESCE(prior_queue_incident,''),true);RAISE;
END;
`
export const HS_WORKFLOW_AUDIT_BODY=`
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');expected_action text;anonymous boolean:=false;${oldScope}
BEGIN
 IF actor IS NULL OR user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]) IS NOT TRUE THEN RAISE EXCEPTION 'LIVE_HS_AUDIT_ACTOR_REQUIRED' USING ERRCODE='42501';END IF;
 IF TG_TABLE_NAME='ue_hs_committee_case_contexts' THEN
  IF (${rowCase('NEW')}) IS NOT TRUE THEN RAISE EXCEPTION 'CURRENT_RESTRICTED_CASE_HANDLING_REQUIRED' USING ERRCODE='42501';END IF;
  expected_action:='health_safety.committee_context.'||NEW.status;
  IF (TG_OP='INSERT' AND NEW.proposed_by IS DISTINCT FROM actor) OR (TG_OP='UPDATE' AND NEW.status='reviewed' AND NEW.reviewed_by IS DISTINCT FROM actor)
   OR (TG_OP='UPDATE' AND NEW.status='revoked' AND NEW.revoked_by IS DISTINCT FROM actor) THEN RAISE EXCEPTION 'HS_CONTEXT_AUDIT_ACTOR_REQUIRED' USING ERRCODE='42501';END IF;
 ELSE
  IF TG_OP='INSERT' THEN
   ${setIncident('NEW.organization_id','NEW.incident_id')}
   SELECT is_anonymous INTO anonymous FROM public.workplace_incidents WHERE organization_id=NEW.organization_id AND id=NEW.incident_id;
   expected_action:='health_safety.followup.opened';
  ELSE
   IF public.ue_hs_metadata_administrator(NEW.organization_id) IS NOT TRUE OR NEW.owner_user_id IS DISTINCT FROM actor THEN RAISE EXCEPTION 'CURRENT_OPERATIONAL_OWNER_REQUIRED' USING ERRCODE='42501';END IF;
   expected_action:=CASE WHEN NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id THEN 'health_safety.followup.ownership_taken' ELSE 'health_safety.followup.acknowledged' END;
  END IF;
 END IF;
 PERFORM set_config('ue.hsworkflow.audit_org',NEW.organization_id::text,true);PERFORM set_config('ue.hsworkflow.audit_id',NEW.id::text,true);PERFORM set_config('ue.hsworkflow.audit_type',TG_TABLE_NAME,true);
 IF NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=NEW.organization_id AND a.resource_type=TG_TABLE_NAME AND a.resource_id=NEW.id::text AND a.action=expected_action
  AND a.details->>'version'=NEW.version::text AND a.details->>'outcome' IS DISTINCT FROM 'failure' AND a.content_hash IS NOT NULL
  AND public.ue_case_domain_row_current(a.xmin) AND isfinite(a.created_at) AND a.created_at>=NEW.updated_at AND a.created_at<=clock_timestamp()
  AND (CASE WHEN anonymous THEN a.user_id IS NULL AND a.details=jsonb_build_object('version',1,'authorityState','authority_pending') ELSE a.user_id=actor END))
  THEN RAISE EXCEPTION 'HS_WORKFLOW_ATOMIC_AUDIT_REQUIRED' USING ERRCODE='23514';END IF;
 ${restoreIncident} PERFORM set_config('ue.hsworkflow.audit_org','',true);PERFORM set_config('ue.hsworkflow.audit_id','',true);PERFORM set_config('ue.hsworkflow.audit_type','',true);RETURN NULL;
EXCEPTION WHEN OTHERS THEN ${restoreIncident} PERFORM set_config('ue.hsworkflow.audit_org','',true);PERFORM set_config('ue.hsworkflow.audit_id','',true);PERFORM set_config('ue.hsworkflow.audit_type','',true);RAISE;
END;
`
export const HS_WORKFLOW_AUDIT_IMMUTABLE_BODY=`
BEGIN
 IF OLD.resource_type IN('ue_hs_committee_case_contexts','ue_hs_intake_followups') OR (TG_OP='UPDATE' AND NEW.resource_type IN('ue_hs_committee_case_contexts','ue_hs_intake_followups'))
  THEN RAISE EXCEPTION 'HS_WORKFLOW_AUDIT_IMMUTABLE' USING ERRCODE='23000';END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
END;
`
export const HS_WORKFLOW_FUNCTIONS=[
 {name:'ue_hs_metadata_administrator',args:'row_org uuid',returns:'boolean',body:HS_METADATA_ADMIN_BODY,definer:true,callable:true},
 {name:'ue_hs_committee_current',args:'row_org uuid, target_committee uuid, target_case uuid, requested_kind text',returns:'boolean',body:HS_COMMITTEE_CURRENT_BODY,definer:true,callable:true},
 {name:'ue_hs_committee_options',args:'row_org uuid, target_case uuid, requested_kind text',returns:'jsonb',body:HS_COMMITTEE_OPTIONS_BODY,definer:true,callable:true},
 {name:'ue_hs_context_write_guard',args:'',returns:'trigger',body:HS_CONTEXT_WRITE_BODY,definer:true,callable:false},
 {name:'ue_hs_followup_write_guard',args:'',returns:'trigger',body:HS_FOLLOWUP_WRITE_BODY,definer:true,callable:false},
 {name:'ue_hs_intake_completion_guard',args:'',returns:'trigger',body:HS_INTAKE_COMPLETION_BODY,definer:true,callable:false},
 {name:'ue_hs_workflow_audit_guard',args:'',returns:'trigger',body:HS_WORKFLOW_AUDIT_BODY,definer:true,callable:false},
 {name:'ue_hs_workflow_audit_immutable',args:'',returns:'trigger',body:HS_WORKFLOW_AUDIT_IMMUTABLE_BODY,definer:false,callable:false},
] as const
export const HS_WORKFLOW_CURRENT_FUNCTIONS:CurrentFunctionDescriptor[]=HS_WORKFLOW_FUNCTIONS.map(fn=>{
 const args=fn.args?fn.args.split(',').map(argument=>argument.trim().split(/\s+/)):[],role=fn.definer?owner:'ue_v2_owner'
 return {schema:'public',name:fn.name,signature:`public.${fn.name}(${args.map(argument=>argument[1]).join(',')})`,owner:role,
  bodyDigest:createHash('sha256').update(fn.body).digest('hex'),language:'plpgsql',volatility:'v',definer:fn.definer,strict:false,leakproof:false,returns:fn.returns,returnsSet:false,
  argumentNames:args.length?args.map(argument=>argument[0]):null,argumentModes:null,allArgumentTypes:args.map(argument=>argument[1]),defaultCount:0,defaults:null,config:['search_path=pg_catalog'],
  executeAcl:[{role,grantable:false},...(fn.definer?[{role:'ue_v2_owner',grantable:false}]:[]),...(fn.callable?[{role:'union_eyes_runtime',grantable:false}]:[])]}
})
const contextCase=rowCase()
const systemDeny=(table:string)=>({table,name:`${table}_no_system`,command:'ALL',role:'union_eyes_system',permissive:false,using:'false',check:'false'})
const runtimePolicies=(table:string,predicate:string,insert:string)=>[
 {table,name:`${table}_read`,command:'SELECT',role:'union_eyes_runtime',permissive:true,using:predicate,check:null},
 {table,name:`${table}_read_authority`,command:'SELECT',role:'union_eyes_runtime',permissive:false,using:predicate,check:null},
 {table,name:`${table}_insert`,command:'INSERT',role:'union_eyes_runtime',permissive:true,using:null,check:insert},
 {table,name:`${table}_insert_authority`,command:'INSERT',role:'union_eyes_runtime',permissive:false,using:null,check:insert},
 {table,name:`${table}_update`,command:'UPDATE',role:'union_eyes_runtime',permissive:true,using:predicate,check:predicate},
 {table,name:`${table}_update_authority`,command:'UPDATE',role:'union_eyes_runtime',permissive:false,using:predicate,check:predicate},
 {table,name:`${table}_no_delete`,command:'DELETE',role:'union_eyes_runtime',permissive:false,using:'false',check:null},systemDeny(table),
]
export const HS_WORKFLOW_POLICIES=[
 ...runtimePolicies('ue_hs_committee_case_contexts',contextCase,contextCase),
 ...runtimePolicies('ue_hs_intake_followups','public.ue_hs_metadata_administrator(organization_id)',"user_management.auth_business_org_authorized(organization_id,NULL::text[])"),
 {table:'joint_hs_committees',name:'ue_hs_context_committee_metadata',command:'SELECT',role:owner,permissive:true,using:"organization_id::text=NULLIF(current_setting('ue.hscommittee.org',true),'') AND (NULLIF(current_setting('ue.hscommittee.id',true),'') IS NULL OR id::text=current_setting('ue.hscommittee.id',true))",check:null},
 {table:'ue_hs_intake_followups',name:'ue_hs_followup_completion_reader',command:'SELECT',role:owner,permissive:true,using:"organization_id::text=NULLIF(current_setting('ue.hsworkflow.org',true),'') AND incident_id::text=NULLIF(current_setting('ue.hsworkflow.incident',true),'')",check:null},
 {table:'audit_logs',name:'ue_hs_workflow_audit_reader',command:'SELECT',role:owner,permissive:true,using:"organization_id::text=NULLIF(current_setting('ue.hsworkflow.audit_org',true),'') AND resource_id=NULLIF(current_setting('ue.hsworkflow.audit_id',true),'') AND resource_type=NULLIF(current_setting('ue.hsworkflow.audit_type',true),'') AND resource_type IN('ue_hs_committee_case_contexts','ue_hs_intake_followups')",check:null},
]
/** The complete new workflow installation; the preserving0084 wrapper separately attests/upgrades the frozen old case predicate. */
export function compileHealthSafetyWorkflowInstallationSql(){
 const handoff=preservingSchemaCreateHandoff(owner,'ue.hsworkflow.install_topology')
 return `DO $hs_workflow_prerequisites$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='${owner}' AND NOT(rolsuper OR rolbypassrls OR rolcanlogin OR rolinherit OR rolcreatedb OR rolcreaterole))
  OR NOT has_schema_privilege('${owner}','public','USAGE') OR has_schema_privilege('${owner}','public','CREATE') OR has_schema_privilege('${owner}','public','USAGE WITH GRANT OPTION')
  OR pg_has_role('union_eyes_runtime','${owner}','MEMBER') OR pg_has_role('union_eyes_system','${owner}','MEMBER') THEN RAISE EXCEPTION 'Exact bounded H&S workflow reader role required';END IF;
 IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN('ue_hs_committee_case_contexts','ue_hs_intake_followups','joint_hs_committees') AND pg_get_userbyid(c.relowner)='ue_v2_owner' AND c.relrowsecurity AND c.relforcerowsecurity)<>3 THEN RAISE EXCEPTION 'Exact owned forced-RLS H&S workflow stores required';END IF;
 IF to_regprocedure('public.ue_hs_case_authorized(uuid,uuid,text,text)') IS NULL OR to_regprocedure('public.ue_case_domain_row_current(xid)') IS NULL OR to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL THEN RAISE EXCEPTION 'Complete current H&S/canonical prerequisite functions required';END IF;
 IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN(${HS_WORKFLOW_FUNCTIONS.map(fn=>literal(fn.name)).join(',')})) THEN RAISE EXCEPTION 'Partial H&S workflow programme requires reconciliation';END IF;
 END $hs_workflow_prerequisites$;
 ${handoff.prepare}
 GRANT SELECT(id,organization_id,committee_name,workplace_name,is_active) ON public.joint_hs_committees TO ${owner};
 GRANT SELECT(id,organization_id,incident_id,xmin) ON public.ue_hs_intake_followups TO ${owner};
 ${HS_WORKFLOW_FUNCTIONS.map(fn=>`CREATE FUNCTION public.${fn.name}(${fn.args}) RETURNS ${fn.returns} LANGUAGE plpgsql VOLATILE SECURITY ${fn.definer?'DEFINER':'INVOKER'} SET search_path=pg_catalog AS $hs_workflow_body$${fn.body}$hs_workflow_body$;
 ALTER FUNCTION public.${fn.name}(${fn.args}) OWNER TO ${fn.definer?owner:'ue_v2_owner'};
 REVOKE ALL ON FUNCTION public.${fn.name}(${fn.args}) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 ${fn.definer?`GRANT EXECUTE ON FUNCTION public.${fn.name}(${fn.args}) TO ue_v2_owner;`:''}
 ${fn.callable?`GRANT EXECUTE ON FUNCTION public.${fn.name}(${fn.args}) TO union_eyes_runtime;`:''}`).join('\n')}
 ${handoff.restore}
 ${HS_WORKFLOW_POLICIES.map(p=>`CREATE POLICY ${p.name} ON public.${p.table} AS ${p.permissive?'PERMISSIVE':'RESTRICTIVE'} FOR ${p.command} TO ${p.role}${p.using?` USING (${p.using})`:''}${p.check?` WITH CHECK (${p.check})`:''};`).join('\n')}
 CREATE TRIGGER ue_hs_context_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ue_hs_committee_case_contexts FOR EACH ROW EXECUTE FUNCTION public.ue_hs_context_write_guard();
 CREATE TRIGGER ue_hs_followup_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ue_hs_intake_followups FOR EACH ROW EXECUTE FUNCTION public.ue_hs_followup_write_guard();
 CREATE CONSTRAINT TRIGGER ue_hs_intake_completion_guard AFTER INSERT ON public.workplace_incidents DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_hs_intake_completion_guard();
 CREATE CONSTRAINT TRIGGER ue_hs_context_audit_guard AFTER INSERT OR UPDATE ON public.ue_hs_committee_case_contexts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_hs_workflow_audit_guard();
 CREATE CONSTRAINT TRIGGER ue_hs_followup_audit_guard AFTER INSERT OR UPDATE ON public.ue_hs_intake_followups DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_hs_workflow_audit_guard();
 CREATE TRIGGER ue_hs_workflow_audit_immutable BEFORE UPDATE OR DELETE ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.ue_hs_workflow_audit_immutable();
 ${currentFunctionProfileSql(HS_WORKFLOW_CURRENT_FUNCTIONS,'hs_workflow_final_profiles')}`
}
