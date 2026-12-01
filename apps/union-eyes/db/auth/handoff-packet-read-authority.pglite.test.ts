/** Actual compiled read predicate + canonical SQL/session/authority fixtures.
 * UE_CASE_DOMAIN_NATIVE=1 reuses the existing owned PG16 fixture. Synthetic
 * component rows are not audited packet-command, browser or provider proof. */
import {createHash,randomUUID} from 'node:crypto'
import {afterAll,beforeAll,expect,it} from 'vitest'
import {caseDomainFixture} from '../__tests__/case-primary-domain-testkit'
import {boundedCaseIdentityFunctionViolations} from './formal-person-identity'
import {FORMAL_PERSON_IDENTITY_OWNER} from './formal-person-source-interface'
import {compileHandoffPacketJsonSql} from './handoff-packet-json-source'
import {HANDOFF_PACKET_PRIVATE_SOURCE_POLICY} from './handoff-packet-private-source-policy'
import {PACKET_RECEIPT_EXPECTED_POLICIES} from './packet-lifecycle-authority'
import {verifyHandoffArchiveSource,verifyHandoffPacketIntegrityProjection} from '../../lib/representation-workflows/handoff-archive-contract'
import {HANDOFF_PACKET_VERSION,sha256Of} from '../../lib/representation-workflows/packet-digest'
import {packetSourceFingerprint} from '../../lib/representation-workflows/packet-lifecycle-source'
import {compileHandoffPacketReadSql,HANDOFF_PACKET_READ_BODY,HANDOFF_PACKET_READ_ARGUMENTS,HANDOFF_PACKET_READ_CATALOG_QUERY,HANDOFF_PACKET_READ_FUNCTIONS,handoffPacketReadViolations} from './handoff-packet-read-authority'
let f:Awaited<ReturnType<typeof caseDomainFixture>>
const internal=randomUUID(),limited=randomUUID(),unrelatedNamed=randomUUID(),historical=randomUUID(),unknownMode=randomUUID()
let originalInternal:Record<string,unknown>
const secret='PRIVATE CASE narrative and document name — éé 日本語'
function snapshot(id:string,recipient:string,mode:string|null){
 const content={caseRecord:mode==='limited'?{id:f.caseId,status:'filed'}:{id:f.caseId,status:'filed',narrative:secret},timeline:[],deadlines:[],representationRecords:mode==='internal'?[{payload:{ratio:1.5,threshold:1e-7}}]:[],documents:[]}
 const sections=Object.entries(content).map(([name,value])=>({name,count:Array.isArray(value)?value.length:1,sha256:sha256Of(value)}))
 const body={version:HANDOFF_PACKET_VERSION,packetId:id,grievanceId:f.caseId,recipientUserId:recipient,assembledBy:f.actor,handoffRecordId:null,contentPolicy:mode===null?null:{mode,artifact:'admitted_document_reference_manifest',recipientCanReadInternal:mode==='internal',purpose:'recipient_snapshot'},documents:{included:[],withheld:[]},sections}
 const packetSha256=sha256Of({manifest:body,content});return {content,manifest:{...body,packetSha256},packetSha256}
}
let originalUnrelatedRows:number
const native=process.env.UE_CASE_DOMAIN_NATIVE==='1'
beforeAll(async()=>{
 f=await caseDomainFixture(native)
 await f.db.exec(`CREATE TABLE public.grievance_handoff_packets(id uuid PRIMARY KEY,organization_id uuid NOT NULL,
  case_kind text NOT NULL,claim_id uuid,grievance_id uuid,recipient_user_id text NOT NULL,assembled_by text NOT NULL,manifest jsonb NOT NULL,
  handoff_record_id uuid,packet_sha256 text NOT NULL,content jsonb NOT NULL,assembled_at timestamptz NOT NULL DEFAULT now(),included_documents integer NOT NULL DEFAULT 0,withheld_documents integer NOT NULL DEFAULT 0);
  ALTER TABLE public.grievance_handoff_packets OWNER TO ue_v2_owner;
  ALTER TABLE public.grievance_handoff_packets ENABLE ROW LEVEL SECURITY;ALTER TABLE public.grievance_handoff_packets FORCE ROW LEVEL SECURITY;
  GRANT SELECT,INSERT ON public.grievance_handoff_packets TO union_eyes_runtime;
  CREATE POLICY original_tenant_read ON public.grievance_handoff_packets FOR SELECT TO union_eyes_runtime
   USING(user_management.auth_business_org_authorized(organization_id,NULL::text[]) AND organization_id::text=current_setting('app.current_org_id',true));
  CREATE POLICY original_tenant_insert ON public.grievance_handoff_packets FOR INSERT TO union_eyes_runtime
   WITH CHECK(user_management.auth_business_org_authorized(organization_id,NULL::text[]) AND organization_id::text=current_setting('app.current_org_id',true));`)
 await f.seed(async()=>{
  const directory=randomUUID()
  await f.db.query("INSERT INTO public.organization_members(id,organization_id,user_id,status) VALUES($1,$2,$3,'active')",[directory,f.org,f.member])
  await f.db.query("INSERT INTO public.grievances(id,organization_id,created_by,grievant_id,represented_member_user_id,has_legal_implications,is_confidential) VALUES($1,$2,$3,$4,$3,false,false)",[f.caseId,f.org,f.member,directory])
  await f.db.query("UPDATE public.claims SET metadata=jsonb_build_object('escalatedGrievanceId',$1::text,'escalationKernelIdentity',$1::text) WHERE claim_id=$1::uuid",[f.caseId])
  await f.db.query("INSERT INTO public.case_authority_scopes(id,organization_id,case_id,claim_id,grievance_mirror_id,mirror_recorded_at,mirror_recorded_by) VALUES(gen_random_uuid(),$1,$2,$2,$2,now(),$3)",[f.org,f.caseId,f.actor])
  await f.db.query("INSERT INTO public.ue_authority_resource_relationships(organization_id,principal_user_id,resource_type,resource_id,relation,origin,granted_by,issuance_rule_id,effective_at) SELECT organization_id,'collaborator',resource_type,resource_id,relation,origin,granted_by,issuance_rule_id,effective_at FROM public.ue_authority_resource_relationships WHERE organization_id=$1 AND resource_id=$2 AND principal_user_id=$3",[f.org,f.caseId,f.actor])
 })
 for(const [id,recipient,mode]of [[internal,f.member,'internal'],[limited,f.member,'limited'],[unrelatedNamed,'unrelated-member','limited'],[historical,f.member,null],[unknownMode,f.member,'future-mode']] as const){
  const value=snapshot(id,recipient,mode)
  await f.db.query(`INSERT INTO public.grievance_handoff_packets(id,organization_id,case_kind,claim_id,grievance_id,recipient_user_id,assembled_by,manifest,packet_sha256,content) VALUES($1,$2,'grievance',NULL,$3,$4,$5,$6,$7,$8)`,[id,f.org,f.caseId,recipient,f.actor,value.manifest,value.packetSha256,value.content])
 }
 originalInternal=(await f.db.query('SELECT * FROM public.grievance_handoff_packets WHERE id=$1',[internal])).rows[0]
 for(const [actor,role]of [['unrelated-member','member'],['generic-admin','admin'],['unrelated-platform','system_admin']]){
  await f.db.query("INSERT INTO user_management.users(user_id,email,email_verified,is_active,lifecycle_state) VALUES($1,$2,true,true,'active')",[actor,actor+'@example.invalid'])
  await f.db.query('INSERT INTO user_management.organization_users VALUES($1,$2,$3,true)',[actor,f.org,role])
  await f.db.query("INSERT INTO user_management.user_sessions(user_id,organization_id,session_token_hash,is_active,expires_at) VALUES($1,$2,$3,true,now()+interval '1 hour')",[actor,f.org,createHash('sha256').update('synthetic-domain-session').digest('hex')])
 }
 originalUnrelatedRows=(await f.tenant('unrelated-member',tx=>tx.query('SELECT id FROM public.grievance_handoff_packets'))).rows.length
 await f.db.exec(compileHandoffPacketJsonSql())
 await f.db.exec(`GRANT SELECT(id,organization_id,case_kind,claim_id,grievance_id,recipient_user_id,assembled_by,handoff_record_id,packet_sha256,manifest,content,assembled_at,included_documents,withheld_documents) ON public.grievance_handoff_packets TO ${FORMAL_PERSON_IDENTITY_OWNER};
 CREATE POLICY ${HANDOFF_PACKET_PRIVATE_SOURCE_POLICY.name} ON public.grievance_handoff_packets FOR SELECT TO ${FORMAL_PERSON_IDENTITY_OWNER} USING(${HANDOFF_PACKET_PRIVATE_SOURCE_POLICY.predicate});`)
 await f.db.exec(compileHandoffPacketReadSql())
},60000)
afterAll(async()=>{await f?.db.close()})
const read=(actor:string)=>f.tenant(actor,tx=>tx.query<{id:string}>('SELECT id FROM public.grievance_handoff_packets ORDER BY id'))
it('reproduces the old live-tenant read and denies unrelated member, generic admin and platform titles after the actual policy',async()=>{
 expect(originalUnrelatedRows).toBe(5)
 for(const actor of ['unrelated-member','generic-admin','unrelated-platform'])expect((await read(actor)).rows).toEqual([])
})
it('restricts raw snapshots to named participants with actual current case authority',async()=>{
 expect((await read(f.actor)).rows.map(r=>r.id).sort()).toEqual([internal,limited,unrelatedNamed].sort())
 expect((await read(f.member)).rows.map(r=>r.id)).toEqual([limited])
 // A stored recipient label cannot substitute a real current same-case read.
 expect((await read('unrelated-member')).rows).toEqual([])
})
it('refuses missing user, organization, bearer and a foreign organization without changing packet history',async()=>{
 const before=(await f.db.query('SELECT * FROM public.grievance_handoff_packets ORDER BY id')).rows
 for(const [setting,value]of [['app.current_user_id',''],['app.current_org_id',''],['app.current_session_token','invalid'],['app.current_org_id',randomUUID()]])
  await f.tenant(f.actor,async tx=>{
   await tx.query('SELECT set_config($1,$2,true)',[setting,value])
   expect((await tx.query('SELECT id FROM public.grievance_handoff_packets')).rows).toEqual([])
  })
 expect((await f.db.query('SELECT * FROM public.grievance_handoff_packets ORDER BY id')).rows).toEqual(before)
})
it('requires actual current authority again after assignment revocation and never upgrades a member-visible packet to internal',async()=>{
 const before=(await f.db.query('SELECT * FROM public.grievance_handoff_packets ORDER BY id')).rows
 await f.seed(()=>f.db.query("UPDATE public.ue_authority_resource_relationships SET status='revoked',revoked_at=clock_timestamp(),revoked_by='fixture-revoker' WHERE organization_id=$1 AND resource_type='case' AND resource_id=$2 AND principal_user_id=$3",[f.org,f.caseId,f.actor]))
 try{
  expect((await read(f.actor)).rows).toEqual([])
  expect((await read(f.member)).rows.map(r=>r.id)).toEqual([limited])
 }finally{await f.seed(()=>f.db.query("UPDATE public.ue_authority_resource_relationships SET status='active',revoked_at=NULL,revoked_by=NULL WHERE organization_id=$1 AND resource_type='case' AND resource_id=$2 AND principal_user_id=$3",[f.org,f.caseId,f.actor]))}
 expect((await f.db.query('SELECT * FROM public.grievance_handoff_packets ORDER BY id')).rows).toEqual(before)
})
it('retains FORCE RLS and refuses raw system escalation',async()=>{
 await expect(f.tenant(f.actor,async tx=>{await tx.exec('SET LOCAL row_security=off');await tx.query('SELECT id FROM public.grievance_handoff_packets')})).rejects.toMatchObject({code:'42501'})
 await f.db.exec('SET SESSION AUTHORIZATION union_eyes_runtime')
 try{await expect(f.tenant(f.actor,tx=>tx.exec('SET LOCAL ROLE union_eyes_system'))).rejects.toMatchObject({code:'42501'})}
 finally{await f.db.exec('RESET ROLE;SET SESSION AUTHORIZATION postgres;RESET ROLE')}
})
it('binds full actual function metadata and ACL, rejects overloads and refuses missing complete source policy context',async()=>{
 const rows=(await f.db.query(HANDOFF_PACKET_READ_CATALOG_QUERY)).rows
 expect(rows).toHaveLength(4)
 for(const f of HANDOFF_PACKET_READ_FUNCTIONS){
 const actual=rows.filter(r=>r.proname===f.name)
 const profile={name:f.name,body:f.body,arguments:f.args,argumentNames:f.names,argumentTypes:f.types,returns:f.returns,defaultCount:0,defaults:null}
 expect(boundedCaseIdentityFunctionViolations(actual,profile)).toEqual([])
 for(const delta of [{prosrc:'RETURN true;'},{owner:'postgres'},{runtime_execute:false},{system_execute:true},{public_execute:true},{reader_create:true},{proconfig:['search_path=public']},{exact_acl:false}])
  expect(boundedCaseIdentityFunctionViolations(actual.map(r=>({...r,...delta})),profile)).not.toEqual([])
 expect(boundedCaseIdentityFunctionViolations([...actual,...actual],profile)).not.toEqual([])
 }
 expect(await handoffPacketReadViolations(rows)).toContain('Complete current packet read policy source context is absent')
 await expect(f.db.exec(compileHandoffPacketReadSql())).rejects.toThrow('requires exact attested reconciliation')
})

it('keeps the original internal metadata list including historical unknown modes without granting raw content',async()=>{
 expect((await read('collaborator')).rows).toEqual([])
 const rows=await f.tenant('collaborator',async tx=>(await tx.query<{value:Record<string,unknown>[]}>('SELECT public.ue_handoff_packet_metadata_v1($1,$2) value',[f.org,f.caseId])).rows[0].value)
 expect(rows.map(r=>r.id).sort()).toEqual([internal,limited,unrelatedNamed,historical,unknownMode].sort())
 expect(rows.every(r=>Object.keys(r).sort().join(',')==='assembled_at,assembled_by,id,included_documents,manifest,packet_sha256,recipient_user_id,withheld_documents')).toBe(true)
 expect(JSON.stringify(rows)).not.toContain(secret)
 for(const actor of [f.member,'unrelated-member','generic-admin'])
  expect(await f.tenant(actor,async tx=>(await tx.query<{value:unknown}>('SELECT public.ue_handoff_packet_metadata_v1($1,$2) value',[f.org,f.caseId])).rows[0].value)).toEqual([])
})
it('refuses forged assemblers and unrelated insertions while retaining a legitimate export source',async()=>{
 const make=(actor:string,assembler:string)=>f.tenant(actor,tx=>tx.query("INSERT INTO public.grievance_handoff_packets(id,organization_id,case_kind,grievance_id,recipient_user_id,assembled_by,manifest,packet_sha256,content) VALUES(gen_random_uuid(),$1,'grievance',$2,$3,$4,$5,$6,$7)",[f.org,f.caseId,f.member,assembler,originalInternal.manifest,originalInternal.packet_sha256,originalInternal.content]))
 await expect(make('unrelated-member','unrelated-member')).rejects.toMatchObject({code:'42501'})
 await expect(make(f.actor,'other-assembler')).rejects.toMatchObject({code:'42501'})
 expect(await f.tenant(f.actor,async tx=>(await tx.query<{allowed:boolean}>('SELECT public.ue_handoff_packet_runtime_insert_v1($1,$2) allowed',[f.org,f.caseId])).rows[0].allowed)).toBe(true)
 // Keep packet history unchanged: test the physical permitted INSERT under a savepoint.
 await f.tenant(f.actor,async tx=>{await tx.exec('SAVEPOINT packet_insert');await tx.query("INSERT INTO public.grievance_handoff_packets(id,organization_id,case_kind,grievance_id,recipient_user_id,assembled_by,manifest,packet_sha256,content) VALUES(gen_random_uuid(),$1,'grievance',$2,$3,$4,$5,$6,$7)",[f.org,f.caseId,f.member,f.actor,originalInternal.manifest,originalInternal.packet_sha256,originalInternal.content]);await tx.exec('ROLLBACK TO SAVEPOINT packet_insert')})
 expect((await f.db.query('SELECT count(*)::int n FROM public.grievance_handoff_packets')).rows).toEqual([{n:5}])
})
it('returns non-content lifecycle integrity for an independent current internal handler with the exact original canonical digest',async()=>{
 const proof=await f.tenant('collaborator',async tx=>(await tx.query<{value:unknown}>('SELECT public.ue_handoff_packet_lifecycle_integrity_v1($1,$2,$3) value',[f.org,f.caseId,internal])).rows[0].value)
 expect(JSON.stringify(proof)).not.toContain(secret)
 const valid=verifyHandoffPacketIntegrityProjection(proof as Parameters<typeof verifyHandoffPacketIntegrityProjection>[0])
 const original=verifyHandoffArchiveSource(originalInternal as Parameters<typeof verifyHandoffArchiveSource>[0])
 expect(valid.sourceSha256).toBe(packetSourceFingerprint(original))
 expect(valid.manifest).toEqual(original.manifest)
 expect(await f.tenant('unrelated-member',async tx=>(await tx.query<{value:unknown}>('SELECT public.ue_handoff_packet_lifecycle_integrity_v1($1,$2,$3) value',[f.org,f.caseId,internal])).rows[0].value)).toBeNull()
 await f.db.query("UPDATE public.grievance_handoff_packets SET content=jsonb_set(content,'{caseRecord,narrative}','\"tampered\"') WHERE id=$1",[internal])
 try{const changed=await f.tenant('collaborator',async tx=>(await tx.query<{value:unknown}>('SELECT public.ue_handoff_packet_lifecycle_integrity_v1($1,$2,$3) value',[f.org,f.caseId,internal])).rows[0].value);expect(()=>verifyHandoffPacketIntegrityProjection(changed as Parameters<typeof verifyHandoffPacketIntegrityProjection>[0])).toThrow()}
 finally{await f.db.query('UPDATE public.grievance_handoff_packets SET content=$2 WHERE id=$1',[internal,originalInternal.content])}
})
it('binds the actual private-source policy deparse to the current companion descriptor',async()=>{
 const actual=(await f.db.query("SELECT schemaname,tablename,policyname,permissive,roles::text[] AS roles,cmd,qual,with_check FROM pg_policies WHERE schemaname='public' AND tablename='grievance_handoff_packets' AND policyname=$1",[HANDOFF_PACKET_PRIVATE_SOURCE_POLICY.name])).rows
 expect(actual,JSON.stringify(actual,null,2)).toEqual(PACKET_RECEIPT_EXPECTED_POLICIES.filter(p=>p.policyname===HANDOFF_PACKET_PRIVATE_SOURCE_POLICY.name))
})
