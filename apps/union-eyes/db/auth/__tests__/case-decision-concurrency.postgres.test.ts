/** Real PG16 component controls for the exact0120 INVOKER/deferred-audit/ordinal code.
 * Identity and case-authority ports are explicitly controlled, as in the shared fixture; this is NOT canonical-session,
 * institution-policy, served HTTP or release qualification. Requires an empty owned loopback component database. */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { O,C,B,R,S,M,X,binding,CASE_DECISION_GUARD_TEST_DDL,seedCaseDecisionGuardFixture } from './case-decision-fixtures'
const fixtureUrl=process.env.UE_CASE_DECISION_COMPONENT_URL
const connections:pg.Client[]=[]
let owner:pg.Client
async function connection(){
 const client=new pg.Client({connectionString:fixtureUrl});await client.connect();connections.push(client);return client
}
async function begin(client:pg.Client){
 await client.query('BEGIN')
 await client.query('SET LOCAL ROLE union_eyes_runtime')
 await client.query("SET LOCAL statement_timeout='10s'")
 await client.query("SELECT set_config('app.current_user_id','reviewer',true),set_config('app.current_org_id',$1,true),set_config('test.session','valid',true),set_config('test.membership','active',true),set_config('test.case','allow',true)",[O])
}
async function append(client:pg.Client,decision:'eligible'|'not_adjudicable'){
 const payload={...binding,sourceClause:'Synthetic referral',decision,matterCategory:'eligible',mandateId:M,evidenceRef:'synthetic source',note:'Explicit documentary determination.'}
 const row=(await client.query<{id:string;decision_sequence:string;recorded_at:Date}>(`INSERT INTO grievance_representation_records(organization_id,grievance_id,record_kind,payload,recorded_by) VALUES($1,$2,'adjudicability_finding',$3,'reviewer') RETURNING id::text,decision_sequence::text,recorded_at`,[O,C,payload])).rows[0]
 return {...row,payload}
}
async function audit(client:pg.Client,row:Awaited<ReturnType<typeof append>>,sequence=row.decision_sequence){
 await client.query("INSERT INTO audit_logs(organization_id,resource_type,resource_id,user_id,action,details) VALUES($1,'grievances',$2,'reviewer','grievance_representation.adjudicability_finding',$3)",[O,C,{recordId:row.id,decision:row.payload,decisionSequence:sequence}])
}
async function arbitration(client:pg.Client){
 const id=randomUUID()
 await client.query("INSERT INTO arbitrations(id,organization_id,grievance_id) VALUES($1,$2,$3)",[id,O,C])
 await client.query("INSERT INTO audit_logs(organization_id,resource_type,resource_id,user_id,action,details) VALUES($1,'arbitrations',$2,'reviewer','crud.arbitrations.create','{}')",[O,id])
}
beforeAll(async()=>{
 if(!fixtureUrl)throw Error('Owned empty PG16 case-decision component fixture URL is required; no native qualification was executed.')
 let parsed:URL
 try{parsed=new URL(fixtureUrl)}catch{throw Error('Owned loopback component fixture URL required')}
 if(!['127.0.0.1','localhost','[::1]'].includes(parsed.hostname)||!/^\/ue_case_decision_component_[a-zA-Z0-9_]+$/.test(parsed.pathname))throw Error('Refusing a database outside the explicitly owned case-decision component namespace')
 owner=await connection()
 expect(Number((await owner.query('SHOW server_version_num')).rows[0].server_version_num)).toBeGreaterThanOrEqual(160000)
 expect((await owner.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname NOT IN('pg_catalog','information_schema')")).rows[0].n).toBe(0)
 const roles=(await owner.query("SELECT rolname,rolsuper,rolbypassrls,rolcanlogin FROM pg_roles WHERE rolname IN('union_eyes_runtime','union_eyes_system') ORDER BY rolname")).rows
 expect(roles).toEqual(['union_eyes_runtime','union_eyes_system'].map(rolname=>({rolname,rolsuper:false,rolbypassrls:false,rolcanlogin:false})))
 await owner.query(CASE_DECISION_GUARD_TEST_DDL)
 const migration=readFileSync(path.resolve(__dirname,'../../migrations-platform/0120_case_disposition_adjudicability.sql'),'utf8')
 for(const statement of migration.split('--> statement-breakpoint').filter(value=>value.trim()))await owner.query(statement)
 await owner.query('GRANT USAGE ON SCHEMA public,user_management TO union_eyes_runtime')
 const tables=(await owner.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows.map(row=>String(row.tablename))
 for(const table of tables){
  if(!/^[a-z_]+$/.test(table))throw Error('Unexpected fixture relation name')
  const scope=table==='organizations'
   ?"id::text=nullif(current_setting('app.current_org_id',true),'')"
   :table==='grievance_deadlines'
    ?"EXISTS(SELECT 1 FROM public.grievances parent WHERE parent.id=grievance_deadlines.grievance_id AND parent.organization_id::text=nullif(current_setting('app.current_org_id',true),''))"
    :"organization_id::text=nullif(current_setting('app.current_org_id',true),'')"
  await owner.query(`ALTER TABLE public."${table}" ENABLE ROW LEVEL SECURITY;ALTER TABLE public."${table}" FORCE ROW LEVEL SECURITY;CREATE POLICY component_tenant_scope ON public."${table}" TO union_eyes_runtime USING(${scope}) WITH CHECK(${scope});GRANT SELECT ON public."${table}" TO union_eyes_runtime`)
 }
 await owner.query('GRANT INSERT ON grievance_representation_records,audit_logs,arbitrations TO union_eyes_runtime;GRANT UPDATE(status) ON grievances TO union_eyes_runtime')
 expect((await owner.query("SELECT has_schema_privilege('union_eyes_runtime','public','CREATE') AS create_allowed")).rows[0].create_allowed).toBe(false)
 const guards=(await owner.query("SELECT proname,prosecdef,provolatile,prorettype::regtype::text AS returns FROM pg_proc WHERE proname IN('ue_case_decision_source_guard_v1','ue_case_decision_audit_guard_v1','ue_case_decision_command_audit_guard_v1') ORDER BY proname")).rows
 expect(guards).toHaveLength(3)
 expect(guards.every(row=>row.prosecdef===false&&row.provolatile==='v'&&row.returns==='trigger')).toBe(true)
})
beforeEach(async()=>{
 await seedCaseDecisionGuardFixture({exec:text=>owner.query(text),query:(text,parameters)=>owner.query(text,parameters)})
 // Explicit synthetic procedure adopts no parent/representation requirement for this isolated ordering control.
 await owner.query("UPDATE procedural_rule_sets SET definition=jsonb_set(jsonb_set(definition,'{workflow,adjudication,parentApproval}','null'),'{workflow,adjudication,representationAuthority}','null')")
 await owner.query("INSERT INTO grievance_deadlines(id,grievance_id,status,due_date,calculation_provenance,deadline_type) VALUES($1,$2,'pending','2099-01-01',$3,'procedural:referral')",[X,C,{caseSource:{bindingId:B},ruleSet:{id:R,version:1}}])
 // A current organization with an unrelated parent still cannot see this deadline.
 // These are the fixture's explicit controlled session/authority ports, not canonical-session proof.
 const foreignOrganization=randomUUID(),foreignCase=randomUUID()
 await owner.query("INSERT INTO organizations(id,settings,province_territory,address) VALUES($1,'{}','ON','{}')",[foreignOrganization])
 await owner.query("INSERT INTO grievances(id,organization_id,status) VALUES($1,$2,'filed')",[foreignCase,foreignOrganization])
 const reader=await connection();await begin(reader)
 try{
  for(const [organization,expected]of [[O,[X]],[foreignOrganization,[]],['',[]]]as const){
   await reader.query("SELECT set_config('app.current_org_id',$1,true)",[organization])
   expect((await reader.query<{id:string}>("SELECT id::text FROM public.grievance_deadlines WHERE id=$1",[X])).rows.map(row=>row.id)).toEqual(expected)
  }
 }finally{await reader.query('ROLLBACK')}
})
afterAll(async()=>{await Promise.all(connections.map(client=>client.end()))})
describe('PG16 restricted-role decision order and audit rollback',()=>{
 it('keeps later append order even when that writer transaction started first, and refuses stale eligible referral',async()=>{
  const late=await connection(),early=await connection(),next=await connection()
  await begin(late);await delay(25);await begin(early)
  const first=await append(early,'eligible');await audit(early,first);await arbitration(early)
  let settled=false
  const waiting=append(late,'not_adjudicable').then(row=>{settled=true;return row})
  await delay(50);expect(settled).toBe(false)
  await early.query('COMMIT')
  const second=await waiting;await audit(late,second);await late.query('COMMIT')
  expect([first.decision_sequence,second.decision_sequence]).toEqual(['1','2'])
  const order=(await owner.query("SELECT array_agg(payload->>'decision' ORDER BY decision_sequence) AS decisions,(SELECT recorded_at FROM grievance_representation_records WHERE decision_sequence=2)<(SELECT recorded_at FROM grievance_representation_records WHERE decision_sequence=1) AS timestamps_inverted FROM grievance_representation_records")).rows[0]
  expect(order).toEqual({decisions:['eligible','not_adjudicable'],timestamps_inverted:true})
  expect((await owner.query('SELECT count(*)::int AS n FROM arbitrations')).rows[0].n).toBe(1)
  await begin(next);await arbitration(next)
  await expect(next.query('COMMIT')).rejects.toThrow(/ELIGIBLE_ADJUDICATION/)
  await next.query('ROLLBACK')
  expect((await owner.query('SELECT count(*)::int AS n FROM arbitrations')).rows[0].n).toBe(1)
 })
 it.each(['absent','wrong ordinal'])('rolls a real restricted-role decision back when its audit is %s',async kind=>{
  const client=await connection();await begin(client);const row=await append(client,'eligible')
  if(kind==='wrong ordinal')await audit(client,row,'999')
  await expect(client.query('COMMIT')).rejects.toThrow(/MANDATORY_ATOMIC_AUDIT_REQUIRED/)
  await client.query('ROLLBACK')
  expect((await owner.query('SELECT count(*)::int AS n FROM grievance_representation_records')).rows[0].n).toBe(0)
 })
})
