/** Real packet selection and ZIP download over controlled PGlite source rows. Authority, storage, scan and
 * audit are explicit component ports; this is not native RLS, scanner, HTTP or delivery qualification. */
import { createHash, randomUUID } from 'node:crypto'
import JSZip from 'jszip'
import type { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { CASE_SUBMISSION_PURPOSE, STAFF_EVIDENCE_MATTER } from '@/lib/documents/case-submission-contract'
import { sha256Of, HANDOFF_PACKET_VERSION } from '../packet-digest'
import { packetDocumentsIn } from '../packet-documents'
import { downloadHandoffArchive } from '../handoff-archive'
const state=vi.hoisted(()=>({db:null as unknown,bytes:new Map<string,Buffer>(),audits:[] as unknown[],auditUnavailable:false}))
vi.mock('@/lib/db/with-rls-context',()=>({withRLSContext:async (_input:unknown,fn:(tx:unknown)=>Promise<unknown>)=>
  (state.db as {transaction:(fn:(tx:unknown)=>Promise<unknown>)=>Promise<unknown>}).transaction(fn)}))
vi.mock('@/lib/authority/store/route-adapter',async original=>({...await original<typeof import('@/lib/authority/store/route-adapter')>(),decideCase:async()=>({effect:'allow'})}))
vi.mock('@/lib/authority/store/read-lock',()=>({lockAuthorityReadSet:async()=>{}}))
vi.mock('@/lib/documents/case-document-read',()=>({caseDocumentReadDecisionsIn:async (_tx:unknown,_actor:unknown,ids:string[])=>new Map(ids.map(id=>[id,{effect:'allow'}]))}))
vi.mock('@/lib/representation-workflows/packet-recipient',()=>({authorizePacketRecipientIn:async()=>{throw new Error('Unexpected recipient substitution')}}))
vi.mock('@/lib/documents/intake-storage',()=>({blobIntakeStorage:{read:async(key:string)=>{
  const bytes=state.bytes.get(key);if(!bytes)throw new Error('Missing controlled bytes');return bytes}}}))
vi.mock('@/lib/security/clamav',()=>({scanBufferWithClamAV:async()=>({status:'clean',engine:'clamav'})}))
vi.mock('@/lib/audit/atomic-audit',()=>({persistAtomicAudit:async(_tx:unknown,entry:unknown)=>{if(state.auditUnavailable)throw new Error('Controlled audit failure');state.audits.push(entry)}}))
const org=randomUUID(),caseId=randomUUID(),docId=randomUUID(),v1=randomUUID(),v2=randomUUID(),i1=randomUUID(),i2=randomUUID(),actor={organizationId:org,userId:'synthetic-recipient'}
const bytes1=Buffer.from('original staff evidence'),bytes2=Buffer.from('revised staff evidence'),hash=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex')
const key1=`documents/${org}/intake/${i1}/original`,key2=`documents/${org}/intake/${i2}/revised`
let pg:PGlite
beforeAll(async()=>{
  const {createTableDatabase}=await import('@/app/api/__tests__/support/pglite-tables')
  const created=await createTableDatabase([], [
    'CREATE TABLE claims(id uuid,claim_id uuid,organization_id uuid,status text,metadata jsonb)',
    'CREATE TABLE grievances(id uuid,organization_id uuid,status text,cba_id uuid,employer_id uuid)',
    'CREATE TABLE case_authority_scopes(organization_id uuid,case_id uuid,claim_id uuid,grievance_id uuid,grievance_mirror_id uuid,mirror_recorded_by text,mirror_recorded_at timestamptz)',
    `CREATE TABLE documents(id uuid,organization_id uuid,title text,name text,mime_type text,uploaded_by text,import_batch_id uuid,privacy_label text,status text,deleted_at timestamptz,
      contains_legal_privilege boolean,contains_medical_sensitive boolean,medical_sensitive boolean,disciplinary_sensitive boolean,member_pii boolean)`,
    'CREATE TABLE document_versions(id uuid,organization_id uuid,document_id uuid,version_no int,storage_key text,content_hash text,metadata jsonb,uploaded_by text,uploaded_at timestamptz)',
    `CREATE TABLE document_intakes(id uuid,organization_id uuid,principal_user_id text,matter_type text,matter_id uuid,storage_key text,content_hash text,size_bytes bigint,mime_type text,original_filename text,
      accepted_document_id uuid,accepted_version_id uuid,status text,object_state text,operation text,target_document_id uuid)`,
    'CREATE TABLE document_links(organization_id uuid,document_id uuid,linked_entity_type text,linked_entity_id uuid,linked_by text)',
    'CREATE TABLE document_access_grants(organization_id uuid,document_id uuid,user_id text,status text,can_view boolean,can_download boolean,revoked_at timestamptz,expires_at timestamptz)',
    'CREATE TABLE ue_authority_delegations(organization_id uuid,delegator_user_id text,delegate_user_id text,status text,revoked_at timestamptz)',
    'CREATE TABLE grievance_handoff_packets(id uuid,organization_id uuid,grievance_id uuid,recipient_user_id text,assembled_by text,handoff_record_id uuid,packet_sha256 text,manifest jsonb,content jsonb)',
  ]);pg=created.pg;state.db=created.db
  const proof={purpose:CASE_SUBMISSION_PURPOSE,version:1,mode:'staff_evidence',intakeId:i1,caseKind:'claim',caseId,documentId:docId,versionId:v1,principalUserId:'synthetic-staff',
    contentHash:hash(bytes1),storageKeyDigest:hash(key1),sizeBytes:bytes1.length,mimeType:'text/plain',scan:{status:'clean',engine:'clamav',scannedAt:'2026-11-30T12:00:00.000Z'}}
  await pg.query('INSERT INTO claims VALUES($1,$2,$3,$4,$5)',[randomUUID(),caseId,org,'escalated',JSON.stringify({escalatedGrievanceId:caseId,escalationKernelIdentity:caseId})])
  await pg.query("INSERT INTO grievances VALUES($1,$2,'escalated',NULL,NULL)",[caseId,org])
  await pg.query("INSERT INTO case_authority_scopes VALUES($1,$2,$2,NULL,$2,'synthetic-staff',now())",[org,caseId])
  await pg.query("INSERT INTO documents VALUES($1,$2,'Evidence','evidence.txt','text/csv','synthetic-staff',NULL,'team_confidential','active',NULL,false,false,false,false,false)",[docId,org])
  for(const [id,no,key,bytes,metadata] of [[v1,1,key1,bytes1,{caseSubmission:proof}],[v2,2,key2,bytes2,{}]] as const)
    await pg.query("INSERT INTO document_versions VALUES($1,$2,$3,$4,$5,$6,$7,'synthetic-staff',now())",[id,org,docId,no,key,hash(bytes),JSON.stringify(metadata)])
  for(const [id,version,key,bytes,matter,operation,target,mime] of [[i1,v1,key1,bytes1,STAFF_EVIDENCE_MATTER,'create_document',null,'text/plain'],[i2,v2,key2,bytes2,null,'append_version',docId,'text/plain']] as const)
    await pg.query("INSERT INTO document_intakes VALUES($1,$2,'synthetic-staff',$3,$4,$5,$6,$7,$8,'evidence.txt',$9,$10,'accepted','attached',$11,$12)",[id,org,matter,caseId,key,hash(bytes),bytes.length,mime,docId,version,operation,target])
  await pg.query("INSERT INTO document_links VALUES($1,$2,'case',$3,'synthetic-staff')",[org,docId,caseId])
  state.bytes.set(key1,bytes1);state.bytes.set(key2,bytes2)
})
afterAll(async()=>{await pg?.close()})
afterEach(()=>{vi.unstubAllEnvs();state.audits=[];state.auditUnavailable=false;state.bytes.set(key2,bytes2)})
async function selectAndRecord(){
  const [selected]=await packetDocumentsIn(state.db as RLSTx,{organizationId:org,caseId,governedFormalMirror:true})
  expect(selected.source?.admission).toBe('accepted_intake');expect(selected.source?.versionId).toBe(v2)
  const packetId=randomUUID(),descriptor={documentId:docId,...selected.source!,class:'team_confidential',basis:'kernel'}
  const content={caseRecord:{id:caseId,status:'escalated'},timeline:[],deadlines:[],representationRecords:[],documents:[{id:docId,...selected.source!,class:'team_confidential'}]}
  const body={version:HANDOFF_PACKET_VERSION,packetId,grievanceId:caseId,recipientUserId:actor.userId,assembledBy:'synthetic-staff',handoffRecordId:null,
    contentPolicy:{mode:'limited',artifact:'admitted_document_reference_manifest',recipientCanReadInternal:false,purpose:'recipient_snapshot'},documents:{included:[descriptor],withheld:[]},
    sections:(Object.keys(content) as (keyof typeof content)[]).map(name=>({name,count:name==='caseRecord'?1:content[name].length,sha256:sha256Of(content[name])}))}
  const digest=sha256Of({manifest:body,content}),manifest={...body,packetSha256:digest}
  await pg.query('INSERT INTO grievance_handoff_packets VALUES($1,$2,$3,$4,$5,NULL,$6,$7,$8)',[packetId,org,caseId,actor.userId,'synthetic-staff',digest,JSON.stringify(manifest),JSON.stringify(content)])
  return packetId
}
it('downloads the same accepted staff append version selected by packet assembly, with its own MIME and exact ZIP bytes',async()=>{
  vi.stubEnv('EVIDENCE_SEAL_KEY','controlled-version-component-seal-key-32')
  const packetId=await selectAndRecord(),archive=await downloadHandoffArchive(actor,caseId,packetId)
  const zip=await JSZip.loadAsync(archive.bytes,{checkCRC32:true}),files=Object.values(zip.files).filter(file=>!file.dir&&file.name.startsWith('documents/'))
  expect(files).toHaveLength(1);expect(await files[0].async('nodebuffer')).toEqual(bytes2)
  expect(archive.files[0].mimeType).toBe('text/plain')
  expect(state.audits).toHaveLength(1)
})

it('returns no archive when current selected bytes differ from the accepted version digest',async()=>{
  vi.stubEnv('EVIDENCE_SEAL_KEY','controlled-version-component-seal-key-32')
  const packetId=await selectAndRecord();state.bytes.set(key2,Buffer.from('corrupted selected bytes'))
  await expect(downloadHandoffArchive(actor,caseId,packetId)).rejects.toMatchObject({code:'SERVICE_UNAVAILABLE'})
  expect(state.audits).toHaveLength(0)
})
it('returns no archive when the controlled mandatory audit port rejects settlement',async()=>{
  vi.stubEnv('EVIDENCE_SEAL_KEY','controlled-version-component-seal-key-32')
  const packetId=await selectAndRecord();state.auditUnavailable=true
  await expect(downloadHandoffArchive(actor,caseId,packetId)).rejects.toThrow('Controlled audit failure')
  expect(state.audits).toHaveLength(0)
})
