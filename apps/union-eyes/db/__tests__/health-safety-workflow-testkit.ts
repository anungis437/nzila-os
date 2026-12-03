/** Component SQL only: real source declarations, canonical auth and actual audit; no native acceptance. */
import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {healthSafetyProductFixture} from './health-safety-product-testkit'
import {compileSecurity} from '../../scripts/bootstrap-v2/security'
import type {V2Plan} from '../../scripts/bootstrap-v2/source'
import {compileHealthSafetyWorkflowInstallationSql} from '../auth/health-safety-workflow-authority'
import {INSTALLER_OWNER_CONTEXT_QUERY} from '../auth/installer-owner-context'
import assert from 'node:assert/strict'
/** Actual source declarations plus explicit component-only storage activation, shared by fresh/forward constructor probes. */
export async function declareHealthSafetyWorkflowStores(f:Pick<Awaited<ReturnType<typeof healthSafetyProductFixture>>,'db'|'org'>){
  const plan=JSON.parse(readFileSync(new URL('../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json',import.meta.url),'utf8')) as V2Plan
  const statements=plan.statements.filter(statement=>statement.sql.startsWith('CREATE TABLE "joint_hs_committees" '))
  if(statements.length!==1)throw Error('Actual source committee declaration required')
  await f.db.exec(statements[0].sql)
  const committeeId=randomUUID()
  await f.db.query(`INSERT INTO joint_hs_committees(id,organization_id,workplace_name,committee_name,established_date,worker_representatives)
   VALUES($1,$2,'Synthetic workplace','Synthetic source context committee',CURRENT_DATE,$3)`,[committeeId,f.org,[{memberId:'unrelated',name:'Synthetic roster entry',role:'worker',appointedDate:'2026-01-01'}]])
  await f.db.exec(`ALTER TABLE joint_hs_committees OWNER TO ue_v2_owner;ALTER TABLE joint_hs_committees ENABLE ROW LEVEL SECURITY;ALTER TABLE joint_hs_committees FORCE ROW LEVEL SECURITY`)
  for(const sql of compileSecurity(plan).statements.filter(statement=>/^CREATE POLICY .* ON public\."joint_hs_committees" /s.test(statement)))await f.db.exec(sql)
  await f.db.exec(readFileSync(new URL('../migrations-platform/0118_health_safety_source_context_and_followthrough.sql',import.meta.url),'utf8'))
  for(const table of ['ue_hs_committee_case_contexts','ue_hs_intake_followups'])await f.db.exec(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;ALTER TABLE public.${table} FORCE ROW LEVEL SECURITY;GRANT SELECT,INSERT,UPDATE ON public.${table} TO union_eyes_runtime`)
  return {committeeId}
}
export async function healthSafetyWorkflowFixture(){
 const f=await healthSafetyProductFixture()
 try{
  const {committeeId}=await declareHealthSafetyWorkflowStores(f)
  const before=(await f.db.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows[0].topology
  await f.db.exec('BEGIN')
  try{await f.db.exec(compileHealthSafetyWorkflowInstallationSql());await f.db.exec('COMMIT')}catch(error){await f.db.exec('ROLLBACK');throw error}
  assert.deepEqual((await f.db.query(INSTALLER_OWNER_CONTEXT_QUERY)).rows[0].topology,before)
  return {...f,committeeId}
 }catch(error){await f.db.close();throw error}
}
