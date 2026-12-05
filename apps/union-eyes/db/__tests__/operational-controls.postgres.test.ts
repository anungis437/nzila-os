/** Prospective operational increment on an explicitly owned disposable canonical clone.
 * Never point this suite at the shared baseline: it applies unregistered forward SQL only to its dedicated clone. */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { sql } from 'drizzle-orm'
import type pg from 'pg'
import { insertOrganization,insertMember } from './page-reads-seed'
import { seedDeclaredCanonicalActor } from './native-declared-actor'
import { assertOperationalOwnedClone } from './operational-owned-clone'
import {loadSupportGrantNativePolicies,installCurrentSupportAuditPrerequisites,installOperationalPreAuthWithPreservedOwner} from './support-grant-native-policy-context'
import {SUPPORT_GRANT_AUTHORITY_CATALOG_QUERY,supportGrantAuthorityViolations} from '../auth/support-grant-authority'
import type {SupportGrantOwnerTopology} from '../auth/support-grant-authority'
import type {CurrentPolicyDescriptor} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import { compileOperationalDiagnosticsSql } from '../auth/operational-controls-authority'
// Server admission is real; the browser-only renderer is outside this native SQL/server proof.
// Auth transport answers the actor already verified by the real native gateway/session request scope.
vi.mock('@nzila/platform-auth/entra/server',()=>({auth:async()=>({userId:(await import('@/lib/auth/canonical-request-scope')).currentCanonicalRequest()?.profile.userId??null}),currentUser:async()=>null}))
vi.mock('@/components/operations/operational-controls',()=>({OperationalControls:()=>null}))
const URL = process.env.UE_OPERATIONAL_NATIVE_URL
// Set only when URL is an owned clone of a genuine pre-0109 canonical predecessor. The released
// 0109/0080/0110/0115 programmes are then replayed over retained legacy grants; on a canonical
// current clone they are already installed from source and legacy (unversioned) grants cannot exist.
const PREDECESSOR = process.env.UE_OPERATIONAL_PREDECESSOR === '1'
vi.mock('@/db/db', async () => ({ db: (await import('./native-savepoint-harness')).ambientDb }))
vi.mock('@/db', async () => ({ db: (await import('./native-savepoint-harness')).ambientDb }))
vi.mock(
  '@/lib/db/with-rls-context',
  async () => (await import('./native-savepoint-harness')).contextModule,
)
const auditState = vi.hoisted(() => ({ fail: false }))
const contentionState=vi.hoisted(()=>({afterAdministrator:null as null|(()=>Promise<void>)}))
vi.mock('@/lib/operations/control-authority',async()=>{
 const actual=await vi.importActual<typeof import('@/lib/operations/control-authority')>('@/lib/operations/control-authority')
 return {...actual,requireOperationalAdministrator:async(...args:Parameters<typeof actual.requireOperationalAdministrator>)=>{await actual.requireOperationalAdministrator(...args);const hook=contentionState.afterAdministrator;if(hook){contentionState.afterAdministrator=null;await hook()}}}
})
vi.mock('@/lib/audit/atomic-audit', async () => {
  const actual = await vi.importActual<typeof import('@/lib/audit/atomic-audit')>(
    '@/lib/audit/atomic-audit',
  )
  return {
    persistAtomicAudit: async (...args: Parameters<typeof actual.persistAtomicAudit>) => {
      if (auditState.fail) {
        auditState.fail = false
        throw new Error('controlled audit failure')
      }
      return actual.persistAtomicAudit(...args)
    },
  }
})
const { savepointHarness } = await import('./native-savepoint-harness')
const incidents = await import('@/lib/operations/incident-control')
const support = await import('@/lib/support-access/support-access-service')
const alerts = await import('@/services/observability/realtime-alerting-service')
const { persistAtomicAudit } = await import('@/lib/audit/atomic-audit')
const RUNTIME = 'union_eyes_runtime',
  PLATFORM = '00000000-0000-0000-0000-000000000000'
function postgresCause(error:unknown):{code?:string;message?:string}{
 let current=error as {code?:string;message?:string;cause?:unknown}
 while(current?.cause)current=current.cause as typeof current
 return {code:current?.code,message:current?.message}
}
async function postgresRefusal(operation:Promise<unknown>,code:string,message:string){
 let failure:unknown
 try{await operation}catch(error){failure=error}
 expect(failure,'The protected operation must fail').toBeTruthy()
 expect(postgresCause(failure)).toMatchObject({code,message:expect.stringContaining(message)})
}
describe.skipIf(!URL)('operational controls on a dedicated real canonical PostgreSQL clone', () => {
  const tag = `ops${randomUUID().slice(0, 8)}`,
    ORG_A = randomUUID(),
    ORG_B = randomUUID(),
    ADMIN = `admin-${tag}`,
    SECOND = `review-${tag}`,
    OTHER = `other-${tag}`,
    STAFF = `platform-${tag}`
  const actor = { organizationId: ORG_A, userId: ADMIN }
  let admin: pg.Client
  let sourcePolicies:CurrentPolicyDescriptor[]
  let sourceProgrammes:readonly string[]
  let expectedTopology:SupportGrantOwnerTopology
  const retainedMalformed=randomUUID(),retainedFinite=randomUUID(),retainedPending=randomUUID()
  const context = <T>(
    userId: string,
    organizationId: string,
    work: (tx: import('@/lib/db/with-rls-context').RLSTx) => Promise<T>,
  ) => savepointHarness.context<T>(RUNTIME, organizationId, userId, work as never)
  beforeAll(async () => {
    if (process.env.UE_CANONICAL_BOOTSTRAP_V2 !== '1')
      throw new Error('This proof requires canonical V2 context')
    assertOperationalOwnedClone(URL!)
    admin = await savepointHarness.start(URL!)
    const sourceContext=await loadSupportGrantNativePolicies()
    sourcePolicies=[...sourceContext.policies]
    sourceProgrammes=sourceContext.programmes
    const declaredOperator=decodeURIComponent(new globalThis.URL(URL!).username)
    // A canonical clone is created OWNER ue_v2_owner, exactly the declared source topology; a predecessor
    // fixture keeps its operator as database owner and its own schema CREATE holder.
    expectedTopology=PREDECESSOR?{...sourceContext.ownerTopology,databaseOwner:declaredOperator,ownerPublicCreate:sourceContext.ownerTopology.acl.some(a=>['ue_v2_owner','PUBLIC'].includes(a.role)&&a.privilege==='CREATE')}:sourceContext.ownerTopology
    expect(declaredOperator).not.toBe('ue_v2_owner')
    await insertOrganization(admin, tag, { id: ORG_A, name: `Operational Alpha ${tag}` })
    await insertOrganization(admin, tag, { id: ORG_B, name: `Operational Beta ${tag}` })
    if (!(await admin.query('SELECT id FROM organizations WHERE id=$1', [PLATFORM])).rowCount)
      await insertOrganization(admin, tag, { id: PLATFORM, name: `Platform ${tag}` })
    if (PREDECESSOR) {
    // Genuine historical source epoch: parent0100, before0109/0115 protection exists. No guard is disabled.
    await admin.query(`INSERT INTO ue_support_access_grants(id,organization_id,grantee_user_id,requested_by,reason,duration_minutes,status,decided_by,created_at,decided_at,expires_at)
      VALUES($1,$2,$3,'retained-requester','Retained source0100 malformed grant',30,'approved','retained-decider','-infinity',now()-interval '1 hour','infinity')`,[retainedMalformed,ORG_A,STAFF])
    await admin.query('BEGIN')
    let constructorStage='pre-auth-owner'
    try {
      await installOperationalPreAuthWithPreservedOwner(admin)
      constructorStage='complete-marked-post-auth-programme'
      await admin.query(compileOperationalDiagnosticsSql())
      constructorStage='complete-scoped-0080'
      await admin.query(
        readFileSync(
          resolve(__dirname, '../migrations-cache/0080_operational_controls_rls_closure.sql'),
          'utf8',
        ),
      )
      constructorStage='whole-preserving-0110'
      await admin.query(readFileSync(resolve(__dirname,'../migrations-platform/0110_authority_platform_kind_parity.sql'),'utf8'))
      await admin.query(`INSERT INTO ue_support_access_grants(id,organization_id,grantee_user_id,requested_by,reason,duration_minutes,status,decided_by,created_at,decided_at,expires_at,purpose)
        VALUES($1,$2,$3,'retained-requester','Retained finite unverified grant',30,'approved','retained-decider',now()-interval '1 minute',now(),now()+interval '29 minutes','operational_diagnostics')`,[retainedFinite,ORG_A,STAFF])
      await admin.query(`INSERT INTO ue_support_access_grants(id,organization_id,grantee_user_id,requested_by,reason,duration_minutes,purpose) VALUES($1,$2,$3,'retained-requester','Retained pending request',30,'operational_diagnostics')`,[retainedPending,ORG_A,STAFF])
      const retained=(await admin.query('SELECT id,md5(to_jsonb(g)::text) AS hash FROM ue_support_access_grants g ORDER BY id')).rows
      constructorStage='whole-preserving-0115'
      await admin.query(readFileSync(resolve(__dirname,'../migrations-platform/0115_support_grant_authority_closure.sql'),'utf8'))
      expect((await admin.query("SELECT id,md5((to_jsonb(g)-'authority_protocol_version')::text) AS hash FROM ue_support_access_grants g ORDER BY id")).rows).toEqual(retained)
      constructorStage='exact-source-scoped-activation-and-six-policy-delta'
      for(const statement of sourceContext.forwardActivationStatements)await admin.query(statement)
      for(const statement of sourceContext.forwardAdditionalStatements)await admin.query(statement)
      constructorStage='current-shared-audit-policy-prerequisites'
      await installCurrentSupportAuditPrerequisites(admin,sourceContext)
      constructorStage='full-final-source-admission'
      expect(await supportGrantAuthorityViolations((await admin.query(SUPPORT_GRANT_AUTHORITY_CATALOG_QUERY)).rows,sourcePolicies,expectedTopology,sourceProgrammes)).toEqual([])
      await admin.query('COMMIT')
    } catch (error) {
      await admin.query('ROLLBACK')
      throw new Error(`Operational actual constructor refused at ${constructorStage}`,{cause:error})
    }
    } else {
      // The canonical installer already compiled this increment from current source, so no released
      // programme is replayed over it: the clone must admit the exact whole six-table source as installed.
      expect(await supportGrantAuthorityViolations((await admin.query(SUPPORT_GRANT_AUTHORITY_CATALOG_QUERY)).rows,sourcePolicies,expectedTopology,sourceProgrammes)).toEqual([])
    }
    await savepointHarness.declareCaller(ADMIN, ORG_A, 'admin')
    await savepointHarness.declare(SECOND, ORG_A, 'admin')
    await savepointHarness.declare(OTHER, ORG_B, 'admin')
    await seedDeclaredCanonicalActor(admin, STAFF, PLATFORM, 'executive', { systemAdmin: true })
    await savepointHarness.declare(STAFF, PLATFORM, 'executive')
    await seedDeclaredCanonicalActor(admin, `officer-${tag}`, PLATFORM, 'officer', {
      systemAdmin: true,
    })
    await savepointHarness.declare(`officer-${tag}`, PLATFORM, 'officer')
    for (const role of ['system_admin', 'platform_lead']) {
      const userId = `${role}-${tag}`
      await seedDeclaredCanonicalActor(admin, userId, ORG_A, role, { systemAdmin: true })
      await savepointHarness.declare(userId, ORG_A, role)
    }
  }, 180000)
  afterAll(async () => {
    await admin?.end()
    await savepointHarness.stop()
  })
  const create = (kind: 'operational' | 'privacy' = 'operational', nonce = randomUUID()) =>
    context(ADMIN, ORG_A, (tx) =>
      incidents.createOperationalIncident(tx, actor, {
        kind,
        clientRequestId: nonce,
        summary: 'Controlled synthetic incident',
        severity: 'high',
      }),
    ) as Promise<Awaited<ReturnType<typeof incidents.createOperationalIncident>>>
  it('admits all current operational functions, helper preimages, private grants, policies and pre-auth trigger attachments', async () => {
    expect(await supportGrantAuthorityViolations((await admin.query(SUPPORT_GRANT_AUTHORITY_CATALOG_QUERY)).rows,sourcePolicies,expectedTopology,sourceProgrammes)).toEqual([])
  })
  const granted = async (purpose: 'operational_diagnostics' | null = 'operational_diagnostics',durationMinutes=30) => {
    const grant = await savepointHarness.asCaller(ADMIN, () =>
      support.requestSupportAccess({
        organizationId: ORG_A,
        requestedBy: ADMIN,
        granteeUserId: STAFF,
        reason: 'Controlled aggregate operational diagnostics',
        durationMinutes,
        ...(purpose ? { purpose } : {}),
      }),
    )
    await savepointHarness.asCaller(SECOND, () =>
      support.decideSupportAccess({
        organizationId: ORG_A,
        grantId: grant.id,
        decidedBy: SECOND,
        decision: 'approve',
      }),
    )
    return grant
  }
  it('FORCE RLS protects incidents from foreign tenants and SYSTEM has no incident policy', async () => {
    const created = await create()
    const foreign = await context(OTHER, ORG_B, (tx) =>
      tx.execute(
        sql`SELECT id FROM ue_operational_incidents WHERE id=${created.incident.id}::uuid`,
      ),
    )
    expect(foreign).toHaveLength(0)
    await expect(
      context(OTHER, ORG_B, (tx) =>
        tx.execute(sql`INSERT INTO ue_operational_incidents(id,organization_id,kind,summary,severity,owner_user_id,created_by,client_request_id,request_hash)
   VALUES(gen_random_uuid(),${ORG_A}::uuid,'operational','Cross tenant injection','high',${OTHER},${OTHER},gen_random_uuid(),repeat('a',64))`),
      ),
    ).rejects.toBeTruthy()
    const posture = (
      await admin.query(
        "SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='ue_operational_incidents'::regclass",
      )
    ).rows[0]
    expect(posture).toEqual({ relrowsecurity: true, relforcerowsecurity: true })
    expect(
      (
        await admin.query(
          "SELECT schemaname,tablename,policyname,permissive,roles::text[] AS roles,cmd,qual,with_check FROM pg_policies WHERE tablename='ue_operational_incidents' AND roles @> ARRAY['union_eyes_system']::name[]",
        )
      ).rows,
    ).toHaveLength(0)
  })
  it('restricts incident reads and intake beside broad generic policies and rejects nonfinite support windows', async () => {
    await admin.query(`CREATE POLICY ue_native_operational_broad_select ON ue_operational_incidents FOR SELECT TO union_eyes_runtime USING(true);
      CREATE POLICY ue_native_operational_broad_insert ON ue_operational_incidents FOR INSERT TO union_eyes_runtime WITH CHECK(true);
      CREATE POLICY ue_native_operational_broad_update ON ue_operational_incidents FOR UPDATE TO union_eyes_runtime USING(true) WITH CHECK(true)`)
    try {
      const record = await create()
      for (const role of ['system_admin','platform_lead']) {
        const nonadmin = `${role}-${tag}`
        expect(await context(nonadmin,ORG_A,tx=>tx.execute(sql`SELECT id FROM ue_operational_incidents WHERE id=${record.incident.id}::uuid`))).toHaveLength(0)
        await expect(context(nonadmin,ORG_A,tx=>tx.execute(sql`INSERT INTO ue_operational_incidents(id,organization_id,kind,summary,severity,owner_user_id,created_by,client_request_id,request_hash)
          VALUES(gen_random_uuid(),${ORG_A}::uuid,'operational','Unauthorized broad policy intake','high',${nonadmin},${nonadmin},gen_random_uuid(),repeat('a',64))`))).rejects.toBeTruthy()
      }
      await expect(context(ADMIN,ORG_A,tx=>tx.execute(sql`INSERT INTO ue_operational_incidents(id,organization_id,kind,summary,severity,owner_user_id,created_by,client_request_id,request_hash)
        VALUES(gen_random_uuid(),${ORG_A}::uuid,'operational','Forged provenance with broad policy','high',${ADMIN},${OTHER},gen_random_uuid(),repeat('a',64))`))).rejects.toBeTruthy()
      expect(await context(ADMIN,ORG_A,tx=>tx.execute(sql`SELECT id FROM ue_operational_incidents WHERE id=${record.incident.id}::uuid`))).toHaveLength(1)
      expect((await admin.query("SELECT action FROM audit_logs WHERE organization_id=$1 AND resource_id=$2 AND action='operations.incident.created'",[ORG_A,record.incident.id])).rows).toHaveLength(1)
      expect(await supportGrantAuthorityViolations((await admin.query(SUPPORT_GRANT_AUTHORITY_CATALOG_QUERY)).rows,sourcePolicies,expectedTopology,sourceProgrammes)).toContain('complete source policy geometry or body differs')
    } finally {
      await admin.query('DROP POLICY ue_native_operational_broad_select ON ue_operational_incidents;DROP POLICY ue_native_operational_broad_insert ON ue_operational_incidents;DROP POLICY ue_native_operational_broad_update ON ue_operational_incidents')
    }
    const before=(await admin.query("SELECT (SELECT count(*)::int FROM ue_support_access_grants) AS grants,(SELECT count(*)::int FROM audit_logs WHERE resource_type='ue_support_access_grants') AS audits")).rows
    for(const created of ['infinity','-infinity'])await postgresRefusal(context(ADMIN,ORG_A,tx=>tx.execute(sql`INSERT INTO ue_support_access_grants(id,organization_id,grantee_user_id,requested_by,reason,duration_minutes,status,created_at,purpose)
      VALUES(gen_random_uuid(),${ORG_A}::uuid,${STAFF},${ADMIN},'Controlled finite window denial',1,'requested',${created}::timestamptz,'operational_diagnostics')`)),'23514','FINITE_COHERENT_SUPPORT_WINDOW_REQUIRED')
    expect((await admin.query("SELECT (SELECT count(*)::int FROM ue_support_access_grants) AS grants,(SELECT count(*)::int FROM audit_logs WHERE resource_type='ue_support_access_grants') AS audits")).rows).toEqual(before)
  })
  it('concurrent duplicate requests converge and concurrent version updates admit one winner', async () => {
    const nonce = randomUUID(),
      [a, b] = await Promise.all([create('operational', nonce), create('operational', nonce)])
    expect(a.incident.id).toBe(b.incident.id)
    expect([a.duplicate, b.duplicate].sort()).toEqual([false, true])
    const changed = await Promise.allSettled(
      [0, 1].map(() =>
        context(ADMIN, ORG_A, (tx) =>
          incidents.changeOperationalIncident(tx, actor, a.incident.id, {
            action: 'contain',
            expectedVersion: 1,
            evidence: 'Controlled containment evidence',
          }),
        ),
      ),
    )
    expect(changed.filter((row) => row.status === 'fulfilled')).toHaveLength(1)
    expect(changed.filter((row) => row.status === 'rejected')).toHaveLength(1)
  })
  it('denies raw member/customer platform titles and actor/provenance forgery beside existing generic tenant policies',async()=>{
    const member=`member-${tag}`
    await savepointHarness.declare(member,ORG_A,'member')
    const approved=await granted()
    const before=(await admin.query("SELECT (SELECT count(*)::int FROM ue_support_access_grants) AS grants,(SELECT count(*)::int FROM audit_logs WHERE resource_type='ue_support_access_grants') AS audits")).rows
    const raw=(user:string,requestedBy=user,marker:number|null=null)=>context(user,ORG_A,tx=>tx.execute(sql`INSERT INTO ue_support_access_grants(id,organization_id,grantee_user_id,requested_by,reason,duration_minutes,purpose,status,authority_protocol_version)
      VALUES(gen_random_uuid(),${ORG_A}::uuid,${STAFF},${requestedBy},'Controlled raw consent regression',1,'operational_diagnostics','requested',${marker})`))
    for(const user of [member,`system_admin-${tag}`,`platform_lead-${tag}`]){
      expect(await context(user,ORG_A,tx=>tx.execute(sql`SELECT id FROM ue_support_access_grants`))).toHaveLength(0)
      expect(await context(user,ORG_A,tx=>tx.execute(sql`UPDATE ue_support_access_grants SET status='revoked',revoked_by=${user} WHERE id=${approved.id}::uuid RETURNING id`))).toHaveLength(0)
      await expect(raw(user)).rejects.toBeTruthy()
    }
    await context(member,ORG_A,async tx=>{
      await tx.execute(sql`SELECT set_config('app.current_user_id',${ADMIN},true)`)
      expect(await tx.execute(sql`SELECT id FROM ue_support_access_grants`)).toHaveLength(0)
      expect(await tx.execute(sql`UPDATE ue_support_access_grants SET status='revoked',revoked_by=${ADMIN} WHERE id=${approved.id}::uuid RETURNING id`)).toHaveLength(0)
    })
    expect((await admin.query('SELECT status FROM ue_support_access_grants WHERE id=$1',[approved.id])).rows).toEqual([{status:'approved'}])
    await expect(raw(ADMIN,SECOND)).rejects.toBeTruthy()
    await expect(raw(ADMIN,ADMIN,1)).rejects.toBeTruthy()
    await postgresRefusal(raw(ADMIN),'23514','SUPPORT_GRANT_ATOMIC_AUDIT_REQUIRED')
    expect((await admin.query("SELECT (SELECT count(*)::int FROM ue_support_access_grants) AS grants,(SELECT count(*)::int FROM audit_logs WHERE resource_type='ue_support_access_grants') AS audits")).rows).toEqual(before)
    const {NextRequest}=await import('next/server'),route=await import('@/app/api/admin/support-access/route')
    const request=()=>new NextRequest('http://localhost/api/admin/support-access',{method:'POST',headers:{'content-type':'application/json','x-ue-expected-organization':ORG_A},body:JSON.stringify({granteeUserId:STAFF,reason:'Actual authenticated support consent',durationMinutes:1,purpose:'operational_diagnostics'})})
    for(const user of [`system_admin-${tag}`,`platform_lead-${tag}`]){
      const response=await savepointHarness.asCaller(user,()=>savepointHarness.asCanonicalRequest(user,ORG_A,()=>route.POST(request())))
      expect(response.status).toBe(403)
    }
    const response=await savepointHarness.asCaller(ADMIN,()=>savepointHarness.asCanonicalRequest(ADMIN,ORG_A,()=>route.POST(request())))
    expect(response.status).toBe(201)
    const body=await response.json()
    expect((await admin.query('SELECT status,authority_protocol_version,requested_by FROM ue_support_access_grants WHERE id=$1',[body.data.id])).rows).toEqual([{status:'requested',authority_protocol_version:1,requested_by:ADMIN}])
    expect((await admin.query("SELECT action FROM audit_logs WHERE resource_id=$1 AND action='support_access.requested'",[body.data.id])).rows).toHaveLength(1)
  })
  it.skipIf(!PREDECESSOR)('retains legacy unverified evidence, refuses diagnostic promotion and supports audited malformed revocation/retained denial',async()=>{
    for(const id of [retainedMalformed,retainedFinite]){
      await expect(context(STAFF,PLATFORM,tx=>tx.execute(sql`SELECT ue_support_diagnostic_snapshot(${ORG_A}::uuid,${id}::uuid)`))).rejects.toBeTruthy()
      const original=(await admin.query('SELECT created_at::text,expires_at::text,decided_by,authority_protocol_version FROM ue_support_access_grants WHERE id=$1',[id])).rows
      expect(await savepointHarness.asCaller(ADMIN,()=>support.revokeSupportAccess({organizationId:ORG_A,grantId:id,revokedBy:ADMIN}))).toMatchObject({status:'revoked',authorityProtocolVersion:null})
      expect((await admin.query('SELECT created_at::text,expires_at::text,decided_by,authority_protocol_version FROM ue_support_access_grants WHERE id=$1',[id])).rows).toEqual(original)
    }
    await expect(savepointHarness.asCaller(SECOND,()=>support.decideSupportAccess({organizationId:ORG_A,grantId:retainedPending,decidedBy:SECOND,decision:'approve'}))).rejects.toMatchObject({code:'NOT_IMPLEMENTED'})
    expect(await savepointHarness.asCaller(SECOND,()=>support.decideSupportAccess({organizationId:ORG_A,grantId:retainedPending,decidedBy:SECOND,decision:'deny'}))).toMatchObject({status:'denied',authorityProtocolVersion:null})
  })
  it('serializes actual concurrent approvals to one decision and rolls back a denied decision without its mandatory audit',async()=>{
    const third=`third-${tag}`;await savepointHarness.declare(third,ORG_A,'president')
    const request=()=>savepointHarness.asCaller(ADMIN,()=>support.requestSupportAccess({organizationId:ORG_A,requestedBy:ADMIN,granteeUserId:STAFF,reason:'Controlled concurrent consent',durationMinutes:1,purpose:'operational_diagnostics'}))
    const grant=await request()
    const decisions=await Promise.allSettled([SECOND,third].map(decidedBy=>savepointHarness.asCaller(decidedBy,()=>support.decideSupportAccess({organizationId:ORG_A,grantId:grant.id,decidedBy,decision:'approve'}))))
    expect(decisions.filter(row=>row.status==='fulfilled')).toHaveLength(1)
    expect(decisions.filter(row=>row.status==='rejected')).toHaveLength(1)
    expect((await admin.query("SELECT action FROM audit_logs WHERE resource_id=$1 AND action='support_access.approved'",[grant.id])).rows).toHaveLength(1)
    const revocations=await Promise.allSettled([ADMIN,SECOND].map(revokedBy=>savepointHarness.asCaller(revokedBy,()=>support.revokeSupportAccess({organizationId:ORG_A,grantId:grant.id,revokedBy}))))
    expect(revocations.filter(row=>row.status==='fulfilled')).toHaveLength(1)
    expect(revocations.filter(row=>row.status==='rejected')).toHaveLength(1)
    expect((await admin.query("SELECT action FROM audit_logs WHERE resource_id=$1 AND action='support_access.revoked'",[grant.id])).rows).toHaveLength(1)
    const denied=await request();auditState.fail=true
    await expect(savepointHarness.asCaller(SECOND,()=>support.decideSupportAccess({organizationId:ORG_A,grantId:denied.id,decidedBy:SECOND,decision:'deny'}))).rejects.toThrow('controlled audit failure')
    expect((await admin.query('SELECT status,decided_by FROM ue_support_access_grants WHERE id=$1',[denied.id])).rows).toEqual([{status:'requested',decided_by:null}])
    await postgresRefusal(context(SECOND,ORG_A,tx=>tx.execute(sql`UPDATE ue_support_access_grants SET status='denied',decided_by=${SECOND} WHERE id=${denied.id}::uuid`)),'23514','SUPPORT_GRANT_ATOMIC_AUDIT_REQUIRED')
    expect((await admin.query('SELECT status,decided_by FROM ue_support_access_grants WHERE id=$1',[denied.id])).rows).toEqual([{status:'requested',decided_by:null}])
    expect((await admin.query('SELECT action FROM audit_logs WHERE resource_id=$1 ORDER BY created_at',[denied.id])).rows).toEqual([{action:'support_access.requested'}])
    const before=(await admin.query('SELECT count(*)::int AS n FROM ue_support_access_grants')).rows[0].n
    auditState.fail=true;await expect(request()).rejects.toThrow('controlled audit failure')
    expect((await admin.query('SELECT count(*)::int AS n FROM ue_support_access_grants')).rows[0].n).toBe(before)
    const pending=await request();auditState.fail=true
    await expect(savepointHarness.asCaller(SECOND,()=>support.decideSupportAccess({organizationId:ORG_A,grantId:pending.id,decidedBy:SECOND,decision:'approve'}))).rejects.toThrow('controlled audit failure')
    expect((await admin.query('SELECT status FROM ue_support_access_grants WHERE id=$1',[pending.id])).rows).toEqual([{status:'requested'}])
    const live=await granted();auditState.fail=true
    await expect(savepointHarness.asCaller(SECOND,()=>support.revokeSupportAccess({organizationId:ORG_A,grantId:live.id,revokedBy:SECOND}))).rejects.toThrow('controlled audit failure')
    expect((await admin.query('SELECT status FROM ue_support_access_grants WHERE id=$1',[live.id])).rows).toEqual([{status:'approved'}])
  })
  it('keeps support receipts immutable and SYSTEM metadata-only, and refuses raw identity changes and owner deletion',async()=>{
    const grant=await granted()
    await expect(context(ADMIN,ORG_A,tx=>tx.execute(sql`UPDATE ue_support_access_grants SET reason='changed' WHERE id=${grant.id}::uuid`))).rejects.toBeTruthy()
    await expect(context(SECOND,ORG_A,tx=>tx.execute(sql`UPDATE ue_support_access_grants SET status='revoked',revoked_by=${ADMIN} WHERE id=${grant.id}::uuid`))).rejects.toBeTruthy()
    await expect(admin.query('DELETE FROM ue_support_access_grants WHERE id=$1',[grant.id])).rejects.toBeTruthy()
    await expect(context(ADMIN,ORG_A,tx=>tx.execute(sql`UPDATE audit_logs SET resource_type='changed' WHERE resource_id=${grant.id}`))).rejects.toBeTruthy()
    await expect(admin.query('DELETE FROM audit_logs WHERE resource_id=$1',[grant.id])).rejects.toThrow(/SUPPORT_GRANT_AUDIT_IMMUTABLE/)
    await expect(savepointHarness.context('union_eyes_system',null,null,tx=>tx.execute(sql`SELECT reason,decision_note FROM ue_support_access_grants`))).rejects.toBeTruthy()
    expect((await admin.query("SELECT has_table_privilege('union_eyes_system','ue_support_access_grants','SELECT') AS allowed")).rows).toEqual([{allowed:false}])
  })
  it('rechecks live membership and actual session expiry before every raw read/write',async()=>{
    for(const kind of ['membership','session']){
      const user=`stale-${kind}-${tag}`;await savepointHarness.declare(user,ORG_A,'admin')
      let phase='opening-context',failure:unknown
      try{await context(user,ORG_A,async tx=>{
        phase='initial-read'
        expect((await tx.execute(sql`SELECT id FROM ue_support_access_grants`)).length).toBeGreaterThan(0)
        phase='authority-mutation'
        if(kind==='membership')await admin.query('UPDATE user_management.organization_users SET is_active=false WHERE user_id=$1 AND organization_id=$2',[user,ORG_A])
        else{
          // Respect valid_expiry (expires_at > created_at), then let the genuine credential expire on the real clock.
          await admin.query("UPDATE user_management.user_sessions SET expires_at=clock_timestamp()+interval '250 milliseconds' WHERE user_id=$1",[user])
          await new Promise(resolve=>setTimeout(resolve,350))
        }
        phase='denied-read'
        expect(await tx.execute(sql`SELECT id FROM ue_support_access_grants`)).toHaveLength(0)
        phase='denied-write'
        await tx.execute(sql`INSERT INTO ue_support_access_grants(id,organization_id,grantee_user_id,requested_by,reason,duration_minutes,purpose,status)
          VALUES(gen_random_uuid(),${ORG_A}::uuid,${STAFF},${user},'Stale current authority denial',1,'operational_diagnostics','requested')`)
      })}catch(error){failure=error}
      const rows=(await admin.query('SELECT role,is_active FROM user_management.organization_users WHERE user_id=$1 AND organization_id=$2',[user,ORG_A])).rows
      console.warn('Support current-authority phase observation',JSON.stringify({kind,phase,failure:postgresCause(failure),canonicalMembership:rows}))
      expect(phase).toBe('denied-write')
      expect(postgresCause(failure).code).toBe('42501')
      await expect(savepointHarness.asCaller(user,()=>support.listSupportAccess(ORG_A,user))).rejects.toBeTruthy()
    }
  })
  it('preserves one audited terminal state under service-versus-raw UPDATE contention and records any PostgreSQL deadlock rollback',async()=>{
    const grant=await granted(),application=`support-contention-${tag}`
    let release!:()=>void,started!:()=>void,startRaw!:()=>void,rawReady!:()=>void
    const held=new Promise<void>(resolve=>{started=resolve}),gate=new Promise<void>(resolve=>{release=resolve}),rawStart=new Promise<void>(resolve=>{startRaw=resolve}),prepared=new Promise<void>(resolve=>{rawReady=resolve})
    // Mint the genuine second request binding before the service acquires its principal lock.
    const raw=context(SECOND,ORG_A,async tx=>{
      await tx.execute(sql`SELECT set_config('application_name',${application},true)`)
      rawReady();await rawStart
      const changed=await tx.execute(sql`UPDATE ue_support_access_grants SET status='revoked',revoked_by=${SECOND},revoked_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=${grant.id}::uuid AND status='approved' RETURNING id`)
      expect(changed).toHaveLength(1)
      await persistAtomicAudit(tx,{organizationId:ORG_A,userId:SECOND,action:'support_access.revoked',resourceType:'ue_support_access_grants',resourceId:grant.id,details:{granteeUserId:STAFF,requestedBy:ADMIN}})
    })
    await Promise.race([prepared,raw.then(()=>{throw Error('Raw contender ended before binding preparation')})])
    contentionState.afterAdministrator=async()=>{started();await gate}
    const service=savepointHarness.asCaller(SECOND,()=>support.revokeSupportAccess({organizationId:ORG_A,grantId:grant.id,revokedBy:SECOND}))
    // Observe the actual UPDATE waiting on the service-held principal lock after obtaining its row lock.
    let waiting=false,probeFailure:unknown
    try{
      await Promise.race([held,service.then(()=>{throw Error('Service contender ended before its principal lock gate')})])
      startRaw()
      for(let attempt=0;attempt<100;attempt++){
        waiting=Boolean((await admin.query("SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock' AND wait_event='advisory'",[application])).rowCount)
        if(waiting)break
        await new Promise(resolve=>setTimeout(resolve,10))
      }
    }catch(error){probeFailure=error}finally{startRaw();release()}
    const result=await Promise.allSettled([service,raw])
    if(probeFailure)throw probeFailure
    expect(waiting).toBe(true)
    const codes=result.flatMap(row=>{if(row.status==='fulfilled')return[];let error=row.reason;while(error?.cause)error=error.cause;return[error?.code??'unknown']})
    expect(codes).toEqual(['40P01'])
    expect((await admin.query('SELECT status FROM ue_support_access_grants WHERE id=$1',[grant.id])).rows).toEqual([{status:'revoked'}])
    expect((await admin.query("SELECT action,user_id FROM audit_logs WHERE resource_id=$1 AND action='support_access.revoked'",[grant.id])).rows).toEqual([{action:'support_access.revoked',user_id:SECOND}])
    console.warn('Support contention: PostgreSQL40P01 rolled back one transaction; exactly one audited revocation committed. Caller retry/uncertainty remains an explicit liveness limit.')
  })
  it('actual mandatory audit records exist, and a refused audit rolls back the incident mutation', async () => {
    const created = await create()
    const records = (
      await admin.query(
        'SELECT action,details FROM audit_logs WHERE organization_id=$1 AND resource_id=$2',
        [ORG_A, created.incident.id],
      )
    ).rows
    expect(records.some((row) => row.action === 'operations.incident.created')).toBe(true)
    auditState.fail = true
    await expect(
      context(ADMIN, ORG_A, (tx) =>
        incidents.changeOperationalIncident(tx, actor, created.incident.id, {
          action: 'contain',
          expectedVersion: 1,
          evidence: 'Controlled failed audit reference',
        }),
      ),
    ).rejects.toThrow('controlled audit failure')
    expect(
      (
        await admin.query('SELECT status,version FROM ue_operational_incidents WHERE id=$1', [
          created.incident.id,
        ])
      ).rows,
    ).toEqual([{ status: 'open', version: 1 }])
  })
  it('denies canonical customer platform titles and cross-organization owners while the platform executive reaches own product controls', async () => {
    const original = await create()
    for (const role of ['system_admin', 'platform_lead']) {
      const userId = `${role}-${tag}`
      await expect(
        context(userId, ORG_A, (tx) =>
          incidents.listOperationalIncidents(tx, { organizationId: ORG_A, userId }),
        ),
      ).rejects.toMatchObject({ code: 'forbidden' })
      expect(
        await context(userId, ORG_A, (tx) =>
          tx.execute(
            sql`SELECT id FROM ue_operational_incidents WHERE organization_id=${ORG_A}::uuid`,
          ),
        ),
      ).toHaveLength(0)
      const { NextRequest } = await import('next/server')
      const route = await import('@/app/api/admin/operations/incidents/route')
      const request = new NextRequest('http://localhost/api/admin/operations/incidents', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: 'privacy',
          clientRequestId: randomUUID(),
          summary: 'Unauthorized customer platform title',
          severity: 'high',
        }),
      })
      const denied = await savepointHarness.asCaller(userId, () =>
        savepointHarness.asCanonicalRequest(userId, ORG_A, () => route.POST(request)),
      )
      expect(denied.status).toBe(403)

      await expect(
        context(ADMIN, ORG_A, (tx) =>
          incidents.changeOperationalIncident(tx, actor, original.incident.id, {
            action: 'assign',
            expectedVersion: 1,
            ownerUserId: userId,
          }),
        ),
      ).rejects.toMatchObject({ code: 'owner_unavailable' })
    }
    await expect(
      context(ADMIN, ORG_A, (tx) =>
        incidents.changeOperationalIncident(tx, actor, original.incident.id, {
          action: 'assign',
          expectedVersion: 1,
          ownerUserId: OTHER,
        }),
      ),
    ).rejects.toMatchObject({ code: 'owner_unavailable' })
    const owned = await context(STAFF, PLATFORM, (tx) =>
      incidents.createOperationalIncident(
        tx,
        { organizationId: PLATFORM, userId: STAFF },
        {
          kind: 'operational',
          clientRequestId: randomUUID(),
          summary: 'Platform executive owned operations',
          severity: 'medium',
        },
      ),
    )
    expect(owned.incident).toMatchObject({ organization_id: PLATFORM, owner_user_id: STAFF })
    const page = await import('@/app/[locale]/dashboard/operations/controls/page')
    const element = await savepointHarness.asCaller(STAFF, () =>
      savepointHarness.asCanonicalRequest(STAFF, PLATFORM, () =>
        page.default({ params: Promise.resolve({ locale: 'en' }) }),
      ),
    )
    expect(element).toBeTruthy()
    // The parent operations layout's officer floor is below this canonical profile: no administrative title is needed.
    const { canonicalMembershipRole } = await import('@/lib/auth/canonical-membership-role')
    expect(canonicalMembershipRole('executive', false)).toBe('president')
  })
  it('retains privacy review and refuses closure while required notices remain unresolved', async () => {
    const { incident } = await create('privacy')
    await context(ADMIN, ORG_A, (tx) =>
      incidents.changeOperationalIncident(tx, actor, incident.id, {
        action: 'contain',
        expectedVersion: 1,
        evidence: 'Controlled privacy containment',
      }),
    )
    await context(ADMIN, ORG_A, (tx) =>
      incidents.changeOperationalIncident(tx, actor, incident.id, {
        action: 'remediate',
        expectedVersion: 2,
        evidence: 'Controlled privacy remediation',
      }),
    )
    await context(ADMIN, ORG_A, (tx) =>
      incidents.changeOperationalIncident(tx, actor, incident.id, {
        action: 'review_privacy',
        expectedVersion: 3,
        decision: 'notification_required',
        applicableLaw: 'Human review reference',
        evidence: 'No legal reporting period invented',
      }),
    )
    await expect(
      context(ADMIN, ORG_A, (tx) =>
        incidents.changeOperationalIncident(tx, actor, incident.id, {
          action: 'close',
          expectedVersion: 4,
          evidence: 'No external notices dispatched',
        }),
      ),
    ).rejects.toMatchObject({ code: 'privacy_review_required' })
  })
  it('reads only purpose-granted aggregate diagnostics from a verified platform session; grant expiry/revocation and legacy scopes deny', async () => {
    const grant = await granted()
    await admin.query(
      "INSERT INTO ingestion_batches(organization_id,source_system,status,error_summary,metadata) VALUES($1,'synthetic-private-source','failed','[\"PRIVATE-CASE-CONTENT\"]'::jsonb,'{\"private\":\"MEMBER-DETAIL\"}'::jsonb),($1,'synthetic-private-source','failed','[]'::jsonb,'{}'::jsonb),($2,'unrelated-synthetic-source','completed','[]'::jsonb,'{}'::jsonb)",
      [ORG_A, ORG_B],
    )
    const read = (id = grant.id) =>
      context(STAFF, PLATFORM, async (tx) => {
        const result = await tx.execute(
          sql`SELECT public.ue_support_diagnostic_snapshot(${ORG_A}::uuid,${id}::uuid) AS snapshot`,
        )
        await persistAtomicAudit(tx, {
          organizationId: PLATFORM,
          userId: STAFF,
          action: 'support_access.diagnostics.read',
          resourceType: 'ue_support_access_grants',
          resourceId: id,
          details: {
            targetOrganizationId: ORG_A,
            executionOrganizationId: PLATFORM,
            projection: 'ingestion_state_counts',
          },
        })
        return result
      })
    expect(await read()).toEqual([
      expect.objectContaining({
        snapshot: expect.objectContaining({
          organizationId: ORG_A,
          grantId: grant.id,
          purpose: 'operational_diagnostics',
          serviceHealth: 'not_assessed',
        }),
      }),
    ])
    const { readSupportDiagnostics } = await import('@/lib/support-access/support-diagnostics')
    const product = await savepointHarness.asCaller(STAFF, () =>
      savepointHarness.asCanonicalRequest(STAFF, PLATFORM, () =>
        readSupportDiagnostics({ organizationId: PLATFORM, userId: STAFF }, ORG_A, grant.id),
      ),
    )
    expect(product).toMatchObject({
      organizationId: ORG_A,
      grantId: grant.id,
      ingestionBatchStates: { failed: 2 },
      serviceHealth: 'not_assessed',
    })
    expect(JSON.stringify(product)).not.toMatch(
      /PRIVATE-CASE|MEMBER-DETAIL|synthetic-private-source|unrelated-synthetic-source/,
    )
    await expect(
      context(STAFF, PLATFORM, (tx) =>
        tx.execute(
          sql`SELECT public.ue_support_diagnostic_snapshot(${ORG_B}::uuid,${grant.id}::uuid)`,
        ),
      ),
    ).rejects.toBeTruthy()
    const unscoped = await granted(null)
    await expect(read(unscoped.id)).rejects.toBeTruthy()
    // Service default is legacy_unspecified; no upgrade grants operational consent by implication.
    await savepointHarness.asCaller(SECOND, () =>
      support.revokeSupportAccess({ organizationId: ORG_A, grantId: grant.id, revokedBy: SECOND }),
    )
    await expect(read()).rejects.toBeTruthy()
    await expect(
      context(OTHER, ORG_B, (tx) =>
        tx.execute(
          sql`SELECT public.ue_support_diagnostic_snapshot(${ORG_A}::uuid,${unscoped.id}::uuid)`,
        ),
      ),
    ).rejects.toBeTruthy()
    const expiry = await granted('operational_diagnostics',1)
    expect(await read(expiry.id)).toHaveLength(1)
    const remaining=Number((await admin.query('SELECT greatest(0,extract(epoch FROM expires_at-clock_timestamp())*1000)::float8 AS ms FROM ue_support_access_grants WHERE id=$1',[expiry.id])).rows[0].ms)
    // Wait the real minimum consent window. No timestamp update, time travel or guard disablement.
    await new Promise(resolve=>setTimeout(resolve,Math.ceil(remaining)+100))
    await expect(read(expiry.id)).rejects.toBeTruthy()
    expect(await savepointHarness.asCaller(SECOND,()=>support.revokeSupportAccess({organizationId:ORG_A,grantId:expiry.id,revokedBy:SECOND}))).toMatchObject({status:'revoked'})
  })
  it('refuses a canonical platform officer with a live tenant grant but no independently issued accepted action mandate', async () => {
    const userId = `officer-${tag}`
    const grant = await savepointHarness.asCaller(ADMIN, () =>
      support.requestSupportAccess({
        organizationId: ORG_A,
        requestedBy: ADMIN,
        granteeUserId: userId,
        reason: 'Controlled negative support authority fixture',
        durationMinutes: 30,
        purpose: 'operational_diagnostics',
      }),
    )
    await savepointHarness.asCaller(SECOND, () =>
      support.decideSupportAccess({
        organizationId: ORG_A,
        grantId: grant.id,
        decidedBy: SECOND,
        decision: 'approve',
      }),
    )
    const { readSupportDiagnostics } = await import('@/lib/support-access/support-diagnostics')
    await expect(
      savepointHarness.asCaller(userId, () =>
        savepointHarness.asCanonicalRequest(userId, PLATFORM, () =>
          readSupportDiagnostics({ organizationId: PLATFORM, userId }, ORG_A, grant.id),
        ),
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(
      context(userId, PLATFORM, (tx) =>
        tx.execute(
          sql`SELECT public.ue_support_diagnostic_snapshot(${ORG_A}::uuid,${grant.id}::uuid)`,
        ),
      ),
    ).rejects.toBeTruthy()
  })
  it('exposes no PUBLIC execute or overload and pins the narrow function owner/search path/ACL', async () => {
    const f = (
      await admin.query(
        "SELECT p.prosecdef,p.proconfig,pg_get_userbyid(p.proowner) AS owner FROM pg_proc p WHERE p.oid='public.ue_support_diagnostic_snapshot(uuid,uuid)'::regprocedure",
      )
    ).rows[0]
    expect(f).toMatchObject({
      prosecdef: true,
      proconfig: ['search_path=pg_catalog'],
      owner: 'nzila_auth_org_authority_reader',
    })
    expect(
      (
        await admin.query(
          "SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='ue_support_diagnostic_snapshot'",
        )
      ).rows[0].n,
    ).toBe(1)
    expect(
      (
        await admin.query(
          "SELECT count(*)::int AS public_execute FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid='public.ue_support_diagnostic_snapshot(uuid,uuid)'::regprocedure AND a.grantee=0 AND a.privilege_type='EXECUTE'",
        )
      ).rows[0].public_execute,
    ).toBe(0)
  })
  it('serves the real authenticated incident route and rejects stale tenant binding before persistence', async () => {
    const { NextRequest } = await import('next/server')
    const route = await import('@/app/api/admin/operations/incidents/route')
    const request = (expected: string) =>
      new NextRequest('http://localhost/api/admin/operations/incidents', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-ue-expected-organization': expected },
        body: JSON.stringify({
          kind: 'operational',
          clientRequestId: randomUUID(),
          summary: 'Authenticated HTTP synthetic incident',
          severity: 'medium',
        }),
      })
    const response = await savepointHarness.asCaller(ADMIN, () =>
      savepointHarness.asCanonicalRequest(ADMIN, ORG_A, () => route.POST(request(ORG_A))),
    )
    expect(response.status).toBe(201)
    const body = await response.json()
    expect(body.data.incident).toMatchObject({
      organization_id: ORG_A,
      owner_user_id: ADMIN,
      status: 'open',
    })
    expect(
      (
        await admin.query('SELECT id FROM ue_operational_incidents WHERE id=$1', [
          body.data.incident.id,
        ])
      ).rows,
    ).toHaveLength(1)
    const denied = await savepointHarness.asCaller(ADMIN, () =>
      savepointHarness.asCanonicalRequest(ADMIN, ORG_A, () => route.POST(request(ORG_B))),
    )
    expect(denied.status).toBe(409)
  })
  it('the shared real alert path records persistence separately from actual inbox reading', async () => {
    // Canonical test fixture roster, required by the existing configured real alert producer.
    await insertMember(admin,ORG_A,{userId:ADMIN,role:'admin',name:'Synthetic operator',email:'operator@example.test'})
    await admin.query('CREATE POLICY ue_native_alert_broad_insert ON alert_rules FOR INSERT TO union_eyes_runtime WITH CHECK(true);CREATE POLICY ue_native_alert_broad_insert ON alert_executions FOR INSERT TO union_eyes_runtime WITH CHECK(true)')
    try {
    const unauthorized=`platform_lead-${tag}`
    await expect(context(unauthorized,ORG_A,tx=>tx.execute(sql`INSERT INTO alert_rules(organization_id,name,category,trigger_type,trigger_config,severity,frequency,is_enabled,created_by) VALUES(${ORG_A}::uuid,'realtime:controlled_test','controlled-operational-test','threshold','{}'::jsonb,'high','every_occurrence',true,${unauthorized})`))).rejects.toBeTruthy()
    const receipt = (await context(ADMIN, ORG_A, (tx) =>
      alerts.runControlledInAppAlertTest(tx, actor, randomUUID()),
    )) as Awaited<ReturnType<typeof alerts.runControlledInAppAlertTest>>
    expect(receipt).toMatchObject({
      outcome: 'in_app_persisted',
      persisted: 1,
      read: 0,
      providerDelivery: 'not_attempted',
      serviceHealth: 'not_assessed',
    })
    const saved = (
      await admin.query(
        "SELECT id,read,read_at FROM in_app_notifications WHERE organization_id=$1 AND data->>'executionId'=$2",
        [ORG_A, receipt.id],
      )
    ).rows
    expect(saved).toHaveLength(1)
    expect(saved[0].read).toBe(false)
    expect(saved[0].read_at).toBeNull()
    const {NextRequest}=await import('next/server'),inbox=await import('@/app/api/notifications/[id]/route')
    const marked=await savepointHarness.asCaller(ADMIN,()=>savepointHarness.asCanonicalRequest(ADMIN,ORG_A,()=>inbox.PATCH(new NextRequest(`http://localhost/api/notifications/${saved[0].id}`,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({read:true})}),{params:Promise.resolve({id:saved[0].id})})))
    expect(marked.status).toBe(200)
    expect(await context(ADMIN,ORG_A,tx=>alerts.readControlledInAppAlertTest(tx,actor,receipt.id))).toMatchObject({persisted:1,read:1,providerDelivery:'not_attempted',serviceHealth:'not_assessed'})
    await insertMember(admin,ORG_A,{userId:SECOND,role:'admin'})
    const second=await context(SECOND,ORG_A,tx=>alerts.runControlledInAppAlertTest(tx,{organizationId:ORG_A,userId:SECOND},randomUUID()))
    expect(second).toMatchObject({persisted:1,read:0})
    expect((await admin.query("SELECT id FROM alert_rules WHERE organization_id=$1 AND category='controlled-operational-test'",[ORG_A])).rows).toHaveLength(2)
    await expect(context(SECOND,ORG_A,tx=>alerts.readControlledInAppAlertTest(tx,{organizationId:ORG_A,userId:SECOND},receipt.id))).rejects.toMatchObject({code:'not_found'})
    } finally {await admin.query('DROP POLICY ue_native_alert_broad_insert ON alert_rules;DROP POLICY ue_native_alert_broad_insert ON alert_executions')}
  })

  it('pages the configured on-call endpoint after an incident commits and records the delivery outcome, delivered or not', async () => {
    const { createServer } = await import('node:http')
    const { createHmac } = await import('node:crypto')
    const { dispatchOnCallAlert } = await import('@/lib/operations/on-call-alert')
    const received: Array<{ body: string; headers: Record<string, string | string[] | undefined> }> = []
    let answer = 202
    const server = createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => { body += chunk })
      req.on('end', () => { received.push({ body, headers: req.headers }); res.statusCode = answer; res.end() })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    const secret = 'on-call-native-secret-'.padEnd(40, 'x')
    const env = { UE_ON_CALL_WEBHOOK_URL: `http://127.0.0.1:${port}/page`, UE_ON_CALL_WEBHOOK_SECRET: secret }
    try {
      const page = async () => {
        const created = await create()
        const incident = created.incident as { id: string; kind: string; severity: string; created_at: Date | string }
        const dispatch = await dispatchOnCallAlert({ id: incident.id, organizationId: ORG_A, kind: incident.kind, severity: incident.severity,
          createdAt: new Date(incident.created_at).toISOString() }, { env })
        await context(ADMIN, ORG_A, (tx) => incidents.recordOnCallDispatch(tx, actor, incident.id, dispatch))
        return { id: incident.id, dispatch }
      }
      const delivered = await page()
      expect(delivered.dispatch).toMatchObject({ attempted: true, delivered: true, status: 202 })
      const request = received.at(-1)!
      expect(JSON.parse(request.body)).toMatchObject({ incidentId: delivered.id, organizationId: ORG_A, severity: 'high' })
      expect(request.body).not.toContain('Controlled synthetic incident')
      expect(request.headers['x-ue-signature']).toBe(`sha256=${createHmac('sha256', secret).update(`${request.headers['x-ue-timestamp']}.${request.body}`).digest('hex')}`)
      expect((await admin.query("SELECT action FROM audit_logs WHERE organization_id=$1 AND resource_id=$2 AND action LIKE 'operations.incident.on_call_%'", [ORG_A, delivered.id])).rows)
        .toEqual([{ action: 'operations.incident.on_call_delivered' }])
      answer = 503
      const refused = await page()
      expect(refused.dispatch).toMatchObject({ attempted: true, delivered: false, status: 503, reason: 'refused_by_endpoint' })
      expect((await admin.query("SELECT action, details->>'reason' AS reason FROM audit_logs WHERE organization_id=$1 AND resource_id=$2 AND action LIKE 'operations.incident.on_call_%'", [ORG_A, refused.id])).rows)
        .toEqual([{ action: 'operations.incident.on_call_not_delivered', reason: 'refused_by_endpoint' }])
      // Another organization cannot record a delivery against this organization's incident.
      await expect(context(OTHER, ORG_B, (tx) => incidents.recordOnCallDispatch(tx, { userId: OTHER, organizationId: ORG_B }, refused.id, refused.dispatch))).rejects.toBeTruthy()
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
