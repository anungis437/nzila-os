/** Actual lifecycle services and full0115 constructor; only transaction transport is adapted to the owned component DB. */
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest'
import {createHash,randomUUID} from 'node:crypto'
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
const staff=vi.hoisted(()=>({refuse:false}))
vi.mock('@/lib/platform/platform-staff',()=>({requirePlatformStaffAuthority:async(actor:{userId:string;organizationId:string})=>{if(staff.refuse){const {ApiError}=await import('@/lib/api/errors');throw ApiError.forbidden('Platform authority requires a live mandate')}return actor}}))
import {requestSupportAccess,decideSupportAccess,revokeSupportAccess,listSupportAccess,liveSupportGrant} from './support-access-service'
import {readSupportView,SUPPORT_VIEW_PROJECTION} from './support-view'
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

describe('scoped read-only support view bound to a live grant (OPS-02)',()=>{
 const SENTINELS=['org-contact-sentinel@example.invalid','555-0100-sentinel','settings-value-sentinel','batch-payload-sentinel','queued-member-name-sentinel','inbound-payload-sentinel']
 const actor=()=>({organizationId:f.platform,userId:f.grantee})
 const auditRows=(grant:string)=>f.db.query<{organization_id:string;action:string;user_id:string|null;outcome:string|null}>("SELECT organization_id::text,action,user_id,details->>'outcome' AS outcome FROM audit_logs WHERE resource_id=$1 AND action LIKE 'support_access.view.%' ORDER BY created_at,organization_id",[grant]).then(r=>r.rows)
 const liveGrant=async()=>{const row=await request();await decision(row.id,'support-view-approver');return row.id}
 let expiring:string
 beforeAll(async()=>{
  // The first suite deactivates its own reviewers; this suite uses a fresh, distinct administrator.
  await f.db.query("INSERT INTO user_management.users(user_id,email,email_verified,is_active,lifecycle_state) VALUES('support-view-approver','support-view-approver@example.invalid',true,true,'active')")
  await f.db.query("INSERT INTO user_management.organization_users VALUES('support-view-approver',$1,'admin',true)",[f.org])
  await f.db.query("INSERT INTO user_management.user_sessions(user_id,organization_id,session_token_hash,is_active,expires_at) VALUES('support-view-approver',$1,$2,true,now()+interval '1 hour')",[f.org,createHash('sha256').update(f.bearer).digest('hex')])
  await f.db.exec(`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS name text,ADD COLUMN IF NOT EXISTS display_name text,ADD COLUMN IF NOT EXISTS organization_type varchar(20),ADD COLUMN IF NOT EXISTS status varchar(20),ADD COLUMN IF NOT EXISTS parent_id uuid,ADD COLUMN IF NOT EXISTS hierarchy_level integer,ADD COLUMN IF NOT EXISTS province_territory text,ADD COLUMN IF NOT EXISTS sectors varchar(30)[],ADD COLUMN IF NOT EXISTS features_enabled text[],ADD COLUMN IF NOT EXISTS subscription_tier text,ADD COLUMN IF NOT EXISTS settings jsonb,ADD COLUMN IF NOT EXISTS email text,ADD COLUMN IF NOT EXISTS phone text,ADD COLUMN IF NOT EXISTS member_count integer,ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now(),ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();
   ALTER TABLE ingestion_batches ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();
   ALTER TABLE notification_queue ADD COLUMN IF NOT EXISTS error_message text;
   CREATE TABLE ue_integration_inbound_deliveries(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid NOT NULL,status varchar(20) NOT NULL,payload jsonb NOT NULL,received_at timestamptz NOT NULL DEFAULT now());`)
  // Mirrors the canonical system read grant (scripts/bootstrap-v2/security.ts: ue_v2_system_select USING (true)); no protection is disabled.
  for(const table of ['organizations','ingestion_batches','notification_queue','ue_integration_inbound_deliveries']){
   await f.db.exec(`ALTER TABLE ${table} OWNER TO ue_v2_owner;ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;GRANT SELECT ON ${table} TO union_eyes_system`)
   if(!(await f.db.query('SELECT 1 FROM pg_policies WHERE tablename=$1 AND policyname=$2',[table,'ue_v2_system_select'])).rows.length)await f.db.exec(`CREATE POLICY ue_v2_system_select ON ${table} FOR SELECT TO union_eyes_system USING (true)`)
  }
  // Canonical system audit authority (audit_logs requiredSystemPrivileges SELECT, INSERT, UPDATE; ue_v2_system_insert WITH CHECK (true)).
  await f.db.exec('GRANT INSERT ON audit_logs TO union_eyes_system')
  if((await f.db.query("SELECT relrowsecurity FROM pg_class WHERE oid='public.audit_logs'::regclass")).rows[0]?.relrowsecurity&&!(await f.db.query("SELECT 1 FROM pg_policies WHERE tablename='audit_logs' AND policyname='ue_v2_system_insert'")).rows.length)
   await f.db.exec('CREATE POLICY ue_v2_system_insert ON audit_logs FOR INSERT TO union_eyes_system WITH CHECK (true)')
  await f.db.query(`UPDATE organizations SET name='Synthetic Local',display_name='Synthetic Local',organization_type='local',status='active',hierarchy_level=2,province_territory='ON',sectors='{manufacturing}',features_enabled='{grievances,deadlines}',subscription_tier='standard',settings=$2::jsonb,email=$3,phone=$4,member_count=4242 WHERE id=$1`,[f.org,JSON.stringify({timezone:'settings-value-sentinel',locale:'fr'}),SENTINELS[0],SENTINELS[1]])
  await f.db.query("INSERT INTO ingestion_batches(organization_id,status,private_payload,created_at) VALUES($1,'pending',$2,now()-interval '2 hours'),($1,'completed',$2,now()),($1,'odd-free-text-state',$2,now())",[f.org,SENTINELS[3]])
  await f.db.query("INSERT INTO notification_queue(id,organization_id,status,payload,error_message,created_at) VALUES(gen_random_uuid(),$1,'failed',$2::jsonb,'error-text',now()),(gen_random_uuid(),$1,'retrying',$2::jsonb,null,now())",[f.org,JSON.stringify({member:SENTINELS[4]})])
  await f.db.query("INSERT INTO ue_integration_inbound_deliveries(organization_id,status,payload) VALUES($1,'pending',$2::jsonb)",[f.org,JSON.stringify({x:SENTINELS[5]})])
  expiring=await liveGrant()
 },60000)
 it('answers configuration and queue metadata only, with both audit records written in the read\'s transaction',async()=>{
  const grant=await liveGrant()
  const view=await readSupportView(actor(),f.org,grant)
  expect(view).toMatchObject({organizationId:f.org,grantId:grant,purpose:'operational_diagnostics',projection:SUPPORT_VIEW_PROJECTION,serviceHealth:'not_assessed',
   organization:{id:f.org,name:'Synthetic Local',organizationType:'local',status:'active',sectors:['manufacturing'],featuresEnabled:['grievances','deadlines'],subscriptionTier:'standard',configuredSettingKeys:['locale','timezone']},
   queues:{ingestionBatches:{states:{pending:1,completed:1,unrecognized:1}},notificationQueue:{states:{failed:1,retrying:1}},inboundIntegrationDeliveries:{states:{pending:1}}}})
  expect(view.queues.ingestionBatches.oldestOpenAt).not.toBeNull()
  const text=JSON.stringify(view)
  for(const value of [...SENTINELS,f.caseId,f.member,'4242','error-text','odd-free-text-state'])expect(text).not.toContain(value)
  expect(Object.keys(view.organization).sort()).toEqual(['configuredSettingKeys','createdAt','displayName','featuresEnabled','hierarchyLevel','id','name','organizationType','parentId','provinceTerritory','sectors','status','subscriptionTier','updatedAt'])
  expect(await auditRows(grant)).toEqual(expect.arrayContaining([{organization_id:f.platform,action:'support_access.view.read',user_id:f.grantee,outcome:null},{organization_id:f.org,action:'support_access.view.read',user_id:f.grantee,outcome:null}]))
  expect(await auditRows(grant)).toHaveLength(2)
 })
 it('returns nothing and records no read when the mandatory audit cannot be written',async()=>{
  const grant=await liveGrant()
  port.failAudit=true
  await expect(readSupportView(actor(),f.org,grant)).rejects.toThrow('Controlled mandatory audit failure')
  expect(await auditRows(grant)).toEqual([])
 })
 it('is denied after revocation, and the refusal is recorded without a read',async()=>{
  const grant=await liveGrant()
  await revokeSupportAccess({organizationId:f.org,grantId:grant,revokedBy:'ops-admin'})
  await expect(readSupportView(actor(),f.org,grant)).rejects.toMatchObject({code:'FORBIDDEN'})
  expect(await auditRows(grant)).toEqual([{organization_id:f.platform,action:'support_access.view.denied',user_id:f.grantee,outcome:'failure'}])
 })
 it('refuses unauthorized callers: no platform mandate, a customer-bound session, another grantee, another organization, a legacy or unapproved grant',async()=>{
  const grant=await liveGrant()
  staff.refuse=true
  try{await expect(readSupportView(actor(),f.org,grant)).rejects.toMatchObject({code:'FORBIDDEN'})}finally{staff.refuse=false}
  await expect(readSupportView({organizationId:f.org,userId:f.grantee},f.org,grant)).rejects.toMatchObject({code:'FORBIDDEN'})
  await expect(readSupportView({organizationId:f.platform,userId:'support-reviewer'},f.org,grant)).rejects.toMatchObject({code:'FORBIDDEN'})
  await expect(readSupportView(actor(),randomUUID(),grant)).rejects.toMatchObject({code:'FORBIDDEN'})
  await expect(readSupportView(actor(),f.org,f.legacy)).rejects.toMatchObject({code:'FORBIDDEN'})
  const pending=await request()
  await expect(readSupportView(actor(),f.org,pending.id)).rejects.toMatchObject({code:'FORBIDDEN'})
  expect((await auditRows(grant)).filter(row=>row.action==='support_access.view.read')).toEqual([])
 })
 it('is denied once the grant expires on the database clock',async()=>{
  const [{expires_at}]=(await f.db.query<{expires_at:Date}>('SELECT expires_at FROM ue_support_access_grants WHERE id=$1',[expiring])).rows
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,new Date(expires_at).getTime()-Date.now()+1500)))
  expect((await f.db.query('SELECT expires_at<=clock_timestamp() AS over FROM ue_support_access_grants WHERE id=$1',[expiring])).rows[0]).toEqual({over:true})
  await expect(readSupportView(actor(),f.org,expiring)).rejects.toMatchObject({code:'FORBIDDEN'})
 },90000)
})
