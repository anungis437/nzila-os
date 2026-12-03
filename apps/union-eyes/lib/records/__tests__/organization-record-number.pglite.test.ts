import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {createHash,randomUUID} from 'node:crypto'
import {healthSafetyIncidentFixture} from '@/db/__tests__/health-safety-incident-testkit'
import { PGlite } from '@electric-sql/pglite'
import {appendCanonicalAuditLog} from '@/lib/audit/canonical-audit-chain'
import type {RLSTx} from '@/lib/db/with-rls-context'
import { drizzle } from 'drizzle-orm/pglite'
import { allocateOrganizationRecordNumber, issueOrganizationRecordNumber, RECORD_NUMBER_SERIES, type RecordNumberSeries } from '../organization-record-number'

// DEF-0B8-HS-RECORD-NUMBERS-CALLER-SUPPLIED-AND-UNIQUE-ACROSS-ORGANIZATIONS
// DEF-0B10-ORG-CAMPAIGN-CODE-UNIQUE-ACROSS-ALL-ORGANIZATIONS-AND-REQUIRED-COLUMNS-FAIL-AS-500
// The allocator against real PostgreSQL semantics (PGlite): one sequence per organization and series, the per-organization
// unique index platform 0042 installs, and values of another shape never read as part of the sequence.

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const NOW = new Date('2026-11-05T12:00:00Z')

describe('allocateOrganizationRecordNumber on PGlite', () => {
  let pg: PGlite
  let db: ReturnType<typeof drizzle>

  beforeEach(async () => {
    pg = new PGlite()
    db = drizzle(pg)
    for (const { table, column } of Object.values(RECORD_NUMBER_SERIES)) {
      await pg.exec(`CREATE TABLE ${table} (id uuid primary key default gen_random_uuid(), organization_id uuid not null, ${column} varchar(50) not null);
        CREATE UNIQUE INDEX uq_${table}_org_${column} ON ${table} (organization_id, ${column});`)
    }
  })
  afterEach(async () => {
    await pg.close()
  })

  const insert = (series: RecordNumberSeries, org: string, value: string) => {
    const { table, column } = RECORD_NUMBER_SERIES[series]
    return pg.query(`INSERT INTO ${table} (organization_id, ${column}) VALUES ($1::uuid, $2)`, [org, value])
  }
  const next = (series: RecordNumberSeries, org: string) => allocateOrganizationRecordNumber(db as never, series, org, NOW)

  it('allocates guarded audited intake after hidden retained numbers independently for each organization',async()=>{
    let prefix=''
    // Retained source-era rows are created before the new authority programme exists.
    const fixture=await healthSafetyIncidentFixture({beforeAuthorityInstall:async legacy=>{
      prefix='INC-'+(await legacy.db.query<{year:string}>("SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY') AS year")).rows[0].year+'-'
      for(const organizationId of [A,B]){
        await legacy.db.query('INSERT INTO organizations(id) VALUES($1)',[organizationId])
        await legacy.db.query("INSERT INTO user_management.organization_users(user_id,organization_id,role,is_active) VALUES($1,$2,'health_safety_rep',true)",[legacy.actor,organizationId])
        await legacy.db.query("INSERT INTO user_management.user_sessions(user_id,organization_id,session_token_hash,is_active,expires_at) VALUES($1,$2,$3,true,now()+interval '1 hour')",[legacy.actor,organizationId,createHash('sha256').update(legacy.bearer).digest('hex')])
        for(let i=1;i<=(organizationId===A?2:7);i++)await legacy.db.query(`INSERT INTO workplace_incidents(id,organization_id,incident_number,incident_type,severity,incident_date,reported_date,location_description,description,created_by,status,created_at,updated_at)
          VALUES($1,$2,$3,'injury','minor',now(),now(),'Retained private location','Retained private narrative','prior-handler','reported',now(),now())`,[randomUUID(),organizationId,prefix+String(i).padStart(4,'0')])
      }
    }})
    try{
      const real=drizzle(fixture.db as unknown as PGlite)
      const adapter=new Proxy(real,{get(target,key){if(key==='execute')return async(statement:Parameters<typeof real.execute>[0])=>(await target.execute(statement)).rows;const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value}}) as unknown as RLSTx
      const actualIntake=async(organizationId:string,requestedNumber?:string)=>{
        await fixture.db.exec('BEGIN;SET LOCAL ROLE union_eyes_runtime')
        try{
          await fixture.db.query("SELECT set_config('app.current_user_id',$1,true),set_config('app.current_org_id',$2,true),set_config('app.current_session_token',$3,true)",[fixture.actor,organizationId,fixture.bearer])
          expect((await fixture.db.query('SELECT id FROM workplace_incidents')).rows).toEqual([])
          const number=requestedNumber??await allocateOrganizationRecordNumber(real as never,'incident',organizationId),id=randomUUID()
          await fixture.db.query(`INSERT INTO workplace_incidents(id,organization_id,incident_number,incident_type,severity,incident_date,location_description,description,created_by,is_anonymous,status)
            VALUES($1,$2,$3,'injury','minor',now(),'Private location','Private narrative','anonymous',true,'reported')`,[id,organizationId,number])
          await appendCanonicalAuditLog(adapter,{organizationId,userId:null,action:'health_safety.incident.submitted',resourceType:'workplace_incidents',resourceId:id,details:{reportingMode:'anonymous',caseBound:false}})
          await fixture.db.exec('COMMIT');return number
        }catch(error){await fixture.db.exec('ROLLBACK');throw error}
      }
      expect(await actualIntake(A)).toBe(prefix+'0003')
      expect(await actualIntake(B)).toBe(prefix+'0008')
      await expect(actualIntake(A,prefix+'0003')).rejects.toThrow(/SERVER_HS_INCIDENT_NUMBER_REQUIRED/)
      expect(await actualIntake(A)).toBe(prefix+'0004')
      expect((await fixture.db.query('SELECT id FROM workplace_incidents WHERE id=$1',[fixture.historical])).rows).toHaveLength(1)
    }finally{await fixture.db.close()}
  })

  it('ignores older random numbers and values of another shape, and steps over a hand-chosen number of the server shape', async () => {
    await insert('hazard', A, 'HAZ-2026-6f1d2c3e-0000-4000-8000-000000000000')
    await insert('hazard', A, 'HAZ-2025-0099')
    await insert('hazard', A, 'free text')
    expect(await next('hazard', A)).toBe('HAZ-2026-0001')
    await insert('hazard', A, 'HAZ-2026-0500')
    expect(await next('hazard', A)).toBe('HAZ-2026-0501')
  })

  it('grows past four digits and keeps one series apart from another', async () => {
    await insert('inspection', A, 'INS-2026-9999')
    expect(await next('inspection', A)).toBe('INS-2026-10000')
    expect(await next('ppe', A)).toBe('PPE-0001')
    await insert('ppe', A, 'PPE-0001')
    expect(await next('ppe', A)).toBe('PPE-0002')
    expect(await next('organizingCampaign', A)).toBe('CMP-2026-0001')
  })

  it('refuses to issue a number without an organization or outside the organization transaction', async () => {
    await expect(allocateOrganizationRecordNumber(db as never, 'incident', 'not-an-org', NOW)).rejects.toThrow(/organization/)
    await expect(issueOrganizationRecordNumber('incident', A, NOW)).rejects.toThrow(/organization transaction/)
    await expect(issueOrganizationRecordNumber('incident', null, NOW)).rejects.toThrow(/organization transaction/)
  })
})
