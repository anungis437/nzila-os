/** Deny-only provider identity protection. It returns no foreign organization data
 * and grants no application access; the ordinary INSERT's existing RLS still applies. */
import { createHash } from 'node:crypto'
import { preservingSchemaCreateHandoff } from './installer-owner-context'
import { CASE_AUTHORITY_READER_ROLE } from './case-authority-reader-schema'
import { NOTIFICATION_PROVIDER_LEGACY_GUARDS } from './notification-provider-legacy-guard'
export const NOTIFICATION_PROVIDER_GUARD = 'notification_delivery_log_provider_owner_v2'
export const NOTIFICATION_PROVIDER_CONTEXT = 'ue.notification_provider_identity'
export const NOTIFICATION_PROVIDER_POLICY = 'ue_notification_provider_identity_reader'
export const NOTIFICATION_PROVIDER_OWNER_BODY = `
DECLARE prior_context text:=current_setting('${NOTIFICATION_PROVIDER_CONTEXT}',true);
BEGIN
  IF NEW.external_event_id IS NULL THEN RETURN NEW; END IF;
  -- A transaction snapshot fixed before waiting could miss the competing first owner.
  IF current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'notification provider identity requires READ COMMITTED' USING ERRCODE='25001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.notification-provider:'||NEW.external_event_id,0));
  PERFORM set_config('${NOTIFICATION_PROVIDER_CONTEXT}',jsonb_build_object('messageId',NEW.external_event_id)::text,true);
  IF EXISTS(SELECT FROM public.notification_delivery_log evidence
      WHERE evidence.external_event_id=NEW.external_event_id AND evidence.id IS DISTINCT FROM NEW.id
        AND evidence.organization_id IS DISTINCT FROM NEW.organization_id) THEN
    RAISE EXCEPTION 'notification provider message is already owned by another organization'
      USING ERRCODE='23505',CONSTRAINT='notification_delivery_log_provider_owner';
  END IF;
  PERFORM set_config('${NOTIFICATION_PROVIDER_CONTEXT}',COALESCE(prior_context,''),true);
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('${NOTIFICATION_PROVIDER_CONTEXT}',COALESCE(prior_context,''),true);
  RAISE;
END;
`
const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'"
/** Fresh companion constructor. Preserving upgrade validates the full source
 * preimage before invoking it; no same-name policy or partial function is adopted. */
export function compileNotificationProviderIdentitySql(): string {
  const original = NOTIFICATION_PROVIDER_LEGACY_GUARDS[0].functions[0]
  const oldDigest = createHash('sha256').update(original.body).digest('hex')
  const handoff = preservingSchemaCreateHandoff(CASE_AUTHORITY_READER_ROLE,'ue.notification_provider.install_topology')
  return `
DO $notification_provider_prerequisites$
DECLARE existing record; old_function record; columns text[];
BEGIN
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='${CASE_AUTHORITY_READER_ROLE}'
      AND NOT(rolsuper OR rolbypassrls OR rolcanlogin OR rolinherit OR rolcreatedb OR rolcreaterole))
    OR NOT has_schema_privilege('${CASE_AUTHORITY_READER_ROLE}','public','USAGE')
    OR has_schema_privilege('${CASE_AUTHORITY_READER_ROLE}','public','CREATE')
    OR has_schema_privilege('${CASE_AUTHORITY_READER_ROLE}','public','USAGE WITH GRANT OPTION') THEN
    RAISE EXCEPTION 'notification provider protected reader metadata differs';
  END IF;
  IF NOT EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname='notification_delivery_log' AND c.relkind='r'
        AND c.relrowsecurity AND c.relforcerowsecurity AND pg_get_userbyid(c.relowner)='ue_v2_owner') THEN
    RAISE EXCEPTION 'notification provider canonical table prerequisite differs';
  END IF;
  IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname='${NOTIFICATION_PROVIDER_GUARD}')
    OR EXISTS(SELECT FROM pg_policy WHERE polrelid='public.notification_delivery_log'::regclass AND polname='${NOTIFICATION_PROVIDER_POLICY}') THEN
    RAISE EXCEPTION 'partial notification provider program refused';
  END IF;
  SELECT t.*,p.proname,p.pronargs,p.prorettype,n.nspname AS function_schema INTO existing
    FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE t.tgrelid='public.notification_delivery_log'::regclass AND t.tgname='notification_delivery_log_provider_owner';
  IF FOUND THEN
    SELECT ARRAY(SELECT a.attname::text FROM unnest(existing.tgattr::smallint[]) WITH ORDINALITY k(attnum,ord)
      JOIN pg_attribute a ON a.attrelid='public.notification_delivery_log'::regclass AND a.attnum=k.attnum ORDER BY k.ord) INTO columns;
    IF existing.function_schema<>'public' OR existing.proname<>'notification_delivery_log_provider_owner'
      OR existing.pronargs<>0 OR existing.prorettype<>'trigger'::regtype OR existing.tgtype<>23
      OR existing.tgenabled<>'O' OR existing.tgisinternal OR existing.tgconstraint<>0
      OR existing.tgdeferrable OR existing.tginitdeferred OR existing.tgqual IS NOT NULL
      OR columns IS DISTINCT FROM ARRAY['external_event_id','organization_id']::text[]
      OR octet_length(existing.tgargs)<>0 OR existing.tgoldtable IS NOT NULL OR existing.tgnewtable IS NOT NULL THEN
      RAISE EXCEPTION 'notification provider released trigger preimage differs';
    END IF;
    SELECT p.*,l.lanname AS language INTO old_function FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=existing.tgfoid;
    IF old_function.pronargs<>0 OR old_function.prorettype<>'trigger'::regtype
      OR old_function.prosecdef OR old_function.proisstrict OR old_function.proleakproof OR old_function.proretset
      OR old_function.provolatile<>'v' OR old_function.language<>'plpgsql' OR old_function.pronargdefaults<>0
      OR pg_get_userbyid(old_function.proowner)<>'ue_v2_owner' OR old_function.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public']
      OR encode(sha256(convert_to(old_function.prosrc,'UTF8')),'hex')<>${literal(oldDigest)}
      OR (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='notification_delivery_log_provider_owner')<>1
      OR (SELECT count(*) FROM aclexplode(COALESCE(old_function.proacl,acldefault('f',old_function.proowner))))<>1
      OR NOT EXISTS(SELECT FROM aclexplode(COALESCE(old_function.proacl,acldefault('f',old_function.proowner))) a WHERE a.grantee=old_function.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable) THEN
      RAISE EXCEPTION 'notification provider released function preimage differs';
    END IF;
  END IF;
END $notification_provider_prerequisites$;
GRANT SELECT(id,organization_id,external_event_id) ON public.notification_delivery_log TO ${CASE_AUTHORITY_READER_ROLE};
CREATE POLICY ${NOTIFICATION_PROVIDER_POLICY} ON public.notification_delivery_log FOR SELECT TO ${CASE_AUTHORITY_READER_ROLE}
  USING (external_event_id=(NULLIF(current_setting('${NOTIFICATION_PROVIDER_CONTEXT}',true),'')::jsonb->>'messageId'));
${handoff.prepare}
CREATE FUNCTION public.${NOTIFICATION_PROVIDER_GUARD}() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public AS $notification_provider_body$${NOTIFICATION_PROVIDER_OWNER_BODY}$notification_provider_body$;
ALTER FUNCTION public.${NOTIFICATION_PROVIDER_GUARD}() OWNER TO ${CASE_AUTHORITY_READER_ROLE};
REVOKE ALL ON FUNCTION public.${NOTIFICATION_PROVIDER_GUARD}() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
${handoff.restore}
DROP TRIGGER IF EXISTS notification_delivery_log_provider_owner ON public.notification_delivery_log;
CREATE TRIGGER notification_delivery_log_provider_owner BEFORE INSERT OR UPDATE OF external_event_id,organization_id
  ON public.notification_delivery_log FOR EACH ROW EXECUTE FUNCTION public.${NOTIFICATION_PROVIDER_GUARD}();
`
}

/** One metadata-only read. It returns no delivery evidence rows or addresses. */
export const NOTIFICATION_PROVIDER_CATALOG_QUERY = `SELECT n.nspname AS schema,p.proname AS name,
  n.nspname||'.'||p.proname||'('||array_to_string(ARRAY(SELECT format_type(source_argument.argument_type_oid,NULL) FROM unnest(p.proargtypes::oid[]) AS source_argument(argument_type_oid)),',')||')' AS signature,
  pg_get_userbyid(p.proowner) AS owner,p.prosrc AS body,l.lanname AS language,p.provolatile AS volatility,
  p.prosecdef AS definer,p.proisstrict AS strict,p.proleakproof AS leakproof,format_type(p.prorettype,NULL) AS returns,
  p.proretset AS "returnsSet",p.proargnames AS "argumentNames",p.proargmodes::text[] AS "argumentModes",
  ARRAY(SELECT format_type(source_argument.argument_type_oid,NULL) FROM unnest(COALESCE(p.proallargtypes,p.proargtypes::oid[])) AS source_argument(argument_type_oid)) AS "allArgumentTypes",
  p.pronargdefaults AS "defaultCount",pg_get_expr(p.proargdefaults,0) AS defaults,p.proconfig AS config,
  (SELECT jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable))
    FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE a.privilege_type='EXECUTE') AS "executeAcl",
  reader.rolsuper,reader.rolbypassrls,reader.rolcanlogin,reader.rolinherit,reader.rolcreatedb,reader.rolcreaterole,
  has_schema_privilege(reader.oid,'public','USAGE') AS reader_public_usage,
  has_schema_privilege(reader.oid,'public','CREATE') AS reader_public_create,
  has_schema_privilege(reader.oid,'public','USAGE WITH GRANT OPTION') AS reader_public_grant_option,
  pg_get_userbyid(relation.relowner) AS table_owner,relation.relrowsecurity,relation.relforcerowsecurity,
  ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid=relation.oid AND a.attnum<>0 AND NOT a.attisdropped
    AND has_column_privilege(reader.oid,relation.oid,a.attnum,'SELECT') ORDER BY a.attname) AS reader_select_columns,
  ARRAY(SELECT privilege FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) privilege
    WHERE has_table_privilege(reader.oid,relation.oid,privilege)) AS reader_table_privileges,
  (SELECT COALESCE(jsonb_agg(jsonb_build_object('name',policy.polname,'command',policy.polcmd,'permissive',policy.polpermissive,
    'roles',ARRAY(SELECT CASE WHEN role_id=0 THEN 'PUBLIC' ELSE pg_get_userbyid(role_id) END FROM unnest(policy.polroles) role_id),
    'using',pg_get_expr(policy.polqual,policy.polrelid),'check',pg_get_expr(policy.polwithcheck,policy.polrelid))),'[]'::jsonb)
    FROM pg_policy policy WHERE policy.polrelid=relation.oid AND (reader.oid=ANY(policy.polroles) OR 0=ANY(policy.polroles))) AS reader_policies
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang
  CROSS JOIN pg_roles reader CROSS JOIN pg_class relation
  WHERE n.nspname='public' AND p.proname='${NOTIFICATION_PROVIDER_GUARD}'
    AND reader.rolname='${CASE_AUTHORITY_READER_ROLE}' AND relation.oid=to_regclass('public.notification_delivery_log')
  ORDER BY p.oid`

export const NOTIFICATION_PROVIDER_FUNCTION = {
  schema: 'public', name: NOTIFICATION_PROVIDER_GUARD, signature: `public.${NOTIFICATION_PROVIDER_GUARD}()`,
  owner: CASE_AUTHORITY_READER_ROLE, bodyDigest: createHash('sha256').update(NOTIFICATION_PROVIDER_OWNER_BODY).digest('hex'),
  language: 'plpgsql', volatility: 'v', definer: true, strict: false, leakproof: false,
  returns: 'trigger', returnsSet: false, argumentNames: null, argumentModes: null, allArgumentTypes: [],
  defaultCount: 0, defaults: null, config: ['search_path=pg_catalog, public'],
  executeAcl: [{ role: CASE_AUTHORITY_READER_ROLE, grantable: false }],
}
export const NOTIFICATION_PROVIDER_POLICY_EXPRESSION =
  `external_event_id=(NULLIF(current_setting('${NOTIFICATION_PROVIDER_CONTEXT}'::text,true),''::text)::jsonb->>'messageId'::text)`

/** Exact source-created catalog expression. Native qualification checks this
 * representation; no permissive token/parenthesis normalization or runtime SQL parser. */
export const NOTIFICATION_PROVIDER_POLICY_CATALOG_EXPRESSION =
  "(external_event_id = ((NULLIF(current_setting('ue.notification_provider_identity'::text, true), ''::text))::jsonb ->> 'messageId'::text))"
const policyText = (value: unknown) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : null
export async function notificationProviderIdentityViolations(rows: Record<string, unknown>[]): Promise<string[]> {
  const { currentFunctionViolations } = await import('../../lib/operations/catalog-admission-core.mjs')
  const violations = currentFunctionViolations([NOTIFICATION_PROVIDER_FUNCTION], rows)
  const row = rows[0]
  if (rows.length !== 1 || !row) return [...violations, 'notification provider source program is missing or overloaded']
  if (['rolsuper','rolbypassrls','rolcanlogin','rolinherit','rolcreatedb','rolcreaterole'].some(key => row[key] !== false)
    || row.reader_public_usage !== true || row.reader_public_create !== false || row.reader_public_grant_option !== false)
    violations.push('notification provider protected reader metadata differs')
  if (row.table_owner !== 'ue_v2_owner' || row.relrowsecurity !== true || row.relforcerowsecurity !== true)
    violations.push('notification provider source owner/FORCE RLS differs')
  if (JSON.stringify(row.reader_select_columns) !== JSON.stringify(['external_event_id','id','organization_id'])
    || JSON.stringify(row.reader_table_privileges) !== '[]') violations.push('notification provider exact private column grants differ')
  const policies = row.reader_policies as { name: string; command: string; permissive: boolean; roles: string[]; using: string; check: string | null }[] | undefined
  if (!Array.isArray(policies) || policies.length !== 1 || policies[0].name !== NOTIFICATION_PROVIDER_POLICY
    || policies[0].command !== 'r' || policies[0].permissive !== true || policies[0].check !== null
    || JSON.stringify(policies[0].roles) !== JSON.stringify([CASE_AUTHORITY_READER_ROLE])) {
    violations.push('notification provider exact private reader policy differs')
  } else {
    if (policyText(policies[0].using) !== policyText(NOTIFICATION_PROVIDER_POLICY_CATALOG_EXPRESSION))
      violations.push('notification provider private provider-ID scope differs')
  }
  return violations
}
