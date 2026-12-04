import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {deriveRuntimeCredentials,runtimeDatabaseUrl,planRuntimeLoginProvisioning,RUNTIME_LOGIN_BINDINGS,LEGACY_RUNTIME_DATABASE,CANONICAL_RUNTIME_DATABASE,isOwnedRuntimeDatabasePath} from './ue-runtime-canonical-auth.mjs'

const credentials=deriveRuntimeCredentials('a'.repeat(48))
const safe={rolcanlogin:true,rolsuper:false,rolbypassrls:false,rolinherit:false,rolcreatedb:false,rolcreaterole:false}
const roles=RUNTIME_LOGIN_BINDINGS.map(binding=>({rolname:binding.role,...safe}))
const memberships=RUNTIME_LOGIN_BINDINGS.map(binding=>({member:binding.role,granted:binding.target,admin_option:false,inherit_option:false,set_option:true}))

test('purpose credentials are distinct and stable without changing the shared secret',()=>{
  assert.deepEqual(credentials,deriveRuntimeCredentials('a'.repeat(48)))
  assert.equal(new Set(Object.values(credentials).filter(value=>value?.password).map(value=>value.password)).size,8)
  const url=new URL(runtimeDatabaseUrl({database:'ue_runtime',port:55516,credential:credentials.runtime}))
  assert.equal(url.username,'ue_runtime_web');assert.equal(url.hostname,'127.0.0.1')
  assert.throws(()=>runtimeDatabaseUrl({database:'external.invalid',port:55516,credential:credentials.runtime}))
})
test('exact current logins are a no-op; unsafe, missing and extra membership facts refuse',async()=>{
  assert.deepEqual(await planRuntimeLoginProvisioning({roles,memberships,postgresMajor:16,credentials}),[])
  for(const change of [{rolsuper:true},{rolinherit:true},{rolcanlogin:false},{rolcreatedb:true},{rolbypassrls:null}])
    await assert.rejects(planRuntimeLoginProvisioning({roles:[{...roles[0],...change},...roles.slice(1)],memberships,postgresMajor:16,credentials}),/differs/)
  for(const change of [{admin_option:true},{inherit_option:true},{set_option:false},{set_option:null},{granted:'nzila_auth_gateway'}])
    await assert.rejects(planRuntimeLoginProvisioning({roles,memberships:[{...memberships[0],...change},...memberships.slice(1)],postgresMajor:16,credentials}),/differs/)
  await assert.rejects(planRuntimeLoginProvisioning({roles,memberships:memberships.slice(1),postgresMajor:16,credentials}),/differs/)
  await assert.rejects(planRuntimeLoginProvisioning({roles,memberships:memberships.concat(memberships[0]),postgresMajor:16,credentials}),/differs/)
  await assert.rejects(planRuntimeLoginProvisioning({roles,memberships:memberships.concat({member:'unrelated_login',granted:'ue_runtime_web',admin_option:false,inherit_option:false,set_option:true}),postgresMajor:16,credentials}),/Unexpected/)
})
test('new logins receive only exact source gateway edges on each supported major',async()=>{
  for(const postgresMajor of [15,16]){
    const sql=await planRuntimeLoginProvisioning({roles:[],memberships:[],postgresMajor,credentials})
    assert.equal(sql.length,12)
    assert.equal(sql.filter(statement=>statement.startsWith('CREATE ROLE')).length,6)
    assert.ok(sql.every(statement=>!statement.includes('SUPERUSER PASSWORD')||statement.includes('NOSUPERUSER')))
    assert.ok(!sql.join('\n').includes('CREATEDB TO'))
    if(postgresMajor===15)assert.ok(sql.some(statement=>statement.includes('REVOKE ADMIN OPTION FOR')))
    else assert.ok(sql.some(statement=>statement.includes('WITH ADMIN FALSE, INHERIT FALSE, SET TRUE')))
  }
})

test('only the two exact owned runtime database namespaces are admitted',()=>{
  assert.equal(LEGACY_RUNTIME_DATABASE,'ue_runtime');assert.equal(CANONICAL_RUNTIME_DATABASE,'ue_v2_clean_runtime')
  for(const database of [LEGACY_RUNTIME_DATABASE,CANONICAL_RUNTIME_DATABASE]){
    const url=new URL(runtimeDatabaseUrl({database,port:55516,credential:credentials.runtime}))
    assert.equal(url.pathname,'/'+database);assert.equal(url.username,'ue_runtime_web');assert.ok(isOwnedRuntimeDatabasePath(url.pathname))
  }
  for(const path of ['/postgres','/ue_v2_clean_other','/ue_runtime_other','/UE_RUNTIME','/%75e_runtime','/ue_runtime/','/ue_v2_clean_runtime_extra'])assert.equal(isOwnedRuntimeDatabasePath(path),false,path)
})


test('canonical child processes retain the validated app config after changing cwd',()=>{
  const root=fileURLToPath(new URL('../../../',import.meta.url))
  const app=join(root,'apps','union-eyes')
  const cli=new URL('../ue-runtime-up.mjs',import.meta.url).href
  const temporary=mkdtempSync(join(tmpdir(),'ue-canonical-config-'))
  try{
    const probe=join(temporary,'config-probe.ts')
    writeFileSync(probe,'const value: number = 1; if (value !== 1) throw new Error("probe failed");\n')
    const childSource=`
      import assert from 'node:assert/strict';
      import {spawnSync} from 'node:child_process';
      process.argv=[process.execPath,'config-import-probe','db','--canonical-current','--fresh'];
      await import(${JSON.stringify(cli)});
      assert.equal(process.env.TSX_TSCONFIG_PATH,${JSON.stringify(join(app,'tsconfig.json'))});
      const child=spawnSync(process.execPath,['--import','tsx',${JSON.stringify(probe)}],{cwd:${JSON.stringify(app)},env:process.env,encoding:'utf8'});
      assert.equal(child.status,0,child.stderr);
    `
    for(const config of ['apps/union-eyes/tsconfig.json',join(app,'tsconfig.json')]){
      const result=spawnSync(process.execPath,['--input-type=module','--eval',childSource],{cwd:root,env:{...process.env,TSX_TSCONFIG_PATH:config},encoding:'utf8'})
      assert.equal(result.status,0,result.stderr)
    }
    const rejected=spawnSync(process.execPath,['--input-type=module','--eval',childSource],{cwd:root,env:{...process.env,TSX_TSCONFIG_PATH:'apps/other/tsconfig.json'},encoding:'utf8'})
    assert.notEqual(rejected.status,0)
    assert.match(rejected.stderr,/UE_CANONICAL_QA_APP_TSCONFIG_REQUIRED/)
  }finally{rmSync(temporary,{recursive:true,force:true})}
})
