/** Source-derived preserving0107 programme. No observed body/ACL becomes authority. */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { physicalQuarantineAnchorDescriptor, sourceQuarantinedPhysicalDescriptor } from './union-eyes-current-security-preimage'
import { projectCurrentCompilerSecurity, type CurrentFunctionDescriptor } from './union-eyes-current-security-contract'
import { compileGuardFunction } from '../../../apps/union-eyes/db/auth/physical-guard-catalog'
import { NOTIFICATION_PROVIDER_LEGACY_GUARDS } from '../../../apps/union-eyes/db/auth/notification-provider-legacy-guard'
import { compileNotificationProviderIdentitySql, NOTIFICATION_PROVIDER_FUNCTION, NOTIFICATION_PROVIDER_CATALOG_QUERY,
  NOTIFICATION_PROVIDER_POLICY, NOTIFICATION_PROVIDER_POLICY_EXPRESSION, NOTIFICATION_PROVIDER_GUARD } from '../../../apps/union-eyes/db/auth/notification-provider-identity'
import { CASE_AUTHORITY_READER_ROLE } from '../../../apps/union-eyes/db/auth/case-authority-reader-schema'
const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'"
const ownerToken = '__MIGRATION_SOURCE_OWNER__'
const metadata = `jsonb_build_object('schema',item->>'schema','name',f.proname,'signature',item->>'signature',
  'owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
  'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,
  'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
  'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),
  'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(source_argument.argument_type_oid,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) AS source_argument(argument_type_oid))),
  'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig))`
/** Every source descriptor field and exact ACL set is checked, including overloads. */
const descriptorCheck = `
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND THEN RAISE EXCEPTION 'Base integrity required function source is absent: %',item->>'signature'; END IF;
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN
    RAISE EXCEPTION 'Base integrity function overload preimage differs: %',item->>'signature'; END IF;
  observed_metadata:=${metadata};
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb)
    INTO observed_acl FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  accepted:=false;
  FOR wanted IN SELECT value FROM jsonb_array_elements(profiles) LOOP
    IF wanted->>'owner'='${ownerToken}' THEN wanted:=jsonb_set(wanted,'{owner}',to_jsonb(current_user::text)); END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN grant_entry->>'role'='${ownerToken}' THEN current_user::text ELSE grant_entry->>'role' END,
      'grantable',(grant_entry->>'grantable')::boolean)),'[]'::jsonb) INTO wanted_acl FROM jsonb_array_elements(wanted->'executeAcl') grant_entry;
    IF observed_metadata=(wanted-'executeAcl') AND jsonb_array_length(observed_acl)=jsonb_array_length(wanted_acl)
      AND observed_acl @> wanted_acl AND wanted_acl @> observed_acl THEN accepted:=true; EXIT; END IF;
  END LOOP;
  IF NOT accepted THEN RAISE EXCEPTION 'Base integrity exact function source/metadata/ACL preimage differs: %',item->>'signature'; END IF;
`
function canonicalDescriptor(body: string, name: string) {
  return projectCurrentCompilerSecurity(compileGuardFunction({name,body,returns:'trigger',args:'',volatility:'v',language:'plpgsql',path:'pg_catalog,public',callable:false}))
}
export async function compileBaseIntegrityFunctionPreflightSql(root: string) {
  const references = [...NOTIFICATION_PROVIDER_LEGACY_GUARDS[0].references,
    {path:'apps/union-eyes/db/migrations-platform/0046_row_integrity.sql',sha256:'9876831873efefa3b03d778841b9951a00d0f4762c41054c4ac27328385ee284'}]
  const specs: {original:CurrentFunctionDescriptor;quarantined:CurrentFunctionDescriptor;canonical:CurrentFunctionDescriptor;body:string}[]=[]
  for (const reference of references) {
    const source=readFileSync(path.join(root,reference.path),'utf8')
    if(createHash('sha256').update(source).digest('hex')!==reference.sha256)throw new Error('Immutable base integrity source differs: '+reference.path)
    const projected=await projectCurrentCompilerSecurity([source],ownerToken,{immutableReferenceOnly:true})
    const name=reference.path.includes('/0032_')?'notification_delivery_log_provider_owner':'ue_employers_parent_same_organization'
    const original=projected.functions.find(fn=>fn.name===name)
    if(!original)throw new Error('Exact released base function required')
    const match=source.match(new RegExp('CREATE OR REPLACE FUNCTION public\\.'+name+'\\(\\)[\\s\\S]*?AS \\$\\$([\\s\\S]*?)\\$\\$;'))
    if(!match)throw new Error('Exact released base body boundary required')
    const body=match[1],canonical=(await canonicalDescriptor(body,name)).functions[0]
    specs.push({original,quarantined:sourceQuarantinedPhysicalDescriptor(original),canonical,body})
  }
  const anchor=await physicalQuarantineAnchorDescriptor()
  return `DO $base_integrity_function_preflight$
  DECLARE anchor jsonb:=${literal(JSON.stringify(anchor))}::jsonb; expected jsonb:=${literal(JSON.stringify(specs))}::jsonb;
    entry jsonb; item jsonb; profiles jsonb; wanted jsonb; f record; observed_metadata jsonb; observed_acl jsonb; wanted_acl jsonb; accepted boolean;
    anchored boolean:=to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NOT NULL;
  BEGIN
    IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=anchor->>'schema' AND p.proname=anchor->>'name') THEN
      item:=anchor;profiles:=jsonb_build_array(anchor);${descriptorCheck}
      anchored:=true;
    END IF;
    FOR entry IN SELECT value FROM jsonb_array_elements(expected) LOOP
      item:=entry->'original';
      IF to_regprocedure(item->>'signature') IS NULL THEN
        IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=item->>'schema' AND p.proname=item->>'name') THEN
          RAISE EXCEPTION 'Base integrity absent exact function has an unreviewed overload: %',item->>'signature'; END IF;
        CONTINUE;
      END IF;
      profiles:=CASE WHEN anchored THEN jsonb_build_array(entry->'quarantined',entry->'canonical') ELSE jsonb_build_array(entry->'original') END;
      ${descriptorCheck}
    END LOOP;
  END $base_integrity_function_preflight$;`
}

function triggerCheck(table: string, name: string, functionNames: readonly string[], columns: readonly string[], required = false) {
  return `
  SELECT x.*,p.proname,p.pronargs,p.prorettype,n.nspname AS function_schema INTO t
    FROM pg_trigger x JOIN pg_proc p ON p.oid=x.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE x.tgrelid=to_regclass('public.${table}') AND x.tgname=${literal(name)};
  IF NOT FOUND THEN
    ${required ? "RAISE EXCEPTION 'Required base integrity trigger is absent';" : 'NULL;'}
  ELSE
    SELECT ARRAY(SELECT a.attname::text FROM unnest(t.tgattr::smallint[]) WITH ORDINALITY k(attnum,ord)
      JOIN pg_attribute a ON a.attrelid=t.tgrelid AND a.attnum=k.attnum ORDER BY k.ord) INTO actual_columns;
    IF t.function_schema<>'public' OR NOT(t.proname=ANY(ARRAY[${functionNames.map(literal).join(',')}]::text[]))
      OR t.pronargs<>0 OR t.prorettype<>'trigger'::regtype OR t.tgtype<>23 OR t.tgenabled<>'O'
      OR t.tgisinternal OR t.tgconstraint<>0 OR t.tgdeferrable OR t.tginitdeferred OR t.tgqual IS NOT NULL
      OR actual_columns IS DISTINCT FROM ARRAY[${columns.map(literal).join(',')}]::text[]
      OR octet_length(t.tgargs)<>0 OR t.tgoldtable IS NOT NULL OR t.tgnewtable IS NOT NULL THEN
      RAISE EXCEPTION 'Base integrity exact trigger preimage differs: ${table}.${name}';
    END IF;
  END IF;`
}
export function compileBaseIntegrityTriggerPreflightSql() {
  return `DO $base_integrity_trigger_preflight$ DECLARE t record; actual_columns text[]; BEGIN
    ${triggerCheck('employers','ue_employers_parent_same_organization',['ue_employers_parent_same_organization'],['parent_company_id','organization_id'])}
    ${triggerCheck('notification_delivery_log','notification_delivery_log_provider_owner',['notification_delivery_log_provider_owner',NOTIFICATION_PROVIDER_GUARD],['external_event_id','organization_id'])}
  END $base_integrity_trigger_preflight$;`
}
export async function compileNotificationProviderUpgradeSql(root: string) {
  const preflight = await compileBaseIntegrityFunctionPreflightSql(root)
  const anchor=await physicalQuarantineAnchorDescriptor(),program=compileNotificationProviderIdentitySql()
  const original=NOTIFICATION_PROVIDER_LEGACY_GUARDS[0].functions[0]
  const originalCreation=compileGuardFunction(original).join('\n')
  // The same independent source descriptor and source-projected SQL must agree.
  const projected=(await projectCurrentCompilerSecurity([program])).functions
  if(projected.length!==1||!isDeepStrictEqual(projected[0],NOTIFICATION_PROVIDER_FUNCTION))
    throw new Error('Notification provider source descriptor differs from actual producer')
  const currentTrigger=triggerCheck('notification_delivery_log','notification_delivery_log_provider_owner',[NOTIFICATION_PROVIDER_GUARD],['external_event_id','organization_id'],true)
  const checkCurrent=`
    item:=expected_current;profiles:=jsonb_build_array(expected_current);${descriptorCheck}
    SELECT * INTO observed FROM (${NOTIFICATION_PROVIDER_CATALOG_QUERY}) exact_source;
    IF NOT FOUND THEN RAISE EXCEPTION 'Notification provider current metadata is absent'; END IF;
    IF observed.rolsuper OR observed.rolbypassrls OR observed.rolcanlogin OR observed.rolinherit
      OR observed.rolcreatedb OR observed.rolcreaterole OR observed.reader_public_usage IS NOT TRUE
      OR observed.reader_public_create IS NOT FALSE OR observed.reader_public_grant_option IS NOT FALSE
      OR observed.table_owner<>'ue_v2_owner' OR observed.relrowsecurity IS NOT TRUE OR observed.relforcerowsecurity IS NOT TRUE
      OR observed.reader_select_columns IS DISTINCT FROM ARRAY['external_event_id','id','organization_id']::text[]
      OR cardinality(observed.reader_table_privileges)<>0 THEN
      RAISE EXCEPTION 'Notification provider protected reader/grant source differs';
    END IF;
    policy_rows:=observed.reader_policies;
    IF jsonb_array_length(policy_rows)<>1 OR policy_rows->0->>'name'<>${literal(NOTIFICATION_PROVIDER_POLICY)}
      OR policy_rows->0->>'command'<>'r' OR (policy_rows->0->>'permissive')::boolean IS NOT TRUE
      OR policy_rows->0->>'check' IS NOT NULL
      OR policy_rows->0->'roles' IS DISTINCT FROM ${literal(JSON.stringify([CASE_AUTHORITY_READER_ROLE]))}::jsonb THEN
      RAISE EXCEPTION 'Notification provider exact private policy metadata differs';
    END IF;
    IF EXISTS(SELECT FROM pg_policy WHERE polrelid='public.notification_delivery_log'::regclass AND polname='ue_notification_provider_expected_policy') THEN
      RAISE EXCEPTION 'Unexpected notification provider comparison policy'; END IF;
    CREATE POLICY ue_notification_provider_expected_policy ON public.notification_delivery_log FOR SELECT TO ${CASE_AUTHORITY_READER_ROLE}
      USING (${NOTIFICATION_PROVIDER_POLICY_EXPRESSION});
    SELECT pg_get_expr(polqual,polrelid) INTO expected_qual FROM pg_policy
      WHERE polrelid='public.notification_delivery_log'::regclass AND polname='ue_notification_provider_expected_policy';
    DROP POLICY ue_notification_provider_expected_policy ON public.notification_delivery_log;
    IF policy_rows->0->>'using' IS DISTINCT FROM expected_qual THEN
      RAISE EXCEPTION 'Notification provider exact private scope differs'; END IF;
    ${currentTrigger}
  `
  return preflight + `\nDO $notification_provider_upgrade$
  DECLARE anchor jsonb:=${literal(JSON.stringify(anchor))}::jsonb; expected_current jsonb:=${literal(JSON.stringify(NOTIFICATION_PROVIDER_FUNCTION))}::jsonb;
    item jsonb; profiles jsonb; wanted jsonb; f record; t record; observed record; actual_columns text[];
    observed_metadata jsonb; observed_acl jsonb; wanted_acl jsonb; accepted boolean; policy_rows jsonb; expected_qual text; current_program boolean;
  BEGIN
    IF to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL THEN
      IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='${NOTIFICATION_PROVIDER_GUARD}')
        OR EXISTS(SELECT FROM pg_policy WHERE polrelid='public.notification_delivery_log'::regclass AND polname=${literal(NOTIFICATION_PROVIDER_POLICY)}) THEN
        RAISE EXCEPTION 'Partial canonical notification provider program refuses legacy skip'; END IF;
      RETURN;
    END IF;
    item:=anchor;profiles:=jsonb_build_array(anchor);${descriptorCheck}
    current_program:=EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='${NOTIFICATION_PROVIDER_GUARD}');
    IF current_program THEN ${checkCurrent}
    ELSE
      IF EXISTS(SELECT FROM pg_policy WHERE polrelid='public.notification_delivery_log'::regclass AND polname=${literal(NOTIFICATION_PROVIDER_POLICY)})
        OR EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid='public.notification_delivery_log'::regclass AND a.attnum<>0 AND NOT a.attisdropped
          AND has_column_privilege('${CASE_AUTHORITY_READER_ROLE}',a.attrelid,a.attnum,'SELECT'))
        OR EXISTS(SELECT FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) privilege
          WHERE has_table_privilege('${CASE_AUTHORITY_READER_ROLE}','public.notification_delivery_log',privilege)) THEN
        RAISE EXCEPTION 'Partial or widened notification provider reader state refused'; END IF;
    END IF;
    IF to_regprocedure('public.notification_delivery_log_provider_owner()') IS NULL THEN
      EXECUTE $notification_provider_original$${originalCreation}$notification_provider_original$;
    ELSE
      ALTER FUNCTION public.notification_delivery_log_provider_owner() SET search_path=pg_catalog,public;
      REVOKE ALL ON FUNCTION public.notification_delivery_log_provider_owner() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
      ALTER FUNCTION public.notification_delivery_log_provider_owner() OWNER TO ue_v2_owner;
    END IF;
    IF current_program THEN RETURN; END IF;
    EXECUTE $notification_provider_program$${program}$notification_provider_program$;
    ${checkCurrent}
  END $notification_provider_upgrade$;`
}
