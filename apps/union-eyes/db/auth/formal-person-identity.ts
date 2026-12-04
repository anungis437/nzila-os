import {effectiveCasePersonRecordSql} from './case-person-effective-source'
import {CASE_PERSON_REVIEW_OPERATION,casePersonSourceDigestSql} from '../../lib/authority/case-person-review-contract'
import {canonicalBusinessPersonSql} from './formal-person-sql'
/** Exact persisted-case identity projection. It supplies facts, never case authorization.
 * The optional proposed UUID is considered only for the first governed formal continuation
 * of an existing primary claim; it cannot substitute a different person on an existing formal case.
 */
import {FORMAL_PERSON_IDENTITY_FUNCTION,FORMAL_PERSON_IDENTITY_ARGUMENTS,FORMAL_PERSON_IDENTITY_SIGNATURE,FORMAL_PERSON_IDENTITY_OWNER,FORMAL_PERSON_SOURCE_FUNCTION,FORMAL_PERSON_SOURCE_SIGNATURE} from './formal-person-source-interface'
export {FORMAL_PERSON_IDENTITY_FUNCTION,FORMAL_PERSON_IDENTITY_ARGUMENTS,FORMAL_PERSON_IDENTITY_SIGNATURE,FORMAL_PERSON_IDENTITY_OWNER,FORMAL_PERSON_SOURCE_FUNCTION,FORMAL_PERSON_SOURCE_SIGNATURE,readStructuralCasePersonSql} from './formal-person-source-interface'
import {FORMAL_PERSON_READ_BODY,FORMAL_PERSON_READ_FUNCTION,FORMAL_PERSON_READ_SIGNATURE} from './formal-person-read-authority'
import {FORMAL_PERSON_MIRROR_BODY,FORMAL_PERSON_MIRROR_FUNCTION,FORMAL_PERSON_MIRROR_SIGNATURE} from './formal-person-mirror-authority'
export const FORMAL_PERSON_SOURCE_BODY = `
#variable_conflict use_variable
DECLARE actor text:=nullif(current_setting('app.current_user_id',true),'');
 canonical text; legacy uuid; imported boolean:=false; candidate text; source_found boolean;
 reason text; basis text:='unresolved'; consistent boolean:=true; current_standing boolean:=false;
 directory_count integer; directory_live boolean; collision boolean;
 prior_org text:=current_setting('ue.person_identity_org',true);
 prior_case text:=current_setting('ue.person_identity_case',true);
 prior_canonical text:=current_setting('ue.person_identity_canonical',true);
 prior_legacy text:=current_setting('ue.person_identity_legacy',true);
 answer jsonb;reconciled jsonb;reconciliation_applied boolean:=false;source_fingerprint text;lineage_sha256 text;
BEGIN
 IF current_user<>'${FORMAL_PERSON_IDENTITY_OWNER}' OR row_org IS NULL OR target_case IS NULL
  OR prior_org IS DISTINCT FROM row_org::text OR prior_case IS DISTINCT FROM target_case::text THEN RETURN NULL; END IF;
 PERFORM set_config('ue.person_identity_org',row_org::text,true);
 PERFORM set_config('ue.person_identity_case',target_case::text,true);
 SELECT g.represented_member_user_id,g.grievant_id,(g.source_system IS NOT NULL OR g.external_case_id IS NOT NULL),${casePersonSourceDigestSql('g')}
  INTO canonical,legacy,imported,source_fingerprint FROM public.grievances g WHERE g.organization_id=row_org AND g.id=target_case;
 source_found:=FOUND;
 IF source_found THEN
  IF proposed_legacy IS NOT NULL AND proposed_legacy IS DISTINCT FROM legacy THEN reason:='invalid_identity';consistent:=false; END IF;
 ELSE
  SELECT member_id INTO canonical FROM public.claims WHERE organization_id=row_org AND claim_id=target_case;
  source_found:=FOUND;legacy:=proposed_legacy;
 END IF;
 <<resolution>> BEGIN
  IF NOT source_found THEN reason:='invalid_identity';consistent:=false;EXIT resolution; END IF;
  IF reason IS NOT NULL THEN EXIT resolution; END IF;
  IF source_fingerprint IS NOT NULL THEN
   SELECT effective.result,effective.lineage_sha256 INTO reconciled,lineage_sha256 FROM (${effectiveCasePersonRecordSql('row_org','target_case')}) effective;
   IF FOUND THEN
    IF (reconciled->>'sourceFingerprint') IS DISTINCT FROM source_fingerprint THEN reason:='person_identity_requires_review';consistent:=false;EXIT resolution; END IF;
    canonical:=(reconciled->>'targetUserId');legacy:=((reconciled->>'targetDirectoryId'))::uuid;imported:=true;reconciliation_applied:=true;
   END IF;
  END IF;
  IF canonical IS NOT NULL AND (length(canonical) NOT BETWEEN 1 AND 255 OR canonical<>btrim(canonical) OR canonical~'[[:cntrl:]]')
   THEN reason:='invalid_identity';consistent:=false;EXIT resolution; END IF;
  candidate:=coalesce(canonical,legacy::text);
  PERFORM set_config('ue.person_identity_canonical',coalesce(candidate,''),true);
  PERFORM set_config('ue.person_identity_legacy',coalesce(legacy::text,''),true);
  SELECT count(*),coalesce(bool_and(status='active' AND deleted_at IS NULL),false)
   INTO directory_count,directory_live FROM public.organization_members WHERE organization_id=row_org AND user_id=candidate;
  SELECT EXISTS(SELECT FROM public.organization_members WHERE id=legacy AND (organization_id<>row_org OR user_id<>candidate)) INTO collision;
  IF canonical IS NOT NULL THEN
   IF directory_count>1 THEN reason:='ambiguous_directory_identity';consistent:=false;EXIT resolution; END IF;
   IF legacy IS NOT NULL AND NOT ${canonicalBusinessPersonSql('row_org','canonical','legacy','NOT imported')}
    THEN reason:='conflicting_legacy_identity';consistent:=false;EXIT resolution; END IF;
   basis:=CASE WHEN reconciliation_applied THEN 'governed_reconciliation' ELSE 'explicit_canonical' END;
  ELSE
   IF legacy IS NULL OR imported THEN reason:='unresolved_business_reference';EXIT resolution; END IF;
   IF collision THEN reason:='conflicting_legacy_identity';EXIT resolution; END IF;
   IF directory_count>1 THEN reason:='ambiguous_directory_identity';EXIT resolution; END IF;
   IF directory_count<>1 OR NOT directory_live THEN reason:='unresolved_business_reference';EXIT resolution; END IF;
   basis:='verified_legacy_canonical';canonical:=legacy::text;
  END IF;
  current_standing:=true; -- structural result only; the admitted caller checks live canonical standing.
 END resolution;
 IF basis='unresolved' THEN reason:='person_identity_requires_review';consistent:=false;current_standing:=false; END IF;
 answer:=jsonb_build_object('consistent',consistent,'canonicalUserId',CASE WHEN basis<>'unresolved' THEN canonical ELSE NULL END,
  'basis',basis,'reason',reason,'identityLineageSha256',lineage_sha256);
 PERFORM set_config('ue.person_identity_org',coalesce(prior_org,''),true);
 PERFORM set_config('ue.person_identity_case',coalesce(prior_case,''),true);
 PERFORM set_config('ue.person_identity_canonical',coalesce(prior_canonical,''),true);
 PERFORM set_config('ue.person_identity_legacy',coalesce(prior_legacy,''),true);
 RETURN answer;
END;
`


/** Session-bound projection. Machine callers use only the private structural source after
 * their own exact source/purpose admission, then their existing live recipient verifier. */
export const FORMAL_PERSON_IDENTITY_BODY = `
#variable_conflict use_variable
DECLARE answer jsonb;canonical text;standing boolean:=false;
 prior_org text:=current_setting('ue.person_identity_org',true);
 prior_case text:=current_setting('ue.person_identity_case',true);
BEGIN
 IF nullif(current_setting('app.current_user_id',true),'') IS NULL OR row_org IS NULL OR target_case IS NULL
  OR user_management.auth_business_org_authorized(row_org,NULL::text[]) IS NOT TRUE THEN RETURN NULL; END IF;
 PERFORM set_config('ue.person_identity_org',row_org::text,true);
 PERFORM set_config('ue.person_identity_case',target_case::text,true);
 IF ${FORMAL_PERSON_READ_FUNCTION}(row_org,target_case) IS NOT TRUE THEN
  PERFORM set_config('ue.person_identity_org',coalesce(prior_org,''),true);
  PERFORM set_config('ue.person_identity_case',coalesce(prior_case,''),true);
  RETURN NULL;
 END IF;
 answer:=${FORMAL_PERSON_SOURCE_FUNCTION}(row_org,target_case,proposed_legacy);
 IF answer IS NOT NULL THEN
  canonical:=(answer->>'canonicalUserId');
  IF canonical IS NOT NULL AND (answer->>'basis')<>'unresolved' THEN
   SELECT count(*)=1 AND coalesce(bool_and(m.member_active AND m.user_active AND m.lifecycle_state='active'),false)
    INTO standing FROM user_management.ue_authority_membership_rows(row_org,ARRAY[canonical]) m;
  END IF;
  answer:=jsonb_build_object('consistent',answer->'consistent','principalUserId',CASE WHEN standing THEN canonical ELSE NULL END,
   'knownCanonicalUserId',canonical,'basis',(answer->>'basis'),'currentCanonicalStanding',standing,'identityLineageSha256',answer->'identityLineageSha256',
   'reason',CASE WHEN canonical IS NULL THEN (answer->>'reason') WHEN standing THEN NULL ELSE 'canonical_standing_not_current' END);
 END IF;
 PERFORM set_config('ue.person_identity_org',coalesce(prior_org,''),true);
 PERFORM set_config('ue.person_identity_case',coalesce(prior_case,''),true);
 RETURN answer;
END;
`

/** Fresh installation only. The preserving 0117 upgrade must attest its complete predecessor
 * before installing this program; presence/name alone never authorizes replacement.
 */
export function compileFormalPersonIdentitySql():string {
 const owner=FORMAL_PERSON_IDENTITY_OWNER
 const org="organization_id::text=nullif(current_setting('ue.person_identity_org',true),'')"
 const caseId="nullif(current_setting('ue.person_identity_case',true),'')"
 const candidate="nullif(current_setting('ue.person_identity_canonical',true),'')"
 const legacy="nullif(current_setting('ue.person_identity_legacy',true),'')"
 return `DO $ue_person$ BEGIN
  IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN ('ue_case_represented_identity_v1','ue_case_person_source_v1','ue_case_person_projection_read_v1','ue_case_primary_mirror_authorized_v1'))
   THEN RAISE EXCEPTION 'Existing formal person identity requires exact reconciliation'; END IF;
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='${owner}' AND NOT(rolsuper OR rolbypassrls OR rolcanlogin OR rolinherit OR rolcreatedb OR rolcreaterole))
   OR has_schema_privilege('${owner}','public','CREATE') THEN RAISE EXCEPTION 'Bounded canonical identity owner required'; END IF;
 END $ue_person$;
 GRANT USAGE ON SCHEMA public TO ${owner};
 GRANT SELECT(id,organization_id,represented_member_user_id,grievant_id,source_system,external_case_id,created_by,created_at,has_legal_implications,is_confidential) ON public.grievances TO ${owner};
 GRANT SELECT(id,claim_id,organization_id,member_id,status,metadata,created_at) ON public.claims TO ${owner};
 GRANT SELECT(justification,approved_by) ON public.ue_authority_mandates TO ${owner};
 GRANT SELECT(id,organization_id,user_id,status,deleted_at) ON public.organization_members TO ${owner};
 GRANT SELECT(id,organization_id,operation,result,created_at,actor,request_hash) ON public.ue_authority_requests TO ${owner};
 CREATE POLICY ue_person_identity_finalized ON public.ue_authority_requests FOR SELECT TO ${owner}
  USING(operation='${CASE_PERSON_REVIEW_OPERATION}' AND ${org} AND (result->>'caseKind')='grievance' AND (result->>'caseId')=${caseId} AND (result->>'phase')='finalized');
 CREATE POLICY ue_person_identity_source ON public.grievances FOR SELECT TO ${owner} USING (${org} AND id::text=${caseId});
 CREATE POLICY ue_person_identity_source ON public.claims FOR SELECT TO ${owner} USING (${org} AND claim_id::text=${caseId});
 CREATE POLICY ue_person_identity_directory ON public.organization_members FOR SELECT TO ${owner}
  USING ((${org} AND user_id=${candidate}) OR (id::text=${legacy} AND ${caseId} IS NOT NULL));
 GRANT CREATE ON SCHEMA public TO ${owner};
 CREATE FUNCTION ${FORMAL_PERSON_SOURCE_FUNCTION}(${FORMAL_PERSON_IDENTITY_ARGUMENTS}) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $ue_person$${FORMAL_PERSON_SOURCE_BODY}$ue_person$;
 ALTER FUNCTION ${FORMAL_PERSON_SOURCE_SIGNATURE} OWNER TO ${owner};
 REVOKE ALL ON FUNCTION ${FORMAL_PERSON_SOURCE_SIGNATURE} FROM PUBLIC,union_eyes_runtime,union_eyes_system,ue_v2_owner;
 CREATE FUNCTION ${FORMAL_PERSON_READ_FUNCTION}(row_org uuid,target_case_id uuid) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $ue_person_read$${FORMAL_PERSON_READ_BODY}$ue_person_read$;
 ALTER FUNCTION ${FORMAL_PERSON_READ_SIGNATURE} OWNER TO ${owner};
 REVOKE ALL ON FUNCTION ${FORMAL_PERSON_READ_SIGNATURE} FROM PUBLIC,union_eyes_runtime,union_eyes_system,ue_v2_owner;
 CREATE FUNCTION ${FORMAL_PERSON_MIRROR_FUNCTION}(row_org uuid,target_case_id uuid) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $ue_person_mirror$${FORMAL_PERSON_MIRROR_BODY}$ue_person_mirror$;
 ALTER FUNCTION ${FORMAL_PERSON_MIRROR_SIGNATURE} OWNER TO ${owner};
 REVOKE ALL ON FUNCTION ${FORMAL_PERSON_MIRROR_SIGNATURE} FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION ${FORMAL_PERSON_MIRROR_SIGNATURE} TO union_eyes_runtime,ue_v2_owner;
 CREATE FUNCTION ${FORMAL_PERSON_IDENTITY_FUNCTION}(${FORMAL_PERSON_IDENTITY_ARGUMENTS}) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $ue_person$${FORMAL_PERSON_IDENTITY_BODY}$ue_person$;
 ALTER FUNCTION ${FORMAL_PERSON_IDENTITY_SIGNATURE} OWNER TO ${owner};
 REVOKE ALL ON FUNCTION ${FORMAL_PERSON_IDENTITY_SIGNATURE} FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION ${FORMAL_PERSON_IDENTITY_SIGNATURE} TO union_eyes_runtime,ue_v2_owner;
 REVOKE CREATE ON SCHEMA public FROM ${owner};`
}

export const FORMAL_PERSON_IDENTITY_CATALOG_QUERY=`SELECT p.oid::text AS oid,p.proname,p.prosrc,p.prosecdef,p.provolatile,p.proparallel,
 p.proleakproof,p.proretset,p.proisstrict,p.prokind,p.procost,p.prorows,p.prosupport::text AS support,p.provariadic::text AS variadic,
 p.proargmodes IS NULL AS no_argument_modes,p.proallargtypes IS NULL AS no_all_argument_types,p.proargnames::text[] AS argument_names,
 p.proargtypes::text AS argument_types,p.pronargdefaults,
 pg_get_function_identity_arguments(p.oid) AS arguments,pg_get_expr(p.proargdefaults,0) AS defaults,
 p.prorettype::regtype::text AS returns,l.lanname AS language,pg_get_userbyid(p.proowner) AS owner,p.proconfig,
 has_schema_privilege('${FORMAL_PERSON_IDENTITY_OWNER}','public','USAGE') AS reader_usage,
 has_schema_privilege('${FORMAL_PERSON_IDENTITY_OWNER}','public','CREATE') AS reader_create,
 has_schema_privilege('${FORMAL_PERSON_IDENTITY_OWNER}','public','USAGE WITH GRANT OPTION') AS reader_grant_option,
 has_function_privilege('public',p.oid,'EXECUTE') AS public_execute,
 has_function_privilege('union_eyes_runtime',p.oid,'EXECUTE') AS runtime_execute,
 has_function_privilege('union_eyes_system',p.oid,'EXECUTE') AS system_execute,
 has_function_privilege('ue_v2_owner',p.oid,'EXECUTE') AS installer_execute,
 NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE
  a.grantee NOT IN(p.proowner,(SELECT oid FROM pg_roles WHERE rolname='union_eyes_runtime'),(SELECT oid FROM pg_roles WHERE rolname='ue_v2_owner'))
  OR (a.is_grantable AND a.grantee<>p.proowner)) AS exact_acl
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang
 WHERE n.nspname='public' AND p.proname='ue_case_represented_identity_v1' ORDER BY p.oid`

export interface BoundedCaseIdentityFunctionProfile {name:string;body:string;arguments:string;argumentNames:readonly string[];defaultCount:number;defaults:string|null;argumentTypes?:string;returns?:string}
export function boundedCaseIdentityFunctionViolations(rows:Record<string,unknown>[],expected:BoundedCaseIdentityFunctionProfile):string[]{
 const r=rows[0]
 if(rows.length!==1||!r||r.proname!==expected.name||r.prosrc!==expected.body||r.owner!==FORMAL_PERSON_IDENTITY_OWNER
  ||r.prosecdef!==true||r.provolatile!=='v'||r.proparallel!=='u'||r.proleakproof!==false||r.proretset!==false||r.proisstrict!==false
  ||r.prokind!=='f'||r.procost!==100||r.prorows!==0||r.support!=='-'||r.variadic!=='0'
  ||r.no_argument_modes!==true||r.no_all_argument_types!==true||JSON.stringify(r.argument_names)!==JSON.stringify(expected.argumentNames)
  ||r.argument_types!==(expected.argumentTypes??'2950 2950 2950')||r.arguments!==expected.arguments
  ||r.pronargdefaults!==expected.defaultCount||r.defaults!==expected.defaults||r.returns!==(expected.returns??'jsonb')||r.language!=='plpgsql'
  ||JSON.stringify(r.proconfig)!==JSON.stringify(['search_path=pg_catalog'])
  ||r.reader_usage!==true||r.reader_create!==false||r.reader_grant_option!==false
  ||r.public_execute!==false||r.runtime_execute!==true||r.system_execute!==false||r.installer_execute!==true||r.exact_acl!==true)
  return [expected.name+': exact source/metadata/owner/ACL/default differs']
 return []
}
export function formalPersonIdentityViolations(rows:Record<string,unknown>[]):string[]{
 return boundedCaseIdentityFunctionViolations(rows,{name:'ue_case_represented_identity_v1',body:FORMAL_PERSON_IDENTITY_BODY,
  arguments:'row_org uuid, target_case uuid, proposed_legacy uuid',argumentNames:['row_org','target_case','proposed_legacy'],defaultCount:1,defaults:'NULL::uuid'})
}

/** The private helper has the same exact language/header/argument geometry, but only its
 * existing NOLOGIN owner can execute it; installer/runtime/system/public cannot. */
export const FORMAL_PERSON_SOURCE_CATALOG_QUERY=FORMAL_PERSON_IDENTITY_CATALOG_QUERY
 .replace("p.proname='ue_case_represented_identity_v1'", "p.proname='ue_case_person_source_v1'")
 .replace("a.grantee NOT IN(p.proowner,(SELECT oid FROM pg_roles WHERE rolname='union_eyes_runtime'),(SELECT oid FROM pg_roles WHERE rolname='ue_v2_owner'))",'a.grantee<>p.proowner')
 .replace("has_function_privilege('ue_v2_owner',p.oid,'EXECUTE') AS installer_execute,","has_function_privilege('ue_v2_owner',p.oid,'EXECUTE') AS installer_execute, (has_function_privilege('ue_v2_owner',p.oid,'EXECUTE')=pg_has_role('ue_v2_owner',p.proowner,'USAGE')) AS installer_only_inherited_owner,")
export function formalPersonSourceViolations(rows:Record<string,unknown>[]):string[]{
 if(rows.some(r=>r.runtime_execute!==false||r.installer_only_inherited_owner!==true))return ['ue_case_person_source_v1: private execution boundary differs']
 return boundedCaseIdentityFunctionViolations(rows.map(r=>({...r,runtime_execute:true,installer_execute:true})),{
  name:'ue_case_person_source_v1',body:FORMAL_PERSON_SOURCE_BODY,arguments:'row_org uuid, target_case uuid, proposed_legacy uuid',
  argumentNames:['row_org','target_case','proposed_legacy'],defaultCount:1,defaults:'NULL::uuid'})
}

export const FORMAL_PERSON_READ_CATALOG_QUERY=FORMAL_PERSON_SOURCE_CATALOG_QUERY.replace("p.proname='ue_case_person_source_v1'","p.proname='ue_case_person_projection_read_v1'")
export function formalPersonReadViolations(rows:Record<string,unknown>[]):string[]{
 if(rows.some(r=>r.runtime_execute!==false||r.installer_only_inherited_owner!==true))return ['ue_case_person_projection_read_v1: private execution boundary differs']
 return boundedCaseIdentityFunctionViolations(rows.map(r=>({...r,runtime_execute:true,installer_execute:true})),{
  name:'ue_case_person_projection_read_v1',body:FORMAL_PERSON_READ_BODY,arguments:'row_org uuid, target_case_id uuid',argumentNames:['row_org','target_case_id'],
  argumentTypes:'2950 2950',returns:'boolean',defaultCount:0,defaults:null})
}

/** The mirror purpose reveals a boolean only; private structural execution stays closed. */
export const FORMAL_PERSON_MIRROR_CATALOG_QUERY=FORMAL_PERSON_IDENTITY_CATALOG_QUERY.replace("p.proname='ue_case_represented_identity_v1'","p.proname='ue_case_primary_mirror_authorized_v1'")
export function formalPersonMirrorViolations(rows:Record<string,unknown>[]):string[]{
 return boundedCaseIdentityFunctionViolations(rows,{
  name:'ue_case_primary_mirror_authorized_v1',body:FORMAL_PERSON_MIRROR_BODY,arguments:'row_org uuid, target_case_id uuid',
  argumentNames:['row_org','target_case_id'],argumentTypes:'2950 2950',returns:'boolean',defaultCount:0,defaults:null})
}
