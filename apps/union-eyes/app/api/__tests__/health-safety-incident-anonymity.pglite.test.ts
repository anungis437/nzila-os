/** Actual incident POST service/SQL with canonical session/RLS and real mandatory audit; framework transport only adapted. */
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest'
import {healthSafetyWorkflowFixture} from '@/db/__tests__/health-safety-workflow-testkit'
import type {RLSTx} from '@/lib/db/with-rls-context'
const port=vi.hoisted(()=>({run:null as null|((actor:{organizationId:string;userId:string},work:(tx:RLSTx)=>Promise<unknown>)=>Promise<unknown>)}))
vi.mock('@/db/db',()=>({db:{}}))
vi.mock('@/lib/db/with-rls-context',()=>({withRLSContext:(actor:{organizationId:string;userId:string},work:(tx:RLSTx)=>Promise<unknown>)=>{if(!port.run)throw new Error('Actual SQL fixture missing');return port.run(actor,work)}}))
vi.mock('@/lib/api/with-api',()=>({withApi:(_options:unknown,handler:(context:unknown)=>Promise<unknown>)=>handler}))
let f:Awaited<ReturnType<typeof healthSafetyWorkflowFixture>>
beforeAll(async()=>{f=await healthSafetyWorkflowFixture();port.run=f.run;vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2','1')},60000)
afterAll(async()=>{port.run=null;vi.unstubAllEnvs();await f?.db.close()})
const base={description:'Guard missing on press',locationDescription:'Line3',incidentType:'near_miss',severity:'minor',incidentDate:'2026-10-29T13:00:00.000Z'}
const post=async(body:Record<string,unknown>)=>{
 const {POST}=await import('../health-safety/incidents/route')
 return (POST as unknown as (context:{organizationId:string;userId:string;request:Request;body:Record<string,unknown>})=>Promise<{receipt:{id:string};scope:string}>)({organizationId:f.org,userId:f.actor,request:new Request('http://localhost/api/health-safety/incidents',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),body}) as Promise<{receipt:{id:string};scope:string}>
}
const stored=async(id:string)=>(await f.db.query('SELECT created_by,updated_by,reported_by_name,metadata FROM workplace_incidents WHERE id=$1',[id])).rows[0]
const audits=async(id:string)=>(await f.db.query('SELECT user_id,details FROM audit_logs WHERE resource_id=$1',[id])).rows
const count=async()=>(await f.db.query<{n:number}>('SELECT count(*)::int AS n FROM workplace_incidents')).rows[0].n

describe('POST /api/health-safety/incidents canonical anonymity',()=>{
 it('attributes ordinary intake to the actual session actor and couples a real audit while returning a redacted receipt',async()=>{
  const result=await post({...base,reportedBy:'Jo'})
  expect(await stored(result.receipt.id)).toMatchObject({created_by:f.actor,reported_by_name:'Jo'})
  expect(await audits(result.receipt.id)).toEqual([{user_id:f.actor,details:expect.objectContaining({reportingMode:'attributed',caseBound:false})}])
  expect(JSON.stringify(result)).not.toMatch(/Jo|Guard missing|Line3/);expect(result.scope).toBe('submission_receipt')
 })
 it('stores no hidden binder or actor attribution for anonymous unbound reports and audits a null user',async()=>{
  const result=await post({...base,isAnonymous:true,reportedBy:'Jo'})
  expect(await stored(result.receipt.id)).toMatchObject({created_by:'anonymous',updated_by:null,reported_by_name:null})
  expect(JSON.stringify(await stored(result.receipt.id))).not.toContain('Jo')
  const audit=await audits(result.receipt.id);expect(audit).toEqual([{user_id:null,details:expect.objectContaining({reportingMode:'anonymous',caseBound:false})}]);expect(JSON.stringify(audit)).not.toContain(f.actor)
  expect((await f.db.query('SELECT incident_id FROM ue_health_safety_incident_bindings WHERE incident_id=$1',[result.receipt.id])).rows).toEqual([])
 })
 it('rejects forged attribution for ordinary and anonymous intake before mutation',async()=>{
  const before=await count();for(const extra of [{createdBy:'anonymous'},{isAnonymous:true,createdBy:'someone-else'}])await expect(post({...base,...extra})).rejects.toThrow(/createdBy cannot be assigned/);expect(await count()).toBe(before)
  const ordinary=await post(base),anonymous=await post({...base,isAnonymous:true});expect((await stored(ordinary.receipt.id)).created_by).toBe(f.actor);expect((await stored(anonymous.receipt.id)).created_by).toBe('anonymous')
 })
 it('refuses unsupported reporter contact and anonymous case binding without silently dropping or linking them',async()=>{
  const before=await count();await expect(post({...base,reporterContact:'jo@example.ca'})).rejects.toThrow(/reporterContact cannot be assigned/)
  await expect(post({...base,isAnonymous:true,caseBinding:{kind:'claim',id:f.caseId}})).rejects.toMatchObject({code:'NOT_IMPLEMENTED'});expect(await count()).toBe(before)
 })
})
