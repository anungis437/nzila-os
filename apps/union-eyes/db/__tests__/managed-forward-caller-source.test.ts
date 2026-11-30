/** Caller source construction/refusal controls only; no installed witness, target client or native upgrade is mocked into success. */
import {it as test} from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {createHash} from 'node:crypto'
import pg from 'pg'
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
