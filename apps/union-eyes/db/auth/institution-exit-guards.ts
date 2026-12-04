/** Metadata protocol only. This confers no customer-content, controller or erasure authority. */
import type { PhysicalGuardContract } from './physical-guard-catalog'
import { PLATFORM_ORGANIZATION_ID } from '../../lib/authority/platform-organization'
export function institutionExitMetadataPredicate(org: string, actor: string, target: string) {
  return `
 current_setting('transaction_isolation')='read committed' AND coalesce(user_management.auth_business_org_authorized(${org},NULL::text[]),false) AND (
 (${org}<>'${PLATFORM_ORGANIZATION_ID}'::uuid AND ${target}=${org}) OR
 (${org}='${PLATFORM_ORGANIZATION_ID}'::uuid AND (
  coalesce(user_management.auth_business_org_authorized(${org},ARRAY['executive']::text[]),false) OR
  EXISTS(SELECT FROM public.ue_authority_mandates metadata_mandate WHERE metadata_mandate.organization_id=${org} AND metadata_mandate.principal_user_id=${actor}
   AND metadata_mandate.kind='platform_staff' AND metadata_mandate.status='active' AND metadata_mandate.revoked_at IS NULL
   AND isfinite(metadata_mandate.effective_at) AND isfinite(metadata_mandate.expires_at) AND metadata_mandate.effective_at<=clock_timestamp() AND metadata_mandate.expires_at>clock_timestamp()
   AND 'platform.organization.manage'=ANY(metadata_mandate.powers)
   AND (NOT metadata_mandate.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances metadata_acceptance
    WHERE metadata_acceptance.organization_id=${org} AND metadata_acceptance.instrument_type='mandate' AND metadata_acceptance.instrument_id=metadata_mandate.id
     AND metadata_acceptance.accepted_by=${actor} AND isfinite(metadata_acceptance.accepted_at) AND metadata_acceptance.accepted_at<=clock_timestamp()))))))`
}
const live = institutionExitMetadataPredicate('org', 'actor', 'target_org')
export const INSTITUTION_EXIT_WRITE_BODY = `
DECLARE actor text:=nullif(current_setting('app.current_user_id',true),'');org uuid:=nullif(current_setting('app.current_org_id',true),'')::uuid;target_org uuid;item jsonb;seen text[]:=ARRAY[]::text[];prior public.ue_institution_exit_receipts%ROWTYPE;parent public.ue_institution_exit_requests%ROWTYPE;data jsonb;
BEGIN
 IF TG_OP='DELETE' OR (TG_TABLE_NAME='ue_institution_exit_receipts' AND TG_OP<>'INSERT') THEN RAISE EXCEPTION 'INSTITUTION_EXIT_RECORD_RETAINED' USING ERRCODE='23514';END IF;
 data:=to_jsonb(NEW);
 IF current_user<>'union_eyes_runtime' OR actor IS NULL OR data->>'user_id' IS DISTINCT FROM actor OR (data->>'organization_id')::uuid IS DISTINCT FROM org THEN RAISE EXCEPTION 'INSTITUTION_EXIT_VERIFIED_SCOPE_REQUIRED' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||actor,0));
 IF TG_TABLE_NAME='ue_institution_exit_requests' THEN target_org:=NEW.target_organization_id;
 ELSE SELECT * INTO parent FROM public.ue_institution_exit_requests WHERE id=NEW.request_id AND organization_id=org AND user_id=actor FOR UPDATE;
  IF NOT FOUND OR parent.phase<>'open' THEN RAISE EXCEPTION 'INSTITUTION_EXIT_OPEN_OWN_REQUEST_REQUIRED' USING ERRCODE='23514';END IF;target_org:=parent.target_organization_id;
 END IF;
 IF NOT coalesce((${live}),false) THEN RAISE EXCEPTION 'INSTITUTION_EXIT_METADATA_AUTHORITY_REQUIRED' USING ERRCODE='42501';END IF;
 IF TG_TABLE_NAME='ue_institution_exit_requests' THEN
  IF TG_OP='INSERT' THEN
   IF NEW.phase<>'open' THEN RAISE EXCEPTION 'INSTITUTION_EXIT_OPEN_GENESIS_REQUIRED' USING ERRCODE='23514';END IF;
   FOR item IN SELECT value FROM jsonb_array_elements(NEW.declared_objects) LOOP
    IF jsonb_typeof(item)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(item))<>2 OR coalesce(item->>'kind','') NOT IN('primary_case','formal_grievance','document','conversation','account','other_system')
     OR coalesce(item->>'id','')!~'^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' OR ((item->>'kind')||':'||(item->>'id'))=ANY(seen) THEN RAISE EXCEPTION 'INSTITUTION_EXIT_DECLARED_SCOPE_REQUIRED' USING ERRCODE='23514';END IF;
    seen:=array_append(seen,(item->>'kind')||':'||(item->>'id'));END LOOP;
   NEW.created_at:=transaction_timestamp();NEW.updated_at:=transaction_timestamp();
  ELSE
   IF to_jsonb(NEW)-ARRAY['phase','updated_at'] IS DISTINCT FROM to_jsonb(OLD)-ARRAY['phase','updated_at'] OR OLD.phase<>'open' OR NEW.phase<>'cancelled' THEN RAISE EXCEPTION 'INSTITUTION_EXIT_TRANSITION_REFUSED' USING ERRCODE='23514';END IF;
   NEW.updated_at:=transaction_timestamp();
  END IF;
 ELSE
  SELECT * INTO prior FROM public.ue_institution_exit_receipts WHERE organization_id=org AND user_id=actor AND request_id=NEW.request_id ORDER BY sequence DESC LIMIT 1;
  IF NEW.sequence<>coalesce(prior.sequence,0)+1 OR NEW.previous_hash IS DISTINCT FROM prior.proof OR NEW.payload_hash<>encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')
   OR NOT isfinite(NEW.recorded_at) OR NEW.recorded_at>clock_timestamp() OR NEW.recorded_at<clock_timestamp()-interval '30 seconds' THEN RAISE EXCEPTION 'INSTITUTION_EXIT_RECEIPT_CHAIN_REQUIRED' USING ERRCODE='23514';END IF;
 END IF;
 RETURN NEW;
END
`
export const INSTITUTION_EXIT_AUDIT_BODY = `
DECLARE data jsonb:=to_jsonb(NEW);actor text;org uuid;target_org uuid;expected text;
BEGIN
 actor:=data->>'user_id';org:=(data->>'organization_id')::uuid;
 IF TG_TABLE_NAME='ue_institution_exit_requests' THEN target_org:=NEW.target_organization_id;expected:='institution_exit.request.'||CASE WHEN TG_OP='INSERT' THEN 'created' ELSE 'cancelled' END;
 ELSE SELECT target_organization_id INTO target_org FROM public.ue_institution_exit_requests WHERE id=NEW.request_id AND organization_id=org AND user_id=actor;expected:='institution_exit.receipt.'||NEW.kind;END IF;
 IF current_user<>'union_eyes_runtime' OR NOT coalesce((${live}),false) OR NOT EXISTS(SELECT FROM public.audit_logs a
  WHERE a.organization_id=org AND a.user_id::text=actor AND a.resource_type=TG_TABLE_NAME AND a.resource_id::text=data->>'id' AND a.action=expected
   AND a.details->>'operationId'=data->>'operation_id' AND public.ue_case_domain_row_current(a.xmin)) THEN RAISE EXCEPTION 'INSTITUTION_EXIT_MANDATORY_ATOMIC_AUDIT_REQUIRED' USING ERRCODE='23514';END IF;
 RETURN NULL;
END
`
export const INSTITUTION_EXIT_GUARDS: Omit<PhysicalGuardContract, 'references'> = {
  source: 'apps/union-eyes/db/auth/institution-exit-guards.ts',
  tables: ['ue_institution_exit_requests', 'ue_institution_exit_receipts'],
  exclusiveTriggers: true,
  functions: [
    {
      name: 'ue_institution_exit_write_guard',
      body: INSTITUTION_EXIT_WRITE_BODY,
      returns: 'trigger',
      args: '',
      volatility: 'v',
      language: 'plpgsql',
      path: 'pg_catalog,public',
      callable: false,
    },
    {
      name: 'ue_institution_exit_audit_guard',
      body: INSTITUTION_EXIT_AUDIT_BODY,
      returns: 'trigger',
      args: '',
      volatility: 'v',
      language: 'plpgsql',
      path: 'pg_catalog,public',
      callable: false,
    },
  ],
  constraints: [],
  triggers: ['ue_institution_exit_requests', 'ue_institution_exit_receipts'].flatMap((table) => [
    {
      table_name: table,
      name: table + '_write_guard',
      function_name: 'ue_institution_exit_write_guard',
      tgtype: 31,
      tgdeferrable: false,
      tginitdeferred: false,
      args_hex: '',
      definition: `CREATE TRIGGER ${table}_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.${table} FOR EACH ROW EXECUTE FUNCTION public.ue_institution_exit_write_guard();`,
    },
    {
      table_name: table,
      name: table + '_audit_guard',
      function_name: 'ue_institution_exit_audit_guard',
      tgtype: 21,
      tgdeferrable: true,
      tginitdeferred: true,
      args_hex: '',
      definition: `CREATE CONSTRAINT TRIGGER ${table}_audit_guard AFTER INSERT OR UPDATE ON public.${table} DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_institution_exit_audit_guard();`,
    },
  ]),
}
export const INSTITUTION_EXIT_AUDIT_RETENTION: Omit<PhysicalGuardContract, 'references'> = {
  source: 'apps/union-eyes/db/auth/institution-exit-guards.ts',
  tables: ['audit_logs'],
  exclusiveTriggers: false,
  functions: [
    {
      name: 'ue_institution_exit_audit_retained',
      returns: 'trigger',
      args: '',
      volatility: 'v',
      language: 'plpgsql',
      path: 'pg_catalog,public',
      callable: false,
      body: `
BEGIN
 IF strpos(OLD.action,'institution_exit.')=1 THEN RAISE EXCEPTION 'INSTITUTION_EXIT_AUDIT_RETAINED' USING ERRCODE='23514';END IF;
 IF TG_OP='UPDATE' THEN IF strpos(NEW.action,'institution_exit.')=1 THEN RAISE EXCEPTION 'INSTITUTION_EXIT_AUDIT_RETAINED' USING ERRCODE='23514';END IF;RETURN NEW;END IF;RETURN OLD;
END
`,
    },
  ],
  constraints: [],
  triggers: [
    {
      table_name: 'audit_logs',
      name: 'ue_institution_exit_audit_retained',
      function_name: 'ue_institution_exit_audit_retained',
      tgtype: 27,
      tgdeferrable: false,
      tginitdeferred: false,
      args_hex: '',
      definition:
        'CREATE TRIGGER ue_institution_exit_audit_retained BEFORE UPDATE OR DELETE ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.ue_institution_exit_audit_retained();',
    },
  ],
}
