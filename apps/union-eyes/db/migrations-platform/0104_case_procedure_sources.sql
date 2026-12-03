-- PLATFORM_SQL 0104_case_procedure_sources
-- Add primary claims as an explicit existing case source. Public claims.claim_id is not claims.id.
-- Existing formal parents, evidence, dates and released migration/function bytes are preserved.
-- Version transition preflight pins each released guard body/signature/ACL and trigger before rewiring.

--> statement-breakpoint
-- No primary identity is inferred for existing formal convergence evidence.
DO $$ BEGIN
  IF EXISTS (SELECT FROM public.deadline_reassignment_convergence t
    WHERE NOT EXISTS (SELECT FROM public.grievances g WHERE g.id=t.grievance_id AND g.organization_id=t.organization_id)) THEN
    RAISE EXCEPTION 'CASE_REASSIGNMENT_LEGACY_PARENT_UNRESOLVED: preserve and explicitly resolve existing orphan/foreign evidence before upgrading';
  END IF;
END $$;
--> statement-breakpoint
DO $preimage$
DECLARE expected record; actual record;
BEGIN
  FOR expected IN SELECT * FROM (VALUES
    ('grievance_procedure_bindings','grievance_procedure_bindings_same_org','procedural_grievance_same_org','
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.grievances g WHERE g.id = NEW.grievance_id AND g.organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION ''%: grievance % is not in organization %'', TG_TABLE_NAME, NEW.grievance_id, NEW.organization_id USING ERRCODE = ''check_violation'';
  END IF;
  RETURN NEW;
END '),
    ('grievance_procedural_facts','grievance_procedural_facts_same_org','procedural_grievance_same_org','
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.grievances g WHERE g.id = NEW.grievance_id AND g.organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION ''%: grievance % is not in organization %'', TG_TABLE_NAME, NEW.grievance_id, NEW.organization_id USING ERRCODE = ''check_violation'';
  END IF;
  RETURN NEW;
END '),
    ('grievance_procedural_exceptions','grievance_procedural_exceptions_same_org','procedural_grievance_same_org','
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.grievances g WHERE g.id = NEW.grievance_id AND g.organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION ''%: grievance % is not in organization %'', TG_TABLE_NAME, NEW.grievance_id, NEW.organization_id USING ERRCODE = ''check_violation'';
  END IF;
  RETURN NEW;
END '),
    ('grievance_group_participants','grievance_group_participants_same_org','representation_grievance_same_org','
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.grievances g WHERE g.id = NEW.grievance_id AND g.organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION ''%: grievance % is not in organization %'', TG_TABLE_NAME, NEW.grievance_id, NEW.organization_id USING ERRCODE = ''check_violation'';
  END IF;
  IF TG_TABLE_NAME = ''grievance_representation_records'' AND (to_jsonb(NEW) ->> ''parent_record_id'') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.grievance_representation_records p WHERE p.id = (to_jsonb(NEW) ->> ''parent_record_id'')::uuid AND p.grievance_id = NEW.grievance_id AND p.organization_id = NEW.organization_id
  ) THEN
    RAISE EXCEPTION ''grievance_representation_records: the parent record belongs to another grievance'' USING ERRCODE = ''check_violation'';
  END IF;
  RETURN NEW;
END '),
    ('grievance_representation_records','grievance_representation_records_same_org','representation_grievance_same_org','
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.grievances g WHERE g.id = NEW.grievance_id AND g.organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION ''%: grievance % is not in organization %'', TG_TABLE_NAME, NEW.grievance_id, NEW.organization_id USING ERRCODE = ''check_violation'';
  END IF;
  IF TG_TABLE_NAME = ''grievance_representation_records'' AND (to_jsonb(NEW) ->> ''parent_record_id'') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.grievance_representation_records p WHERE p.id = (to_jsonb(NEW) ->> ''parent_record_id'')::uuid AND p.grievance_id = NEW.grievance_id AND p.organization_id = NEW.organization_id
  ) THEN
    RAISE EXCEPTION ''grievance_representation_records: the parent record belongs to another grievance'' USING ERRCODE = ''check_violation'';
  END IF;
  RETURN NEW;
END '),
    ('grievance_handoff_packets','grievance_handoff_packets_guard','grievance_handoff_packet_guard','
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.grievances g WHERE g.id = NEW.grievance_id AND g.organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION ''grievance_handoff_packets: grievance % is not in organization %'', NEW.grievance_id, NEW.organization_id USING ERRCODE = ''check_violation'';
  END IF;
  IF NEW.handoff_record_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.grievance_representation_records r
     WHERE r.id = NEW.handoff_record_id AND r.grievance_id = NEW.grievance_id AND r.organization_id = NEW.organization_id
       AND r.record_kind = ''final_level_handoff''
  ) THEN
    RAISE EXCEPTION ''grievance_handoff_packets: the handoff record is not a final-level handoff of this grievance'' USING ERRCODE = ''check_violation'';
  END IF;
  RETURN NEW;
END ')) AS v(table_name,trigger_name,function_name,body) LOOP
    SELECT p.oid,p.proname AS function_name,p.proowner,p.prosrc,p.proconfig,p.proacl,p.prosecdef,p.provolatile,p.prokind,p.pronargs,
      l.lanname,c.relowner,t.tgtype,t.tgenabled,t.tgdeferrable,t.tginitdeferred,t.tgqual,t.tgargs,
      t.tgattr::text AS tgattr, p.prorettype='pg_catalog.trigger'::regtype AS trigger_return,
      t.tgoldtable,t.tgnewtable, n.nspname AS function_schema,r.rolname AS function_owner,
      r.rolsuper,r.rolbypassrls,r.rolcanlogin,r.rolcreaterole,r.rolcreatedb
      INTO actual
      FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace cn ON cn.oid=c.relnamespace
      JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
      JOIN pg_language l ON l.oid=p.prolang JOIN pg_roles r ON r.oid=p.proowner
      WHERE cn.nspname='public' AND c.relname=expected.table_name AND t.tgname=expected.trigger_name AND NOT t.tgisinternal;
    IF NOT FOUND OR actual.function_schema<>'public' OR actual.function_name<>expected.function_name OR actual.prosrc IS DISTINCT FROM expected.body
      OR actual.pronargs<>0 OR NOT actual.trigger_return OR actual.prosecdef OR actual.provolatile<>'v'
      OR actual.prokind<>'f' OR actual.lanname<>'plpgsql' OR actual.tgtype<>7 OR actual.tgenabled<>'O'
      OR actual.tgdeferrable OR actual.tginitdeferred OR actual.tgqual IS NOT NULL
      OR length(actual.tgargs)<>0 OR actual.tgattr<>'' OR actual.tgoldtable IS NOT NULL OR actual.tgnewtable IS NOT NULL
      OR (actual.proconfig IS NOT NULL AND actual.proconfig<>ARRAY['search_path=pg_catalog, public']::text[])
      OR actual.function_owner IN ('union_eyes_runtime','union_eyes_system')
      OR (actual.proowner<>actual.relowner AND NOT (actual.function_owner='ue_v2_owner'
        AND NOT(actual.rolsuper OR actual.rolbypassrls OR actual.rolcanlogin OR actual.rolcreaterole OR actual.rolcreatedb)))
      OR EXISTS (SELECT FROM aclexplode(coalesce(actual.proacl,acldefault('f',actual.proowner))) a
        WHERE a.privilege_type<>'EXECUTE' OR a.is_grantable OR a.grantee NOT IN (0,actual.proowner))
      OR (actual.proconfig IS NULL AND actual.proowner<>actual.relowner)
      -- Owner-only EXECUTE is accepted in both forms: an owner whose default privileges revoke PUBLIC (managed databases)
      -- creates these functions without the PUBLIC grant. PUBLIC EXECUTE is accepted only on the unconfigured legacy form.
      OR (SELECT count(*) FROM aclexplode(coalesce(actual.proacl,acldefault('f',actual.proowner))))
        <> (CASE WHEN EXISTS (SELECT FROM aclexplode(coalesce(actual.proacl,acldefault('f',actual.proowner))) a
        WHERE a.grantee=0 AND a.grantor=actual.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable) THEN 2 ELSE 1 END)
      OR NOT EXISTS (SELECT FROM aclexplode(coalesce(actual.proacl,acldefault('f',actual.proowner))) a
        WHERE a.grantee=actual.proowner AND a.grantor=actual.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable)
      OR (actual.proconfig IS NOT NULL AND EXISTS (SELECT FROM aclexplode(coalesce(actual.proacl,acldefault('f',actual.proowner))) a
        WHERE a.grantee=0 AND a.grantor=actual.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable))
      OR (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname=expected.function_name)<>1 THEN
      RAISE EXCEPTION 'CASE_PROCEDURE_GUARD_PREIMAGE_MISMATCH: %.%',expected.table_name,expected.trigger_name;
    END IF;
  END LOOP;
END $preimage$;
--> statement-breakpoint
CREATE UNIQUE INDEX claims_org_public_id_key ON public.claims(organization_id,claim_id);
--> statement-breakpoint
CREATE UNIQUE INDEX grievances_org_id_key ON public.grievances(organization_id,id);
--> statement-breakpoint
CREATE UNIQUE INDEX agreements_org_id_key ON public.collective_agreements(organization_id,id);
--> statement-breakpoint
ALTER TABLE public.grievance_procedure_bindings ALTER COLUMN grievance_id DROP NOT NULL, ADD COLUMN claim_id uuid, ADD COLUMN case_kind text NOT NULL DEFAULT 'grievance';
--> statement-breakpoint
ALTER TABLE public.grievance_procedure_bindings ADD CONSTRAINT grievance_procedure_bindings_case_parent_ck CHECK ((case_kind = 'grievance' AND grievance_id IS NOT NULL AND claim_id IS NULL) OR (case_kind = 'claim' AND claim_id IS NOT NULL AND grievance_id IS NULL));
--> statement-breakpoint
ALTER TABLE public.grievance_procedure_bindings ADD CONSTRAINT grievance_procedure_bindings_claim_org_fk FOREIGN KEY(organization_id,claim_id) REFERENCES public.claims(organization_id,claim_id), ADD CONSTRAINT grievance_procedure_bindings_grievance_org_fk FOREIGN KEY(organization_id,grievance_id) REFERENCES public.grievances(organization_id,id);
--> statement-breakpoint
ALTER TABLE public.grievance_procedural_facts ALTER COLUMN grievance_id DROP NOT NULL, ADD COLUMN claim_id uuid, ADD COLUMN case_kind text NOT NULL DEFAULT 'grievance';
--> statement-breakpoint
ALTER TABLE public.grievance_procedural_facts ADD CONSTRAINT grievance_procedural_facts_case_parent_ck CHECK ((case_kind = 'grievance' AND grievance_id IS NOT NULL AND claim_id IS NULL) OR (case_kind = 'claim' AND claim_id IS NOT NULL AND grievance_id IS NULL));
--> statement-breakpoint
ALTER TABLE public.grievance_procedural_facts ADD CONSTRAINT grievance_procedural_facts_claim_org_fk FOREIGN KEY(organization_id,claim_id) REFERENCES public.claims(organization_id,claim_id), ADD CONSTRAINT grievance_procedural_facts_grievance_org_fk FOREIGN KEY(organization_id,grievance_id) REFERENCES public.grievances(organization_id,id);
--> statement-breakpoint
ALTER TABLE public.grievance_procedural_exceptions ALTER COLUMN grievance_id DROP NOT NULL, ADD COLUMN claim_id uuid, ADD COLUMN case_kind text NOT NULL DEFAULT 'grievance';
--> statement-breakpoint
ALTER TABLE public.grievance_procedural_exceptions ADD CONSTRAINT grievance_procedural_exceptions_case_parent_ck CHECK ((case_kind = 'grievance' AND grievance_id IS NOT NULL AND claim_id IS NULL) OR (case_kind = 'claim' AND claim_id IS NOT NULL AND grievance_id IS NULL));
--> statement-breakpoint
ALTER TABLE public.grievance_procedural_exceptions ADD CONSTRAINT grievance_procedural_exceptions_claim_org_fk FOREIGN KEY(organization_id,claim_id) REFERENCES public.claims(organization_id,claim_id), ADD CONSTRAINT grievance_procedural_exceptions_grievance_org_fk FOREIGN KEY(organization_id,grievance_id) REFERENCES public.grievances(organization_id,id);
--> statement-breakpoint
ALTER TABLE public.grievance_group_participants ALTER COLUMN grievance_id DROP NOT NULL, ADD COLUMN claim_id uuid, ADD COLUMN case_kind text NOT NULL DEFAULT 'grievance';
--> statement-breakpoint
ALTER TABLE public.grievance_group_participants ADD CONSTRAINT grievance_group_participants_case_parent_ck CHECK ((case_kind = 'grievance' AND grievance_id IS NOT NULL AND claim_id IS NULL) OR (case_kind = 'claim' AND claim_id IS NOT NULL AND grievance_id IS NULL));
--> statement-breakpoint
ALTER TABLE public.grievance_group_participants ADD CONSTRAINT grievance_group_participants_claim_org_fk FOREIGN KEY(organization_id,claim_id) REFERENCES public.claims(organization_id,claim_id), ADD CONSTRAINT grievance_group_participants_grievance_org_fk FOREIGN KEY(organization_id,grievance_id) REFERENCES public.grievances(organization_id,id);
--> statement-breakpoint
ALTER TABLE public.grievance_representation_records ALTER COLUMN grievance_id DROP NOT NULL, ADD COLUMN claim_id uuid, ADD COLUMN case_kind text NOT NULL DEFAULT 'grievance';
--> statement-breakpoint
ALTER TABLE public.grievance_representation_records ADD CONSTRAINT grievance_representation_records_case_parent_ck CHECK ((case_kind = 'grievance' AND grievance_id IS NOT NULL AND claim_id IS NULL) OR (case_kind = 'claim' AND claim_id IS NOT NULL AND grievance_id IS NULL));
--> statement-breakpoint
ALTER TABLE public.grievance_representation_records ADD CONSTRAINT grievance_representation_records_claim_org_fk FOREIGN KEY(organization_id,claim_id) REFERENCES public.claims(organization_id,claim_id), ADD CONSTRAINT grievance_representation_records_grievance_org_fk FOREIGN KEY(organization_id,grievance_id) REFERENCES public.grievances(organization_id,id);
--> statement-breakpoint
ALTER TABLE public.grievance_handoff_packets ALTER COLUMN grievance_id DROP NOT NULL, ADD COLUMN claim_id uuid, ADD COLUMN case_kind text NOT NULL DEFAULT 'grievance';
--> statement-breakpoint
ALTER TABLE public.grievance_handoff_packets ADD CONSTRAINT grievance_handoff_packets_case_parent_ck CHECK ((case_kind = 'grievance' AND grievance_id IS NOT NULL AND claim_id IS NULL) OR (case_kind = 'claim' AND claim_id IS NOT NULL AND grievance_id IS NULL));
--> statement-breakpoint
ALTER TABLE public.grievance_handoff_packets ADD CONSTRAINT grievance_handoff_packets_claim_org_fk FOREIGN KEY(organization_id,claim_id) REFERENCES public.claims(organization_id,claim_id), ADD CONSTRAINT grievance_handoff_packets_grievance_org_fk FOREIGN KEY(organization_id,grievance_id) REFERENCES public.grievances(organization_id,id);
--> statement-breakpoint
ALTER TABLE public.grievance_procedure_bindings ADD COLUMN agreement_id uuid, ADD CONSTRAINT procedure_bindings_agreement_org_fk FOREIGN KEY(organization_id,agreement_id) REFERENCES public.collective_agreements(organization_id,id);
--> statement-breakpoint
CREATE UNIQUE INDEX procedure_bindings_claim_current ON public.grievance_procedure_bindings(organization_id,claim_id) WHERE case_kind='claim' AND superseded_at IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX procedure_exceptions_claim_open ON public.grievance_procedural_exceptions(organization_id,claim_id,clock_key) WHERE case_kind='claim' AND status='open';
--> statement-breakpoint
CREATE UNIQUE INDEX group_participants_claim_active ON public.grievance_group_participants(organization_id,claim_id,member_user_id) WHERE case_kind='claim' AND withdrawn_at IS NULL;
--> statement-breakpoint
ALTER TABLE public.claim_deadlines
 ADD COLUMN confirmation_status varchar(32) NOT NULL DEFAULT 'LEGACY_RECORDED',
 ADD COLUMN calculated_due_date timestamptz,
 ADD COLUMN calculation_provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
 ADD COLUMN override_due_date timestamptz, ADD COLUMN override_reason text, ADD COLUMN override_at timestamptz, ADD COLUMN override_by text,
 ADD COLUMN confirmed_at timestamptz, ADD COLUMN confirmed_by text,
 ADD COLUMN superseded_at timestamptz, ADD COLUMN superseded_by text,
 ADD COLUMN reminder_days integer[] DEFAULT ARRAY[7,3,1];
--> statement-breakpoint
ALTER TABLE public.claim_deadlines ADD CONSTRAINT claim_deadlines_confirmation_ck CHECK (confirmation_status IN ('LEGACY_RECORDED','SYSTEM_CALCULATED','HUMAN_CONFIRMED','OVERRIDDEN','SUPERSEDED'));
--> statement-breakpoint
ALTER TABLE public.claim_deadlines ADD CONSTRAINT claim_deadlines_calculated_ck CHECK (confirmation_status <> 'SYSTEM_CALCULATED' OR (calculated_due_date IS NOT NULL AND jsonb_typeof(calculation_provenance) = 'object' AND calculation_provenance <> '{}'::jsonb));
--> statement-breakpoint
ALTER TABLE public.claim_deadlines ADD CONSTRAINT claim_deadlines_confirmed_ck CHECK (confirmation_status <> 'HUMAN_CONFIRMED' OR (confirmed_at IS NOT NULL AND confirmed_by IS NOT NULL AND length(btrim(confirmed_by)) > 0));
--> statement-breakpoint
ALTER TABLE public.claim_deadlines ADD CONSTRAINT claim_deadlines_override_ck CHECK (confirmation_status <> 'OVERRIDDEN' OR (override_due_date IS NOT NULL AND override_at IS NOT NULL AND override_by IS NOT NULL AND length(btrim(override_by)) > 0 AND override_reason IS NOT NULL AND length(btrim(override_reason)) > 0 AND confirmed_at IS NOT NULL AND confirmed_by IS NOT NULL AND length(btrim(confirmed_by)) > 0));
--> statement-breakpoint
ALTER TABLE public.claim_deadlines ADD CONSTRAINT claim_deadlines_superseded_ck CHECK ((superseded_by IS NULL) = (superseded_at IS NULL) AND (confirmation_status <> 'SUPERSEDED' OR superseded_at IS NOT NULL));
--> statement-breakpoint
ALTER TABLE public.claim_deadlines ADD CONSTRAINT claim_deadlines_claim_org_fk FOREIGN KEY(organization_id,claim_id) REFERENCES public.claims(organization_id,claim_id);
--> statement-breakpoint
ALTER TABLE public.deadline_reminders ADD COLUMN authority_capability text, ADD COLUMN first_dispatch_at timestamptz(3), ADD COLUMN delivery_intent jsonb, ADD CONSTRAINT deadline_reminders_capability_ck CHECK (authority_capability IS NULL OR authority_capability ~ '^[0-9a-f]{64}$');
--> statement-breakpoint
ALTER TABLE public.deadline_reminders ADD CONSTRAINT deadline_reminders_dispatch_intent_ck CHECK ((first_dispatch_at IS NULL AND delivery_intent IS NULL) OR (first_dispatch_at IS NOT NULL AND delivery_intent IS NOT NULL AND jsonb_typeof(delivery_intent) = 'object' AND delivery_intent <> '{}'::jsonb));
--> statement-breakpoint
-- The predecessor index is found by its exact definition, so a database whose installer named it differently (a canonical
-- V2 database) is upgraded too; anything other than exactly one such index refuses.
DO $ue_0104_index$
DECLARE target text;
BEGIN
  SELECT string_agg(format('%I.%I',n.nspname,c.relname),',') INTO target FROM pg_index i
    JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE i.indrelid='public.deadline_reminders'::regclass
     AND regexp_replace(pg_get_indexdef(i.indexrelid),'^(CREATE (UNIQUE )?INDEX )\S+ ON ','\1ON ')='CREATE UNIQUE INDEX ON public.deadline_reminders USING btree (source_deadline_id, recipient_email_hash, offset_days, reminder_kind) WHERE (status = ''pending''::text)';
  IF target IS NULL OR position(',' IN target)>0 THEN
    RAISE EXCEPTION 'CASE_PROCEDURE_PREDECESSOR_INDEX_NOT_UNIQUE: deadline_reminders_pending_uidx';
  END IF;
  EXECUTE 'DROP INDEX '||target;
END $ue_0104_index$;
--> statement-breakpoint
CREATE UNIQUE INDEX deadline_reminders_pending_uidx ON public.deadline_reminders(organization_id,source_table,source_deadline_id,recipient_email_hash,offset_days,reminder_kind) WHERE status='pending';
--> statement-breakpoint
-- The predecessor index is found by its exact definition, so a database whose installer named it differently (a canonical
-- V2 database) is upgraded too; anything other than exactly one such index refuses.
DO $ue_0104_index$
DECLARE target text;
BEGIN
  SELECT string_agg(format('%I.%I',n.nspname,c.relname),',') INTO target FROM pg_index i
    JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE i.indrelid='public.deadline_reminders'::regclass
     AND regexp_replace(pg_get_indexdef(i.indexrelid),'^(CREATE (UNIQUE )?INDEX )\S+ ON ','\1ON ')='CREATE INDEX ON public.deadline_reminders USING btree (source_deadline_id, status)';
  IF target IS NULL OR position(',' IN target)>0 THEN
    RAISE EXCEPTION 'CASE_PROCEDURE_PREDECESSOR_INDEX_NOT_UNIQUE: deadline_reminders_source_lookup_idx';
  END IF;
  EXECUTE 'DROP INDEX '||target;
END $ue_0104_index$;
--> statement-breakpoint
CREATE INDEX deadline_reminders_source_lookup_idx ON public.deadline_reminders(organization_id,source_table,source_deadline_id,status);
--> statement-breakpoint
CREATE FUNCTION public.procedure_case_parent_guard_v2() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $case_parent$
DECLARE parent_id uuid := coalesce(NEW.claim_id,NEW.grievance_id); parent_record uuid;
BEGIN
  IF NOT ((NEW.case_kind='claim' AND NEW.claim_id IS NOT NULL AND NEW.grievance_id IS NULL)
    OR (NEW.case_kind='grievance' AND NEW.grievance_id IS NOT NULL AND NEW.claim_id IS NULL)) THEN
    RAISE EXCEPTION 'CASE_PROCEDURE_EXACT_PARENT_REQUIRED' USING ERRCODE='23514';
  END IF;
  IF NEW.case_kind='claim' THEN
    IF NOT EXISTS (SELECT FROM public.claims c WHERE c.claim_id=NEW.claim_id AND c.organization_id=NEW.organization_id) THEN
      RAISE EXCEPTION 'CASE_PROCEDURE_CLAIM_ORGANIZATION_MISMATCH' USING ERRCODE='23514';
    END IF;
  ELSIF NOT EXISTS (SELECT FROM public.grievances g WHERE g.id=NEW.grievance_id AND g.organization_id=NEW.organization_id) THEN
    RAISE EXCEPTION 'CASE_PROCEDURE_GRIEVANCE_ORGANIZATION_MISMATCH' USING ERRCODE='23514';
  END IF;
  IF TG_TABLE_NAME='grievance_procedure_bindings' AND (to_jsonb(NEW)->>'agreement_id') IS NOT NULL THEN
    IF NOT EXISTS (SELECT FROM public.collective_agreements a
      WHERE a.id=(to_jsonb(NEW)->>'agreement_id')::uuid AND a.organization_id=NEW.organization_id) THEN
      RAISE EXCEPTION 'CASE_PROCEDURE_AGREEMENT_ORGANIZATION_MISMATCH' USING ERRCODE='23514';
    END IF;
    IF NEW.case_kind='grievance' AND NOT EXISTS (SELECT FROM public.grievances g
      WHERE g.id=NEW.grievance_id AND g.organization_id=NEW.organization_id AND g.cba_id=(to_jsonb(NEW)->>'agreement_id')::uuid) THEN
      RAISE EXCEPTION 'CASE_PROCEDURE_FORMAL_AGREEMENT_MISMATCH' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_TABLE_NAME='grievance_representation_records' THEN
    parent_record := (to_jsonb(NEW)->>'parent_record_id')::uuid;
    IF parent_record IS NOT NULL AND NOT EXISTS (SELECT FROM public.grievance_representation_records p
      WHERE p.id=parent_record AND p.organization_id=NEW.organization_id AND p.case_kind=NEW.case_kind
        AND p.claim_id IS NOT DISTINCT FROM NEW.claim_id AND p.grievance_id IS NOT DISTINCT FROM NEW.grievance_id) THEN
      RAISE EXCEPTION 'CASE_REPRESENTATION_PARENT_MISMATCH' USING ERRCODE='23514';
    END IF;
  ELSIF TG_TABLE_NAME='grievance_handoff_packets' THEN
    parent_record := (to_jsonb(NEW)->>'handoff_record_id')::uuid;
    IF parent_record IS NOT NULL AND NOT EXISTS (SELECT FROM public.grievance_representation_records p
      WHERE p.id=parent_record AND p.organization_id=NEW.organization_id AND p.case_kind=NEW.case_kind
        AND p.claim_id IS NOT DISTINCT FROM NEW.claim_id AND p.grievance_id IS NOT DISTINCT FROM NEW.grievance_id
        AND p.record_kind='final_level_handoff') THEN
      RAISE EXCEPTION 'CASE_HANDOFF_RECORD_MISMATCH' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $case_parent$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.procedure_case_parent_guard_v2() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
DROP TRIGGER grievance_procedure_bindings_same_org ON public.grievance_procedure_bindings;
--> statement-breakpoint
CREATE TRIGGER grievance_procedure_bindings_same_org BEFORE INSERT ON public.grievance_procedure_bindings FOR EACH ROW EXECUTE FUNCTION public.procedure_case_parent_guard_v2();
--> statement-breakpoint
DROP TRIGGER grievance_procedural_facts_same_org ON public.grievance_procedural_facts;
--> statement-breakpoint
CREATE TRIGGER grievance_procedural_facts_same_org BEFORE INSERT ON public.grievance_procedural_facts FOR EACH ROW EXECUTE FUNCTION public.procedure_case_parent_guard_v2();
--> statement-breakpoint
DROP TRIGGER grievance_procedural_exceptions_same_org ON public.grievance_procedural_exceptions;
--> statement-breakpoint
CREATE TRIGGER grievance_procedural_exceptions_same_org BEFORE INSERT ON public.grievance_procedural_exceptions FOR EACH ROW EXECUTE FUNCTION public.procedure_case_parent_guard_v2();
--> statement-breakpoint
DROP TRIGGER grievance_group_participants_same_org ON public.grievance_group_participants;
--> statement-breakpoint
CREATE TRIGGER grievance_group_participants_same_org BEFORE INSERT ON public.grievance_group_participants FOR EACH ROW EXECUTE FUNCTION public.procedure_case_parent_guard_v2();
--> statement-breakpoint
DROP TRIGGER grievance_representation_records_same_org ON public.grievance_representation_records;
--> statement-breakpoint
CREATE TRIGGER grievance_representation_records_same_org BEFORE INSERT ON public.grievance_representation_records FOR EACH ROW EXECUTE FUNCTION public.procedure_case_parent_guard_v2();
--> statement-breakpoint
DROP TRIGGER grievance_handoff_packets_guard ON public.grievance_handoff_packets;
--> statement-breakpoint
CREATE TRIGGER grievance_handoff_packets_guard BEFORE INSERT ON public.grievance_handoff_packets FOR EACH ROW EXECUTE FUNCTION public.procedure_case_parent_guard_v2();
--> statement-breakpoint
CREATE FUNCTION public.procedure_deadline_guard_v2() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $source_guard$
BEGIN
  IF TG_TABLE_NAME NOT IN ('claim_deadlines','grievance_deadlines') THEN
    RAISE EXCEPTION 'CASE_DEADLINE_SOURCE_TABLE_REQUIRED' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'CASE_DEADLINE_EVIDENCE_RETAINED' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' THEN
    IF TG_TABLE_NAME='claim_deadlines' THEN
      IF NEW.claim_id IS DISTINCT FROM OLD.claim_id OR NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
        RAISE EXCEPTION 'CASE_DEADLINE_PARENT_IMMUTABLE' USING ERRCODE='23514';
      END IF;
    ELSIF TG_TABLE_NAME='grievance_deadlines' THEN
      IF NEW.grievance_id IS DISTINCT FROM OLD.grievance_id THEN
        RAISE EXCEPTION 'CASE_DEADLINE_PARENT_IMMUTABLE' USING ERRCODE='23514';
      END IF;
    END IF;
    IF NEW.due_date IS DISTINCT FROM OLD.due_date AND NOT (
      (OLD.confirmation_status='SYSTEM_CALCULATED' AND NEW.confirmation_status='SYSTEM_CALCULATED'
        AND OLD.confirmed_at IS NULL AND OLD.override_at IS NULL)
      OR (NEW.confirmation_status='HUMAN_CONFIRMED' AND NEW.confirmed_at IS NOT NULL
        AND (NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at OR NEW.confirmed_by IS DISTINCT FROM OLD.confirmed_by))
      OR (NEW.confirmation_status='OVERRIDDEN' AND NEW.override_at IS NOT NULL
        AND (NEW.override_at IS DISTINCT FROM OLD.override_at OR NEW.override_by IS DISTINCT FROM OLD.override_by))
    ) THEN RAISE EXCEPTION 'CASE_DEADLINE_DATE_DECISION_REQUIRED' USING ERRCODE='23514'; END IF;
    IF OLD.confirmation_status='SUPERSEDED' AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
      RAISE EXCEPTION 'CASE_DEADLINE_SUPERSEDED_IMMUTABLE' USING ERRCODE='23514';
    END IF;
    IF (OLD.calculated_due_date IS DISTINCT FROM NEW.calculated_due_date
      OR OLD.calculation_provenance IS DISTINCT FROM NEW.calculation_provenance)
      AND NOT (OLD.confirmation_status='SYSTEM_CALCULATED' AND NEW.confirmation_status='SYSTEM_CALCULATED'
        AND OLD.confirmed_at IS NULL AND OLD.override_at IS NULL) THEN
      RAISE EXCEPTION 'CASE_DEADLINE_CONFIRMED_CALCULATION_IMMUTABLE' USING ERRCODE='23514';
    END IF;
  END IF;
  -- Retained legacy rows are not silently recertified by a completion/lease update.
  IF TG_OP='INSERT' OR NEW.confirmation_status IS DISTINCT FROM OLD.confirmation_status
    OR NEW.calculated_due_date IS DISTINCT FROM OLD.calculated_due_date OR NEW.calculation_provenance IS DISTINCT FROM OLD.calculation_provenance
    OR NEW.due_date IS DISTINCT FROM OLD.due_date
    OR NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at OR NEW.confirmed_by IS DISTINCT FROM OLD.confirmed_by
    OR NEW.override_due_date IS DISTINCT FROM OLD.override_due_date OR NEW.override_reason IS DISTINCT FROM OLD.override_reason
    OR NEW.override_at IS DISTINCT FROM OLD.override_at OR NEW.override_by IS DISTINCT FROM OLD.override_by THEN
    IF NEW.confirmation_status NOT IN ('LEGACY_RECORDED','SYSTEM_CALCULATED','HUMAN_CONFIRMED','OVERRIDDEN','SUPERSEDED') THEN
      RAISE EXCEPTION 'CASE_DEADLINE_CONFIRMATION_STATE_REQUIRED' USING ERRCODE='23514';
    ELSIF NEW.confirmation_status='SYSTEM_CALCULATED' AND (NEW.calculated_due_date IS NULL
      OR NEW.due_date IS DISTINCT FROM NEW.calculated_due_date OR NEW.calculation_provenance IS NULL OR jsonb_typeof(NEW.calculation_provenance)<>'object' OR NEW.calculation_provenance='{}'::jsonb) THEN
      RAISE EXCEPTION 'CASE_DEADLINE_CALCULATION_EVIDENCE_REQUIRED' USING ERRCODE='23514';
    ELSIF NEW.confirmation_status IN ('HUMAN_CONFIRMED','OVERRIDDEN') AND (NEW.confirmed_at IS NULL OR coalesce(btrim(NEW.confirmed_by),'')='') THEN
      RAISE EXCEPTION 'CASE_DEADLINE_CONFIRMATION_EVIDENCE_REQUIRED' USING ERRCODE='23514';
    ELSIF NEW.confirmation_status='OVERRIDDEN' AND (NEW.override_due_date IS NULL OR NEW.override_at IS NULL
      OR coalesce(btrim(NEW.override_by),'')='' OR coalesce(btrim(NEW.override_reason),'')='') THEN
      RAISE EXCEPTION 'CASE_DEADLINE_OVERRIDE_EVIDENCE_REQUIRED' USING ERRCODE='23514';
    ELSIF NEW.confirmation_status='SUPERSEDED' AND (NEW.superseded_at IS NULL OR coalesce(btrim(NEW.superseded_by),'')='') THEN
      RAISE EXCEPTION 'CASE_DEADLINE_SUPERSESSION_EVIDENCE_REQUIRED' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $source_guard$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.procedure_deadline_guard_v2() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
CREATE TRIGGER claim_deadlines_case_source_guard BEFORE INSERT OR UPDATE OR DELETE ON public.claim_deadlines FOR EACH ROW EXECUTE FUNCTION public.procedure_deadline_guard_v2();
--> statement-breakpoint
CREATE TRIGGER grievance_deadlines_case_source_guard BEFORE INSERT OR UPDATE OR DELETE ON public.grievance_deadlines FOR EACH ROW EXECUTE FUNCTION public.procedure_deadline_guard_v2();
--> statement-breakpoint
CREATE FUNCTION public.procedure_reminder_source_guard_v2() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $source_guard$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'CASE_REMINDER_EVIDENCE_RETAINED' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD.first_dispatch_at IS NOT NULL OR OLD.delivery_intent IS NOT NULL THEN
      IF NEW.first_dispatch_at IS DISTINCT FROM OLD.first_dispatch_at OR NEW.delivery_intent IS DISTINCT FROM OLD.delivery_intent THEN
        RAISE EXCEPTION 'CASE_REMINDER_DISPATCH_INTENT_IMMUTABLE' USING ERRCODE='23514';
      END IF;
    ELSIF NEW.first_dispatch_at IS NOT NULL OR NEW.delivery_intent IS NOT NULL THEN
      IF current_user<>'union_eyes_system' OR NEW.first_dispatch_at IS NULL OR NOT isfinite(NEW.first_dispatch_at)
        OR NEW.first_dispatch_at>clock_timestamp() OR NEW.delivery_intent IS NULL OR jsonb_typeof(NEW.delivery_intent)<>'object'
        OR NEW.delivery_intent='{}'::jsonb THEN
        RAISE EXCEPTION 'CASE_REMINDER_SYSTEM_DISPATCH_INTENT_REQUIRED' USING ERRCODE='42501';
      END IF;
      IF NEW.authority_capability IS NULL OR NEW.delivery_intent->>'purpose' IS DISTINCT FROM 'deadline_reminder_email_v1'
        OR jsonb_typeof(NEW.delivery_intent->'version') IS DISTINCT FROM 'number' OR NEW.delivery_intent->>'version' IS DISTINCT FROM '1'
        OR NEW.delivery_intent->>'reminderId' IS DISTINCT FROM NEW.id::text
        OR NEW.delivery_intent->>'organizationId' IS DISTINCT FROM NEW.organization_id::text
        OR NEW.delivery_intent->>'sourceTable' IS DISTINCT FROM NEW.source_table
        OR NEW.delivery_intent->>'sourceDeadlineId' IS DISTINCT FROM NEW.source_deadline_id::text
        OR NEW.delivery_intent->>'recipientUserId' IS DISTINCT FROM NEW.recipient_user_id
        OR NEW.delivery_intent->>'recipientRole' IS DISTINCT FROM NEW.recipient_role
        OR NEW.delivery_intent->>'recipientEmailHash' IS DISTINCT FROM NEW.recipient_email_hash
        OR NEW.delivery_intent->>'authorityCapabilityHash' IS DISTINCT FROM encode(sha256(convert_to(NEW.authority_capability,'UTF8')),'hex')
        OR NEW.delivery_intent->>'provider' IS DISTINCT FROM 'resend'
        OR (NEW.delivery_intent->>'createdAt')::timestamptz IS DISTINCT FROM NEW.first_dispatch_at
        OR (NEW.delivery_intent->>'expiresAt')::timestamptz IS NULL
        OR (NEW.delivery_intent->>'expiresAt')::timestamptz<=NEW.first_dispatch_at
        OR (NEW.delivery_intent->>'expiresAt')::timestamptz>NEW.first_dispatch_at+interval '23 hours'
        OR coalesce(btrim(NEW.delivery_intent->>'idempotencyKey'),'')=''
        OR coalesce(btrim(NEW.delivery_intent->>'seal'),'')=''
        OR jsonb_typeof(NEW.delivery_intent->'mail') IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'CASE_REMINDER_DISPATCH_INTENT_BINDING_REQUIRED' USING ERRCODE='23514';
      END IF;
    END IF;
    IF NEW.source_table IS DISTINCT FROM OLD.source_table OR NEW.source_deadline_id IS DISTINCT FROM OLD.source_deadline_id
      OR NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
      RAISE EXCEPTION 'CASE_REMINDER_SOURCE_IMMUTABLE' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.first_dispatch_at IS NOT NULL OR NEW.delivery_intent IS NOT NULL THEN
    RAISE EXCEPTION 'CASE_REMINDER_DISPATCH_START_REQUIRES_COMMITTED_QUEUE' USING ERRCODE='23514';
  END IF;
  IF NEW.source_table='claim_deadlines' THEN
    IF NOT EXISTS (SELECT FROM public.claim_deadlines d WHERE d.id=NEW.source_deadline_id AND d.organization_id=NEW.organization_id) THEN
      RAISE EXCEPTION 'CASE_REMINDER_PRIMARY_SOURCE_ORGANIZATION_MISMATCH' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.source_table='grievance_deadlines' THEN
    IF NOT EXISTS (SELECT FROM public.grievance_deadlines d JOIN public.grievances g ON g.id=d.grievance_id
      WHERE d.id=NEW.source_deadline_id AND g.organization_id=NEW.organization_id) THEN
      RAISE EXCEPTION 'CASE_REMINDER_FORMAL_SOURCE_ORGANIZATION_MISMATCH' USING ERRCODE='23514';
    END IF;
  ELSE RAISE EXCEPTION 'CASE_REMINDER_SOURCE_KIND_REQUIRED' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $source_guard$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.procedure_reminder_source_guard_v2() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
CREATE TRIGGER deadline_reminders_case_source_guard BEFORE INSERT OR UPDATE OR DELETE ON public.deadline_reminders FOR EACH ROW EXECUTE FUNCTION public.procedure_reminder_source_guard_v2();
--> statement-breakpoint
ALTER TABLE public.deadline_reassignment_convergence ADD COLUMN case_kind text NOT NULL DEFAULT 'grievance',
  ADD COLUMN claim_id uuid, ALTER COLUMN grievance_id DROP NOT NULL, ALTER COLUMN new_assignee_id DROP NOT NULL,
  ADD CONSTRAINT deadline_reassignment_convergence_case_parent_ck CHECK ((case_kind='grievance' AND grievance_id IS NOT NULL AND claim_id IS NULL) OR (case_kind='claim' AND claim_id IS NOT NULL AND grievance_id IS NULL)),
  ADD CONSTRAINT deadline_reassignment_convergence_claim_org_fk FOREIGN KEY(organization_id,claim_id) REFERENCES public.claims(organization_id,claim_id),
  ADD CONSTRAINT deadline_reassignment_convergence_grievance_org_fk FOREIGN KEY(organization_id,grievance_id) REFERENCES public.grievances(organization_id,id);
-- The predecessor index is found by its exact definition, so a database whose installer named it differently (a canonical
-- V2 database) is upgraded too; anything other than exactly one such index refuses.
DO $ue_0104_index$
DECLARE target text;
BEGIN
  SELECT string_agg(format('%I.%I',n.nspname,c.relname),',') INTO target FROM pg_index i
    JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE i.indrelid='public.deadline_reassignment_convergence'::regclass
     AND regexp_replace(pg_get_indexdef(i.indexrelid),'^(CREATE (UNIQUE )?INDEX )\S+ ON ','\1ON ')='CREATE INDEX ON public.deadline_reassignment_convergence USING btree (grievance_id) WHERE (status = ''pending''::text)';
  IF target IS NULL OR position(',' IN target)>0 THEN
    RAISE EXCEPTION 'CASE_PROCEDURE_PREDECESSOR_INDEX_NOT_UNIQUE: deadline_reassignment_convergence_pending_idx';
  END IF;
  EXECUTE 'DROP INDEX '||target;
END $ue_0104_index$;
CREATE INDEX deadline_reassignment_convergence_pending_idx ON public.deadline_reassignment_convergence(organization_id,case_kind,claim_id,grievance_id) WHERE status='pending';
--> statement-breakpoint
CREATE FUNCTION public.procedure_reassignment_guard_v2() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $source_guard$
DECLARE mutable text[] := ARRAY['status','attempt_count','last_error','last_attempted_at','converged_at','updated_at'];
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'CASE_REASSIGNMENT_EVIDENCE_RETAINED' USING ERRCODE='42501'; END IF;
  IF TG_OP='UPDATE' THEN
    IF to_jsonb(NEW)=to_jsonb(OLD) THEN RETURN NEW; END IF;
    IF current_user<>'union_eyes_system' OR OLD.status<>'pending'
      OR NEW.status NOT IN ('pending','converged')
      OR (to_jsonb(NEW)-mutable) IS DISTINCT FROM (to_jsonb(OLD)-mutable)
      OR NEW.attempt_count<OLD.attempt_count OR NEW.attempt_count>OLD.attempt_count+1
      OR (NEW.status='converged' AND NEW.converged_at IS NULL)
      OR (NEW.status='pending' AND NEW.converged_at IS NOT NULL) THEN
      RAISE EXCEPTION 'CASE_REASSIGNMENT_IMMUTABLE_OR_SYSTEM_SETTLEMENT_REQUIRED' USING ERRCODE='42501';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status<>'pending' OR NEW.attempt_count<>0 OR NEW.last_error IS NOT NULL
    OR NEW.last_attempted_at IS NOT NULL OR NEW.converged_at IS NOT NULL THEN
    RAISE EXCEPTION 'CASE_REASSIGNMENT_INITIAL_PENDING_REQUIRED' USING ERRCODE='23514';
  END IF;
  IF NEW.case_kind='claim' AND NEW.claim_id IS NOT NULL AND NEW.grievance_id IS NULL THEN
    IF NOT EXISTS (SELECT FROM public.claims c WHERE c.claim_id=NEW.claim_id AND c.organization_id=NEW.organization_id) THEN
      RAISE EXCEPTION 'CASE_REASSIGNMENT_PRIMARY_PARENT_REQUIRED' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.case_kind='grievance' AND NEW.grievance_id IS NOT NULL AND NEW.claim_id IS NULL THEN
    IF NOT EXISTS (SELECT FROM public.grievances g WHERE g.id=NEW.grievance_id AND g.organization_id=NEW.organization_id) THEN
      RAISE EXCEPTION 'CASE_REASSIGNMENT_FORMAL_PARENT_REQUIRED' USING ERRCODE='23514';
    END IF;
  ELSE RAISE EXCEPTION 'CASE_REASSIGNMENT_EXACT_PARENT_REQUIRED' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $source_guard$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.procedure_reassignment_guard_v2() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
CREATE TRIGGER deadline_reassignment_convergence_case_source_guard BEFORE INSERT OR UPDATE OR DELETE ON public.deadline_reassignment_convergence FOR EACH ROW EXECUTE FUNCTION public.procedure_reassignment_guard_v2();
--> statement-breakpoint
-- BEGIN DEADLINE_REMINDER_AUTHORITY_PROGRAM
DO $ue_deadline_upgrade$
  DECLARE expected jsonb:='[{"schema":"public","name":"ue_case_domain_authorized","signature":"public.ue_case_domain_authorized(uuid,uuid,text)","owner":"nzila_auth_org_authority_reader","bodyDigest":"3fc130d47c93249672ea9c73ba41546088d4bceee5776ebb15d12a8fded938d0","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","target_case_id","requested_action"],"argumentModes":null,"allArgumentTypes":["uuid","uuid","text"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_external_read_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_case_domain_row_current","signature":"public.ue_case_domain_row_current(xid)","owner":"nzila_auth_org_authority_reader","bodyDigest":"4c8b95f65928162a5ddc571447f4ebd2807d613e1cb4b22ad49f8602ab8a1334","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_xmin"],"argumentModes":null,"allArgumentTypes":["xid"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_check_case_history_audit","signature":"public.ue_check_case_history_audit()","owner":"nzila_auth_org_authority_reader","bodyDigest":"1a3f11dcbe9553e9dc7aea2e4f71fbb81e431777fe4236e182bbfef0f1ebffa8","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_check_claim_journal_audit","signature":"public.ue_check_claim_journal_audit()","owner":"nzila_auth_org_authority_reader","bodyDigest":"c01993bf93573b832e5a5ea4bd2d02ab1d4dab9147635e0eb0289eaf862fae82","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_check_grievance_transition_audit","signature":"public.ue_check_grievance_transition_audit()","owner":"nzila_auth_org_authority_reader","bodyDigest":"47baa36836e7ddc1b16a08f96033e48d78f5d73b3def8f6850664d6d4dd80d3b","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_claims_record_status_transition","signature":"public.ue_claims_record_status_transition()","owner":"nzila_auth_org_authority_reader","bodyDigest":"319d9688e392018a93ed6fe5fc6455a9823257715addb650c0a295e716e50197","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_guard_queued_mail_capability","signature":"public.ue_guard_queued_mail_capability()","owner":"ue_v2_owner","bodyDigest":"af806b2146c202f3f728c29661c989b28b4ea3801e24db43790c8f0238e544b9","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_issue_queued_case_mail","signature":"public.ue_issue_queued_case_mail(uuid)","owner":"nzila_auth_org_authority_reader","bodyDigest":"68dd09050cb12a06ed13be27d86b3287ecbc8feb0c88b2346ec1d205f14d4f8f","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"jsonb","returnsSet":false,"argumentNames":["queue_id"],"argumentModes":null,"allArgumentTypes":["uuid"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_load_queued_case_mail","signature":"public.ue_load_queued_case_mail(jsonb)","owner":"nzila_auth_org_authority_reader","bodyDigest":"7a9952ce71f0d7e1d682896cb689d99db2de3cb9c7560c9da09979d8acb9a8f5","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"jsonb","returnsSet":false,"argumentNames":["task"],"argumentModes":null,"allArgumentTypes":["jsonb"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false}]},{"schema":"public","name":"ue_lock_queued_mail_authority","signature":"public.ue_lock_queued_mail_authority()","owner":"ue_v2_owner","bodyDigest":"17175d510d2b7630b7b98fca30fc38ec27304c194b66917448e0749d5e5198a6","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_queued_case_mail_context","signature":"public.ue_queued_case_mail_context(uuid,text)","owner":"nzila_auth_org_authority_reader","bodyDigest":"f6408b22fe33861ae1e1e4012e59a843b1332ad5b320d6f49f28002433367407","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"jsonb","returnsSet":false,"argumentNames":["queue_id","capability"],"argumentModes":null,"allArgumentTypes":["uuid","text"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"union_eyes_system","grantable":false}]},{"schema":"user_management","name":"auth_business_member_parent_authorized","signature":"user_management.auth_business_member_parent_authorized(text,uuid)","owner":"nzila_auth_org_authority_reader","bodyDigest":"58a6bcebcfa514c6ef35f378e00ef9015ef8a1ddf0d9aaf6673213093aafa6fc","language":"sql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["parent_user_id","row_org"],"argumentModes":null,"allArgumentTypes":["text","uuid"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"user_management","name":"auth_business_org_authorized","signature":"user_management.auth_business_org_authorized(uuid,text[])","owner":"nzila_auth_org_authority_reader","bodyDigest":"67a8eb4ad6807424d80a3d48db30243c7e4e89a08a94a6b3bd92e194694c2f14","language":"sql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","required_roles"],"argumentModes":null,"allArgumentTypes":["uuid","text[]"],"defaultCount":1,"defaults":"NULL::text[]","config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_external_read_reader","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"user_management","name":"auth_business_user_parent_authorized","signature":"user_management.auth_business_user_parent_authorized(text,uuid)","owner":"nzila_auth_org_authority_reader","bodyDigest":"f3af14463e3b3f6554aca56845bb2aadb437bb086bc3b4ca19685b09e8eff362","language":"sql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["parent_user_id","row_org"],"argumentModes":null,"allArgumentTypes":["text","uuid"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"user_management","name":"auth_failed_login_count","signature":"user_management.auth_failed_login_count(text,timestamp with time zone)","owner":"nzila_auth_risk_aggregate","bodyDigest":"cb1cba7c9738b9c5a8a76644cf1df67654204ce4bc3553c800cc5026b2725aba","language":"sql","volatility":"s","definer":true,"strict":false,"leakproof":false,"returns":"integer","returnsSet":false,"argumentNames":["ip","since_at"],"argumentModes":null,"allArgumentTypes":["text","timestamp with time zone"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_identity","grantable":false},{"role":"nzila_auth_risk_aggregate","grantable":false}]},{"schema":"user_management","name":"auth_invite_inviter_live","signature":"user_management.auth_invite_inviter_live()","owner":"nzila_auth_org_authority_reader","bodyDigest":"a8d957f052b343bdfc21a46734f707aa13ac62c19244a467ed2e5e09460c9c37","language":"sql","volatility":"s","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"nzila_auth_redemption","grantable":false}]},{"schema":"user_management","name":"auth_lifecycle_actor","signature":"user_management.auth_lifecycle_actor()","owner":"nzila_auth_provider_reader","bodyDigest":"39e4cb77a6cb860c3b8469358905a9425bf5d22b37baf54fd2a26b4702393c69","language":"sql","volatility":"s","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_lifecycle","grantable":false},{"role":"nzila_auth_mfa_admin","grantable":false},{"role":"nzila_auth_provider_reader","grantable":false}]},{"schema":"user_management","name":"auth_provider_binding","signature":"user_management.auth_provider_binding()","owner":"nzila_auth_provider_reader","bodyDigest":"8adc28c55e105bfd8697df21949cc8c289faef0d40abfe5fb6ef150e4f9c04ed","language":"sql","volatility":"s","definer":true,"strict":false,"leakproof":false,"returns":"jsonb","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_provider","grantable":false},{"role":"nzila_auth_provider_reader","grantable":false}]},{"schema":"user_management","name":"auth_provider_user","signature":"user_management.auth_provider_user()","owner":"nzila_auth_provider_reader","bodyDigest":"763c02d0b9e5143a4235032be50bd4852a3b34888c36ce5b515c1434f9bf3145","language":"sql","volatility":"s","definer":true,"strict":false,"leakproof":false,"returns":"text","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_provider","grantable":false},{"role":"nzila_auth_provider_reader","grantable":false}]},{"schema":"user_management","name":"auth_request_count","signature":"user_management.auth_request_count(text,text)","owner":"nzila_auth_risk_aggregate","bodyDigest":"e7a4e3e0dcb8daf265682842d32ad4d52f458d21860bbd75ad6668f5b2031719","language":"sql","volatility":"s","definer":true,"strict":false,"leakproof":false,"returns":"integer","returnsSet":false,"argumentNames":["kind","scope"],"argumentModes":null,"allArgumentTypes":["text","text"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_issuance","grantable":false},{"role":"nzila_auth_risk_aggregate","grantable":false}]},{"schema":"user_management","name":"auth_revoke_invites_on_membership_change","signature":"user_management.auth_revoke_invites_on_membership_change()","owner":"nzila_auth_org_authority_reader","bodyDigest":"10b3f8aba961fbdd3b47189f9dbaf6ccb52b2c5219b945c07746e85c91d65474","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"nzila_auth_redemption","grantable":false},{"role":"nzila_auth_system_mutation","grantable":false}]},{"schema":"user_management","name":"auth_revoke_invites_on_user_change","signature":"user_management.auth_revoke_invites_on_user_change()","owner":"nzila_auth_org_authority_reader","bodyDigest":"f5e3c7cf8f71509c186827e0f1e22037708114cafe8b9f8c88c2f2082351a6de","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_lifecycle","grantable":false},{"role":"nzila_auth_org_authority_reader","grantable":false}]},{"schema":"user_management","name":"auth_revoke_pending_invites","signature":"user_management.auth_revoke_pending_invites(text,uuid)","owner":"nzila_auth_org_authority_reader","bodyDigest":"f54c61a63ab93a7cd27f9723e1b3d1f1b926049d54ceebd808c72e30be85bd11","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"void","returnsSet":false,"argumentNames":["target_user","target_org"],"argumentModes":null,"allArgumentTypes":["text","uuid"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false}]},{"schema":"user_management","name":"ue_authority_membership_rows","signature":"user_management.ue_authority_membership_rows(uuid,text[])","owner":"nzila_auth_org_authority_reader","bodyDigest":"f7343c94d02090e677c46e5911adf1a157aa6e8e1b44f6387d543efd0bd51ce4","language":"sql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"record","returnsSet":true,"argumentNames":["p_org","p_users","user_id","organization_id","role","member_active","user_active","lifecycle_state"],"argumentModes":["i","i","t","t","t","t","t","t"],"allArgumentTypes":["uuid","text[]","text","uuid","text","boolean","boolean","text"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_external_read_reader","grantable":false},{"role":"union_eyes_runtime","grantable":false}]}]'::jsonb; item jsonb; actual record; acl jsonb; wanted_acl jsonb;
  BEGIN
    IF to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL THEN
      IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname IN ('ue_case_domain_authorized','ue_load_queued_case_mail','ue_issue_queued_case_mail','ue_queued_case_mail_context','ue_load_deadline_reminder','ue_issue_deadline_reminder','ue_deadline_reminder_context','ue_deadline_recipient_candidates','ue_guard_deadline_reminder_capability','ue_lock_deadline_source'))
        THEN RAISE EXCEPTION 'Partial canonical deadline prerequisite refuses fresh-bootstrap skip'; END IF;
      RETURN;
    END IF;
    IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='ue_external_read_reader' AND NOT(rolsuper OR rolbypassrls OR rolcanlogin OR rolinherit OR rolcreatedb OR rolcreaterole))
      OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname='nzila_auth_org_authority_reader' AND NOT(rolsuper OR rolbypassrls OR rolcanlogin OR rolinherit OR rolcreatedb OR rolcreaterole))
      OR NOT has_schema_privilege('nzila_auth_org_authority_reader','public','USAGE') OR has_schema_privilege('nzila_auth_org_authority_reader','public','CREATE')
      OR has_schema_privilege('nzila_auth_org_authority_reader','public','USAGE WITH GRANT OPTION')
      OR NOT has_schema_privilege('nzila_auth_org_authority_reader','user_management','USAGE')
      OR has_schema_privilege('nzila_auth_org_authority_reader','user_management','CREATE')
      OR has_schema_privilege('nzila_auth_org_authority_reader','user_management','USAGE WITH GRANT OPTION')
      THEN RAISE EXCEPTION 'Deadline prerequisite reader/schema authority differs'; END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(expected) LOOP
      SELECT p.*,l.lanname AS language,pg_get_userbyid(p.proowner) AS owner_name,p.prorettype::regtype::text AS result_type INTO actual
        FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure(item->>'signature');
      IF NOT FOUND OR actual.owner_name IS DISTINCT FROM item->>'owner' OR actual.language IS DISTINCT FROM item->>'language'
        OR encode(sha256(convert_to(actual.prosrc,'UTF8')),'hex') IS DISTINCT FROM item->>'bodyDigest'
        OR actual.prosecdef IS DISTINCT FROM (item->>'definer')::boolean OR actual.provolatile::text IS DISTINCT FROM item->>'volatility'
        OR actual.proisstrict IS DISTINCT FROM (item->>'strict')::boolean OR actual.proleakproof IS DISTINCT FROM (item->>'leakproof')::boolean
        OR actual.proretset IS DISTINCT FROM (item->>'returnsSet')::boolean OR actual.pronargdefaults IS DISTINCT FROM (item->>'defaultCount')::integer
        OR pg_get_expr(actual.proargdefaults,0) IS DISTINCT FROM item->>'defaults'
        OR actual.result_type IS DISTINCT FROM item->>'returns'
        OR COALESCE(to_jsonb(actual.proargnames),'null'::jsonb) IS DISTINCT FROM item->'argumentNames'
        OR COALESCE(to_jsonb(actual.proargmodes::text[]),'null'::jsonb) IS DISTINCT FROM item->'argumentModes'
        OR COALESCE(to_jsonb(actual.proconfig),'null'::jsonb) IS DISTINCT FROM item->'config'
        THEN RAISE EXCEPTION 'Deadline prerequisite function source/metadata differs: %',item->>'signature'; END IF;
      IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')
        <> (SELECT count(*) FROM jsonb_array_elements(expected) e WHERE e->>'schema'=item->>'schema' AND e->>'name'=item->>'name')
        THEN RAISE EXCEPTION 'Deadline prerequisite function overload differs: %',item->>'signature'; END IF;
      SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb) INTO acl
        FROM aclexplode(COALESCE(actual.proacl,acldefault('f',actual.proowner))) a WHERE a.privilege_type='EXECUTE';
      wanted_acl:=item->'executeAcl';
      IF jsonb_array_length(acl)<>jsonb_array_length(wanted_acl) OR NOT (acl @> wanted_acl AND wanted_acl @> acl)
        THEN RAISE EXCEPTION 'Deadline prerequisite function exact EXECUTE authority differs: %',item->>'signature'; END IF;
    END LOOP;
    EXECUTE $ue_deadline_upgrade_program$DO $ue_deadline$ BEGIN
    IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
      AND p.proname IN ('ue_lock_deadline_source','ue_load_deadline_reminder','ue_deadline_recipient_candidates','ue_issue_deadline_reminder','ue_deadline_reminder_context','ue_guard_deadline_reminder_capability')) THEN RAISE EXCEPTION 'Existing deadline reminder authority requires exact reconciliation'; END IF;
    IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='nzila_auth_org_authority_reader' AND NOT(rolsuper OR rolbypassrls OR rolcanlogin OR rolinherit OR rolcreatedb OR rolcreaterole))
      OR has_schema_privilege('nzila_auth_org_authority_reader','public','CREATE') OR to_regprocedure('public.ue_case_domain_authorized(uuid,uuid,text)') IS NULL
      OR to_regprocedure('public.ue_lock_queued_mail_authority()') IS NULL THEN RAISE EXCEPTION 'Existing bounded canonical case authority is required'; END IF;
    IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='ue_case_domain_authorized')<>1
      OR NOT EXISTS(SELECT FROM pg_proc p WHERE p.oid=to_regprocedure('public.ue_case_domain_authorized(uuid,uuid,text)')
        AND pg_get_userbyid(p.proowner)='nzila_auth_org_authority_reader' AND p.prosecdef AND p.provolatile='v' AND p.proconfig=ARRAY['search_path=pg_catalog']
        AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='3fc130d47c93249672ea9c73ba41546088d4bceee5776ebb15d12a8fded938d0')
      OR (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='ue_lock_queued_mail_authority')<>1
      OR NOT EXISTS(SELECT FROM pg_proc p WHERE p.oid=to_regprocedure('public.ue_lock_queued_mail_authority()')
        AND pg_get_userbyid(p.proowner)='ue_v2_owner' AND NOT p.prosecdef AND p.provolatile='v' AND p.proconfig=ARRAY['search_path=pg_catalog']
        AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='17175d510d2b7630b7b98fca30fc38ec27304c194b66917448e0749d5e5198a6')
      THEN RAISE EXCEPTION 'Deadline authority prerequisite source preimage differs'; END IF;
  END $ue_deadline$;
  GRANT CREATE ON SCHEMA public TO nzila_auth_org_authority_reader;
  GRANT SELECT(id,organization_id,source_table,source_deadline_id,recipient_user_id,recipient_role,recipient_email,recipient_email_hash,scheduled_for,offset_days,reminder_kind,timezone,message_template,message_subject,created_at,status,authority_capability,lease_owner,lease_expires_at,first_dispatch_at,delivery_intent),UPDATE(authority_capability) ON public.deadline_reminders TO nzila_auth_org_authority_reader;
  GRANT SELECT(id,claim_id,organization_id,deadline_type,due_date,status,superseded_at,confirmation_status,confirmed_at,confirmed_by,calculated_due_date,calculation_provenance,override_due_date,reminder_days) ON public.claim_deadlines TO nzila_auth_org_authority_reader;
  GRANT SELECT(id,grievance_id,deadline_type,due_date,status,superseded_at,confirmation_status,confirmed_at,confirmed_by,calculated_due_date,calculation_provenance,override_due_date,reminder_days) ON public.grievance_deadlines TO nzila_auth_org_authority_reader;
  GRANT SELECT(organization_id,case_kind,claim_id,grievance_id,clock_key,status) ON public.grievance_procedural_exceptions TO nzila_auth_org_authority_reader;
  GRANT SELECT(id,organization_id,source_table,source_id,txid,event_seq,row_after) ON public.ue_authority_events TO nzila_auth_org_authority_reader;
  GRANT SELECT(claim_id,organization_id,member_id,created_at,metadata) ON public.claims TO nzila_auth_org_authority_reader;
  GRANT SELECT(id,organization_id,represented_member_user_id,created_at,has_legal_implications,is_confidential) ON public.grievances TO nzila_auth_org_authority_reader;
  CREATE POLICY ue_deadline_reader_reminder ON public.deadline_reminders FOR SELECT TO nzila_auth_org_authority_reader USING (id::text=NULLIF(current_setting('ue.deadline_reminder',true),''));
  CREATE POLICY ue_deadline_mint_reminder ON public.deadline_reminders FOR UPDATE TO nzila_auth_org_authority_reader USING (id::text=NULLIF(current_setting('ue.deadline_reminder',true),'') AND organization_id::text=NULLIF(current_setting('ue.deadline_org',true),''));
  CREATE POLICY ue_deadline_reader_claim_deadline ON public.claim_deadlines FOR SELECT TO nzila_auth_org_authority_reader USING (id::text=NULLIF(current_setting('ue.deadline_deadline',true),'') AND organization_id::text=NULLIF(current_setting('ue.deadline_org',true),''));
  CREATE POLICY ue_deadline_reader_formal_deadline ON public.grievance_deadlines FOR SELECT TO nzila_auth_org_authority_reader USING (id::text=NULLIF(current_setting('ue.deadline_deadline',true),''));
  CREATE POLICY ue_deadline_reader_claim ON public.claims FOR SELECT TO nzila_auth_org_authority_reader USING (organization_id::text=NULLIF(current_setting('ue.deadline_org',true),'') AND claim_id::text=NULLIF(current_setting('ue.deadline_case',true),''));
  CREATE POLICY ue_deadline_reader_grievance ON public.grievances FOR SELECT TO nzila_auth_org_authority_reader USING (organization_id::text=NULLIF(current_setting('ue.deadline_org',true),'') AND (id::text=NULLIF(current_setting('ue.deadline_case',true),'') OR id=(SELECT grievance_id FROM public.grievance_deadlines WHERE id::text=NULLIF(current_setting('ue.deadline_deadline',true),''))));
  CREATE POLICY ue_deadline_reader_exception ON public.grievance_procedural_exceptions FOR SELECT TO nzila_auth_org_authority_reader USING (organization_id::text=NULLIF(current_setting('ue.deadline_org',true),'') AND ((case_kind='claim' AND claim_id::text=NULLIF(current_setting('ue.deadline_case',true),'') AND grievance_id IS NULL) OR (case_kind='grievance' AND grievance_id::text=NULLIF(current_setting('ue.deadline_case',true),'') AND claim_id IS NULL)));
  CREATE POLICY ue_deadline_reader_user ON user_management.users FOR SELECT TO nzila_auth_org_authority_reader USING (user_id=NULLIF(current_setting('ue.deadline_recipient',true),''));
  CREATE POLICY ue_deadline_reader_membership ON user_management.organization_users FOR SELECT TO nzila_auth_org_authority_reader USING (organization_id::text=NULLIF(current_setting('ue.deadline_org',true),'') AND user_id=NULLIF(current_setting('ue.deadline_recipient',true),''));
  CREATE POLICY ue_deadline_reader_scope ON public.case_authority_scopes FOR SELECT TO nzila_auth_org_authority_reader USING (organization_id::text=NULLIF(current_setting('ue.deadline_org',true),'') AND case_id::text=NULLIF(current_setting('ue.deadline_case',true),''));
  CREATE POLICY ue_deadline_reader_respondents ON public.case_respondents FOR SELECT TO nzila_auth_org_authority_reader USING (organization_id::text=NULLIF(current_setting('ue.deadline_org',true),''));
  CREATE POLICY ue_deadline_reader_principal ON public.ue_authority_resource_relationships FOR SELECT TO nzila_auth_org_authority_reader USING (organization_id::text=NULLIF(current_setting('ue.deadline_org',true),'') AND resource_type='case' AND resource_id::text=NULLIF(current_setting('ue.deadline_case',true),''));
CREATE POLICY ue_deadline_reader_principal ON public.ue_authority_recusals FOR SELECT TO nzila_auth_org_authority_reader USING (organization_id::text=NULLIF(current_setting('ue.deadline_org',true),'') AND resource_type='case' AND resource_id::text=NULLIF(current_setting('ue.deadline_case',true),''));
  CREATE POLICY ue_deadline_reader_requests ON public.ue_authority_requests FOR SELECT TO nzila_auth_org_authority_reader USING (operation='ue.deadline-reminder.intent/1' AND idempotency_key='deadline-reminder:'||NULLIF(current_setting('ue.deadline_reminder',true),'') AND organization_id::text=NULLIF(current_setting('ue.deadline_org',true),''));
  CREATE POLICY ue_deadline_mint_requests ON public.ue_authority_requests FOR INSERT TO nzila_auth_org_authority_reader WITH CHECK (operation='ue.deadline-reminder.intent/1' AND idempotency_key='deadline-reminder:'||NULLIF(current_setting('ue.deadline_reminder',true),'') AND organization_id::text=NULLIF(current_setting('ue.deadline_org',true),'')
    AND actor=NULLIF(current_setting('app.current_user_id',true),'') AND (user_management.auth_business_org_authorized(organization_id,NULL::text[])
      OR (actor='machine:deadline-reminder-v1' AND current_setting('role',true)='union_eyes_system')));
  CREATE POLICY ue_deadline_reader_events ON public.ue_authority_events FOR SELECT TO nzila_auth_org_authority_reader USING (organization_id::text=NULLIF(current_setting('ue.deadline_org',true),'') AND txid=txid_current() AND source_table='ue_authority_requests' AND row_after->>'operation'='ue.deadline-reminder.intent/1' AND row_after->>'idempotency_key'='deadline-reminder:'||NULLIF(current_setting('ue.deadline_reminder',true),''));
  CREATE POLICY ue_deadline_mint_events ON public.ue_authority_events FOR INSERT TO nzila_auth_org_authority_reader WITH CHECK (organization_id::text=NULLIF(current_setting('ue.deadline_org',true),'') AND source_table='ue_authority_requests' AND row_after->>'operation'='ue.deadline-reminder.intent/1' AND row_after->>'idempotency_key'='deadline-reminder:'||NULLIF(current_setting('ue.deadline_reminder',true),''));
  CREATE FUNCTION public.ue_lock_deadline_source() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $ue_deadline$
DECLARE parent_field text; old_parent text; new_parent text; old_deadline text; new_deadline text;
BEGIN
  IF TG_TABLE_NAME='claim_deadlines' THEN parent_field:='claim_id';
  ELSIF TG_TABLE_NAME='grievance_deadlines' THEN parent_field:='grievance_id';
  ELSE RAISE EXCEPTION 'DEADLINE_SOURCE_LOCK_TABLE_DENIED' USING ERRCODE='42501'; END IF;
  IF TG_OP<>'INSERT' THEN old_parent:=to_jsonb(OLD)->>parent_field; old_deadline:=to_jsonb(OLD)->>'id'; END IF;
  IF TG_OP<>'DELETE' THEN new_parent:=to_jsonb(NEW)->>parent_field; new_deadline:=to_jsonb(NEW)->>'id'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||value,0))
    FROM (SELECT DISTINCT value FROM unnest(ARRAY[old_parent,new_parent]) value WHERE value IS NOT NULL ORDER BY value) parents;
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||value,0))
    FROM (SELECT DISTINCT value FROM unnest(ARRAY[old_deadline,new_deadline]) value WHERE value IS NOT NULL ORDER BY value) deadlines;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END;
$ue_deadline$;
    ALTER FUNCTION public.ue_lock_deadline_source() OWNER TO ue_v2_owner;
    REVOKE ALL ON FUNCTION public.ue_lock_deadline_source() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
    
    
CREATE FUNCTION public.ue_load_deadline_reminder(reminder_id uuid, candidate jsonb, dispatch_lock boolean) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $ue_deadline$
#variable_conflict use_variable
DECLARE q record; d record; c record; g record; s record; recipient record; has_claim boolean; has_grievance boolean;
  case_id uuid; org uuid; represented text; member_role text; checked_at timestamptz; adverse jsonb; relationships jsonb;
  source_binding jsonb; actor text:=NULLIF(current_setting('app.current_user_id',true),'');
BEGIN
  IF candidate IS NULL THEN
    SELECT id::uuid AS id,organization_id::uuid AS organization_id,source_table::text AS source_table,source_deadline_id::uuid AS source_deadline_id,recipient_user_id::text AS recipient_user_id,
      recipient_role::text AS recipient_role,recipient_email::text AS recipient_email,recipient_email_hash::text AS recipient_email_hash,
      scheduled_for::timestamptz AS scheduled_for,offset_days::integer AS offset_days,reminder_kind::text AS reminder_kind,timezone::text AS timezone,
      message_template::text AS message_template,message_subject::text AS message_subject,created_at::timestamptz AS created_at,status::text AS status INTO q
      FROM public.deadline_reminders WHERE id=reminder_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
  ELSE
    IF reminder_id IS NOT NULL THEN RETURN NULL; END IF;
    SELECT * INTO q FROM jsonb_to_record(candidate) AS x(id uuid,organization_id uuid,source_table text,source_deadline_id uuid,
      recipient_user_id text,recipient_role text,recipient_email text,recipient_email_hash text,scheduled_for timestamptz,offset_days integer,
      reminder_kind text,timezone text,message_template text,message_subject text,created_at timestamptz,status text);
  END IF;
  IF q.recipient_user_id IS NULL OR length(q.recipient_user_id) NOT BETWEEN 1 AND 255
    OR q.recipient_user_id<>btrim(q.recipient_user_id) OR q.recipient_user_id ~ '[[:cntrl:]]'
    OR q.status IS NULL OR q.status NOT IN ('pending','claimed') OR q.created_at IS NULL OR NOT isfinite(q.created_at) OR q.created_at>clock_timestamp()
    OR q.scheduled_for IS NULL OR NOT isfinite(q.scheduled_for) THEN RETURN NULL; END IF;
  org:=q.organization_id;
  PERFORM set_config('ue.deadline_org',org::text,true);
  PERFORM set_config('ue.deadline_deadline',q.source_deadline_id::text,true);
  PERFORM set_config('ue.deadline_recipient',q.recipient_user_id,true);
  IF q.source_table='claim_deadlines' THEN
    SELECT id::uuid AS id,claim_id::uuid AS parent_id,organization_id::uuid AS organization_id,deadline_type::text AS deadline_type,
      due_date::timestamptz AS due_date,status::text AS status,superseded_at::timestamptz AS superseded_at,confirmation_status::text AS confirmation_status,
      confirmed_at::timestamptz AS confirmed_at,confirmed_by::text AS confirmed_by,calculated_due_date::timestamptz AS calculated_due_date,
      calculation_provenance::jsonb AS calculation_provenance,override_due_date::timestamptz AS override_due_date,reminder_days::integer[] AS reminder_days INTO d
      FROM public.claim_deadlines WHERE id=q.source_deadline_id AND organization_id=org;
  ELSIF q.source_table='grievance_deadlines' THEN
    SELECT gd.id::uuid AS id,gd.grievance_id::uuid AS parent_id,parent_grievance.organization_id::uuid AS organization_id,gd.deadline_type::text AS deadline_type,
      gd.due_date::timestamptz AS due_date,gd.status::text AS status,gd.superseded_at::timestamptz AS superseded_at,gd.confirmation_status::text AS confirmation_status,
      gd.confirmed_at::timestamptz AS confirmed_at,gd.confirmed_by::text AS confirmed_by,gd.calculated_due_date::timestamptz AS calculated_due_date,
      gd.calculation_provenance::jsonb AS calculation_provenance,gd.override_due_date::timestamptz AS override_due_date,gd.reminder_days::integer[] AS reminder_days INTO d
      FROM public.grievance_deadlines gd JOIN public.grievances parent_grievance ON parent_grievance.id=gd.grievance_id
      WHERE gd.id=q.source_deadline_id AND parent_grievance.organization_id=org;
  ELSE RETURN NULL; END IF;
  IF NOT FOUND THEN RETURN NULL; END IF;
  case_id:=d.parent_id;
  IF dispatch_lock THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||person,0))
      FROM (SELECT DISTINCT person FROM unnest(ARRAY[actor,q.recipient_user_id]) person WHERE person IS NOT NULL ORDER BY person) people;
  END IF;
  -- Semantic lock levels match case authorization and source writers; UUID order across levels is unsafe.
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||case_id::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||q.source_deadline_id::text,0));
  PERFORM set_config('ue.deadline_case',case_id::text,true);
  checked_at:=clock_timestamp();
  -- Re-read the source after writer locks; a stale pre-lock image never authorizes a dispatch.
  IF q.source_table='claim_deadlines' THEN
    SELECT id::uuid AS id,claim_id::uuid AS parent_id,organization_id::uuid AS organization_id,deadline_type::text AS deadline_type,
      due_date::timestamptz AS due_date,status::text AS status,superseded_at::timestamptz AS superseded_at,confirmation_status::text AS confirmation_status,
      confirmed_at::timestamptz AS confirmed_at,confirmed_by::text AS confirmed_by,calculated_due_date::timestamptz AS calculated_due_date,
      calculation_provenance::jsonb AS calculation_provenance,override_due_date::timestamptz AS override_due_date,reminder_days::integer[] AS reminder_days INTO d
      FROM public.claim_deadlines WHERE id=q.source_deadline_id AND organization_id=org AND claim_id=case_id;
  ELSE
    SELECT gd.id::uuid AS id,gd.grievance_id::uuid AS parent_id,parent_grievance.organization_id::uuid AS organization_id,gd.deadline_type::text AS deadline_type,
      gd.due_date::timestamptz AS due_date,gd.status::text AS status,gd.superseded_at::timestamptz AS superseded_at,gd.confirmation_status::text AS confirmation_status,
      gd.confirmed_at::timestamptz AS confirmed_at,gd.confirmed_by::text AS confirmed_by,gd.calculated_due_date::timestamptz AS calculated_due_date,
      gd.calculation_provenance::jsonb AS calculation_provenance,gd.override_due_date::timestamptz AS override_due_date,gd.reminder_days::integer[] AS reminder_days INTO d
      FROM public.grievance_deadlines gd JOIN public.grievances parent_grievance ON parent_grievance.id=gd.grievance_id
      WHERE gd.id=q.source_deadline_id AND gd.grievance_id=case_id AND parent_grievance.organization_id=org;
  END IF;
  IF NOT FOUND OR NOT COALESCE(d.status IN ('pending','extended','missed'),false) OR d.superseded_at IS NOT NULL OR NOT COALESCE(d.confirmation_status IN ('HUMAN_CONFIRMED','SYSTEM_CALCULATED','OVERRIDDEN'),false)
    OR d.due_date IS NULL OR NOT isfinite(d.due_date) OR (d.override_due_date IS NOT NULL AND d.override_due_date IS DISTINCT FROM d.due_date)
    OR (d.confirmation_status IN ('HUMAN_CONFIRMED','OVERRIDDEN') AND (d.confirmed_at IS NULL OR NOT isfinite(d.confirmed_at)
      OR d.confirmed_at>checked_at OR NULLIF(btrim(d.confirmed_by),'') IS NULL))
    OR (d.confirmation_status='OVERRIDDEN' AND d.override_due_date IS NULL)
    OR (d.confirmation_status='SYSTEM_CALCULATED' AND (d.due_date IS DISTINCT FROM COALESCE(d.override_due_date,d.calculated_due_date) OR d.calculated_due_date IS NULL OR NOT isfinite(d.calculated_due_date)
      OR d.calculation_provenance IS NULL OR COALESCE(d.calculation_provenance->>'evidenceDigest','') !~ '^[a-f0-9]{64}$')) THEN RETURN NULL; END IF;
  IF d.deadline_type LIKE 'procedural:%' AND EXISTS(SELECT FROM public.grievance_procedural_exceptions e
    WHERE e.organization_id=org AND e.status='open' AND e.clock_key IN (substr(d.deadline_type,length('procedural:')+1),'case_applicability')
      AND ((q.source_table='claim_deadlines' AND e.case_kind='claim' AND e.claim_id=case_id AND e.grievance_id IS NULL)
        OR (q.source_table='grievance_deadlines' AND e.case_kind='grievance' AND e.grievance_id=case_id AND e.claim_id IS NULL))) THEN
    RETURN jsonb_build_object('deniedReason','PROCEDURAL_REVIEW_REQUIRED'); END IF;
  IF q.offset_days IS NULL OR q.offset_days<0 OR q.offset_days>365 OR NOT EXISTS(SELECT FROM pg_timezone_names WHERE name=q.timezone)
    OR q.reminder_kind NOT IN ('upcoming','overdue') THEN RETURN NULL; END IF;
  IF q.reminder_kind='upcoming' AND (NOT COALESCE(q.offset_days=ANY(d.reminder_days),false)
    OR q.scheduled_for IS DISTINCT FROM (((d.due_date AT TIME ZONE q.timezone)-make_interval(days=>q.offset_days)) AT TIME ZONE q.timezone)) THEN RETURN NULL; END IF;
  IF q.reminder_kind='overdue' AND (q.offset_days<>0 OR d.due_date>checked_at OR q.scheduled_for<d.due_date) THEN RETURN NULL; END IF;
  SELECT claim_id,organization_id,member_id,created_at,metadata INTO c FROM public.claims WHERE claim_id=case_id AND organization_id=org;
  has_claim:=FOUND;
  SELECT id,organization_id,represented_member_user_id,created_at,has_legal_implications,is_confidential INTO g
    FROM public.grievances WHERE id=case_id AND organization_id=org; has_grievance:=FOUND;
  SELECT id,case_id,claim_id,grievance_id,grievance_mirror_id,mirror_recorded_at,mirror_recorded_by INTO s
    FROM public.case_authority_scopes a WHERE a.organization_id=org AND a.case_id=case_id;
  IF NOT has_claim AND NOT has_grievance THEN RETURN NULL; END IF;
  IF has_claim AND has_grievance THEN
    IF s.id IS NULL OR s.claim_id IS DISTINCT FROM case_id OR s.grievance_id IS NOT NULL OR s.grievance_mirror_id IS DISTINCT FROM case_id
      OR s.mirror_recorded_at IS NULL OR NOT isfinite(s.mirror_recorded_at) OR s.mirror_recorded_at>checked_at
      OR NULLIF(btrim(s.mirror_recorded_by),'') IS NULL OR c.metadata->>'escalatedGrievanceId' IS DISTINCT FROM case_id::text
      OR c.metadata->>'escalationKernelIdentity' IS DISTINCT FROM case_id::text OR g.represented_member_user_id IS DISTINCT FROM c.member_id THEN RETURN NULL; END IF;
    IF q.source_table='claim_deadlines' THEN RETURN NULL; END IF;
  ELSIF s.id IS NOT NULL AND ((has_claim AND s.claim_id IS DISTINCT FROM case_id) OR (has_grievance AND s.grievance_id IS DISTINCT FROM case_id)) THEN RETURN NULL; END IF;
  IF NOT (has_claim AND has_grievance) AND s.grievance_mirror_id IS NOT NULL THEN RETURN NULL; END IF;
  IF has_claim AND NOT has_grievance AND (c.metadata->>'escalatedGrievanceId' IS NOT NULL OR c.metadata->>'escalationKernelIdentity' IS NOT NULL) THEN RETURN NULL; END IF;
  IF (q.source_table='claim_deadlines' AND NOT has_claim) OR (q.source_table='grievance_deadlines' AND NOT has_grievance) THEN RETURN NULL; END IF;
  represented:=CASE WHEN has_claim THEN c.member_id ELSE g.represented_member_user_id END;
  SELECT m.role,u.email,u.locale INTO recipient FROM user_management.organization_users m JOIN user_management.users u USING(user_id)
    WHERE m.organization_id=org AND m.user_id=q.recipient_user_id AND m.is_active AND u.is_active AND u.lifecycle_state='active' AND u.email_verified;
  IF NOT FOUND OR (SELECT count(*) FROM user_management.organization_users WHERE organization_id=org AND user_id=q.recipient_user_id)<>1 THEN RETURN NULL; END IF;
  IF recipient.email IS NULL OR lower(btrim(recipient.email))<>lower(btrim(q.recipient_email))
    OR encode(sha256(convert_to(lower(btrim(recipient.email)),'UTF8')),'hex') IS DISTINCT FROM q.recipient_email_hash THEN
    RETURN jsonb_build_object('deniedReason','RECIPIENT_CHANGED'); END IF;
  member_role:=recipient.role;
  SELECT COALESCE(jsonb_agg(respondent_user_id),'[]'::jsonb) INTO adverse FROM public.case_respondents
    WHERE organization_id=org AND scope_id=s.id AND ((revoked_at IS NOT NULL AND isfinite(recorded_at) AND isfinite(revoked_at)
  AND revoked_at >= recorded_at AND revoked_at <= checked_at AND revoked_proposal_id IS NOT NULL
  AND revoked_by IS NOT NULL AND length(revoked_by) BETWEEN 1 AND 255 AND revoked_by=btrim(revoked_by)
  AND revoked_by !~ '[[:cntrl:]]') IS NOT TRUE);
  IF adverse ? q.recipient_user_id OR EXISTS(SELECT FROM public.ue_authority_recusals WHERE organization_id=org
    AND principal_user_id=q.recipient_user_id AND resource_type='case' AND resource_id=case_id
    AND ((lifted_at IS NOT NULL AND isfinite(declared_at) AND isfinite(lifted_at)
  AND lifted_at >= declared_at AND lifted_at <= checked_at
  AND lifted_by IS NOT NULL AND lifted_by <> principal_user_id
  AND length(lifted_by) BETWEEN 1 AND 255 AND lifted_by = btrim(lifted_by)
  AND lifted_by !~ '[[:cntrl:]]') IS NOT TRUE)) THEN RETURN NULL; END IF;
  IF q.recipient_role='grievor' THEN
    IF represented IS DISTINCT FROM q.recipient_user_id OR NOT COALESCE(member_role IN ('member','health_safety_rep','bargaining_committee','steward','officer','chief_steward','secretary_treasurer','vice_president','president','admin'),false)
      OR (has_grievance AND COALESCE(g.has_legal_implications,false)) THEN RETURN NULL; END IF;
  ELSIF q.recipient_role IN ('assigned_officer','assigned_steward') THEN
    IF NOT COALESCE(member_role IN ('health_safety_rep','bargaining_committee','steward','officer','chief_steward','secretary_treasurer','vice_president','president'),false) OR NOT EXISTS(SELECT FROM public.ue_authority_resource_relationships r
      WHERE r.organization_id=org AND r.principal_user_id=q.recipient_user_id AND r.resource_type='case' AND r.resource_id=case_id
        AND r.relation IN ('owner','assignee') AND r.origin='explicit' AND r.granted_by IS NOT NULL AND r.granted_by<>r.principal_user_id
        AND r.status='active' AND r.revoked_at IS NULL AND isfinite(r.effective_at) AND r.effective_at<=checked_at
        AND (r.expires_at IS NULL OR (isfinite(r.expires_at) AND r.expires_at>checked_at AND r.expires_at>r.effective_at))
        AND (NOT COALESCE(g.has_legal_implications,false) OR r.privileged_access)) THEN RETURN NULL; END IF;
  ELSE RETURN NULL; END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(r)),'[]'::jsonb) INTO relationships FROM (
    SELECT id,organization_id,principal_user_id,resource_type,resource_id,relation,permissions,privileged_access,origin,granted_by,status,effective_at,expires_at,revoked_at
      FROM public.ue_authority_resource_relationships WHERE organization_id=org AND principal_user_id=q.recipient_user_id AND resource_type='case' AND resource_id=case_id) r;
  source_binding:=jsonb_build_object('reminder',jsonb_build_object('id',q.id,'organizationId',q.organization_id,'sourceTable',q.source_table,'sourceDeadlineId',q.source_deadline_id,
  'recipientId',q.recipient_user_id,'recipientRole',q.recipient_role,'recipientEmail',q.recipient_email,'recipientEmailHash',q.recipient_email_hash,
  'createdAt',to_char(q.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'scheduledFor',to_char(q.scheduled_for AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'offsetDays',q.offset_days,'kind',q.reminder_kind,'timezone',q.timezone,'template',q.message_template,'subject',q.message_subject),'caseId',case_id,'representedMember',represented,
    'dueDate',to_char(d.due_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'deadlineType',d.deadline_type,'confirmation',d.confirmation_status,'confirmedAt',to_char(d.confirmed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'confirmedBy',d.confirmed_by,
    'calculatedDue',to_char(d.calculated_due_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'overrideDue',to_char(d.override_due_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'provenance',d.calculation_provenance,'offsets',d.reminder_days);
  RETURN jsonb_build_object('organizationId',org,'caseId',case_id,'userId',q.recipient_user_id,'membershipRole',member_role,
    'representedMemberUserId',represented,'caseCreatedAt',CASE WHEN has_claim THEN c.created_at ELSE g.created_at END,
    'relationships',relationships,'checkedAt',checked_at,'recipientEmail',lower(btrim(recipient.email)),'recipientLocale',recipient.locale,
    'sourceHash',encode(sha256(convert_to(source_binding::text,'UTF8')),'hex'),'dueDate',d.due_date,'sourceTable',q.source_table,'sourceDeadlineId',q.source_deadline_id,
    'resource',jsonb_build_object('kind','case','id',case_id,'organizationId',org,'unitId',NULL,'territoryId',NULL,
      'classification',CASE WHEN has_grievance AND COALESCE(g.has_legal_implications,false) THEN 'privileged' ELSE 'standard' END,
      'confidential',CASE WHEN has_grievance THEN COALESCE(g.is_confidential,false) ELSE false END,'counselControlled',false,'adverseUserIds',adverse));
END;
$ue_deadline$;
    ALTER FUNCTION public.ue_load_deadline_reminder(uuid,jsonb,boolean) OWNER TO nzila_auth_org_authority_reader;
    REVOKE ALL ON FUNCTION public.ue_load_deadline_reminder(uuid,jsonb,boolean) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
    
    
CREATE FUNCTION public.ue_deadline_recipient_candidates(target_org uuid, source_kind text, source_id uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $ue_deadline$
#variable_conflict use_variable
DECLARE prior_reminder text:=current_setting('ue.deadline_reminder',true);
prior_deadline text:=current_setting('ue.deadline_deadline',true);
prior_org text:=current_setting('ue.deadline_org',true);
prior_case text:=current_setting('ue.deadline_case',true);
prior_recipient text:=current_setting('ue.deadline_recipient',true);
  d record; candidate record; context jsonb; snapshot jsonb; org uuid:=target_org; case_id uuid;
  represented text; owners text[]; checked_at timestamptz; recipients jsonb:='[]'; skipped jsonb:='[]';
  offset_days integer; scheduled_for timestamptz; kind text;
BEGIN
  PERFORM set_config('ue.deadline_reminder','',true);
PERFORM set_config('ue.deadline_deadline','',true);
PERFORM set_config('ue.deadline_org','',true);
PERFORM set_config('ue.deadline_case','',true);
PERFORM set_config('ue.deadline_recipient','',true);
  IF current_setting('role',true)<>'union_eyes_system' OR NULLIF(current_setting('app.current_user_id',true),'') IS NOT NULL
    OR target_org IS NULL OR source_id IS NULL OR source_kind NOT IN ('claim_deadlines','grievance_deadlines') THEN
    RAISE EXCEPTION 'DEADLINE_RECIPIENT_DISCOVERY_DENIED' USING ERRCODE='42501'; END IF;
  PERFORM set_config('ue.deadline_org',org::text,true);
  PERFORM set_config('ue.deadline_deadline',source_id::text,true);
  IF source_kind='claim_deadlines' THEN
    SELECT claim_id AS parent_id,due_date,reminder_days INTO d FROM public.claim_deadlines WHERE id=source_id AND organization_id=org;
  ELSE
    SELECT gd.grievance_id AS parent_id,gd.due_date,gd.reminder_days INTO d FROM public.grievance_deadlines gd
      JOIN public.grievances g ON g.id=gd.grievance_id WHERE gd.id=source_id AND g.organization_id=org;
  END IF;
  IF NOT FOUND THEN PERFORM set_config('ue.deadline_reminder',COALESCE(prior_reminder,''),true);
PERFORM set_config('ue.deadline_deadline',COALESCE(prior_deadline,''),true);
PERFORM set_config('ue.deadline_org',COALESCE(prior_org,''),true);
PERFORM set_config('ue.deadline_case',COALESCE(prior_case,''),true);
PERFORM set_config('ue.deadline_recipient',COALESCE(prior_recipient,''),true); RETURN NULL; END IF;
  case_id:=d.parent_id;
  PERFORM set_config('ue.deadline_case',case_id::text,true);
  -- Planning holds source levels only. Contact changes remain harmless: final dispatch rechecks under principal locks.
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||case_id::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||source_id::text,0));
  checked_at:=clock_timestamp();
  IF source_kind='claim_deadlines' THEN SELECT member_id INTO represented FROM public.claims WHERE claim_id=case_id AND organization_id=org;
  ELSE SELECT represented_member_user_id INTO represented FROM public.grievances WHERE id=case_id AND organization_id=org; END IF;
  SELECT COALESCE(array_agg(DISTINCT principal_user_id ORDER BY principal_user_id),ARRAY[]::text[]) INTO owners
    FROM public.ue_authority_resource_relationships r WHERE r.organization_id=org AND r.resource_type='case' AND r.resource_id=case_id
      AND r.relation IN ('owner','assignee') AND r.origin='explicit' AND r.granted_by IS NOT NULL AND r.granted_by<>r.principal_user_id
      AND r.status='active' AND r.revoked_at IS NULL AND NOT EXISTS(SELECT FROM public.ue_authority_recusals z WHERE z.organization_id=org AND z.principal_user_id=r.principal_user_id AND z.resource_type='case' AND z.resource_id=case_id AND ((lifted_at IS NOT NULL AND isfinite(declared_at) AND isfinite(lifted_at)
  AND lifted_at >= declared_at AND lifted_at <= checked_at
  AND lifted_by IS NOT NULL AND lifted_by <> principal_user_id
  AND length(lifted_by) BETWEEN 1 AND 255 AND lifted_by = btrim(lifted_by)
  AND lifted_by !~ '[[:cntrl:]]') IS NOT TRUE)) AND isfinite(r.effective_at) AND r.effective_at<=checked_at
      AND (r.expires_at IS NULL OR (isfinite(r.expires_at) AND r.expires_at>checked_at AND r.expires_at>r.effective_at));
  -- Source validation below re-reads the represented identity and rejects any changed parent/phase/date.
  kind:=CASE WHEN d.due_date<=checked_at THEN 'overdue' ELSE 'upcoming' END;
  SELECT value INTO offset_days FROM unnest(d.reminder_days) value WHERE value BETWEEN 0 AND 365 ORDER BY value LIMIT 1;
  IF kind='overdue' THEN offset_days:=0; scheduled_for:=checked_at;
  ELSE scheduled_for:=((d.due_date AT TIME ZONE 'UTC')-make_interval(days=>offset_days)) AT TIME ZONE 'UTC'; END IF;
  FOR candidate IN SELECT represented AS user_id,'grievor'::text AS role
    UNION ALL SELECT owners[1],'assigned_officer' WHERE cardinality(owners)=1 LOOP
    IF candidate.user_id IS NULL THEN skipped:=skipped||jsonb_build_array(jsonb_build_object('role',candidate.role,'reason','RECIPIENT_NOT_LIVE')); CONTINUE; END IF;
    PERFORM set_config('ue.deadline_recipient',candidate.user_id,true);
    SELECT jsonb_build_object('id',NULL,'organization_id',org,'source_table',source_kind,'source_deadline_id',source_id,
      'recipient_user_id',candidate.user_id,'recipient_role',candidate.role,'recipient_email',lower(btrim(u.email)),
      'recipient_email_hash',encode(sha256(convert_to(lower(btrim(u.email)),'UTF8')),'hex'),
      'scheduled_for',scheduled_for,'offset_days',offset_days,'reminder_kind',kind,'timezone','UTC',
      'message_template',NULL,'message_subject',NULL,'created_at',checked_at,'status','pending') INTO snapshot
      FROM user_management.users u WHERE u.user_id=candidate.user_id;
    context:=public.ue_load_deadline_reminder(NULL::uuid,snapshot,false);
    IF context IS NULL OR context ? 'deniedReason' THEN
      skipped:=skipped||jsonb_build_array(jsonb_build_object('role',candidate.role,'reason',COALESCE(context->>'deniedReason','RECIPIENT_NOT_LIVE')));
    ELSE recipients:=recipients||jsonb_build_array(jsonb_build_object('role',candidate.role,'context',context)); END IF;
  END LOOP;
  IF cardinality(owners)<>1 THEN skipped:=skipped||jsonb_build_array(jsonb_build_object('role','assigned_officer','reason','NO_SINGLE_LIVE_OWNER')); END IF;
  PERFORM set_config('ue.deadline_reminder',COALESCE(prior_reminder,''),true);
PERFORM set_config('ue.deadline_deadline',COALESCE(prior_deadline,''),true);
PERFORM set_config('ue.deadline_org',COALESCE(prior_org,''),true);
PERFORM set_config('ue.deadline_case',COALESCE(prior_case,''),true);
PERFORM set_config('ue.deadline_recipient',COALESCE(prior_recipient,''),true);
  RETURN jsonb_build_object('organizationId',org,'recipients',recipients,'skipped',skipped);
END;
$ue_deadline$;
    ALTER FUNCTION public.ue_deadline_recipient_candidates(uuid,text,uuid) OWNER TO nzila_auth_org_authority_reader;
    REVOKE ALL ON FUNCTION public.ue_deadline_recipient_candidates(uuid,text,uuid) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
    
    GRANT EXECUTE ON FUNCTION public.ue_deadline_recipient_candidates(uuid,text,uuid) TO union_eyes_system;
CREATE FUNCTION public.ue_issue_deadline_reminder(reminder_id uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $ue_deadline$
DECLARE prior_reminder text:=current_setting('ue.deadline_reminder',true);
prior_deadline text:=current_setting('ue.deadline_deadline',true);
prior_org text:=current_setting('ue.deadline_org',true);
prior_case text:=current_setting('ue.deadline_case',true);
prior_recipient text:=current_setting('ue.deadline_recipient',true);
  prior_actor text:=current_setting('app.current_user_id',true); invoker text:=current_setting('role',true);
  q record; context jsonb; token text; request_id uuid; case_id uuid; audit_receipt jsonb; issuer text:=NULLIF(current_setting('app.current_user_id',true),''); machine boolean:=false;
BEGIN
  PERFORM set_config('ue.deadline_reminder','',true);
PERFORM set_config('ue.deadline_deadline','',true);
PERFORM set_config('ue.deadline_org','',true);
PERFORM set_config('ue.deadline_case','',true);
PERFORM set_config('ue.deadline_recipient','',true);
  PERFORM set_config('ue.deadline_reminder',reminder_id::text,true);
  SELECT organization_id,source_table,source_deadline_id INTO q FROM public.deadline_reminders WHERE id=reminder_id;
  IF NOT FOUND THEN PERFORM set_config('ue.deadline_reminder',COALESCE(prior_reminder,''),true);
PERFORM set_config('ue.deadline_deadline',COALESCE(prior_deadline,''),true);
PERFORM set_config('ue.deadline_org',COALESCE(prior_org,''),true);
PERFORM set_config('ue.deadline_case',COALESCE(prior_case,''),true);
PERFORM set_config('ue.deadline_recipient',COALESCE(prior_recipient,''),true); RETURN NULL; END IF;
  PERFORM set_config('ue.deadline_org',q.organization_id::text,true);
  PERFORM set_config('ue.deadline_deadline',q.source_deadline_id::text,true);
  IF q.source_table='claim_deadlines' THEN SELECT claim_id INTO case_id FROM public.claim_deadlines WHERE id=q.source_deadline_id AND organization_id=q.organization_id;
  ELSIF q.source_table='grievance_deadlines' THEN SELECT grievance_id INTO case_id FROM public.grievance_deadlines WHERE id=q.source_deadline_id;
  ELSE PERFORM set_config('ue.deadline_reminder',COALESCE(prior_reminder,''),true);
PERFORM set_config('ue.deadline_deadline',COALESCE(prior_deadline,''),true);
PERFORM set_config('ue.deadline_org',COALESCE(prior_org,''),true);
PERFORM set_config('ue.deadline_case',COALESCE(prior_case,''),true);
PERFORM set_config('ue.deadline_recipient',COALESCE(prior_recipient,''),true); RETURN NULL; END IF;
  IF case_id IS NULL THEN PERFORM set_config('ue.deadline_reminder',COALESCE(prior_reminder,''),true);
PERFORM set_config('ue.deadline_deadline',COALESCE(prior_deadline,''),true);
PERFORM set_config('ue.deadline_org',COALESCE(prior_org,''),true);
PERFORM set_config('ue.deadline_case',COALESCE(prior_case,''),true);
PERFORM set_config('ue.deadline_recipient',COALESCE(prior_recipient,''),true); RETURN NULL; END IF;
  -- Runtime issuer/delegator locks come from the canonical predicate before any planning source lock.
  IF invoker='union_eyes_runtime' THEN
    IF issuer IS NULL OR user_management.auth_business_org_authorized(q.organization_id,NULL::text[]) IS NOT TRUE
      OR (public.ue_case_domain_authorized(q.organization_id,case_id,'case:transition') IS NOT TRUE
        AND public.ue_case_domain_authorized(q.organization_id,case_id,'case:assign') IS NOT TRUE)
      THEN PERFORM set_config('ue.deadline_reminder',COALESCE(prior_reminder,''),true);
PERFORM set_config('ue.deadline_deadline',COALESCE(prior_deadline,''),true);
PERFORM set_config('ue.deadline_org',COALESCE(prior_org,''),true);
PERFORM set_config('ue.deadline_case',COALESCE(prior_case,''),true);
PERFORM set_config('ue.deadline_recipient',COALESCE(prior_recipient,''),true); RETURN NULL; END IF;
  ELSIF invoker<>'union_eyes_system' THEN RAISE EXCEPTION 'DEADLINE_REMINDER_MINT_CALLER_DENIED' USING ERRCODE='42501';
  ELSIF issuer IS NOT NULL THEN PERFORM set_config('ue.deadline_reminder',COALESCE(prior_reminder,''),true);
PERFORM set_config('ue.deadline_deadline',COALESCE(prior_deadline,''),true);
PERFORM set_config('ue.deadline_org',COALESCE(prior_org,''),true);
PERFORM set_config('ue.deadline_case',COALESCE(prior_case,''),true);
PERFORM set_config('ue.deadline_recipient',COALESCE(prior_recipient,''),true); RETURN NULL; END IF;
  context:=public.ue_load_deadline_reminder(reminder_id,NULL::jsonb,false);
  IF context IS NULL OR context ? 'deniedReason' THEN PERFORM set_config('ue.deadline_reminder',COALESCE(prior_reminder,''),true);
PERFORM set_config('ue.deadline_deadline',COALESCE(prior_deadline,''),true);
PERFORM set_config('ue.deadline_org',COALESCE(prior_org,''),true);
PERFORM set_config('ue.deadline_case',COALESCE(prior_case,''),true);
PERFORM set_config('ue.deadline_recipient',COALESCE(prior_recipient,''),true); RETURN NULL; END IF;
  -- Reuse the existing canonical partition lock before any reminder/ledger write.
  PERFORM pg_advisory_xact_lock(hashtextextended('audit_logs:'||(context->>'organizationId'),0));
  SELECT id,organization_id,status,authority_capability,reminder_kind,offset_days,scheduled_for,created_at,lease_owner,lease_expires_at INTO q
    FROM public.deadline_reminders WHERE id=reminder_id;
  IF NOT FOUND OR q.authority_capability IS NOT NULL OR NOT (q.status='pending' OR
      (invoker='union_eyes_system' AND q.status='claimed' AND q.scheduled_for<=clock_timestamp() AND q.lease_owner IS NOT NULL
        AND q.lease_expires_at IS NOT NULL AND isfinite(q.lease_expires_at) AND q.lease_expires_at>clock_timestamp())) THEN PERFORM set_config('ue.deadline_reminder',COALESCE(prior_reminder,''),true);
PERFORM set_config('ue.deadline_deadline',COALESCE(prior_deadline,''),true);
PERFORM set_config('ue.deadline_org',COALESCE(prior_org,''),true);
PERFORM set_config('ue.deadline_case',COALESCE(prior_case,''),true);
PERFORM set_config('ue.deadline_recipient',COALESCE(prior_recipient,''),true); RETURN NULL; END IF;
  IF invoker='union_eyes_system' THEN
    IF issuer IS NOT NULL OR q.reminder_kind NOT IN ('upcoming','overdue')
      OR (q.reminder_kind='overdue' AND (q.offset_days<>0 OR (context->>'dueDate')::timestamptz>clock_timestamp()
        OR q.scheduled_for<(context->>'dueDate')::timestamptz OR q.scheduled_for>clock_timestamp()+interval '1 minute'
        OR q.created_at<(context->>'dueDate')::timestamptz))
      THEN PERFORM set_config('ue.deadline_reminder',COALESCE(prior_reminder,''),true);
PERFORM set_config('ue.deadline_deadline',COALESCE(prior_deadline,''),true);
PERFORM set_config('ue.deadline_org',COALESCE(prior_org,''),true);
PERFORM set_config('ue.deadline_case',COALESCE(prior_case,''),true);
PERFORM set_config('ue.deadline_recipient',COALESCE(prior_recipient,''),true); RETURN NULL; END IF;
    machine:=true; issuer:='machine:deadline-reminder-v1';
    -- A dedicated machine attribution satisfies the existing ledger actor guard. It is never a human/session bridge.
    PERFORM set_config('app.current_user_id',issuer,true);
  END IF;
  token:=replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');
  INSERT INTO public.ue_authority_requests(organization_id,idempotency_key,operation,request_hash,actor,result)
    VALUES(q.organization_id,'deadline-reminder:'||reminder_id::text,'ue.deadline-reminder.intent/1',encode(sha256(convert_to(token,'UTF8')),'hex'),issuer,
      jsonb_build_object('reminderId',reminder_id,'sourceHash',context->>'sourceHash','caseId',context->>'caseId',
        'recipientId',context->>'userId','issuedByKind',CASE WHEN machine AND q.reminder_kind='overdue' THEN 'deadline-overdue-machine' WHEN machine THEN 'deadline-standing-source-refresh-machine' ELSE 'authenticated-case-handler' END)) RETURNING id INTO request_id;
  UPDATE public.deadline_reminders SET authority_capability=token WHERE id=reminder_id AND authority_capability IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'DEADLINE_REMINDER_MINT_CONFLICT' USING ERRCODE='40001'; END IF;
  PERFORM set_config('app.current_user_id',COALESCE(prior_actor,''),true);
  SELECT jsonb_build_object('eventIds',jsonb_agg(e.id ORDER BY e.event_seq),'txid',txid_current()::text) INTO audit_receipt
    FROM public.ue_authority_events e WHERE e.organization_id=q.organization_id AND e.source_table='ue_authority_requests'
      AND e.source_id=request_id AND e.txid=txid_current() AND e.row_after->>'operation'='ue.deadline-reminder.intent/1';
  IF audit_receipt->'eventIds' IS NULL OR jsonb_array_length(audit_receipt->'eventIds')<>1 THEN
    RAISE EXCEPTION 'DEADLINE_REMINDER_EVENT_REQUIRED' USING ERRCODE='42501'; END IF;
  PERFORM set_config('ue.deadline_reminder',COALESCE(prior_reminder,''),true);
PERFORM set_config('ue.deadline_deadline',COALESCE(prior_deadline,''),true);
PERFORM set_config('ue.deadline_org',COALESCE(prior_org,''),true);
PERFORM set_config('ue.deadline_case',COALESCE(prior_case,''),true);
PERFORM set_config('ue.deadline_recipient',COALESCE(prior_recipient,''),true);
  RETURN jsonb_build_object('capability',token,'context',context,'auditReceipt',audit_receipt);
END;
$ue_deadline$;
    ALTER FUNCTION public.ue_issue_deadline_reminder(uuid) OWNER TO nzila_auth_org_authority_reader;
    REVOKE ALL ON FUNCTION public.ue_issue_deadline_reminder(uuid) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
    GRANT EXECUTE ON FUNCTION public.ue_issue_deadline_reminder(uuid) TO union_eyes_runtime;
    GRANT EXECUTE ON FUNCTION public.ue_issue_deadline_reminder(uuid) TO union_eyes_system;
CREATE FUNCTION public.ue_deadline_reminder_context(reminder_id uuid, capability text) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $ue_deadline$
DECLARE prior_reminder text:=current_setting('ue.deadline_reminder',true);
prior_deadline text:=current_setting('ue.deadline_deadline',true);
prior_org text:=current_setting('ue.deadline_org',true);
prior_case text:=current_setting('ue.deadline_case',true);
prior_recipient text:=current_setting('ue.deadline_recipient',true);
  q record; receipt record; context jsonb;
BEGIN
  PERFORM set_config('ue.deadline_reminder','',true);
PERFORM set_config('ue.deadline_deadline','',true);
PERFORM set_config('ue.deadline_org','',true);
PERFORM set_config('ue.deadline_case','',true);
PERFORM set_config('ue.deadline_recipient','',true);
  IF capability IS NULL OR capability !~ '^[a-f0-9]{64}$' THEN PERFORM set_config('ue.deadline_reminder',COALESCE(prior_reminder,''),true);
PERFORM set_config('ue.deadline_deadline',COALESCE(prior_deadline,''),true);
PERFORM set_config('ue.deadline_org',COALESCE(prior_org,''),true);
PERFORM set_config('ue.deadline_case',COALESCE(prior_case,''),true);
PERFORM set_config('ue.deadline_recipient',COALESCE(prior_recipient,''),true); RETURN NULL; END IF;
  PERFORM set_config('ue.deadline_reminder',reminder_id::text,true);
  context:=public.ue_load_deadline_reminder(reminder_id,NULL::jsonb,true);
  IF context IS NULL OR context ? 'deniedReason' THEN PERFORM set_config('ue.deadline_reminder',COALESCE(prior_reminder,''),true);
PERFORM set_config('ue.deadline_deadline',COALESCE(prior_deadline,''),true);
PERFORM set_config('ue.deadline_org',COALESCE(prior_org,''),true);
PERFORM set_config('ue.deadline_case',COALESCE(prior_case,''),true);
PERFORM set_config('ue.deadline_recipient',COALESCE(prior_recipient,''),true); RETURN context; END IF;
  -- Source/recipient locks precede the worker's reminder/lease fence and survive its provider callback.
  SELECT id,organization_id,status,authority_capability,scheduled_for,lease_owner,lease_expires_at,source_table,source_deadline_id,recipient_user_id,recipient_role,recipient_email_hash,first_dispatch_at,delivery_intent INTO q
    FROM public.deadline_reminders WHERE id=reminder_id;
  IF NOT FOUND OR q.status<>'claimed' OR q.authority_capability IS DISTINCT FROM capability OR q.scheduled_for>clock_timestamp()
    OR q.lease_owner IS NULL OR q.lease_expires_at IS NULL OR NOT isfinite(q.lease_expires_at) OR q.lease_expires_at<=clock_timestamp()
    THEN PERFORM set_config('ue.deadline_reminder',COALESCE(prior_reminder,''),true);
PERFORM set_config('ue.deadline_deadline',COALESCE(prior_deadline,''),true);
PERFORM set_config('ue.deadline_org',COALESCE(prior_org,''),true);
PERFORM set_config('ue.deadline_case',COALESCE(prior_case,''),true);
PERFORM set_config('ue.deadline_recipient',COALESCE(prior_recipient,''),true); RETURN NULL; END IF;
  SELECT organization_id,actor,result INTO receipt FROM public.ue_authority_requests
    WHERE operation='ue.deadline-reminder.intent/1' AND idempotency_key='deadline-reminder:'||reminder_id::text
      AND organization_id=q.organization_id AND request_hash=encode(sha256(convert_to(capability,'UTF8')),'hex');
  IF NOT FOUND OR receipt.result->>'sourceHash' IS DISTINCT FROM context->>'sourceHash'
    OR receipt.result->>'caseId' IS DISTINCT FROM context->>'caseId' OR receipt.result->>'recipientId' IS DISTINCT FROM context->>'userId'
    THEN context:=NULL; END IF;
  IF context IS NOT NULL AND q.delivery_intent IS NOT NULL AND (
    q.first_dispatch_at IS NULL OR NOT isfinite(q.first_dispatch_at) OR q.first_dispatch_at>clock_timestamp()
    OR q.delivery_intent->>'purpose' IS DISTINCT FROM 'deadline_reminder_email_v1' OR q.delivery_intent->>'version' IS DISTINCT FROM '1'
    OR q.delivery_intent->>'reminderId' IS DISTINCT FROM q.id::text OR q.delivery_intent->>'organizationId' IS DISTINCT FROM q.organization_id::text
    OR q.delivery_intent->>'sourceTable' IS DISTINCT FROM q.source_table OR q.delivery_intent->>'sourceDeadlineId' IS DISTINCT FROM q.source_deadline_id::text
    OR q.delivery_intent->>'caseId' IS DISTINCT FROM context->>'caseId' OR q.delivery_intent->>'recipientUserId' IS DISTINCT FROM q.recipient_user_id
    OR q.delivery_intent->>'recipientRole' IS DISTINCT FROM q.recipient_role OR q.delivery_intent->>'recipientEmailHash' IS DISTINCT FROM q.recipient_email_hash
    OR q.delivery_intent->>'authorityCapabilityHash' IS DISTINCT FROM encode(sha256(convert_to(capability,'UTF8')),'hex')
    OR lower(btrim(q.delivery_intent->'mail'->>'to')) IS DISTINCT FROM context->>'recipientEmail'
  ) THEN context:=NULL; END IF;
  IF q.delivery_intent IS NULL AND q.first_dispatch_at IS NOT NULL THEN context:=NULL; END IF;
  PERFORM set_config('ue.deadline_reminder',COALESCE(prior_reminder,''),true);
PERFORM set_config('ue.deadline_deadline',COALESCE(prior_deadline,''),true);
PERFORM set_config('ue.deadline_org',COALESCE(prior_org,''),true);
PERFORM set_config('ue.deadline_case',COALESCE(prior_case,''),true);
PERFORM set_config('ue.deadline_recipient',COALESCE(prior_recipient,''),true);
  RETURN context;
END;
$ue_deadline$;
    ALTER FUNCTION public.ue_deadline_reminder_context(uuid,text) OWNER TO nzila_auth_org_authority_reader;
    REVOKE ALL ON FUNCTION public.ue_deadline_reminder_context(uuid,text) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
    
    GRANT EXECUTE ON FUNCTION public.ue_deadline_reminder_context(uuid,text) TO union_eyes_system;
CREATE FUNCTION public.ue_guard_deadline_reminder_capability() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $ue_deadline$
DECLARE old_binding jsonb; new_binding jsonb;
BEGIN
  IF TG_TABLE_NAME='ue_authority_requests' THEN
    IF (TG_OP<>'INSERT' AND OLD.operation='ue.deadline-reminder.intent/1')
      OR (TG_OP<>'DELETE' AND NEW.operation='ue.deadline-reminder.intent/1' AND (TG_OP<>'INSERT' OR current_user<>'nzila_auth_org_authority_reader'))
      THEN RAISE EXCEPTION 'DEADLINE_CAPABILITY_RESERVED_IMMUTABLE' USING ERRCODE='42501'; END IF;
  ELSIF TG_TABLE_NAME='deadline_reminders' THEN
    IF TG_OP='INSERT' AND NEW.authority_capability IS NOT NULL THEN RAISE EXCEPTION 'DEADLINE_CAPABILITY_MINT_REQUIRED' USING ERRCODE='42501'; END IF;
    IF TG_OP='UPDATE' THEN
      IF NEW.authority_capability IS DISTINCT FROM OLD.authority_capability AND
        (OLD.authority_capability IS NOT NULL OR current_user<>'nzila_auth_org_authority_reader' OR NEW.authority_capability IS NULL OR NEW.authority_capability !~ '^[a-f0-9]{64}$')
        THEN RAISE EXCEPTION 'DEADLINE_CAPABILITY_IMMUTABLE' USING ERRCODE='42501'; END IF;
      IF OLD.authority_capability IS NOT NULL AND
        (SELECT jsonb_object_agg(key,value) FROM jsonb_each(to_jsonb(NEW)) WHERE key=ANY(ARRAY['id','organization_id','source_table','source_deadline_id','recipient_user_id','recipient_role','recipient_email','recipient_email_hash','scheduled_for','offset_days','reminder_kind','timezone','message_template','message_subject','created_at']))
        IS DISTINCT FROM (SELECT jsonb_object_agg(key,value) FROM jsonb_each(to_jsonb(OLD)) WHERE key=ANY(ARRAY['id','organization_id','source_table','source_deadline_id','recipient_user_id','recipient_role','recipient_email','recipient_email_hash','scheduled_for','offset_days','reminder_kind','timezone','message_template','message_subject','created_at']))
        THEN RAISE EXCEPTION 'DEADLINE_REMINDER_INTENT_IMMUTABLE' USING ERRCODE='42501'; END IF;
    END IF;
  ELSE RAISE EXCEPTION 'DEADLINE_CAPABILITY_UNSUPPORTED_TABLE' USING ERRCODE='42501'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END;
$ue_deadline$;
    ALTER FUNCTION public.ue_guard_deadline_reminder_capability() OWNER TO ue_v2_owner;
    REVOKE ALL ON FUNCTION public.ue_guard_deadline_reminder_capability() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
    
    
  REVOKE CREATE ON SCHEMA public FROM nzila_auth_org_authority_reader;
  CREATE TRIGGER ue_deadline_capability_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ue_authority_requests FOR EACH ROW EXECUTE FUNCTION public.ue_guard_deadline_reminder_capability();
  CREATE TRIGGER ue_deadline_intent_guard BEFORE INSERT OR UPDATE ON public.deadline_reminders FOR EACH ROW EXECUTE FUNCTION public.ue_guard_deadline_reminder_capability();
  CREATE TRIGGER ue_record_deadline_capability AFTER INSERT ON public.ue_authority_requests FOR EACH ROW WHEN (NEW.operation='ue.deadline-reminder.intent/1') EXECUTE FUNCTION public.ue_authority_record_event();
  CREATE TRIGGER ue_lock_deadline_exception_source BEFORE INSERT OR UPDATE OR DELETE ON public.grievance_procedural_exceptions FOR EACH ROW EXECUTE FUNCTION public.ue_lock_queued_mail_authority('resource','claim_id','grievance_id');
  CREATE TRIGGER ue_lock_deadline_mail_source BEFORE INSERT OR UPDATE OR DELETE ON public.claim_deadlines FOR EACH ROW EXECUTE FUNCTION public.ue_lock_deadline_source();
CREATE TRIGGER ue_lock_deadline_mail_source BEFORE INSERT OR UPDATE OR DELETE ON public.grievance_deadlines FOR EACH ROW EXECUTE FUNCTION public.ue_lock_deadline_source();$ue_deadline_upgrade_program$;
  END $ue_deadline_upgrade$;
