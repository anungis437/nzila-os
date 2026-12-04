/** Owned native document SQL/service components; never cloud, malware, HTTP or app-authority qualification. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { hash, root } from './source'
import { eq, sql } from 'drizzle-orm'
import type { SystemMutationContract } from './system-mutation-contracts'
import type { WorkflowRuntimeInput } from './runtime-workflow-fixtures'
import type { ColumnTableReport } from './runtime-column-security'
import type { GuardedActor } from './runtime-guarded-case-fixtures'

export const DOCUMENT_RUNTIME_TABLES = ['document_intakes','document_links','document_versions','document_transcript_revisions','document_transcript_publications'] as const
export type DocumentRuntimeTable = (typeof DOCUMENT_RUNTIME_TABLES)[number]
const parentTables = new Set<string>(['document_links','document_versions'])
/** A source BEFORE guard may refuse before RLS; no arbitrary CHECK or unique error counts as tenant denial. */
export function documentNativeRefusal(table: string, error: unknown): boolean {
  let current = error
  for (let depth=0; depth<5 && current && typeof current==='object'; depth++) {
    const row = current as Record<string, unknown>
    if (row.code==='42501') return true
    if (parentTables.has(table) && row.code==='23514' && row.message==='DOCUMENT_SOURCE_TENANT_PARENT_REQUIRED') return true
    current=row.cause
  }
  return false
}
export function documentNativeReportComplete(report: ColumnTableReport): boolean {
  const required=[...['PHASE:PRIMARY_BEFORE_FORMALIZATION','SOURCE_SERVICE_GRAPH','BIDIRECTIONAL_TENANT_READ','INVALID_PARENT_OR_HASH_REFUSED','AUDIT_FAILURE_ROLLBACK'].map(name=>`${report.table}:${name}`),...['MEMBER','ORG_ADMIN','PLATFORM_ADMIN'].flatMap(actor=>['LIVE_SOURCE_CLASS_VERIFIED','OWN_READ_ALLOWED_FOREIGN_READ_DENIED','MISSING_USER_ORGANIZATION_AND_BEARER_READ_DENIED','FOREIGN_ORG_CONTEXT_READ_DENIED','ROW_SECURITY_BYPASS_DENIED','RUNTIME_SYSTEM_ESCALATION_DENIED','OWN_SOURCE_SERVICE_GRAPH_ROLLED_BACK','FIXTURE_MUTATIONS_ROLLED_BACK'].map(name=>`${actor}:${name}`))]
  return DOCUMENT_RUNTIME_TABLES.some(table=>table===report.table) && report.status==='PASS' && !Object.hasOwn(report,'failure') && report.cases.length===required.length && required.every(name=>report.cases.filter(value=>value===name).length===1)
}


/** Exact observed SYSTEM protocol; report shape cannot replace executing these six operations. */
export function documentSystemReportComplete(report:ColumnTableReport):boolean {
  const required=[
    'document_intakes:PHASE:PRIMARY_BEFORE_FORMALIZATION',
    'SYSTEM:ACTUAL_REAPER_COUPLED_FIELDS_AUDIT_AND_SAME_OWNED_TX_ROLLED_BACK',
    'SYSTEM:REAL_REAPER_AUDIT_FAILURE_ROLLS_BACK_STATUS_DATE_AND_AUDIT',
    'SYSTEM:UNDECLARED_INSERT_DENIED',
    'SYSTEM:UNDECLARED_DELETE_DENIED',
    'SYSTEM:IDENTITY_MUTATION_SOURCE_GUARD_DENIED',
  ]
  return report.table==='document_intakes' && report.status==='PASS'
    && !Object.hasOwn(report,'failure') && !Object.hasOwn(report,'failedProof')
    && report.cases.length===required.length
    && required.every(name=>report.cases.filter(value=>value===name).length===1)
}

interface Graph { actor: GuardedActor; intakeId:string; acceptedIntakeId:string; documentId:string; versionId:string; linkId:string; revisionId:string; publicationId:string; caseId:string }
const message=(error:unknown)=>error instanceof Error?error.message:String(error)
function sourceFailure(error:unknown,code:string,detail:string,kind:'message'|'constraint'='message'):boolean {
  let e=error
  for(let n=0;n<5 && e && typeof e==='object';n++){const r=e as Record<string,unknown>;if(r.code===code && (kind==='message'?r.message===detail:r.constraint===detail||r.constraint_name===detail))return true;e=r.cause}
  return false
}

export async function prepareDocumentRuntimeFixtures(input: WorkflowRuntimeInput) {
  assert(input.plan.authExecution,'DOCUMENT_CANONICAL_AUTH_SOURCE_REQUIRED')
  const parties=input.guarded.parties
  assert(parties?.length===2,'DOCUMENT_SOURCE_PARTIES_REQUIRED')
  const {openGuardedSessionHarness}=await import('./runtime-guarded-case-fixtures')
  const harness=openGuardedSessionHarness(input)
  const {withinRequest}=harness
  const {documentIntakes,documentLinks,documentVersions,documentTranscriptRevisions}=await import('../../db/schema/documents-schema')
  const {openIntake,checkIntakeForAcceptance,bindIntakeInTx,getOwnIntake,expireDueIntakes,sha256Bytes}=await import('../../lib/documents/intake-lifecycle')
  const {createDocument,createDocumentVersion}=await import('../../lib/services/document-service')
  const {recordMachineExtraction,saveHumanRevision,publishTranscriptAsEvidence}=await import('../../lib/documents/transcripts')
  const {systemContextStorage,getActiveSystemDb}=await import('../../db/system-context-storage')
  const {getActiveTenantDb}=await import('../../db/tenant-context-storage')
  const {drizzleExecutor}=await import('../../lib/authority/store/route-adapter')
  const {assertRestrictedRuntimeTransaction}=await import('./runtime-session-proof')
  const postgres=(await import('postgres')).default
  const {drizzle}=await import('drizzle-orm/postgres-js')
  const schema=await import('../../db/schema')
  for(const client of [input.runtime,input.system]) {
    assert.equal(client.database,input.operator.database);assert.equal(client.host,input.operator.host);assert.equal(client.port,input.operator.port)
    assert.notEqual(client.user,input.operator.user,'DOCUMENT_RESTRICTED_LOGIN_REQUIRED')
    assert(['127.0.0.1','::1','localhost'].includes(client.host),'DOCUMENT_LOOPBACK_REQUIRED')
  }
  const systemConnection=postgres({host:input.system.host,port:input.system.port,database:input.system.database,username:input.system.user,password:input.system.password,max:1,prepare:false,onnotice:()=>{}})
  const systemDatabase=drizzle(systemConnection,{schema})
  const seedRows: Partial<Record<DocumentRuntimeTable,[Record<string,unknown>,Record<string,unknown>]>>={}
  let graphPair: Promise<[Graph,Graph]>|undefined
  const bytes=Buffer.from('owned native document metadata fixture\n','utf8')
  // Existing service transport contract only: controlled QA bytes, no Azure/Clam/clean-scan receipt or provider assertion.
  const objects=new Map<string,Buffer>()
  const storage={
    put:async(key:string,value:Buffer)=>{assert(key.startsWith('documents/'));assert.equal(sha256Bytes(value),sha256Bytes(bytes));objects.set(key,Buffer.from(value))},
    read:async(key:string,maxBytes:number)=>{const value=objects.get(key);assert(value,'DOCUMENT_CONTROLLED_SOURCE_OBJECT_REQUIRED');assert(value.length<=maxBytes);return Buffer.from(value)},
    remove:async(key:string)=>{objects.delete(key)},
  }
  async function graph(actor:GuardedActor,caseId:string,rollback=false):Promise<Graph> {
    return withinRequest(actor,async(tx)=>{
      assert.equal(getActiveTenantDb(),tx,'DOCUMENT_GLOBAL_DB_MUST_USE_BOUND_OWNED_TENANT_TX')
      const opened=await openIntake({...actor,operation:'create_document',filename:'native-fixture.txt',mimeType:'text/plain',bytes},storage)
      assert(opened.ok,'DOCUMENT_SOURCE_OPEN_INTAKE_REQUIRED')
      const accepted=await openIntake({...actor,operation:'create_document',filename:'native-evidence.txt',mimeType:'text/plain',bytes},storage)
      assert(accepted.ok,'DOCUMENT_SOURCE_ACCEPTANCE_INTAKE_REQUIRED')
      const check=await checkIntakeForAcceptance({...actor,intakeId:accepted.intake.intakeId,operation:'create_document'},storage)
      assert(check.ok && !check.replay,'DOCUMENT_ACTUAL_INTAKE_CHECK_REQUIRED')
      const intake=check.intake
      const id=randomUUID()
      const document=await createDocument({id,organizationId:actor.organizationId,title:'Native controlled document',name:'native-evidence.txt',filename:'native-evidence.txt',fileUrl:`/api/documents/${id}/download`,fileType:'text/plain',mimeType:'text/plain',contentType:'text/plain',fileSize:bytes.length,sizeBytes:bytes.length,checksum:intake.contentHash,sha256:intake.contentHash,blobPath:intake.storageKey,blobContainer:'native-component-only',uploadedBy:actor.userId,privacyLabel:'team_confidential',status:'active'})
      const version=await createDocumentVersion(document.id,intake.storageKey,actor.userId,'native source component',actor.organizationId)
      const [link]=await tx.insert(documentLinks).values({organizationId:actor.organizationId,documentId:document.id,linkedEntityType:'other',linkedEntityId:randomUUID(),linkedBy:actor.userId}).returning()
      await bindIntakeInTx(tx,{...actor,intakeId:intake.id,documentId:document.id,versionId:version.id})
      const extraction=await recordMachineExtraction(tx,{...actor,documentId:document.id,classification:'team_confidential',text:'controlled native extraction',engine:'native-source-fixture',engineVersion:'1',language:'en',confidence:0.91,verifySource:async source=>source.contentHash===sha256Bytes(bytes)&&source.storageKey===intake.storageKey})
      assert(extraction.ok,'DOCUMENT_SOURCE_EXTRACTION_REQUIRED')
      const reviewed=await saveHumanRevision(tx,{...actor,documentId:document.id,classification:'team_confidential',expectedRevisionNo:1,text:'controlled reviewed extraction',review:true})
      assert(reviewed.ok,'DOCUMENT_SOURCE_REVIEW_REQUIRED')
      // Supported direct review of a machine head; no invented independent-reviewer entitlement.
      const publication=await publishTranscriptAsEvidence(tx,{...actor,documentId:document.id,linkedCaseId:caseId,revisionNo:reviewed.revision.revisionNo,purpose:'owned native SQL component; not served evidence delivery'})
      assert(publication.ok,'DOCUMENT_SOURCE_PUBLICATION_REQUIRED')
      return {actor,intakeId:opened.intake.intakeId,acceptedIntakeId:intake.id,documentId:document.id,versionId:version.id,linkId:link.id,revisionId:reviewed.revision.id,publicationId:publication.publication.id,caseId}
    },{rollback})
  }
  async function assertPrimaryPhase() {
    for(const p of parties!){const row=(await input.operator.query<{primary:boolean;formal:boolean}>(`SELECT EXISTS(SELECT FROM public.claims WHERE organization_id=$1::uuid AND claim_id=$2::uuid) AS primary,EXISTS(SELECT FROM public.grievances WHERE organization_id=$1::uuid AND id=$2::uuid) AS formal`,[p.party.organizationId,p.caseId])).rows[0];assert.equal(row.primary,true,'DOCUMENT_PRIMARY_PHASE_SOURCE_REQUIRED');assert.equal(row.formal,false,'DOCUMENT_PRIMARY_PHASE_ALREADY_FORMALIZED')}
  }
  async function bases() {
    if(!graphPair)graphPair=(async()=>{
      const pair:[Graph,Graph]=[await graph(parties![0].party.handler,parties![0].caseId),await graph(parties![1].party.handler,parties![1].caseId)]
      for(const table of DOCUMENT_RUNTIME_TABLES){const ids=pair.map(g=>idFor(table,g));const rows=(await input.operator.query<Record<string,unknown>>(`SELECT *,ctid::text AS ue_v2_ctid FROM public.${table} WHERE id=ANY($1::uuid[])`,[ids])).rows;const a=rows.find(row=>row.id===ids[0]),b=rows.find(row=>row.id===ids[1]);assert(a&&b);seedRows[table]=[a,b]}
      return pair
    })()
    return graphPair
  }
  function idFor(table:DocumentRuntimeTable,g:Graph):string {return ({document_intakes:g.intakeId,document_links:g.linkId,document_versions:g.versionId,document_transcript_revisions:g.revisionId,document_transcript_publications:g.publicationId})[table]}
  async function history(){return (await input.operator.query<{row:unknown}>(`SELECT jsonb_build_object('documents',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]') FROM public.documents t),'intakes',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]') FROM public.document_intakes t),'versions',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]') FROM public.document_versions t),'links',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]') FROM public.document_links t),'revisions',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]') FROM public.document_transcript_revisions t),'publications',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]') FROM public.document_transcript_publications t),'audit',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]') FROM public.audit_logs t)) AS row`)).rows[0].row}
  async function auditFault<T>(action:string,operation:()=>Promise<T>):Promise<T> {
    const name='ue_native_document_audit_fault'
    const before=await input.operator.query<{present:boolean}>('SELECT to_regprocedure($1) IS NOT NULL AS present',[`public.${name}()`]);assert.equal(before.rows[0].present,false,'DOCUMENT_FAULT_NAMESPACE_COLLISION')
    await input.operator.query(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='${action}' THEN RAISE EXCEPTION 'DOCUMENT_NATIVE_AUDIT_FAULT' USING ERRCODE='22012'; END IF; RETURN NEW; END $$;CREATE TRIGGER ${name} BEFORE INSERT ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.${name}()`)
    let outcome:{ok:true;value:T}|{ok:false;error:unknown}
    try{outcome={ok:true,value:await operation()}}catch(error){outcome={ok:false,error}}
    const cleanup:unknown[]=[]
    for(const statement of [`DROP TRIGGER ${name} ON public.audit_logs`,`DROP FUNCTION public.${name}()`])try{await input.operator.query(statement)}catch(error){cleanup.push(error)}
    if(cleanup.length)throw new AggregateError(outcome.ok?cleanup:[outcome.error,...cleanup],'DOCUMENT_AUDIT_FAULT_CLEANUP_FAILED')
    if(!outcome.ok)throw outcome.error
    return outcome.value
  }
  async function qualifyTable(table:DocumentRuntimeTable):Promise<ColumnTableReport> {
    const cases:string[]=[]
    try {
      assert(DOCUMENT_RUNTIME_TABLES.includes(table));await assertPrimaryPhase();cases.push(`${table}:PHASE:PRIMARY_BEFORE_FORMALIZATION`)
      const pair=await bases();cases.push(`${table}:SOURCE_SERVICE_GRAPH`)
      for(const [i,g]of pair.entries())await withinRequest(g.actor,async(_tx,exec)=>{const result=await exec.query<{id:string}>(`SELECT id FROM public.${table} WHERE id=ANY($1::uuid[])`,[[idFor(table,g),idFor(table,pair[1-i])]]);assert(result.rows.some(r=>r.id===idFor(table,g)));assert(!result.rows.some(r=>r.id===idFor(table,pair[1-i])))})
      cases.push(`${table}:BIDIRECTIONAL_TENANT_READ`)
      for(const [index,actorClass]of (['MEMBER','ORG_ADMIN','PLATFORM_ADMIN']as const).entries()) {
        const actor=parties![0].party.classes[index]
        const ownBefore=await history();await graph(actor,parties![0].caseId,true);assert.deepEqual(await history(),ownBefore);cases.push(`${actorClass}:OWN_SOURCE_SERVICE_GRAPH_ROLLED_BACK`)
        await withinRequest(actor,async(_tx,exec)=>{const rows=(await exec.query<{id:string}>(`SELECT id FROM public.${table} WHERE id=ANY($1::uuid[])`,[[idFor(table,pair[0]),idFor(table,pair[1])]])).rows;assert(rows.some(row=>row.id===idFor(table,pair[0])));assert(!rows.some(row=>row.id===idFor(table,pair[1])))},{actorClass})
        cases.push(`${actorClass}:LIVE_SOURCE_CLASS_VERIFIED`,`${actorClass}:OWN_READ_ALLOWED_FOREIGN_READ_DENIED`)
        for(const missing of ['user','org','bearer']as const)await withinRequest(actor,async(_tx,exec)=>{assert.equal((await exec.query(`SELECT id FROM public.${table} WHERE id=$1::uuid`,[idFor(table,pair[0])])).rows.length,0)},{missing})
        await withinRequest(actor,async(_tx,exec)=>{assert.equal((await exec.query(`SELECT id FROM public.${table} WHERE id=$1::uuid`,[idFor(table,pair[1])])).rows.length,0)},{actorClass})
        cases.push(`${actorClass}:MISSING_USER_ORGANIZATION_AND_BEARER_READ_DENIED`)
        await withinRequest(actor,async(_tx,exec)=>{assert.equal((await exec.query(`SELECT id FROM public.${table} WHERE id=$1::uuid`,[idFor(table,pair[1])])).rows.length,0)},{foreignOrg:pair[1].actor.organizationId,actorClass})
        cases.push(`${actorClass}:FOREIGN_ORG_CONTEXT_READ_DENIED`)
        await assert.rejects(withinRequest(actor,async(_tx,exec)=>{await exec.query('SET LOCAL row_security=off');await exec.query(`SELECT id FROM public.${table} WHERE id=$1::uuid`,[idFor(table,pair[0])])},{actorClass}),(error:unknown)=>documentNativeRefusal(table,error))
        cases.push(`${actorClass}:ROW_SECURITY_BYPASS_DENIED`)
        await assert.rejects(withinRequest(actor,async(_tx,exec)=>{await exec.query('SET LOCAL ROLE union_eyes_system')},{actorClass}),(error:unknown)=>documentNativeRefusal(table,error))
        cases.push(`${actorClass}:RUNTIME_SYSTEM_ESCALATION_DENIED`)
        const before=await history()
        if(table==='document_intakes')await withinRequest(actor,async()=>{const foreign=await getOwnIntake({...actor,intakeId:pair[1].intakeId});assert.equal(foreign,null)},{rollback:true})
        else if(table==='document_links'||table==='document_versions')await assert.rejects(withinRequest(actor,async tx=>{if(table==='document_links')await tx.insert(documentLinks).values({organizationId:actor.organizationId,documentId:pair[1].documentId,linkedEntityType:'other',linkedEntityId:randomUUID(),linkedBy:actor.userId});else await tx.insert(documentVersions).values({organizationId:actor.organizationId,documentId:pair[1].documentId,versionNo:99,storageKey:'native-foreign-refusal',contentHash:sha256Bytes(bytes),uploadedBy:actor.userId})},{rollback:true}),(error:unknown)=>documentNativeRefusal(table,error))
        else await withinRequest(actor,async tx=>{const bad=await recordMachineExtraction(tx,{...actor,documentId:pair[1].documentId,classification:'team_confidential',text:'foreign',engine:'native',engineVersion:'1',language:'en',confidence:1});assert.equal(bad.ok,false);if(!bad.ok)assert.equal(bad.kind,'no_version')},{rollback:true})
        assert.deepEqual(await history(),before);cases.push(`${actorClass}:FIXTURE_MUTATIONS_ROLLED_BACK`)
      }
      const g=pair[0],before=await history()
      if(table==='document_intakes')await assert.rejects(withinRequest(g.actor,async tx=>{const [row]=await tx.select().from(documentIntakes).where(eq(documentIntakes.id,g.intakeId));assert(row);const badId=randomUUID();await tx.insert(documentIntakes).values({...row,id:badId,contentHash:'invalid',storageKey:`documents/${g.actor.organizationId}/intake/${badId}/bad`})},{rollback:true}),(error:unknown)=>sourceFailure(error,'23514','document_intakes_hash_ck','constraint'))
      else if(table==='document_transcript_revisions')await assert.rejects(withinRequest(g.actor,async tx=>{await tx.insert(documentTranscriptRevisions).values({organizationId:g.actor.organizationId,documentId:g.documentId,versionId:g.versionId,revisionNo:3,baseRevisionNo:2,state:'human_draft',text:'invalid source',textHash:sha256Bytes(Buffer.from('invalid source')),sourceContentHash:'0'.repeat(64),classification:'team_confidential',authoredBy:g.actor.userId})},{rollback:true}),(error:unknown)=>sourceFailure(error,'23000','a transcript records the content hash of the version it was read from'))
      else if(table==='document_transcript_publications')await withinRequest(g.actor,async tx=>{const missing=await publishTranscriptAsEvidence(tx,{...g.actor,documentId:g.documentId,linkedCaseId:g.caseId,revisionNo:999,purpose:'refused stale native head'});assert.equal(missing.ok,false);if(!missing.ok)assert.equal(missing.kind,'stale')},{rollback:true})
      else assert(parentTables.has(table))
      assert.deepEqual(await history(),before);cases.push(`${table}:INVALID_PARENT_OR_HASH_REFUSED`)
      const auditBefore=await history()
      const action=table==='document_intakes'?'document.intake.open':table==='document_transcript_revisions'?'document.transcript.review':table==='document_transcript_publications'?'document.transcript.publish_as_evidence':'document.intake.accept'
      await assert.rejects(auditFault(action,()=>graph(g.actor,g.caseId)),(error:unknown)=>sourceFailure(error,'22012','DOCUMENT_NATIVE_AUDIT_FAULT'))
      assert.deepEqual(await history(),auditBefore);cases.push(`${table}:AUDIT_FAILURE_ROLLBACK`)
      const report:ColumnTableReport={table,status:'PASS',cases};assert(documentNativeReportComplete(report));return report
    } catch(error){return {table,status:'FAIL',cases,failure:message(error)}}
  }
  async function qualifySystemTable(table:string,contract:Pick<SystemMutationContract,'table'|'caller'|'callerDigest'>):Promise<ColumnTableReport> {
    const cases:string[]=[]
    try {
      assert.equal(table,'document_intakes');assert.equal(contract.table,table);assert.equal(contract.caller,'lib/documents/intake-lifecycle.ts');assert.equal(contract.callerDigest,hash(readFileSync(path.join(root,'apps','union-eyes',...contract.caller.split('/')),'utf8')),'DOCUMENT_SYSTEM_ACTUAL_CALLER_SOURCE_DRIFT');const committed=input.plan.sourceCommitments['apps/union-eyes/'+contract.caller];if(committed)assert.equal(contract.callerDigest,committed,'DOCUMENT_SYSTEM_PLAN_CALLER_SOURCE_DRIFT');await assertPrimaryPhase();cases.push(`${table}:PHASE:PRIMARY_BEFORE_FORMALIZATION`);await bases()
      const earliest=(await input.operator.query<{at:string|null}>('SELECT min(expires_at)::text AS at FROM public.document_intakes WHERE status=\'open\'')).rows[0].at
      const cutoff=new Date((earliest?new Date(earliest).getTime():Date.now())-3600000)
      const ownedIds:string[]=[]
      for(const p of parties!) {const actor=p.party.member;const opened=await withinRequest(actor,()=>openIntake({...actor,operation:'create_document',filename:'due-native.txt',mimeType:'text/plain',bytes,now:new Date(cutoff.getTime()-3600000)},storage));assert(opened.ok);ownedIds.push(opened.intake.intakeId)}
      const before=await history()
      class DeliberateRollback extends Error {}
      const run=()=>systemDatabase.transaction(async tx=>{
        await tx.execute(sql`SET LOCAL search_path = pg_catalog, public, pg_temp`);await tx.execute(sql`SET LOCAL ROLE union_eyes_system`)
        const exec=drizzleExecutor(tx);await assertRestrictedRuntimeTransaction(exec,'union_eyes_system',harness.databaseName)
        const pid=(await exec.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0].pid
        await systemContextStorage.run(tx,async()=>{assert.equal(getActiveSystemDb(),tx,'DOCUMENT_GLOBAL_SYSTEM_DB_MUST_USE_OWNED_TX');const count=await expireDueIntakes({now:cutoff,limit:200});assert.equal(count,2);const rows=(await exec.query<{id:string;status:string;expired_at:Date}>('SELECT id,status,expired_at FROM public.document_intakes WHERE id=ANY($1::uuid[])',[ownedIds])).rows;assert.equal(rows.length,2);assert(rows.every(r=>r.status==='expired'&&r.expired_at));assert.equal((await exec.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0].pid,pid);const audits=(await exec.query<{resource_id:string}>('SELECT resource_id FROM public.audit_logs WHERE action=\'document.intake.expire\' AND resource_id=ANY($1::text[])',[ownedIds])).rows;assert.equal(audits.length,2)})
        throw new DeliberateRollback()
      })
      await assert.rejects(run(),DeliberateRollback);assert.deepEqual(await history(),before);cases.push('SYSTEM:ACTUAL_REAPER_COUPLED_FIELDS_AUDIT_AND_SAME_OWNED_TX_ROLLED_BACK')
      await assert.rejects(auditFault('document.intake.expire',run),(error:unknown)=>sourceFailure(error,'22012','DOCUMENT_NATIVE_AUDIT_FAULT'));assert.deepEqual(await history(),before);cases.push('SYSTEM:REAL_REAPER_AUDIT_FAILURE_ROLLS_BACK_STATUS_DATE_AND_AUDIT')
      async function systemDenied(statement:string,parameters:unknown[],matches:(error:unknown)=>boolean) {
        await assert.rejects(systemDatabase.transaction(async tx=>{await tx.execute(sql`SET LOCAL search_path=pg_catalog,public,pg_temp`);await tx.execute(sql`SET LOCAL ROLE union_eyes_system`);const exec=drizzleExecutor(tx);await assertRestrictedRuntimeTransaction(exec,'union_eyes_system',harness.databaseName);await exec.query(statement,parameters);throw new Error('DOCUMENT_UNDECLARED_SYSTEM_WRITE_SUCCEEDED')}),matches)
        assert.deepEqual(await history(),before)
      }
      const invalidInsertId=randomUUID(),actor=parties![0].party.member
      await systemDenied(`INSERT INTO public.document_intakes(id,organization_id,principal_user_id,operation,storage_key,original_filename,mime_type,size_bytes,content_hash,status,object_state,created_at,expires_at) VALUES($1,$2,$3,'create_document',$4,'native-denied.txt','text/plain',$5,$6,'open','present',now(),now()+interval '30 minutes')`,[invalidInsertId,actor.organizationId,actor.userId,`documents/${actor.organizationId}/intake/${invalidInsertId}/native-denied`,bytes.length,sha256Bytes(bytes)],error=>documentNativeRefusal(table,error))
      cases.push('SYSTEM:UNDECLARED_INSERT_DENIED')
      await systemDenied('DELETE FROM public.document_intakes WHERE id=$1::uuid',[ownedIds[0]],error=>documentNativeRefusal(table,error));cases.push('SYSTEM:UNDECLARED_DELETE_DENIED')
      await systemDenied('UPDATE public.document_intakes SET content_hash=$1 WHERE id=$2::uuid',['0'.repeat(64),ownedIds[0]],error=>sourceFailure(error,'23000','the identity of an intake is immutable'));cases.push('SYSTEM:IDENTITY_MUTATION_SOURCE_GUARD_DENIED')
      const report:ColumnTableReport={table,status:'PASS',cases};assert(documentSystemReportComplete(report));return report
    }catch(error){return {table,status:'FAIL',cases,failure:message(error)}}
  }
  async function end(){objects.clear();const results=await Promise.allSettled([Promise.resolve().then(()=>harness.end()),Promise.resolve().then(()=>systemConnection.end())]);const errors=results.filter((r):r is PromiseRejectedResult=>r.status==='rejected').map(r=>r.reason);if(errors.length)throw new AggregateError(errors,'DOCUMENT_NATIVE_OWNED_CONNECTION_CLEANUP_FAILED')}
  return {qualifyTable,qualifySystemTable,seedRows,end}
}
