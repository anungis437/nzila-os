/** Static active-selector-family contract and pure image controls. No CLI/Docker/native qualification is invoked. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {fileURLToPath} from 'node:url'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url),ts=require('typescript')
const {nativePostgres16Image}=require('../../../apps/union-eyes/scripts/bootstrap-v2/native-postgres-image.ts')
function source(name){const file=fileURLToPath(new URL('../'+name,import.meta.url)),text=fs.readFileSync(file,'utf8'),ast=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true),nodes=[];function visit(n){nodes.push(n);ts.forEachChild(n,visit)}visit(ast);return {file,text,ast,nodes}}
const exporter=source('export-ue-v2-staging-schema.cts'),managed=source('qualify-ue-managed-pg16-restore.cts')
const calls=(s,name)=>s.nodes.filter(n=>ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text===name)
test('active exporter and managed restore use the same native selector without forced platform or duplicated digest',()=>{
 for(const s of [exporter,managed]){
  assert.deepEqual(s.ast.parseDiagnostics,[])
  const imports=s.ast.statements.filter(ts.isImportDeclaration).filter(n=>n.moduleSpecifier.text==='../../apps/union-eyes/scripts/bootstrap-v2/native-postgres-image')
  assert.equal(imports.length,1,s.file);assert.ok(imports[0].importClause.namedBindings.elements.some(e=>e.name.text==='nativePostgres16Image'&&!e.propertyName))
  const image=s.nodes.find(n=>ts.isVariableDeclaration(n)&&n.name.getText(s.ast)==='image')
  assert.ok(ts.isCallExpression(image.initializer)&&image.initializer.expression.getText(s.ast)==='nativePostgres16Image'&&image.initializer.arguments.length===0)
  const runs=calls(s,'docker').filter(c=>ts.isArrayLiteralExpression(c.arguments[0])&&c.arguments[0].elements[0]?.text==='run');assert.equal(runs.length,1)
  const args=runs[0].arguments[0].elements;assert.ok(args.some(n=>ts.isIdentifier(n)&&n.text==='image'))
  assert.ok(!args.some(n=>ts.isStringLiteral(n)&&(n.text==='--platform'||n.text==='linux/amd64'||/sha256:/.test(n.text))))
 }
})
test('shared source owns architecture pins, native default and unsupported architecture refusal',()=>{
 assert.equal(nativePostgres16Image(),nativePostgres16Image(process.arch));assert.notEqual(nativePostgres16Image('arm64'),nativePostgres16Image('x64'))
 for(const arch of ['arm64','x64'])assert.match(nativePostgres16Image(arch),/^pgvector\/pgvector:[^@]+@sha256:[a-f0-9]{64}$/)
 assert.throws(()=>nativePostgres16Image('not-supported'),/UE_V2_NATIVE_POSTGRES_ARCHITECTURE_UNSUPPORTED/)
})
test('source retains committed exporter and qualified managed-restore obligations',()=>{
 const clean=exporter.nodes.find(n=>ts.isCallExpression(n)&&n.expression.getText(exporter.ast)==='assert.equal'&&n.arguments[2]?.text==='UE_V2_EXPORT_CLEAN_COMMITTED_SOURCE_REQUIRED');assert.ok(clean)
 assert.equal(clean.arguments[0].getText(exporter.ast),'dirty.trim()');assert.equal(clean.arguments[1].text,'')
 assert.ok(clean.pos<calls(exporter,'docker').find(c=>ts.isArrayLiteralExpression(c.arguments[0])&&c.arguments[0].elements[0]?.text==='run').pos)
 assert.equal(calls(exporter,'applyV2').length,3);assert.equal(calls(exporter,'qualifyNativePrivileges').length,2);assert.equal(calls(exporter,'sqlFromGuardedDump').length,2)
 for(const token of ['SOURCE_COMMITMENT_MISMATCH:','NATIVE_PRIVILEGE_QUALIFICATION_FAILED','RESTORE_PRIVILEGE_MISMATCH','RESTORED_RECEIPT_NOT_ACCEPTED',"assert.equal(repeated.result, 'NOOP')","stagingAcceptance: false","if (container) docker(['rm', '-f', '-v', container])"])assert.ok(exporter.text.includes(token),token)
 for(const token of ['EXPORTER_SOURCE_BINDING_MISMATCH','EXPORT_FILE_SET_MISMATCH','EXPORT_PLAN_BINDING_MISMATCH','EXPORT_CATALOG_BINDING_MISMATCH','EXPORT_DATABASE_IMAGE_MISMATCH','MANAGED_CANONICAL_PROJECTION_MISMATCH','MANAGED_ROLE_MEMBERSHIP_DRIFT','MANAGED_CATALOG_DEFINITION_DRIFT',"assert.equal(referenceReport.repeat, 'NOOP')","assert.equal(referenceReport.restoredRepeat, 'NOOP')","POSTGRES_USER=azuresu","packagedCatalogAdmissionPassed: true","stagingAcceptance: false"])assert.ok(managed.text.includes(token),token)
 assert.equal(calls(managed,'qualifyManagedPg16Catalog').length,1);assert.equal(calls(managed,'qualifyNativePrivileges').length,1);assert.equal(calls(managed,'assertManagedPg16PrivilegeProbe').length,1)
})

function sourcePlanChildHasAppConfig(text){
 const ast=ts.createSourceFile('export.cts',text,ts.ScriptTarget.Latest,true),nodes=[];function visit(n){nodes.push(n);ts.forEachChild(n,visit)}visit(ast)
 if(ast.parseDiagnostics.length)return false
 const checks=nodes.filter(n=>ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text==='execFileSync'&&n.arguments[0]?.text==='pnpm'&&ts.isArrayLiteralExpression(n.arguments[1])&&n.arguments[1].elements.some(e=>ts.isCallExpression(e)&&e.expression.getText(ast)==='path.join'&&e.arguments[0]?.getText(ast)==='base'&&e.arguments[1]?.text==='plan.ts'))
 if(checks.length!==1||!ts.isObjectLiteralExpression(checks[0].arguments[2]))return false
 const env=checks[0].arguments[2].properties.find(p=>ts.isPropertyAssignment(p)&&p.name.getText(ast)==='env')?.initializer
 if(!env||!ts.isObjectLiteralExpression(env))return false
 const inherited=env.properties[0],config=env.properties[1]
 return env.properties.length===2&&ts.isSpreadAssignment(inherited)&&inherited.expression.getText(ast)==='process.env'&&ts.isPropertyAssignment(config)&&config.name.getText(ast)==='TSX_TSCONFIG_PATH'&&ts.isCallExpression(config.initializer)&&config.initializer.expression.getText(ast)==='path.join'&&config.initializer.arguments[0]?.getText(ast)==='root'&&config.initializer.arguments[1]?.text==='apps/union-eyes/tsconfig.json'
}
test('root-cwd source-plan child explicitly uses the real application alias configuration',()=>{
 assert.ok(sourcePlanChildHasAppConfig(exporter.text))
 const exact="env: { ...process.env, TSX_TSCONFIG_PATH: path.join(root, 'apps/union-eyes/tsconfig.json') }"
 assert.ok(exporter.text.includes(exact))
 assert.equal(sourcePlanChildHasAppConfig(exporter.text.replace(exact,'env: process.env')),false)
 assert.equal(sourcePlanChildHasAppConfig(exporter.text.replace('apps/union-eyes/tsconfig.json','tsconfig.json')),false)
})
