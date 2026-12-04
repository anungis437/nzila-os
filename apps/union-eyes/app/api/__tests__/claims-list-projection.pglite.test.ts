/** Real SQL pagination/projection with explicit caller/kernel ports; this is not an authentication or RLS proof. */
import {PGlite}from '@electric-sql/pglite'
import {PgDialect}from 'drizzle-orm/pg-core'
import {getTableColumns,sql}from 'drizzle-orm'
import {afterAll,afterEach,beforeAll,expect,it,vi}from 'vitest'
import {claims}from '@/db/schema'
const state=vi.hoisted(()=>({execute:null as null|((q:unknown)=>Promise<unknown[]>),ids:[] as string[],user:'member-1'}))
const org='81000000-0000-4000-8000-000000000001',other='82000000-0000-4000-8000-000000000001'
vi.mock('@/lib/api/with-api',()=>({withApi:(_options:unknown,handler:(context:unknown)=>unknown)=>handler}))
vi.mock('@/lib/db/with-rls-context',()=>({withRLSContext:async(_ctx:unknown,work:(tx:{execute:(q:unknown)=>Promise<unknown[]>})=>Promise<unknown>)=>work({execute:(q:unknown)=>state.execute!(q)})}))
vi.mock('@/lib/cases/case-authorization',()=>({getCaseActor:async()=>({organizationId:'81000000-0000-4000-8000-000000000001',userId:state.user,role:'officer'}),caseReadScope:()=>sql`TRUE`,requireCaseFilingCapacity:vi.fn()}))
vi.mock('@/lib/authority/store/route-adapter',()=>({decideCaseCapabilitiesBatch:async(_tx:unknown,input:{caseIds:string[]})=>{state.ids=input.caseIds;return new Map(input.caseIds.map(id=>[id,{'case:read':{effect:id.endsWith('000000000002')?'deny':'allow',scope:{visibility:'member_visible'}}}]))}}))
vi.mock('@/lib/procedural-rules/grievance-procedure',()=>({recordIntakeProcedureReviewIn:vi.fn()}))
vi.mock('@/lib/audit/atomic-audit',()=>({persistAtomicAudit:vi.fn()}))
vi.mock('@/lib/claims/claim-number',()=>({allocateClaimNumber:vi.fn()}))
import {GET}from '../claims/route'
let db:PGlite
beforeAll(async()=>{
 db=new PGlite()
 const fields=Object.values(getTableColumns(claims)).map(column=>`"${column.name}" ${['id','claim_id','organization_id'].includes(column.name)?'uuid':column.name==='metadata'?'jsonb':['created_at','updated_at'].includes(column.name)?'timestamptz':'text'}`)
 await db.exec(`CREATE TABLE claims(${fields.join(',')});CREATE TABLE grievances(id uuid,organization_id uuid,status text,resolved_at timestamptz,closed_at timestamptz);CREATE TABLE case_authority_scopes(organization_id uuid,case_id uuid,claim_id uuid,grievance_id uuid,grievance_mirror_id uuid,mirror_recorded_at timestamptz)`)
 state.execute=async query=>{const q=new PgDialect().sqlToQuery(query as ReturnType<typeof sql>);return(await db.query(q.sql,q.params)).rows}
 await db.query(`INSERT INTO claims(claim_id,organization_id,member_id,status,priority,created_at,metadata,ai_score,description)
  SELECT ('85000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,$1,'member-1','submitted','medium','2026-01-01'::timestamptz+n*interval '1 second','{"private_working_file":true}','PRIVATE_SCORE','member supplied description' FROM generate_series(1,221)n`,[org])
 await db.query(`INSERT INTO claims(claim_id,organization_id,member_id,status,priority,created_at)VALUES('86000000-0000-4000-8000-000000000001',$1,'someone-else','submitted','medium',now()),('87000000-0000-4000-8000-000000000001',$2,'member-1','submitted','medium',now())`,[org,other])
})
afterAll(async()=>{await db.close()})
afterEach(()=>{state.ids=[]})
it('keeps all authorized pages beyond200, totals exclude canonical denials, staff title gives no other-member access, and working fields stay private',async()=>{
 const read=async(page:number)=>GET({request:new Request(`http://local/api/claims?limit=100&page=${page}`),organizationId:org,userId:'member-1'} as never) as unknown as Promise<{data:Record<string,unknown>[];pagination:{total:number;totalPages:number}}>
 const first=await read(1),second=await read(2),third=await read(3)
 expect(first.pagination).toMatchObject({total:220,totalPages:3})
 expect([first.data.length,second.data.length,third.data.length]).toEqual([100,100,20])
 const rows=[...first.data,...second.data,...third.data]
 expect(new Set(rows.map(row=>row.claimId)).size).toBe(220)
 for(const row of rows){expect(row.memberId).toBe('member-1');for(const key of ['metadata','aiScore','meritConfidence','complexityScore'])expect(row).not.toHaveProperty(key)}
 expect(state.ids).toHaveLength(221)
 expect(state.ids.every(id=>id.startsWith('85000000-'))).toBe(true)
})
it('does not return a projection under a mismatched canonical actor',async()=>{
 state.user='different-user'
 try{await expect(GET({request:new Request('http://local/api/claims'),organizationId:org,userId:'member-1'} as never)).rejects.toMatchObject({code:'FORBIDDEN'})}finally{state.user='member-1'}
})
