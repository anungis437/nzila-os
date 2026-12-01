/** Executes prospective0120 source and deferred audit SQL. Identity/case ports are controlled here;
 * real-login FORCE-RLS, concurrent governance revocation and served UI proof remain separate requirements. */
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { digestOf } from '@/lib/procedural-rules/engine'
import { calendarDayInZone, organizationTimeZone } from '@/lib/deadline-engine/deadline-day'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { O,C,B,R,S,M,I,F,X,policy,binding,CASE_DECISION_GUARD_TEST_DDL,seedCaseDecisionGuardFixture } from './case-decision-fixtures'
let pg:PGlite
let legacyRowsRetained=false
const finding=()=>({...binding,sourceClause:'Synthetic abandonment',basis:'written_abandonment',missedDeadlineId:null,evidenceRef:'synthetic signed withdrawal',note:'Document reviewed by the handler.'})
const decision=()=>({...binding,sourceClause:'Synthetic referral',decision:'eligible',matterCategory:'eligible',mandateId:M,evidenceRef:'synthetic determination',note:'Explicit source applicability reviewed.'})
beforeAll(async()=>{
 pg=new PGlite()
 await pg.exec(CASE_DECISION_GUARD_TEST_DDL)
 await pg.query("INSERT INTO organizations VALUES($1,'{}','ON','{}')",[O])
 await pg.query("INSERT INTO grievances(id,organization_id,status) VALUES($1,$2,'filed')",[C,O])
 await pg.query("INSERT INTO grievance_representation_records(id,organization_id,grievance_id,record_kind,payload,recorded_by) VALUES($1,$2,$3,'abandonment',$4,'legacy-author')",[F,O,C,{...binding,evidenceRef:'Legacy opaque source-looking payload'}])
 const migration=readFileSync(path.resolve(__dirname,'../../migrations-platform/0120_case_disposition_adjudicability.sql'),'utf8')
 // Only roles are synthesized. The tested native function/check/trigger bodies are the exact prospective migration.
 await pg.exec('CREATE ROLE union_eyes_runtime;CREATE ROLE union_eyes_system;')
 for(const statement of migration.split('--> statement-breakpoint').filter(value=>value.trim()))await pg.exec(statement)
 const legacy=(await pg.query<{decision_sequence:string|null;payload:Record<string,unknown>}>('SELECT decision_sequence::text,payload FROM grievance_representation_records WHERE id=$1',[F])).rows
 legacyRowsRetained=legacy.length===1&&legacy[0].decision_sequence===null&&legacy[0].payload.evidenceRef==='Legacy opaque source-looking payload'

})
afterAll(async()=>{await pg.close()})
beforeEach(async()=>{
 await seedCaseDecisionGuardFixture(pg)
})
async function record(kind:string,payload:Record<string,unknown>,options:{id?:string;actor?:string;recordedBy?:string;parent?:string;audit?:boolean;session?:string;membership?:string;caseAllowed?:string;auditSequence?:string;sequence?:string}={}){
 await pg.exec('BEGIN')
 try{
  await pg.query("SELECT set_config('app.current_user_id',$1,true),set_config('app.current_org_id',$2,true),set_config('test.session',$3,true),set_config('test.membership',$4,true),set_config('test.case',$5,true)",[options.actor??'reviewer',O,options.session??'valid',options.membership??'active',options.caseAllowed??'allow'])
  const row=await pg.query<{id:string;decision_sequence:string}>(`INSERT INTO grievance_representation_records(id,organization_id,grievance_id,record_kind,parent_record_id,payload,recorded_by,decision_sequence) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,decision_sequence::text AS decision_sequence`,[options.id??crypto.randomUUID(),O,C,kind,options.parent??null,payload,options.recordedBy??options.actor??'reviewer',options.sequence??null])
  if(options.audit!==false)await pg.query(`INSERT INTO audit_logs(organization_id,resource_type,resource_id,user_id,action,details) VALUES($1,'grievances',$2,$3,$4,$5)`,[O,C,options.recordedBy??options.actor??'reviewer',`grievance_representation.${kind}`,{recordId:row.rows[0].id,decision:payload,decisionSequence:options.auditSequence??row.rows[0].decision_sequence}])
  await pg.exec('COMMIT');return row.rows[0].id
 }catch(error){await pg.exec('ROLLBACK');throw error}
}
describe('source-bound case decisions0120',()=>{
 it('fails closed at the int8 sequence boundary without rounding or reusing an ordinal',async()=>{await record('adjudicability_finding',decision());
  // Controlled owner fixture advances the stored ordinal; ordinary runtime has no UPDATE authority.
  await pg.exec('UPDATE grievance_representation_records SET decision_sequence=9223372036854775807');
  await expect(record('adjudicability_finding',decision())).rejects.toThrow(/out of range/);
  expect((await pg.query('SELECT decision_sequence::text FROM grievance_representation_records')).rows).toEqual([{decision_sequence:'9223372036854775807'}])})

 it('preserves preguard source-looking documentary rows as null-ordinal history without backfill',()=>{expect(legacyRowsRetained).toBe(true)})
 it('refuses a client-supplied ordinal instead of trusting a forged append order',async()=>{await expect(record('adjudicability_finding',decision(),{sequence:'100'})).rejects.toThrow(/SEQUENCE_SERVER_OWNED/)})
 it('binds the mandatory audit to the allocated decimal ordinal and rolls back on mismatch',async()=>{await expect(record('adjudicability_finding',decision(),{auditSequence:'999'})).rejects.toThrow(/MANDATORY_ATOMIC_AUDIT_REQUIRED/);expect((await pg.query('SELECT * FROM grievance_representation_records')).rows).toHaveLength(0)})

 it('records documentary written abandonment and its atomic audit without changing any case state',async()=>{await expect(record('abandonment',finding(),{actor:'handler'})).resolves.toBeTruthy()})
 it('records actual eligible and final non-adjudicable determinations separately',async()=>{await record('adjudicability_finding',decision());await record('adjudicability_finding',{...decision(),decision:'not_adjudicable'})})
 it('an independent explicitly mandated reviewer can answer an actual same-case finding',async()=>{await record('abandonment',finding(),{id:F,actor:'handler'});await expect(record('abandonment_review',{...binding,sourceClause:'Synthetic abandonment',outcome:'confirm_abandonment',beyondControlRecordId:null,mandateId:M,evidenceRef:'review document',note:'Independent documentary review.'},{parent:F})).resolves.toBeTruthy()})
 it('an explicit required parent mandate can approve the exact eligible finding',async()=>{await record('adjudicability_finding',decision(),{id:F});await pg.query('UPDATE ue_authority_mandates SET principal_user_id=$1 WHERE id=$2',['parent-approver',M]);await pg.query('UPDATE ue_authority_acceptances SET accepted_by=$1',['parent-approver']);await expect(record('adjudication_approval',{...binding,sourceClause:'Synthetic referral',mandateId:M,parentPartyRef:'synthetic-affiliated-parent',parentRecordingMode:'approved_delegated_signatory',evidenceRef:'parent approval',note:'Explicit adopted parent approval.'},{actor:'parent-approver',parent:F})).resolves.toBeTruthy()})
 it.each([
  ['borrowed actor',{recordedBy:'somebody-else'}],['expired session',{session:'expired'}],['no case authority',{caseAllowed:'deny'}],['inactive membership',{membership:'inactive'}],['missing atomic audit',{audit:false}],
 ] as const)('rejects %s',async(_name,options)=>{await expect(record('adjudicability_finding',decision(),options)).rejects.toThrow();expect((await pg.query('SELECT * FROM grievance_representation_records')).rows).toHaveLength(0)})
 it.each([
  ['wrong current binding',{procedureBindingId:X}],['wrong rule version',{ruleSetVersion:2}],['wrong source',{ruleSourceId:X}],['invented clause',{sourceClause:'Invented'}],['foreign mandate',{mandateId:X}],['unadopted category',{matterCategory:'other'}],
 ] as const)('rejects %s',async(_name,over)=>{await expect(record('adjudicability_finding',{...decision(),...over})).rejects.toThrow()})
 it.each([
  ['revoked mandate',"UPDATE ue_authority_mandates SET status='revoked',revoked_at=now()"],
  ['expired mandate',"UPDATE ue_authority_mandates SET expires_at='2020-01-05'"],
  ['unaccepted mandate','DELETE FROM ue_authority_acceptances'],
  ['retired issuance source',"UPDATE ue_authority_issuance_rules SET status='retired'"],
  ['missing institutional adoption','DELETE FROM ue_authority_approval_decisions'],
  ['wrong institution instrument',"UPDATE ue_authority_mandates SET source_instrument='Other source'"],
  ['wrong case scope',`UPDATE ue_authority_mandates SET scope='{"resourceIds":["${X}"]}'`],
  ['active recusal',`INSERT INTO ue_authority_recusals VALUES('${O}','reviewer','case','${C}',NULL,now(),NULL)`],
 ] as const)('refuses %s',async(_name,mutation)=>{await pg.exec(mutation);await expect(record('adjudicability_finding',decision())).rejects.toThrow()})
 it('refuses automatic abandonment from any ordinary or future deadline',async()=>{await expect(record('abandonment',{...finding(),basis:'missed_escalation_finding',missedDeadlineId:X})).rejects.toThrow()})
 it('requires a beyond-control finding before resumption or reopening',async()=>{await record('abandonment',finding(),{id:F,actor:'handler'});await expect(record('abandonment_review',{...binding,sourceClause:'Synthetic abandonment',outcome:'reopen',beyondControlRecordId:null,mandateId:M,evidenceRef:'review',note:'A review without an exception.'},{parent:F})).rejects.toThrow()})
 it('refuses a parent approving their own adjudicability finding',async()=>{await record('adjudicability_finding',decision(),{id:F});await expect(record('adjudication_approval',{...binding,sourceClause:'Synthetic referral',mandateId:M,parentPartyRef:'synthetic-affiliated-parent',parentRecordingMode:'approved_delegated_signatory',evidenceRef:'approval',note:'Self approval is not independent.'},{parent:F})).rejects.toThrow()})
})

describe('actual parent-owned deadline geometry in native0120 guard SQL',()=>{
 const missed=()=>({...finding(),basis:'missed_escalation_finding',missedDeadlineId:X})
 const exception=()=>({...binding,sourceClause:'Synthetic exception',reason:'Controlled native source mechanics exception',evidenceRef:'synthetic exception source',affectedDeadlineId:X})
 async function deadline(parent=C){await pg.query(`INSERT INTO grievance_deadlines(id,grievance_id,status,due_date,calculation_provenance,deadline_type) VALUES($1,$2,'pending','2020-01-01',$3,'procedural:escalate')`,[X,parent,{caseSource:{bindingId:B},ruleSet:{id:R,version:1}}])}
 it('uses the real source shape without a fabricated organization_id column',async()=>{
  expect((await pg.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='grievance_deadlines' AND column_name='organization_id'")).rows).toEqual([])
 })
 it('records a genuinely current same-case missed finding and affected exception with atomic audit',async()=>{
  await deadline();await expect(record('abandonment',missed(),{actor:'handler'})).resolves.toBeTruthy()
  await expect(record('beyond_control_exception',exception(),{actor:'handler'})).resolves.toBeTruthy()
  expect((await pg.query('SELECT status FROM grievances WHERE id=$1',[C])).rows).toEqual([{status:'filed'}])
 })
 it.each([['same-tenant wrong case',O],['foreign-tenant wrong case','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']])('refuses %s with the exact missed-deadline guard, not a missing-column error',async(_label,org)=>{
  await pg.query("INSERT INTO grievances(id,organization_id,status) VALUES($1,$2,'filed')",[F,org]);await deadline(F)
  await expect(record('abandonment',missed(),{actor:'handler'})).rejects.toMatchObject({code:'23514',message:'CASE_DECISION_CURRENT_MISSED_ESCALATION_REQUIRED'})
  await expect(record('beyond_control_exception',exception(),{actor:'handler'})).rejects.toMatchObject({code:'23514',message:'CASE_DECISION_CURRENT_AFFECTED_DEADLINE_REQUIRED'})
  expect((await pg.query('SELECT * FROM grievance_representation_records')).rows).toHaveLength(0)
 })
 it('rechecks the actual grievance organization even when a controlled source-port verdict is permissive',async()=>{
  await deadline();await pg.query('UPDATE grievances SET organization_id=$1 WHERE id=$2',['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',C])
  await expect(record('abandonment',missed(),{actor:'handler'})).rejects.toMatchObject({code:'23514',message:'CASE_DECISION_CURRENT_MISSED_ESCALATION_REQUIRED'})
  expect((await pg.query('SELECT * FROM grievance_representation_records')).rows).toHaveLength(0)
 })
})

const M2='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',M3='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
async function grantPerson(id:string,person:string){
 await pg.query(`INSERT INTO ue_authority_mandates SELECT $1,organization_id,$2,kind,status,revoked_at,revoked_by,source_instrument,powers,scope,granted_by,requires_acceptance,effective_at,expires_at,created_at,issuance_rule_id,approval_request_id FROM ue_authority_mandates WHERE id=$3`,[id,person,M])
 await pg.query(`INSERT INTO ue_authority_acceptances VALUES($1,'mandate',$2,$3,'2020-01-04')`,[O,id,person])
}
async function readyReferral(){
 await record('adjudicability_finding',decision(),{id:F})
 await grantPerson(M2,'parent-approver');await grantPerson(M3,'representative')
 await record('adjudication_approval',{...binding,sourceClause:'Synthetic referral',mandateId:M2,parentPartyRef:'synthetic-affiliated-parent',parentRecordingMode:'approved_delegated_signatory',evidenceRef:'parent approval',note:'Explicit adopted parent approval.'},{actor:'parent-approver',parent:F})
 await record('adjudication_representation',{...binding,sourceClause:'Synthetic referral',mandateId:M3,evidenceRef:'representation decision',note:'Accepted source-bound representation.'},{actor:'representative',parent:F})
 await pg.query(`INSERT INTO grievance_deadlines(id,grievance_id,status,due_date,calculation_provenance,deadline_type) VALUES($1,$2,'pending','2099-01-01',$3,'procedural:referral')`,[X,C,{caseSource:{bindingId:B},ruleSet:{id:R,version:1}}])
}
async function command(table:'arbitrations'|'grievances',options:{status?:string;audit?:boolean;reviewId?:string;basis?:string}={}){
 await pg.exec('BEGIN')
 try{
  await pg.query("SELECT set_config('app.current_user_id','handler',true),set_config('app.current_org_id',$1,true),set_config('test.session','valid',true),set_config('test.membership','active',true),set_config('test.case','allow',true)",[O])
  const id=crypto.randomUUID()
  if(table==='arbitrations'){
   await pg.query(`INSERT INTO arbitrations(id,organization_id,grievance_id) VALUES($1,$2,$3)`,[id,O,C])
   if(options.audit!==false)await pg.query(`INSERT INTO audit_logs(organization_id,resource_type,resource_id,user_id,action,details) VALUES($1,'arbitrations',$2,'handler','crud.arbitrations.create','{}')`,[O,id])
  }else{
   await pg.query(`UPDATE grievances SET status=$1 WHERE id=$2`,[options.status??'closed',C])
   if(options.audit!==false)await pg.query(`INSERT INTO audit_logs(organization_id,resource_type,resource_id,user_id,action,details) VALUES($1,'grievances',$2,'handler','grievance.status_change',$3)`,[O,C,{previousState:{status:'filed'},newState:{status:options.status??'closed'},dispositionReviewId:options.reviewId??null,dispositionBasis:options.basis??'ordinary'}])
  }
  await pg.exec('COMMIT')
 }catch(error){await pg.exec('ROLLBACK');throw error}
}
describe('native actual write boundaries',()=>{
 it('permits ordinary authorized administrative closure without inventing abandonment, even with a pending unrelated finding',async()=>{await record('abandonment',finding(),{id:F,actor:'handler'});await expect(command('grievances',{basis:'ordinary'})).resolves.toBeUndefined();expect((await pg.query('SELECT status FROM grievances')).rows).toEqual([{status:'closed'}])})
 it('permits an ordinary authorized settlement without an abandonment finding',async()=>{await expect(command('grievances',{status:'settled',basis:'ordinary'})).resolves.toBeUndefined()})
 it('allows a fully evidenced actual referral with its same-transaction audit',async()=>{await readyReferral();await expect(command('arbitrations')).resolves.toBeUndefined();expect((await pg.query('SELECT * FROM arbitrations')).rows).toHaveLength(1)})
 it('rejects an alternate direct arbitration writer without adjudicability and rolls its insert back',async()=>{await expect(command('arbitrations')).rejects.toThrow();expect((await pg.query('SELECT * FROM arbitrations')).rows).toHaveLength(0)})
 it('rolls an actual referral back when its mandatory audit is absent',async()=>{await readyReferral();await expect(command('arbitrations',{audit:false})).rejects.toThrow();expect((await pg.query('SELECT * FROM arbitrations')).rows).toHaveLength(0)})
 it.each([['parent approval',M2],['representation',M3],['determination',M]] as const)('rechecks revoked %s at the actual arbitration insert',async(_name,id)=>{await readyReferral();await pg.query("UPDATE ue_authority_mandates SET status='revoked',revoked_at=now() WHERE id=$1",[id]);await expect(command('arbitrations')).rejects.toThrow();expect((await pg.query('SELECT * FROM arbitrations')).rows).toHaveLength(0)})
 it('refuses an expired or unrelated referral clock rather than using a universal date',async()=>{await readyReferral();await pg.exec("UPDATE grievance_deadlines SET due_date='2020-01-01'");await expect(command('arbitrations')).rejects.toThrow()})
 it('refuses a newer non-adjudicable finding even when earlier approval records exist',async()=>{await readyReferral();await record('adjudicability_finding',{...decision(),decision:'not_adjudicable'});await expect(command('arbitrations')).rejects.toThrow()})
 it('does not close automatically when an abandonment finding is recorded; requires an exact independent review',async()=>{await record('abandonment',finding(),{id:F,actor:'handler'});expect((await pg.query('SELECT status FROM grievances')).rows).toEqual([{status:'filed'}]);await expect(command('grievances',{basis:'documentary_abandonment'})).rejects.toThrow();expect((await pg.query('SELECT status FROM grievances')).rows).toEqual([{status:'filed'}])})
 it('permits a separate human closure tied to its exact independent review and atomic audit',async()=>{await record('abandonment',finding(),{id:F,actor:'handler'});const id=await record('abandonment_review',{...binding,sourceClause:'Synthetic abandonment',outcome:'confirm_abandonment',beyondControlRecordId:null,mandateId:M,evidenceRef:'review document',note:'Independent documentary review.'},{parent:F});await expect(command('grievances',{reviewId:id,basis:'documentary_abandonment'})).resolves.toBeUndefined();expect((await pg.query('SELECT status FROM grievances')).rows).toEqual([{status:'closed'}])})
 it('rejects an unrelated review identifier and rolls status back',async()=>{await record('abandonment',finding(),{id:F,actor:'handler'});await record('abandonment_review',{...binding,sourceClause:'Synthetic abandonment',outcome:'confirm_abandonment',beyondControlRecordId:null,mandateId:M,evidenceRef:'review document',note:'Independent documentary review.'},{parent:F});await expect(command('grievances',{reviewId:X,basis:'documentary_abandonment'})).rejects.toThrow();expect((await pg.query('SELECT status FROM grievances')).rows).toEqual([{status:'filed'}])})
})
async function competingRule(status='reviewed',classification:unknown='*'){
 await pg.query(`INSERT INTO procedural_rule_sets SELECT $1,organization_id,source_id,2,$2,regime,procedure_route,effective_from,effective_to,$3,definition FROM procedural_rule_sets WHERE id=$4`,
  [X,status,{regime:'synthetic',procedureRoute:'individual',employerIds:'*',bargainingGroups:['unrecorded-group'],classifications:classification},R])
}
const A='cccccccc-cccc-4ccc-8ccc-cccccccccccc',D='dddddddd-dddd-4ddd-8ddd-dddddddddddd',V='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',N='ffffffff-ffff-4fff-8fff-ffffffffffff'
const HASH='a'.repeat(64),KEY='documents/synthetic/admitted-agreement.pdf'
async function agreementEdition(zoneFacts:{settings:Record<string,unknown>;provinceTerritory:string|null;address:{province?:string}}={settings:{},provinceTerritory:'ON',address:{}}){
 const timeZone=organizationTimeZone(zoneFacts).timeZone
 const effective=new Date('2020-01-01T00:00:00Z'),expiry=new Date('2099-01-01T00:00:00Z')
 const admission={documentId:D,versionId:V,versionNo:1,intakeId:N,contentHash:HASH,storageKeyDigest:createHash('sha256').update(KEY).digest('hex'),sizeBytes:7,mimeType:'application/pdf',scan:{status:'clean',engine:'clamav',scannedAt:'2026-11-28T00:00:00Z'},attachedBy:'handler',attachedAt:'2026-11-28T01:00:00Z'}
 const snapshot={agreementId:A,version:1,documentHash:HASH,admission,number:'SYNTH-1',title:'Synthetic Québec source',jurisdiction:'synthetic',language:'en',employerRef:'employer',effectiveAt:effective.toISOString(),expiryAt:expiry.toISOString(),effectiveFromDay:calendarDayInZone(effective,timeZone),expiryDay:calendarDayInZone(expiry,timeZone),timeZone,rawTextDigest:null}
 await pg.query('UPDATE organizations SET settings=$1,province_territory=$2,address=$3 WHERE id=$4',[zoneFacts.settings,zoneFacts.provinceTerritory,zoneFacts.address,O])
 await pg.query('UPDATE grievances SET cba_id=$1 WHERE id=$2',[A,C])
 await pg.exec("UPDATE procedural_rule_sources SET source_kind='collective_agreement'")
 await pg.query(`INSERT INTO collective_agreements VALUES($1,$2,'SYNTH-1','Synthetic Québec source','synthetic','en','employer',$3,$4,$5,NULL,1,$6)`,[A,O,effective.toISOString(),expiry.toISOString(),HASH,{proceduralSource:admission}])
 await pg.query("INSERT INTO documents VALUES($1,$2,'active','public_internal',NULL)",[D,O])
 await pg.query('INSERT INTO document_versions VALUES($1,$2,$3,1,$4,$5)',[V,D,O,HASH,KEY])
 await pg.query("INSERT INTO document_intakes VALUES($1,$2,$3,$4,$5,$6,'accepted','attached',7,'application/pdf','collective_agreement',$7,'create_document',NULL)",[N,O,D,V,HASH,KEY,A])
 await pg.query("INSERT INTO document_links VALUES($1,$2,'collective_agreement',$3)",[D,O,A])
 await pg.query("UPDATE procedural_rule_sets SET definition=jsonb_set(definition,'{agreementEdition}',$1::jsonb)",[{...snapshot,snapshotDigest:digestOf(snapshot)}])
 return snapshot
}
describe('native current source selection matches the canonical selector',()=>{
 it.each(['draft','reviewed','adopted'])('refuses an otherwise-applicable effective %s candidate with a missing dimension even with one wildcard match',async status=>{await pg.exec('UPDATE grievance_procedure_bindings SET bargaining_group=NULL');await competingRule(status);await expect(record('adjudicability_finding',decision())).rejects.toThrow(/MISSING_MATTER_FACT/)})
 it('ignores a missing dimension when another known dimension genuinely mismatches',async()=>{await pg.exec('UPDATE grievance_procedure_bindings SET bargaining_group=NULL');await competingRule('reviewed',['different-classification']);await expect(record('adjudicability_finding',decision())).resolves.toBeTruthy()})
 it('ignores a not-effective candidate rather than treating it as an applicability exception',async()=>{await pg.exec('UPDATE grievance_procedure_bindings SET bargaining_group=NULL');await competingRule();await pg.query("UPDATE procedural_rule_sets SET effective_from='2099-01-01' WHERE id=$1",[X]);await expect(record('adjudicability_finding',decision())).resolves.toBeTruthy()})
 it('does not load retired rule versions as missing-fact candidates',async()=>{await pg.exec('UPDATE grievance_procedure_bindings SET bargaining_group=NULL');await competingRule('retired');await expect(record('adjudicability_finding',decision())).resolves.toBeTruthy()})
 it('refuses genuinely ambiguous adopted candidates',async()=>{await competingRule('adopted');await pg.exec("UPDATE grievance_procedure_bindings SET bargaining_group='unrecorded-group'");await expect(record('adjudicability_finding',decision())).rejects.toThrow()})
})
describe('native actual agreement edition and admission',()=>{
 it('accepts an admitted agreement at the actual referral command and deferred audit boundary',async()=>{await agreementEdition();await readyReferral();await expect(command('arbitrations')).resolves.toBeUndefined()})
 it.each([
  ['unexpected admission field',"UPDATE collective_agreements SET structured_data=jsonb_set(structured_data,'{proceduralSource,unadopted}', 'true')"],
  ['unexpected scan field',"UPDATE collective_agreements SET structured_data=jsonb_set(structured_data,'{proceduralSource,scan,unadopted}', 'true')"],
  ['scalar scan',"UPDATE collective_agreements SET structured_data=jsonb_set(structured_data,'{proceduralSource,scan}', '\"clean\"')"],
 ] as const)('refuses %s at the exact admitted-source shape boundary',async(_name,mutation)=>{await agreementEdition();await pg.exec(mutation);await expect(record('adjudicability_finding',decision())).rejects.toThrow('CASE_DECISION_AGREEMENT_ADMISSION_SHAPE_REQUIRED')})

 it.each([
  {settings:{},provinceTerritory:'ON',address:{}},
  {settings:{timezone:'America/Vancouver'},provinceTerritory:'ON',address:{}},
  {settings:{timezone:'Not/A_Zone'},provinceTerritory:'Québec',address:{}},
  {settings:{},provinceTerritory:null,address:{province:'Nouvelle-Écosse'}},
  {settings:{},provinceTerritory:null,address:{}},
 ])('accepts the exact admitted source snapshot with the canonical zone choice %j',async facts=>{await agreementEdition(facts);await expect(record('adjudicability_finding',decision())).resolves.toBeTruthy()})
 it.each([
  ['case agreement mismatch',`UPDATE grievances SET cba_id='${X}'`,'CASE_DECISION_ACTUAL_CASE_AGREEMENT_APPLICABILITY_REQUIRED'],
  ['case employer mismatch',"UPDATE grievances SET employer_id='other-employer'",'CASE_DECISION_ACTUAL_CASE_AGREEMENT_APPLICABILITY_REQUIRED'],
  ['agreement version changed','UPDATE collective_agreements SET version=2','CASE_DECISION_CURRENT_AGREEMENT_EDITION_REQUIRED'],
  ['agreement title changed',"UPDATE collective_agreements SET title='Changed source'",'CASE_DECISION_AGREEMENT_SNAPSHOT_CHANGED'],
  ['agreement bytes hash changed',"UPDATE collective_agreements SET document_hash=repeat('b',64)",'CASE_DECISION_CURRENT_AGREEMENT_EDITION_REQUIRED'],
  ['agreement raw text changed',"UPDATE collective_agreements SET raw_text='New source text'",'CASE_DECISION_AGREEMENT_SNAPSHOT_CHANGED'],
  ['reference day outside edition',"UPDATE grievance_procedure_bindings SET reference_day='2099-01-01'",'CASE_DECISION_ACTUAL_CASE_AGREEMENT_APPLICABILITY_REQUIRED'],
  ['organization time zone changed',`UPDATE organizations SET settings='{"timezone":"America/Vancouver"}'`,'CASE_DECISION_AGREEMENT_SNAPSHOT_CHANGED'],
  ['intake detached',"UPDATE document_intakes SET object_state='deleted'",'CASE_DECISION_DURABLE_AGREEMENT_ADMISSION_REQUIRED'],
  ['document version hash changed',"UPDATE document_versions SET content_hash=repeat('b',64)",'CASE_DECISION_DURABLE_AGREEMENT_ADMISSION_REQUIRED'],
  ['mixed link target',`INSERT INTO document_links VALUES('${D}','${O}','case','${C}')`,'CASE_DECISION_DURABLE_AGREEMENT_ADMISSION_REQUIRED'],
  ['foreign agreement link',`INSERT INTO document_links VALUES('${D}','${X}','collective_agreement','${A}')`,'CASE_DECISION_DURABLE_AGREEMENT_ADMISSION_REQUIRED'],
  ['forged clean claim',`UPDATE collective_agreements SET structured_data=jsonb_set(structured_data,'{proceduralSource,scan,status}','"pending"')`,'CASE_DECISION_AGREEMENT_ADMISSION_SHAPE_REQUIRED'],
  ['snapshot digest forged',`UPDATE procedural_rule_sets SET definition=jsonb_set(definition,'{agreementEdition,snapshotDigest}',to_jsonb(repeat('0',64)))`,'CASE_DECISION_AGREEMENT_SNAPSHOT_CHANGED'],
 ] as const)('refuses %s',async(_name,mutation,code)=>{await agreementEdition();await pg.exec(mutation);await expect(record('adjudicability_finding',decision())).rejects.toThrow(code)})
 it('refuses an unadmitted collective-agreement rule rather than treating it as a generic policy',async()=>{await pg.exec("UPDATE procedural_rule_sources SET source_kind='collective_agreement'");await expect(record('adjudicability_finding',decision())).rejects.toThrow()})
})
