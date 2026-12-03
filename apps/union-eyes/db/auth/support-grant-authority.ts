/** Forward0115: source-bound customer consent provenance, restrictive authority and mandatory immutable grant audits.
 * Frozen0109/0080/0110 remain reference inputs. No existing grant is promoted to verified consent. */
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {isDeepStrictEqual} from 'node:util'
import {projectCurrentCompilerSecurity,type CurrentFunctionDescriptor} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import {projectFunctionExecutionAttributes} from '../../../../tooling/scripts/lib/union-eyes-function-execution-attributes'
import {operationalCurrentFunctions,OPERATIONAL_SQL_SHA256,OPERATIONAL_PREAUTH_GUARDS,OPERATIONAL_PREAUTH_SQL,compileOperationalDiagnosticsSql,OPERATIONAL_AUTHORITY_CATALOG_QUERY} from './operational-controls-authority'
import {compileAuthBootstrapSql} from '../../scripts/bootstrap-v2/auth-sql'
import {compileAuthorityMembershipReaderSql} from '../../lib/authority/store/platform-identity'
import {compileExternalReadRolePreparationSql} from '../../lib/external-resource-read/source'
import {SUPPORT_GRANT_READ_COLUMNS} from './support-grant-storage'
export {SUPPORT_GRANT_READ_COLUMNS} from './support-grant-storage'
const literal=(value:string)=>`'${value.replaceAll("'","''")}'`
const owner='nzila_auth_org_authority_reader'
const admin=(organization:string)=>`((${organization}<>'00000000-0000-0000-0000-000000000000'::uuid AND user_management.auth_business_org_authorized(${organization},ARRAY['admin','president'])) OR (${organization}='00000000-0000-0000-0000-000000000000'::uuid AND user_management.auth_business_org_authorized(${organization},ARRAY['executive'])))`
export const SUPPORT_GRANT_OLD_FUNCTIONS:CurrentFunctionDescriptor[]=[
  {
    "schema": "public",
    "name": "ue_operational_incident_guard",
    "signature": "public.ue_operational_incident_guard()",
    "owner": "ue_v2_owner",
    "bodyDigest": "591fc6d3e70e36034cb435c16c6217e323ec8cbe8abf3c882498eb8f40c70f88",
    "language": "plpgsql",
    "volatility": "v",
    "definer": false,
    "strict": false,
    "leakproof": false,
    "returns": "trigger",
    "returnsSet": false,
    "argumentNames": null,
    "argumentModes": null,
    "allArgumentTypes": [],
    "defaultCount": 0,
    "defaults": null,
    "config": [
      "search_path=pg_catalog"
    ],
    "executeAcl": [
      {
        "role": "ue_v2_owner",
        "grantable": false
      }
    ]
  },
  {
    "schema": "public",
    "name": "ue_support_diagnostic_snapshot",
    "signature": "public.ue_support_diagnostic_snapshot(uuid,uuid)",
    "owner": "nzila_auth_org_authority_reader",
    "bodyDigest": "7bae57e8b659b5b12e58db3f956a379fe274eabae79b1fc60831f218f954ab07",
    "language": "plpgsql",
    "volatility": "v",
    "definer": true,
    "strict": false,
    "leakproof": false,
    "returns": "jsonb",
    "returnsSet": false,
    "argumentNames": [
      "target_org",
      "grant_id"
    ],
    "argumentModes": null,
    "allArgumentTypes": [
      "uuid",
      "uuid"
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
        "role": "union_eyes_runtime",
        "grantable": false
      }
    ]
  },
  {
    "schema": "public",
    "name": "ue_support_grant_write_lock",
    "signature": "public.ue_support_grant_write_lock()",
    "owner": "ue_v2_owner",
    "bodyDigest": "8a553b16f14a6fd050cf399c3c7c976bc8178ec398f025d9621a79fd1d0697b8",
    "language": "plpgsql",
    "volatility": "v",
    "definer": false,
    "strict": false,
    "leakproof": false,
    "returns": "trigger",
    "returnsSet": false,
    "argumentNames": null,
    "argumentModes": null,
    "allArgumentTypes": [],
    "defaultCount": 0,
    "defaults": null,
    "config": [
      "search_path=pg_catalog"
    ],
    "executeAcl": [
      {
        "role": "ue_v2_owner",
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
  },
  {
    "schema": "user_management",
    "name": "ue_authority_membership_rows",
    "signature": "user_management.ue_authority_membership_rows(uuid,text[])",
    "owner": "nzila_auth_org_authority_reader",
    "bodyDigest": "f7343c94d02090e677c46e5911adf1a157aa6e8e1b44f6387d543efd0bd51ce4",
    "language": "sql",
    "volatility": "v",
    "definer": true,
    "strict": false,
    "leakproof": false,
    "returns": "record",
    "returnsSet": true,
    "argumentNames": [
      "p_org",
      "p_users",
      "user_id",
      "organization_id",
      "role",
      "member_active",
      "user_active",
      "lifecycle_state"
    ],
    "argumentModes": [
      "i",
      "i",
      "t",
      "t",
      "t",
      "t",
      "t",
      "t"
    ],
    "allArgumentTypes": [
      "uuid",
      "text[]",
      "text",
      "uuid",
      "text",
      "boolean",
      "boolean",
      "text"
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
        "role": "ue_external_read_reader",
        "grantable": false
      },
      {
        "role": "union_eyes_runtime",
        "grantable": false
      }
    ]
  },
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
  }
]
export const SUPPORT_GRANT_PROTOCOL_VERSION=1
export interface SupportGrantOwnerTopology{databaseOwner:string;schemaOwner:string;ownerPublicCreate:boolean;acl:Array<{role:string;grantor:string;privilege:string;grantable:boolean}>}
/** Complete schema topology; effective owner CREATE can be inherited through pg_database_owner. */
export const SUPPORT_GRANT_OWNER_TOPOLOGY_SQL=`SELECT jsonb_build_object('databaseOwner',pg_get_userbyid(d.datdba),'schemaOwner',pg_get_userbyid(n.nspowner),
 'ownerPublicCreate',has_schema_privilege('ue_v2_owner',n.oid,'CREATE'),
 'acl',(SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantor',pg_get_userbyid(a.grantor),'privilege',a.privilege_type,'grantable',a.is_grantable) ORDER BY CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,pg_get_userbyid(a.grantor),a.privilege_type),'[]'::jsonb) FROM aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a)) AS topology
 FROM pg_database d CROSS JOIN pg_namespace n WHERE d.datname=current_database() AND n.nspname='public'`
export const SUPPORT_GRANT_WRITE_BODY=`
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');at timestamptz;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'SUPPORT_GRANT_RETAINED' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||COALESCE(actor,''),0));
 IF actor IS NULL OR ${admin('NEW.organization_id')} IS NOT TRUE THEN RAISE EXCEPTION 'LIVE_SUPPORT_ADMINISTRATOR_REQUIRED' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.support.grant:'||NEW.id::text,0));
 at:=clock_timestamp();
 IF NEW.status IN('requested','approved') AND ((NEW.created_at IS NOT NULL AND NOT isfinite(NEW.created_at)) OR (NEW.decided_at IS NOT NULL AND NOT isfinite(NEW.decided_at)) OR (NEW.expires_at IS NOT NULL AND NOT isfinite(NEW.expires_at))) THEN RAISE EXCEPTION 'FINITE_COHERENT_SUPPORT_WINDOW_REQUIRED' USING ERRCODE='23514';END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.authority_protocol_version IS NOT NULL OR NEW.status IS DISTINCT FROM 'requested' OR NEW.requested_by IS DISTINCT FROM actor
   OR NEW.grantee_user_id IS NULL OR length(btrim(NEW.grantee_user_id))=0 OR NEW.grantee_user_id=actor
   OR NEW.scope IS DISTINCT FROM 'read' OR NEW.purpose NOT IN('legacy_unspecified','operational_diagnostics')
   OR NEW.reason IS NULL OR length(btrim(NEW.reason))=0 OR NEW.duration_minutes NOT BETWEEN 1 AND 240
   OR NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL OR NEW.decision_note IS NOT NULL OR NEW.expires_at IS NOT NULL
   OR NEW.revoked_by IS NOT NULL OR NEW.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'ACTOR_BOUND_SUPPORT_REQUEST_REQUIRED' USING ERRCODE='23514'; END IF;
  NEW.authority_protocol_version:=1;NEW.created_at:=at;NEW.updated_at:=at;RETURN NEW;
 END IF;
 IF (NEW.id,NEW.organization_id,NEW.grantee_user_id,NEW.requested_by,NEW.reason,NEW.scope,NEW.purpose,NEW.duration_minutes,NEW.created_at,NEW.authority_protocol_version)
  IS DISTINCT FROM (OLD.id,OLD.organization_id,OLD.grantee_user_id,OLD.requested_by,OLD.reason,OLD.scope,OLD.purpose,OLD.duration_minutes,OLD.created_at,OLD.authority_protocol_version)
  THEN RAISE EXCEPTION 'SUPPORT_REQUEST_IDENTITY_AND_PROVENANCE_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF OLD.status='requested' AND NEW.status IN('approved','denied') THEN
  IF actor IN(OLD.requested_by,OLD.grantee_user_id) OR NEW.decided_by IS DISTINCT FROM actor OR NEW.revoked_by IS NOT NULL OR NEW.revoked_at IS NOT NULL
   THEN RAISE EXCEPTION 'DISTINCT_ACTUAL_SUPPORT_DECIDER_REQUIRED' USING ERRCODE='42501'; END IF;
  IF NEW.status='approved' AND OLD.authority_protocol_version IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'LEGACY_SUPPORT_REQUEST_REQUIRES_REISSUE' USING ERRCODE='42501'; END IF;
  NEW.decided_at:=at;NEW.expires_at:=CASE WHEN NEW.status='approved' THEN at+make_interval(mins=>OLD.duration_minutes) ELSE NULL END;
  IF NEW.status='approved' AND (NOT isfinite(NEW.created_at) OR NOT isfinite(NEW.decided_at) OR NOT isfinite(NEW.expires_at)
   OR NEW.decided_at<NEW.created_at OR NEW.expires_at<=NEW.decided_at OR OLD.duration_minutes NOT BETWEEN 1 AND 240)
   THEN RAISE EXCEPTION 'FINITE_COHERENT_SUPPORT_WINDOW_REQUIRED' USING ERRCODE='23514'; END IF;
 ELSIF OLD.status='approved' AND NEW.status='revoked' THEN
  IF NEW.revoked_by IS DISTINCT FROM actor OR (NEW.decided_by,NEW.decided_at,NEW.decision_note,NEW.expires_at)
   IS DISTINCT FROM (OLD.decided_by,OLD.decided_at,OLD.decision_note,OLD.expires_at) THEN RAISE EXCEPTION 'ACTOR_BOUND_SUPPORT_REVOCATION_REQUIRED' USING ERRCODE='23514'; END IF;
  -- Retained expired/nonfinite/unverified approvals can always be ended; their old provenance is never rewritten.
  NEW.revoked_at:=at;
 ELSE RAISE EXCEPTION 'SUPPORT_GRANT_TRANSITION_REFUSED' USING ERRCODE='23514';
 END IF;
 NEW.updated_at:=at;RETURN NEW;
END;
`
const frozen0109=readFileSync(new URL('../migrations-platform/0109_operational_controls.sql',import.meta.url),'utf8')
if(createHash('sha256').update(frozen0109).digest('hex')!==OPERATIONAL_SQL_SHA256)throw new Error('Frozen0109 source differs')
const oldDiagnostic=frozen0109.match(/AS \$ops_diagnostics\$([\s\S]*?)\$ops_diagnostics\$/)?.[1]
if(!oldDiagnostic||oldDiagnostic.split('duration_minutes INTO g').length!==2||oldDiagnostic.split("IF NOT FOUND OR g.purpose").length!==2)throw new Error('Exact frozen diagnostic authority source required')
export const SUPPORT_GRANT_DIAGNOSTIC_BODY=oldDiagnostic.replace('duration_minutes INTO g','duration_minutes,authority_protocol_version INTO g').replace('IF NOT FOUND OR g.purpose','IF NOT FOUND OR g.authority_protocol_version IS DISTINCT FROM 1 OR g.purpose')
export const SUPPORT_GRANT_AUDIT_BODY=`
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');expected_action text;
 prior_org text:=current_setting('ue.support_target_org',true);prior_grant text:=current_setting('ue.support_grant',true);
BEGIN
 IF actor IS NULL OR ${admin('NEW.organization_id')} IS NOT TRUE THEN RAISE EXCEPTION 'LIVE_SUPPORT_AUDIT_ACTOR_REQUIRED' USING ERRCODE='42501'; END IF;
 expected_action:=CASE WHEN TG_OP='INSERT' THEN 'support_access.requested' WHEN NEW.status='approved' THEN 'support_access.approved' WHEN NEW.status='denied' THEN 'support_access.denied' WHEN NEW.status='revoked' THEN 'support_access.revoked' ELSE NULL END;
 IF expected_action IS NULL OR (TG_OP='INSERT' AND NEW.requested_by IS DISTINCT FROM actor)
  OR (TG_OP='UPDATE' AND NEW.status IN('approved','denied') AND NEW.decided_by IS DISTINCT FROM actor)
  OR (TG_OP='UPDATE' AND NEW.status='revoked' AND NEW.revoked_by IS DISTINCT FROM actor) THEN RAISE EXCEPTION 'ACTUAL_SUPPORT_TRANSITION_ACTOR_REQUIRED' USING ERRCODE='42501'; END IF;
 PERFORM set_config('ue.support_target_org',NEW.organization_id::text,true);PERFORM set_config('ue.support_grant',NEW.id::text,true);
 IF NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=NEW.organization_id AND a.resource_type='ue_support_access_grants' AND a.resource_id=NEW.id::text
  AND a.action=expected_action AND a.user_id=actor AND public.ue_case_domain_row_current(a.xmin) AND isfinite(a.created_at) AND a.created_at>=NEW.updated_at
  AND a.content_hash IS NOT NULL AND (NEW.status='denied' OR a.details->>'outcome' IS DISTINCT FROM 'failure')
  AND a.details->>'granteeUserId'=NEW.grantee_user_id
  AND CASE WHEN TG_OP='INSERT' THEN a.details->>'scope'=NEW.scope AND a.details->>'purpose'=NEW.purpose AND a.details->>'durationMinutes'=NEW.duration_minutes::text
   WHEN NEW.status IN('approved','denied') THEN a.details->>'requestedBy'=NEW.requested_by AND a.details->>'durationMinutes'=NEW.duration_minutes::text
   ELSE a.details->>'requestedBy'=NEW.requested_by END) THEN RAISE EXCEPTION 'SUPPORT_GRANT_ATOMIC_AUDIT_REQUIRED' USING ERRCODE='23514'; END IF;
 PERFORM set_config('ue.support_target_org',COALESCE(prior_org,''),true);PERFORM set_config('ue.support_grant',COALESCE(prior_grant,''),true);RETURN NULL;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.support_target_org',COALESCE(prior_org,''),true);PERFORM set_config('ue.support_grant',COALESCE(prior_grant,''),true);RAISE;
END;
`
/** Existing public audit privileges include archival UPDATE. Protect only this programme's retained receipts. */
export const SUPPORT_GRANT_AUDIT_IMMUTABLE_BODY=`
BEGIN
 IF OLD.resource_type='ue_support_access_grants' OR (TG_OP='UPDATE' AND NEW.resource_type='ue_support_access_grants')
  THEN RAISE EXCEPTION 'SUPPORT_GRANT_AUDIT_IMMUTABLE' USING ERRCODE='23000'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;RETURN NEW;
END;
`
const rawFunctions=()=>`CREATE OR REPLACE FUNCTION public.ue_support_grant_write_lock() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $grant_write$${SUPPORT_GRANT_WRITE_BODY}$grant_write$;
 ALTER FUNCTION public.ue_support_grant_write_lock() OWNER TO ue_v2_owner;
 REVOKE ALL ON FUNCTION public.ue_support_grant_write_lock() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 CREATE OR REPLACE FUNCTION public.ue_support_diagnostic_snapshot(target_org uuid,grant_id uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $grant_read$${SUPPORT_GRANT_DIAGNOSTIC_BODY}$grant_read$;
 ALTER FUNCTION public.ue_support_diagnostic_snapshot(uuid,uuid) OWNER TO ${owner};
 REVOKE ALL ON FUNCTION public.ue_support_diagnostic_snapshot(uuid,uuid) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION public.ue_support_diagnostic_snapshot(uuid,uuid) TO union_eyes_runtime;
 CREATE FUNCTION public.ue_support_grant_audit_guard() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $grant_audit$${SUPPORT_GRANT_AUDIT_BODY}$grant_audit$;
 ALTER FUNCTION public.ue_support_grant_audit_guard() OWNER TO ${owner};
 REVOKE ALL ON FUNCTION public.ue_support_grant_audit_guard() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION public.ue_support_grant_audit_guard() TO ue_v2_owner;
 CREATE FUNCTION public.ue_support_grant_audit_immutable() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $grant_immutable$${SUPPORT_GRANT_AUDIT_IMMUTABLE_BODY}$grant_immutable$;
 ALTER FUNCTION public.ue_support_grant_audit_immutable() OWNER TO ue_v2_owner;
 REVOKE ALL ON FUNCTION public.ue_support_grant_audit_immutable() FROM PUBLIC,union_eyes_runtime,union_eyes_system;`
export const SUPPORT_GRANT_NEW_POLICIES=[
 {table:'ue_support_access_grants',name:'ue_support_grant_runtime_authority',command:'ALL',permissive:false,role:'union_eyes_runtime',using:admin('organization_id'),check:admin('organization_id')},
 {table:'audit_logs',name:'ue_support_grant_audit_reader',command:'SELECT',permissive:true,role:owner,using:"organization_id::text=NULLIF(current_setting('ue.support_target_org',true),'') AND resource_type='ue_support_access_grants' AND resource_id=NULLIF(current_setting('ue.support_grant',true),'')",check:null},
] as const
const normal=(fn:CurrentFunctionDescriptor)=>({...fn,executeAcl:[...fn.executeAcl].sort((a,b)=>a.role.localeCompare(b.role))})
const oldWrite=SUPPORT_GRANT_OLD_FUNCTIONS.find(fn=>fn.signature==='public.ue_support_grant_write_lock()')!
const oldRead=SUPPORT_GRANT_OLD_FUNCTIONS.find(fn=>fn.signature==='public.ue_support_diagnostic_snapshot(uuid,uuid)')!
if(!oldWrite||!oldRead||SUPPORT_GRANT_OLD_FUNCTIONS.length!==6)throw new Error('Exact support source preimages required')
const newAudit:CurrentFunctionDescriptor={schema:'public',name:'ue_support_grant_audit_guard',signature:'public.ue_support_grant_audit_guard()',owner,bodyDigest:createHash('sha256').update(SUPPORT_GRANT_AUDIT_BODY).digest('hex'),language:'plpgsql',volatility:'v',definer:true,strict:false,leakproof:false,returns:'trigger',returnsSet:false,argumentNames:null,argumentModes:null,allArgumentTypes:[],defaultCount:0,defaults:null,config:['search_path=pg_catalog'],executeAcl:[{role:owner,grantable:false},{role:'ue_v2_owner',grantable:false}]}
const newImmutable:CurrentFunctionDescriptor={...oldWrite,name:'ue_support_grant_audit_immutable',signature:'public.ue_support_grant_audit_immutable()',bodyDigest:createHash('sha256').update(SUPPORT_GRANT_AUDIT_IMMUTABLE_BODY).digest('hex')}
export const SUPPORT_GRANT_FINAL_FUNCTIONS=[...SUPPORT_GRANT_OLD_FUNCTIONS.filter(fn=>fn.signature!==oldWrite.signature&&fn.signature!==oldRead.signature),{...oldWrite,bodyDigest:createHash('sha256').update(SUPPORT_GRANT_WRITE_BODY).digest('hex')},{...oldRead,bodyDigest:createHash('sha256').update(SUPPORT_GRANT_DIAGNOSTIC_BODY).digest('hex')},newAudit,newImmutable]
const defaultAttributes=(fn:CurrentFunctionDescriptor)=>({signature:fn.signature,functionKind:'f',parallel:'u',cost:['internal','c'].includes(fn.language)?1:100,rows:fn.returnsSet?1000:0,variadic:null,support:null})
/** These headers derive from the same complete source producers, independently of every target catalogue. */
export async function supportGrantExecutionAttributes(){
 const {compileCaseDomainSupportSql}=await import('./case-primary-domain-guards')
 const source=await projectFunctionExecutionAttributes([compileAuthBootstrapSql({rolesPreprovisioned:true}),compileAuthorityMembershipReaderSql(),compileCaseDomainSupportSql(),compileExternalReadRolePreparationSql({rolesPreprovisioned:true}),OPERATIONAL_PREAUTH_SQL,compileOperationalDiagnosticsSql(),rawFunctions()],{immutableReferenceOnly:true})
 return SUPPORT_GRANT_FINAL_FUNCTIONS.map(fn=>{const actual=source.find(item=>item.signature===fn.signature);if(!actual||!isDeepStrictEqual(actual,defaultAttributes(fn)))throw new Error('Support complete source execution header differs: '+fn.signature);return actual})
}
/** Every old descriptor is tied to its original compiler. Replacement descriptors must match actual new SQL, including ACLs. */
export async function supportGrantCurrentFunctions(){
 const old=await operationalCurrentFunctions()
 const {compileCaseDomainSupportSql}=await import('./case-primary-domain-guards')
 const rowCurrent=(await projectCurrentCompilerSecurity([compileCaseDomainSupportSql()])).functions.filter(fn=>fn.schema==='public'&&fn.name==='ue_case_domain_row_current')
 const current=[...old,...rowCurrent]
 for(const expected of SUPPORT_GRANT_OLD_FUNCTIONS){const actual=current.filter(fn=>fn.signature===expected.signature);if(actual.length!==1||!isDeepStrictEqual(normal(actual[0]),normal(expected)))throw new Error('Support authority old current-source profile differs: '+expected.signature)}
 const next=(await projectCurrentCompilerSecurity([rawFunctions()],'ue_v2_owner',{immutableReferenceOnly:true})).functions
 if(next.length!==4)throw new Error('Exact support replacement/audit source census differs')
 for(const expected of [SUPPORT_GRANT_FINAL_FUNCTIONS.find(fn=>fn.signature===oldWrite.signature)!,SUPPORT_GRANT_FINAL_FUNCTIONS.find(fn=>fn.signature===oldRead.signature)!,newAudit,newImmutable]){
  const actual=next.filter(fn=>fn.signature===expected.signature);if(actual.length!==1||!isDeepStrictEqual(normal(actual[0]),normal(expected)))throw new Error('Support effective new source descriptor differs: '+expected.signature)
 }
 await supportGrantExecutionAttributes()
 return SUPPORT_GRANT_FINAL_FUNCTIONS
}
export function supportGrantProfileCheck(profiles:readonly CurrentFunctionDescriptor[],label:string){return `DO $grant_${label}$
 DECLARE expected jsonb:=${literal(JSON.stringify(profiles))}::jsonb;item jsonb;f record;observed jsonb;acl jsonb;
 BEGIN
 FOR item IN SELECT value FROM jsonb_array_elements(expected) LOOP
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN RAISE EXCEPTION 'Support exact function overload differs: %',item->>'signature';END IF;
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND THEN RAISE EXCEPTION 'Support exact function absent: %',item->>'signature';END IF;
  observed:=jsonb_build_object('schema',item->>'schema','name',f.proname,'signature',item->>'signature','owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
   'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
   'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(t,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) t)),
   'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig));
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb) INTO acl FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  IF observed IS DISTINCT FROM item-'executeAcl' OR jsonb_array_length(acl)<>jsonb_array_length(item->'executeAcl') OR NOT(acl @> (item->'executeAcl') AND (item->'executeAcl') @> acl) THEN RAISE EXCEPTION 'Support exact function body/metadata/ACL differs: %',item->>'signature';END IF;
  IF f.prokind<>'f' OR f.proparallel<>'u' OR f.procost<>100 OR f.prorows<>(CASE WHEN f.proretset THEN 1000 ELSE 0 END) OR f.provariadic<>0 OR f.prosupport<>0 THEN RAISE EXCEPTION 'Support exact source execution header differs: %',item->>'signature';END IF;
 END LOOP;
 END $grant_${label}$;`}
export function compileSupportGrantAuthoritySql(){return `${supportGrantProfileCheck(SUPPORT_GRANT_OLD_FUNCTIONS,'preimages')}
 DO $grant_prerequisites$ DECLARE t record;BEGIN
 IF current_user<>'ue_v2_owner' AND NOT EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolsuper) THEN RAISE EXCEPTION 'Protected support migration owner required';END IF;
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='${owner}' AND NOT(rolsuper OR rolcanlogin OR rolbypassrls OR rolinherit OR rolcreatedb OR rolcreaterole))
  OR NOT has_schema_privilege('${owner}','public','USAGE') OR has_schema_privilege('${owner}','public','CREATE')
  OR pg_has_role('union_eyes_runtime','${owner}','MEMBER') OR pg_has_role('union_eyes_system','${owner}','MEMBER') THEN RAISE EXCEPTION 'Bounded support purpose reader/owner required';END IF;
 IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN('ue_support_grant_audit_guard','ue_support_grant_audit_immutable')) THEN RAISE EXCEPTION 'Support grant authority must have an absent audit programme preimage';END IF;
 IF EXISTS(SELECT FROM pg_policy WHERE polname IN('ue_support_grant_runtime_authority','ue_support_grant_audit_reader')) OR EXISTS(SELECT FROM pg_trigger WHERE tgname IN('ue_support_grant_no_delete','ue_support_grant_atomic_audit','ue_support_grant_audit_immutable')) THEN RAISE EXCEPTION 'Partial support grant authority programme requires reconciliation';END IF;
 IF NOT EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid='public.ue_support_access_grants'::regclass AND a.attname='authority_protocol_version' AND a.atttypid='smallint'::regtype AND NOT a.attnotnull AND NOT a.atthasdef AND NOT a.attisdropped) THEN RAISE EXCEPTION 'Exact nullable support provenance column required';END IF;
 IF EXISTS(SELECT FROM public.ue_support_access_grants WHERE authority_protocol_version IS NOT NULL) THEN RAISE EXCEPTION 'Retained support provenance cannot be promoted during installation';END IF;
 SELECT x.*,p.proname,n.nspname AS fn_schema INTO t FROM pg_trigger x JOIN pg_proc p ON p.oid=x.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace WHERE x.tgrelid='public.ue_support_access_grants'::regclass AND x.tgname='ue_support_grant_write_lock';
 IF NOT FOUND OR t.fn_schema<>'public' OR t.proname<>'ue_support_grant_write_lock' OR t.tgtype<>23 OR t.tgenabled<>'O' OR t.tgisinternal OR t.tgconstraint<>0 OR t.tgdeferrable OR t.tginitdeferred OR t.tgqual IS NOT NULL OR t.tgattr::text<>'' OR octet_length(t.tgargs)<>0 OR t.tgoldtable IS NOT NULL OR t.tgnewtable IS NOT NULL
  OR (SELECT count(*) FROM pg_trigger WHERE tgfoid='public.ue_support_grant_write_lock()'::regprocedure)<>1 THEN RAISE EXCEPTION 'Support exact original grant trigger attachment differs';END IF;
 END $grant_prerequisites$;
 -- BEGIN SUPPORT_GRANT_INSTALLATION
 DO $grant_owner_handoff$ DECLARE prior jsonb;BEGIN
 SELECT topology INTO prior FROM (${SUPPORT_GRANT_OWNER_TOPOLOGY_SQL}) topology_source;
 IF prior IS NULL THEN RAISE EXCEPTION 'Declared support database/schema topology required';END IF;
 PERFORM set_config('ue.support_install_topology',prior::text,true);
 IF NOT (prior->>'ownerPublicCreate')::boolean THEN EXECUTE 'GRANT CREATE ON SCHEMA public TO ue_v2_owner';END IF;
 END $grant_owner_handoff$;
 GRANT CREATE ON SCHEMA public TO ${owner};
 ${rawFunctions()}
 GRANT SELECT(${SUPPORT_GRANT_READ_COLUMNS.join(',')}) ON public.ue_support_access_grants TO ${owner};
 GRANT SELECT(organization_id,user_id,action,resource_type,resource_id,details,created_at,content_hash,xmin) ON public.audit_logs TO ${owner};
 REVOKE SELECT ON public.ue_support_access_grants FROM union_eyes_system;
 GRANT SELECT(${SUPPORT_GRANT_READ_COLUMNS.join(',')}) ON public.ue_support_access_grants TO union_eyes_system;
 ${SUPPORT_GRANT_NEW_POLICIES.map(p=>`CREATE POLICY ${p.name} ON public.${p.table} AS ${p.permissive?'PERMISSIVE':'RESTRICTIVE'} FOR ${p.command} TO ${p.role} USING (${p.using})${p.check?` WITH CHECK (${p.check})`:''};`).join('\n')}
 CREATE TRIGGER ue_support_grant_no_delete BEFORE DELETE ON public.ue_support_access_grants FOR EACH ROW EXECUTE FUNCTION public.ue_support_grant_write_lock();
 CREATE CONSTRAINT TRIGGER ue_support_grant_atomic_audit AFTER INSERT OR UPDATE ON public.ue_support_access_grants DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_support_grant_audit_guard();
 CREATE TRIGGER ue_support_grant_audit_immutable BEFORE UPDATE OR DELETE ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.ue_support_grant_audit_immutable();
 REVOKE CREATE ON SCHEMA public FROM ${owner};
 DO $grant_owner_restore$ DECLARE prior jsonb:=NULLIF(current_setting('ue.support_install_topology',true),'')::jsonb;actual jsonb;BEGIN
 IF prior IS NULL THEN RAISE EXCEPTION 'Exact support installer topology preimage required';END IF;
 IF NOT (prior->>'ownerPublicCreate')::boolean THEN EXECUTE 'REVOKE CREATE ON SCHEMA public FROM ue_v2_owner';END IF;
 SELECT topology INTO actual FROM (${SUPPORT_GRANT_OWNER_TOPOLOGY_SQL}) topology_source;
 IF actual IS DISTINCT FROM prior THEN RAISE EXCEPTION 'Support installer database/schema owner/expanded ACL topology changed';END IF;
 IF has_schema_privilege('${owner}','public','CREATE') THEN RAISE EXCEPTION 'Support private reader CREATE was not revoked';END IF;
 PERFORM set_config('ue.support_install_topology','',true);
 END $grant_owner_restore$;
 -- END SUPPORT_GRANT_INSTALLATION
 ${supportGrantProfileCheck(SUPPORT_GRANT_FINAL_FUNCTIONS,'postimages')}`}
export const SUPPORT_GRANT_POLICY_TABLES=['public.ue_support_access_grants','public.ue_operational_incidents','public.ingestion_batches','public.alert_rules','public.alert_executions','public.audit_logs'] as const
import type {CurrentPolicyDescriptor} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import {completePolicySourceViolations} from '../../../../tooling/scripts/lib/union-eyes-policy-source-contract'
const oldNames="'ue_support_grant_write_lock','ue_operational_incident_guard','ue_support_diagnostic_snapshot'"
if(OPERATIONAL_AUTHORITY_CATALOG_QUERY.split(oldNames).length!==3)throw new Error('Exact original operational catalogue function census changed')
let combinedQuery=OPERATIONAL_AUTHORITY_CATALOG_QUERY.replaceAll(oldNames,oldNames+",'ue_support_grant_audit_guard','ue_support_grant_audit_immutable','ue_case_domain_row_current'")
combinedQuery=combinedQuery.replace('p.pronargdefaults AS "defaultCount"',`p.prokind::text AS "functionKind",p.proparallel::text AS parallel,p.procost::float8 AS cost,p.prorows::float8 AS rows,
 CASE WHEN p.provariadic=0 THEN NULL ELSE format_type(p.provariadic,NULL) END AS variadic,CASE WHEN p.prosupport=0 THEN NULL ELSE p.prosupport::regproc::text END AS support,
 p.pronargdefaults AS "defaultCount"`)
combinedQuery=combinedQuery.replace("'systemAny',has_table_privilege", "'systemColumns',ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum<>0 AND NOT a.attisdropped AND has_column_privilege('union_eyes_system',c.oid,a.attnum,'SELECT') ORDER BY a.attname),\n  'systemAny',has_table_privilege")
combinedQuery=combinedQuery.replace("to_regclass('public.alert_executions'))) AS protected_tables", "to_regclass('public.alert_executions'),to_regclass('public.audit_logs'))) AS protected_tables")
const policyStart=combinedQuery.indexOf(" (SELECT COALESCE(jsonb_agg(jsonb_build_object('table',c.relname,'name',policy.polname")
const policyEnd=combinedQuery.indexOf(' AS programme_policies,',policyStart)
if(policyStart<0||policyEnd<0)throw new Error('Exact original operational complete-policy query boundary changed')
combinedQuery=combinedQuery.slice(0,policyStart)+` (SELECT COALESCE(jsonb_agg(jsonb_build_object('schema',ns.nspname,'table',c.relname,'name',policy.polname,'command',policy.polcmd,'permissive',policy.polpermissive,
  'roles',ARRAY(SELECT CASE WHEN role_id=0 THEN 'PUBLIC'::text ELSE pg_get_userbyid(role_id)::text END FROM unnest(policy.polroles) role_id ORDER BY 1),
  'using',pg_get_expr(policy.polqual,policy.polrelid),'check',pg_get_expr(policy.polwithcheck,policy.polrelid))),'[]'::jsonb)
  FROM pg_policy policy JOIN pg_class c ON c.oid=policy.polrelid JOIN pg_namespace ns ON ns.oid=c.relnamespace
  WHERE ns.nspname='public' AND c.relname IN(${SUPPORT_GRANT_POLICY_TABLES.map(name=>literal(name.slice('public.'.length))).join(',')}))`+combinedQuery.slice(policyEnd)
combinedQuery=combinedQuery.replace(' FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang CROSS JOIN pg_roles reader',`,
 (${SUPPORT_GRANT_OWNER_TOPOLOGY_SQL}) AS owner_topology,
 (SELECT jsonb_build_object('type',format_type(a.atttypid,a.atttypmod),'required',a.attnotnull,'default',pg_get_expr(d.adbin,d.adrelid),'identity',a.attidentity,'generated',a.attgenerated)
  FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=to_regclass('public.ue_support_access_grants') AND a.attname='authority_protocol_version' AND NOT a.attisdropped) AS protocol_column,
 (SELECT jsonb_build_object('type',k.contype,'validated',k.convalidated,'deferrable',k.condeferrable,'deferred',k.condeferred,'expression',pg_get_expr(k.conbin,k.conrelid))
  FROM pg_constraint k WHERE k.conrelid=to_regclass('public.ue_support_access_grants') AND k.conname='ue_support_access_authority_protocol') AS protocol_constraint
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang CROSS JOIN pg_roles reader`)
export const SUPPORT_GRANT_AUTHORITY_CATALOG_QUERY=combinedQuery
/** Object-only diagnostics are separate from the full policy source admission. Never call this partial result readiness. */
export async function supportGrantObjectViolations(rows:Record<string,unknown>[],expectedTopology?:SupportGrantOwnerTopology,effectiveProgrammes?:readonly string[]){
 const {currentFunctionViolations}=await import('../../lib/operations/catalog-admission-core.mjs')
 const violations=currentFunctionViolations(await supportGrantCurrentFunctions(),rows),first=rows[0]
 for(const expected of await supportGrantExecutionAttributes()){
  const actual=rows.find(row=>row.signature===expected.signature)
  if(!actual||Object.entries(expected).some(([key,value])=>!isDeepStrictEqual(actual[key],value)))violations.push(expected.signature+': complete source execution header differs')
 }
 if(!first)return [...violations,'Support grant authority context absent']
 if(['rolsuper','rolcanlogin','rolbypassrls','rolinherit','rolcreatedb','rolcreaterole','reader_public_create','reader_public_grant_option','runtime_reader_member','system_reader_member'].some(key=>first[key]!==false)||first.reader_public_usage!==true)violations.push('Support exact protected role/schema/membership context differs')
 if(expectedTopology&&!isDeepStrictEqual(first.owner_topology,expectedTopology))violations.push('Support declared complete database/schema owner/expanded ACL topology differs')
 const tables=first.protected_tables as Array<Record<string,unknown>>|undefined
 const effective=effectiveProgrammes?await projectCurrentCompilerSecurity(effectiveProgrammes):undefined
 const required={ue_support_access_grants:[...SUPPORT_GRANT_READ_COLUMNS],ue_operational_incidents:[],ingestion_batches:['organization_id','status'],alert_rules:[],alert_executions:[],audit_logs:['action','content_hash','created_at','details','organization_id','resource_id','resource_type','user_id','xmin']}
 for(const [name,minimumColumns] of Object.entries(required)){
  const columns=effective?effective.columnGrants.filter(grant=>grant.schema==='public'&&grant.table===name&&grant.role===owner&&grant.privilege==='SELECT'&&!grant.grantable).flatMap(grant=>grant.columns).sort():minimumColumns
  if(minimumColumns.some(column=>!columns.includes(column)))violations.push(name+': effective source omits required support purpose columns')
  const actual=tables?.find(table=>table.table===name)
  if(!actual||actual.owner!=='ue_v2_owner'||actual.rls!==true||actual.forceRls!==true||!isDeepStrictEqual(actual.readerColumns,columns)||!isDeepStrictEqual(actual.readerPrivileges,[]))violations.push(name+': exact support purpose-reader ownership/RLS/column grants differ')
  if(name==='ue_support_access_grants'&&(!isDeepStrictEqual(actual?.runtimePrivileges,['SELECT','INSERT','UPDATE'])||!isDeepStrictEqual(actual?.systemPrivileges,[])||!isDeepStrictEqual(actual?.systemColumns,[...SUPPORT_GRANT_READ_COLUMNS])))violations.push('Support grant runtime/SYSTEM metadata-only privileges differ')
  if(name==='ue_operational_incidents'&&(!isDeepStrictEqual(actual?.runtimePrivileges,['SELECT','INSERT','UPDATE'])||actual?.systemAny!==false))violations.push('Operational store runtime/SYSTEM privileges differ')
  if(['alert_rules','alert_executions'].includes(name)&&(!isDeepStrictEqual(actual?.runtimePrivileges,['SELECT','INSERT'])||!isDeepStrictEqual(actual?.systemPrivileges,name==='alert_rules'?['SELECT','INSERT']:['INSERT'])))violations.push(name+': existing alert rights differ')
 }
 if(!isDeepStrictEqual(first.protocol_column,{type:'smallint',required:false,default:null,identity:'',generated:''})||!isDeepStrictEqual(first.protocol_constraint,{type:'c',validated:true,deferrable:false,deferred:false,expression:'((authority_protocol_version IS NULL) OR (authority_protocol_version = 1))'}))violations.push('Exact nullable nonbackfilled support provenance column/check differs')
 const triggers=first.programme_triggers as Array<Record<string,unknown>>|undefined
 const expected=[...OPERATIONAL_PREAUTH_GUARDS.triggers.map(t=>({table:t.table_name,name:t.name,fn:t.function_name,type:t.tgtype,deferred:false,constraint:false})),
  {table:'ue_support_access_grants',name:'ue_support_grant_no_delete',fn:'ue_support_grant_write_lock',type:11,deferred:false,constraint:false},
  {table:'ue_support_access_grants',name:'ue_support_grant_atomic_audit',fn:'ue_support_grant_audit_guard',type:21,deferred:true,constraint:true},
  {table:'audit_logs',name:'ue_support_grant_audit_immutable',fn:'ue_support_grant_audit_immutable',type:27,deferred:false,constraint:false}]
 if(triggers?.length!==expected.length)violations.push('Support exact complete trigger attachment set differs')
 for(const wanted of expected){const actual=triggers?.find(t=>t.table===wanted.table&&t.name===wanted.name)
  if(!actual||actual.schema!=='public'||actual.function!==wanted.fn||actual.type!==wanted.type||actual.enabled!=='O'||actual.deferrable!==wanted.deferred||actual.deferred!==wanted.deferred||actual.constraint!==wanted.constraint||actual.internal!==false||actual.condition!==null||actual.columns!==''||actual.args!==''||actual.oldTable!==null||actual.newTable!==null)violations.push(wanted.name+': exact support trigger metadata differs')
 }
 return violations
}
/** Central admission supplies a source-bound, independently published PG16 whole policy context. No policy-name exception. */
export async function supportGrantAuthorityViolations(rows:Record<string,unknown>[],expectedPolicies?:readonly CurrentPolicyDescriptor[],expectedTopology?:SupportGrantOwnerTopology,effectiveProgrammes?:readonly string[]){
 const violations=await supportGrantObjectViolations(rows,expectedTopology,effectiveProgrammes)
 if(!expectedPolicies)return [...violations,'Complete independently source-bound support policy context required']
 if(!expectedTopology)return [...violations,'Complete declared support owner/schema topology required']
 const actual=rows[0]?.programme_policies as CurrentPolicyDescriptor[]|undefined
 if(!actual)return [...violations,'Complete support policy catalogue absent']
 return [...violations,...completePolicySourceViolations(expectedPolicies,actual,SUPPORT_GRANT_POLICY_TABLES)]
}
