/** Actual governance and scoped-support journey on a dedicated owned canonical clone; no institutional adoption. */
import { randomUUID, createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type pg from 'pg'
import { sql } from 'drizzle-orm'
import { insertOrganization } from './page-reads-seed'
import { seedDeclaredCanonicalActor } from './native-declared-actor'
import { assertOperationalOwnedClone } from './operational-owned-clone'
import {loadSupportGrantNativePolicies,installCurrentSupportAuditPrerequisites,installOperationalPreAuthWithPreservedOwner} from './support-grant-native-policy-context'
import {SUPPORT_GRANT_AUTHORITY_CATALOG_QUERY,supportGrantAuthorityViolations} from '../auth/support-grant-authority'
import { compileOperationalDiagnosticsSql } from '../auth/operational-controls-authority'
import { drizzleExecutor, kernelDeps } from '@/lib/authority/store/route-adapter'
import { draftIssuanceRule, requestRuleAdoption, activateIssuanceRule, issueMandate, requestIssuanceApproval, acceptInstrument, changeMandate } from '@/lib/authority/store/lifecycle'
import { recordApprovalDecision } from '@/lib/authority/store/mutations'
import type { SqlExecutor } from '@/lib/authority/store/executor'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { AUTHORITY_ISSUER_GUARDS } from '../auth/authority-issuer-guards'
import { inspectPhysicalGuards, planPhysicalGuards } from '../auth/physical-guard-catalog'
const URL=process.env.UE_GOVERNANCE_NATIVE_URL
// Set only when URL is an owned clone of a genuine pre-0110 canonical predecessor, over which the released
// 0110/0109/0080/0115 programmes are replayed. A canonical current clone already carries them from source.
const PREDECESSOR=process.env.UE_GOVERNANCE_PREDECESSOR==='1'
vi.mock('@/db/db',async()=>({db:(await import('./native-savepoint-harness')).ambientDb}))
vi.mock('@/db',async()=>({db:(await import('./native-savepoint-harness')).ambientDb}))
vi.mock('@/lib/db/with-rls-context',async()=>(await import('./native-savepoint-harness')).contextModule)
const {savepointHarness}=await import('./native-savepoint-harness')
const support=await import('@/lib/support-access/support-access-service')
const {readSupportDiagnostics}=await import('@/lib/support-access/support-diagnostics')
describe.skipIf(!URL)('actual platform-kind governance on an owned canonical PostgreSQL clone',()=>{
 const PLATFORM='00000000-0000-0000-0000-000000000000',tag=`kind${randomUUID().slice(0,8)}`,tenant=randomUUID()
 const issuer=`issuer-${tag}`,first=`first-${tag}`,second=`second-${tag}`,holder=`holder-${tag}`,customer=`admin-${tag}`,reviewer=`reviewer-${tag}`
 let admin:pg.Client
 let priorDatabaseOwner:string|undefined,databaseName:string|undefined
 const as=<T>(actor:string,work:(tx:SqlExecutor)=>Promise<T>)=>savepointHarness.context('union_eyes_runtime',PLATFORM,actor,tx=>work(drizzleExecutor(tx as unknown as RLSTx)))
 const product=(grantId:string)=>savepointHarness.asCaller(holder,()=>savepointHarness.asCanonicalRequest(holder,PLATFORM,()=>readSupportDiagnostics({organizationId:PLATFORM,userId:holder},tenant,grantId)))
 beforeAll(async()=>{
  if(process.env.UE_CANONICAL_BOOTSTRAP_V2!=='1')throw new Error('Canonical mode is required')
  assertOperationalOwnedClone(URL!)
  admin=await savepointHarness.start(URL!)
  const sourceContext=await loadSupportGrantNativePolicies()
  const topology=(await admin.query('SELECT current_database() AS name,pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname=current_database()')).rows[0]
  databaseName=String(topology.name);priorDatabaseOwner=String(topology.owner)
  if(!/^ue_native_[A-Za-z0-9_]+$/.test(databaseName))throw Error('Owned randomized clone required before declared canonical owner handoff')
  await admin.query('ALTER DATABASE "'+databaseName+'" OWNER TO ue_v2_owner')
  // Exact preserving migration applies before the source-owned verifier is asked to admit its new body.
  if(PREDECESSOR){
  await admin.query('BEGIN')
  try{
   await admin.query(readFileSync(resolve(__dirname,'../migrations-platform/0110_authority_platform_kind_parity.sql'),'utf8'))
   await installOperationalPreAuthWithPreservedOwner(admin)
   await admin.query(compileOperationalDiagnosticsSql())
   await admin.query(readFileSync(resolve(__dirname,'../migrations-cache/0080_operational_controls_rls_closure.sql'),'utf8'))
   await admin.query('SET LOCAL ROLE ue_v2_owner')
   await admin.query(readFileSync(resolve(__dirname,'../migrations-platform/0115_support_grant_authority_closure.sql'),'utf8'))
   await admin.query('RESET ROLE')
   for(const statement of sourceContext.forwardActivationStatements)await admin.query(statement)
   for(const statement of sourceContext.forwardAdditionalStatements)await admin.query(statement)
   await installCurrentSupportAuditPrerequisites(admin,sourceContext)
   expect(await supportGrantAuthorityViolations((await admin.query(SUPPORT_GRANT_AUTHORITY_CATALOG_QUERY)).rows,sourceContext.policies,sourceContext.ownerTopology,sourceContext.programmes)).toEqual([])
   await admin.query('COMMIT')
  }catch(error){await admin.query('ROLLBACK');throw error}
  }else{
   // The canonical installer compiled this increment from current source; nothing released is replayed over it.
   expect(await supportGrantAuthorityViolations((await admin.query(SUPPORT_GRANT_AUTHORITY_CATALOG_QUERY)).rows,sourceContext.policies,sourceContext.ownerTopology,sourceContext.programmes)).toEqual([])
  }
  if(!(await admin.query('SELECT id FROM organizations WHERE id=$1',[PLATFORM])).rowCount)await insertOrganization(admin,tag,{id:PLATFORM,name:`Synthetic platform ${tag}`})
  await insertOrganization(admin,tag,{id:tenant,name:`Synthetic diagnostic tenant ${tag}`})
  for(const [user,role,org] of [[issuer,'executive',PLATFORM],[first,'executive',PLATFORM],[second,'executive',PLATFORM],[holder,'officer',PLATFORM],[customer,'admin',tenant],[reviewer,'admin',tenant]]){
   await seedDeclaredCanonicalActor(admin,user,org,role,{systemAdmin:org===PLATFORM})
   await savepointHarness.declare(user,org,role)
  }
 },180000)
 afterAll(async()=>{
  try{if(admin&&databaseName&&priorDatabaseOwner)await admin.query('ALTER DATABASE "'+databaseName+'" OWNER TO "'+priorDatabaseOwner.replaceAll('"','""')+'"')}
  finally{await admin?.end();await savepointHarness.stop()}
 })
 const adopt=async(operation:'issue'|'suspend'|'revoke')=>{
  const id=await as(issuer,tx=>draftIssuanceRule(tx,kernelDeps,{organizationId:PLATFORM,domain:'platform_staff',operation,issuerCapacities:['executive'],allowedPowers:operation==='issue'?['platform.organization.manage']:[],maxTermDays:operation==='issue'?1:null,requiresAcceptance:operation==='issue',requiredIndependentApprovals:operation==='issue'?1:0,draftedBy:issuer,sourceInstrument:'Synthetic local fixture; no institutional adoption'}))
  const request=await as(issuer,tx=>requestRuleAdoption(tx,kernelDeps,{organizationId:PLATFORM,ruleId:id,actorUserId:issuer,sourceInstrument:'Synthetic local source only',namedApproverIds:[first,second]}))
  for(const approver of [first,second])await as(approver,tx=>recordApprovalDecision(tx,kernelDeps,{organizationId:PLATFORM,approvalRequestId:request,approverUserId:approver,decision:'approved'}))
  await as(issuer,tx=>activateIssuanceRule(tx,kernelDeps,{organizationId:PLATFORM,ruleId:id,actorUserId:issuer,approvalRequestId:request}))
 }
 it.skipIf(!PREDECESSOR)('admits the exact repaired issuer programme without changing its owner, ACL, invoker status or trigger contract',async()=>{
  const execute=async(statement:string)=>(await admin.query(statement)).rows
  // This fixture executes immutable0110 on the genuine predecessor. Its
  // postimage must be that released programme, not a later current compiler
  // body. Current-body installation/upgrade is a separate mandatory proof.
  const historical=readFileSync(resolve(__dirname,'../migrations-platform/0110_authority_platform_kind_parity.sql'),'utf8')
  expect(createHash('sha256').update(historical).digest('hex')).toBe('33d1cdfcb0a74d5640ecf78aabf68ca2af6eebd5efeaacd90840979ccf78eeb6')
  const bodies=[...historical.matchAll(/\$issuer_body\$([\s\S]*?)\$issuer_body\$/g)]
  expect(bodies).toHaveLength(1)
  const body=bodies[0][1]
  const historicalContract={...AUTHORITY_ISSUER_GUARDS,functions:AUTHORITY_ISSUER_GUARDS.functions.map(fn=>({...fn,body}))}
  expect(planPhysicalGuards(historicalContract,await inspectPhysicalGuards(historicalContract,execute)).statements).toEqual([])
  expect((await admin.query(`SELECT prosrc FROM pg_proc WHERE oid='public.ue_authority_guard_issuer()'::regprocedure`)).rows[0].prosrc).toBe(body)
 })
 it('requires actual independent adoption, issuance approval, acceptance, live powers and tenant purpose consent before a staff diagnostic read',async()=>{
  const grant=await savepointHarness.asCaller(customer,()=>support.requestSupportAccess({organizationId:tenant,requestedBy:customer,granteeUserId:holder,reason:'Synthetic local aggregate diagnostic proof',durationMinutes:30,purpose:'operational_diagnostics'}))
  await savepointHarness.asCaller(reviewer,()=>support.decideSupportAccess({organizationId:tenant,grantId:grant.id,decidedBy:reviewer,decision:'approve'}))
  await expect(product(grant.id)).rejects.toBeTruthy()
  await adopt('issue')
  const id=randomUUID(),input={id,organizationId:PLATFORM,issuerUserId:issuer,holderUserId:holder,kind:'platform_staff' as const,powers:['platform.organization.manage'],scope:{},sourceInstrument:'Synthetic local staff appointment; no live governance',effectiveAt:new Date(Date.now()-60000),expiresAt:new Date(Date.now()+3600000)}
  await expect(as(issuer,tx=>issueMandate(tx,kernelDeps,input))).rejects.toThrow(/APPROVAL/)
  const request=await as(issuer,tx=>requestIssuanceApproval(tx,kernelDeps,{...input,instrumentId:id,namedApproverIds:[first]}))
  await as(first,tx=>recordApprovalDecision(tx,kernelDeps,{organizationId:PLATFORM,approvalRequestId:request,approverUserId:first,decision:'approved'}))
  await as(issuer,tx=>issueMandate(tx,kernelDeps,{...input,approvalRequestId:request}))
  await expect(product(grant.id)).rejects.toBeTruthy()
  await as(holder,tx=>acceptInstrument(tx,{organizationId:PLATFORM,instrumentType:'mandate',instrumentId:id,holderUserId:holder}))
  await admin.query(`INSERT INTO ingestion_batches(organization_id,source_system,status,error_summary,metadata) VALUES($1,'PRIVATE-SOURCE','failed','["PRIVATE-HEALTH-DATA"]'::jsonb,'{"member":"PRIVATE-MEMBER"}'::jsonb)`,[tenant])
  const snapshot=await product(grant.id)
  expect(snapshot).toMatchObject({organizationId:tenant,grantId:grant.id,serviceHealth:'not_assessed',ingestionBatchStates:{failed:1}})
  expect(JSON.stringify(snapshot)).not.toMatch(/PRIVATE-/)
  await expect(savepointHarness.context('union_eyes_runtime',PLATFORM,holder,tx=>tx.execute(sql`SELECT public.ue_support_diagnostic_snapshot(${randomUUID()}::uuid,${grant.id}::uuid)`))).rejects.toBeTruthy()
  await adopt('suspend')
  await as(issuer,tx=>changeMandate(tx,kernelDeps,{organizationId:PLATFORM,issuerUserId:issuer,mandateId:id,change:'suspend'}))
  await expect(product(grant.id)).rejects.toBeTruthy()
  await as(issuer,tx=>changeMandate(tx,kernelDeps,{organizationId:PLATFORM,issuerUserId:issuer,mandateId:id,change:'resume'}))
  expect(await product(grant.id)).toMatchObject({grantId:grant.id})
  await adopt('revoke')
  await as(issuer,tx=>changeMandate(tx,kernelDeps,{organizationId:PLATFORM,issuerUserId:issuer,mandateId:id,change:'revoke'}))
  await expect(product(grant.id)).rejects.toBeTruthy()
  expect((await admin.query(`SELECT count(*)::int AS uncovered FROM ue_authority_events e WHERE e.organization_id=$1 AND NOT EXISTS(SELECT FROM audit_logs a WHERE a.organization_id=e.organization_id AND a.created_at>=e.occurred_at AND (a.details->'authorityEventIds')?e.id::text)`,[PLATFORM])).rows).toEqual([{uncovered:0}])
  const audit=await admin.query(`SELECT organization_id,details FROM audit_logs WHERE action='support_access.diagnostics.read' AND user_id=$1`,[holder])
  expect(audit.rows.length).toBeGreaterThan(0)
  for(const row of audit.rows)expect(row).toMatchObject({organization_id:PLATFORM,details:{executionOrganizationId:PLATFORM,targetOrganizationId:tenant,grantId:grant.id}})
 },180000)
})
