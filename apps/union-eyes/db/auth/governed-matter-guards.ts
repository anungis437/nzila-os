/** Current source-owned governed-matter protections. Migration reference binds provenance; installation uses the existing physical-guard compiler. */
import type { PhysicalGuardContract } from './physical-guard-catalog'
export const GOVERNED_MATTER_GUARDS: PhysicalGuardContract = {
  source: 'apps/union-eyes/db/auth/governed-matter-guards.ts',
  references: [
    {
      path: 'apps/union-eyes/db/migrations-platform/0121_governed_matters.sql',
      sha256: '6b8d834943c3de008b4b8365f268ffc3c8c27c5c6bbee3994df2290754c3b657',
    },
  ],
  tables: ['ue_governed_matters', 'ue_governed_matter_acts', 'ue_governed_matter_parties'],
  exclusiveTriggers: true,
  functions: [
    {
      name: 'ue_governed_matter_guard',
      body: "\nDECLARE actor text; scoped_org uuid; opener text; head integer; own_role text; own_action text; prior_action text; granted jsonb;\nBEGIN\n IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'GOVERNED_MATTER_APPEND_ONLY' USING ERRCODE='23514'; END IF;\n actor:=nullif(current_setting('app.current_user_id',true),'');scoped_org:=nullif(current_setting('app.current_org_id',true),'')::uuid;\n IF actor IS NULL OR NEW.organization_id IS DISTINCT FROM scoped_org\n  OR NOT coalesce(user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]),false)\n THEN RAISE EXCEPTION 'GOVERNED_MATTER_CONTEXT_REQUIRED' USING ERRCODE='42501';END IF;\n IF TG_TABLE_NAME='ue_governed_matters' THEN\n  IF NEW.opened_by IS DISTINCT FROM actor OR NEW.opened_at IS DISTINCT FROM transaction_timestamp() THEN\n   RAISE EXCEPTION 'GOVERNED_MATTER_CONTEXT_REQUIRED' USING ERRCODE='42501';END IF;\n  IF NEW.subject_member_user_id IS NOT NULL AND (SELECT count(*) FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[NEW.subject_member_user_id])m\n   WHERE m.user_id=NEW.subject_member_user_id)<>1 THEN RAISE EXCEPTION 'GOVERNED_MATTER_SUBJECT_REQUIRED' USING ERRCODE='42501';END IF;\n  RETURN NEW;\n END IF;\n IF NEW.recorded_by IS DISTINCT FROM actor OR NEW.recorded_at IS DISTINCT FROM transaction_timestamp() THEN\n  RAISE EXCEPTION 'GOVERNED_MATTER_CONTEXT_REQUIRED' USING ERRCODE='42501';END IF;\n PERFORM pg_advisory_xact_lock(hashtextextended('ue.governed-matter:'||NEW.matter_id::text,0));\n SELECT m.opened_by INTO opener FROM public.ue_governed_matters m WHERE m.organization_id=NEW.organization_id AND m.id=NEW.matter_id;\n IF opener IS NULL THEN RAISE EXCEPTION 'GOVERNED_MATTER_NOT_FOUND' USING ERRCODE='42501';END IF;\n SELECT p.party_role,p.action INTO own_role,own_action FROM public.ue_governed_matter_parties p\n  WHERE p.matter_id=NEW.matter_id AND p.principal_user_id=actor ORDER BY p.revision DESC LIMIT 1;\n SELECT max(a.revision) INTO head FROM public.ue_governed_matter_acts a WHERE a.matter_id=NEW.matter_id;\n IF TG_TABLE_NAME='ue_governed_matter_acts' THEN\n  IF own_action IS DISTINCT FROM 'granted' THEN RAISE EXCEPTION 'GOVERNED_MATTER_PARTY_REQUIRED' USING ERRCODE='42501';END IF;\n  IF NEW.revision<>coalesce(head,0)+1 THEN RAISE EXCEPTION 'GOVERNED_MATTER_STALE' USING ERRCODE='23514';END IF;\n  IF (NEW.revision=1)<>(NEW.act='opened') THEN RAISE EXCEPTION 'GOVERNED_MATTER_OPENING_REQUIRED' USING ERRCODE='23514';END IF;\n  IF NEW.act IN('party_granted','party_revoked') AND own_role IS DISTINCT FROM 'handler' AND actor IS DISTINCT FROM opener THEN\n   RAISE EXCEPTION 'GOVERNED_MATTER_HANDLER_REQUIRED' USING ERRCODE='42501';END IF;\n  RETURN NEW;\n END IF;\n -- The party register: the opener's own first grant opens the roster; every later change is a recorded act of this revision.\n IF coalesce(head,0)=0 AND NOT EXISTS(SELECT FROM public.ue_governed_matter_parties p WHERE p.matter_id=NEW.matter_id) THEN\n  IF NEW.revision<>1 OR NEW.action<>'granted' OR NEW.principal_user_id IS DISTINCT FROM actor OR actor IS DISTINCT FROM opener\n   OR NEW.party_role NOT IN('handler','subject') THEN RAISE EXCEPTION 'GOVERNED_MATTER_OPENING_REQUIRED' USING ERRCODE='23514';END IF;\n  RETURN NEW;\n END IF;\n SELECT a.payload INTO granted FROM public.ue_governed_matter_acts a WHERE a.matter_id=NEW.matter_id AND a.revision=NEW.revision\n  AND a.recorded_by=actor AND a.act=CASE NEW.action WHEN 'granted' THEN 'party_granted' ELSE 'party_revoked' END;\n IF granted IS NULL OR granted->>'principalUserId' IS DISTINCT FROM NEW.principal_user_id OR granted->>'role' IS DISTINCT FROM NEW.party_role\n THEN RAISE EXCEPTION 'GOVERNED_MATTER_ROSTER_ACT_REQUIRED' USING ERRCODE='23514';END IF;\n SELECT CASE WHEN a.act='party_granted' THEN 'granted' ELSE 'revoked' END INTO prior_action FROM public.ue_governed_matter_acts a\n  WHERE a.matter_id=NEW.matter_id AND a.revision<NEW.revision AND a.act IN('party_granted','party_revoked') AND a.payload->>'principalUserId'=NEW.principal_user_id\n  ORDER BY a.revision DESC LIMIT 1;\n IF NEW.principal_user_id=opener AND prior_action IS NULL THEN prior_action:='granted';END IF;\n IF (NEW.action='granted' AND prior_action='granted') OR (NEW.action='revoked' AND prior_action IS DISTINCT FROM 'granted') THEN\n  RAISE EXCEPTION 'GOVERNED_MATTER_ROSTER_STALE' USING ERRCODE='23514';END IF;\n IF NEW.action='granted' AND (SELECT count(*) FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[NEW.principal_user_id])m\n  WHERE m.user_id=NEW.principal_user_id)<>1 THEN RAISE EXCEPTION 'GOVERNED_MATTER_PARTY_MEMBER_REQUIRED' USING ERRCODE='42501';END IF;\n RETURN NEW;\nEND ",
      returns: 'trigger',
      args: '',
      volatility: 'v',
      language: 'plpgsql',
      path: 'pg_catalog,public',
      callable: false,
    },
    {
      name: 'ue_governed_matter_audit_guard',
      body: "\nDECLARE expected_action text; author text;\nBEGIN\n IF TG_TABLE_NAME='ue_governed_matters' THEN expected_action:='governed_matter.opened';author:=NEW.opened_by;\n ELSIF TG_TABLE_NAME='ue_governed_matter_acts' THEN expected_action:='governed_matter.act.'||NEW.act;author:=NEW.recorded_by;\n ELSE expected_action:='governed_matter.party_'||NEW.action;author:=NEW.recorded_by;END IF;\n IF NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=NEW.organization_id AND a.resource_id::text=NEW.id::text\n  AND a.user_id::text=author AND a.action=expected_action AND a.details->>'operationId'=NEW.operation_id::text\n  AND public.ue_case_domain_row_current(a.xmin))\n THEN RAISE EXCEPTION 'GOVERNED_MATTER_MANDATORY_AUDIT_REQUIRED' USING ERRCODE='23514';END IF;\n RETURN NULL;\nEND ",
      returns: 'trigger',
      args: '',
      volatility: 'v',
      language: 'plpgsql',
      path: 'pg_catalog,public',
      callable: false,
    },
  ],
  constraints: [],
  triggers: [
    {
      table_name: 'ue_governed_matters',
      name: 'ue_governed_matter_immutable',
      function_name: 'ue_governed_matter_guard',
      tgtype: 31,
      tgdeferrable: false,
      tginitdeferred: false,
      definition:
        "CREATE TRIGGER ue_governed_matter_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.ue_governed_matters FOR EACH ROW EXECUTE FUNCTION public.ue_governed_matter_guard();",
      args_hex: '',
    },
    {
      table_name: 'ue_governed_matter_acts',
      name: 'ue_governed_act_immutable',
      function_name: 'ue_governed_matter_guard',
      tgtype: 31,
      tgdeferrable: false,
      tginitdeferred: false,
      definition:
        "CREATE TRIGGER ue_governed_act_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.ue_governed_matter_acts FOR EACH ROW EXECUTE FUNCTION public.ue_governed_matter_guard();",
      args_hex: '',
    },
    {
      table_name: 'ue_governed_matter_parties',
      name: 'ue_governed_party_immutable',
      function_name: 'ue_governed_matter_guard',
      tgtype: 31,
      tgdeferrable: false,
      tginitdeferred: false,
      definition:
        "CREATE TRIGGER ue_governed_party_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.ue_governed_matter_parties FOR EACH ROW EXECUTE FUNCTION public.ue_governed_matter_guard();",
      args_hex: '',
    },
    {
      table_name: 'ue_governed_matters',
      name: 'ue_governed_matter_audit',
      function_name: 'ue_governed_matter_audit_guard',
      tgtype: 5,
      tgdeferrable: true,
      tginitdeferred: true,
      definition:
        "CREATE CONSTRAINT TRIGGER ue_governed_matter_audit AFTER INSERT ON public.ue_governed_matters DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_governed_matter_audit_guard();",
      args_hex: '',
    },
    {
      table_name: 'ue_governed_matter_acts',
      name: 'ue_governed_act_audit',
      function_name: 'ue_governed_matter_audit_guard',
      tgtype: 5,
      tgdeferrable: true,
      tginitdeferred: true,
      definition:
        "CREATE CONSTRAINT TRIGGER ue_governed_act_audit AFTER INSERT ON public.ue_governed_matter_acts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_governed_matter_audit_guard();",
      args_hex: '',
    },
    {
      table_name: 'ue_governed_matter_parties',
      name: 'ue_governed_party_audit',
      function_name: 'ue_governed_matter_audit_guard',
      tgtype: 5,
      tgdeferrable: true,
      tginitdeferred: true,
      definition:
        "CREATE CONSTRAINT TRIGGER ue_governed_party_audit AFTER INSERT ON public.ue_governed_matter_parties DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_governed_matter_audit_guard();",
      args_hex: '',
    },
  ],
}
