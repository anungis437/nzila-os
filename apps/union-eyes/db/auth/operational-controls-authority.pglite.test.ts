/** Source-derived constructor/catalog and permissive-policy differential proof; native and source integration remain separate. */
import { createHash,randomUUID } from 'node:crypto'
import { afterAll,beforeAll,describe,expect,it } from 'vitest'
import { operationalControlsFixture } from '../__tests__/operational-controls-testkit'
import { compileOperationalDiagnosticsSql,operationalCurrentFunctions,OPERATIONAL_PREAUTH_GUARDS,OPERATIONAL_AUTHORITY_CATALOG_QUERY,operationalControlsAuthorityViolations } from './operational-controls-authority'
import { inspectPhysicalGuards,planPhysicalGuards } from './physical-guard-catalog'
let f:Awaited<ReturnType<typeof operationalControlsFixture>>
beforeAll(async()=>{f=await operationalControlsFixture()},60000)
afterAll(async()=>{await f?.db.close()})
const insert=(actor:string,id=randomUUID(),createdBy=actor,owner=actor)=>f.tenant(actor,tx=>tx.query(`INSERT INTO ue_operational_incidents(id,organization_id,kind,summary,severity,owner_user_id,created_by,client_request_id,request_hash)
 VALUES($1,$2,'operational','Synthetic controlled source record','medium',$3,$4,$5,repeat('a',64)) RETURNING id`,[id,f.org,owner,createdBy,randomUUID()]))
describe('operational source registration companion',()=>{
 it('reproduces the prior permissive0080 OR-policy disclosure with the exact retained V6 policy bytes',async()=>{
  const legacy=await operationalControlsFixture({legacyV6Rls:true})
  try{
   const id=randomUUID();await legacy.tenant('ops-admin',tx=>tx.query(`INSERT INTO ue_operational_incidents(id,organization_id,kind,summary,severity,owner_user_id,created_by,client_request_id,request_hash)
    VALUES($1,$2,'privacy','Synthetic restricted operational report','medium','ops-admin','ops-admin',$3,repeat('a',64))`,[id,legacy.org,randomUUID()]))
   await legacy.db.exec('CREATE POLICY ue_v2_select ON ue_operational_incidents FOR SELECT TO union_eyes_runtime USING(true)')
   expect((await legacy.tenant(legacy.member,tx=>tx.query('SELECT id FROM ue_operational_incidents WHERE id=$1',[id]))).rows).toEqual([{id}])
  }finally{await legacy.db.close()}
 })
 it('derives all3functions and2preauth triggers from the actual0109 source and matches prerequisite helpers against current central source',async()=>{
  const expected=await operationalCurrentFunctions()
  expect(expected).toHaveLength(5)
  expect(expected.filter(fn=>fn.schema==='public')).toHaveLength(3)
  const execute=async(sql:string)=>(await f.db.query(sql)).rows
  expect(planPhysicalGuards(OPERATIONAL_PREAUTH_GUARDS,await inspectPhysicalGuards(OPERATIONAL_PREAUTH_GUARDS,execute)).statements).toEqual([])
  await expect(f.db.exec(compileOperationalDiagnosticsSql())).rejects.toThrow('preimage is not absent')
 })
 it('verifies exact effective body/ACL/roles/policies/attachments and rejects drift without name exceptions',async()=>{
  const inspect=async()=>operationalControlsAuthorityViolations((await f.db.query(OPERATIONAL_AUTHORITY_CATALOG_QUERY)).rows,f.additionalSourcePolicies)
  expect(await inspect()).toEqual([])
  for(const mutation of [
   'GRANT SELECT(private_payload) ON ingestion_batches TO nzila_auth_org_authority_reader',
   'GRANT SELECT ON ue_operational_incidents TO union_eyes_system',
   'GRANT EXECUTE ON FUNCTION public.ue_support_diagnostic_snapshot(uuid,uuid) TO PUBLIC',
   'ALTER FUNCTION public.ue_support_diagnostic_snapshot(uuid,uuid) SECURITY INVOKER',
   'GRANT SELECT ON alert_rules TO nzila_auth_org_authority_reader',
   'ALTER POLICY ue_operational_alert_rule_authority ON alert_rules WITH CHECK(true)',
   'ALTER POLICY ue_operational_runtime_authority ON ue_operational_incidents USING(true)',
   'CREATE TRIGGER unreviewed_attachment BEFORE UPDATE ON ue_operational_incidents FOR EACH ROW EXECUTE FUNCTION public.ue_support_grant_write_lock()',
   `CREATE FUNCTION public.ue_support_diagnostic_snapshot(text) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$`,
  ]){await f.db.exec('BEGIN');try{await f.db.exec(mutation);expect(await inspect(),mutation).not.toEqual([])}finally{await f.db.exec('ROLLBACK')}}
 })
 it('rejects nonfinite requested/approved timestamps and inverted or extended approved windows while retaining revocation',async()=>{
  const put=async(status:string,created:string,decided:string|null,expires:string|null)=>f.db.query(`INSERT INTO ue_support_access_grants(id,organization_id,grantee_user_id,requested_by,reason,duration_minutes,status,decided_by,created_at,decided_at,expires_at,purpose)
   VALUES($1,$2,'source-staff','source-requester','Synthetic existing-duration boundary',30,$3::varchar,CASE WHEN $3::varchar='requested' THEN NULL ELSE 'source-approver' END,$4::timestamptz,$5::timestamptz,$6::timestamptz,'operational_diagnostics') RETURNING id`,[randomUUID(),f.org,status,created,decided,expires])
  const created='2026-11-01T10:00:00Z',decided='2026-11-01T10:01:00Z',expires='2026-11-01T10:31:00Z'
  for(const [status,c,d,e] of [
   ['requested','infinity',null,null],['requested','-infinity',null,null],['requested',created,'infinity',null],['requested',created,null,'infinity'],
   ['approved','infinity',decided,expires],['approved',created,'-infinity',expires],['approved',created,decided,'infinity'],
   ['approved',created,'2026-11-01T09:59:00Z',expires],['approved',created,decided,decided],['approved',created,decided,'2026-11-01T10:31:01Z'],
  ] as const)await expect(put(status,c,d,e)).rejects.toThrow('finite coherent existing-duration window')
  const valid=await put('approved',created,decided,expires)
  expect(valid.rows).toHaveLength(1)
  // A retained malformed row must still be revocable: the fixture models prior stored data only.
  await f.db.exec('ALTER TABLE ue_support_access_grants DISABLE TRIGGER ue_support_grant_write_lock')
  let retained:string
  try{retained=(await put('approved',created,decided,'infinity')).rows[0].id as string}
  finally{await f.db.exec('ALTER TABLE ue_support_access_grants ENABLE TRIGGER ue_support_grant_write_lock')}
  expect((await f.db.query("UPDATE ue_support_access_grants SET status='revoked',revoked_by='source-approver',revoked_at=now() WHERE id=$1 RETURNING status",[retained!])).rows).toEqual([{status:'revoked'}])
 })
 it('permits only actor-owned controlled alert inserts even beside broad generic INSERT policies',async()=>{
  await f.db.exec('CREATE POLICY ue_unsourced_test_insert ON alert_rules FOR INSERT TO union_eyes_runtime WITH CHECK(true);CREATE POLICY ue_unsourced_test_insert ON alert_executions FOR INSERT TO union_eyes_runtime WITH CHECK(true)')
  const rule=(actor:string,creator=actor,source='operator:controlled-alert-test')=>f.tenant(actor,tx=>tx.query(`INSERT INTO alert_rules(id,created_at,updated_at,execution_count,success_count,failure_count,is_enabled,is_deleted,organization_id,name,created_by,category,trigger_type,trigger_config,severity,frequency)
   VALUES(gen_random_uuid(),now(),now(),0,0,0,true,false,$1,$2,$3,'controlled-operational-test','threshold',$4::jsonb,'high','every_occurrence') RETURNING id`,[f.org,'realtime:controlled_test:'+createHash('sha256').update(creator).digest('hex'),creator,JSON.stringify({kind:'controlled_test',source})]))
  try{
   await expect(rule(f.member)).rejects.toThrow(/row-level security/)
   await expect(rule('ops-admin',f.member)).rejects.toThrow(/row-level security/)
   await expect(rule('ops-admin','ops-admin','system:observability-alerts')).rejects.toThrow(/row-level security/)
   const id=(await rule('ops-admin')).rows[0].id
   const execution=(actor:string,dataActor=actor)=>f.tenant(actor,tx=>tx.query(`INSERT INTO alert_executions(id,created_at,updated_at,status,started_at,alert_rule_id,triggered_by,trigger_data) VALUES(gen_random_uuid(),now(),now(),'success',now(),$1,'manual',$2::jsonb)`,[id,JSON.stringify({organizationId:f.org,signal:'controlled_test',actorId:dataActor,requestId:randomUUID()})]))
   await expect(execution(f.member)).rejects.toThrow(/row-level security/)
   await expect(execution('ops-admin',f.member)).rejects.toThrow(/row-level security/)
   await expect(execution('ops-admin')).resolves.toMatchObject({affectedRows:1})
  }finally{await f.db.exec('DROP POLICY ue_unsourced_test_insert ON alert_rules;DROP POLICY ue_unsourced_test_insert ON alert_executions')}
 })
 it('keeps administrative read/write and intake provenance restrictive even beside deliberately broad generic permissive policies',async()=>{
  const [row]=(await insert('ops-admin')).rows
  await f.db.exec(`CREATE POLICY ue_v2_select ON ue_operational_incidents FOR SELECT TO union_eyes_runtime USING(true);
   CREATE POLICY ue_v2_insert ON ue_operational_incidents FOR INSERT TO union_eyes_runtime WITH CHECK(true);
   CREATE POLICY ue_v2_update ON ue_operational_incidents FOR UPDATE TO union_eyes_runtime USING(true) WITH CHECK(true);`)
  try{
   expect((await f.tenant(f.member,tx=>tx.query('SELECT id FROM ue_operational_incidents'))).rows).toEqual([])
   await expect(insert(f.member)).rejects.toThrow(/row-level security/)
   await expect(insert('ops-admin',randomUUID(),'forged-author','forged-owner')).rejects.toThrow(/row-level security/)
   expect((await f.tenant(f.member,tx=>tx.query("UPDATE ue_operational_incidents SET owner_user_id=$2,version=version+1 WHERE id=$1 RETURNING id",[row.id,f.member]))).rows).toEqual([])
   expect((await f.tenant('ops-admin',tx=>tx.query('SELECT id FROM ue_operational_incidents WHERE id=$1',[row.id]))).rows).toEqual([{id:row.id}])
   expect((await insert('ops-admin')).rows).toHaveLength(1)
   // Runtime safety does not falsely qualify these intentionally unsourced broad policies.
   expect(await operationalControlsAuthorityViolations((await f.db.query(OPERATIONAL_AUTHORITY_CATALOG_QUERY)).rows,f.additionalSourcePolicies)).toContain('Operational whole policy set requires exact central source reconciliation')
  }finally{await f.db.exec('DROP POLICY ue_v2_select ON ue_operational_incidents;DROP POLICY ue_v2_insert ON ue_operational_incidents;DROP POLICY ue_v2_update ON ue_operational_incidents')}
 })
})
