/** Declared identity transport; real request SQL/RLS/guards. No canonical authority qualification. */
import {PGlite} from '@electric-sql/pglite'
import {compileExternalRecipientCodeSql} from '../external-recipient-code-program'
export async function recipientCodeFixture(){
 const db=new PGlite();await db.exec(`CREATE ROLE nzila_auth_org_authority_reader NOLOGIN NOINHERIT;
  CREATE ROLE ue_external_packet_reader NOLOGIN NOINHERIT;
  CREATE ROLE union_eyes_runtime NOLOGIN NOINHERIT;CREATE ROLE union_eyes_system NOLOGIN NOINHERIT;
  CREATE TABLE public.ue_authority_requests(id uuid PRIMARY KEY,organization_id uuid NOT NULL,idempotency_key text NOT NULL,
   operation text NOT NULL,request_hash text NOT NULL,actor text NOT NULL,result jsonb NOT NULL,created_at timestamptz NOT NULL,
   UNIQUE(organization_id,idempotency_key));
  CREATE TABLE public.audit_logs(organization_id uuid,user_id text,resource_type text,resource_id text,action text,details jsonb);
  ALTER TABLE public.ue_authority_requests ENABLE ROW LEVEL SECURITY;ALTER TABLE public.ue_authority_requests FORCE ROW LEVEL SECURITY;
  GRANT USAGE ON SCHEMA public TO ue_external_packet_reader,union_eyes_runtime;
  GRANT SELECT,INSERT ON public.ue_authority_requests TO ue_external_packet_reader;
  GRANT SELECT ON public.audit_logs TO ue_external_packet_reader;
  GRANT INSERT ON public.audit_logs TO union_eyes_runtime;
  CREATE FUNCTION public.ue_external_packet_verified_self_v1() RETURNS boolean LANGUAGE sql AS
   $$SELECT nullif(current_setting('app.current_user_id',true),'') IS NOT NULL
    AND nullif(current_setting('app.current_org_id',true),'') IS NOT NULL
    AND current_setting('fixture.recipient_verified',true)='yes'$$;
  CREATE FUNCTION public.ue_external_packet_current_actor_v1() RETURNS boolean LANGUAGE sql AS
   $$SELECT public.ue_external_packet_verified_self_v1()$$;
  REVOKE ALL ON FUNCTION public.ue_external_packet_current_actor_v1() FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION public.ue_external_packet_current_actor_v1() TO ue_external_packet_reader;
  REVOKE ALL ON FUNCTION public.ue_external_packet_verified_self_v1() FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION public.ue_external_packet_verified_self_v1() TO ue_external_packet_reader;`)
 await db.exec(compileExternalRecipientCodeSql());return db
}
