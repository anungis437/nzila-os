/** Genuine restricted LOGIN / verified tenant-session proof of0107 data boundaries.
 * Synthetic PostgreSQL delivery evidence only; no provider/HTTP or feature activation claim. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { nativeActionUrl, withNativeCanonicalActor, installNativeBusinessContext } from '../../scripts/runtime/native-canonical-fixture'
import { seedDeclaredCanonicalActor } from './native-declared-actor'
import { requireNativeSourceIndex } from './native-index-contract'
import { NOTIFICATION_PROVIDER_CATALOG_QUERY, notificationProviderIdentityViolations, NOTIFICATION_PROVIDER_CONTEXT, NOTIFICATION_PROVIDER_GUARD } from '../auth/notification-provider-identity'

type Tx = Parameters<Parameters<ReturnType<typeof drizzle>['transaction']>[0]>[0]
const ORG_A = randomUUID(), ORG_B = randomUUID(), ACTOR_A = 'integrity-a:' + randomUUID(), ACTOR_B = 'integrity-b:' + randomUUID()
const actor = (org: string) => org === ORG_A ? ACTOR_A : ACTOR_B
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }
describe('current canonical employer and delivery source integrity', () => {
  let operator: pg.Client, runtime: pg.Pool, system: pg.Pool, providerEventIndex: string
  const roleTx = async <T>(role: 'union_eyes_runtime' | 'union_eyes_system', org: string, work: (client: pg.PoolClient, tx: Tx) => Promise<T>) => {
    const run = async (binding?: Parameters<typeof installNativeBusinessContext>[1]) => {
      const client = await (role === 'union_eyes_runtime' ? runtime : system).connect()
      try { return await drizzle(client).transaction(async tx => {
        await tx.execute(sql.raw('SET LOCAL ROLE ' + role))
        if (binding) await installNativeBusinessContext(statement => tx.execute(statement), binding)
        return work(client, tx)
      }) } finally { client.release() }
    }
    return role === 'union_eyes_runtime' ? withNativeCanonicalActor(actor(org), org, run) : run()
  }
  const delivery = (client: pg.PoolClient, org: string, message: string | null, event: string, notification = randomUUID()) =>
    client.query(`INSERT INTO notification_delivery_log(id,organization_id,notification_id,event,event_timestamp,provider_id,external_event_id,created_at)
      VALUES($1,$2,$3,$4,now(),'synthetic',$5,now()) RETURNING id`, [randomUUID(),org,notification,event,message])
  const employer = (client: Pick<pg.PoolClient, 'query'>, org: string, id = randomUUID(), parent: string | null = null) =>
    client.query(`INSERT INTO employers(id,organization_id,name,employer_type,status,created_at,updated_at,parent_company_id)
      VALUES($1,$2,'Synthetic integrity employer','private','active',now(),now(),$3) RETURNING id`, [id,org,parent])
  const count = async (message: string) => Number((await operator.query('SELECT count(*)::int AS count FROM notification_delivery_log WHERE external_event_id=$1',[message])).rows[0].count)
  beforeAll(async () => {
    assert.ok(process.env.UE_AUTHORITY_COMBINED_URL, 'Owned prepared current canonical clone required; no skip/fallback')
    for (const key of ['UE_NATIVE_RUNTIME_URL','UE_NATIVE_SYSTEM_URL','AUTH_DATABASE_URL','AUTH_SYSTEM_DATABASE_URL'])
      assert.ok(process.env[key], 'Four distinct restricted native credentials are mandatory: ' + key)
    expect(new Set(['UE_NATIVE_RUNTIME_URL','UE_NATIVE_SYSTEM_URL','AUTH_DATABASE_URL','AUTH_SYSTEM_DATABASE_URL'].map(key => new URL(process.env[key]!).username)).size).toBe(4)
    operator = new pg.Client({ connectionString: process.env.UE_AUTHORITY_COMBINED_URL }); await operator.connect()
    expect(await notificationProviderIdentityViolations((await operator.query(NOTIFICATION_PROVIDER_CATALOG_QUERY)).rows)).toEqual([])
    providerEventIndex = await requireNativeSourceIndex(operator,{table:'notification_delivery_log',keys:['external_event_id','event'],unique:true,predicate:'external_event_id IS NOT NULL'})
    runtime = new pg.Pool({ connectionString: nativeActionUrl('union_eyes_runtime'), max: 3 })
    system = new pg.Pool({ connectionString: nativeActionUrl('union_eyes_system'), max: 3 })
    for (const org of [ORG_A,ORG_B]) {
      await operator.query(`INSERT INTO organizations(id,name,slug,organization_type,hierarchy_path,hierarchy_level,sectors,clc_affiliated,member_count,active_member_count,settings,features_enabled,status,created_at,updated_at,remittance_day)
        VALUES($1,'Synthetic integrity',$2,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`,[org,'integrity-'+org])
      await seedDeclaredCanonicalActor(operator,actor(org),org,'admin')
    }
  },120_000)
  afterAll(async () => { await runtime?.end(); await system?.end(); await operator?.end() })
  it('uses distinct restricted LOGIN principals and leaves the private guard uncallable', async () => {
    for (const [role,pool] of [['union_eyes_runtime',runtime],['union_eyes_system',system]] as const) {
      const identity = (await pool.query('SELECT session_user,current_user,rolsuper,rolbypassrls,rolcreaterole,rolcreatedb FROM pg_roles WHERE rolname=session_user')).rows[0]
      expect(identity).toMatchObject({rolsuper:false,rolbypassrls:false,rolcreaterole:false,rolcreatedb:false})
      expect(identity.current_user).toBe(identity.session_user)
      await expect(roleTx(role,ORG_A,client=>client.query(`SELECT public.${NOTIFICATION_PROVIDER_GUARD}()`))).rejects.toMatchObject({code:'42501'})
    }
  })
  it('preserves all employer parent cases with a whole nullable tenant FK and a self CHECK', async () => {
    const parentA = randomUUID(), parentB = randomUUID(), child = randomUUID()
    await roleTx('union_eyes_runtime',ORG_A,client=>employer(client,ORG_A,parentA))
    await roleTx('union_eyes_runtime',ORG_B,client=>employer(client,ORG_B,parentB))
    await roleTx('union_eyes_runtime',ORG_A,client=>employer(client,ORG_A,child,parentA))
    // Canonical source RLS rejects an invisible/wrong tuple before PostgreSQL's FK/CHECK phase.
    expect((await roleTx('union_eyes_runtime',ORG_A,client=>client.query('SELECT id FROM employers WHERE id=$1',[parentB]))).rows).toEqual([])
    await expect(roleTx('union_eyes_runtime',ORG_A,client=>employer(client,ORG_A,randomUUID(),parentB))).rejects.toMatchObject({code:'42501'})
    const self = randomUUID()
    await expect(roleTx('union_eyes_runtime',ORG_A,client=>employer(client,ORG_A,self,self))).rejects.toMatchObject({code:'42501'})
    // The owned setup principal separately proves both physical constraints remain enforced beneath RLS.
    await expect(employer(operator,ORG_A,randomUUID(),parentB)).rejects.toMatchObject({code:'23503',constraint:'employers_parent_org_fk'})
    await expect(employer(operator,ORG_A,self,self)).rejects.toMatchObject({code:'23514',constraint:'employers_parent_not_self_ck'})
    await expect(operator.query('UPDATE employers SET organization_id=$2 WHERE id=$1',[parentA,ORG_B])).rejects.toMatchObject({code:'23503',constraint:'employers_parent_org_fk'})
    expect((await operator.query('SELECT organization_id,parent_company_id FROM employers WHERE id=$1',[child])).rows).toEqual([{organization_id:ORG_A,parent_company_id:parentA}])
  })
  it('allows same-tenant runtime evidence and refuses a foreign owner despite RLS hiding its source row', async () => {
    const message = 'runtime:' + randomUUID()
    await roleTx('union_eyes_runtime',ORG_A,client=>delivery(client,ORG_A,message,'accepted'))
    await roleTx('union_eyes_runtime',ORG_A,client=>delivery(client,ORG_A,message,'delivered'))
    const visible = await roleTx('union_eyes_runtime',ORG_B,client=>client.query('SELECT id FROM notification_delivery_log WHERE external_event_id=$1',[message]))
    expect(visible.rows).toEqual([])
    await expect(roleTx('union_eyes_runtime',ORG_B,client=>delivery(client,ORG_B,message,'bounced'))).rejects.toMatchObject({code:'23505',constraint:'notification_delivery_log_provider_owner'})
    expect(await count(message)).toBe(2)
  })
  it('permits unrestricted null-ID failure observations while preserving exact blank-ID ownership', async () => {
    for (let i=0;i<2;i++) await roleTx('union_eyes_system','',client=>delivery(client,ORG_A,null,'failed'))
    await roleTx('union_eyes_system','',client=>delivery(client,ORG_A,'','accepted'))
    await expect(roleTx('union_eyes_system','',client=>delivery(client,ORG_B,'','delivered'))).rejects.toMatchObject({code:'23505'})
  })
  it('restores caller private settings and refuses unsupported stale-snapshot isolation before evidence writes', async () => {
    await roleTx('union_eyes_runtime',ORG_A,async client => {
      const prior = JSON.stringify({messageId:'unrelated-native-scope'})
      await client.query('SELECT set_config($1,$2,true)',[NOTIFICATION_PROVIDER_CONTEXT,prior])
      await delivery(client,ORG_A,'scope:'+randomUUID(),'accepted')
      expect((await client.query('SELECT current_setting($1,true) AS context',[NOTIFICATION_PROVIDER_CONTEXT])).rows[0].context).toBe(prior)
    })
    const message = 'repeatable-read:' + randomUUID()
    await expect(roleTx('union_eyes_system','',async client=> {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
      await delivery(client,ORG_A,message,'accepted')
    })).rejects.toMatchObject({code:'25001',message:'notification provider identity requires READ COMMITTED'})
    expect(await count(message)).toBe(0)
  })
  it('settles genuinely concurrent first-owner claims under an observed advisory wait', async () => {
    const message = 'concurrent-owner:' + randomUUID(), inserted = deferred(), release = deferred(), secondStarted = deferred()
    let firstPid = 0, secondPid = 0
    const first = roleTx('union_eyes_system','',async client=> {
      firstPid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
      await delivery(client,ORG_A,message,'accepted'); inserted.resolve(); await release.promise
    }).then(()=>({error:null}),error=>{inserted.resolve();return{error}})
    await inserted.promise
    const second = roleTx('union_eyes_system','',async client=> {
      secondPid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid; secondStarted.resolve()
      return delivery(client,ORG_B,message,'delivered')
    }).then(()=>({error:null}),error=>({error}))
    await secondStarted.promise
    let blocked = false
    try {
      const end = Date.now()+5000
      while(Date.now()<end) {
        const lock = (await operator.query(`SELECT $1::int=ANY(pg_blocking_pids($2::int)) AS blocked,
          EXISTS(SELECT FROM pg_locks WHERE pid=$2 AND locktype='advisory' AND NOT granted) AS advisory`,[firstPid,secondPid])).rows[0]
        if(lock.blocked && lock.advisory){blocked=true;break}
        await new Promise(done=>setTimeout(done,20))
      }
    } finally { release.resolve(); const firstResult = await first; if(firstResult.error) throw firstResult.error }
    const result = await second
    expect(blocked).toBe(true)
    expect(result.error).toMatchObject({code:'23505',constraint:'notification_delivery_log_provider_owner'})
    expect((await operator.query('SELECT organization_id,event FROM notification_delivery_log WHERE external_event_id=$1',[message])).rows).toEqual([{organization_id:ORG_A,event:'accepted'}])
  })
  it('arbitrates duplicate events and the actual callback service reports duplicate without aborting its transaction', async () => {
    const message = 'callback:' + randomUUID(), queue = randomUUID()
    await roleTx('union_eyes_system','',client=>delivery(client,ORG_A,message,'accepted',queue))
    const {recordProviderCallback} = await import('../../lib/services/delivery-reconciliation')
    const run = () => roleTx('union_eyes_system','',async (_client,tx)=>recordProviderCallback({providerMessageId:message,event:'delivered',providerId:'synthetic',webhookId:randomUUID()},tx as never))
    const results = await Promise.all([run(),run()])
    expect(results.sort()).toEqual(['duplicate','recorded'])
    expect((await operator.query(`SELECT count(*)::int AS count FROM notification_delivery_log WHERE external_event_id=$1 AND event='delivered'`,[message])).rows[0].count).toBe(1)
    await expect(roleTx('union_eyes_system','',client=>delivery(client,ORG_A,message,'delivered',queue))).rejects.toMatchObject({code:'23505',constraint:providerEventIndex})
  })
  it('rolls back first-owner evidence and releases ownership for the next real transaction', async () => {
    const message = 'rollback:' + randomUUID()
    await expect(roleTx('union_eyes_system','',async client=>{await delivery(client,ORG_A,message,'accepted');await client.query('SELECT 1/0')})).rejects.toMatchObject({code:'22012'})
    expect(await count(message)).toBe(0)
    await roleTx('union_eyes_system','',client=>delivery(client,ORG_B,message,'accepted'))
    expect((await operator.query('SELECT organization_id FROM notification_delivery_log WHERE external_event_id=$1',[message])).rows).toEqual([{organization_id:ORG_B}])
  })
})
