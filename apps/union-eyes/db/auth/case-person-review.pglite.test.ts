/** Whole SQL constructors and enforced append/audit lifecycle on a disposable local schema.
 * Canonical bearer SQL is real; institutional assignment/fixture ceremony remains declared
 * synthetic setup. This is not native LOGIN, invitation or staging qualification. */
import {createHash,randomUUID} from 'node:crypto'
import {afterEach,expect,it} from 'vitest'
import {caseDomainFixture} from '../__tests__/case-primary-domain-testkit'
import {compileCasePersonReviewAuthoritySql,CASE_PERSON_REVIEW_CONTEXT_CATALOG_QUERY,casePersonReviewContextViolations} from './case-person-review-authority'
import {CASE_PERSON_REVIEW_GUARDS} from './case-person-review-guards'
import {applyPhysicalGuards,inspectPhysicalGuards,planPhysicalGuards} from './physical-guard-catalog'
import {CASE_PERSON_REVIEW_OPERATION,casePersonReviewKey,casePersonSourceSql,casePersonSourceDigestSql,type CasePersonReviewReceipt,type CasePersonReviewInput} from '../../lib/authority/case-person-review-contract'
let close:(()=>Promise<void>)|undefined
afterEach(async()=>{await close?.();close=undefined})
async function fixture(){
 const f=await caseDomainFixture();close=()=>f.db.close()
 const caseId=randomUUID(),directory=randomUUID(),proposal=randomUUID()
 await f.seed(async()=>{
  await f.db.query("INSERT INTO public.grievances(id,organization_id,created_by,grievant_id,represented_member_user_id,status) VALUES($1,$2,$3,$4,NULL,'filed')",[caseId,f.org,f.member,randomUUID()])
  await f.db.query("INSERT INTO public.organization_members(id,organization_id,user_id,status) VALUES($1,$2,$3,'active')",[directory,f.org,f.member])
  await f.db.query(`INSERT INTO public.ue_authority_mandates(organization_id,principal_user_id,kind,powers,scope,source_instrument,granted_by,status,effective_at,expires_at)
   VALUES($1,'supervisor','supervisory',ARRAY['read','assign'],$2,'Declared synthetic assignment authority','independent','active',now()-interval '1 hour',now()+interval '1 day')`,[f.org,{resourceIds:[caseId]}])
 })
 await f.db.query("INSERT INTO user_management.users(user_id,email,email_verified,is_active,lifecycle_state) VALUES('member-admin','admin@example.invalid',true,true,'active')")
 await f.db.query("INSERT INTO user_management.organization_users VALUES('member-admin',$1,'admin',true)",[f.org])
 await f.db.query("INSERT INTO user_management.user_sessions(user_id,organization_id,session_token_hash,is_active,expires_at) VALUES('member-admin',$1,$2,true,now()+interval '1 hour')",[f.org,createHash('sha256').update(f.bearer).digest('hex')])
 await f.db.exec(`GRANT SELECT ON public.organization_members TO union_eyes_runtime;
  CREATE POLICY fixture_directory_runtime ON public.organization_members TO union_eyes_runtime USING(organization_id::text=current_setting('app.current_org_id',true));
  CREATE POLICY fixture_admin_no_case ON public.grievances AS RESTRICTIVE FOR SELECT TO union_eyes_runtime USING(current_setting('app.current_user_id',true)<>'member-admin');`)
 // Existing convergence-store geometry used by this focused guard fixture; production
 // source migration/worker is qualified separately, never replaced by this test table.
 await f.db.exec(`CREATE TABLE deadline_reassignment_convergence(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid,case_kind text,grievance_id uuid,claim_id uuid,correlation_id text,status text);
  GRANT SELECT,INSERT ON deadline_reassignment_convergence TO union_eyes_runtime;
  ALTER TABLE deadline_reassignment_convergence ENABLE ROW LEVEL SECURITY;ALTER TABLE deadline_reassignment_convergence FORCE ROW LEVEL SECURITY;
  CREATE POLICY fixture_refresh_tenant ON deadline_reassignment_convergence TO union_eyes_runtime USING(organization_id::text=current_setting('app.current_org_id',true)) WITH CHECK(organization_id::text=current_setting('app.current_org_id',true));`)
 await f.db.exec(compileCasePersonReviewAuthoritySql())
 const execute=async(s:string)=>(await f.db.query(s)).rows as Record<string,unknown>[]
 await f.db.exec('SET ROLE ue_v2_owner;BEGIN')
 try{const p=planPhysicalGuards(CASE_PERSON_REVIEW_GUARDS,await inspectPhysicalGuards(CASE_PERSON_REVIEW_GUARDS,execute));await applyPhysicalGuards(CASE_PERSON_REVIEW_GUARDS,execute,p.fingerprint);await f.db.exec('COMMIT')}catch(e){await f.db.exec('ROLLBACK');throw e}finally{await f.db.exec('RESET ROLE')}
 const source=(await f.db.query<{snapshot:CasePersonReviewReceipt['sourceSnapshot'];fingerprint:string}>(`SELECT ${casePersonSourceSql('g')} AS snapshot,${casePersonSourceDigestSql('g')} AS fingerprint FROM public.grievances g WHERE id=$1`,[caseId])).rows[0]
 const command:CasePersonReviewInput={phase:'proposed',proposalId:proposal,targetDirectoryId:directory,expectedSourceFingerprint:source.fingerprint,expectedPersonVersion:0,evidenceRef:'Synthetic verified directory evidence',note:'Correct unresolved person reference'}
 const receipt:CasePersonReviewReceipt={version:1,proposalId:proposal,phase:'proposed',caseId,caseKind:'grievance',sourceFingerprint:source.fingerprint,sourceSnapshot:source.snapshot,targetDirectoryId:directory,targetUserId:f.member,expectedPersonVersion:0,effectivePersonVersion:null,parentReceiptId:null,request:command}
 const append=async(actor:string,p:CasePersonReviewReceipt,audit=true)=>f.tenant(actor,async tx=>{
  const id=p.phase==='proposed'?p.proposalId:randomUUID()
  const requestHash=(await tx.query<{value:string}>("SELECT encode(sha256(convert_to(jsonb_build_object('operation',$1::text,'payload',$2::jsonb)::text,'UTF8')),'hex') AS value",[CASE_PERSON_REVIEW_OPERATION,p.request])).rows[0].value
  await tx.query('INSERT INTO public.ue_authority_requests(id,organization_id,idempotency_key,operation,request_hash,actor,result,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,transaction_timestamp())',[id,f.org,casePersonReviewKey(p.proposalId,p.phase),CASE_PERSON_REVIEW_OPERATION,requestHash,actor,p])
  if(p.phase==='finalized')await tx.query("INSERT INTO deadline_reassignment_convergence(organization_id,case_kind,grievance_id,correlation_id,status) VALUES($1,'grievance',$2,$3,'pending')",[f.org,caseId,'case-person:'+id])
  if(audit)await f.audit(tx,actor,'case.person_identity.'+p.phase,'case_person_reconciliation',id as ReturnType<typeof randomUUID>,{requestHash,proposalId:p.proposalId,caseId,sourceFingerprint:p.sourceFingerprint})
  return id
 })
 return{...f,caseId,directory,proposal,receipt,append}
}
it('constructs the full reviewed context and supports a real case-assign → member-admin → case-assign chain',async()=>{
 const f=await fixture()
 expect(casePersonReviewContextViolations((await f.db.query(CASE_PERSON_REVIEW_CONTEXT_CATALOG_QUERY)).rows)).toEqual([])
 expect((await f.tenant('supervisor',tx=>tx.query<{allowed:boolean}>('SELECT public.ue_case_domain_authorized($1,$2,$3) AS allowed',[f.org,f.caseId,'case:assign']))).rows[0].allowed).toBe(true)
 const proposal=await f.append('supervisor',f.receipt)
 const verified:CasePersonReviewReceipt={...f.receipt,phase:'verified',parentReceiptId:proposal,request:{phase:'verified',proposalId:f.proposal,proposalReceiptId:proposal,evidenceRef:'Actual controlled profile review',note:'Verified recorded linkage'}}
 const verification=await f.append('member-admin',verified)
 await f.append('supervisor',{...verified,phase:'finalized',parentReceiptId:verification,effectivePersonVersion:1,request:{phase:'finalized',proposalId:f.proposal,verificationReceiptId:verification,evidenceRef:'Approved correction receipt',note:'Finalize exact reviewed subject'}})
 const identity=(await f.tenant('supervisor',tx=>tx.query<{identity:Record<string,unknown>}>('SELECT public.ue_case_represented_identity_v1($1,$2) AS identity',[f.org,f.caseId]))).rows[0].identity
 expect(identity).toMatchObject({consistent:true,principalUserId:f.member,basis:'governed_reconciliation'})
 expect(identity.identityLineageSha256).toMatch(/^[a-f0-9]{64}$/)
 expect((await f.db.query('SELECT represented_member_user_id FROM grievances WHERE id=$1',[f.caseId])).rows[0]).toEqual({represented_member_user_id:null})
})
it('rejects title-only proposal, missing audit and arbitrary parent binding without persisting a partial correction',async()=>{
 const f=await fixture()
 await expect(f.append('member-admin',f.receipt)).rejects.toThrow('PROPOSAL_AUTHORITY')
 await expect(f.append('supervisor',f.receipt,false)).rejects.toThrow('MANDATORY_AUDIT')
 expect((await f.db.query('SELECT id FROM ue_authority_requests WHERE operation=$1',[CASE_PERSON_REVIEW_OPERATION])).rows).toEqual([])
 const proposal=await f.append('supervisor',f.receipt)
 await expect(f.append('unrelated',{...f.receipt,phase:'verified',parentReceiptId:proposal,request:{phase:'verified',proposalId:f.proposal,proposalReceiptId:proposal,evidenceRef:'A reference',note:'Not authorized'}})).rejects.toThrow()
})
it('makes rejection terminal and permits a member-admin to reject an obsolete target without case content access',async()=>{
 const f=await fixture(),proposal=await f.append('supervisor',f.receipt)
 await f.db.query("UPDATE organization_members SET status='inactive' WHERE id=$1",[f.directory])
 const rejection:CasePersonReviewReceipt={...f.receipt,phase:'rejected',parentReceiptId:proposal,request:{phase:'rejected',proposalId:f.proposal,proposalReceiptId:proposal,evidenceRef:'Conflicting directory evidence',note:'Target is no longer current'}}
 await f.append('member-admin',rejection)
 await expect(f.append('member-admin',{...rejection,phase:'verified',request:{...rejection.request,phase:'verified'} as CasePersonReviewInput})).rejects.toThrow()
 const source=(await f.tenant('supervisor',tx=>tx.query<{identity:Record<string,unknown>}>('SELECT public.ue_case_represented_identity_v1($1,$2) AS identity',[f.org,f.caseId]))).rows[0].identity
 expect(source).toMatchObject({principalUserId:null,basis:'unresolved',identityLineageSha256:null})
})
it('allows only the current original proposing staff actor to withdraw and blocks any later verification',async()=>{
 const f=await fixture(),proposal=await f.append('supervisor',f.receipt)
 const withdrawal:CasePersonReviewReceipt={...f.receipt,phase:'withdrawn',parentReceiptId:proposal,request:{phase:'withdrawn',proposalId:f.proposal,proposalReceiptId:proposal,evidenceRef:'Correction no longer proposed',note:'Withdraw original request'}}
 await expect(f.append('member-admin',withdrawal)).rejects.toThrow('PROPOSAL_AUTHORITY')
 await f.append('supervisor',withdrawal)
 await expect(f.append('member-admin',{...withdrawal,phase:'verified',request:{...withdrawal.request,phase:'verified'} as CasePersonReviewInput})).rejects.toThrow('TERMINAL')
})
it('refuses changed case-source fingerprints and preserves independently authorized case assignment',async()=>{
 const f=await fixture(),proposal=await f.append('supervisor',f.receipt)
 await f.seed(()=>f.db.query("UPDATE grievances SET source_system='changed-source' WHERE id=$1",[f.caseId]))
 await expect(f.append('member-admin',{...f.receipt,phase:'verified',parentReceiptId:proposal,request:{phase:'verified',proposalId:f.proposal,proposalReceiptId:proposal,evidenceRef:'Old source evidence',note:'Stale proposal'}})).rejects.toThrow('SOURCE_CHANGED')
 expect((await f.tenant('supervisor',tx=>tx.query<{allowed:boolean}>('SELECT public.ue_case_domain_authorized($1,$2,$3) AS allowed',[f.org,f.caseId,'case:assign']))).rows[0].allowed).toBe(true)
})
it('withholds current person facts from assign-only staff while preserving only their own unchanged withdrawal',async()=>{
 const f=await fixture(),proposal=await f.append('supervisor',f.receipt)
 await f.seed(()=>f.db.query("UPDATE ue_authority_mandates SET powers=ARRAY['assign'] WHERE principal_user_id='supervisor'"))
 const own=(await f.tenant('supervisor',tx=>tx.query<{context:Record<string,unknown>}>('SELECT public.ue_case_person_review_context_v1($1,$2,$3) AS context',[f.org,f.caseId,proposal]))).rows[0].context
 expect(own).toEqual({targetDirectoryId:f.directory,targetUserId:f.member,sourceSnapshot:null,sourceFingerprint:null,targetCurrent:false,primaryCompatible:false,currentVersion:null})
 expect((await f.tenant('supervisor',tx=>tx.query<{identity:unknown}>('SELECT public.ue_case_represented_identity_v1($1,$2) AS identity',[f.org,f.caseId]))).rows[0].identity).toBeNull()
 // This actor can assign, but owns no proposal and has no case-read source.
 await f.seed(async()=>{
  await f.db.query("UPDATE user_management.organization_users SET role='officer' WHERE user_id='unrelated'")
  await f.db.query(`INSERT INTO ue_authority_mandates(organization_id,principal_user_id,kind,powers,scope,source_instrument,granted_by,status,effective_at,expires_at)
   VALUES($1,'unrelated','supervisory',ARRAY['assign'],$2,'Declared assign-only synthetic scope','independent','active',now()-interval '1 hour',now()+interval '1 day')`,[f.org,{resourceIds:[f.caseId]}])
 })
 expect((await f.tenant('unrelated',tx=>tx.query<{context:unknown}>('SELECT public.ue_case_person_review_context_v1($1,$2,$3) AS context',[f.org,f.caseId,proposal]))).rows[0].context).toBeNull()
 expect((await f.tenant('unrelated',tx=>tx.query('SELECT result FROM ue_authority_requests WHERE organization_id=$1 AND id=$2',[f.org,proposal]))).rows).toEqual([])
 const other={...f.receipt,proposalId:randomUUID(),request:{...f.receipt.request,proposalId:randomUUID()}} as CasePersonReviewReceipt
 other.request={...f.receipt.request,proposalId:other.proposalId}
 await expect(f.append('supervisor',other)).rejects.toThrow('PROPOSAL_AUTHORITY')
 const withdrawal:CasePersonReviewReceipt={...f.receipt,phase:'withdrawn',parentReceiptId:proposal,request:{phase:'withdrawn',proposalId:f.proposal,proposalReceiptId:proposal,evidenceRef:'Original proposal withdrawal',note:'Withdraw without current case disclosure'}}
 await f.append('supervisor',withdrawal)
})
