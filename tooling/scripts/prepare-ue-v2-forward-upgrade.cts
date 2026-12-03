/** Build-time asset preparation. SQL query generation is not native execution
 * evidence; the export's actual native qualification remains independently bound. */
import fs from 'node:fs'
const emit=(message:string)=>process.stdout.write(message+'\n')
import path from 'node:path'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import pg from 'pg'
import { build,transform } from 'esbuild'
import { FORWARD_OPERATOR_REQUIRED_ASSETS,FORWARD_OPERATOR_QUALIFICATION_ASSETS,operatorSourceRelativePath,operatorSourceOrigin,operatorAssemblyRuntimeBaseImage } from './lib/ue-v2-forward-operator-package-contract.mjs'
import { loadObservedForwardBaseline } from './lib/ue-observed-forward-baseline'
import { createManagedForwardCallerBundle } from './lib/union-eyes-managed-forward-caller'
import { prepareCanonicalManagedForwardSource } from './lib/union-eyes-current-admission-source'
import { loadStagingSourceAdmissionObservations } from './lib/ue-v2-forward-operator-admission.mjs'
import { issueStagingSourceAdmission,changeRecordDefects } from './lib/union-eyes-v2-staging-release.mjs'
import { RETAINED_AUDIT_CATALOG_QUERY } from './lib/ue-v2-retained-audit-acl'
import { inspectCatalog, catalogDigest } from '../../apps/union-eyes/scripts/bootstrap-v2/installer'
import { FORWARD_EVENT_CATALOG_QUERY } from './lib/ue-v2-forward-upgrade-runtime'

const root = path.resolve(__dirname, '../..')
const arg = (name: string) => {
  const i = process.argv.indexOf(name)
  assert(i > 0 && process.argv[i + 1], `${name} required`)
  return path.resolve(process.argv[i + 1])
}
const hash = (v: string | Buffer) => createHash('sha256').update(v).digest('hex')
const git = (args: string[]) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trim()
const assertSpace=()=>{const stat=fs.statfsSync(root);assert(Number(stat.bavail)*Number(stat.bsize)>=3*1024**3,'UE_UPGRADE_THREE_GIB_FREE_REQUIRED')}
async function main() {
  assertSpace()
  const exported = arg('--export'),
    out = arg('--out')
  const operatorSourceSha = git(['rev-parse', 'HEAD'])
  const qualificationOnly=process.argv.includes('--qualification-only')
  const admissionPath=qualificationOnly?undefined:arg('--source-admission'),recordPath=path.join(root,'ops/change-records/CHG-2026-0114.json')
  const admissionBytes=admissionPath?fs.readFileSync(admissionPath):undefined,admission=admissionBytes?JSON.parse(admissionBytes.toString()):undefined
  const recordBytes=qualificationOnly?undefined:fs.readFileSync(recordPath),record=recordBytes?JSON.parse(recordBytes.toString()):undefined
  const applicationSourceSha=qualificationOnly?operatorSourceSha:admission.applicationSourceSha
  const observations=qualificationOnly?undefined:await loadStagingSourceAdmissionObservations(admission,{repoRoot:root})
  if(!qualificationOnly){
    assert.equal(admissionPath,path.join(root,'ops/change-records/CHG-2026-0114.staging-source-admission.json'),'UE_UPGRADE_CHG_ADMISSION_PATH_REQUIRED')
    assert(fs.lstatSync(admissionPath!).isFile()&&!fs.lstatSync(admissionPath!).isSymbolicLink())
    assert.equal(record.staging_source_admission_ref?.path,'ops/change-records/CHG-2026-0114.staging-source-admission.json')
    assert.equal(record.staging_source_admission_ref.sha256,hash(admissionBytes!))
    const sourceAdmissionContext=issueStagingSourceAdmission(admission,{record,changeId:'CHG-2026-0114',sourceSha:applicationSourceSha,admissionBytes,admissionPath:record.staging_source_admission_ref.path,observations})
    assert.deepEqual(changeRecordDefects(record,{changeId:'CHG-2026-0114',sourceSha:applicationSourceSha,nowMs:Date.now(),sourceAdmissionContext}),[])
    assert.equal(observations!.operator.sourceSha,operatorSourceSha)
  }
  const plan = JSON.parse(
    fs.readFileSync(
      path.join(root, 'docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'),
      'utf8',
    ),
  )
  const admittedPlan = JSON.parse(
    git([
      'show',
      `${applicationSourceSha}:docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json`,
    ]),
  )
  const sourcePlanDigest = hash(JSON.stringify(plan))
  assert.equal(
    sourcePlanDigest,
    hash(JSON.stringify(admittedPlan)),
    'UE_UPGRADE_APPLICATION_PLAN_DIFFERS',
  )
  if(!qualificationOnly){
    assert.equal(sourcePlanDigest,admission.sourcePlanDigest)
    assert.equal(hash(fs.readFileSync(path.join(root,'docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'))),admission.sourcePlanFileSha256)
    assert(!Object.hasOwn(plan.sourceCommitments,record.staging_source_admission_ref.path),'UE_UPGRADE_CANDIDATE_ADMISSION_SELF_REFERENCE_REFUSED')
  }
  for (const [source, expected] of Object.entries(plan.sourceCommitments) as [string, string][]) {
    if (source.startsWith('python:')) continue
    assert.equal(
      hash(fs.readFileSync(path.join(root, source))),
      expected,
      `UE_UPGRADE_SOURCE_DRIFT:${source}`,
    )
    const original = execFileSync('git', ['show', `${applicationSourceSha}:${source}`], {
      cwd: root,
      maxBuffer: 32 * 1024 * 1024,
    })
    assert.equal(hash(original), expected, `UE_UPGRADE_APPLICATION_SOURCE_NOT_EQUIVALENT:${source}`)
  }
  const report = JSON.parse(
    fs.readFileSync(path.join(exported, 'export-qualification.json'), 'utf8'),
  )
  assert.equal(report.applicationSourceSha, operatorSourceSha)
  assert.equal(report.sourcePlanDigest, sourcePlanDigest)
  assert.equal(report.restoredDump, 'PASS')
  assert.equal(report.repeat, 'NOOP')
  assert.equal(report.restoredRepeat, 'NOOP')
  assert.equal(report.privilegeStatus, 'PASS_PUBLIC_AND_AUTH_NATIVE_PRIVILEGES')
  assert.deepEqual(report.privilegeMismatches, [])
  assert.equal(
    hash(fs.readFileSync(path.join(exported, 'schema.sql'))),
    report.files['schema.sql'].sha256,
  )
  const expected = JSON.parse(fs.readFileSync(path.join(exported, 'expected-catalog.json'), 'utf8'))
  assert.equal(catalogDigest(expected), report.catalogDigest)
  const queries: string[] = []
  await inspectCatalog({
    query: async (sql: string) =>
      sql.includes('server_version_num')
        ? { rows: [{ version: '160012' }] }
        : (queries.push(sql), { rows: [] }),
  } as unknown as pg.Client)
  queries.push(FORWARD_EVENT_CATALOG_QUERY, RETAINED_AUDIT_CATALOG_QUERY)
  assert(queries.every((sql) => /^\s*SELECT\s/i.test(sql)))
  assert(!fs.existsSync(out),'UE_UPGRADE_NEW_PACKAGE_REQUIRED')
  const bindingPath=arg('--baseline-binding'),binding=JSON.parse(fs.readFileSync(bindingPath,'utf8'))
  assert.equal(binding.classification,'PREPARED_REVIEWED_SOURCE_INPUT_ONLY_NOT_EXECUTION_WITNESS')
  const baseline=loadObservedForwardBaseline(binding.manifest.path,binding.manifest.sha256,binding.layout)
  const dump=fs.readFileSync(path.join(exported,'schema.sql'),'utf8')
  const bundle=await createManagedForwardCallerBundle(baseline,{catalogue:expected,dump,applicationSourceSha,sourcePlanDigest})
  bundle.catalogSourceSha=operatorSourceSha
  fs.mkdirSync(out, { recursive: true,mode:0o700 })
  for (const file of ['schema.sql', 'expected-catalog.json', 'export-qualification.json'])
    fs.copyFileSync(path.join(exported, file), path.join(out, file))
  fs.writeFileSync(path.join(out, 'catalog-queries.json'), JSON.stringify(queries))
  const write=(name:string,bytes:Buffer|string)=>{const file=path.join(out,name);fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600});return{path:file,sha256:hash(bytes)}}
  const planRef=write('source-plan.json',fs.readFileSync(path.join(root,'docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json')))
  const bundleRef=write('source-forward-bundle.json',JSON.stringify(bundle,null,2)+'\n')
  const dumpRef={path:path.join(out,'schema.sql'),sha256:hash(dump)}
  await prepareCanonicalManagedForwardSource(plan,{baselineManifest:binding.manifest,baselineLayout:binding.layout,currentDump:dumpRef,forwardBundle:bundleRef})
  const baselineFolder=path.join(out,'baseline');fs.mkdirSync(baselineFolder,{mode:0o700})
  const layoutBytes=fs.readFileSync(binding.layout.path);assert.equal(hash(layoutBytes),binding.layout.sha256)
  const layout=JSON.parse(layoutBytes.toString());const sourceBaselineFolder=path.dirname(binding.layout.path)
  const baselineNames=[...new Set(['manifest.json','layout.json',...Object.values(layout.files) as string[]])].sort()
  for(const name of baselineNames){assert(/^[a-z][a-z.-]*$/.test(name)&&name!=='.'&&name!=='..');const file=path.join(sourceBaselineFolder,name);assert(fs.lstatSync(file).isFile());fs.copyFileSync(file,path.join(baselineFolder,name));fs.chmodSync(path.join(baselineFolder,name),0o600)}
  const containerRoot='/app/ue-forward-upgrade',containerAssets=containerRoot+'/assets'
  const runtimeRef=(name:string)=>({path:containerAssets+'/'+name,sha256:hash(fs.readFileSync(path.join(out,name)))})
  const inputs={baselineManifest:runtimeRef('baseline/manifest.json'),baselineLayout:runtimeRef('baseline/layout.json'),currentDump:runtimeRef('schema.sql'),forwardBundle:runtimeRef('source-forward-bundle.json')}
  const sourceFolder=path.join(path.dirname(out),'source');assert(!fs.existsSync(sourceFolder));fs.mkdirSync(sourceFolder,{mode:0o700})
  const copied=[]
  for(const [name,digest] of Object.entries(plan.sourceCommitments) as [string,string][]){
    if(name.startsWith('python:'))continue
    operatorSourceRelativePath(name)
    let ancestor=root;for(const part of name.split('/')){ancestor=path.join(ancestor,part);assert(!fs.lstatSync(ancestor).isSymbolicLink(),'UE_UPGRADE_SOURCE_SYMLINK_REFUSED')}
    const bytes=fs.readFileSync(path.join(root,name));assert.equal(hash(bytes),digest)
    const file=path.join(sourceFolder,name);fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600});copied.push({path:name,sha256:digest})
  }
  const logicalPlan=path.join(sourceFolder,'docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json');fs.mkdirSync(path.dirname(logicalPlan),{recursive:true,mode:0o700});fs.writeFileSync(logicalPlan,fs.readFileSync(planRef.path),{flag:'wx',mode:0o600})
  // The commitment checker reads the exact source bytes above. Preserve each
  // bundled module's own logical source origin; never blank import.meta.url.
  const assemblyRuntimeBaseImage=operatorAssemblyRuntimeBaseImage(execFileSync('git',['show',applicationSourceSha+':Dockerfile'],{cwd:root,encoding:'utf8',maxBuffer:1024*1024}))
  assertSpace()
  const buildBinding={assemblyRuntimeBaseImage,schema:qualificationOnly?'UE_STAGING_FORWARD_OPERATOR_QUALIFICATION_BINDING/1':'UE_STAGING_FORWARD_OPERATOR_BUILD_BINDING/1',qualificationOnly,changeId:'CHG-2026-0114',applicationSourceSha,applicationTreeSha:git(['rev-parse',applicationSourceSha+'^{tree}']),sourcePlanFileSha256:planRef.sha256,sourcePlanDigest,applicationImageRef:qualificationOnly?null:admission.applicationImageRef,predecessorApplicationSourceSha:baseline.manifest.applicationSourceSha,operatorSourceSha,operatorTreeSha:git(['rev-parse','HEAD^{tree}']),operatorCiRunId:qualificationOnly?null:String(observations!.operator.ci.id),sourceAdmissionSha256:admissionBytes?hash(admissionBytes):null,changeRecordSha256:recordBytes?hash(recordBytes):null,exportQualificationSourceSha:report.applicationSourceSha}
  const origins=new Map<string,string>()
  const operatorDefines={UE_FORWARD_APPLICATION_ADMISSION:qualificationOnly?'undefined':JSON.stringify(buildBinding),UE_FORWARD_OPERATOR_QUALIFICATION:qualificationOnly?JSON.stringify(buildBinding):'undefined'}
  // esbuild records each object-valued define as a virtual metafile input; only these exact names are not files.
  const defineVirtualInputs=new Set(Object.keys(operatorDefines).map(name=>'<define:'+name+'>'))
  const compiled=await build({metafile:true,entryPoints:[path.join(root,'tooling/scripts/ue-v2-staging-forward-upgrade.cts')],bundle:true,platform:'node',format:'cjs',target:'node22',external:['pg-native','libpg-query','drizzle-kit/api'],tsconfig:path.join(root,'apps/union-eyes/tsconfig.json'),outfile:path.join(path.dirname(out),'main.cjs'),define:operatorDefines,plugins:[{name:'reviewed-source-module-origins',setup(builder){builder.onLoad({filter:/\.[cm]?[jt]sx?$/},async args=>{
    const relative=path.relative(root,args.path);if(relative.startsWith('..')||path.isAbsolute(relative)||relative.split(path.sep).includes('node_modules'))return undefined
    assert(fs.lstatSync(args.path).isFile());const logical=path.join(containerRoot,'source',relative);origins.set(relative,logical)
    const loader=args.path.endsWith('.tsx')?'tsx':args.path.endsWith('.jsx')?'jsx':/\.[cm]?ts$/.test(args.path)?'ts':'js'
    const transformed=await transform(fs.readFileSync(args.path,'utf8'),{loader,format:'esm',target:'node22',define:{'import.meta.url':JSON.stringify(operatorSourceOrigin(containerRoot,relative)),'__dirname':JSON.stringify(path.dirname(logical)),'__filename':JSON.stringify(logical)}})
    return{contents:transformed.code,loader:'js',resolveDir:path.dirname(args.path)}
  })}}]})
  // The schema constructor's lazy build-only API must be absent from this
  // closed runtime after tree shaking. Never waive a missing runtime import.
  assert(!Object.values(compiled.metafile!.outputs).some(output=>output.imports.some(input=>input.path==='drizzle-kit/api')),'UE_UPGRADE_BUILD_ONLY_SCHEMA_API_REACHABLE_IN_RUNTIME')
  const exactBundledInputs=[]
  for(const name of Object.keys(compiled.metafile!.inputs).sort()){
    if(defineVirtualInputs.has(name))continue
    const absolute=path.resolve(root,name),relative=path.relative(root,absolute)
    if(relative.startsWith('..')||path.isAbsolute(relative)||relative.split(path.sep).includes('node_modules'))continue
    operatorSourceRelativePath(relative);assert(fs.lstatSync(absolute).isFile()&&!fs.lstatSync(absolute).isSymbolicLink())
    const bytes=fs.readFileSync(absolute),admitted=execFileSync('git',['show',applicationSourceSha+':'+relative],{cwd:root,maxBuffer:32*1024*1024})
    assert.equal(hash(bytes),hash(admitted),'UE_UPGRADE_BUNDLED_MODULE_NOT_EXACT_ADMITTED_SOURCE:'+relative)
    const file=path.join(sourceFolder,relative)
    if(!fs.existsSync(file)){fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600})}
    assert.equal(hash(fs.readFileSync(file)),hash(bytes));exactBundledInputs.push({path:relative,sha256:hash(bytes)})
  }
  const sourceManifest=write('committed-source-files.json',JSON.stringify({version:'UE_EXACT_OPERATOR_SOURCE_FILES/1',sourcePlanDigest,files:copied,exactAdmittedBundledInputs:exactBundledInputs,moduleOrigins:Object.fromEntries([...origins].sort())},null,2)+'\n')
  if(!qualificationOnly){write('source-admission.json',admissionBytes!);write('change-record.json',recordBytes!);write('release-manifest.json',observations!.releaseManifestBytes)}
  write('operator-build-binding.json',JSON.stringify(buildBinding,null,2)+'\n')
  const names=[...(qualificationOnly?[]:['source-admission.json','change-record.json','release-manifest.json']),'operator-build-binding.json','catalog-queries.json','expected-catalog.json','export-qualification.json','schema.sql','source-plan.json','source-forward-bundle.json','committed-source-files.json',...baselineNames.map(name=>'baseline/'+name)].sort()
  assert.deepEqual(names,qualificationOnly?FORWARD_OPERATOR_QUALIFICATION_ASSETS:FORWARD_OPERATOR_REQUIRED_ASSETS,'UE_UPGRADE_CLOSED_ASSET_INVENTORY_REQUIRED')
  const files=Object.fromEntries(names.map(name=>[name,hash(fs.readFileSync(path.join(out,name)))]))
  fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify({version:2,qualificationOnly,applicationSourceSha,operatorSourceSha,sourcePlanDigest,sourceAdmissionSha256:buildBinding.sourceAdmissionSha256,changeRecordSha256:buildBinding.changeRecordSha256,sourceBindingsVerifiedAgainstApplication:true,queryProgramGenerationOnly:true,normalSourceBound:true,currentPlan:{path:containerAssets+'/source-plan.json',sha256:planRef.sha256},managedSourceInputs:inputs,committedSourceFiles:{path:containerAssets+'/committed-source-files.json',sha256:sourceManifest.sha256},requiredFiles:names,files},null,2)+'\n',{flag:'wx',mode:0o600})
  emit(
    JSON.stringify({
      applicationSourceSha,
      operatorSourceSha,
      sourcePlanDigest,
      queries: queries.length,
      nativeExportQualified:true,qualificationOnly,admitted:!qualificationOnly,applicationTreeSha:buildBinding.applicationTreeSha,applicationImageRef:buildBinding.applicationImageRef,sourceAdmissionSha256:buildBinding.sourceAdmissionSha256,stagingAcceptance:false,productionDeployment:false,
    }),
  )
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'UE_UPGRADE_ASSET_PREPARATION_FAILED')
  process.exitCode = 1
})
