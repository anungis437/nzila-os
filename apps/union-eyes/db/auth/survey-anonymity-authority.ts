/** Anonymous satisfaction responses (platform 0050, cache 0040) on the canonical schema.
 * A completed anonymous response is held without its member and claim: the trigger records only that this member answered
 * for this claim (so the survey is not sent again), re-keys the row so no earlier record of the survey id leads back to the
 * member, and reduces its timestamps to the month. The closed case-authority reader owns the trigger function and may only
 * insert the member's own "responded" record in the bound organization; no caller receives a new capability. */
import { CASE_AUTHORITY_READER_ROLE, CASE_AUTHORITY_READER_SCHEMA_QUERY_FIELDS, compileCaseAuthorityReaderSchemaSql, hasBoundedCaseAuthorityReaderSchema } from './case-authority-reader-schema'

const owner = CASE_AUTHORITY_READER_ROLE
export const SURVEY_ANONYMITY_FUNCTION = 'ue_satisfaction_anonymize_response'
export const SURVEY_ANONYMITY_TRIGGER = 'ue_satisfaction_anonymize_response'
export const SURVEY_ANONYMITY_WRITER_POLICY = 'ue_survey_anonymity_writer'
export const SURVEY_ANONYMITY_POLICY_TABLES = ['public.satisfaction_survey_responded'] as const
export const SURVEY_ANONYMITY_BODY = `
BEGIN
 IF TG_WHEN<>'BEFORE' OR TG_LEVEL<>'ROW' OR TG_OP NOT IN('INSERT','UPDATE') OR TG_NARGS<>0
  OR TG_TABLE_SCHEMA<>'public' OR TG_TABLE_NAME<>'satisfaction_surveys' OR TG_NAME<>'ue_satisfaction_anonymize_response' THEN
  RAISE EXCEPTION 'SURVEY_ANONYMITY_REAL_WRITE_CONTEXT_REQUIRED' USING ERRCODE='42501';
 END IF;
 IF NEW.is_anonymous IS TRUE AND NEW.status='completed' AND (NEW.member_id IS NOT NULL OR NEW.claim_id IS NOT NULL) THEN
  IF NEW.member_id IS NOT NULL AND NEW.claim_id IS NOT NULL THEN
   -- The unique constraint is the arbiter (no SELECT is granted): an answer already recorded is not an error.
   BEGIN
    INSERT INTO public.satisfaction_survey_responded(organization_id,claim_id,member_id)
     VALUES(NEW.organization_id,NEW.claim_id,NEW.member_id);
   EXCEPTION WHEN unique_violation THEN NULL;
   END;
  END IF;
  NEW.id:=gen_random_uuid();
  NEW.member_id:=NULL;
  NEW.claim_id:=NULL;
  NEW.sent_at:=NULL;
  NEW.metadata:='{}'::jsonb;
  NEW.created_at:=date_trunc('month',NEW.created_at);
  NEW.completed_at:=date_trunc('month',coalesce(NEW.completed_at,now()));
  NEW.updated_at:=date_trunc('month',now());
 END IF;
 RETURN NEW;
END;`

export function compileSurveyAnonymitySql(): string {
  return `DO $survey_anonymity$ BEGIN
  IF to_regclass('public.satisfaction_surveys') IS NULL OR to_regclass('public.satisfaction_survey_responded') IS NULL
   THEN RAISE EXCEPTION 'Satisfaction survey relations required'; END IF;
  IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='${SURVEY_ANONYMITY_FUNCTION}')
   THEN RAISE EXCEPTION 'Existing survey anonymity function requires exact reconciliation'; END IF;
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='${owner}' AND NOT(rolsuper OR rolbypassrls OR rolcanlogin OR rolinherit OR rolcreatedb OR rolcreaterole OR rolreplication))
   OR has_schema_privilege('${owner}','public','CREATE') THEN RAISE EXCEPTION 'Bounded canonical reader required'; END IF;
 END $survey_anonymity$;
 ${compileCaseAuthorityReaderSchemaSql()}
 GRANT INSERT(organization_id,claim_id,member_id) ON public.satisfaction_survey_responded TO ${owner};
 CREATE POLICY ${SURVEY_ANONYMITY_WRITER_POLICY} ON public.satisfaction_survey_responded FOR INSERT TO ${owner}
  WITH CHECK (organization_id::text=NULLIF(current_setting('app.current_org_id',true),'')
   AND member_id=NULLIF(current_setting('app.current_user_id',true),''));
 GRANT CREATE ON SCHEMA public TO ${owner};
 CREATE FUNCTION public.${SURVEY_ANONYMITY_FUNCTION}() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $survey_anonymity$${SURVEY_ANONYMITY_BODY}$survey_anonymity$;
 ALTER FUNCTION public.${SURVEY_ANONYMITY_FUNCTION}() OWNER TO ${owner};
 REVOKE ALL ON FUNCTION public.${SURVEY_ANONYMITY_FUNCTION}() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION public.${SURVEY_ANONYMITY_FUNCTION}() TO ue_v2_owner;
 REVOKE CREATE ON SCHEMA public FROM ${owner};
 CREATE TRIGGER ${SURVEY_ANONYMITY_TRIGGER} BEFORE INSERT OR UPDATE ON public.satisfaction_surveys FOR EACH ROW EXECUTE FUNCTION public.${SURVEY_ANONYMITY_FUNCTION}();`
}

const FUNCTION_QUERY = `SELECT p.proname AS name,p.prosrc AS body,pg_get_function_identity_arguments(p.oid) AS args,p.prorettype::regtype::text AS returns,
 pg_get_userbyid(p.proowner) AS owner,p.prosecdef,p.provolatile,p.proleakproof,p.proretset,p.proisstrict,l.lanname AS language,p.proconfig,
 ${CASE_AUTHORITY_READER_SCHEMA_QUERY_FIELDS},
 ARRAY(SELECT CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END::text
  FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.privilege_type='EXECUTE' ORDER BY 1) AS callers,
 NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.is_grantable AND a.grantee<>p.proowner) AS no_grant_options,
 ARRAY(SELECT x.privilege_type||':'||a.attname FROM pg_class rc JOIN pg_namespace rn ON rn.oid=rc.relnamespace
  JOIN pg_attribute a ON a.attrelid=rc.oid AND a.attnum>0 AND NOT a.attisdropped CROSS JOIN LATERAL aclexplode(a.attacl) x
  WHERE rn.nspname='public' AND rc.relname='satisfaction_survey_responded' AND x.grantee=(SELECT r.oid FROM pg_roles r WHERE r.rolname='${owner}') ORDER BY 1)::text[] AS responded_column_privileges,
 ARRAY(SELECT x.privilege_type FROM pg_class rc JOIN pg_namespace rn ON rn.oid=rc.relnamespace
  CROSS JOIN LATERAL aclexplode(coalesce(rc.relacl,acldefault('r',rc.relowner))) x
  WHERE rn.nspname='public' AND rc.relname='satisfaction_survey_responded' AND x.grantee=(SELECT r.oid FROM pg_roles r WHERE r.rolname='${owner}') ORDER BY 1)::text[] AS responded_table_privileges
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang
 WHERE n.nspname='public' AND p.proname='${SURVEY_ANONYMITY_FUNCTION}' ORDER BY p.oid`
const TRIGGER_QUERY = `SELECT n.nspname AS schema,c.relname AS table_name,pg_get_userbyid(c.relowner) AS table_owner,
 t.tgname AS name,pn.nspname AS function_schema,p.proname AS function_name,t.tgtype,t.tgenabled,t.tgdeferrable,t.tginitdeferred,
 t.tgconstraint<>0 AS is_constraint,t.tgqual IS NOT NULL AS has_condition,t.tgattr::text AS columns,encode(t.tgargs,'hex') AS args_hex,
 t.tgoldtable::text AS old_table,t.tgnewtable::text AS new_table,t.tgisinternal
 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
 JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace pn ON pn.oid=p.pronamespace
 WHERE n.nspname='public' AND (p.proname='${SURVEY_ANONYMITY_FUNCTION}' OR (c.relname='satisfaction_surveys' AND NOT t.tgisinternal)) ORDER BY t.oid`
export const SURVEY_ANONYMITY_CATALOG_QUERY = [FUNCTION_QUERY, TRIGGER_QUERY]
  .map((sql, index) => `SELECT ${index} AS source_facet,to_jsonb(source_row) AS source_row FROM (${sql}) source_row`).join(' UNION ALL ')

const columnPrivileges = ['INSERT:claim_id', 'INSERT:member_id', 'INSERT:organization_id']
export function surveyAnonymityViolations(rows: Record<string, unknown>[]): string[] {
  if (rows.some(row => ![0, 1].includes(row.source_facet as number) || !row.source_row || typeof row.source_row !== 'object' || Array.isArray(row.source_row)))
    return ['complete survey anonymity catalogue transport required']
  const facet = (index: number) => rows.filter(row => row.source_facet === index).map(row => row.source_row as Record<string, unknown>)
  const violations: string[] = []
  const functions = facet(0), fn = functions[0]
  if (functions.length !== 1 || fn.name !== SURVEY_ANONYMITY_FUNCTION || fn.body !== SURVEY_ANONYMITY_BODY || fn.args !== '' || fn.returns !== 'trigger'
    || fn.owner !== owner || fn.prosecdef !== true || fn.provolatile !== 'v' || fn.proleakproof !== false || fn.proretset !== false || fn.proisstrict !== false
    || fn.language !== 'plpgsql' || JSON.stringify(fn.proconfig) !== JSON.stringify(['search_path=pg_catalog']) || !hasBoundedCaseAuthorityReaderSchema(fn)
    || JSON.stringify(fn.callers) !== JSON.stringify([owner, 'ue_v2_owner'].sort()) || fn.no_grant_options !== true
    || JSON.stringify(fn.responded_column_privileges) !== JSON.stringify(columnPrivileges) || JSON.stringify(fn.responded_table_privileges) !== '[]')
    violations.push('survey anonymity function differs from bounded source')
  const expected = { schema: 'public', table_name: 'satisfaction_surveys', table_owner: 'ue_v2_owner', name: SURVEY_ANONYMITY_TRIGGER,
    function_schema: 'public', function_name: SURVEY_ANONYMITY_FUNCTION, tgtype: 23, tgenabled: 'O', tgdeferrable: false, tginitdeferred: false,
    is_constraint: false, has_condition: false, columns: '', args_hex: '', old_table: null, new_table: null, tgisinternal: false }
  const triggers = facet(1)
  if (triggers.length !== 1 || Object.keys(expected).length !== Object.keys(triggers[0]).length
    || Object.entries(expected).some(([key, value]) => triggers[0][key] !== value))
    violations.push('survey anonymity trigger differs from exact source')
  return violations
}
