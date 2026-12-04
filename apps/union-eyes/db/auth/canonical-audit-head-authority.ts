/** Fixed-purpose canonical audit hash reader. No audit identity or metadata is returned. */
export const CANONICAL_AUDIT_HEAD_OWNER = 'nzila_auth_org_authority_reader'
export const CANONICAL_AUDIT_HEAD_FUNCTION = 'public.ue_canonical_audit_chain_head'
export const CANONICAL_AUDIT_HEAD_ARGUMENTS = 'row_org uuid'
export const CANONICAL_AUDIT_HEAD_BODY = `
DECLARE caller text:=coalesce(nullif(nullif(current_setting('role',true),'none'),''),session_user);
 prior_partition text:=current_setting('ue.audit_chain_head_partition',true); answer text; trusted_maintenance boolean;
BEGIN
 trusted_maintenance:=caller='ue_v2_owner' OR (caller=session_user AND EXISTS(SELECT FROM pg_roles WHERE rolname=caller AND rolsuper));
 IF caller<>'union_eyes_system' AND NOT trusted_maintenance
  AND (row_org IS NULL OR user_management.auth_business_org_authorized(row_org,NULL::text[]) IS NOT TRUE) THEN
  RAISE EXCEPTION 'AUDIT_CHAIN_HEAD_VERIFIED_PARTITION_REQUIRED' USING ERRCODE='42501';
 END IF;
 PERFORM set_config('ue.audit_chain_head_partition',coalesce(row_org::text,'platform'),true);
 SELECT a.content_hash INTO answer FROM public.audit_logs a
  WHERE a.organization_id IS NOT DISTINCT FROM row_org ORDER BY a.created_at DESC,a.id DESC LIMIT 1;
 PERFORM set_config('ue.audit_chain_head_partition',coalesce(prior_partition,''),true);
 RETURN answer;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.audit_chain_head_partition',coalesce(prior_partition,''),true);
 RAISE;
END;`
export function compileCanonicalAuditHeadSql(): string {
 const owner=CANONICAL_AUDIT_HEAD_OWNER
 return `DO $audit_head$ BEGIN
  IF NOT EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND c.relname='audit_logs' AND c.relkind='r'
    AND c.relrowsecurity AND c.relforcerowsecurity AND pg_get_userbyid(c.relowner)='ue_v2_owner')
   OR to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL
   THEN RAISE EXCEPTION 'Canonical audit table and verified authorization function required'; END IF;
  IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='ue_canonical_audit_chain_head')
   THEN RAISE EXCEPTION 'Existing audit head reader requires exact reconciliation'; END IF;
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='${owner}' AND NOT(rolsuper OR rolbypassrls OR rolcanlogin OR rolinherit OR rolcreatedb OR rolcreaterole OR rolreplication))
   OR has_schema_privilege('${owner}','public','CREATE') THEN RAISE EXCEPTION 'Bounded canonical audit reader required'; END IF;
 END $audit_head$;
 GRANT USAGE ON SCHEMA public TO ${owner};
 GRANT SELECT(id,organization_id,created_at,content_hash) ON public.audit_logs TO ${owner};
 CREATE POLICY ue_canonical_audit_chain_head_reader ON public.audit_logs FOR SELECT TO ${owner}
  USING(coalesce(organization_id::text,'platform')=nullif(current_setting('ue.audit_chain_head_partition',true),''));
 GRANT CREATE ON SCHEMA public TO ${owner};
 CREATE FUNCTION ${CANONICAL_AUDIT_HEAD_FUNCTION}(${CANONICAL_AUDIT_HEAD_ARGUMENTS}) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $audit_head$${CANONICAL_AUDIT_HEAD_BODY}$audit_head$;
 ALTER FUNCTION ${CANONICAL_AUDIT_HEAD_FUNCTION}(uuid) OWNER TO ${owner};
 REVOKE ALL ON FUNCTION ${CANONICAL_AUDIT_HEAD_FUNCTION}(uuid) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION ${CANONICAL_AUDIT_HEAD_FUNCTION}(uuid) TO union_eyes_runtime,union_eyes_system,ue_v2_owner;
 REVOKE CREATE ON SCHEMA public FROM ${owner};`
}

export const CANONICAL_AUDIT_HEAD_CATALOG_QUERY = `SELECT p.proname AS name,p.prosrc AS body,
 pg_get_function_identity_arguments(p.oid) AS args,p.prorettype::regtype::text AS returns,
 pg_get_userbyid(p.proowner) AS owner,p.prosecdef,p.provolatile,p.proleakproof,p.proretset,p.proisstrict,
 p.proparallel,p.prokind,p.procost,p.prorows,p.provariadic::text,p.prosupport::text,
 p.pronargdefaults,pg_get_expr(p.proargdefaults,0) AS defaults,p.proargnames,p.proargmodes,
 l.lanname AS language,p.proconfig,
 EXISTS(SELECT FROM pg_roles r WHERE r.oid=p.proowner AND NOT(r.rolsuper OR r.rolbypassrls OR r.rolcanlogin OR r.rolinherit OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)) AS owner_closed,
 has_schema_privilege(p.proowner,'public','USAGE') AS reader_public_usage,
 has_schema_privilege(p.proowner,'public','CREATE') AS reader_public_create,
 has_schema_privilege(p.proowner,'public','USAGE WITH GRANT OPTION') AS reader_public_grant_option,
 ARRAY(SELECT CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END::text
  FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.privilege_type='EXECUTE' ORDER BY 1) AS callers,
 NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
  WHERE a.privilege_type<>'EXECUTE' OR (a.is_grantable AND a.grantee<>p.proowner)) AS no_grant_options
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang
 WHERE n.nspname='public' AND p.proname='ue_canonical_audit_chain_head' ORDER BY p.oid`
export function canonicalAuditHeadViolations(rows: Record<string,unknown>[]): string[] {
 const row=rows[0]
 const expectedCallers=[CANONICAL_AUDIT_HEAD_OWNER,'ue_v2_owner','union_eyes_runtime','union_eyes_system'].sort()
 if(rows.length!==1 || row.name!=='ue_canonical_audit_chain_head' || row.body!==CANONICAL_AUDIT_HEAD_BODY
  || row.args!==CANONICAL_AUDIT_HEAD_ARGUMENTS || row.returns!=='text' || row.owner!==CANONICAL_AUDIT_HEAD_OWNER
  || row.prosecdef!==true || row.provolatile!=='v' || row.proleakproof!==false || row.proretset!==false || row.proisstrict!==false
  || row.language!=='plpgsql' || JSON.stringify(row.proconfig)!==JSON.stringify(['search_path=pg_catalog'])
  || row.proparallel!=='u' || row.prokind!=='f' || Number(row.procost)!==100 || Number(row.prorows)!==0
  || row.provariadic!=='0' || row.prosupport!=='-' || row.pronargdefaults!==0 || row.defaults!==null
  || JSON.stringify(row.proargnames)!==JSON.stringify(['row_org']) || row.proargmodes!==null
  || row.owner_closed!==true || row.reader_public_usage!==true || row.reader_public_create!==false
  || row.reader_public_grant_option!==false || row.no_grant_options!==true
  || JSON.stringify(row.callers)!==JSON.stringify(expectedCallers))return ['canonical audit hash reader differs from bounded source']
 return []
}

/** The trigger runs as the existing closed reader so every legitimate audited
 * purpose writer is checked without receiving a new hash-read capability.
 * current_user is the definer here: maintenance authority must come from the
 * outer SET ROLE/session_user, using the same trusted convention as the head.
 * A caller-supplied setting never supplies authority or a claimed chain head.
 */
export const CANONICAL_AUDIT_CHAIN_GUARD_FUNCTION = 'public.ue_audit_guard_chain_predecessor'
export const CANONICAL_AUDIT_CHAIN_GUARD_TRIGGER = 'ue_audit_chain_predecessor_guard'
export const CANONICAL_AUDIT_CHAIN_GUARD_BODY = `
DECLARE caller text:=coalesce(nullif(nullif(current_setting('role',true),'none'),''),session_user);
 prior_partition text:=current_setting('ue.audit_chain_head_partition',true); complete_head text;
BEGIN
 IF TG_WHEN<>'BEFORE' OR TG_LEVEL<>'ROW' OR TG_OP<>'INSERT' OR TG_NARGS<>0
  OR TG_TABLE_SCHEMA<>'public' OR TG_TABLE_NAME<>'audit_logs'
  OR TG_RELID IS DISTINCT FROM to_regclass('public.audit_logs')
  OR TG_NAME<>'ue_audit_chain_predecessor_guard' THEN
  RAISE EXCEPTION 'AUDIT_CHAIN_REAL_INSERT_CONTEXT_REQUIRED' USING ERRCODE='42501';
 END IF;
 IF caller='ue_v2_owner' OR (caller=session_user AND EXISTS(SELECT FROM pg_roles WHERE rolname=caller AND rolsuper)) THEN RETURN NEW; END IF;
 -- A repeatable-read snapshot cannot see a predecessor committed while it
 -- waits on the partition lock. SERIALIZABLE retains PostgreSQL SSI/retries.
 IF current_setting('transaction_isolation') NOT IN('read committed','read uncommitted','serializable') THEN
  RAISE EXCEPTION 'AUDIT_CHAIN_REPEATABLE_READ_REFUSED' USING ERRCODE='23514';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('audit_logs:'||coalesce(NEW.organization_id::text,'platform'),0));
 PERFORM set_config('ue.audit_chain_head_partition',coalesce(NEW.organization_id::text,'platform'),true);
 SELECT a.content_hash INTO complete_head FROM public.audit_logs a
  WHERE a.organization_id IS NOT DISTINCT FROM NEW.organization_id ORDER BY a.created_at DESC,a.id DESC LIMIT 1;
 PERFORM set_config('ue.audit_chain_head_partition',coalesce(prior_partition,''),true);
 IF NEW.previous_hash IS DISTINCT FROM complete_head THEN
  RAISE EXCEPTION 'AUDIT_CHAIN_PREDECESSOR_REQUIRED' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.audit_chain_head_partition',coalesce(prior_partition,''),true);
 RAISE;
END;`
export function compileCanonicalAuditChainGuardSql(): string {
 const owner=CANONICAL_AUDIT_HEAD_OWNER
 return `GRANT CREATE ON SCHEMA public TO ${owner};
 CREATE FUNCTION ${CANONICAL_AUDIT_CHAIN_GUARD_FUNCTION}() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $audit_guard$${CANONICAL_AUDIT_CHAIN_GUARD_BODY}$audit_guard$;
 ALTER FUNCTION ${CANONICAL_AUDIT_CHAIN_GUARD_FUNCTION}() OWNER TO ${owner};
 REVOKE ALL ON FUNCTION ${CANONICAL_AUDIT_CHAIN_GUARD_FUNCTION}() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION ${CANONICAL_AUDIT_CHAIN_GUARD_FUNCTION}() TO ue_v2_owner;
 REVOKE CREATE ON SCHEMA public FROM ${owner};
 CREATE TRIGGER ${CANONICAL_AUDIT_CHAIN_GUARD_TRIGGER} BEFORE INSERT ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION ${CANONICAL_AUDIT_CHAIN_GUARD_FUNCTION}();`
}
export function compileCanonicalAuditFamilySql(): string {
 return compileCanonicalAuditHeadSql()+'\n'+compileCanonicalAuditChainGuardSql()
}
export const CANONICAL_AUDIT_CHAIN_GUARD_CATALOG_QUERY = CANONICAL_AUDIT_HEAD_CATALOG_QUERY
 .replace("p.proname='ue_canonical_audit_chain_head'", "p.proname='ue_audit_guard_chain_predecessor'")
export const CANONICAL_AUDIT_CHAIN_TRIGGER_CATALOG_QUERY = `SELECT n.nspname AS schema,c.relname AS table_name,pg_get_userbyid(c.relowner) AS table_owner,
 t.tgname AS name,pn.nspname AS function_schema,p.proname AS function_name,t.tgtype,t.tgenabled,t.tgdeferrable,t.tginitdeferred,
 t.tgconstraint<>0 AS is_constraint,t.tgqual IS NOT NULL AS has_condition,t.tgattr::text AS columns,encode(t.tgargs,'hex') AS args_hex,
 t.tgoldtable::text AS old_table,t.tgnewtable::text AS new_table,t.tgisinternal
 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
 JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace pn ON pn.oid=p.pronamespace
 WHERE n.nspname='public' AND c.relname='audit_logs' AND t.tgname='ue_audit_chain_predecessor_guard' ORDER BY t.oid`
export function canonicalAuditChainGuardViolations(rows: Record<string,unknown>[]): string[] {
 if(rows.length!==1)return ['canonical audit predecessor guard definition required']
 const row=rows[0],headShape={...row,name:'ue_canonical_audit_chain_head',body:CANONICAL_AUDIT_HEAD_BODY,
  args:CANONICAL_AUDIT_HEAD_ARGUMENTS,returns:'text',proargnames:['row_org'],
  callers:[CANONICAL_AUDIT_HEAD_OWNER,'ue_v2_owner','union_eyes_runtime','union_eyes_system'].sort()}
 if(canonicalAuditHeadViolations([headShape]).length || row.name!=='ue_audit_guard_chain_predecessor'
  || row.body!==CANONICAL_AUDIT_CHAIN_GUARD_BODY || row.args!=='' || row.returns!=='trigger'
  || row.proargnames!==null || row.proargmodes!==null
  || JSON.stringify(row.callers)!==JSON.stringify([CANONICAL_AUDIT_HEAD_OWNER,'ue_v2_owner'].sort()))
  return ['canonical audit predecessor guard differs from bounded source']
 return []
}
export function canonicalAuditChainTriggerViolations(rows: Record<string,unknown>[]): string[] {
 const expected={schema:'public',table_name:'audit_logs',table_owner:'ue_v2_owner',name:CANONICAL_AUDIT_CHAIN_GUARD_TRIGGER,
  function_schema:'public',function_name:'ue_audit_guard_chain_predecessor',tgtype:7,tgenabled:'O',tgdeferrable:false,tginitdeferred:false,
  is_constraint:false,has_condition:false,columns:'',args_hex:'',old_table:null,new_table:null,tgisinternal:false}
 if(rows.length!==1 || Object.keys(expected).length!==Object.keys(rows[0]).length
  || Object.entries(expected).some(([key,value])=>rows[0][key]!==value))return ['canonical audit predecessor trigger differs from exact source']
 return []
}
export const CANONICAL_AUDIT_FAMILY_CATALOG_QUERY = [CANONICAL_AUDIT_HEAD_CATALOG_QUERY,CANONICAL_AUDIT_CHAIN_GUARD_CATALOG_QUERY,CANONICAL_AUDIT_CHAIN_TRIGGER_CATALOG_QUERY]
 .map((sql,index)=>`SELECT ${index} AS source_facet,to_jsonb(source_row) AS source_row FROM (${sql}) source_row`).join(' UNION ALL ')
export function canonicalAuditFamilyViolations(rows: Record<string,unknown>[]): string[] {
 if(rows.some(row=>![0,1,2].includes(row.source_facet as number)||!row.source_row||typeof row.source_row!=='object'||Array.isArray(row.source_row)))return ['complete canonical audit family catalogue transport required']
 const facet=(index:number)=>rows.filter(row=>row.source_facet===index).map(row=>row.source_row as Record<string,unknown>)
 return [...canonicalAuditHeadViolations(facet(0)),...canonicalAuditChainGuardViolations(facet(1)),...canonicalAuditChainTriggerViolations(facet(2))]
}
