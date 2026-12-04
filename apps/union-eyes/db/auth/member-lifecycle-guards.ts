/** Current source-owned documentary lifecycle protections. Migration reference binds provenance; installation uses the existing physical-guard compiler. */
import type { PhysicalGuardContract } from './physical-guard-catalog'
export const MEMBER_LIFECYCLE_GUARDS: PhysicalGuardContract = {
  source: 'apps/union-eyes/db/auth/member-lifecycle-guards.ts',
  references: [
    {
      path: 'apps/union-eyes/db/migrations-platform/0108_member_lifecycle_facts.sql',
      sha256: 'ff8bb0a78cedd9f5937d8a7cecaec80316494dc76df16a2015cb39104bf4022f',
    },
  ],
  tables: [
    'ue_member_lifecycle_events',
    'ue_member_transfer_events',
    'ue_member_identity_review_events',
  ],
  exclusiveTriggers: true,
  functions: [
    {
      name: 'ue_member_lifecycle_guard',
      body: "\nDECLARE actor text; principal text; scoped_org uuid; member_id uuid; head integer;\nBEGIN\n IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'MEMBER_LIFECYCLE_APPEND_ONLY' USING ERRCODE='23514'; END IF;\n actor:=nullif(current_setting('app.current_user_id',true),'');scoped_org:=nullif(current_setting('app.current_org_id',true),'')::uuid;\n IF actor IS NULL OR NEW.recorded_by IS DISTINCT FROM actor OR NEW.organization_id IS DISTINCT FROM scoped_org\n  OR NEW.recorded_at IS DISTINCT FROM transaction_timestamp() THEN RAISE EXCEPTION 'MEMBER_LIFECYCLE_CONTEXT_REQUIRED' USING ERRCODE='42501';END IF;\n SELECT id INTO member_id FROM public.organization_members WHERE organization_id=NEW.organization_id AND user_id=NEW.member_user_id;\n IF member_id IS NULL THEN RAISE EXCEPTION 'MEMBER_LIFECYCLE_IDENTITY_REQUIRED' USING ERRCODE='42501';END IF;\n FOR principal IN SELECT DISTINCT p FROM unnest(ARRAY[actor,NEW.member_user_id])p ORDER BY p LOOP\n  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||principal,0));END LOOP;\n PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||member_id::text,0));\n IF NOT coalesce(user_management.auth_business_org_authorized(NEW.organization_id,ARRAY['admin']::text[]),false)\n OR (SELECT count(*) FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[NEW.member_user_id])m WHERE m.user_id=NEW.member_user_id)<>1\n THEN RAISE EXCEPTION 'MEMBER_LIFECYCLE_CANONICAL_ADMIN_REQUIRED' USING ERRCODE='42501';END IF;\n SELECT max(revision) INTO head FROM public.ue_member_lifecycle_events WHERE organization_id=NEW.organization_id AND member_user_id=NEW.member_user_id AND facet=NEW.facet;\n IF NEW.revision<>coalesce(head,0)+1 THEN RAISE EXCEPTION 'MEMBER_LIFECYCLE_STALE' USING ERRCODE='23514';END IF;\n RETURN NEW;\nEND ",
      returns: 'trigger',
      args: '',
      volatility: 'v',
      language: 'plpgsql',
      path: 'pg_catalog,public',
      callable: false,
    },
    {
      name: 'ue_member_transfer_guard',
      body: "\nDECLARE actor text; scoped_org uuid; prior public.ue_member_transfer_events%ROWTYPE; root public.ue_member_transfer_events%ROWTYPE; last_dispute integer; principal text; allowed boolean;\nBEGIN\n IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'MEMBER_TRANSFER_APPEND_ONLY' USING ERRCODE='23514';END IF;\n actor:=nullif(current_setting('app.current_user_id',true),'');scoped_org:=nullif(current_setting('app.current_org_id',true),'')::uuid;\n IF actor IS NULL OR NEW.recorded_by IS DISTINCT FROM actor OR NEW.recorded_at IS DISTINCT FROM transaction_timestamp()\n OR scoped_org NOT IN(NEW.source_organization_id,NEW.destination_organization_id) THEN RAISE EXCEPTION 'MEMBER_TRANSFER_CONTEXT_REQUIRED' USING ERRCODE='42501';END IF;\n FOR principal IN SELECT DISTINCT p FROM unnest(ARRAY[actor,NEW.member_user_id])p ORDER BY p LOOP\n  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||principal,0));END LOOP;\n PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||NEW.transfer_id::text,0));\n allowed:=coalesce(user_management.auth_business_org_authorized(scoped_org,ARRAY['admin']::text[]),false);\n IF NOT allowed AND NOT(NEW.action IN('disputed','appealed') AND actor=NEW.member_user_id AND user_management.auth_business_org_authorized(scoped_org,NULL::text[])) THEN RAISE EXCEPTION 'MEMBER_TRANSFER_ADMIN_REQUIRED' USING ERRCODE='42501';END IF;\n SELECT * INTO prior FROM public.ue_member_transfer_events WHERE transfer_id=NEW.transfer_id ORDER BY revision DESC LIMIT 1;\n IF NOT FOUND THEN\n  IF NEW.action<>'requested' OR NEW.revision<>1 OR scoped_org<>NEW.source_organization_id\n   OR (SELECT count(*) FROM user_management.ue_authority_membership_rows(scoped_org,ARRAY[NEW.member_user_id])m WHERE m.user_id=NEW.member_user_id)<>1\n  THEN RAISE EXCEPTION 'MEMBER_TRANSFER_SOURCE_REQUIRED' USING ERRCODE='42501';END IF;\n ELSE\n  SELECT * INTO root FROM public.ue_member_transfer_events WHERE transfer_id=NEW.transfer_id AND revision=1;\n  IF NEW.source_organization_id<>root.source_organization_id OR NEW.destination_organization_id<>root.destination_organization_id\n   OR NEW.member_user_id<>root.member_user_id OR NEW.effective_from<>root.effective_from OR NEW.consent_evidence_ref<>root.consent_evidence_ref\n   OR NEW.revision<>prior.revision+1 OR (prior.action IN('completed','cancelled') AND NEW.action NOT IN('disputed','appealed')) OR NEW.action='requested'\n  THEN RAISE EXCEPTION 'MEMBER_TRANSFER_STALE_OR_IMMUTABLE' USING ERRCODE='23514';END IF;\n  IF NEW.action IN('destination_confirmed','completed') THEN\n   IF scoped_org<>root.destination_organization_id OR (SELECT count(*) FROM user_management.ue_authority_membership_rows(scoped_org,ARRAY[NEW.member_user_id])m WHERE m.user_id=NEW.member_user_id AND m.member_active AND m.user_active AND m.lifecycle_state='active')<>1\n   THEN RAISE EXCEPTION 'MEMBER_TRANSFER_DESTINATION_ONBOARDING_REQUIRED' USING ERRCODE='42501';END IF;\n  END IF;\n  IF NEW.action IN('source_reviewed','resolved','cancelled') AND scoped_org<>root.source_organization_id THEN RAISE EXCEPTION 'MEMBER_TRANSFER_SOURCE_ADMIN_REQUIRED' USING ERRCODE='42501';END IF;\n  IF NEW.action='source_reviewed' THEN\n   IF NOT EXISTS(SELECT FROM user_management.ue_authority_membership_rows(scoped_org,ARRAY[NEW.member_user_id])m WHERE m.user_id=NEW.member_user_id AND m.role='member')\n    OR EXISTS(SELECT FROM public.ue_authority_resource_relationships r WHERE r.organization_id=scoped_org AND r.principal_user_id=NEW.member_user_id AND r.status='active' AND r.revoked_at IS NULL AND (r.expires_at IS NULL OR r.expires_at>transaction_timestamp()) AND r.relation IN('owner','assignee','collaborator'))\n    OR EXISTS(SELECT FROM public.ue_authority_mandates m WHERE m.organization_id=scoped_org AND m.principal_user_id=NEW.member_user_id AND m.status='active' AND m.revoked_at IS NULL AND (m.expires_at IS NULL OR m.expires_at>transaction_timestamp()))\n   THEN RAISE EXCEPTION 'MEMBER_TRANSFER_SOURCE_AUTHORITY_REVIEW_PENDING' USING ERRCODE='23514';END IF;\n  END IF;\n  SELECT max(revision) INTO last_dispute FROM public.ue_member_transfer_events WHERE transfer_id=NEW.transfer_id AND action IN('disputed','appealed');\n  IF NEW.action IN('source_reviewed','destination_confirmed','completed') AND last_dispute IS NOT NULL\n   AND NOT EXISTS(SELECT FROM public.ue_member_transfer_events WHERE transfer_id=NEW.transfer_id AND action='resolved' AND revision>last_dispute)\n  THEN RAISE EXCEPTION 'MEMBER_TRANSFER_DISPUTE_REVIEW_REQUIRED' USING ERRCODE='23514';END IF;\n  IF NEW.action='completed' AND (NOT EXISTS(SELECT FROM public.ue_member_transfer_events WHERE transfer_id=NEW.transfer_id AND action='source_reviewed' AND revision>coalesce(last_dispute,0))\n    OR NOT EXISTS(SELECT FROM public.ue_member_transfer_events WHERE transfer_id=NEW.transfer_id AND action='destination_confirmed' AND revision>coalesce(last_dispute,0)))\n  THEN RAISE EXCEPTION 'MEMBER_TRANSFER_APPROVALS_REQUIRED' USING ERRCODE='23514';END IF;\n END IF;\n RETURN NEW;\nEND ",
      returns: 'trigger',
      args: '',
      volatility: 'v',
      language: 'plpgsql',
      path: 'pg_catalog,public',
      callable: false,
    },
    {
      name: 'ue_member_identity_review_guard',
      body: "\nDECLARE actor text;prior public.ue_member_identity_review_events%ROWTYPE;target text;candidate uuid;principal text;\nBEGIN\n IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'MEMBER_IDENTITY_REVIEW_APPEND_ONLY' USING ERRCODE='23514';END IF;\n actor:=nullif(current_setting('app.current_user_id',true),'');\n IF NEW.recorded_by IS DISTINCT FROM actor OR NEW.organization_id IS DISTINCT FROM nullif(current_setting('app.current_org_id',true),'')::uuid\n OR NEW.recorded_at IS DISTINCT FROM transaction_timestamp() OR NOT (coalesce(user_management.auth_business_org_authorized(NEW.organization_id,ARRAY['admin']::text[]),false) OR (NEW.origin='import' AND NEW.status='opened' AND NEW.revision=1 AND (coalesce(user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]),false) AND EXISTS(SELECT FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[actor]) import_actor WHERE import_actor.user_id=actor AND import_actor.organization_id=NEW.organization_id AND import_actor.member_active AND import_actor.user_active AND import_actor.lifecycle_state='active' AND lower(import_actor.role)=ANY(ARRAY['admin','president','vice_president','secretary_treasurer','chief_steward','officer','steward','executive','ceo','governance']::text[])))))\n THEN RAISE EXCEPTION 'MEMBER_IDENTITY_REVIEW_ADMIN_REQUIRED' USING ERRCODE='42501';END IF;\n -- Candidate IDs are real tenant roster rows, never minted identities. Resolution revalidates its canonical subject separately.\n IF (SELECT count(DISTINCT x) FROM unnest(NEW.candidate_member_ids)x)<>cardinality(NEW.candidate_member_ids)\n OR (SELECT count(*) FROM public.organization_members WHERE organization_id=NEW.organization_id AND id=ANY(NEW.candidate_member_ids))<>cardinality(NEW.candidate_member_ids)\n THEN RAISE EXCEPTION 'MEMBER_IDENTITY_REVIEW_CANDIDATES_REQUIRED' USING ERRCODE='23514';END IF;\n IF NEW.selected_member_id IS NOT NULL THEN\n  IF NOT NEW.selected_member_id=ANY(NEW.candidate_member_ids) THEN RAISE EXCEPTION 'MEMBER_IDENTITY_REVIEW_SELECTED_CANDIDATE_REQUIRED' USING ERRCODE='23514';END IF;\n  SELECT user_id INTO target FROM public.organization_members WHERE organization_id=NEW.organization_id AND id=NEW.selected_member_id;\n END IF;\n FOR principal IN SELECT DISTINCT p FROM unnest(array_remove(ARRAY[actor,target],NULL))p ORDER BY p LOOP PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||principal,0));END LOOP;\n FOR candidate IN SELECT x FROM unnest(NEW.candidate_member_ids)x ORDER BY x LOOP PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||candidate::text,0));END LOOP;\n PERFORM pg_advisory_xact_lock(hashtextextended('ue-member-identity:'||NEW.organization_id::text||':'||NEW.source_system||':'||NEW.external_member_id,0));\n IF NOT (coalesce(user_management.auth_business_org_authorized(NEW.organization_id,ARRAY['admin']::text[]),false) OR (NEW.origin='import' AND NEW.status='opened' AND NEW.revision=1 AND (coalesce(user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]),false) AND EXISTS(SELECT FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[actor]) import_actor WHERE import_actor.user_id=actor AND import_actor.organization_id=NEW.organization_id AND import_actor.member_active AND import_actor.user_active AND import_actor.lifecycle_state='active' AND lower(import_actor.role)=ANY(ARRAY['admin','president','vice_president','secretary_treasurer','chief_steward','officer','steward','executive','ceo','governance']::text[]))))) THEN RAISE EXCEPTION 'MEMBER_IDENTITY_REVIEW_ADMIN_REQUIRED' USING ERRCODE='42501';END IF;\n SELECT * INTO prior FROM public.ue_member_identity_review_events WHERE review_id=NEW.review_id ORDER BY revision DESC LIMIT 1;\n IF NOT FOUND THEN\n  IF NEW.status<>'opened' OR NEW.revision<>1 THEN RAISE EXCEPTION 'MEMBER_IDENTITY_REVIEW_OPEN_REQUIRED' USING ERRCODE='23514';END IF;\n ELSE\n  IF prior.status<>'opened' OR NEW.revision<>prior.revision+1 OR NEW.organization_id<>prior.organization_id\n   OR NEW.origin<>prior.origin OR NEW.source_system<>prior.source_system OR NEW.external_member_id<>prior.external_member_id OR (NEW.status<>'opened' AND (NEW.review_digest<>prior.review_digest OR NEW.candidate_member_ids<>prior.candidate_member_ids)) OR (NEW.status='opened' AND (cardinality(NEW.candidate_member_ids)=0 OR NEW.candidate_member_ids=prior.candidate_member_ids))\n  THEN RAISE EXCEPTION 'MEMBER_IDENTITY_REVIEW_STALE_OR_IMMUTABLE' USING ERRCODE='23514';END IF;\n END IF;\n IF NEW.status='resolved' AND (SELECT count(*) FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[target])m WHERE m.user_id=target)<>1\n THEN RAISE EXCEPTION 'MEMBER_IDENTITY_REVIEW_CANONICAL_TARGET_REQUIRED' USING ERRCODE='42501';END IF;\n RETURN NEW;\nEND ",
      returns: 'trigger',
      args: '',
      volatility: 'v',
      language: 'plpgsql',
      path: 'pg_catalog,public',
      callable: false,
    },
    {
      name: 'ue_member_lifecycle_audit_guard',
      body: "\nDECLARE expected_action text;org uuid;\nBEGIN\n IF TG_TABLE_NAME='ue_member_lifecycle_events' THEN expected_action:='member.lifecycle.fact_recorded';org:=NEW.organization_id;\n ELSIF TG_TABLE_NAME='ue_member_transfer_events' THEN expected_action:='member.transfer.'||NEW.action;org:=nullif(current_setting('app.current_org_id',true),'')::uuid;\n ELSE expected_action:='member.identity_review.'||NEW.status;org:=NEW.organization_id;END IF;\n -- Existing canonical MVCC predicate retains xid epochs and legitimate savepoint children; restored identifiers confer no proof.\n IF NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=org AND a.resource_id::text=NEW.id::text\n  AND a.user_id::text=NEW.recorded_by AND a.action=expected_action AND a.details->>'operationId'=NEW.operation_id::text\n  AND public.ue_case_domain_row_current(a.xmin))\n THEN RAISE EXCEPTION 'MEMBER_LIFECYCLE_MANDATORY_AUDIT_REQUIRED' USING ERRCODE='23514';END IF;\n RETURN NULL;\nEND ",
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
      table_name: 'ue_member_lifecycle_events',
      name: 'ue_member_lifecycle_immutable',
      function_name: 'ue_member_lifecycle_guard',
      tgtype: 31,
      tgdeferrable: false,
      tginitdeferred: false,
      definition:
        'CREATE TRIGGER ue_member_lifecycle_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.ue_member_lifecycle_events FOR EACH ROW EXECUTE FUNCTION public.ue_member_lifecycle_guard();',
      args_hex: '',
    },
    {
      table_name: 'ue_member_transfer_events',
      name: 'ue_member_transfer_immutable',
      function_name: 'ue_member_transfer_guard',
      tgtype: 31,
      tgdeferrable: false,
      tginitdeferred: false,
      definition:
        'CREATE TRIGGER ue_member_transfer_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.ue_member_transfer_events FOR EACH ROW EXECUTE FUNCTION public.ue_member_transfer_guard();',
      args_hex: '',
    },
    {
      table_name: 'ue_member_identity_review_events',
      name: 'ue_member_identity_review_immutable',
      function_name: 'ue_member_identity_review_guard',
      tgtype: 31,
      tgdeferrable: false,
      tginitdeferred: false,
      definition:
        'CREATE TRIGGER ue_member_identity_review_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.ue_member_identity_review_events FOR EACH ROW EXECUTE FUNCTION public.ue_member_identity_review_guard();',
      args_hex: '',
    },
    {
      table_name: 'ue_member_lifecycle_events',
      name: 'ue_member_fact_audit',
      function_name: 'ue_member_lifecycle_audit_guard',
      tgtype: 5,
      tgdeferrable: true,
      tginitdeferred: true,
      definition:
        'CREATE CONSTRAINT TRIGGER ue_member_fact_audit AFTER INSERT ON public.ue_member_lifecycle_events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_member_lifecycle_audit_guard();',
      args_hex: '',
    },
    {
      table_name: 'ue_member_transfer_events',
      name: 'ue_member_transfer_audit',
      function_name: 'ue_member_lifecycle_audit_guard',
      tgtype: 5,
      tgdeferrable: true,
      tginitdeferred: true,
      definition:
        'CREATE CONSTRAINT TRIGGER ue_member_transfer_audit AFTER INSERT ON public.ue_member_transfer_events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_member_lifecycle_audit_guard();',
      args_hex: '',
    },
    {
      table_name: 'ue_member_identity_review_events',
      name: 'ue_member_identity_audit',
      function_name: 'ue_member_lifecycle_audit_guard',
      tgtype: 5,
      tgdeferrable: true,
      tginitdeferred: true,
      definition:
        'CREATE CONSTRAINT TRIGGER ue_member_identity_audit AFTER INSERT ON public.ue_member_identity_review_events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_member_lifecycle_audit_guard();',
      args_hex: '',
    },
  ],
}
