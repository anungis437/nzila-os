/** Actual lifecycle services and full0115 constructor; only transaction transport is adapted to the owned component DB. */
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest'
import {randomUUID} from 'node:crypto'
import {drizzle} from 'drizzle-orm/pglite'
import type {PGlite} from '@electric-sql/pglite'
import type {RLSTx} from '@/lib/db/with-rls-context'
import {supportGrantAuthorityFixture} from '@/db/__tests__/support-grant-authority-testkit'
const port=vi.hoisted(()=>({run:null as null|((actor:{organizationId:string;userId:string},work:(tx:RLSTx)=>Promise<unknown>)=>Promise<unknown>),system:null as null|((work:(tx:RLSTx)=>Promise<unknown>)=>Promise<unknown>),failAudit:false}))
vi.mock('@/db/db',()=>({db:{}}))
vi.mock('@/lib/db/with-rls-context',()=>({
 withRLSContext:(actor:{organizationId:string;userId:string},work:(tx:RLSTx)=>Promise<unknown>)=>{if(!port.run)throw new Error('No actual component transport');return port.run(actor,work)},
 withSystemContext:(work:(tx:RLSTx)=>Promise<unknown>)=>{if(!port.system)throw new Error('No actual metadata transport');return port.system(work)},
}))
vi.mock('@/lib/audit/atomic-audit',async()=>{
 const actual=await vi.importActual<typeof import('@/lib/audit/atomic-audit')>('@/lib/audit/atomic-audit')
 return {persistAtomicAudit:async(...args:Parameters<typeof actual.persistAtomicAudit>)=>{if(port.failAudit){port.failAudit=false;throw new Error('Controlled mandatory audit failure')}return actual.persistAtomicAudit(...args)}}
})
import {requestSupportAccess,decideSupportAccess,revokeSupportAccess,listSupportAccess,liveSupportGrant} from './support-access-service'
import {persistAtomicAudit} from '@/lib/audit/atomic-audit'
let f:Awaited<ReturnType<typeof supportGrantAuthorityFixture>>
beforeAll(async()=>{
 f=await supportGrantAuthorityFixture()
 const db=drizzle(f.db as unknown as PGlite)
 const tx=new Proxy(db,{get(target,key){if(key==='execute')return async(statement:Parameters<typeof db.execute>[0])=>(await target.execute(statement)).rows;const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value}}) as unknown as RLSTx
 port.run=(actor,work)=>{if(actor.organizationId!==f.org)throw new Error('No component foreign transport declared');return f.tenant(actor.userId,()=>work(tx))}
 port.system=async work=>{await f.db.exec('BEGIN;SET LOCAL ROLE union_eyes_system');try{const result=await work(tx);await f.db.exec('COMMIT');return result}catch(error){await f.db.exec('ROLLBACK');throw error}}
 vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2','1')
},60000)
afterAll(async()=>{port.run=null;port.system=null;vi.unstubAllEnvs();await f?.db.close()})
const request=()=>requestSupportAccess({organizationId:f.org,requestedBy:'ops-admin',granteeUserId:f.grantee,reason:'Actual bounded diagnostic consent',durationMinutes:1,purpose:'operational_diagnostics'})
const decision=(id:string,by='support-reviewer',value:'approve'|'deny'='approve')=>decideSupportAccess({organizationId:f.org,grantId:id,decidedBy:by,decision:value})
const rawRequest=(user:string,over:{requester?:string;marker?:number;created?:string;status?:string}={})=>f.tenant(user,tx=>tx.query(`INSERT INTO ue_support_access_grants(id,organization_id,grantee_user_id,requested_by,reason,duration_minutes,purpose,status,authority_protocol_version,created_at) VALUES($1,$2,$3,$4,'Raw regression request',1,'operational_diagnostics',$5,$6,$7::timestamptz) RETURNING id`,[randomUUID(),f.org,f.grantee,over.requester??user,over.status??'requested',over.marker??null,over.created??new Date().toISOString()]))
describe('verified support grant authority and coupled immutable audit',()=>{
 it('refuses raw member/title authority despite canonical generic permissive tenant policies',async()=>{
  for(const user of [f.member,'customer-platform-lead','customer-system-admin']){
   await expect(rawRequest(user)).rejects.toBeTruthy()
   await expect(listSupportAccess(f.org,user)).rejects.toBeTruthy()
  }
  const rows=await f.tenant(f.member,tx=>tx.query('SELECT id FROM ue_support_access_grants'))
  expect(rows.rows).toEqual([])
 })
 it('refuses forged actor, forged provenance, direct approval and nonfinite new windows',async()=>{
  for(const over of [{requester:'fabricated-requester'},{marker:1},{status:'approved'},{created:'infinity'},{created:'-infinity'}])await expect(rawRequest('ops-admin',over)).rejects.toBeTruthy()
 })
 it('requires a matching same-transaction hash-chained audit even for an otherwise valid raw request',async()=>{
  const before=(await f.db.query('SELECT count(*)::int AS n FROM ue_support_access_grants')).rows[0].n
  await expect(rawRequest('ops-admin')).rejects.toThrow(/SUPPORT_GRANT_ATOMIC_AUDIT_REQUIRED/)
  expect((await f.db.query('SELECT count(*)::int AS n FROM ue_support_access_grants')).rows[0].n).toBe(before)
 })
 it('creates actual actor provenance and approves with a distinct verified administrator and database-clock window',async()=>{
  const row=await request()
  expect(row).toMatchObject({status:'requested',requestedBy:'ops-admin',authorityProtocolVersion:1,decidedBy:null})
  await expect(decision(row.id,'ops-admin')).rejects.toMatchObject({code:'self_approval'})
  const approved=await decision(row.id)
  expect(approved).toMatchObject({status:'approved',decidedBy:'support-reviewer',authorityProtocolVersion:1})
  expect(approved.expiresAt!.getTime()-approved.decidedAt!.getTime()).toBe(60000)
  expect(await liveSupportGrant(f.org,f.grantee)).toMatchObject({id:row.id,purpose:'operational_diagnostics'})
  expect((await f.db.query('SELECT action,user_id,content_hash IS NOT NULL AS chained FROM audit_logs WHERE resource_id=$1 ORDER BY created_at',[row.id])).rows).toEqual([{action:'support_access.requested',user_id:'ops-admin',chained:true},{action:'support_access.approved',user_id:'support-reviewer',chained:true}])
  await expect(decision(row.id,'support-third-admin')).rejects.toMatchObject({code:'not_pending'})
  expect(await revokeSupportAccess({organizationId:f.org,grantId:row.id,revokedBy:'ops-admin'})).toMatchObject({status:'revoked',revokedBy:'ops-admin'})
  expect(await liveSupportGrant(f.org,f.grantee)).toBeNull()
 })
 it('retains old approvals without promoting provenance and rejects their diagnostic reader use',async()=>{
  expect((await f.db.query('SELECT authority_protocol_version FROM ue_support_access_grants WHERE id IN($1,$2)',[f.legacy,f.malformed])).rows).toEqual([{authority_protocol_version:null},{authority_protocol_version:null}])
  expect(await liveSupportGrant(f.org,f.grantee)).toBeNull()
  await f.db.exec('BEGIN;SET LOCAL ROLE union_eyes_runtime')
  try{
   await f.db.query("SELECT set_config('app.current_org_id',$1,true),set_config('app.current_user_id',$2,true),set_config('app.current_session_token',$3,true)",[f.platform,f.grantee,f.bearer])
   await expect(f.db.query('SELECT ue_support_diagnostic_snapshot($1,$2)',[f.org,f.legacy])).rejects.toThrow(/Live purpose-specific support grant required/)
  }finally{await f.db.exec('ROLLBACK')}
 })
 it('requires reissue for a legacy pending approval but permits its audited denial',async()=>{
  await expect(decision(f.legacyRequested)).rejects.toMatchObject({code:'NOT_IMPLEMENTED'})
  expect(await decision(f.legacyRequested,'support-reviewer','deny')).toMatchObject({status:'denied',authorityProtocolVersion:null})
 })
 it('revokes retained malformed and unverified approvals without rewriting old evidence',async()=>{
  for(const id of [f.malformed,f.legacy]){
   const before=(await f.db.query('SELECT created_at::text,expires_at::text,decided_by,authority_protocol_version FROM ue_support_access_grants WHERE id=$1',[id])).rows[0]
   expect(await revokeSupportAccess({organizationId:f.org,grantId:id,revokedBy:'ops-admin'})).toMatchObject({status:'revoked',authorityProtocolVersion:null})
   expect((await f.db.query('SELECT created_at::text,expires_at::text,decided_by,authority_protocol_version FROM ue_support_access_grants WHERE id=$1',[id])).rows[0]).toEqual(before)
  }
 })
 it('rolls back request, approval, denial and revocation if the mandatory audit writer fails',async()=>{
  port.failAudit=true;await expect(request()).rejects.toThrow('Controlled mandatory audit failure')
  for(const value of ['approve','deny'] as const){const row=await request();port.failAudit=true;await expect(decision(row.id,'support-reviewer',value)).rejects.toThrow('Controlled mandatory audit failure');expect((await f.db.query('SELECT status FROM ue_support_access_grants WHERE id=$1',[row.id])).rows[0].status).toBe('requested')}
  const row=await request();await decision(row.id);port.failAudit=true;await expect(revokeSupportAccess({organizationId:f.org,grantId:row.id,revokedBy:'ops-admin'})).rejects.toThrow('Controlled mandatory audit failure');expect((await f.db.query('SELECT status FROM ue_support_access_grants WHERE id=$1',[row.id])).rows[0].status).toBe('approved')
 })
 it('refuses changed request identity, no-op updates, forged decision actors and hard deletion',async()=>{
  const row=await request()
  for(const [sql,params] of [["UPDATE ue_support_access_grants SET reason='changed' WHERE id=$1",[row.id]],["UPDATE ue_support_access_grants SET status='approved',decided_by='support-third-admin' WHERE id=$1",[row.id]],["UPDATE ue_support_access_grants SET updated_at=now() WHERE id=$1",[row.id]],["DELETE FROM ue_support_access_grants WHERE id=$1",[row.id]]] as const)await expect(f.tenant('support-reviewer',tx=>tx.query(sql,[...params]))).rejects.toBeTruthy()
 })
 it('requires the decision audit on denied transitions too and refuses a forged audit author',async()=>{
  const row=await request()
  await expect(f.tenant('support-reviewer',tx=>tx.query("UPDATE ue_support_access_grants SET status='denied',decided_by='support-reviewer' WHERE id=$1",[row.id]))).rejects.toThrow(/SUPPORT_GRANT_ATOMIC_AUDIT_REQUIRED/)
  await expect(port.run!({organizationId:f.org,userId:'support-reviewer'},tx=>persistAtomicAudit(tx,{organizationId:f.org,userId:'ops-admin',action:'support_access.denied',resourceType:'ue_support_access_grants',resourceId:row.id,details:{}}))).rejects.toBeTruthy()
  expect((await f.db.query('SELECT status FROM ue_support_access_grants WHERE id=$1',[row.id])).rows[0].status).toBe('requested')
 })
 it('keeps support audit receipts immutable for runtime, SYSTEM and privileged maintenance while preserving unrelated archival writes',async()=>{
  const row=await request()
  for(const role of ['union_eyes_runtime','union_eyes_system']){
   await f.db.exec('BEGIN;SET LOCAL ROLE '+role)
   try{
    await f.db.query("SELECT set_config('app.current_org_id',$1,true),set_config('app.current_user_id','ops-admin',true),set_config('app.current_session_token',$2,true)",[f.org,f.bearer])
    await expect(f.db.query("UPDATE audit_logs SET details='{}',resource_type='other' WHERE resource_id=$1",[row.id])).rejects.toBeTruthy()
   }finally{await f.db.exec('ROLLBACK')}
  }
  await expect(f.db.query('DELETE FROM audit_logs WHERE resource_id=$1',[row.id])).rejects.toThrow(/SUPPORT_GRANT_AUDIT_IMMUTABLE/)
  await f.db.query("UPDATE audit_logs SET changes='{}' WHERE action='authority.fixture'")
  await expect(f.db.query("UPDATE audit_logs SET resource_type='ue_support_access_grants' WHERE action='authority.fixture'")).rejects.toThrow(/SUPPORT_GRANT_AUDIT_IMMUTABLE/)
 })
 it('rejects forged session-only principal settings and applies live session revocation on every read and write',async()=>{
  await f.db.exec('BEGIN;SET LOCAL ROLE union_eyes_runtime')
  try{
   await f.db.query("SELECT set_config('app.current_org_id',$1,true),set_config('app.current_user_id','ops-admin',true),set_config('app.current_session_token','not-verified',true)",[f.org])
   expect((await f.db.query('SELECT id FROM ue_support_access_grants')).rows).toEqual([])
  }finally{await f.db.exec('ROLLBACK')}
  await f.db.query("UPDATE user_management.user_sessions SET is_active=false WHERE user_id='support-reviewer'")
  await expect(listSupportAccess(f.org,'support-reviewer')).rejects.toBeTruthy()
  await expect(rawRequest('support-reviewer')).rejects.toBeTruthy()
 })
 it('keeps SYSTEM metadata-only and rejects revoked current administrator authority',async()=>{
  await f.db.exec('BEGIN;SET LOCAL ROLE union_eyes_system')
  try{await expect(f.db.query('SELECT reason,decision_note FROM ue_support_access_grants')).rejects.toBeTruthy()}finally{await f.db.exec('ROLLBACK')}
  await f.db.query("UPDATE user_management.organization_users SET is_active=false WHERE user_id='support-third-admin' AND organization_id=$1",[f.org])
  await expect(listSupportAccess(f.org,'support-third-admin')).rejects.toBeTruthy()
  await expect(rawRequest('support-third-admin')).rejects.toBeTruthy()
 })
})
