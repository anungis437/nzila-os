/** Native aggregate SQL and actual restricted LOGIN/RLS only. Rows are operator-declared; this is not case intake/HTTP qualification. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { sql } from 'drizzle-orm'
import { beforeAll,afterAll,describe,it,expect } from 'vitest'
import { nativeActionUrl,withNativeCanonicalActor,installNativeBusinessContext } from '../../scripts/runtime/native-canonical-fixture'
import { seedDeclaredCanonicalActor } from './native-declared-actor'
import { organizationCaseMatterRows,primaryMatterResolutionMetricSql } from '@/lib/cases/case-matter-rollup'
const ORG=randomUUID(),OTHER=randomUUID(),ACTOR='aggregate-admin:'+randomUUID()

describe('organization logical matter aggregate on native canonical storage',()=>{
 let admin:pg.Client,client:ReturnType<typeof postgres>,db:ReturnType<typeof drizzle>
 const read=(sourceOrganization=ORG)=>withNativeCanonicalActor(ACTOR,ORG,binding=>db.transaction(async tx=>{
  await tx.execute(sql.raw('SET LOCAL ROLE union_eyes_runtime'))
  await installNativeBusinessContext(statement=>tx.execute(statement),binding)
  return tx.execute(sql`SELECT count(*)::int AS total,count(*) FILTER(WHERE phase='active')::int AS active,count(*) FILTER(WHERE phase='resolved')::int AS resolved
    FROM ${organizationCaseMatterRows(sourceOrganization)}`)
 }))
 beforeAll(async()=>{
  assert.ok(process.env.UE_AUTHORITY_COMBINED_URL,'Owned native clone credentials required; no fallback')
  admin=new pg.Client({connectionString:process.env.UE_AUTHORITY_COMBINED_URL});await admin.connect()
  client=postgres(nativeActionUrl('union_eyes_runtime'),{max:2,onnotice:()=>undefined});db=drizzle(client)
  for(const org of [ORG,OTHER]){
   await admin.query(`INSERT INTO organizations(id,name,slug,organization_type,hierarchy_path,hierarchy_level,sectors,clc_affiliated,member_count,active_member_count,settings,features_enabled,status,created_at,updated_at,remittance_day)
    VALUES($1,'Aggregate fixture',$2,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`,[org,'aggregate-'+org])
   await admin.query(`INSERT INTO claims(id,claim_id,organization_id,status,priority,is_anonymous,witnesses_present,previously_reported,progress,claim_amount,settlement_amount,legal_costs,court_costs,created_at,updated_at)
    SELECT gen_random_uuid(),gen_random_uuid(),$1,'submitted','medium',false,false,false,0,'0','0','0','0',now(),now() FROM generate_series(1,$2)`,[org,org===ORG?5000:7])
  }
  await seedDeclaredCanonicalActor(admin,ACTOR,ORG,'admin')
 },120000)
 afterAll(async()=>{await client?.end({timeout:5});await admin?.end()})
 it('reads 5000 primary matters through a real canonical business session with no formal row',async()=>{
  expect((await read())[0]).toEqual({total:5000,active:5000,resolved:0})
 })
 it('keeps an explicitly named unrelated organization outside that session',async()=>{
  expect((await read(OTHER))[0]).toEqual({total:0,active:0,resolved:0})
 })
 it('adds distinct formal matters, resolves by actual formal status and excludes formal demo rows',async()=>{
  for(const [status,demo]of [['filed',false],['settled',false],['filed',true]] as const){
   const id=randomUUID()
   if(demo)await admin.query(`INSERT INTO pilot_demo_seeds(id,organization_id,seeded_by,member_count,employer_count,grievance_count,seeded_at,created_at,updated_at) VALUES($1,$2,$3,0,0,1,now(),now(),now())`,[id,ORG,ACTOR])
   await admin.query(`INSERT INTO grievances(id,organization_id,grievance_number,type,title,description,status,priority,has_legal_implications,is_arbitration_eligible,is_confidential,is_group_grievance,created_at,updated_at,demo_seed_id)
    VALUES($1,$2,$3,'individual','Aggregate synthetic formal','Synthetic aggregate row',$4,'medium',false,false,false,false,now(),now(),$5)`,[id,ORG,'AGG-'+id,status,demo?id:null])
  }
  expect((await read())[0]).toEqual({total:5002,active:5001,resolved:1})
  const metric=await withNativeCanonicalActor(ACTOR,ORG,binding=>db.transaction(async tx=>{
   await tx.execute(sql.raw('SET LOCAL ROLE union_eyes_runtime'))
   await installNativeBusinessContext(statement=>tx.execute(statement),binding)
   return tx.execute(primaryMatterResolutionMetricSql(ORG,new Date('2020-01-01T00:00:00Z'),new Date('2030-01-01T00:00:00Z')))
  }))
  expect(metric[0]).toEqual({resolved_count:0,avg_days:null})
 })
})
