/** Full source SQL with canonical auth/forced-RLS component fixture; not native PostgreSQL acceptance. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterAll,beforeAll,describe,expect,it } from 'vitest'
import { healthSafetyIncidentFixture } from '../__tests__/health-safety-incident-testkit'
import { HS_CASE_AUTHORIZED_BODY,HS_CASE_SOURCE_DIGEST,HS_TYPED_ORIGIN_GATE,compileHealthSafetyIncidentAuthoritySql,HS_AUTHORITY_CATALOG_QUERY,healthSafetyIncidentAuthorityViolations,healthSafetyIncidentObjectViolations } from './health-safety-incident-authority'
import { CASE_DOMAIN_AUTHORIZED_BODY } from './case-primary-domain-guards'
import { createHash } from 'node:crypto'
import { decide } from '@/lib/authority/kernel'
import { loadAuthorityFacts } from '@/lib/authority/store/facts'
import { canonicalMembershipSource } from '@/lib/authority/store/identity'
import { loadCase } from '@/lib/authority/store/resources'
import type { AuthorityRequest } from '@/lib/authority/ontology'
import {drizzle} from 'drizzle-orm/pglite'
import type {PGlite} from '@electric-sql/pglite'
import type {RLSTx} from '@/lib/db/with-rls-context'
import {appendCanonicalAuditLog} from '@/lib/audit/canonical-audit-chain'
import {immutableHealthSafetyCoreReference} from './health-safety-workflow-programme'
let f:Awaited<ReturnType<typeof healthSafetyIncidentFixture>>,historical:string
beforeAll(async()=>{const fixture=await healthSafetyIncidentFixture();f=fixture;historical=fixture.historical},60000)
afterAll(async()=>{await f?.db.close()})
async function insert(tx:typeof f.db,id:string,anonymous=false){
 const number=(await tx.query<{number:string}>('SELECT public.ue_hs_next_incident_number($1) AS number',[f.org])).rows[0].number
 await tx.query(`INSERT INTO public.workplace_incidents(id,organization_id,incident_number,incident_type,severity,incident_date,reported_date,location_description,description,created_by,is_anonymous,status)
  VALUES($1,$2,$3,'injury','minor',now(),now(),'PRIVATE-LOCATION','PRIVATE-MEDICAL-NARRATIVE',$4,$5,'reported')`,[id,f.org,number,anonymous?'anonymous':f.actor,anonymous])
 return number
}
const audit=async(tx:typeof f.db,id:string,anonymous=false,action='health_safety.incident.submitted')=>{
 const db=drizzle(tx as unknown as PGlite),adapter=new Proxy(db,{get(target,key){if(key==='execute')return async(statement:Parameters<typeof db.execute>[0])=>(await target.execute(statement)).rows;const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value}}) as unknown as RLSTx
 const bound=(await tx.query('SELECT claim_id,grievance_id FROM ue_health_safety_incident_bindings WHERE incident_id=$1',[id])).rows[0]
 return appendCanonicalAuditLog(adapter,{organizationId:f.org,userId:anonymous?null:f.actor,action,resourceType:'workplace_incidents',resourceId:id,details:{reportingMode:anonymous?'anonymous':'attributed',caseBound:Boolean(bound),...(bound?{caseKind:bound.claim_id?'claim':'grievance',caseId:bound.claim_id??bound.grievance_id}:{})}})
}
async function bound(){
 const id=randomUUID();await f.tenant(f.actor,async tx=>{
  await insert(tx,id)
  await tx.query('INSERT INTO public.ue_health_safety_incident_bindings(incident_id,organization_id,claim_id,bound_by) VALUES($1,$2,$3,$4)',[id,f.org,f.caseId,f.actor])
  await audit(tx,id)
 });return id
}
describe('health and safety restricted-case storage boundary',()=>{
 it('admits exact function/object metadata, refuses incomplete full policy admission and detects medical grants/header/trigger drift',async()=>{
  const inspect=async()=>healthSafetyIncidentObjectViolations((await f.db.query(HS_AUTHORITY_CATALOG_QUERY)).rows,f.ownerTopology,f.effectiveAuthorityProgrammes)
  expect(await inspect()).toEqual([])
  const standaloneRows=(await f.db.query(HS_AUTHORITY_CATALOG_QUERY)).rows
  expect(await healthSafetyIncidentObjectViolations(standaloneRows,f.ownerTopology)).toContain('audit_logs: exact H&S owner/RLS/private metadata grants differ')
  expect(await healthSafetyIncidentObjectViolations(standaloneRows,f.ownerTopology,[])).toContain('audit_logs: effective source omits required H&S purpose columns')
  expect(await healthSafetyIncidentAuthorityViolations((await f.db.query(HS_AUTHORITY_CATALOG_QUERY)).rows,undefined,f.ownerTopology,f.effectiveAuthorityProgrammes)).toContain('Complete independently source-bound H&S policy context required')
  for(const mutation of [
   'GRANT SELECT ON ue_health_safety_incident_bindings TO union_eyes_system',
   'GRANT UPDATE ON ue_health_safety_incident_bindings TO union_eyes_runtime',
   'GRANT nzila_auth_org_authority_reader TO union_eyes_runtime',
   'ALTER FUNCTION public.ue_case_domain_row_current(xid) SECURITY INVOKER',
   'ALTER FUNCTION user_management.auth_business_org_authorized(uuid,text[]) SECURITY INVOKER',
   'GRANT SELECT(description) ON public.workplace_incidents TO nzila_auth_org_authority_reader',
   'GRANT SELECT(audit_id) ON public.audit_logs TO nzila_auth_org_authority_reader',
   'GRANT SELECT ON public.workplace_incidents TO nzila_auth_org_authority_reader',
   'GRANT EXECUTE ON FUNCTION public.ue_hs_next_incident_number(uuid) TO PUBLIC',
   'ALTER FUNCTION public.ue_hs_next_incident_number(uuid) SECURITY INVOKER',
   `CREATE FUNCTION public.ue_hs_next_incident_number(text DEFAULT 'unexpected') RETURNS text LANGUAGE sql AS $$ SELECT 'unsafe'::text $$`,
   'ALTER FUNCTION public.ue_hs_incident_authorized(uuid,uuid,text) COST 1',
   'ALTER FUNCTION public.ue_hs_case_authorized(uuid,uuid,text,text) PARALLEL SAFE',
   'ALTER TABLE public.workplace_incidents DISABLE TRIGGER ue_hs_incident_guard',
   'ALTER TABLE public.workplace_incidents NO FORCE ROW LEVEL SECURITY',
  ]){
   await f.db.exec('BEGIN');try{await f.db.exec(mutation);expect(await inspect(),mutation).not.toEqual([])}finally{await f.db.exec('ROLLBACK')}
  }
 })
 it('derives the complete source predicate by exact action and typed-origin boundary transformations',async()=>{
  expect(HS_CASE_SOURCE_DIGEST).toBe(createHash('sha256').update(CASE_DOMAIN_AUTHORIZED_BODY).digest('hex'))
  expect(HS_CASE_AUTHORIZED_BODY.replace("(requested_kind NOT IN ('claim','grievance') OR requested_kind IS NULL OR requested_action NOT IN ('case:read_third_party_restricted','case:write_notes','case:transition'))","requested_action NOT IN ('case:transition','case:close','case:disclose_to_member','case:comment','case:write_notes','case:assign')")
   .replace(HS_TYPED_ORIGIN_GATE,'')).toBe(CASE_DOMAIN_AUTHORIZED_BODY)
  const declaration=readFileSync(resolve(__dirname,'../migrations-platform/0111_health_safety_case_boundary.sql'),'utf8')
  expect(declaration).not.toContain('CREATE FUNCTION')
  const migration=readFileSync(resolve(__dirname,'../migrations-cache/0081_health_safety_case_boundary_rls.sql'),'utf8')
  const reference=await immutableHealthSafetyCoreReference()
  expect(migration.split('-- BEGIN HEALTH_SAFETY_CASE_AUTHORITY_PROGRAM\n')[1].split('\n-- END HEALTH_SAFETY_CASE_AUTHORITY_PROGRAM')[0].trim()).toBe(reference.programme)
  expect(reference.programme).not.toBe(compileHealthSafetyIncidentAuthoritySql().trim())
 })
 it('preserves genuine database-owner implicit CREATE and complete schema ACL while the private reader retains no CREATE',async()=>{
  const canonical=await healthSafetyIncidentFixture({databaseOwner:'ue_v2_owner'})
  try{
   expect(canonical.ownerTopology.databaseOwner).toBe('ue_v2_owner')
   expect(canonical.ownerTopology.ownerPublicCreate).toBe(true)
   const rows=(await canonical.db.query(HS_AUTHORITY_CATALOG_QUERY)).rows
   expect(rows[0].owner_topology).toEqual(canonical.ownerTopology)
   expect(rows[0].reader_public_create).toBe(false)
   expect(await healthSafetyIncidentObjectViolations(rows,canonical.ownerTopology,canonical.effectiveAuthorityProgrammes)).toEqual([])
  }finally{await canonical.db.close()}
 },60000)
 it('retains historical raw-linked records while all runtime reads/counts/search and relinking fail closed',async()=>{
  expect((await f.tenant(f.actor,tx=>tx.query('SELECT id,description FROM workplace_incidents'))).rows).toEqual([])
  expect((await f.tenant(f.actor,tx=>tx.query("SELECT count(*)::int AS n FROM workplace_incidents WHERE description LIKE '%MEDICAL%'"))).rows).toEqual([{n:0}])
  await expect(f.tenant(f.actor,tx=>tx.query('INSERT INTO ue_health_safety_incident_bindings(incident_id,organization_id,claim_id,bound_by) VALUES($1,$2,$3,$4)',[historical,f.org,f.caseId,f.actor]))).rejects.toThrow('NEW_ATTRIBUTED_HS_INTAKE_REQUIRED')
  expect((await f.db.query('SELECT id,claim_id,description FROM workplace_incidents WHERE id=$1',[historical])).rows).toEqual([{id:historical,claim_id:f.caseId,description:'PRIVATE-HISTORICAL-MEDICAL-NARRATIVE'}])
 })
 it('allocates after old hidden numbers and commits new attributed binding and audit with actual restricted reads',async()=>{
  const id=randomUUID();let number=''
  await f.tenant(f.actor,async tx=>{
   number=await insert(tx,id)
   expect((await tx.query('SELECT id FROM workplace_incidents WHERE id=$1',[id])).rows).toHaveLength(0)
   await tx.query('INSERT INTO ue_health_safety_incident_bindings(incident_id,organization_id,claim_id,bound_by) VALUES($1,$2,$3,$4)',[id,f.org,f.caseId,f.actor])
   await audit(tx,id)
   expect((await tx.query('SELECT id,description FROM workplace_incidents WHERE id=$1',[id])).rows).toEqual([{id,description:'PRIVATE-MEDICAL-NARRATIVE'}])
  })
  expect(number).toMatch(/-0100$/)
  expect((await f.tenant('unrelated',tx=>tx.query('SELECT id FROM workplace_incidents WHERE id=$1',[id]))).rows).toHaveLength(0)
  expect((await f.tenant(f.member,tx=>tx.query('SELECT id FROM workplace_incidents WHERE id=$1',[id]))).rows).toHaveLength(0)
 })
 it('refuses a foreign grievance sharing the authorized local claim UUID and unknown typed origins',async()=>{
  const foreign=randomUUID();await f.db.query('INSERT INTO public.organizations VALUES($1)',[foreign])
  await f.seed(()=>f.db.query('INSERT INTO public.grievances(id,organization_id,represented_member_user_id) VALUES($1,$2,$3)',[f.caseId,foreign,f.member]))
  for(const kind of ['grievance','unknown',null])expect((await f.tenant(f.actor,tx=>tx.query<{allowed:boolean}>("SELECT public.ue_hs_case_authorized($1,$2,'case:read_third_party_restricted',$3) AS allowed",[f.org,f.caseId,kind]))).rows).toEqual([{allowed:false}])
  const id=randomUUID();await expect(f.tenant(f.actor,async tx=>{await insert(tx,id);await tx.query('INSERT INTO ue_health_safety_incident_bindings(incident_id,organization_id,grievance_id,bound_by) VALUES($1,$2,$3,$4)',[id,f.org,f.caseId,f.actor]);await audit(tx,id)})).rejects.toThrow('RESTRICTED_CASE_HANDLING_REQUIRED')
  expect((await f.db.query('SELECT id FROM workplace_incidents WHERE id=$1',[id])).rows).toEqual([])
 })
 it('rolls missing audits back and preserves anonymous unbound intake without a hidden actor or case binding',async()=>{
  const missing=randomUUID();await expect(f.tenant(f.actor,tx=>insert(tx,missing))).rejects.toThrow('HS_ATOMIC_AUDIT_REQUIRED')
  expect((await f.db.query('SELECT id FROM workplace_incidents WHERE id=$1',[missing])).rows).toHaveLength(0)
  const id=randomUUID();await f.tenant(f.actor,async tx=>{await insert(tx,id,true);await audit(tx,id,true)})
  expect((await f.db.query('SELECT created_by,updated_by,is_anonymous FROM workplace_incidents WHERE id=$1',[id])).rows).toEqual([{created_by:'anonymous',updated_by:null,is_anonymous:true}])
  expect((await f.db.query('SELECT user_id,details FROM audit_logs WHERE resource_id=$1',[id])).rows).toEqual([{user_id:null,details:{reportingMode:'anonymous',caseBound:false}}])
  await expect(f.tenant(f.actor,tx=>tx.query('INSERT INTO ue_health_safety_incident_bindings(incident_id,organization_id,claim_id,bound_by) VALUES($1,$2,$3,$4)',[id,f.org,f.caseId,f.actor]))).rejects.toThrow('NEW_ATTRIBUTED_HS_INTAKE_REQUIRED')
 })
 it('requires successful actual hash-chained receipts and keeps incident receipts immutable under privileged DML',async()=>{
  for(const details of [{reportingMode:'attributed',caseBound:false,outcome:'failure'},{reportingMode:'attributed',caseBound:false}]){
   const id=randomUUID()
   await expect(f.tenant(f.actor,async tx=>{
    await insert(tx,id)
    await tx.query(`INSERT INTO audit_logs(id,audit_id,created_at,updated_at,organization_id,user_id,action,resource_type,resource_id,details,content_hash)
     VALUES(gen_random_uuid(),gen_random_uuid(),clock_timestamp(),clock_timestamp(),$1,$2,'health_safety.incident.submitted','workplace_incidents',$3,$4,$5)`,[f.org,f.actor,id,details,details.outcome?'controlled-failure-not-success':null])
   })).rejects.toThrow('HS_ATOMIC_AUDIT_REQUIRED')
   expect((await f.db.query('SELECT id FROM workplace_incidents WHERE id=$1',[id])).rows).toEqual([])
   expect((await f.db.query('SELECT id FROM audit_logs WHERE resource_id=$1',[id])).rows).toEqual([])
  }
  const id=await bound()
  await expect(f.db.query("UPDATE audit_logs SET resource_type='other',details='{}' WHERE resource_id=$1",[id])).rejects.toThrow('HS_INCIDENT_AUDIT_IMMUTABLE')
  await expect(f.db.query('DELETE FROM audit_logs WHERE resource_id=$1',[id])).rejects.toThrow('HS_INCIDENT_AUDIT_IMMUTABLE')
  expect((await f.db.query('SELECT content_hash IS NOT NULL AS chained FROM audit_logs WHERE resource_id=$1',[id])).rows).toEqual([{chained:true}])
 })
 it('enforces restricted handling and transition on raw corrections/close/archive, immutable provenance and no hard delete',async()=>{
  const id=await bound()
  expect((await f.tenant('unrelated',tx=>tx.query("UPDATE workplace_incidents SET description='unauthorized' WHERE id=$1 RETURNING id",[id]))).rows).toEqual([])
  await expect(f.tenant(f.actor,tx=>tx.query("UPDATE workplace_incidents SET description='without audit' WHERE id=$1",[id]))).rejects.toThrow('HS_ATOMIC_AUDIT_REQUIRED')
  await expect(f.tenant(f.actor,tx=>tx.query('UPDATE workplace_incidents SET claim_id=$2 WHERE id=$1',[id,f.caseId]))).rejects.toThrow('HS_IDENTITY_AND_PROVENANCE_IMMUTABLE')
  await f.tenant(f.actor,async tx=>{await tx.query("UPDATE workplace_incidents SET description='Authorized correction' WHERE id=$1",[id]);await audit(tx,id,false,'health_safety.incident.corrected')})
  await f.tenant(f.actor,async tx=>{await tx.query("UPDATE workplace_incidents SET status='closed' WHERE id=$1",[id]);await audit(tx,id,false,'health_safety.incident.closed')})
  await f.tenant(f.actor,async tx=>{await tx.query("UPDATE workplace_incidents SET status='archived' WHERE id=$1",[id]);await audit(tx,id,false,'health_safety.incident.archived')})
  expect((await f.db.query('SELECT status,closed_date IS NOT NULL AS closed FROM workplace_incidents WHERE id=$1',[id])).rows).toEqual([{status:'archived',closed:true}])
  expect((await f.tenant(f.actor,tx=>tx.query('DELETE FROM workplace_incidents WHERE id=$1 RETURNING id',[id]))).rows).toEqual([])
  await expect(f.db.query('DELETE FROM workplace_incidents WHERE id=$1',[id])).rejects.toThrow('HS_REPORT_RETAINED')
 })
 it('retains sensitive record and binding restrictions beside deliberately broad generic permissive policies',async()=>{
  const id=await bound()
  await f.db.exec(`CREATE POLICY ue_v2_unreviewed_select ON workplace_incidents FOR SELECT TO union_eyes_runtime USING(true);
   CREATE POLICY ue_v2_unreviewed_select ON ue_health_safety_incident_bindings FOR SELECT TO union_eyes_runtime USING(true);
   CREATE POLICY ue_v2_unreviewed_insert ON ue_health_safety_incident_bindings FOR INSERT TO union_eyes_runtime WITH CHECK(true)`)
  try{
   for(const user of ['unrelated',f.member]){
    expect((await f.tenant(user,tx=>tx.query('SELECT id FROM workplace_incidents WHERE id=$1',[id]))).rows).toEqual([])
    expect((await f.tenant(user,tx=>tx.query('SELECT incident_id,bound_by FROM ue_health_safety_incident_bindings WHERE incident_id=$1',[id]))).rows).toEqual([])
   }
   expect((await f.tenant(f.actor,tx=>tx.query('SELECT incident_id FROM ue_health_safety_incident_bindings WHERE incident_id=$1',[id]))).rows).toEqual([{incident_id:id}])
   await expect(f.tenant(f.actor,tx=>tx.query('INSERT INTO ue_health_safety_incident_bindings(incident_id,organization_id,claim_id,bound_by) VALUES($1,$2,$3,$4)',[historical,f.org,f.caseId,f.actor]))).rejects.toThrow('NEW_ATTRIBUTED_HS_INTAKE_REQUIRED')
   expect(await healthSafetyIncidentAuthorityViolations((await f.db.query(HS_AUTHORITY_CATALOG_QUERY)).rows,undefined,f.ownerTopology,f.effectiveAuthorityProgrammes)).toContain('Complete independently source-bound H&S policy context required')
  }finally{await f.db.exec('DROP POLICY ue_v2_unreviewed_select ON workplace_incidents;DROP POLICY ue_v2_unreviewed_select ON ue_health_safety_incident_bindings;DROP POLICY ue_v2_unreviewed_insert ON ue_health_safety_incident_bindings')}
 })
 it('matches current kernel decisions for primary, explicit collaborators, bounded supervisors, privilege, recusal and adversity',async()=>{
  const compare=async(user:string,caseId=f.caseId,kind:'claim'|'grievance'='claim')=>{
   const now=new Date(),req:AuthorityRequest={principalUserId:user,organizationId:f.org,resource:{type:'case',id:caseId,organizationId:f.org},action:'case:read_third_party_restricted'}
   const facts=await loadAuthorityFacts(f.db,canonicalMembershipSource,{principalUserId:user,organizationId:f.org,resource:req.resource,authenticated:true,now}),loaded=await loadCase(f.db,req,now)
   if(!loaded)throw new Error('Actual fixture case absent')
   const expected=decide(req,{...facts,relationships:[...facts.relationships,...(loaded.relationships??[])]},loaded.resource,now).effect==='allow'
   const actual=(await f.tenant(user,tx=>tx.query<{allowed:boolean}>("SELECT public.ue_hs_case_authorized($1,$2,'case:read_third_party_restricted',$3) AS allowed",[f.org,caseId,kind]))).rows[0].allowed
   expect(actual,user).toBe(expected)
   return actual
  }
  for(const user of [f.actor,'unrelated',f.member])await compare(user)
  const rule=(await f.db.query<{id:string}>("SELECT id FROM ue_authority_issuance_rules WHERE domain='case_assignment' LIMIT 1")).rows[0].id
  const collaborator=randomUUID(),mandate=randomUUID(),grievance=randomUUID(),privileged=randomUUID()
  await f.seed(async()=>{
   await f.db.query(`INSERT INTO ue_authority_resource_relationships(id,organization_id,principal_user_id,resource_type,resource_id,relation,origin,granted_by,issuance_rule_id,permissions,effective_at)
    VALUES($1,$2,'collaborator','case',$3,'collaborator','explicit','assigner',$4,ARRAY['read_third_party_restricted'],now()-interval '1 hour')`,[collaborator,f.org,f.caseId,rule])
   await f.db.query(`INSERT INTO ue_authority_mandates(id,organization_id,principal_user_id,kind,powers,scope,source_instrument,granted_by,effective_at,expires_at)
    VALUES($1,$2,'supervisor','supervisory',ARRAY['read_third_party_restricted'],$3,'Synthetic bounded component instrument','assigner',now()-interval '1 hour',now()+interval '1 day')`,[mandate,f.org,{resourceIds:[f.caseId]}])
   await f.db.query('INSERT INTO grievances(id,organization_id,represented_member_user_id,has_legal_implications,is_confidential) VALUES($1,$2,$3,true,true)',[grievance,f.org,f.member])
   await f.db.query(`INSERT INTO ue_authority_resource_relationships(id,organization_id,principal_user_id,resource_type,resource_id,relation,origin,granted_by,issuance_rule_id,effective_at)
    VALUES($1,$2,$3,'case',$4,'assignee','explicit','assigner',$5,now()-interval '1 hour')`,[privileged,f.org,f.actor,grievance,rule])
  })
  expect(await compare('collaborator')).toBe(true)
  expect(await compare('supervisor')).toBe(true)
  expect(await compare(f.actor,grievance,'grievance')).toBe(false)
  await f.seed(()=>f.db.query('UPDATE ue_authority_resource_relationships SET privileged_access=true WHERE id=$1',[privileged]))
  expect(await compare(f.actor,grievance,'grievance')).toBe(true)
  await f.seed(()=>f.db.query('UPDATE ue_authority_mandates SET scope=$2 WHERE id=$1',[mandate,{resourceIds:[randomUUID()]}]))
  expect(await compare('supervisor')).toBe(false)
  await f.seed(()=>f.db.query("UPDATE ue_authority_resource_relationships SET status='revoked',revoked_at=now(),revoked_by='assigner' WHERE id=$1",[collaborator]))
  expect(await compare('collaborator')).toBe(false)
  const recusal=randomUUID();await f.seed(()=>f.db.query("INSERT INTO ue_authority_recusals(id,organization_id,principal_user_id,resource_type,resource_id,reason) VALUES($1,$2,$3,'case',$4,'Synthetic component recusal')",[recusal,f.org,f.actor,f.caseId]))
  expect(await compare(f.actor)).toBe(false)
  expect((await f.tenant(f.actor,tx=>tx.query('SELECT id FROM workplace_incidents'))).rows).toEqual([])
  await f.seed(async()=>{
   await f.db.query("UPDATE ue_authority_recusals SET lifted_at=now(),lifted_by='assigner' WHERE id=$1",[recusal])
   await f.db.query('INSERT INTO case_authority_scopes(id,organization_id,case_id,claim_id) VALUES($1,$2,$3,$3)',[randomUUID(),f.org,f.caseId])
   await f.db.query(`INSERT INTO case_respondents(organization_id,scope_id,respondent_user_id,recorded_by,recorded_at)
    VALUES($1,(SELECT id FROM case_authority_scopes WHERE organization_id=$1 AND case_id=$2),$3,'assigner',now()-interval '1 hour')`,[f.org,f.caseId,f.actor])
  })
  expect(await compare(f.actor)).toBe(false)
 })
})
