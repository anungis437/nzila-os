/** A source-owned PG16 compiler publishes this preimage before an independent target is admitted.
 * No observation from the admission target is accepted as expected schema or authority. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { assertHistoricalProtocolSource, compileHistoricalProtocolSource } from './ue-historical-protocol-source-v1.mjs'
const sha=value=>createHash('sha256').update(value).digest('hex')
const programmes=new WeakSet(),preimages=new WeakSet()
const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])])):value
export const historicalPreimageDigest=value=>sha(JSON.stringify({value:stable(value)}))
const digest=historicalPreimageDigest
/** Dependency bytes are enumerated from source, never from a database relation census. */
export function historicalConstructionInputs(repoRoot) {
  const names=execFileSync('git',['ls-files','--cached','--others','--exclude-standard','-z','--','apps/union-eyes/backend','tooling/scripts','tooling/sql/union-eyes-qa-baseline.sql'],{cwd:repoRoot,maxBuffer:64*1024*1024}).toString().split('\0').filter(Boolean)
  const selected=[...new Set(names)].filter(name=>name.startsWith('apps/union-eyes/backend/')
    || name==='tooling/scripts/ue-runtime-up.mjs'||name==='tooling/scripts/run-union-eyes-drizzle-bootstrap.mjs'
    || name==='tooling/sql/union-eyes-qa-baseline.sql'
    || (name.startsWith('tooling/scripts/lib/')&&name.endsWith('.mjs')&&(name.includes('/union-eyes-')||name.includes('/ue-historical-')||name.includes('/ue-disposable-')))).sort()
  assert.ok(selected.some(name=>name.endsWith('/manage.py'))&&selected.includes('tooling/sql/union-eyes-qa-baseline.sql'))
  return Object.fromEntries(selected.map(name=>{assert.ok(!path.isAbsolute(name)&&!name.split('/').includes('..'));const file=path.join(repoRoot,name);assert.ok(fs.lstatSync(file).isFile(),'Construction source input must be a regular file');return[name,sha(fs.readFileSync(file))]}))
}
export const HISTORICAL_PREIMAGE_VERSION='UE_INDEPENDENT_HISTORICAL_PROTOCOL_PREIMAGE/1'

export const HISTORICAL_NAMESPACES=Object.freeze(['public','user_management','audit_security','drizzle'])
const namespaceNames="n.nspname IN ('public','user_management')"
const namespaceNameExpansion="n.nspname IN ('public','user_management','audit_security','drizzle')"
const namespaceOid=name=>`${name} IN ('public'::regnamespace,to_regnamespace('user_management'))`
const namespaceOidExpansion=name=>`${name} IN ('public'::regnamespace,to_regnamespace('user_management'),to_regnamespace('audit_security'),to_regnamespace('drizzle'))`
const namespaceRules={
  schema:{scope:'ALL_USER_SCHEMAS'},extension:{scope:'ALL_EXTENSIONS'},
  relation:{scope:'FOUR_NAMESPACES',token:namespaceNames,replacement:namespaceNameExpansion,count:1},
  column:{scope:'FOUR_NAMESPACES',token:namespaceNames,replacement:namespaceNameExpansion,count:1},
  column_default:{scope:'FOUR_NAMESPACES',token:namespaceNames,replacement:namespaceNameExpansion,count:1},
  constraint:{scope:'FOUR_NAMESPACES',token:namespaceOid('connamespace'),replacement:namespaceOidExpansion('connamespace'),count:1},
  index:{scope:'FOUR_NAMESPACES',token:namespaceNames,replacement:namespaceNameExpansion,count:1},
  policy:{scope:'FOUR_NAMESPACES',token:"schemaname IN ('public','user_management')",replacement:"schemaname IN ('public','user_management','audit_security','drizzle')",count:1},
  enum:{scope:'FOUR_NAMESPACES',token:namespaceNames,replacement:namespaceNameExpansion,count:1},
  type:{scope:'FOUR_NAMESPACES',token:namespaceNames,replacement:namespaceNameExpansion,count:1},
  sequence:{scope:'FOUR_NAMESPACES',token:namespaceNames,replacement:namespaceNameExpansion,count:1},
  operator:{scope:'FOUR_NAMESPACES',token:namespaceNames,replacement:namespaceNameExpansion,count:1},
  function:{scope:'FOUR_NAMESPACES',token:namespaceNames,replacement:namespaceNameExpansion,count:1},
  aggregate:{scope:'FOUR_NAMESPACES',token:namespaceNames,replacement:namespaceNameExpansion,count:1},
  trigger:{scope:'FOUR_NAMESPACES',token:namespaceOid('relnamespace'),replacement:namespaceOidExpansion('relnamespace'),count:1},
  role:{scope:'SHIPPED_ROLE_CONTEXT_PLUS_COMPLETE_HISTORICAL_ROLES'},role_membership:{scope:'SHIPPED_ROLE_CONTEXT_PLUS_COMPLETE_HISTORICAL_ROLE_EDGES'},
  default_acl:{scope:'ALL_OWNERS_ALL_NAMESPACES_AND_DATABASE',token:"defaclrole='ue_v2_owner'::regrole",replacement:'TRUE',count:1},
  operator_class:{scope:'FOUR_NAMESPACES',token:namespaceNames,replacement:namespaceNameExpansion,count:1},
  operator_family:{scope:'FOUR_NAMESPACES',token:namespaceNames,replacement:namespaceNameExpansion,count:1},
  cast:{scope:'FOUR_NAMESPACES',token:namespaceOid('typnamespace'),replacement:namespaceOidExpansion('typnamespace'),count:2},
  access_method:{scope:'SHIPPED_EXTENSION_ACCESS_METHODS'},
  collation:{scope:'FOUR_NAMESPACES',token:namespaceNames,replacement:namespaceNameExpansion,count:1},
  range:{scope:'FOUR_NAMESPACES',token:namespaceNames,replacement:namespaceNameExpansion,count:1},
}
const namespaceColumns=new Set(['nspname','schemaname','connamespace','relnamespace','typnamespace'])
const sqlLiteral=node=>{
  if(node?.A_Const?.sval)return node.A_Const.sval.sval
  if(node?.TypeCast)return sqlLiteral(node.TypeCast.arg)
  const call=node?.FuncCall
  if(call?.funcname?.map(value=>value.String.sval).join('.')==='to_regnamespace'&&call.args?.length===1)return sqlLiteral(call.args[0])
  return undefined
}
function namespacePredicates(node) {
  const found=[]
  const walk=(value,inPredicate=false)=>{
    if(!value||typeof value!=='object')return
    // Namespace references in SELECT projections are metadata, not row filters.
    // Nested SELECTs and JOIN predicates retain their own filtering context.
    if(value.SelectStmt){for(const [name,child]of Object.entries(value.SelectStmt))walk(child,name==='whereClause');return}
    if(value.JoinExpr){for(const [name,child]of Object.entries(value.JoinExpr))walk(child,name==='quals');return}
    const expression=value.A_Expr,field=expression?.lexpr?.ColumnRef?.fields?.at(-1)?.String?.sval
    // A namespace-to-OID column join is not a restricting namespace predicate.
    if(inPredicate&&expression&&namespaceColumns.has(field)&&!expression.rexpr?.ColumnRef)found.push({column:field,kind:expression.kind,
      operator:expression.name?.map(part=>part.String?.sval).join('.'),values:expression.rexpr?.List?.items?.map(sqlLiteral)??[sqlLiteral(expression.rexpr)]})
    for(const child of Object.values(value))walk(child,inPredicate)
  }
  walk(node);return found
}
/** Every shipped query kind and every namespace filter has a fixed declared rule.
 * Unknown kinds, filter forms/counts or a surviving narrowed predicate refuse publication. */
export async function compileHistoricalNamespaceProgramme(sourceQueries,parseSql) {
  assert.ok(Array.isArray(sourceQueries));const seen=new Set(),queries=[],coverage=[]
  for(const source of sourceQueries) {
    const parsed=await parseSql(source);assert.equal(parsed.ok,true);assert.equal(parsed.statements.length,1)
    const kind=parsed.statements[0].SelectStmt?.targetList?.[0]?.ResTarget?.val?.A_Const?.sval?.sval
    assert.ok(Object.hasOwn(namespaceRules,kind),'Unreviewed shipped catalog query kind: '+kind)
    assert.ok(!seen.has(kind),'Duplicate shipped catalog query kind: '+kind);seen.add(kind)
    const rule=namespaceRules[kind],count=rule.token?source.split(rule.token).length-1:0
    if(rule.token)assert.equal(count,rule.count,'Unreviewed historical namespace filter form/count: '+kind)
    const sql=rule.token?source.split(rule.token).join(rule.replacement):source
    const after=await parseSql(sql);assert.equal(after.ok,true)
    const predicates=namespacePredicates(after.statements[0])
    if(rule.scope==='FOUR_NAMESPACES') {
      assert.equal(predicates.length,rule.count,'Unexpected historical namespace predicate: '+kind+' '+JSON.stringify(predicates))
      for(const predicate of predicates) {
        assert.equal(predicate.kind,'AEXPR_IN','Historical namespace filter is not exact IN: '+kind)
        assert.deepEqual([...predicate.values].sort(),[...HISTORICAL_NAMESPACES].sort(),'Historical namespace coverage differs: '+kind)
      }
    } else if(kind==='schema') {
      assert.deepEqual(predicates.map(row=>({column:row.column,operator:row.operator,values:row.values})),[
        {column:'nspname',operator:'!~',values:['^pg_']},{column:'nspname',operator:'<>',values:['information_schema']},
      ],'Shipped global schema ACL query changed')
    } else assert.deepEqual(predicates,[],'Unexpected global query namespace predicate: '+kind)
    if(kind==='default_acl')assert.match(sql,/WHERE TRUE\s*$/,'Historical defaults must include all owners, all namespaces and database-level defaults')
    queries.push(sql);coverage.push({kind,scope:rule.scope,replacements:count,namespacePredicates:predicates,
      coveredNamespaces:rule.scope==='FOUR_NAMESPACES'||kind==='schema'||kind==='default_acl'?[...HISTORICAL_NAMESPACES]:null})
  }
  assert.deepEqual([...seen].sort(),Object.keys(namespaceRules).sort(),'Complete shipped catalog query kinds differ')
  return {queries,coverage}
}

export async function historicalProtocolCatalogProgramme(repoRoot) {
  const inspectorPath='apps/union-eyes/scripts/bootstrap-v2/installer.ts'
  assert.equal(sha(fs.readFileSync(path.join(repoRoot,inspectorPath))),'f2b4508ca553039fb43033b7628d7bfb37bd0cf053f14a84ec8f60349e0485a4','Versioned historical inspector source changed; review its complete query programme before publication')
  const {inspectCatalog}=await import(pathToFileURL(path.join(repoRoot,inspectorPath)))
  const {canonicalCatalogObject}=await import(pathToFileURL(path.join(repoRoot,'apps/union-eyes/scripts/bootstrap-v2/catalog-normalization.ts')))
  const queries=[]
  // The shipped inspector itself emits the complete source query inventory; this client has no database.
  await inspectCatalog({query:async sql=>sql.includes('server_version_num')?{rows:[{version:'160012'}]}:(queries.push(sql),{rows:[]})},{postgresMajor:16})
  const {parseSql}=await import(pathToFileURL(path.join(repoRoot,'apps/union-eyes/scripts/lib/sql-census/parse.ts')))
  const {queries:expanded,coverage:namespaceCoverage}=await compileHistoricalNamespaceProgramme(queries,parseSql)
  expanded.push(
    `SELECT 'historical_role_seed' AS kind,role_code AS id,jsonb_build_object('role_code',role_code,'role_name',role_name,'role_level',role_level,'permissions',permissions,'is_system_role',is_system_role,'is_active',is_active) AS definition FROM public.role_definitions WHERE is_system_role`,
    `SELECT 'historical_role' AS kind,rolname AS id,jsonb_build_object('superuser',rolsuper,'inherit',rolinherit,'createrole',rolcreaterole,'createdb',rolcreatedb,'login',rolcanlogin,'replication',rolreplication,'bypassrls',rolbypassrls,'config',rolconfig,'connection_limit',rolconnlimit,'valid_until',rolvaliduntil) AS definition FROM pg_roles WHERE rolname !~ '^pg_'`,
    `SELECT 'historical_role_edge' AS kind,p.rolname||':'||m.rolname||':'||g.rolname AS id,jsonb_build_object('parent',p.rolname,'member',m.rolname,'grantor',g.rolname,'admin',a.admin_option,'inherit',a.inherit_option,'set',a.set_option) AS definition FROM pg_auth_members a JOIN pg_roles p ON p.oid=a.roleid JOIN pg_roles m ON m.oid=a.member JOIN pg_roles g ON g.oid=a.grantor`,
    `SELECT 'event_trigger' AS kind,e.evtname AS id,jsonb_build_object('event',e.evtevent,'enabled',e.evtenabled,'tags',e.evttags,'owner',pg_get_userbyid(e.evtowner),'function',n.nspname||'.'||p.proname) AS definition FROM pg_event_trigger e JOIN pg_proc p ON p.oid=e.evtfoid JOIN pg_namespace n ON n.oid=p.pronamespace`,
    `SELECT 'database_privilege' AS kind,r.rolname AS id,jsonb_build_object('connect',has_database_privilege(r.oid,current_database(),'CONNECT'),'create',has_database_privilege(r.oid,current_database(),'CREATE'),'temp',has_database_privilege(r.oid,current_database(),'TEMP')) AS definition FROM pg_roles r WHERE r.rolname=ANY(ARRAY['union_eyes_runtime','union_eyes_system'])`,
  )
  const writing=new Set(['InsertStmt','UpdateStmt','DeleteStmt','MergeStmt','CreateStmt','AlterTableStmt','DropStmt','CallStmt','DoStmt','GrantStmt','VariableSetStmt','TransactionStmt'])
  const containsWrite=node=>node&&typeof node==='object'&&Object.entries(node).some(([key,value])=>writing.has(key)||containsWrite(value))
  for(const sql of expanded){const parsed=await parseSql(sql);assert.equal(parsed.ok,true);assert.equal(parsed.statements.length,1);assert.ok(parsed.statements[0].SelectStmt&&!containsWrite(parsed.statements[0]),'Historical catalog programme is read-only SELECT only')}
  const normalize=objects=>{
    assert.ok(Array.isArray(objects))
    const rows=objects.map(object=>{
      assert.ok(object&&typeof object.kind==='string'&&object.kind&&typeof object.id==='string'&&object.id&&Object.hasOwn(object,'definition'))
      return stable(canonicalCatalogObject(object))
    }).sort((a,b)=>(a.kind+'|'+a.id).localeCompare(b.kind+'|'+b.id))
    assert.equal(new Set(rows.map(row=>row.kind+'|'+row.id)).size,rows.length,'Complete historical catalogue has duplicate object identities')
    return rows
  }
  const programme={version:HISTORICAL_PREIMAGE_VERSION,postgresMajor:16,queries:Object.freeze(expanded),queryDigest:digest(expanded),namespaceCoverage:Object.freeze(namespaceCoverage),namespaceCoverageDigest:digest(namespaceCoverage),sourceQueries:Object.freeze(queries),constructionInputs:historicalConstructionInputs(repoRoot),inspector:{path:inspectorPath,sha256:sha(fs.readFileSync(path.join(repoRoot,inspectorPath)))},normalize}
  programmes.add(programme);return Object.freeze(programme)
}
export async function observeHistoricalProtocolCatalogue(client,programme) {
  assert.ok(programmes.has(programme),'Source-compiled complete query programme required')
  const objects=[]
  for(const sql of programme.queries)objects.push(...(await client.query(sql)).rows)
  return programme.normalize(objects)
}
/** The caller pins the root-reviewed source-publication bytes. A target cannot publish its own preimage. */
export function readHistoricalProtocolPreimage(bytes,expectedSha256,profile,programme) {
  assertHistoricalProtocolSource(profile);assert.ok(programmes.has(programme))
  assert.match(expectedSha256,/^[a-f0-9]{64}$/);assert.equal(sha(bytes),expectedSha256,'Independent source-preimage bytes differ')
  const artifact=JSON.parse(bytes)
  assert.equal(artifact.version,HISTORICAL_PREIMAGE_VERSION);assert.equal(artifact.postgresMajor,16)
  assert.equal(artifact.sourceDefinitionSha256,profile.definitionSha256);assert.equal(artifact.authorityOverlayDigest,profile.contract.digest)
  assert.equal(artifact.queryDigest,programme.queryDigest);assert.deepEqual(artifact.queries,programme.queries);assert.deepEqual(artifact.inspector,programme.inspector);assert.equal(artifact.namespaceCoverageDigest,programme.namespaceCoverageDigest);assert.deepEqual(artifact.namespaceCoverage,programme.namespaceCoverage);assert.deepEqual(artifact.constructionInputs,programme.constructionInputs,'Independent construction source inputs changed')
  assert.equal(artifact.sourceCompiler?.role,'INDEPENDENT_SOURCE_COMPILER');assert.equal(artifact.sourceCompiler?.fresh,true)
  assert.match(artifact.sourceCompiler?.containerId??'',/^[a-f0-9]{64}$/);assert.match(artifact.sourceCompiler?.runtimeId??'',/^hist-src-[a-z0-9-]{1,22}$/)
  assert.match(artifact.sourceCompiler?.image??'',/@sha256:[a-f0-9]{64}$/)
  assert.equal(artifact.sourcePrefix?.id,'platform0103-scoped0077')
  assert.equal(artifact.sourcePrefix?.platformRows,profile.sourcePrefix[0].entries.length)
  assert.equal(artifact.sourcePrefix?.scopedRows,profile.sourcePrefix[1].entries.length)
  assert.equal(artifact.sourcePrefix?.ledgerRows,profile.sourcePrefix.reduce((count,row)=>count+row.entries.length,0))
  assert.match(artifact.sourcePrefix?.ledgerDigest??'',/^[a-f0-9]{64}$/)
  assert.equal(artifact.sourcePrefix?.roleProfileVerified,true);assert.equal(artifact.sourcePrefix?.currentCanonicalReceiptAbsent,true)
  assert.equal(artifact.admissionTargetObservationsUsed,false);assert.equal(artifact.applicationReady,false);assert.equal(artifact.originalCases,54)
  assert.deepEqual(artifact.outOfContext,profile.outOfContext)
  const objects=programme.normalize(artifact.objects)
  assert.equal(artifact.catalogueDigest,digest(objects),'Source-preimage complete catalogue digest differs')
  for(const kind of ['relation','column','constraint','index','policy','function','trigger','enum','type','historical_role','historical_role_seed'])assert.ok(objects.some(row=>row.kind===kind),'Source-preimage prerequisite kind is missing: '+kind)
  const bound=Object.freeze({artifact,objects,sha256:expectedSha256});preimages.add(bound);return bound
}
/** This only compares; it never learns expected values or writes to the validation target. */
export function compareHistoricalProtocolPreimage(bound,programme,actualObjects,validationContainerId) {
  assert.ok(preimages.has(bound)&&programmes.has(programme),'Root-pinned independent source preimage and source query programme required')
  assert.match(validationContainerId,/^[a-f0-9]{64}$/)
  assert.notEqual(validationContainerId,bound.artifact.sourceCompiler.containerId,'Source compiler cannot qualify itself as the independent validation target')
  const actual=programme.normalize(actualObjects)
  const expected=new Map(bound.objects.map(row=>[row.kind+'|'+row.id,row]))
  const observed=new Map(actual.map(row=>[row.kind+'|'+row.id,row]))
  const differences=[]
  for(const key of [...new Set([...expected.keys(),...observed.keys()])].sort())if(digest(expected.get(key))!==digest(observed.get(key)))differences.push({identity:key,expected:expected.get(key)??null,actual:observed.get(key)??null})
  return {ok:differences.length===0,differences,sourcePreimageSha256:bound.sha256,completeExpectedObjects:bound.objects.length,completeObservedObjects:actual.length,applicationReady:false,originalCases:54,originalCohortQualification:'NOT_EXECUTED'}
}

/** One independent real-target check before a protocol clone may run original cases.
 * No source preimage is published here, and the target is never modified. */
export async function verifyHistoricalProtocolContext(client,{repoRoot,preimageBytes,preimageSha256,validationContainerId}) {
  const profile=await compileHistoricalProtocolSource(repoRoot),programme=await historicalProtocolCatalogProgramme(repoRoot)
  const expected=readHistoricalProtocolPreimage(preimageBytes,preimageSha256,profile,programme)
  const {assertExactHistoricalQualificationPrefix}=await import(pathToFileURL(path.join(repoRoot,'tooling/scripts/lib/ue-historical-qualification.mjs')))
  const {admissionQueries,historicalProtocolQueries,assessHistoricalProtocolAdmission}=await import('./ue-historical-protocol-admission-v1.mjs')
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  try {
    await client.query('SET LOCAL search_path=pg_catalog,public')
    const prefix=await assertExactHistoricalQualificationPrefix(client,{repoRoot})
    assert.equal(prefix.ledgerDigest,expected.artifact.sourcePrefix.ledgerDigest,'Independent exact prefix ledger differs')
    const snapshots={}
    for(const query of [...admissionQueries,...historicalProtocolQueries])snapshots[query.name]=(await client.query(query.sql)).rows
    const authority=assessHistoricalProtocolAdmission(profile,snapshots,'ACTUAL_INDEPENDENT_HISTORICAL_PROTOCOL_VALIDATION_TARGET')
    assert.equal(authority.ok,true,'Independent historical source authority envelope differs: '+authority.violations.join('; '))
    const compared=compareHistoricalProtocolPreimage(expected,programme,await observeHistoricalProtocolCatalogue(client,programme),validationContainerId)
    assert.equal(compared.ok,true,'Independent complete historical protocol schema/object/policy preimage differs: '+compared.differences.map(row=>row.identity).join('; '))
    return {version:HISTORICAL_PREIMAGE_VERSION,historicalProtocolContextQualified:true,
      sourcePreimageSha256:expected.sha256,sourceCompilerContainerId:expected.artifact.sourceCompiler.containerId,
      validationContainerId,sourceDefinitionSha256:profile.definitionSha256,authorityOverlayDigest:profile.contract.digest,
      exactPrefix:prefix,completeExpectedObjects:compared.completeExpectedObjects,completeObservedObjects:compared.completeObservedObjects,
      originalCases:54,originalCohortQualification:'NOT_EXECUTED',applicationReady:false,
      outOfContext:Object.fromEntries(profile.outOfContext.map(name=>[name,'NOT_PROVEN']))}
  }finally{await client.query('ROLLBACK')}
}
