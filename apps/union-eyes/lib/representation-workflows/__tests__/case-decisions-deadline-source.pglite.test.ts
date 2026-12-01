/** Real parent-owned SQL shape for the command's deadline lookup. Applicable-rule selection is an
 * explicit controlled source port; this is not canonical-session, institutional adoption or provider proof. */
import {PGlite} from '@electric-sql/pglite'
import {PgDialect} from 'drizzle-orm/pg-core'
import type {SQL} from 'drizzle-orm'
import {beforeAll,afterAll,beforeEach,describe,it,expect,vi} from 'vitest'
import type {RLSTx} from '@/lib/db/with-rls-context'
const state=vi.hoisted(()=>({database:null as PGlite|null}))
const ORG='11111111-1111-4111-8111-111111111111',CASE='22222222-2222-4222-8222-222222222222',
 DEADLINE='33333333-3333-4333-8333-333333333333',OTHER_CASE='44444444-4444-4444-8444-444444444444',
 OTHER_ORG='55555555-5555-4555-8555-555555555555'
vi.mock('@/lib/procedural-rules/grievance-procedure',()=>({selectedWorkflowRuleIn:async()=>({
 binding:{id:'binding'},ruleSet:{id:'rule',version:1,source:{id:'source'},workflow:{disposition:{
  abandonmentClause:'Controlled source clause',beyondControlClause:'Controlled recovery clause',escalationClockKeys:['escalate'],
  reviewIndependent:true,reviewAuthority:{power:'case.review',sourceInstrument:'Controlled source'}}}}})}))
vi.mock('@/lib/procedural-rules/store',()=>({queryRows:async(_tx:unknown,statement:SQL)=>{
 if(!state.database)throw new Error('Actual SQL database required')
 const query=new PgDialect().sqlToQuery(statement)
 return (await state.database.query(query.sql,query.params)).rows
}}))
// None of these unrelated authority ports may decide this isolated SQL query's result.
vi.mock('@/lib/authority/store/route-adapter',()=>({drizzleExecutor:()=>{throw Error('Unexpected authority adapter invocation')}}))
vi.mock('@/lib/authority/store/active-membership-source',()=>({activeMembershipSource:()=>{throw Error('Unexpected membership invocation')}}))
vi.mock('@/lib/authority/store/facts',()=>({loadHolderMandates:()=>{throw Error('Unexpected mandate invocation')},loadActiveIssuanceRule:()=>{throw Error('Unexpected rule invocation')}}))
vi.mock('@/lib/authority/store/read-lock',()=>({lockAuthorityReadSet:()=>{throw Error('Unexpected mandate lock invocation')}}))
import {prepareCaseDecisionIn} from '../case-decisions'
// Only the queryRows adapter consumes the database in this component; no fake authenticated request is installed.
const unusedTx={} as RLSTx
const data=()=>({basis:'missed_escalation_finding',missedDeadlineId:DEADLINE})
const prepare=()=>prepareCaseDecisionIn(unusedTx,{organizationId:ORG,userId:'source-query-actor'},CASE,'abandonment',data(),null,[])
beforeAll(async()=>{
 state.database=new PGlite()
 await state.database.exec(`CREATE TABLE grievances(id uuid PRIMARY KEY,organization_id uuid NOT NULL);
 CREATE TABLE grievance_deadlines(id uuid PRIMARY KEY,grievance_id uuid NOT NULL REFERENCES grievances(id),superseded_at timestamptz,
 status text,due_date timestamptz,calculation_provenance jsonb,deadline_type text);`)
})
afterAll(async()=>{await state.database?.close()})
beforeEach(async()=>{
 if(!state.database)throw Error('SQL fixture missing')
 await state.database.exec('TRUNCATE grievance_deadlines,grievances')
 await state.database.query('INSERT INTO grievances VALUES($1,$2),($3,$2)',[CASE,ORG,OTHER_CASE])
 await state.database.query(`INSERT INTO grievance_deadlines VALUES($1,$2,NULL,'pending','2020-01-01',$3,'procedural:escalate')`,
  [DEADLINE,CASE,{caseSource:{bindingId:'binding'},ruleSet:{id:'rule',version:1}}])
})
describe('current missed-escalation command query uses the actual grievance parent scope',()=>{
 it('accepts the same-case/same-org current missed source without a fictitious deadline org column',async()=>{
  await expect(prepare()).resolves.toBeUndefined()
  expect((await state.database!.query("SELECT column_name FROM information_schema.columns WHERE table_name='grievance_deadlines' AND column_name='organization_id'")).rows).toEqual([])
 })
 it.each(['foreign parent organization','different same-tenant case'])('refuses %s with the expected domain conflict, not SQL42703',async mutation=>{
  if(mutation==='foreign parent organization')await state.database!.query('UPDATE grievances SET organization_id=$1 WHERE id=$2',[OTHER_ORG,CASE])
  else await state.database!.query('UPDATE grievance_deadlines SET grievance_id=$1',[OTHER_CASE])
  await expect(prepare()).rejects.toThrow('A missed-escalation finding requires a current missed deadline from this exact adopted procedure.')
 })
 it.each([
  "UPDATE grievance_deadlines SET status='completed'",
  "UPDATE grievance_deadlines SET due_date='2099-01-01'",
  'UPDATE grievance_deadlines SET superseded_at=now()',
  "UPDATE grievance_deadlines SET deadline_type='procedural:other'",
  `UPDATE grievance_deadlines SET calculation_provenance='{"caseSource":{"bindingId":"other"},"ruleSet":{"id":"rule","version":1}}'`,
  `UPDATE grievance_deadlines SET calculation_provenance='{"caseSource":{"bindingId":"binding"},"ruleSet":{"id":"rule","version":2}}'`,
 ])('retains the existing source/date/status predicate for %s',async mutation=>{
  await state.database!.exec(mutation)
  await expect(prepare()).rejects.toThrow('A missed-escalation finding requires a current missed deadline from this exact adopted procedure.')
 })
})
