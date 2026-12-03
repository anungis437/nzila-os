/** Real Django ORM under restricted canonical LOGINs and the server-minted
 * directory guard. No Django migration, provider/mail delivery or HTTP claim. */
import {spawnSync} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {resolve} from 'node:path'
import pg from 'pg'
import {afterAll,beforeAll,expect,it} from 'vitest'
import {nativeActionUrl,withNativeCanonicalActor,closeNativeCanonicalSessions} from '@/scripts/runtime/native-canonical-fixture'
import {seedDeclaredCanonicalActor} from './native-declared-actor'
import {DIRECTORY_IDENTITY_GUARD_BODY} from '@/db/auth/formal-person-identity-guards'

const ORG=randomUUID(),MEMBER='orm-member:'+randomUUID(),ADMIN='orm-admin:'+randomUUID()
const PREFIX='orm-business-'+randomUUID()+'-'
let operator:pg.Client
beforeAll(async()=>{
 nativeActionUrl('union_eyes_runtime')
 if(!process.env.UE_NATIVE_OPERATOR_URL||!process.env.AUTH_DATABASE_URL)throw Error('Owned canonical clone and real runtime/auth credentials required')
 operator=new pg.Client({connectionString:process.env.UE_NATIVE_OPERATOR_URL});await operator.connect()
 const guard=await operator.query("SELECT prosrc FROM pg_proc WHERE oid=to_regprocedure('public.ue_guard_directory_person_identity()')")
 expect(guard.rows).toEqual([{prosrc:DIRECTORY_IDENTITY_GUARD_BODY}])
 await operator.query(`INSERT INTO organizations(id,name,slug,organization_type,hierarchy_path,hierarchy_level,sectors,clc_affiliated,member_count,active_member_count,settings,features_enabled,status,created_at,updated_at,remittance_day)
 VALUES($1,'Owned ORM directory fixture',$2,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`,[ORG,'orm-'+ORG])
 await seedDeclaredCanonicalActor(operator,MEMBER,ORG,'member')
 await seedDeclaredCanonicalActor(operator,ADMIN,ORG,'admin')
})
afterAll(async()=>{await closeNativeCanonicalSessions();await operator?.end()})

async function run(scenario:'self'|'bulk'|'failure'){
 return withNativeCanonicalActor(scenario==='self'?MEMBER:ADMIN,ORG,async binding=>{
  // Pass only the runtime and auth URLs required by the actual production
  // resolve_actor bridge. No owner/system credential or general parent env.
  const env:NodeJS.ProcessEnv={NODE_ENV:'test',PATH:process.env.PATH,HOME:process.env.HOME,
   PYTHONDONTWRITEBYTECODE:'1',UE_DIRECTORY_NATIVE_RUNTIME_URL:nativeActionUrl('union_eyes_runtime'),
   UE_DIRECTORY_NATIVE_AUTH_URL:process.env.AUTH_DATABASE_URL,
   UE_DIRECTORY_NATIVE_BEARER:binding.sessionToken,UE_DIRECTORY_NATIVE_ORG:ORG,
   UE_DIRECTORY_NATIVE_SCENARIO:scenario,UE_DIRECTORY_NATIVE_PREFIX:PREFIX+scenario+'-'}
  const result=spawnSync(process.env.UE_CLEANROOM_PYTHON||'python',['-B',resolve(__dirname,'../../backend/auth_core/tests/native_directory_identity.py')],
   {cwd:resolve(__dirname,'../../backend'),env,encoding:'utf8',timeout:25000,maxBuffer:1024*1024})
  // The Python helper emits only bounded assertion labels, never SQL/URL/token.
  const lines=result.stdout.trim().split('\n').filter(Boolean)
  if(result.status!==0)throw Error('Restricted Django ORM failed: '+JSON.stringify({status:result.status,error:result.error?.name,
   stdoutSha256:createHash('sha256').update(result.stdout).digest('hex'),stderrSha256:createHash('sha256').update(result.stderr).digest('hex'),bounded:lines.at(-1)}))
  const receipt=JSON.parse(lines.at(-1)!) as {scenario:string;checks:string[];count:number}
  expect(receipt.scenario).toBe(scenario);expect(receipt.checks).toContain('real_restricted_login_and_live_canonical_bridge')
  expect(receipt.count).toBe(receipt.checks.length)
  return receipt
 })
}
it('returns the actual server UUID for own save/update and refuses other-person/retarget writes',async()=>{
 expect((await run('self')).count).toBe(4)
 expect((await operator.query('SELECT user_id FROM organization_members WHERE organization_id=$1',[ORG])).rows).toEqual([{user_id:MEMBER}])
})
it('binds batch and ON CONFLICT receipts to exact business facts without creating portal accounts',async()=>{
 expect((await run('bulk')).count).toBe(4)
 const rows=(await operator.query('SELECT user_id,status FROM organization_members WHERE organization_id=$1 AND user_id LIKE $2 ORDER BY user_id',[ORG,PREFIX+'bulk-%'])).rows
 expect(rows).toHaveLength(3)
 expect(rows.map(row=>row.status).sort()).toEqual(['active','pending','retired'])
 expect((await operator.query('SELECT user_id FROM user_management.users WHERE user_id LIKE $1',[PREFIX+'%'])).rows).toEqual([])
 expect((await operator.query('SELECT user_id FROM user_management.organization_users WHERE user_id LIKE $1',[PREFIX+'%'])).rows).toEqual([])
})
it('rolls back real batch INSERTs on incomplete or misordered receipts and rejects ignore_conflicts before SQL',async()=>{
 expect((await run('failure')).count).toBe(4)
 expect((await operator.query('SELECT user_id FROM organization_members WHERE organization_id=$1 AND user_id LIKE $2',[ORG,PREFIX+'failure-%'])).rows).toEqual([])
})
