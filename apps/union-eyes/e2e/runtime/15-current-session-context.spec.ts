/** Actual logout and stale-cookie replay on the admitted owned application.
 * One desktop HTTP journey; no browser, fixture reset or role/membership change.
 * Run after the existing cohorts and governed-authority runtime14.
 */
import {createHash,randomUUID} from 'node:crypto'
import pg from 'pg'
import {test,expect,request,type APIRequestContext} from '@playwright/test'
import {UE_TEST_USERS as U} from '../../tests/fixtures/test-users'
import {loginRuntimeRequest} from '../helpers/runtime-auth'
import {ownedRuntimeOperatorUrl} from '../../scripts/runtime/fixture-auth'

type Value=Record<string,unknown>
const object=(value:unknown):Value=>{expect(value!==null&&typeof value==='object'&&!Array.isArray(value)).toBe(true);return value as Value}
const data=(value:unknown)=>{const receipt=object(value);expect(receipt.success).toBe(true);return receipt.data}

test('authority-session B05: actual logout ends only its session and stale cookies cannot submit consent',async({},info)=>{
 expect(info.project.name,'one explicit desktop HTTP invocation').toBe('desktop')
 expect(process.env.UE_CANONICAL_BOOTSTRAP_V2).toBe('1')
 const base=new URL(process.env.PLAYWRIGHT_BASE_URL??'')
 expect(base.protocol).toBe('http:');expect(base.hostname).toBe('127.0.0.1');expect(Number(base.port)>1024).toBe(true)
 const health=await fetch(base.origin+'/api/health',{redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(30000)})
 expect(health.status).toBe(200)
 const healthy=object(await health.json()),checks=object(healthy.checks)
 expect(healthy.ok).toBe(true)
 for(const name of ['database','auth','catalogAuthority'])expect(object(checks[name]).status).toBe('ok')

 const db=new pg.Client({connectionString:ownedRuntimeOperatorUrl()})
 const contexts:APIRequestContext[]=[]
 const fresh=async(userId:string)=>{
  const context=await request.newContext({baseURL:base.origin,extraHTTPHeaders:{'user-agent':'ue-current-session-acceptance'}})
  contexts.push(context)
  // This function issues password/MFA/org-selection sessions directly and does
  // not borrow or invalidate the shared runtimeRequestAs session cache.
  await loginRuntimeRequest(context,userId)
  return context
 }
 const supportSnapshot=async()=>(await db.query("SELECT id::text,md5(to_jsonb(g)::text) AS hash FROM public.ue_support_access_grants g WHERE organization_id=$1 ORDER BY id",[U.adminPrimary.orgId])).rows
 const supportAudit=async()=>(await db.query("SELECT id::text,md5(to_jsonb(a)::text) AS hash FROM public.audit_logs a WHERE organization_id=$1 AND action LIKE 'support_access.%' ORDER BY id",[U.adminPrimary.orgId])).rows
 const existingSessions=async()=>(await db.query('SELECT session_id::text,is_active,expires_at FROM user_management.user_sessions WHERE user_id=ANY($1::text[]) ORDER BY session_id',[[U.adminPrimary.userId,U.executivePrimary.userId]])).rows
 const session=async(context:APIRequestContext)=>{
  const cookies=(await context.storageState()).cookies
  const bearer=cookies.find(cookie=>cookie.name==='nzila_session')
  expect(Boolean(bearer?.value),'actual issued session cookie required').toBe(true)
  const digest=createHash('sha256').update(bearer!.value).digest('hex')
  const rows=(await db.query('SELECT session_id::text,user_id,organization_id::text,is_active FROM user_management.user_sessions WHERE session_token_hash=$1',[digest])).rows
  expect(rows).toHaveLength(1)
  return rows[0] as {session_id:string;user_id:string;organization_id:string;is_active:boolean}
 }
 const coupledAudit=async(action:string,grantId:string,actor:string)=>{
  const rows=(await db.query("SELECT a.content_hash FROM public.audit_logs a JOIN public.ue_support_access_grants g ON g.id::text=a.resource_id AND g.organization_id=a.organization_id AND g.xmin=a.xmin WHERE g.id=$1 AND a.action=$2 AND a.user_id=$3 AND a.resource_type='ue_support_access_grants'",[grantId,action,actor])).rows
  expect(rows,'actual consent row and audit commit together').toHaveLength(1)
  expect(rows[0].content_hash).toMatch(/^[0-9a-f]{64}$/i)
 }
 try{
  await db.connect();await db.query('BEGIN READ ONLY')
  expect((await db.query("SELECT current_setting('transaction_read_only') AS read_only")).rows[0].read_only).toBe('on')
  const baseline=await existingSessions(),before=await supportSnapshot()
  const victim=await fresh(U.adminPrimary.userId),survivor=await fresh(U.adminPrimary.userId)
  const first=await session(victim),second=await session(survivor)
  expect(first).toMatchObject({user_id:U.adminPrimary.userId,organization_id:U.adminPrimary.orgId,is_active:true})
  expect(second).toMatchObject({user_id:U.adminPrimary.userId,organization_id:U.adminPrimary.orgId,is_active:true})
  expect(first.session_id).not.toBe(second.session_id)
  const active=await victim.get('/api/admin/support-access');expect(active.status()).toBe(200);expect(Array.isArray(data(await active.json()))).toBe(true)
  // Preserve the exact pre-logout cookie jar in an independent HTTP client.
  const replay=await request.newContext({baseURL:base.origin,storageState:await victim.storageState()});contexts.push(replay)
  const auditBefore=(await db.query("SELECT id::text FROM user_management.auth_audit_log WHERE user_id=$1 AND event_type='logout' ORDER BY id",[U.adminPrimary.userId])).rows
  const signedOut=await victim.post('/api/auth/logout');expect(signedOut.status()).toBe(200);expect(object(await signedOut.json()).success).toBe(true)
  const ended=(await db.query('SELECT is_active FROM user_management.user_sessions WHERE session_id=$1',[first.session_id])).rows[0]
  expect(ended.is_active).toBe(false);expect((await session(survivor)).is_active).toBe(true)
  const logoutAudits=(await db.query("SELECT id::text FROM user_management.auth_audit_log WHERE user_id=$1 AND event_type='logout' ORDER BY id",[U.adminPrimary.userId])).rows
  expect(logoutAudits.filter(row=>!auditBefore.some(old=>old.id===row.id)),'observed auth logout record, not a claim that this best-effort logger is mandatory').toHaveLength(1)
  const anonymous=await replay.get('/api/auth/me');expect(anonymous.status(),'public current-user endpoint reports absence').toBe(200);expect(object(await anonymous.json()).user).toBeNull()
  expect((await replay.get('/api/admin/support-access')).status()).toBe(401)
  const payload={granteeUserId:U.staffPrimary.userId,purpose:'operational_diagnostics',durationMinutes:1,reason:`Owned session acceptance ${randomUUID()}`}
  const negativeRows=await supportSnapshot(),negativeAudit=await supportAudit()
  const denied=await replay.post('/api/admin/support-access',{data:payload});expect(denied.status()).toBe(401);expect(object(await denied.json()).success===true).toBe(false)
  expect(await supportSnapshot(),'stale privileged request cannot create or alter consent').toEqual(negativeRows)
  expect(await supportAudit(),'stale request cannot append a successful consent receipt').toEqual(negativeAudit)
  // The same legitimate operation succeeds from the independently live session.
  const allowed=await survivor.post('/api/admin/support-access',{data:payload});expect(allowed.status()).toBe(201)
  const receipt=object(data(await allowed.json())),grantId=receipt.id
  expect(typeof grantId).toBe('string');expect(receipt.status).toBe('requested')
  const row=(await db.query('SELECT organization_id::text,requested_by,grantee_user_id,status,authority_protocol_version FROM public.ue_support_access_grants WHERE id=$1',[grantId])).rows[0]
  expect(row).toEqual({organization_id:U.adminPrimary.orgId,requested_by:U.adminPrimary.userId,grantee_user_id:U.staffPrimary.userId,status:'requested',authority_protocol_version:1})
  await coupledAudit('support_access.requested',String(grantId),U.adminPrimary.userId)
  expect((await supportSnapshot()).filter(row=>!before.some(old=>old.id===row.id))).toHaveLength(1)
  const president=await fresh(U.executivePrimary.userId)
  const closed=await president.post(`/api/admin/support-access/${grantId}`,{data:{action:'deny',note:'Owned session acceptance complete; no support authority conferred'}})
  expect(closed.status()).toBe(200);expect(object(data(await closed.json())).status).toBe('denied')
  await coupledAudit('support_access.denied',String(grantId),U.executivePrimary.userId)
  expect((await db.query('SELECT status,expires_at,revoked_at FROM public.ue_support_access_grants WHERE id=$1',[grantId])).rows[0]).toEqual({status:'denied',expires_at:null,revoked_at:null})
  const after=await supportSnapshot()
  for(const original of before)expect(after.find(row=>row.id===original.id),'all pre-existing consent rows preserved').toEqual(original)
  // Close only the fresh sessions this test issued. Shared fixture sessions remain live.
  for(const context of [survivor,president]){const result=await context.post('/api/auth/logout');expect(result.status()).toBe(200);expect(object(await result.json()).success).toBe(true)}
  const final=await existingSessions()
  for(const original of baseline)expect(final.find(row=>row.session_id===original.session_id),'pre-existing session authority preserved').toEqual(original)
 }finally{
  await Promise.allSettled(contexts.map(context=>context.dispose()))
  try{await db.query('ROLLBACK')}finally{await db.end()}
 }
})
