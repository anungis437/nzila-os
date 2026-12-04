/** Actual emitted column ACL/RLS controls on PGlite. Empty controlled source
 * relations model this policy port only: no real session, mandate adoption,
 * whole office proof, native LOGIN or packet journey is inferred here. */
import {PGlite} from '@electric-sql/pglite'
import {expect,it} from 'vitest'
import {externalPacketDeclaredColumns} from './external-packet-companion'
import {compileExternalPacketSourcePoliciesFromColumns,EXTERNAL_PACKET_RESPONDENT_COLUMNS} from '../../lib/representation-workflows/external-packet-source-policies'
import {ACTIVE_CASE_RESPONDENT_SQL} from '../../lib/authority/common'

const orgA='10000000-0000-4000-8000-000000000001',orgB='10000000-0000-4000-8000-000000000002'
const caseA='20000000-0000-4000-8000-000000000001',caseB='20000000-0000-4000-8000-000000000002',caseC='20000000-0000-4000-8000-000000000003'
const scopeA='30000000-0000-4000-8000-000000000001',scopeB='30000000-0000-4000-8000-000000000002',scopeC='30000000-0000-4000-8000-000000000003'
const quote=(value:string)=>'"'+value.replaceAll('"','""')+'"'
async function fixture(){
 const db=new PGlite()
 const columns=externalPacketDeclaredColumns()
 await db.exec(`CREATE ROLE ue_external_packet_reader NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS;
  CREATE ROLE union_eyes_runtime NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS;
  CREATE ROLE union_eyes_system NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS;
  GRANT USAGE ON SCHEMA public TO ue_external_packet_reader;`)
 for(const entry of columns){
  // Actual declared column names feed the unchanged full emitter. Only the
  // columns this component executes need their actual UUID/time scalar port.
  const scalar=(name:string)=>['id','organization_id','scope_id','case_id','grievance_id','revoked_proposal_id'].includes(name)?'uuid':name==='recorded_at'||name==='revoked_at'?'timestamptz':'text'
  const names=entry.table==='case_respondents'?[...entry.select,'id','recorded_by','proposal_id']:entry.select
  await db.exec(`CREATE TABLE public.${quote(entry.table)}(${names.map(name=>quote(name)+' '+scalar(name)).join(',')});
   ALTER TABLE public.${quote(entry.table)} ENABLE ROW LEVEL SECURITY;ALTER TABLE public.${quote(entry.table)} FORCE ROW LEVEL SECURITY;`)
 }
 await db.exec(`CREATE TABLE public.audit_logs(id uuid,audit_id text,created_at timestamptz,updated_at timestamptz,organization_id uuid,
  action text,resource_type text,resource_id text,user_id text,correlation_id text,details jsonb,changes jsonb,content_hash text,previous_hash text);
  ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;ALTER TABLE public.audit_logs FORCE ROW LEVEL SECURITY;`)
 await db.exec(compileExternalPacketSourcePoliciesFromColumns(columns))
 await db.query('INSERT INTO public.case_authority_scopes(id,organization_id,case_id) VALUES($1,$2,$3),($4,$2,$5),($6,$7,$8)',[scopeA,orgA,caseA,scopeB,caseB,scopeC,orgB,caseC])
 await db.query(`INSERT INTO public.case_respondents(organization_id,scope_id,respondent_user_id,recorded_at)
  VALUES($1,$2,'candidate',clock_timestamp()-interval '2 hours'),($1,$3,'other-case',clock_timestamp()-interval '2 hours'),
   ($4,$5,'foreign-org',clock_timestamp()-interval '2 hours'),($1,$5,'inconsistent-parent',clock_timestamp()-interval '2 hours')`,[orgA,scopeA,scopeB,orgB,scopeC])
 return db
}
async function frame(db:PGlite,org:string|null,caseId:string|null,role='ue_external_packet_reader'){
 await db.exec('RESET ROLE;SET ROLE '+role)
 // Controlled session inputs exercise this policy port across autocommit
 // statements. Real RPC transaction-local frames/restoration stay unchanged.
 await db.query("SELECT set_config('ue.external_packet_org',$1,false),set_config('ue.external_packet_case',$2,false)",[org??'',caseId??''])
}
it('installs exactly seven named read columns and one SELECT policy while the packet owner remains a closed NOLOGIN role',async()=>{
 const db=await fixture();try{
  const columns=(await db.query<{column_name:string}>(`SELECT column_name FROM information_schema.column_privileges
   WHERE table_schema='public' AND table_name='case_respondents' AND grantee='ue_external_packet_reader' AND privilege_type='SELECT' ORDER BY column_name`)).rows.map(row=>row.column_name)
  expect(columns).toEqual(EXTERNAL_PACKET_RESPONDENT_COLUMNS)
  expect((await db.query<{privilege_type:string}>(`SELECT privilege_type FROM information_schema.table_privileges
   WHERE table_schema='public' AND table_name='case_respondents' AND grantee='ue_external_packet_reader'`)).rows).toEqual([])
  const role=(await db.query<{rolcanlogin:boolean;rolinherit:boolean;rolsuper:boolean;rolbypassrls:boolean}>("SELECT rolcanlogin,rolinherit,rolsuper,rolbypassrls FROM pg_roles WHERE rolname='ue_external_packet_reader'")).rows[0]
  expect(role).toEqual({rolcanlogin:false,rolinherit:false,rolsuper:false,rolbypassrls:false})
  expect((await db.query("SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid WHERE r.rolname='ue_external_packet_reader'")).rows).toEqual([])
  const policy=(await db.query<{polcmd:string;roles:string[]}>(`SELECT polcmd::text,ARRAY(SELECT pg_get_userbyid(role_oid) FROM unnest(polroles) role_oid) roles
   FROM pg_policy WHERE polrelid='public.case_respondents'::regclass`)).rows
  expect(policy).toEqual([{polcmd:'r',roles:['ue_external_packet_reader']}])
 }finally{await db.close()}
})
it('restricts respondent metadata to the exact private organization and case parent and refuses missing or mismatched frames',async()=>{
 const db=await fixture();try{
  for(const [org,caseId]of [[null,null],[orgA,null],[null,caseA],[orgB,caseA],[orgA,caseC]] as const){
   await frame(db,org,caseId);expect((await db.query('SELECT respondent_user_id FROM public.case_respondents')).rows).toEqual([])
  }
  await frame(db,orgA,caseA)
  expect((await db.query<{respondent_user_id:string}>('SELECT respondent_user_id FROM public.case_respondents')).rows).toEqual([{respondent_user_id:'candidate'}])
  expect((await db.query('SELECT respondent_user_id FROM public.case_respondents WHERE scope_id=$1',[scopeB])).rows).toEqual([])
  expect((await db.query('SELECT respondent_user_id FROM public.case_respondents WHERE organization_id=$1',[orgB])).rows).toEqual([])
  for(const column of ['id','recorded_by','proposal_id'])await expect(db.query('SELECT '+quote(column)+' FROM public.case_respondents')).rejects.toMatchObject({code:'42501'})
  for(const role of ['union_eyes_runtime','union_eyes_system']){
   await frame(db,orgA,caseA,role)
   await expect(db.query('SELECT respondent_user_id FROM public.case_respondents')).rejects.toMatchObject({code:'42501'})
  }
 }finally{await db.close()}
})
it('preserves the actual shared adverse-party revocation predicate and grants no mutation authority',async()=>{
 const db=await fixture();try{
  const blocked=async()=>{
   await frame(db,orgA,caseA)
   return(await db.query<{blocked:boolean}>(`SELECT EXISTS(SELECT FROM public.case_respondents respondent
    JOIN public.case_authority_scopes scoped ON scoped.id=respondent.scope_id AND scoped.organization_id=respondent.organization_id
    WHERE respondent.organization_id=$1 AND scoped.case_id=$2 AND respondent.respondent_user_id='candidate'
     AND ${ACTIVE_CASE_RESPONDENT_SQL}) blocked`,[orgA,caseA])).rows[0].blocked
  }
  expect(await blocked()).toBe(true)
  for(const sql of ["UPDATE public.case_respondents SET revoked_at=clock_timestamp()","DELETE FROM public.case_respondents","INSERT INTO public.case_respondents(respondent_user_id) VALUES('unapproved')"])
   await expect(db.query(sql)).rejects.toMatchObject({code:'42501'})
  const proposal='40000000-0000-4000-8000-000000000001'
  for(const [at,by]of [["clock_timestamp()+interval '1 hour'",'reviewer'],["clock_timestamp()-interval '3 hours'",'reviewer'],["clock_timestamp()-interval '1 hour'",' ']]){
   await db.exec('RESET ROLE')
   await db.query(`UPDATE public.case_respondents SET revoked_at=${at},revoked_by=$1,revoked_proposal_id=$2 WHERE organization_id=$3 AND scope_id=$4`,[by,proposal,orgA,scopeA])
   expect(await blocked()).toBe(true)
  }
  await db.exec('RESET ROLE')
  await db.query("UPDATE public.case_respondents SET revoked_at=clock_timestamp()-interval '1 hour',revoked_by='reviewer',revoked_proposal_id=$1 WHERE organization_id=$2 AND scope_id=$3",[proposal,orgA,scopeA])
  expect(await blocked()).toBe(false)
 }finally{await db.close()}
})
