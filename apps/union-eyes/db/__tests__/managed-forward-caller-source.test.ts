/** Caller source construction/refusal controls only; no installed witness, target client or native upgrade is mocked into success. */
import {it as test} from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {createHash} from 'node:crypto'
import pg from 'pg'
import ts from 'typescript'
import {root as currentSourceRoot} from '../../scripts/bootstrap-v2/source'
import {nativePostgres16Image} from '../../scripts/bootstrap-v2/native-postgres-image'
import {randomUUID} from 'node:crypto'
import {readManagedForwardCallerPlan,createManagedForwardCallerBundle,assertOwnedManagedForwardClientConfiguration} from '../../../../tooling/scripts/lib/union-eyes-managed-forward-caller'
import {projectManagedPg16SourceCatalog} from '../../../../tooling/scripts/lib/ue-managed-pg16-catalog.mjs'
import {observedLedgerNamespaceCatalog} from '../../../../tooling/scripts/lib/ue-observed-forward-baseline'
const sha=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex')
test('binds exact plan bytes and canonical qualified-export digest before source commitment checks',()=>{
 const dir=fs.mkdtempSync(path.join(tmpdir(),'ue-managed-caller-plan-'))
 try{
  const file=path.join(dir,'synthetic-plan.json'),source='tooling/scripts/lib/ue-v2-forward-upgrade-runtime.ts',plan={contractVersion:'2.0',lineage:'PROSPECTIVE_UE_BOOTSTRAP_V2',scope:'UE_OPERATIONAL',tables:[],statements:[],securityBlockers:[],sourceCommitments:{[source]:sha(fs.readFileSync(path.join(currentSourceRoot,source)))}}
  fs.writeFileSync(file,JSON.stringify(plan));const digest=sha(fs.readFileSync(file))
  assert.deepEqual(readManagedForwardCallerPlan({path:file,sha256:digest},sha(JSON.stringify(plan))),plan)
  assert.throws(()=>readManagedForwardCallerPlan({path:file,sha256:'0'.repeat(64)},digest),/PLAN_BYTES_CHANGED/)
  assert.throws(()=>readManagedForwardCallerPlan({path:file,sha256:digest},'0'.repeat(64)),/EXPORT_PLAN_MISMATCH/)
  assert.throws(()=>readManagedForwardCallerPlan({path:dir,sha256:digest},digest),/REGULAR_PLAN_REQUIRED/)
  assert.throws(()=>readManagedForwardCallerPlan({path:'relative.json',sha256:digest},digest),/REGULAR_PLAN_REQUIRED/)
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
})
const roles=['ue_v2_owner','union_eyes_runtime','union_eyes_system','nzila_auth_gateway','nzila_auth_system_gateway']
const reference=()=>roles.map(id=>({kind:'role',id,definition:{login:false,superuser:false,bypassrls:false,createdb:false,createrole:false,replication:false,inherit:true}}))
test('constructs the source-only predecessor including exact managed role graph and ledger namespace without target input',async()=>{
 const catalogue=[...reference(),{kind:'relation',id:'public.original',definition:{kind:'r',owner:'ue_v2_owner',rls:false,force:false,acl:null}}],before=structuredClone(catalogue)
 const dump='-- Name: original; Type: TABLE; Schema: public; Owner: ue_v2_owner\n--\nCREATE TABLE public.original(id integer);\n'
 const bundle=await createManagedForwardCallerBundle({catalog:catalogue},{catalogue,dump,applicationSourceSha:'a'.repeat(40),sourcePlanDigest:'b'.repeat(64)})
 assert.deepEqual(bundle.before,[...projectManagedPg16SourceCatalog(before,'FINAL'),...observedLedgerNamespaceCatalog()])
 assert.deepEqual(catalogue,before)
 assert.equal(bundle.sourcePlanDigest,'b'.repeat(64))
 assert.ok(bundle.catalogQueries.length>20)
 assert.equal(new Set(bundle.catalogQueries).size,bundle.catalogQueries.length)
 assert.ok(bundle.catalogQueries.every(sql=>/^\s*SELECT\s/i.test(sql)))
 assert.deepEqual(bundle.target,catalogue)
 const recipients='PUBLIC,"union_eyes_runtime","union_eyes_system","nzila_auth_gateway","nzila_auth_system_gateway"'
 assert.deepEqual(bundle.statements,[
  {phase:'reset-table-acl',object:'public.original',role:'ue_v2_owner',sql:'REVOKE ALL ON TABLE "public"."original" FROM '+recipients},
  {phase:'reset-schema-acl',object:'public',sql:'REVOKE ALL ON SCHEMA "public" FROM '+recipients},
  {phase:'reset-schema-acl',object:'user_management',sql:'REVOKE ALL ON SCHEMA "user_management" FROM '+recipients},
 ])
})
test('refuses incomplete predecessor role declarations rather than substituting observed target grants',async()=>{
 await assert.rejects(createManagedForwardCallerBundle({catalog:[]},{catalogue:reference(),dump:'',applicationSourceSha:'a'.repeat(40),sourcePlanDigest:'b'.repeat(64)}),/CANONICAL_ROLE_REFERENCE_INCOMPLETE/)
})

function ownedClientConfiguration(){
 const fixture={id:'a'.repeat(64),name:'ue-forward-proof-'+randomUUID(),owner:randomUUID(),port:55498,image:nativePostgres16Image()}
 const create=(user:string,delta:Record<string,unknown>={})=>new pg.Client({host:'127.0.0.1',port:fixture.port,database:'ue_v2_staging',user,...delta})
 return {fixture,create,clients:{operator:create('uev2admin'),provider:create('azuresu'),runtime:create('ue_staging_runtime')}}
}
test('checks exact distinct loopback client configuration without issuing an owned-fixture or installed-source capability',()=>{
 const f=ownedClientConfiguration();assert.doesNotThrow(()=>assertOwnedManagedForwardClientConfiguration(f.clients,f.fixture))
})
test('refuses remote/mixed targets or substituted purposes before any database query or privilege adversary',()=>{
 for(const [purpose,user,delta]of [
  ['operator','uev2admin',{host:'retained.example.invalid'}],['provider','azuresu',{port:55499}],['runtime','ue_staging_runtime',{database:'retained_database'}],['provider','wrong_provider',{}],['runtime','union_eyes_runtime',{}],
 ]as const){const f=ownedClientConfiguration();f.clients[purpose]=f.create(user,delta);assert.throws(()=>assertOwnedManagedForwardClientConfiguration(f.clients,f.fixture),/UE_MANAGED_CALLER_CONNECTION/)}
 const f=ownedClientConfiguration();f.clients.provider=f.clients.operator;assert.throws(()=>assertOwnedManagedForwardClientConfiguration(f.clients,f.fixture),/DISTINCT_CLIENTS_REQUIRED/)
})

// Control-flow ports only: no public source context, metadata rows, catalogue
// equality or installed witness is fabricated. Native RO source binding has its
// separately recorded real-PG16 evidence; these tests verify failure unwinding.
function initialPreflightFlow(fault?:'search-path'|'binding'|'preimage'|'binding-and-rollback'){
 const text=fs.readFileSync(new URL('../../../../tooling/scripts/lib/union-eyes-managed-forward-caller.ts',import.meta.url),'utf8')
 const file=ts.createSourceFile('caller.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS)
 const declaration=file.statements.find((node):node is ts.FunctionDeclaration=>ts.isFunctionDeclaration(node)&&node.name?.text==='assertInitialManagedCallerPreimage')
 assert.ok(declaration)
 const code=ts.transpileModule('return ('+declaration.getText(file)+')',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText
 const events:string[]=[],primary=new Error('controlled preflight refusal'),rollback=new Error('controlled rollback refusal')
 const source=Symbol('unit-flow-only-not-a-source-capability'),bundle=Object.freeze({catalogQueries:Object.freeze(['UNMODIFIED_SOURCE_QUERY_PORT'])}),provider=Object.freeze({purpose:'original-metadata-port-no-rows'})
 const runtime={query:async(sql:string)=>{events.push(sql);if(fault==='search-path'&&sql==='SET LOCAL search_path=pg_catalog,public')throw primary;if(fault==='binding-and-rollback'&&sql==='ROLLBACK')throw rollback;return{rows:[]}}}
 const bind=async(actualSource:unknown,clients:{catalog:unknown;receipt:unknown;ledger:unknown},actualBundle:unknown)=>{
  events.push('BIND_ORIGINAL_SOURCE_METADATA');assert.equal(actualSource,source);assert.equal(clients.catalog,runtime);assert.equal(clients.receipt,provider);assert.equal(clients.ledger,provider);assert.equal(actualBundle,bundle)
  if(fault==='binding'||fault==='binding-and-rollback')throw primary
 }
 const inspect=async(client:unknown,actualBundle:unknown)=>{events.push('INSPECT_UNCHANGED_SOURCE_PREIMAGE');assert.equal(client,runtime);assert.equal(actualBundle,bundle);if(fault==='preimage')throw primary}
 const invoke=new Function('bindCanonicalManagedForwardSource','assertForwardPreimage',code)(bind,inspect)
 return{run:()=>invoke(source,runtime,provider,bundle),events,primary,rollback,bundle}
}
test('keeps original metadata ports and unchanged catalogue programme on the attested runtime in one bounded read-only transaction',async()=>{
 const flow=initialPreflightFlow();assert.equal(await flow.run(),undefined)
 assert.deepEqual(flow.events,['BEGIN READ ONLY','SET LOCAL search_path=pg_catalog,public','BIND_ORIGINAL_SOURCE_METADATA','INSPECT_UNCHANGED_SOURCE_PREIMAGE','ROLLBACK'])
 assert.deepEqual(flow.bundle,{catalogQueries:['UNMODIFIED_SOURCE_QUERY_PORT']})
})
test.each(['search-path','binding','preimage'] as const)('rolls back initial %s refusal without creating a source capability or inspecting beyond the failure',async phase=>{
 const flow=initialPreflightFlow(phase);await assert.rejects(flow.run(),error=>error===flow.primary)
 assert.equal(flow.events.at(-1),'ROLLBACK');assert.equal(flow.events.filter(event=>event==='ROLLBACK').length,1)
 if(phase!=='preimage')assert.ok(!flow.events.includes('INSPECT_UNCHANGED_SOURCE_PREIMAGE'))
 if(phase==='search-path')assert.ok(!flow.events.includes('BIND_ORIGINAL_SOURCE_METADATA'))
})
test('preserves both original source-binding refusal and rollback failure rather than converting cleanup into a positive result',async()=>{
 const flow=initialPreflightFlow('binding-and-rollback')
 await assert.rejects(flow.run(),error=>error instanceof AggregateError&&error.cause===flow.primary&&error.errors[0]===flow.primary&&error.errors[1]===flow.rollback)
 assert.ok(!flow.events.includes('INSPECT_UNCHANGED_SOURCE_PREIMAGE'))
})

function operatorMetadataFlow(fault?:'identity'|'receipt'|'ledger'|'ledger-and-restore'){
 const text=fs.readFileSync(new URL('../../../../tooling/scripts/lib/union-eyes-current-admission-source.ts',import.meta.url),'utf8')
 const file=ts.createSourceFile('source.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS)
 const declaration=file.statements.find((node):node is ts.FunctionDeclaration=>ts.isFunctionDeclaration(node)&&node.name?.text==='readManagedOperatorMetadata')
 assert.ok(declaration)
 const code=ts.transpileModule('return ('+declaration.getText(file)+')',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText
 const events:string[]=[],primary=new Error('controlled metadata read refusal'),restore=new Error('controlled role restoration refusal')
 const receiptQuery='EXACT_RECEIPT_QUERY_PORT',receipt=Object.freeze([{unitFlow:'receipt-no-authority'}]),ledger=Object.freeze([{unitFlow:'ledger-no-authority'}])
 const client={query:async(sql:string)=>{
  events.push(sql)
  if(sql.startsWith('SELECT current_user'))return{rows:[{actor:fault==='identity'?'private_unknown_owner':'ue_v2_owner',login:'uev2admin'}]}
  if(sql===receiptQuery){if(fault==='receipt')throw primary;return{rows:receipt}}
  if(sql.startsWith('SELECT id,hash,created_at')){if(fault==='ledger'||fault==='ledger-and-restore')throw primary;return{rows:ledger}}
  if(sql.startsWith('ROLLBACK TO')&&fault==='ledger-and-restore')throw restore
  return{rows:[]}
 }}
 return {run:()=>new Function('receiptQuery',code)(receiptQuery)(client),events,primary,restore,receipt,ledger}
}
test('keeps fixed metadata read and role-restoration commands on one transaction port without grants',async()=>{
 const flow=operatorMetadataFlow();assert.deepEqual(await flow.run(),{receipt:flow.receipt,ledger:flow.ledger})
 assert.deepEqual(flow.events.slice(1),['SAVEPOINT ue_managed_metadata_observation','SET LOCAL search_path=pg_catalog,public','EXACT_RECEIPT_QUERY_PORT','SET LOCAL ROLE uev2admin','SELECT id,hash,created_at FROM drizzle.__drizzle_migrations ORDER BY id','ROLLBACK TO SAVEPOINT ue_managed_metadata_observation','RELEASE SAVEPOINT ue_managed_metadata_observation'])
 assert.ok(flow.events.every(sql=>!/^GRANT|^REVOKE|^ALTER/.test(sql)))
})
test('refuses wrong metadata observation role before opening a scope or reading private proof data',async()=>{
 const flow=operatorMetadataFlow('identity');await assert.rejects(flow.run(),/OPERATOR_OWNER_CONTEXT_REQUIRED/);assert.equal(flow.events.length,1)
})
test.each(['receipt','ledger'] as const)('restores metadata scope after %s refusal without issuing external reads',async fault=>{
 const flow=operatorMetadataFlow(fault);await assert.rejects(flow.run(),error=>error===flow.primary)
 assert.deepEqual(flow.events.slice(-2),['ROLLBACK TO SAVEPOINT ue_managed_metadata_observation','RELEASE SAVEPOINT ue_managed_metadata_observation'])
 if(fault==='receipt')assert.ok(!flow.events.some(sql=>sql.startsWith('SELECT id,hash,created_at')))
})
test('retains both metadata refusal and failed scope restoration for the enclosing transaction rollback',async()=>{
 const flow=operatorMetadataFlow('ledger-and-restore');await assert.rejects(flow.run(),error=>error instanceof AggregateError&&error.cause===flow.primary&&error.errors[1]===flow.restore)
})

test('keeps same-transaction rebinding and full metadata proof inside the executor owner bridge with final source checks after cleanup',()=>{
 const text=fs.readFileSync(new URL('../../../../tooling/scripts/lib/ue-v2-forward-upgrade-runtime.ts',import.meta.url),'utf8')
 const file=ts.createSourceFile('runtime.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS)
 const execute=file.statements.find((node):node is ts.FunctionDeclaration=>ts.isFunctionDeclaration(node)&&node.name?.text==='executeForwardUpgrade')
 assert.ok(execute)
 const calls:ts.CallExpression[]=[]
 const walk=(node:ts.Node)=>{if(ts.isCallExpression(node))calls.push(node);ts.forEachChild(node,walk)};walk(execute)
 const named=(name:string)=>calls.filter(call=>ts.isPropertyAccessExpression(call.expression)&&call.expression.name.text===name||ts.isIdentifier(call.expression)&&call.expression.text===name)
 const command=(sql:string)=>calls.filter(call=>ts.isPropertyAccessExpression(call.expression)&&call.expression.name.text==='query'&&call.arguments[0]&&ts.isStringLiteral(call.arguments[0])&&call.arguments[0].text===sql)
 const initial=named('bindCanonicalManagedForwardSource'),rebind=named('rebindCanonicalManagedForwardTransaction'),full=named('assertCanonicalManagedForwardExecution'),verify=named('verifyForwardTarget'),cleanup=named('assertCanonicalManagedForwardCleanup'),grant=calls.filter(call=>ts.isPropertyAccessExpression(call.expression)&&call.expression.name.text==='query'&&call.arguments[0]&&ts.isIdentifier(call.arguments[0])&&call.arguments[0].text==='FORWARD_OWNER_SET_BRIDGE_SQL'),owner=command('SET LOCAL ROLE ue_v2_owner'),revoke=command('REVOKE ue_v2_owner FROM uev2admin GRANTED BY uev2admin')
 assert.match(text,/export const FORWARD_OWNER_SET_BRIDGE_SQL='GRANT ue_v2_owner TO uev2admin WITH ADMIN FALSE, INHERIT FALSE, SET TRUE'\n/)
 for(const group of[initial,rebind,full,verify,cleanup,grant,revoke])assert.equal(group.length,1)
 assert.ok(initial[0].pos<grant[0].pos&&grant[0].pos<owner[0].pos&&owner[0].pos<rebind[0].pos)
 assert.ok(rebind[0].pos<verify[0].pos&&verify[0].pos<full[0].pos&&full[0].pos<revoke[0].pos&&revoke[0].pos<cleanup[0].pos)
 const assignment=rebind[0].parent.parent
 assert.ok(ts.isBinaryExpression(assignment)&&ts.isIdentifier(assignment.left)&&assignment.left.text==='managedContext')
 // This source control adds no target rows or authority; real PG lock/read
 // regression is recorded separately and the complete shipped CLI must pass.
})
