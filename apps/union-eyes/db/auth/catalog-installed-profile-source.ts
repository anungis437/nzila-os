/** Fixed read-only installed-source metadata purpose. Its clock argument carries no data selector, business data, raw metadata rows or caller SQL. */
import {createHash} from 'node:crypto'
export const CATALOG_INSTALLED_PROFILE_SOURCE_PATH = 'apps/union-eyes/db/auth/catalog-installed-profile-source.ts'
export const CATALOG_INSTALLED_PROFILE_NAME = 'public.ue_catalog_installed_profile_v1'
export const CATALOG_INSTALLED_PROFILE_OBJECT_ID = 'ue_catalog_installed_profile_v1(timestamp with time zone)'
export const CATALOG_INSTALLED_PROFILE_FUNCTION = 'public.'+CATALOG_INSTALLED_PROFILE_OBJECT_ID
export const CATALOG_INSTALLED_TARGET_QUERY = `SELECT jsonb_build_object(
 'databaseOid',(SELECT oid::text FROM pg_catalog.pg_database WHERE datname=pg_catalog.current_database()),
 'serverStarted',pg_catalog.to_char(pg_catalog.pg_postmaster_start_time() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US'),
 'serverVersion',pg_catalog.current_setting('server_version_num')::int,
 'backendPid',pg_catalog.pg_backend_pid(),
 'transactionStarted',pg_catalog.to_char(pg_catalog.transaction_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US')) AS target`
export const CATALOG_INSTALLED_PROFILE_BODY = `
DECLARE target jsonb;receipt_rows bigint:=0;receipt_hash text;ledger_present boolean:=false;
 ledger_rows bigint;ledger_source text;metadata_hash text;
BEGIN
 IF observed_at IS NULL OR NOT pg_catalog.isfinite(observed_at) OR observed_at<pg_catalog.transaction_timestamp() OR observed_at>pg_catalog.clock_timestamp() THEN RETURN ROW(NULL::jsonb,'UE_FIXED_INSTALLED_SOURCE_PURPOSE/1'::text); END IF;
 ${CATALOG_INSTALLED_TARGET_QUERY.replace(' AS target', ' INTO target')};
 IF pg_catalog.to_regclass('public.ue_v2_bootstrap_receipt') IS NOT NULL THEN
  SELECT count(*) INTO receipt_rows FROM public.ue_v2_bootstrap_receipt;
  IF receipt_rows=1 THEN
   SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    'UE_RECEIPT_METADATA/1'||chr(10)||contract_version||chr(10)||source_digest||chr(10)||catalog_digest,'UTF8')),'hex')
   INTO receipt_hash FROM public.ue_v2_bootstrap_receipt WHERE singleton=true;
  END IF;
 END IF;
 ledger_present:=pg_catalog.to_regclass('drizzle.__drizzle_migrations') IS NOT NULL;
 IF ledger_present THEN
  SELECT count(*),coalesce(pg_catalog.string_agg(id::text||':'||hash||':'||coalesce(created_at::text,'<null>'),chr(10) ORDER BY id),'')
  INTO ledger_rows,ledger_source FROM drizzle.__drizzle_migrations;
  metadata_hash:=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
   'UE_INSTALLED_METADATA/1'||chr(10)||coalesce(receipt_hash,'<missing>')||chr(10)||ledger_rows::text||chr(10)||ledger_source,'UTF8')),'hex');
 END IF;
 RETURN ROW(pg_catalog.jsonb_build_object('version','UE_FIXED_INSTALLED_SOURCE_PROOF/1','target',target,
  'receiptRows',receipt_rows,'receiptDigest',receipt_hash,'ledgerPresent',ledger_present,
  'ledgerRows',ledger_rows,'metadataDigest',metadata_hash),'UE_FIXED_INSTALLED_SOURCE_PURPOSE/1'::text);
END;`

/** RECORD with an explicit column definition blocks scalar SQL inlining. The
 * VOLATILE context argument also blocks immutable constant folding and set-returning
 * SQL inlining before CASE admission. It carries no selector or caller SQL. */
const bodySha256=createHash('sha256').update(CATALOG_INSTALLED_PROFILE_BODY).digest('hex')
const fixedMetadataRelationGuard=(schema:string,table:string,owner:string,columns:readonly string[])=>`NOT EXISTS(
 SELECT FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='${schema}' AND c.relname='${table}' AND NOT(
  c.relkind='r' AND pg_catalog.pg_get_userbyid(c.relowner)='${owner}' AND NOT c.relrowsecurity AND NOT c.relforcerowsecurity AND NOT c.relhasrules
  AND c.relam=(SELECT oid FROM pg_catalog.pg_am WHERE amname='heap' AND amtype='t')
  AND ARRAY(SELECT a.attname::text||':'||a.atttypid::text||':'||a.atttypmod::text FROM pg_catalog.pg_attribute a
    WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum)=ARRAY[${columns.map(column=>"'"+column+"'").join(',')}]::text[]
 ))`
export const CATALOG_INSTALLED_PROFILE_QUERY = `SELECT CASE WHEN EXISTS(
 SELECT FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
 JOIN pg_catalog.pg_language l ON l.oid=p.prolang
 WHERE n.nspname='public' AND p.proname='ue_catalog_installed_profile_v1'
 AND (SELECT count(*) FROM pg_catalog.pg_proc same JOIN pg_catalog.pg_namespace ns ON ns.oid=same.pronamespace
   WHERE ns.nspname='public' AND same.proname='ue_catalog_installed_profile_v1')=1
 AND ${fixedMetadataRelationGuard('public','ue_v2_bootstrap_receipt','ue_v2_owner',['singleton:16:-1','contract_version:25:-1','source_digest:25:-1','catalog_digest:25:-1'])}
 AND ${fixedMetadataRelationGuard('drizzle','__drizzle_migrations','uev2admin',['id:23:-1','hash:25:-1','created_at:20:-1'])}
 AND pg_catalog.pg_get_userbyid(p.proowner)='ue_v2_owner'
 AND p.prosecdef AND p.provolatile='v' AND p.proparallel='u' AND NOT p.proleakproof AND NOT p.proretset AND NOT p.proisstrict
 AND p.prokind='f' AND p.procost=100 AND p.prorows=0 AND p.prosupport=0 AND p.provariadic=0
 AND l.lanname='plpgsql' AND p.prorettype='pg_catalog.record'::pg_catalog.regtype
 AND p.pronargs=1 AND p.proargtypes::text='1184' AND p.proargnames=ARRAY['observed_at']::text[]
 AND p.proargmodes IS NULL AND p.proallargtypes IS NULL AND p.pronargdefaults=0 AND p.proargdefaults IS NULL
 AND p.proconfig=ARRAY['search_path=pg_catalog']::text[]
 AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc,'UTF8')),'hex')='${bodySha256}'
 AND (SELECT count(*) FROM pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))))=2
 AND NOT EXISTS(SELECT FROM pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) acl
   WHERE acl.grantor<>p.proowner OR acl.privilege_type<>'EXECUTE' OR acl.is_grantable
    OR acl.grantee NOT IN(p.proowner,(SELECT oid FROM pg_catalog.pg_roles WHERE rolname='union_eyes_runtime')))
 AND EXISTS(SELECT FROM pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) acl
   WHERE acl.grantee=p.proowner AND acl.privilege_type='EXECUTE')
 AND EXISTS(SELECT FROM pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) acl
   JOIN pg_catalog.pg_roles runtime ON runtime.oid=acl.grantee WHERE runtime.rolname='union_eyes_runtime' AND acl.privilege_type='EXECUTE')
) THEN (SELECT invocation.proof FROM ${CATALOG_INSTALLED_PROFILE_NAME}(pg_catalog.clock_timestamp()) AS invocation(proof jsonb,binding text) WHERE invocation.binding='UE_FIXED_INSTALLED_SOURCE_PURPOSE/1') ELSE NULL::jsonb END AS proof`

export function compileCatalogInstalledProfileSql(): string {
 return `CREATE FUNCTION ${CATALOG_INSTALLED_PROFILE_NAME}(observed_at timestamp with time zone) RETURNS record
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
 AS $ue_installed_source$${CATALOG_INSTALLED_PROFILE_BODY}$ue_installed_source$;
 ALTER FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION} OWNER TO ue_v2_owner;
 REVOKE ALL ON FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION} FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION ${CATALOG_INSTALLED_PROFILE_FUNCTION} TO union_eyes_runtime;`
}

/** Namespace/relation/column privilege checks remain independent of the function's claimed digests. */
export const CATALOG_INSTALLED_PROFILE_CATALOG_QUERY = `SELECT
 EXISTS(SELECT FROM pg_catalog.pg_namespace WHERE nspname='drizzle') AS ledger_namespace_present,
 (SELECT relation.oid FROM pg_catalog.pg_class relation JOIN pg_catalog.pg_namespace namespace ON namespace.oid=relation.relnamespace WHERE namespace.nspname='drizzle' AND relation.relname='__drizzle_migrations') IS NOT NULL AS ledger_present,
 CASE WHEN (SELECT relation.oid FROM pg_catalog.pg_class relation JOIN pg_catalog.pg_namespace namespace ON namespace.oid=relation.relnamespace WHERE namespace.nspname='public' AND relation.relname='ue_v2_bootstrap_receipt') IS NULL THEN false ELSE
  pg_catalog.has_any_column_privilege('union_eyes_runtime',(SELECT relation.oid FROM pg_catalog.pg_class relation JOIN pg_catalog.pg_namespace namespace ON namespace.oid=relation.relnamespace WHERE namespace.nspname='public' AND relation.relname='ue_v2_bootstrap_receipt'),'SELECT') OR
  pg_catalog.has_any_column_privilege('union_eyes_system',(SELECT relation.oid FROM pg_catalog.pg_class relation JOIN pg_catalog.pg_namespace namespace ON namespace.oid=relation.relnamespace WHERE namespace.nspname='public' AND relation.relname='ue_v2_bootstrap_receipt'),'SELECT') END AS application_receipt_read,
 CASE WHEN (SELECT relation.oid FROM pg_catalog.pg_class relation JOIN pg_catalog.pg_namespace namespace ON namespace.oid=relation.relnamespace WHERE namespace.nspname='drizzle' AND relation.relname='__drizzle_migrations') IS NULL THEN NULL ELSE
  pg_catalog.has_any_column_privilege('union_eyes_runtime',(SELECT relation.oid FROM pg_catalog.pg_class relation JOIN pg_catalog.pg_namespace namespace ON namespace.oid=relation.relnamespace WHERE namespace.nspname='drizzle' AND relation.relname='__drizzle_migrations'),'SELECT') OR
  pg_catalog.has_any_column_privilege('union_eyes_system',(SELECT relation.oid FROM pg_catalog.pg_class relation JOIN pg_catalog.pg_namespace namespace ON namespace.oid=relation.relnamespace WHERE namespace.nspname='drizzle' AND relation.relname='__drizzle_migrations'),'SELECT') END AS application_ledger_read,
 (SELECT jsonb_build_object('owner',pg_catalog.pg_get_userbyid(c.relowner),'kind',c.relkind::text,'rls',c.relrowsecurity,'force',c.relforcerowsecurity,'acl',c.relacl::text,
  'columns',ARRAY(SELECT a.attname::text||':'||pg_catalog.format_type(a.atttypid,a.atttypmod) FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum))
  FROM pg_catalog.pg_class c WHERE c.oid=(SELECT relation.oid FROM pg_catalog.pg_class relation JOIN pg_catalog.pg_namespace namespace ON namespace.oid=relation.relnamespace WHERE namespace.nspname='drizzle' AND relation.relname='__drizzle_migrations')) AS ledger_shape,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('grantee',CASE WHEN p.grantee=0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(p.grantee) END,
  'grantor',pg_catalog.pg_get_userbyid(p.grantor),'privilege',p.privilege_type,'grantable',p.is_grantable) ORDER BY p.grantee,p.privilege_type)
  FROM pg_catalog.pg_namespace n CROSS JOIN LATERAL pg_catalog.aclexplode(n.nspacl) p WHERE n.nspname='drizzle'),'[]'::jsonb) AS namespace_acl,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('column',a.attname,'grantee',CASE WHEN p.grantee=0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(p.grantee) END,
  'grantor',pg_catalog.pg_get_userbyid(p.grantor),'privilege',p.privilege_type,'grantable',p.is_grantable) ORDER BY a.attnum,p.grantee,p.privilege_type)
  FROM pg_catalog.pg_attribute a CROSS JOIN LATERAL pg_catalog.aclexplode(a.attacl) p
  WHERE a.attrelid=(SELECT relation.oid FROM pg_catalog.pg_class relation JOIN pg_catalog.pg_namespace namespace ON namespace.oid=relation.relnamespace WHERE namespace.nspname='drizzle' AND relation.relname='__drizzle_migrations') AND a.attnum>0 AND NOT a.attisdropped),'[]'::jsonb) AS ledger_column_acl`

export function catalogInstalledProfileViolations(rows: Record<string, unknown>[]): string[] {
 if(rows.length!==1)return ['Installed-source metadata privilege proof is incomplete']
 const row=rows[0],failures:string[]=[]
 if(row.application_receipt_read!==false)failures.push('Runtime/SYSTEM raw bootstrap receipt reads are forbidden')
 if(row.ledger_present===false){
  if(row.ledger_namespace_present!==false||!Array.isArray(row.namespace_acl)||row.namespace_acl.length||row.application_ledger_read!==null||row.ledger_shape!==null||!Array.isArray(row.ledger_column_acl)||row.ledger_column_acl.length)
   failures.push('Absent original ledger has contradictory metadata privileges')
  return failures
 }
 if(row.ledger_present!==true||row.application_ledger_read!==false)failures.push('Runtime/SYSTEM raw original ledger reads are forbidden')
 const shape=row.ledger_shape as Record<string,unknown>|null
 if(!shape||shape.owner!=='uev2admin'||shape.kind!=='r'||shape.rls!==false||shape.force!==false||shape.acl!==null||
  JSON.stringify(shape.columns)!==JSON.stringify(['id:integer','hash:text','created_at:bigint']))failures.push('Original source ledger shape/owner/table ACL differs')
 const namespace=row.namespace_acl as Array<Record<string,unknown>>
 if(!Array.isArray(namespace)||namespace.length!==3||namespace.some(value=>value.grantor!=='uev2admin'||value.grantable!==false||
  !((value.grantee==='uev2admin'&&['CREATE','USAGE'].includes(String(value.privilege)))||(value.grantee==='ue_v2_owner'&&value.privilege==='USAGE')))||
  new Set(namespace.map(value=>String(value.grantee)+':'+String(value.privilege))).size!==3)failures.push('Original ledger namespace has an unapproved privilege')
 const columns=row.ledger_column_acl as Array<Record<string,unknown>>
 if(!Array.isArray(columns)||columns.some(value=>value.grantor!=='uev2admin'||value.grantable!==false||
  !['id','hash','created_at'].includes(String(value.column))||!((value.grantee==='ue_v2_owner'&&value.privilege==='SELECT')||
   (value.grantee==='uev2admin'&&['INSERT','SELECT','UPDATE','REFERENCES'].includes(String(value.privilege))))))failures.push('Original ledger has an unapproved column privilege')
 else for(const column of ['id','hash','created_at'])if(columns.filter(value=>value.column===column&&value.grantee==='ue_v2_owner'&&value.privilege==='SELECT').length!==1)
  failures.push('Installer owner requires only its exact original-ledger SELECT columns: '+column)
 return failures
}
