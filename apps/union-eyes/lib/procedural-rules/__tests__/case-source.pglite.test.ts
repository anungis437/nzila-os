/** Adapter identity tests over actual SQL. Native qualification separately exercises deployed parent/authority guards. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TableDatabase } from '@/app/api/__tests__/support/pglite-tables'
import type { RLSTx } from '@/lib/db/with-rls-context'
const authority = vi.hoisted(() => ({ allowed: true }))
vi.mock('@/lib/authority/store/route-adapter', () => ({ decideCase: async () => ({ effect: authority.allowed ? 'allow' : 'deny' }) }))
const ORG='11111111-1111-4111-8111-111111111111', OTHER='22222222-2222-4222-8222-222222222222'
const PUBLIC='aaaaaaaa-0000-4000-8000-000000000001', INTERNAL='bbbbbbbb-0000-4000-8000-000000000001'
let fixture: TableDatabase
beforeAll(async () => {
  const { createTableDatabase } = await import('@/app/api/__tests__/support/pglite-tables')
  fixture=await createTableDatabase([], [
    'CREATE TABLE claims(id uuid primary key,claim_id uuid unique,organization_id uuid,status text,metadata jsonb)',
    'CREATE TABLE grievances(id uuid primary key,organization_id uuid,status text,cba_id uuid,employer_id uuid)',
    'CREATE TABLE case_authority_scopes(organization_id uuid,case_id uuid,claim_id uuid,grievance_id uuid,grievance_mirror_id uuid,mirror_recorded_by text,mirror_recorded_at timestamptz)',
  ])
})
afterAll(async () => fixture.pg.close())
beforeEach(async () => { authority.allowed=true; await fixture.pg.exec('DELETE FROM case_authority_scopes;DELETE FROM grievances;DELETE FROM claims;'); await fixture.pg.query("INSERT INTO claims VALUES($1,$2,$3,'submitted','{}')",[INTERNAL,PUBLIC,ORG]) })
const inTx = <T>(work: (tx: RLSTx) => Promise<T>) => fixture.db.transaction(tx => work(tx as unknown as RLSTx))
describe('trusted existing case-source adapter', () => {
  it('resolves the public claim id while retaining its distinct internal id',async()=>{ const {loadProcedureParentIn}=await import('../case-source'); const result=await inTx(tx=>loadProcedureParentIn(tx,ORG,PUBLIC,'claim')); expect(result).toMatchObject({id:PUBLIC,internalId:INTERNAL,kind:'claim',deadlineTable:'claim_deadlines'}); expect(result.id).not.toBe(result.internalId) })
  it('refuses the claims row PK as a public case reference',async()=>{ const {loadProcedureParentIn}=await import('../case-source'); await expect(inTx(tx=>loadProcedureParentIn(tx,ORG,INTERNAL,'claim'))).rejects.toMatchObject({code:'NOT_FOUND'}) })
  it('refuses a wrong model instead of substituting the other existing table',async()=>{ const {loadProcedureParentIn}=await import('../case-source'); await expect(inTx(tx=>loadProcedureParentIn(tx,ORG,PUBLIC,'grievance'))).rejects.toMatchObject({code:'NOT_FOUND'}) })
  it('does not discover another tenant by an otherwise valid public id',async()=>{ const {loadProcedureParentIn}=await import('../case-source'); await expect(inTx(tx=>loadProcedureParentIn(tx,OTHER,PUBLIC,'claim'))).rejects.toMatchObject({code:'NOT_FOUND'}) })
  it('fails closed on an ungoverned same-id primary/formal collision',async()=>{ const {loadProcedureParentIn}=await import('../case-source'); await fixture.pg.query("INSERT INTO grievances VALUES($1,$2,'draft',NULL,NULL)",[PUBLIC,ORG]); for(const kind of ['claim','grievance'] as const) await expect(inTx(tx=>loadProcedureParentIn(tx,ORG,PUBLIC,kind))).rejects.toMatchObject({code:'CONFLICT',details:{code:'ambiguous_case_parent'}}) })
  it('requires both governed mirror provenance and the explicit original-record link',async()=>{ const {loadProcedureParentIn}=await import('../case-source'); await fixture.pg.query("INSERT INTO grievances VALUES($1,$2,'draft',NULL,NULL)",[PUBLIC,ORG]); await fixture.pg.query("INSERT INTO case_authority_scopes VALUES($1,$2,$2,NULL,$2,'recorded-operator',now())",[ORG,PUBLIC]); await expect(inTx(tx=>loadProcedureParentIn(tx,ORG,PUBLIC,'grievance'))).rejects.toMatchObject({code:'CONFLICT'}); await fixture.pg.query('UPDATE claims SET metadata=$1',[{escalatedGrievanceId:PUBLIC,escalationKernelIdentity:PUBLIC}]); const primary=await inTx(tx=>loadProcedureParentIn(tx,ORG,PUBLIC,'claim')); const formal=await inTx(tx=>loadProcedureParentIn(tx,ORG,PUBLIC,'grievance')); expect(primary.deadlineTable).toBe('claim_deadlines');expect(formal.deadlineTable).toBe('grievance_deadlines') })
  it('a real parent grants no case standing or action authority',async()=>{ const {requireProcedureCaseIn}=await import('../case-source');authority.allowed=false; await expect(inTx(tx=>requireProcedureCaseIn(tx,{organizationId:ORG,userId:'unrelated',caseKind:'claim'},PUBLIC,'case:transition'))).rejects.toMatchObject({code:'NOT_FOUND'}) })
})
