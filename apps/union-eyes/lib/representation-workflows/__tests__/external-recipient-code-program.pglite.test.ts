/** Real request-ledger SQL/RLS/guard transactions with a declared current-self
 * transport port. This is not canonical session, cross-org authority or native
 * qualification. Consumption is still refused by the current constructor. */
import {PGlite} from '@electric-sql/pglite'
import {randomUUID} from 'node:crypto'
import {expect,it} from 'vitest'
import {EXTERNAL_RECIPIENT_CODE_POLICIES,EXTERNAL_RECIPIENT_TERMINAL_ID_BODY} from '../external-recipient-code-program'
import {EXTERNAL_PACKET_OWNER} from '../external-packet-owner'
import {canonicalCatalogObject} from '../../../scripts/bootstrap-v2/catalog-normalization'
import {recipientCodeFixture as fixture} from './external-recipient-code-fixture'
import {externalRecipientCodeTerminalId,externalRecipientSharingCode,EXTERNAL_RECIPIENT_CODE_OPERATION} from '../external-recipient-code'
const org=randomUUID(),user='declared:recipient',key='controlled-recipient-code-key-not-production-0001'
type Source={codeId:string;tokenSha256:string;phase:string}
type Mint={source:Source;receiptId:string;recordedNow:boolean}

async function begin(db:PGlite,who=user,organization=org,verified=true){
 await db.exec('BEGIN;SET LOCAL ROLE union_eyes_runtime')
 await db.query("SELECT set_config('app.current_user_id',$1,true),set_config('app.current_org_id',$2,true),set_config('fixture.recipient_verified',$3,true)",[who,organization,verified?'yes':'no'])
}
async function mint(db:PGlite,id:string){
 const code=externalRecipientSharingCode({codeId:id,organizationId:org,recipientUserId:user},key)
 return(await db.query<{value:Mint}>('SELECT public.ue_external_recipient_code_create_v1($1::uuid,$2) value',[id,code.tokenSha256])).rows[0].value
}
async function audit(db:PGlite,id:string,source:unknown,phase:string){
 await db.query(`INSERT INTO public.audit_logs(organization_id,user_id,resource_type,resource_id,action,details)
  VALUES($1::uuid,$2,'external_recipient_code',$3,$4,jsonb_build_object('codeId',$5::text,
   'requestHash',encode(sha256(convert_to($6::jsonb::text,'UTF8')),'hex')))`,[org,user,id,'external_recipient_code.'+phase,(source as Source).codeId,JSON.stringify(source)])
}
it('compiles every code function and shares the exact deterministic global terminal ID while private helpers stay private',async()=>{
 const db=await fixture();try{
  for(let n=0;n<5;n++){const id=randomUUID();expect((await db.query<{id:string}>('SELECT public.ue_external_recipient_terminal_id_v1($1::uuid)::text id',[id])).rows[0].id).toBe(externalRecipientCodeTerminalId(id))}
  await db.exec('SET ROLE union_eyes_runtime')
  await expect(db.query('SELECT public.ue_external_recipient_terminal_id_v1($1::uuid)',[randomUUID()])).rejects.toMatchObject({code:'42501'})
  await expect(db.query('SELECT * FROM public.ue_authority_requests')).rejects.toMatchObject({code:'42501'})
 }finally{await db.close()}
})
it('commits an exact self receipt with its audit, recovers the same intent, hides foreign identities and denies unverified transport',async()=>{
 const db=await fixture(),id=randomUUID();try{
  await begin(db);const first=await mint(db,id);expect(first.recordedNow).toBe(true);await audit(db,id,first.source,'created');await db.exec('COMMIT')
  await begin(db);const replay=await mint(db,id);expect(replay.recordedNow).toBe(false);expect(replay.source).toEqual(first.source)
  const read=(await db.query<{value:{source:Source;phase:string}}>('SELECT public.ue_external_recipient_code_read_v1($1::uuid) value',[id])).rows[0].value
  expect(read).toEqual({source:first.source,phase:'available'});await db.exec('COMMIT')
  for(const [who,organization,verified] of [['unrelated',org,true],[user,randomUUID(),true],[user,org,false]] as const){
   await begin(db,who,organization,verified)
   expect((await db.query<{value:unknown}>('SELECT public.ue_external_recipient_code_read_v1($1::uuid) value',[id])).rows[0].value).toBeNull()
   await db.exec('ROLLBACK')
  }
 }finally{await db.close()}
})
it('rolls back missing mandatory audit and immutable/raw writes without leaving a code receipt',async()=>{
 const db=await fixture(),id=randomUUID();try{
  await begin(db);await mint(db,id)
  await expect(db.exec('COMMIT')).rejects.toThrow('RECIPIENT_CODE_MANDATORY_AUDIT_REQUIRED');await db.exec('ROLLBACK;RESET ROLE')
  expect((await db.query('SELECT id FROM ue_authority_requests')).rows).toEqual([])
  await begin(db);const saved=await mint(db,id);await audit(db,id,saved.source,'created');await db.exec('COMMIT;RESET ROLE')
  await expect(db.query('UPDATE ue_authority_requests SET actor=$1 WHERE id=$2::uuid',['other',id])).rejects.toThrow('RECIPIENT_CODE_APPEND_ONLY')
  await expect(db.query('DELETE FROM ue_authority_requests WHERE id=$1::uuid',[id])).rejects.toThrow('RECIPIENT_CODE_APPEND_ONLY')
 }finally{await db.close()}
})
it('revokes only its own code once, recovers that outcome and preserves the ledger with an independently audited terminal receipt',async()=>{
 const db=await fixture(),id=randomUUID();try{
  await begin(db);const first=await mint(db,id);await audit(db,id,first.source,'created');await db.exec('COMMIT')
  await begin(db);const result=(await db.query<{value:{source:Source;receiptId:string;phase:string;recordedNow:boolean}}>('SELECT public.ue_external_recipient_code_revoke_v1($1::uuid) value',[id])).rows[0].value
  expect(result).toMatchObject({receiptId:externalRecipientCodeTerminalId(id),phase:'revoked',recordedNow:true})
  await audit(db,result.receiptId,result.source,'revoked');await db.exec('COMMIT')
  await begin(db);expect((await db.query<{value:{recordedNow:boolean}}>('SELECT public.ue_external_recipient_code_revoke_v1($1::uuid) value',[id])).rows[0].value.recordedNow).toBe(false)
  expect((await db.query<{value:{phase:string}}>('SELECT public.ue_external_recipient_code_read_v1($1::uuid) value',[id])).rows[0].value.phase).toBe('revoked');await db.exec('COMMIT;RESET ROLE')
  expect((await db.query('SELECT id FROM ue_authority_requests WHERE operation=$1',[EXTERNAL_RECIPIENT_CODE_OPERATION])).rows).toHaveLength(2)
 }finally{await db.close()}
})

// Frozen pre-change policy source: compare complete SQL truth values, including
// NULLs, rather than substituting a test authority or normalizing the new source.
const previousAuditReadPredicate=`
  organization_id::text=NULLIF(current_setting('app.current_org_id',true),'')
  AND user_id=NULLIF(current_setting('app.current_user_id',true),'') AND resource_type='external_recipient_code'
  AND action IN('external_recipient_code.created','external_recipient_code.revoked','external_recipient_code.consumed')
  AND resource_id IN(NULLIF(current_setting('ue.external_recipient_code',true),''),
   public.ue_external_recipient_terminal_id_v1(NULLIF(current_setting('ue.external_recipient_code',true),'')::uuid)::text)`
function currentAuditReadPredicate(){
 const policy=EXTERNAL_RECIPIENT_CODE_POLICIES.find(entry=>entry.name==='ue_packet_recipient_code_audit_read')
 if(!policy)throw Error('Actual recipient audit read source policy required')
 return policy.predicate
}
/** Exact audited public transport types; no canonical-session or native claim. */
async function auditPredicateDatabase(){
 const db=new PGlite()
 try{
  await db.exec(`CREATE ROLE ${EXTERNAL_PACKET_OWNER} NOLOGIN NOINHERIT;
   CREATE TABLE public.audit_logs(id integer PRIMARY KEY,organization_id uuid,user_id varchar(255),resource_type varchar(255),resource_id varchar(255),action varchar(100));
   CREATE FUNCTION public.ue_external_recipient_terminal_id_v1(code_id uuid) RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER
    SET search_path=pg_catalog AS $terminal$${EXTERNAL_RECIPIENT_TERMINAL_ID_BODY}$terminal$;`)
  return db
 }catch(error){await db.close();throw error}
}
it('preserves the complete legacy audit predicate across actor, tenant, action, resource and NULL cases with real varchar transport',async()=>{
 const db=await auditPredicateDatabase(),codeId='11111111-1111-4111-8111-111111111111',foreignCode='22222222-2222-4222-8222-222222222222'
 try{
  const terminal=(await db.query<{id:string}>('SELECT public.ue_external_recipient_terminal_id_v1($1::uuid)::text AS id',[codeId])).rows[0].id
  const records: {id:number;organization_id:string|null;user_id:string|null;resource_type:string|null;resource_id:string|null;action:string|null}[]=[]
  for(const organization of [org,'44444444-4444-4444-8444-444444444444',null])
   for(const actor of [user,'declared:other',null])
    for(const type of ['external_recipient_code','other_resource',null])
     for(const action of ['external_recipient_code.created','external_recipient_code.revoked','external_recipient_code.consumed','unrelated_action',null])
      for(const resource of [codeId,terminal,'33333333-3333-4333-8333-333333333333','not-a-uuid','',codeId+' ',null])
       records.push({id:records.length+1,organization_id:organization,user_id:actor,resource_type:type,resource_id:resource,action})
  expect(records).toHaveLength(945)
  await db.query(`INSERT INTO public.audit_logs SELECT * FROM jsonb_to_recordset($1::jsonb)
   AS source(id integer,organization_id uuid,user_id varchar(255),resource_type varchar(255),resource_id varchar(255),action varchar(100))`,[JSON.stringify(records)])
  await db.query("SELECT set_config('app.current_org_id',$1,false),set_config('app.current_user_id',$2,false)",[org,user])
  for(const context of [undefined,'',codeId,foreignCode]){
   if(context!==undefined)await db.query("SELECT set_config('ue.external_recipient_code',$1,false)",[context])
   const result=(await db.query<{mismatches:number;accepted:number;unknowns:number}>(`SELECT
    count(*) FILTER(WHERE old_value IS DISTINCT FROM new_value)::int AS mismatches,
    count(*) FILTER(WHERE new_value IS TRUE)::int AS accepted,count(*) FILTER(WHERE new_value IS NULL)::int AS unknowns
    FROM(SELECT (${previousAuditReadPredicate}) AS old_value,(${currentAuditReadPredicate()}) AS new_value FROM public.audit_logs) compared`)).rows[0]
   expect(result.mismatches).toBe(0)
   expect(result.accepted).toBe(context===codeId?6:0)
   expect(result.unknowns).toBeGreaterThan(0)
  }
  await db.query("SELECT set_config('ue.external_recipient_code','not-a-uuid',false)")
  for(const predicate of [previousAuditReadPredicate,currentAuditReadPredicate()])
   await expect(db.query(`SELECT (${predicate}) FROM public.audit_logs WHERE id=1`)).rejects.toMatchObject({code:'22P02'})
 }finally{await db.close()}
})
it('roundtrips the explicit dynamic text array verbatim and the full audit policy through the existing canonical comparator',async()=>{
 const db=await auditPredicateDatabase()
 try{
  const predicate=currentAuditReadPredicate(),start=predicate.indexOf('resource_id::text = ANY')
  expect(start).toBeGreaterThan(-1)
  const resourcePredicate=predicate.slice(start)
  const canonical=(expression:string)=>canonicalCatalogObject({kind:'policy',id:'public.audit_logs.ue_packet_recipient_code_audit_read',
   definition:{using:expression,check:null,roles:[EXTERNAL_PACKET_OWNER],command:'SELECT',permissive:'PERMISSIVE'}})
  for(const expression of [resourcePredicate,predicate]){
   await db.exec(`CREATE POLICY source_roundtrip ON public.audit_logs FOR SELECT TO ${EXTERNAL_PACKET_OWNER} USING(${expression})`)
   const read=async()=>(await db.query<{expression:string}>("SELECT pg_get_expr(polqual,polrelid) AS expression FROM pg_policy WHERE polname='source_roundtrip'")).rows[0].expression
   const first=await read()
   for(let cycle=0;cycle<3;cycle++){
    const before=await read()
    await db.exec(`DROP POLICY source_roundtrip ON public.audit_logs;CREATE POLICY source_roundtrip ON public.audit_logs FOR SELECT TO ${EXTERNAL_PACKET_OWNER} USING(${before})`)
    const after=await read()
    if(expression===resourcePredicate)expect(after).toBe(first)
    expect(canonical(after)).toEqual(canonical(first))
   }
   await db.exec('DROP POLICY source_roundtrip ON public.audit_logs')
  }
 }finally{await db.close()}
})
