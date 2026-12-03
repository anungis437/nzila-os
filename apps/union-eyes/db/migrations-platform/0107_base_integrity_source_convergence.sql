-- PLATFORM_SQL 0107_base_integrity_source_convergence
-- Preserving employer tenant parents and provider delivery identity; no data rewrite or application grant widening.
-- No data changes. Unsupported migration visibility fails rather than hiding bad existing rows.
DO $base_integrity_data_preflight$
DECLARE prior_row_security text:=current_setting('row_security',true); target record;
BEGIN
  IF current_user IN ('union_eyes_runtime','union_eyes_system','nzila_auth_gateway','nzila_auth_system_gateway','nzila_auth_org_authority_reader') THEN
    RAISE EXCEPTION 'A protected base integrity migration executor is required'; END IF;
  FOR target IN SELECT * FROM (VALUES
    ('employers','id','uuid',true),('employers','organization_id','uuid',true),('employers','parent_company_id','uuid',false),
    ('notification_delivery_log','id','uuid',true),('notification_delivery_log','organization_id','uuid',true),
    ('notification_delivery_log','external_event_id','text',false),('notification_delivery_log','event','text',true)
  ) source_shape(table_name,column_name,column_type,required) LOOP
    IF NOT EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
      WHERE n.nspname='public' AND c.relname=target.table_name AND c.relkind='r' AND a.attname=target.column_name
        AND a.attnum>0 AND NOT a.attisdropped AND format_type(a.atttypid,a.atttypmod)=target.column_type AND a.attnotnull=target.required) THEN
      RAISE EXCEPTION 'Base integrity semantic column prerequisite differs: %.%',target.table_name,target.column_name;
    END IF;
  END LOOP;
  LOCK TABLE public.employers,public.notification_delivery_log IN SHARE ROW EXCLUSIVE MODE;
  PERFORM set_config('row_security','off',true);
  IF EXISTS(SELECT FROM public.employers child LEFT JOIN public.employers parent ON parent.id=child.parent_company_id
    WHERE child.parent_company_id IS NOT NULL AND (parent.id IS NULL OR parent.organization_id IS DISTINCT FROM child.organization_id OR parent.id=child.id)) THEN
    RAISE EXCEPTION 'Existing employer parent is orphaned, foreign-organization or self; rows were not changed'; END IF;
  IF EXISTS(SELECT FROM public.notification_delivery_log WHERE external_event_id IS NOT NULL GROUP BY external_event_id,event HAVING count(*)>1) THEN
    RAISE EXCEPTION 'Existing provider event evidence is duplicated; rows were not deleted'; END IF;
  IF EXISTS(SELECT FROM public.notification_delivery_log WHERE external_event_id IS NOT NULL GROUP BY external_event_id HAVING count(DISTINCT organization_id)>1) THEN
    RAISE EXCEPTION 'Existing provider message has multiple organizations; no owner was guessed'; END IF;
  PERFORM set_config('row_security',COALESCE(prior_row_security,'on'),true);
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('row_security',COALESCE(prior_row_security,'on'),true); RAISE;
END $base_integrity_data_preflight$;

--> statement-breakpoint
DO $base_integrity_function_preflight$
  DECLARE anchor jsonb:='{"schema":"user_management","name":"auth_business_org_authorized","signature":"user_management.auth_business_org_authorized(uuid,text[])","owner":"nzila_auth_org_authority_reader","bodyDigest":"67a8eb4ad6807424d80a3d48db30243c7e4e89a08a94a6b3bd92e194694c2f14","language":"sql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","required_roles"],"argumentModes":null,"allArgumentTypes":["uuid","text[]"],"defaultCount":1,"defaults":"NULL::text[]","config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_external_read_reader","grantable":false},{"role":"union_eyes_runtime","grantable":false}]}'::jsonb; expected jsonb:='[{"original":{"schema":"public","name":"notification_delivery_log_provider_owner","signature":"public.notification_delivery_log_provider_owner()","owner":"__MIGRATION_SOURCE_OWNER__","bodyDigest":"293b49544632f8641336d51b4de92ededd90490967ebd52824253da0c42386c8","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":null,"executeAcl":[{"role":"__MIGRATION_SOURCE_OWNER__","grantable":false},{"role":"PUBLIC","grantable":false}]},"quarantined":{"schema":"public","name":"notification_delivery_log_provider_owner","signature":"public.notification_delivery_log_provider_owner()","owner":"__MIGRATION_SOURCE_OWNER__","bodyDigest":"293b49544632f8641336d51b4de92ededd90490967ebd52824253da0c42386c8","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":null,"executeAcl":[{"role":"__MIGRATION_SOURCE_OWNER__","grantable":false}]},"canonical":{"schema":"public","name":"notification_delivery_log_provider_owner","signature":"public.notification_delivery_log_provider_owner()","owner":"ue_v2_owner","bodyDigest":"293b49544632f8641336d51b4de92ededd90490967ebd52824253da0c42386c8","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog, public"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}]},"body":"\nDECLARE\n  existing_org uuid;\nBEGIN\n  IF NEW.external_event_id IS NULL THEN\n    RETURN NEW;\n  END IF;\n  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.external_event_id, 0));\n  SELECT organization_id INTO existing_org\n    FROM public.notification_delivery_log\n   WHERE external_event_id = NEW.external_event_id\n     AND id IS DISTINCT FROM NEW.id\n   LIMIT 1;\n  IF existing_org IS NOT NULL AND existing_org IS DISTINCT FROM NEW.organization_id THEN\n    RAISE EXCEPTION ''notification_delivery_log provider message % is already owned by another organization'', NEW.external_event_id\n      USING ERRCODE = ''23505'';\n  END IF;\n  RETURN NEW;\nEND;\n"},{"original":{"schema":"public","name":"ue_employers_parent_same_organization","signature":"public.ue_employers_parent_same_organization()","owner":"__MIGRATION_SOURCE_OWNER__","bodyDigest":"6d5e670f74156ee678f3f3efa7d4a287af439bd9e46d21b31025423808cbe1c3","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":null,"executeAcl":[{"role":"__MIGRATION_SOURCE_OWNER__","grantable":false},{"role":"PUBLIC","grantable":false}]},"quarantined":{"schema":"public","name":"ue_employers_parent_same_organization","signature":"public.ue_employers_parent_same_organization()","owner":"__MIGRATION_SOURCE_OWNER__","bodyDigest":"6d5e670f74156ee678f3f3efa7d4a287af439bd9e46d21b31025423808cbe1c3","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":null,"executeAcl":[{"role":"__MIGRATION_SOURCE_OWNER__","grantable":false}]},"canonical":{"schema":"public","name":"ue_employers_parent_same_organization","signature":"public.ue_employers_parent_same_organization()","owner":"ue_v2_owner","bodyDigest":"6d5e670f74156ee678f3f3efa7d4a287af439bd9e46d21b31025423808cbe1c3","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog, public"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}]},"body":"\nDECLARE\n  parent_org uuid;\nBEGIN\n  IF NEW.parent_company_id IS NULL THEN\n    RETURN NEW;\n  END IF;\n  IF NEW.parent_company_id = NEW.id THEN\n    RAISE EXCEPTION ''an employer cannot be its own parent'' USING ERRCODE = ''23514'';\n  END IF;\n  SELECT organization_id INTO parent_org FROM public.employers WHERE id = NEW.parent_company_id;\n  IF parent_org IS DISTINCT FROM NEW.organization_id THEN\n    RAISE EXCEPTION ''parent employer must belong to the same organization'' USING ERRCODE = ''23514'';\n  END IF;\n  RETURN NEW;\nEND "}]'::jsonb;
    entry jsonb; item jsonb; profiles jsonb; wanted jsonb; f record; observed_metadata jsonb; observed_acl jsonb; wanted_acl jsonb; accepted boolean;
    anchored boolean:=to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NOT NULL;
  BEGIN
    IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=anchor->>'schema' AND p.proname=anchor->>'name') THEN
      item:=anchor;profiles:=jsonb_build_array(anchor);
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND THEN RAISE EXCEPTION 'Base integrity required function source is absent: %',item->>'signature'; END IF;
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN
    RAISE EXCEPTION 'Base integrity function overload preimage differs: %',item->>'signature'; END IF;
  observed_metadata:=jsonb_build_object('schema',item->>'schema','name',f.proname,'signature',item->>'signature',
  'owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
  'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,
  'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
  'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),
  'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(source_argument.argument_type_oid,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) AS source_argument(argument_type_oid))),
  'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig));
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb)
    INTO observed_acl FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  accepted:=false;
  FOR wanted IN SELECT value FROM jsonb_array_elements(profiles) LOOP
    IF wanted->>'owner'='__MIGRATION_SOURCE_OWNER__' THEN wanted:=jsonb_set(wanted,'{owner}',to_jsonb(current_user::text)); END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN grant_entry->>'role'='__MIGRATION_SOURCE_OWNER__' THEN current_user::text ELSE grant_entry->>'role' END,
      'grantable',(grant_entry->>'grantable')::boolean)),'[]'::jsonb) INTO wanted_acl FROM jsonb_array_elements(wanted->'executeAcl') grant_entry;
    IF observed_metadata=(wanted-'executeAcl') AND jsonb_array_length(observed_acl)=jsonb_array_length(wanted_acl)
      AND observed_acl @> wanted_acl AND wanted_acl @> observed_acl THEN accepted:=true; EXIT; END IF;
  END LOOP;
  IF NOT accepted THEN RAISE EXCEPTION 'Base integrity exact function source/metadata/ACL preimage differs: %',item->>'signature'; END IF;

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
      
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND THEN RAISE EXCEPTION 'Base integrity required function source is absent: %',item->>'signature'; END IF;
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN
    RAISE EXCEPTION 'Base integrity function overload preimage differs: %',item->>'signature'; END IF;
  observed_metadata:=jsonb_build_object('schema',item->>'schema','name',f.proname,'signature',item->>'signature',
  'owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
  'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,
  'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
  'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),
  'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(source_argument.argument_type_oid,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) AS source_argument(argument_type_oid))),
  'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig));
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb)
    INTO observed_acl FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  accepted:=false;
  FOR wanted IN SELECT value FROM jsonb_array_elements(profiles) LOOP
    IF wanted->>'owner'='__MIGRATION_SOURCE_OWNER__' THEN wanted:=jsonb_set(wanted,'{owner}',to_jsonb(current_user::text)); END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN grant_entry->>'role'='__MIGRATION_SOURCE_OWNER__' THEN current_user::text ELSE grant_entry->>'role' END,
      'grantable',(grant_entry->>'grantable')::boolean)),'[]'::jsonb) INTO wanted_acl FROM jsonb_array_elements(wanted->'executeAcl') grant_entry;
    IF observed_metadata=(wanted-'executeAcl') AND jsonb_array_length(observed_acl)=jsonb_array_length(wanted_acl)
      AND observed_acl @> wanted_acl AND wanted_acl @> observed_acl THEN accepted:=true; EXIT; END IF;
  END LOOP;
  IF NOT accepted THEN RAISE EXCEPTION 'Base integrity exact function source/metadata/ACL preimage differs: %',item->>'signature'; END IF;

    END LOOP;
  END $base_integrity_function_preflight$;
--> statement-breakpoint
DO $base_integrity_trigger_preflight$ DECLARE t record; actual_columns text[]; BEGIN
    
  SELECT x.*,p.proname,p.pronargs,p.prorettype,n.nspname AS function_schema INTO t
    FROM pg_trigger x JOIN pg_proc p ON p.oid=x.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE x.tgrelid=to_regclass('public.employers') AND x.tgname='ue_employers_parent_same_organization';
  IF NOT FOUND THEN
    NULL;
  ELSE
    SELECT ARRAY(SELECT a.attname::text FROM unnest(t.tgattr::smallint[]) WITH ORDINALITY k(attnum,ord)
      JOIN pg_attribute a ON a.attrelid=t.tgrelid AND a.attnum=k.attnum ORDER BY k.ord) INTO actual_columns;
    IF t.function_schema<>'public' OR NOT(t.proname=ANY(ARRAY['ue_employers_parent_same_organization']::text[]))
      OR t.pronargs<>0 OR t.prorettype<>'trigger'::regtype OR t.tgtype<>23 OR t.tgenabled<>'O'
      OR t.tgisinternal OR t.tgconstraint<>0 OR t.tgdeferrable OR t.tginitdeferred OR t.tgqual IS NOT NULL
      OR actual_columns IS DISTINCT FROM ARRAY['parent_company_id','organization_id']::text[]
      OR octet_length(t.tgargs)<>0 OR t.tgoldtable IS NOT NULL OR t.tgnewtable IS NOT NULL THEN
      RAISE EXCEPTION 'Base integrity exact trigger preimage differs: employers.ue_employers_parent_same_organization';
    END IF;
  END IF;
    
  SELECT x.*,p.proname,p.pronargs,p.prorettype,n.nspname AS function_schema INTO t
    FROM pg_trigger x JOIN pg_proc p ON p.oid=x.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE x.tgrelid=to_regclass('public.notification_delivery_log') AND x.tgname='notification_delivery_log_provider_owner';
  IF NOT FOUND THEN
    NULL;
  ELSE
    SELECT ARRAY(SELECT a.attname::text FROM unnest(t.tgattr::smallint[]) WITH ORDINALITY k(attnum,ord)
      JOIN pg_attribute a ON a.attrelid=t.tgrelid AND a.attnum=k.attnum ORDER BY k.ord) INTO actual_columns;
    IF t.function_schema<>'public' OR NOT(t.proname=ANY(ARRAY['notification_delivery_log_provider_owner','notification_delivery_log_provider_owner_v2']::text[]))
      OR t.pronargs<>0 OR t.prorettype<>'trigger'::regtype OR t.tgtype<>23 OR t.tgenabled<>'O'
      OR t.tgisinternal OR t.tgconstraint<>0 OR t.tgdeferrable OR t.tginitdeferred OR t.tgqual IS NOT NULL
      OR actual_columns IS DISTINCT FROM ARRAY['external_event_id','organization_id']::text[]
      OR octet_length(t.tgargs)<>0 OR t.tgoldtable IS NOT NULL OR t.tgnewtable IS NOT NULL THEN
      RAISE EXCEPTION 'Base integrity exact trigger preimage differs: notification_delivery_log.notification_delivery_log_provider_owner';
    END IF;
  END IF;
  END $base_integrity_trigger_preflight$;
--> statement-breakpoint
DO $base_integrity_employer_unique$
DECLARE actual record; actual_columns text[];
BEGIN
 SELECT c.* INTO actual FROM pg_constraint c WHERE c.conrelid='public.employers'::regclass AND c.conname='employers_org_id_uq';
 IF FOUND THEN
  SELECT ARRAY(SELECT a.attname::text FROM unnest(actual.conkey) WITH ORDINALITY k(attnum,ord) JOIN pg_attribute a ON a.attrelid=actual.conrelid AND a.attnum=k.attnum ORDER BY k.ord) INTO actual_columns;
  IF actual.contype<>'u' OR actual.condeferrable OR actual.condeferred OR NOT actual.convalidated OR actual_columns IS DISTINCT FROM ARRAY['organization_id','id']::text[]
    OR NOT EXISTS(SELECT FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_am am ON am.oid=c.relam WHERE i.indexrelid=actual.conindid
      AND i.indisunique AND i.indisvalid AND i.indisready AND i.indislive AND i.indnkeyatts=2 AND i.indnatts=2 AND NOT i.indnullsnotdistinct
      AND i.indpred IS NULL AND i.indexprs IS NULL AND am.amname='btree') THEN
    RAISE EXCEPTION 'Existing employer tenant identity UNIQUE differs'; END IF;
 ELSE
  ALTER TABLE public.employers ADD CONSTRAINT employers_org_id_uq UNIQUE(organization_id,id);
 END IF;
END $base_integrity_employer_unique$;
--> statement-breakpoint
DO $base_integrity_employer_fk$
DECLARE actual record; actual_columns text[]; parent_columns text[];
BEGIN
 SELECT c.* INTO actual FROM pg_constraint c WHERE c.conrelid='public.employers'::regclass AND c.conname='employers_parent_org_fk';
 IF FOUND THEN
  SELECT ARRAY(SELECT a.attname::text FROM unnest(actual.conkey) WITH ORDINALITY k(attnum,ord) JOIN pg_attribute a ON a.attrelid=actual.conrelid AND a.attnum=k.attnum ORDER BY k.ord) INTO actual_columns;
  SELECT ARRAY(SELECT a.attname::text FROM unnest(actual.confkey) WITH ORDINALITY k(attnum,ord) JOIN pg_attribute a ON a.attrelid=actual.confrelid AND a.attnum=k.attnum ORDER BY k.ord) INTO parent_columns;
  IF actual.contype<>'f' OR actual.confrelid<>'public.employers'::regclass OR actual.condeferrable OR actual.condeferred OR NOT actual.convalidated
    OR actual.confmatchtype<>'s' OR actual.confupdtype<>'a' OR actual.confdeltype<>'a'
    OR actual_columns IS DISTINCT FROM ARRAY['organization_id','parent_company_id']::text[] OR parent_columns IS DISTINCT FROM ARRAY['organization_id','id']::text[] THEN
    RAISE EXCEPTION 'Existing employer whole tenant-parent FK differs'; END IF;
 ELSE
  ALTER TABLE public.employers ADD CONSTRAINT employers_parent_org_fk FOREIGN KEY(organization_id,parent_company_id)
    REFERENCES public.employers(organization_id,id) MATCH SIMPLE ON UPDATE NO ACTION ON DELETE NO ACTION;
 END IF;
END $base_integrity_employer_fk$;
--> statement-breakpoint
DO $base_integrity_employer_check$
DECLARE actual record; wanted text;
BEGIN
 IF EXISTS(SELECT FROM pg_constraint WHERE conrelid='public.employers'::regclass AND conname='ue_employer_expected_check') THEN
  RAISE EXCEPTION 'Unexpected employer source comparison constraint'; END IF;
 SELECT c.contype,c.convalidated,c.connoinherit,c.condeferrable,c.condeferred,pg_get_expr(c.conbin,c.conrelid) expression INTO actual
   FROM pg_constraint c WHERE c.conrelid='public.employers'::regclass AND c.conname='employers_parent_not_self_ck';
 IF FOUND THEN
  IF actual.contype<>'c' OR NOT actual.convalidated OR actual.connoinherit OR actual.condeferrable OR actual.condeferred THEN
   RAISE EXCEPTION 'Existing employer self-parent CHECK metadata differs'; END IF;
  ALTER TABLE public.employers ADD CONSTRAINT ue_employer_expected_check CHECK(parent_company_id IS NULL OR parent_company_id<>id) NOT VALID;
  SELECT pg_get_expr(c.conbin,c.conrelid) INTO wanted FROM pg_constraint c WHERE c.conrelid='public.employers'::regclass AND c.conname='ue_employer_expected_check';
  ALTER TABLE public.employers DROP CONSTRAINT ue_employer_expected_check;
  IF actual.expression IS DISTINCT FROM wanted THEN RAISE EXCEPTION 'Existing employer self-parent CHECK expression differs'; END IF;
 ELSE
  ALTER TABLE public.employers ADD CONSTRAINT employers_parent_not_self_ck CHECK(parent_company_id IS NULL OR parent_company_id<>id);
 END IF;
END $base_integrity_employer_check$;
--> statement-breakpoint
-- The exact released parent trigger was verified before these replacements; retained function bytes are unchanged.
DROP TRIGGER IF EXISTS ue_employers_parent_same_organization ON public.employers;

--> statement-breakpoint
DO $member_source_indexes$
DECLARE expected jsonb:='[{"name":"notification_delivery_log_provider_event_uidx","table":"notification_delivery_log","unique":true,"keys":["external_event_id","event"],"predicate":"external_event_id IS NOT NULL","sql":"CREATE UNIQUE INDEX notification_delivery_log_provider_event_uidx ON public.notification_delivery_log(external_event_id,event) WHERE external_event_id IS NOT NULL;"}]'::jsonb; item jsonb; actual record; actual_keys text[]; wanted_predicate text; temp_name text:='ue_member_submission_expected_index';
BEGIN
  FOR item IN SELECT value FROM jsonb_array_elements(expected) LOOP
    SELECT i.*,a.amname,c.relnamespace,c.relam,c.relowner,t.relowner AS table_owner INTO actual
      FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid JOIN pg_am a ON a.oid=c.relam
      WHERE c.oid=to_regclass('public.'||(item->>'name'));
    IF NOT FOUND THEN
      IF to_regclass('public.'||(item->>'name')) IS NOT NULL THEN RAISE EXCEPTION 'Source index name collides with another relation: %',item->>'name'; END IF;
      EXECUTE item->>'sql';
      SELECT i.*,a.amname,c.relnamespace,c.relam,c.relowner,t.relowner AS table_owner INTO actual
        FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid JOIN pg_am a ON a.oid=c.relam
        WHERE c.oid=to_regclass('public.'||(item->>'name'));
      IF NOT FOUND THEN RAISE EXCEPTION 'Source index was not created: %',item->>'name'; END IF;
    END IF;
    SELECT array_agg(a.attname::text ORDER BY k.ordinality) INTO actual_keys
      FROM unnest(actual.indkey::smallint[]) WITH ORDINALITY k(attnum,ordinality)
      JOIN pg_attribute a ON a.attrelid=actual.indrelid AND a.attnum=k.attnum;
    IF actual.indrelid IS DISTINCT FROM to_regclass('public.'||(item->>'table')) OR actual.amname<>'btree'
      OR actual.indisunique IS DISTINCT FROM (item->>'unique')::boolean OR NOT(actual.indisvalid AND actual.indisready AND actual.indislive)
      OR actual.indnkeyatts<>jsonb_array_length(item->'keys') OR actual.indnatts<>actual.indnkeyatts
      OR actual.indexprs IS NOT NULL OR actual.indnullsnotdistinct OR actual.relowner IS DISTINCT FROM actual.table_owner
      OR to_jsonb(actual_keys) IS DISTINCT FROM item->'keys'
      OR EXISTS(SELECT FROM unnest(actual.indoption::smallint[]) option_value WHERE option_value<>0)
      OR EXISTS(SELECT FROM unnest(actual.indkey::smallint[],actual.indclass::oid[]) k(attnum,opclass)
        JOIN pg_attribute a ON a.attrelid=actual.indrelid AND a.attnum=k.attnum JOIN pg_opclass c ON c.oid=k.opclass
        WHERE NOT c.opcdefault OR c.opcnamespace<>'pg_catalog'::regnamespace OR c.opcmethod<>actual.relam OR c.opcintype<>a.atttypid)
      OR EXISTS(SELECT FROM unnest(actual.indkey::smallint[],actual.indcollation::oid[]) k(attnum,collation_oid)
        JOIN pg_attribute a ON a.attrelid=actual.indrelid AND a.attnum=k.attnum WHERE k.collation_oid IS DISTINCT FROM a.attcollation) THEN
      RAISE EXCEPTION 'Existing intake/transcript index shape differs: %',item->>'name';
    END IF;
    wanted_predicate:=NULL;
    IF item->>'predicate' IS NOT NULL THEN
      IF EXISTS(SELECT FROM pg_constraint WHERE conrelid=actual.indrelid AND conname=temp_name) THEN RAISE EXCEPTION 'Unexpected source index comparison constraint'; END IF;
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (%s) NOT VALID',item->>'table',temp_name,item->>'predicate');
      SELECT pg_get_expr(x.conbin,x.conrelid) INTO wanted_predicate FROM pg_constraint x WHERE x.conrelid=actual.indrelid AND x.conname=temp_name;
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I',item->>'table',temp_name);
    END IF;
    IF pg_get_expr(actual.indpred,actual.indrelid) IS DISTINCT FROM wanted_predicate THEN
      RAISE EXCEPTION 'Existing intake/transcript index predicate differs: %',item->>'name';
    END IF;
  END LOOP;
END $member_source_indexes$;

--> statement-breakpoint
DO $base_integrity_function_preflight$
  DECLARE anchor jsonb:='{"schema":"user_management","name":"auth_business_org_authorized","signature":"user_management.auth_business_org_authorized(uuid,text[])","owner":"nzila_auth_org_authority_reader","bodyDigest":"67a8eb4ad6807424d80a3d48db30243c7e4e89a08a94a6b3bd92e194694c2f14","language":"sql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","required_roles"],"argumentModes":null,"allArgumentTypes":["uuid","text[]"],"defaultCount":1,"defaults":"NULL::text[]","config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_external_read_reader","grantable":false},{"role":"union_eyes_runtime","grantable":false}]}'::jsonb; expected jsonb:='[{"original":{"schema":"public","name":"notification_delivery_log_provider_owner","signature":"public.notification_delivery_log_provider_owner()","owner":"__MIGRATION_SOURCE_OWNER__","bodyDigest":"293b49544632f8641336d51b4de92ededd90490967ebd52824253da0c42386c8","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":null,"executeAcl":[{"role":"__MIGRATION_SOURCE_OWNER__","grantable":false},{"role":"PUBLIC","grantable":false}]},"quarantined":{"schema":"public","name":"notification_delivery_log_provider_owner","signature":"public.notification_delivery_log_provider_owner()","owner":"__MIGRATION_SOURCE_OWNER__","bodyDigest":"293b49544632f8641336d51b4de92ededd90490967ebd52824253da0c42386c8","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":null,"executeAcl":[{"role":"__MIGRATION_SOURCE_OWNER__","grantable":false}]},"canonical":{"schema":"public","name":"notification_delivery_log_provider_owner","signature":"public.notification_delivery_log_provider_owner()","owner":"ue_v2_owner","bodyDigest":"293b49544632f8641336d51b4de92ededd90490967ebd52824253da0c42386c8","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog, public"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}]},"body":"\nDECLARE\n  existing_org uuid;\nBEGIN\n  IF NEW.external_event_id IS NULL THEN\n    RETURN NEW;\n  END IF;\n  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.external_event_id, 0));\n  SELECT organization_id INTO existing_org\n    FROM public.notification_delivery_log\n   WHERE external_event_id = NEW.external_event_id\n     AND id IS DISTINCT FROM NEW.id\n   LIMIT 1;\n  IF existing_org IS NOT NULL AND existing_org IS DISTINCT FROM NEW.organization_id THEN\n    RAISE EXCEPTION ''notification_delivery_log provider message % is already owned by another organization'', NEW.external_event_id\n      USING ERRCODE = ''23505'';\n  END IF;\n  RETURN NEW;\nEND;\n"},{"original":{"schema":"public","name":"ue_employers_parent_same_organization","signature":"public.ue_employers_parent_same_organization()","owner":"__MIGRATION_SOURCE_OWNER__","bodyDigest":"6d5e670f74156ee678f3f3efa7d4a287af439bd9e46d21b31025423808cbe1c3","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":null,"executeAcl":[{"role":"__MIGRATION_SOURCE_OWNER__","grantable":false},{"role":"PUBLIC","grantable":false}]},"quarantined":{"schema":"public","name":"ue_employers_parent_same_organization","signature":"public.ue_employers_parent_same_organization()","owner":"__MIGRATION_SOURCE_OWNER__","bodyDigest":"6d5e670f74156ee678f3f3efa7d4a287af439bd9e46d21b31025423808cbe1c3","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":null,"executeAcl":[{"role":"__MIGRATION_SOURCE_OWNER__","grantable":false}]},"canonical":{"schema":"public","name":"ue_employers_parent_same_organization","signature":"public.ue_employers_parent_same_organization()","owner":"ue_v2_owner","bodyDigest":"6d5e670f74156ee678f3f3efa7d4a287af439bd9e46d21b31025423808cbe1c3","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog, public"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}]},"body":"\nDECLARE\n  parent_org uuid;\nBEGIN\n  IF NEW.parent_company_id IS NULL THEN\n    RETURN NEW;\n  END IF;\n  IF NEW.parent_company_id = NEW.id THEN\n    RAISE EXCEPTION ''an employer cannot be its own parent'' USING ERRCODE = ''23514'';\n  END IF;\n  SELECT organization_id INTO parent_org FROM public.employers WHERE id = NEW.parent_company_id;\n  IF parent_org IS DISTINCT FROM NEW.organization_id THEN\n    RAISE EXCEPTION ''parent employer must belong to the same organization'' USING ERRCODE = ''23514'';\n  END IF;\n  RETURN NEW;\nEND "}]'::jsonb;
    entry jsonb; item jsonb; profiles jsonb; wanted jsonb; f record; observed_metadata jsonb; observed_acl jsonb; wanted_acl jsonb; accepted boolean;
    anchored boolean:=to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NOT NULL;
  BEGIN
    IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=anchor->>'schema' AND p.proname=anchor->>'name') THEN
      item:=anchor;profiles:=jsonb_build_array(anchor);
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND THEN RAISE EXCEPTION 'Base integrity required function source is absent: %',item->>'signature'; END IF;
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN
    RAISE EXCEPTION 'Base integrity function overload preimage differs: %',item->>'signature'; END IF;
  observed_metadata:=jsonb_build_object('schema',item->>'schema','name',f.proname,'signature',item->>'signature',
  'owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
  'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,
  'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
  'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),
  'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(source_argument.argument_type_oid,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) AS source_argument(argument_type_oid))),
  'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig));
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb)
    INTO observed_acl FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  accepted:=false;
  FOR wanted IN SELECT value FROM jsonb_array_elements(profiles) LOOP
    IF wanted->>'owner'='__MIGRATION_SOURCE_OWNER__' THEN wanted:=jsonb_set(wanted,'{owner}',to_jsonb(current_user::text)); END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN grant_entry->>'role'='__MIGRATION_SOURCE_OWNER__' THEN current_user::text ELSE grant_entry->>'role' END,
      'grantable',(grant_entry->>'grantable')::boolean)),'[]'::jsonb) INTO wanted_acl FROM jsonb_array_elements(wanted->'executeAcl') grant_entry;
    IF observed_metadata=(wanted-'executeAcl') AND jsonb_array_length(observed_acl)=jsonb_array_length(wanted_acl)
      AND observed_acl @> wanted_acl AND wanted_acl @> observed_acl THEN accepted:=true; EXIT; END IF;
  END LOOP;
  IF NOT accepted THEN RAISE EXCEPTION 'Base integrity exact function source/metadata/ACL preimage differs: %',item->>'signature'; END IF;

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
      
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND THEN RAISE EXCEPTION 'Base integrity required function source is absent: %',item->>'signature'; END IF;
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN
    RAISE EXCEPTION 'Base integrity function overload preimage differs: %',item->>'signature'; END IF;
  observed_metadata:=jsonb_build_object('schema',item->>'schema','name',f.proname,'signature',item->>'signature',
  'owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
  'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,
  'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
  'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),
  'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(source_argument.argument_type_oid,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) AS source_argument(argument_type_oid))),
  'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig));
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb)
    INTO observed_acl FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  accepted:=false;
  FOR wanted IN SELECT value FROM jsonb_array_elements(profiles) LOOP
    IF wanted->>'owner'='__MIGRATION_SOURCE_OWNER__' THEN wanted:=jsonb_set(wanted,'{owner}',to_jsonb(current_user::text)); END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN grant_entry->>'role'='__MIGRATION_SOURCE_OWNER__' THEN current_user::text ELSE grant_entry->>'role' END,
      'grantable',(grant_entry->>'grantable')::boolean)),'[]'::jsonb) INTO wanted_acl FROM jsonb_array_elements(wanted->'executeAcl') grant_entry;
    IF observed_metadata=(wanted-'executeAcl') AND jsonb_array_length(observed_acl)=jsonb_array_length(wanted_acl)
      AND observed_acl @> wanted_acl AND wanted_acl @> observed_acl THEN accepted:=true; EXIT; END IF;
  END LOOP;
  IF NOT accepted THEN RAISE EXCEPTION 'Base integrity exact function source/metadata/ACL preimage differs: %',item->>'signature'; END IF;

    END LOOP;
  END $base_integrity_function_preflight$;
DO $notification_provider_upgrade$
  DECLARE anchor jsonb:='{"schema":"user_management","name":"auth_business_org_authorized","signature":"user_management.auth_business_org_authorized(uuid,text[])","owner":"nzila_auth_org_authority_reader","bodyDigest":"67a8eb4ad6807424d80a3d48db30243c7e4e89a08a94a6b3bd92e194694c2f14","language":"sql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","required_roles"],"argumentModes":null,"allArgumentTypes":["uuid","text[]"],"defaultCount":1,"defaults":"NULL::text[]","config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_external_read_reader","grantable":false},{"role":"union_eyes_runtime","grantable":false}]}'::jsonb; expected_current jsonb:='{"schema":"public","name":"notification_delivery_log_provider_owner_v2","signature":"public.notification_delivery_log_provider_owner_v2()","owner":"nzila_auth_org_authority_reader","bodyDigest":"ceadb3cfb041d17b1b243169187c4f142c57dbff964079e11fb3bceef783719e","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog, public"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false}]}'::jsonb;
    item jsonb; profiles jsonb; wanted jsonb; f record; t record; observed record; actual_columns text[];
    observed_metadata jsonb; observed_acl jsonb; wanted_acl jsonb; accepted boolean; policy_rows jsonb; expected_qual text; current_program boolean;
  BEGIN
    IF to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL THEN
      IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='notification_delivery_log_provider_owner_v2')
        OR EXISTS(SELECT FROM pg_policy WHERE polrelid='public.notification_delivery_log'::regclass AND polname='ue_notification_provider_identity_reader') THEN
        RAISE EXCEPTION 'Partial canonical notification provider program refuses legacy skip'; END IF;
      RETURN;
    END IF;
    item:=anchor;profiles:=jsonb_build_array(anchor);
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND THEN RAISE EXCEPTION 'Base integrity required function source is absent: %',item->>'signature'; END IF;
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN
    RAISE EXCEPTION 'Base integrity function overload preimage differs: %',item->>'signature'; END IF;
  observed_metadata:=jsonb_build_object('schema',item->>'schema','name',f.proname,'signature',item->>'signature',
  'owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
  'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,
  'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
  'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),
  'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(source_argument.argument_type_oid,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) AS source_argument(argument_type_oid))),
  'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig));
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb)
    INTO observed_acl FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  accepted:=false;
  FOR wanted IN SELECT value FROM jsonb_array_elements(profiles) LOOP
    IF wanted->>'owner'='__MIGRATION_SOURCE_OWNER__' THEN wanted:=jsonb_set(wanted,'{owner}',to_jsonb(current_user::text)); END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN grant_entry->>'role'='__MIGRATION_SOURCE_OWNER__' THEN current_user::text ELSE grant_entry->>'role' END,
      'grantable',(grant_entry->>'grantable')::boolean)),'[]'::jsonb) INTO wanted_acl FROM jsonb_array_elements(wanted->'executeAcl') grant_entry;
    IF observed_metadata=(wanted-'executeAcl') AND jsonb_array_length(observed_acl)=jsonb_array_length(wanted_acl)
      AND observed_acl @> wanted_acl AND wanted_acl @> observed_acl THEN accepted:=true; EXIT; END IF;
  END LOOP;
  IF NOT accepted THEN RAISE EXCEPTION 'Base integrity exact function source/metadata/ACL preimage differs: %',item->>'signature'; END IF;

    current_program:=EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='notification_delivery_log_provider_owner_v2');
    IF current_program THEN 
    item:=expected_current;profiles:=jsonb_build_array(expected_current);
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND THEN RAISE EXCEPTION 'Base integrity required function source is absent: %',item->>'signature'; END IF;
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN
    RAISE EXCEPTION 'Base integrity function overload preimage differs: %',item->>'signature'; END IF;
  observed_metadata:=jsonb_build_object('schema',item->>'schema','name',f.proname,'signature',item->>'signature',
  'owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
  'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,
  'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
  'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),
  'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(source_argument.argument_type_oid,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) AS source_argument(argument_type_oid))),
  'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig));
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb)
    INTO observed_acl FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  accepted:=false;
  FOR wanted IN SELECT value FROM jsonb_array_elements(profiles) LOOP
    IF wanted->>'owner'='__MIGRATION_SOURCE_OWNER__' THEN wanted:=jsonb_set(wanted,'{owner}',to_jsonb(current_user::text)); END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN grant_entry->>'role'='__MIGRATION_SOURCE_OWNER__' THEN current_user::text ELSE grant_entry->>'role' END,
      'grantable',(grant_entry->>'grantable')::boolean)),'[]'::jsonb) INTO wanted_acl FROM jsonb_array_elements(wanted->'executeAcl') grant_entry;
    IF observed_metadata=(wanted-'executeAcl') AND jsonb_array_length(observed_acl)=jsonb_array_length(wanted_acl)
      AND observed_acl @> wanted_acl AND wanted_acl @> observed_acl THEN accepted:=true; EXIT; END IF;
  END LOOP;
  IF NOT accepted THEN RAISE EXCEPTION 'Base integrity exact function source/metadata/ACL preimage differs: %',item->>'signature'; END IF;

    SELECT * INTO observed FROM (SELECT n.nspname AS schema,p.proname AS name,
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
  WHERE n.nspname='public' AND p.proname='notification_delivery_log_provider_owner_v2'
    AND reader.rolname='nzila_auth_org_authority_reader' AND relation.oid=to_regclass('public.notification_delivery_log')
  ORDER BY p.oid) exact_source;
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
    IF jsonb_array_length(policy_rows)<>1 OR policy_rows->0->>'name'<>'ue_notification_provider_identity_reader'
      OR policy_rows->0->>'command'<>'r' OR (policy_rows->0->>'permissive')::boolean IS NOT TRUE
      OR policy_rows->0->>'check' IS NOT NULL
      OR policy_rows->0->'roles' IS DISTINCT FROM '["nzila_auth_org_authority_reader"]'::jsonb THEN
      RAISE EXCEPTION 'Notification provider exact private policy metadata differs';
    END IF;
    IF EXISTS(SELECT FROM pg_policy WHERE polrelid='public.notification_delivery_log'::regclass AND polname='ue_notification_provider_expected_policy') THEN
      RAISE EXCEPTION 'Unexpected notification provider comparison policy'; END IF;
    CREATE POLICY ue_notification_provider_expected_policy ON public.notification_delivery_log FOR SELECT TO nzila_auth_org_authority_reader
      USING (external_event_id=(NULLIF(current_setting('ue.notification_provider_identity'::text,true),''::text)::jsonb->>'messageId'::text));
    SELECT pg_get_expr(polqual,polrelid) INTO expected_qual FROM pg_policy
      WHERE polrelid='public.notification_delivery_log'::regclass AND polname='ue_notification_provider_expected_policy';
    DROP POLICY ue_notification_provider_expected_policy ON public.notification_delivery_log;
    IF policy_rows->0->>'using' IS DISTINCT FROM expected_qual THEN
      RAISE EXCEPTION 'Notification provider exact private scope differs'; END IF;
    
  SELECT x.*,p.proname,p.pronargs,p.prorettype,n.nspname AS function_schema INTO t
    FROM pg_trigger x JOIN pg_proc p ON p.oid=x.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE x.tgrelid=to_regclass('public.notification_delivery_log') AND x.tgname='notification_delivery_log_provider_owner';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Required base integrity trigger is absent';
  ELSE
    SELECT ARRAY(SELECT a.attname::text FROM unnest(t.tgattr::smallint[]) WITH ORDINALITY k(attnum,ord)
      JOIN pg_attribute a ON a.attrelid=t.tgrelid AND a.attnum=k.attnum ORDER BY k.ord) INTO actual_columns;
    IF t.function_schema<>'public' OR NOT(t.proname=ANY(ARRAY['notification_delivery_log_provider_owner_v2']::text[]))
      OR t.pronargs<>0 OR t.prorettype<>'trigger'::regtype OR t.tgtype<>23 OR t.tgenabled<>'O'
      OR t.tgisinternal OR t.tgconstraint<>0 OR t.tgdeferrable OR t.tginitdeferred OR t.tgqual IS NOT NULL
      OR actual_columns IS DISTINCT FROM ARRAY['external_event_id','organization_id']::text[]
      OR octet_length(t.tgargs)<>0 OR t.tgoldtable IS NOT NULL OR t.tgnewtable IS NOT NULL THEN
      RAISE EXCEPTION 'Base integrity exact trigger preimage differs: notification_delivery_log.notification_delivery_log_provider_owner';
    END IF;
  END IF;
  
    ELSE
      IF EXISTS(SELECT FROM pg_policy WHERE polrelid='public.notification_delivery_log'::regclass AND polname='ue_notification_provider_identity_reader')
        OR EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid='public.notification_delivery_log'::regclass AND a.attnum<>0 AND NOT a.attisdropped
          AND has_column_privilege('nzila_auth_org_authority_reader',a.attrelid,a.attnum,'SELECT'))
        OR EXISTS(SELECT FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) privilege
          WHERE has_table_privilege('nzila_auth_org_authority_reader','public.notification_delivery_log',privilege)) THEN
        RAISE EXCEPTION 'Partial or widened notification provider reader state refused'; END IF;
    END IF;
    IF to_regprocedure('public.notification_delivery_log_provider_owner()') IS NULL THEN
      EXECUTE $notification_provider_original$CREATE FUNCTION public."notification_delivery_log_provider_owner"() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $ue_guard$
DECLARE
  existing_org uuid;
BEGIN
  IF NEW.external_event_id IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.external_event_id, 0));
  SELECT organization_id INTO existing_org
    FROM public.notification_delivery_log
   WHERE external_event_id = NEW.external_event_id
     AND id IS DISTINCT FROM NEW.id
   LIMIT 1;
  IF existing_org IS NOT NULL AND existing_org IS DISTINCT FROM NEW.organization_id THEN
    RAISE EXCEPTION 'notification_delivery_log provider message % is already owned by another organization', NEW.external_event_id
      USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END;
$ue_guard$;
REVOKE ALL ON FUNCTION public."notification_delivery_log_provider_owner"() FROM PUBLIC,union_eyes_runtime,union_eyes_system;$notification_provider_original$;
    ELSE
      ALTER FUNCTION public.notification_delivery_log_provider_owner() SET search_path=pg_catalog,public;
      REVOKE ALL ON FUNCTION public.notification_delivery_log_provider_owner() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
      ALTER FUNCTION public.notification_delivery_log_provider_owner() OWNER TO ue_v2_owner;
    END IF;
    IF current_program THEN RETURN; END IF;
    EXECUTE $notification_provider_program$
DO $notification_provider_prerequisites$
DECLARE existing record; old_function record; columns text[];
BEGIN
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='nzila_auth_org_authority_reader'
      AND NOT(rolsuper OR rolbypassrls OR rolcanlogin OR rolinherit OR rolcreatedb OR rolcreaterole))
    OR NOT has_schema_privilege('nzila_auth_org_authority_reader','public','USAGE')
    OR has_schema_privilege('nzila_auth_org_authority_reader','public','CREATE')
    OR has_schema_privilege('nzila_auth_org_authority_reader','public','USAGE WITH GRANT OPTION') THEN
    RAISE EXCEPTION 'notification provider protected reader metadata differs';
  END IF;
  IF NOT EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname='notification_delivery_log' AND c.relkind='r'
        AND c.relrowsecurity AND c.relforcerowsecurity AND pg_get_userbyid(c.relowner)='ue_v2_owner') THEN
    RAISE EXCEPTION 'notification provider canonical table prerequisite differs';
  END IF;
  IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname='notification_delivery_log_provider_owner_v2')
    OR EXISTS(SELECT FROM pg_policy WHERE polrelid='public.notification_delivery_log'::regclass AND polname='ue_notification_provider_identity_reader') THEN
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
      OR encode(sha256(convert_to(old_function.prosrc,'UTF8')),'hex')<>'293b49544632f8641336d51b4de92ededd90490967ebd52824253da0c42386c8'
      OR (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='notification_delivery_log_provider_owner')<>1
      OR (SELECT count(*) FROM aclexplode(COALESCE(old_function.proacl,acldefault('f',old_function.proowner))))<>1
      OR NOT EXISTS(SELECT FROM aclexplode(COALESCE(old_function.proacl,acldefault('f',old_function.proowner))) a WHERE a.grantee=old_function.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable) THEN
      RAISE EXCEPTION 'notification provider released function preimage differs';
    END IF;
  END IF;
END $notification_provider_prerequisites$;
GRANT SELECT(id,organization_id,external_event_id) ON public.notification_delivery_log TO nzila_auth_org_authority_reader;
CREATE POLICY ue_notification_provider_identity_reader ON public.notification_delivery_log FOR SELECT TO nzila_auth_org_authority_reader
  USING (external_event_id=(NULLIF(current_setting('ue.notification_provider_identity',true),'')::jsonb->>'messageId'));
CREATE FUNCTION public.notification_delivery_log_provider_owner_v2() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public AS $notification_provider_body$
DECLARE prior_context text:=current_setting('ue.notification_provider_identity',true);
BEGIN
  IF NEW.external_event_id IS NULL THEN RETURN NEW; END IF;
  -- A transaction snapshot fixed before waiting could miss the competing first owner.
  IF current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'notification provider identity requires READ COMMITTED' USING ERRCODE='25001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.notification-provider:'||NEW.external_event_id,0));
  PERFORM set_config('ue.notification_provider_identity',jsonb_build_object('messageId',NEW.external_event_id)::text,true);
  IF EXISTS(SELECT FROM public.notification_delivery_log evidence
      WHERE evidence.external_event_id=NEW.external_event_id AND evidence.id IS DISTINCT FROM NEW.id
        AND evidence.organization_id IS DISTINCT FROM NEW.organization_id) THEN
    RAISE EXCEPTION 'notification provider message is already owned by another organization'
      USING ERRCODE='23505',CONSTRAINT='notification_delivery_log_provider_owner';
  END IF;
  PERFORM set_config('ue.notification_provider_identity',COALESCE(prior_context,''),true);
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('ue.notification_provider_identity',COALESCE(prior_context,''),true);
  RAISE;
END;
$notification_provider_body$;
ALTER FUNCTION public.notification_delivery_log_provider_owner_v2() OWNER TO nzila_auth_org_authority_reader;
REVOKE ALL ON FUNCTION public.notification_delivery_log_provider_owner_v2() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
DROP TRIGGER IF EXISTS notification_delivery_log_provider_owner ON public.notification_delivery_log;
CREATE TRIGGER notification_delivery_log_provider_owner BEFORE INSERT OR UPDATE OF external_event_id,organization_id
  ON public.notification_delivery_log FOR EACH ROW EXECUTE FUNCTION public.notification_delivery_log_provider_owner_v2();
$notification_provider_program$;
    
    item:=expected_current;profiles:=jsonb_build_array(expected_current);
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND THEN RAISE EXCEPTION 'Base integrity required function source is absent: %',item->>'signature'; END IF;
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN
    RAISE EXCEPTION 'Base integrity function overload preimage differs: %',item->>'signature'; END IF;
  observed_metadata:=jsonb_build_object('schema',item->>'schema','name',f.proname,'signature',item->>'signature',
  'owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
  'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,
  'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
  'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),
  'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(source_argument.argument_type_oid,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) AS source_argument(argument_type_oid))),
  'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig));
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb)
    INTO observed_acl FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  accepted:=false;
  FOR wanted IN SELECT value FROM jsonb_array_elements(profiles) LOOP
    IF wanted->>'owner'='__MIGRATION_SOURCE_OWNER__' THEN wanted:=jsonb_set(wanted,'{owner}',to_jsonb(current_user::text)); END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN grant_entry->>'role'='__MIGRATION_SOURCE_OWNER__' THEN current_user::text ELSE grant_entry->>'role' END,
      'grantable',(grant_entry->>'grantable')::boolean)),'[]'::jsonb) INTO wanted_acl FROM jsonb_array_elements(wanted->'executeAcl') grant_entry;
    IF observed_metadata=(wanted-'executeAcl') AND jsonb_array_length(observed_acl)=jsonb_array_length(wanted_acl)
      AND observed_acl @> wanted_acl AND wanted_acl @> observed_acl THEN accepted:=true; EXIT; END IF;
  END LOOP;
  IF NOT accepted THEN RAISE EXCEPTION 'Base integrity exact function source/metadata/ACL preimage differs: %',item->>'signature'; END IF;

    SELECT * INTO observed FROM (SELECT n.nspname AS schema,p.proname AS name,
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
  WHERE n.nspname='public' AND p.proname='notification_delivery_log_provider_owner_v2'
    AND reader.rolname='nzila_auth_org_authority_reader' AND relation.oid=to_regclass('public.notification_delivery_log')
  ORDER BY p.oid) exact_source;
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
    IF jsonb_array_length(policy_rows)<>1 OR policy_rows->0->>'name'<>'ue_notification_provider_identity_reader'
      OR policy_rows->0->>'command'<>'r' OR (policy_rows->0->>'permissive')::boolean IS NOT TRUE
      OR policy_rows->0->>'check' IS NOT NULL
      OR policy_rows->0->'roles' IS DISTINCT FROM '["nzila_auth_org_authority_reader"]'::jsonb THEN
      RAISE EXCEPTION 'Notification provider exact private policy metadata differs';
    END IF;
    IF EXISTS(SELECT FROM pg_policy WHERE polrelid='public.notification_delivery_log'::regclass AND polname='ue_notification_provider_expected_policy') THEN
      RAISE EXCEPTION 'Unexpected notification provider comparison policy'; END IF;
    CREATE POLICY ue_notification_provider_expected_policy ON public.notification_delivery_log FOR SELECT TO nzila_auth_org_authority_reader
      USING (external_event_id=(NULLIF(current_setting('ue.notification_provider_identity'::text,true),''::text)::jsonb->>'messageId'::text));
    SELECT pg_get_expr(polqual,polrelid) INTO expected_qual FROM pg_policy
      WHERE polrelid='public.notification_delivery_log'::regclass AND polname='ue_notification_provider_expected_policy';
    DROP POLICY ue_notification_provider_expected_policy ON public.notification_delivery_log;
    IF policy_rows->0->>'using' IS DISTINCT FROM expected_qual THEN
      RAISE EXCEPTION 'Notification provider exact private scope differs'; END IF;
    
  SELECT x.*,p.proname,p.pronargs,p.prorettype,n.nspname AS function_schema INTO t
    FROM pg_trigger x JOIN pg_proc p ON p.oid=x.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE x.tgrelid=to_regclass('public.notification_delivery_log') AND x.tgname='notification_delivery_log_provider_owner';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Required base integrity trigger is absent';
  ELSE
    SELECT ARRAY(SELECT a.attname::text FROM unnest(t.tgattr::smallint[]) WITH ORDINALITY k(attnum,ord)
      JOIN pg_attribute a ON a.attrelid=t.tgrelid AND a.attnum=k.attnum ORDER BY k.ord) INTO actual_columns;
    IF t.function_schema<>'public' OR NOT(t.proname=ANY(ARRAY['notification_delivery_log_provider_owner_v2']::text[]))
      OR t.pronargs<>0 OR t.prorettype<>'trigger'::regtype OR t.tgtype<>23 OR t.tgenabled<>'O'
      OR t.tgisinternal OR t.tgconstraint<>0 OR t.tgdeferrable OR t.tginitdeferred OR t.tgqual IS NOT NULL
      OR actual_columns IS DISTINCT FROM ARRAY['external_event_id','organization_id']::text[]
      OR octet_length(t.tgargs)<>0 OR t.tgoldtable IS NOT NULL OR t.tgnewtable IS NOT NULL THEN
      RAISE EXCEPTION 'Base integrity exact trigger preimage differs: notification_delivery_log.notification_delivery_log_provider_owner';
    END IF;
  END IF;
  
  END $notification_provider_upgrade$;
