/** Declared identity transport; real request SQL/RLS/guards. No canonical authority qualification. */
import assert from 'node:assert/strict'
import {CASE_DOMAIN_ROW_CURRENT_BODY} from '@/db/auth/case-primary-domain-guards'
import {CASE_AUTHORITY_READER_ROLE} from '@/db/auth/case-authority-reader-schema'
import {EXTERNAL_PACKET_AUTH_BRIDGE_FUNCTIONS} from '@/db/auth/external-packet-authority'
import {PGlite} from '@electric-sql/pglite'
import {compileExternalRecipientCodeSql} from '../external-recipient-code-program'
type PacketAuditFixtureDb={exec(text:string):Promise<unknown>;query<T>(text:string,params?:unknown[]):Promise<{rows:T[]}>}
/** Source-owned helper/current-row/owner ACL/RLS closure only. Callers retain their explicitly declared identity ports. */
export async function installCurrentPacketAuditFixture(db:PacketAuditFixtureDb){
 const owner=CASE_AUTHORITY_READER_ROLE
 assert((await db.query<{exists:boolean}>("SELECT to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NOT NULL AS exists")).rows[0].exists,
  'DECLARED_CANONICAL_OR_CONTROLLED_IDENTITY_PORT_REQUIRED')
 const current=(await db.query<{exists:boolean}>("SELECT to_regprocedure('public.ue_case_domain_row_current(xid)') IS NOT NULL AS exists")).rows[0].exists
 if(!current)await db.exec(`CREATE FUNCTION public.ue_case_domain_row_current(row_xmin xid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $current$${CASE_DOMAIN_ROW_CURRENT_BODY}$current$;
  ALTER FUNCTION public.ue_case_domain_row_current(xid) OWNER TO ${owner};
  REVOKE ALL ON FUNCTION public.ue_case_domain_row_current(xid) FROM PUBLIC,union_eyes_runtime,union_eyes_system;`)
 const real=(await db.query<{body:string;owner:string;prosecdef:boolean;provolatile:string;proconfig:string[]}>(`SELECT p.prosrc AS body,r.rolname AS owner,p.prosecdef,p.provolatile,p.proconfig
  FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE p.oid='public.ue_case_domain_row_current(xid)'::regprocedure`)).rows[0]
 assert.equal(real.body.trim(),CASE_DOMAIN_ROW_CURRENT_BODY.trim());assert.equal(real.owner,owner)
 assert.equal(real.prosecdef,true);assert.equal(real.provolatile,'v');assert.deepEqual(real.proconfig,['search_path=pg_catalog'])
 await db.exec(`GRANT USAGE ON SCHEMA public,user_management TO ${owner};
  GRANT EXECUTE ON FUNCTION user_management.auth_business_org_authorized(uuid,text[]) TO ${owner};
  GRANT SELECT(id,organization_id,user_id,resource_type,action,xmin) ON public.audit_logs TO ${owner};`)
 const policy=(await db.query<{exists:boolean}>("SELECT EXISTS(SELECT FROM pg_policy WHERE polrelid='public.audit_logs'::regclass AND polname='ue_case_domain_reader') AS exists")).rows[0].exists
 if(!policy)await db.exec(`CREATE POLICY ue_case_domain_reader ON public.audit_logs FOR SELECT TO ${owner}
  USING(organization_id::text=NULLIF(current_setting('ue.case_domain_org',true),'') AND user_id=NULLIF(current_setting('app.current_user_id',true),''));`)
 const fn=EXTERNAL_PACKET_AUTH_BRIDGE_FUNCTIONS.find(value=>value.name==='ue_external_packet_current_audit_row_v1')
 assert(fn);assert.equal(fn.owner,owner);assert.equal(fn.securityDefiner,true);assert.equal(fn.volatility,'v')
 assert.deepEqual(fn.searchPath,['pg_catalog']);assert.deepEqual(fn.callers,['ue_external_packet_reader'])
 const types=fn.args.split(',').map(value=>value.trim().split(/\s+/).slice(1).join(' ')).join(',')
 await db.exec(`CREATE FUNCTION ${fn.schema}.${fn.name}(${fn.args}) RETURNS ${fn.returns}
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $actual$${fn.body}$actual$;
  ALTER FUNCTION ${fn.schema}.${fn.name}(${types}) OWNER TO ${fn.owner};
  REVOKE ALL ON FUNCTION ${fn.schema}.${fn.name}(${types}) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
  GRANT EXECUTE ON FUNCTION ${fn.schema}.${fn.name}(${types}) TO ${fn.callers.join(',')};`)
}
export async function recipientCodeFixture(){
 const db=new PGlite();await db.exec(`CREATE ROLE nzila_auth_org_authority_reader NOLOGIN NOINHERIT;
  CREATE ROLE ue_external_packet_reader NOLOGIN NOINHERIT;
  CREATE ROLE union_eyes_runtime NOLOGIN NOINHERIT;CREATE ROLE union_eyes_system NOLOGIN NOINHERIT;
  CREATE TABLE public.ue_authority_requests(id uuid PRIMARY KEY,organization_id uuid NOT NULL,idempotency_key text NOT NULL,
   operation text NOT NULL,request_hash text NOT NULL,actor text NOT NULL,result jsonb NOT NULL,created_at timestamptz NOT NULL,
   UNIQUE(organization_id,idempotency_key));
  -- UUID identity is the controlled audit-writer port; no physical/full canonical auth qualification is asserted.
  CREATE TABLE public.audit_logs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid,user_id text,resource_type text,resource_id text,action text,details jsonb);
  ALTER TABLE public.ue_authority_requests ENABLE ROW LEVEL SECURITY;ALTER TABLE public.ue_authority_requests FORCE ROW LEVEL SECURITY;
  GRANT USAGE ON SCHEMA public TO ue_external_packet_reader,union_eyes_runtime;
  GRANT SELECT,INSERT ON public.ue_authority_requests TO ue_external_packet_reader;
  GRANT SELECT(id,organization_id,user_id,resource_type,resource_id,action,details) ON public.audit_logs TO ue_external_packet_reader;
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
  GRANT EXECUTE ON FUNCTION public.ue_external_packet_verified_self_v1() TO ue_external_packet_reader;
  CREATE SCHEMA user_management;
  -- Same explicit verified-identity port as above, never an unconditional authentication result.
  CREATE FUNCTION user_management.auth_business_org_authorized(row_org uuid,required_roles text[]) RETURNS boolean LANGUAGE sql AS
   $$SELECT required_roles IS NULL AND row_org::text=NULLIF(current_setting('app.current_org_id',true),'')
    AND public.ue_external_packet_verified_self_v1()$$;
  GRANT EXECUTE ON FUNCTION public.ue_external_packet_verified_self_v1() TO nzila_auth_org_authority_reader;
  ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;ALTER TABLE public.audit_logs FORCE ROW LEVEL SECURITY;
  CREATE POLICY fixture_audit_writer ON public.audit_logs FOR INSERT TO union_eyes_runtime
   WITH CHECK(organization_id::text=NULLIF(current_setting('app.current_org_id',true),'') AND user_id=NULLIF(current_setting('app.current_user_id',true),''));`)
 await installCurrentPacketAuditFixture(db)
 await db.exec(compileExternalRecipientCodeSql());return db
}
