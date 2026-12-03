/** Real SQL/type semantics only; organization authorization and native RLS have separate proofs. */
import { PGlite } from '@electric-sql/pglite'
import { PgDialect } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { expect,it } from 'vitest'
import { organizationCaseMatterRows,formalMatterPhaseSql,primaryMatterResolutionMetricSql } from './case-matter-rollup'
import { pilotCaseStatsColumns } from '@/lib/pilot/pilot-measurements'
import { caseMatterPhase } from './case-matter-state'
import { grievanceStatusEnum } from '@/db/schema/domains/claims/grievances'
const ORG='71000000-0000-4000-8000-000000000001',OTHER='72000000-0000-4000-8000-000000000001'
it('counts both stores once only for governed continuation, preserves final dates, isolates tenants and excludes demo formal rows',async()=>{
 const db=new PGlite(),dialect=new PgDialect(),id=(n:number)=>`73000000-0000-4000-8000-${String(n).padStart(12,'0')}`
 try{
  await db.exec(`CREATE TABLE claims(claim_id uuid,organization_id uuid,status text,created_at timestamptz DEFAULT '2026-01-01Z',resolved_at timestamptz,closed_at timestamptz,resolution_outcome text,metadata jsonb DEFAULT '{}');
   CREATE TABLE grievances(id uuid,organization_id uuid,status text,created_at timestamptz DEFAULT '2026-01-01Z',resolved_at timestamptz,closed_at timestamptz,demo_seed_id uuid);
   CREATE TABLE case_authority_scopes(organization_id uuid,case_id uuid,claim_id uuid,grievance_id uuid,grievance_mirror_id uuid,mirror_recorded_at timestamptz)`)
  for(const [n,status,outcome]of [[1,'submitted',null],[2,'resolved','escalated_to_grievance'],[3,'resolved','escalated_to_grievance'],[4,'resolved','escalated_to_grievance'],[5,'closed',null]] as const){
   await db.query(`INSERT INTO claims(claim_id,organization_id,status,resolved_at,resolution_outcome,metadata) VALUES($1,$2,$3,'2026-01-02Z',$4,$5)`,[id(n),ORG,status,outcome,{escalatedGrievanceId:id(n),escalationKernelIdentity:id(n)}])
  }
  for(const [n,status]of [[2,'investigating'],[3,'settled'],[4,'filed'],[6,'draft']] as const)await db.query(`INSERT INTO grievances(id,organization_id,status,closed_at) VALUES($1,$2,$3,'2026-02-01Z')`,[id(n),ORG,status])
  for(const n of [2,3])await db.query(`INSERT INTO case_authority_scopes VALUES($1,$2,$2,NULL,$2,now())`,[ORG,id(n)])
  await db.query(`INSERT INTO grievances(id,organization_id,status,demo_seed_id) VALUES($1,$2,'filed',$1),($3,$4,'filed',NULL)`,[id(7),ORG,id(8),OTHER])
  await db.query(`INSERT INTO claims(claim_id,organization_id,status) VALUES($1,$2,'submitted')`,[id(9),OTHER])
  const q=dialect.sqlToQuery(sql`SELECT id::text,source_kind,status,phase,resolved_at::text FROM ${organizationCaseMatterRows(ORG)} ORDER BY id,source_kind`)
  const rows=(await db.query(q.sql,q.params)).rows as Array<{id:string;source_kind:string;phase:string;status:string;resolved_at:string|null}>
  expect(rows).toHaveLength(7)
  expect(rows.filter(r=>r.phase==='active')).toHaveLength(4)
  expect(rows.filter(r=>r.phase==='resolved')).toHaveLength(2)
  expect(rows.filter(r=>r.id===id(2))).toMatchObject([{source_kind:'claim',status:'investigating',phase:'active'}])
  expect(rows.find(r=>r.id===id(3))).toMatchObject({phase:'resolved'})
  expect(new Date(rows.find(r=>r.id===id(3))!.resolved_at!).toISOString()).toBe('2026-02-01T00:00:00.000Z')
  const pilot=dialect.sqlToQuery(sql`SELECT ${pilotCaseStatsColumns()} FROM ${organizationCaseMatterRows(ORG)}`)
  const pilotRow=(await db.query(pilot.sql,pilot.params)).rows[0] as {cases_managed:number;resolved_cases:number;avg_resolution_hours:unknown}
  expect(pilotRow).toMatchObject({cases_managed:7,resolved_cases:2})
  expect(Number(pilotRow.avg_resolution_hours)).toBe(384)
  const metric=dialect.sqlToQuery(primaryMatterResolutionMetricSql(ORG,new Date('2026-02-01T00:00:00Z'),new Date('2026-02-02T00:00:00Z')))
  expect((await db.query(metric.sql,metric.params)).rows).toEqual([{resolved_count:1,avg_days:31}])
  expect(rows.filter(r=>r.id===id(4))).toHaveLength(2)
  expect(rows.find(r=>r.id===id(4)&&r.source_kind==='claim')).toMatchObject({phase:'unknown',status:'continuation_unverified'})
 }finally{await db.close()}
},20000)
it('classifies genuine formal enums without coercing the invalid legacy resolved token',async()=>{
 const db=new PGlite(),dialect=new PgDialect(),states=grievanceStatusEnum.enumValues
 try{
  await db.exec(`CREATE TYPE actual_formal_status AS ENUM(${states.map(s=>`'${s}'`).join(',')});CREATE TABLE formal_cases(status actual_formal_status);INSERT INTO formal_cases SELECT unnest(enum_range(NULL::actual_formal_status))`)
  await expect(db.query(`SELECT count(*) FROM formal_cases WHERE status IN ('closed','settled','resolved')`)).rejects.toMatchObject({code:'22P02'})
  const q=dialect.sqlToQuery(sql`SELECT status::text,${formalMatterPhaseSql(sql`status`)} AS phase FROM formal_cases`),rows=(await db.query(q.sql,q.params)).rows as Array<{status:string;phase:string}>
  for(const row of rows)expect(row.phase).toBe(caseMatterPhase({caseKind:'grievance',status:row.status}))
  expect(rows.filter(r=>r.phase==='resolved')).toHaveLength(6)
 }finally{await db.close()}
},20000)
