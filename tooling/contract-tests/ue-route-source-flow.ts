/** Closed source-flow recognition for existing UE boundaries. This is static evidence, never authentication. */
import {readFileSync} from 'node:fs'
import {relative,resolve,sep} from 'node:path'
import ts from 'typescript'
export type SourceReader=(relativePath:string)=>string
const UE='apps/union-eyes/'
const RUNTIME_TARGET_SOURCE='tooling/scripts/lib/ue-runtime-canonical-auth.mjs'
const METHODS=new Set(['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS'])
const ACTIONS=new Set(['list','open','read','assess','checkpoint','selected-receipt','cancel','observe-case'])
function parse(source:string){
 const file=ts.createSourceFile('source.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS)
 const errors=Reflect.get(file,'parseDiagnostics')
 return Array.isArray(errors)&&errors.length===0?file:null
}
function tokens(source:string){
 const scanner=ts.createScanner(ts.ScriptTarget.Latest,true,ts.LanguageVariant.Standard,source),out:string[]=[]
 for(let kind=scanner.scan();kind!==ts.SyntaxKind.EndOfFileToken;kind=scanner.scan()){
  if(kind===ts.SyntaxKind.SemicolonToken)continue
  out.push(kind===ts.SyntaxKind.StringLiteral?JSON.stringify(scanner.getTokenValue()):scanner.getTokenText())
 }
 return out.join('\0')
}
const same=(node:ts.Node,text:string)=>tokens(node.getText())===tokens(text)
function nodes(root:ts.Node){const out:ts.Node[]=[];const visit=(node:ts.Node)=>{out.push(node);ts.forEachChild(node,visit)};visit(root);return out}
function fn(file:ts.SourceFile,name:string){const found=file.statements.filter(ts.isFunctionDeclaration).filter(n=>n.name?.text===name&&n.body);return found.length===1?found[0]:undefined}
function variable(root:ts.Node,name:string){return nodes(root).filter(ts.isVariableDeclaration).find(n=>ts.isIdentifier(n.name)&&n.name.text===name)}
/** A lexical census excludes nested function bodies, whose unused guards cannot authorize the caller. */
function lexical(root:ts.Node){const out:ts.Node[]=[];const visit=(n:ts.Node)=>{out.push(n);if(n!==root&&(ts.isArrowFunction(n)||ts.isFunctionExpression(n)||ts.isFunctionDeclaration(n)))return;ts.forEachChild(n,visit)};visit(root);return out}
function uniqueVariable(root:ts.Node,name:string){const found=lexical(root).filter(ts.isVariableDeclaration).filter(n=>ts.isIdentifier(n.name)&&n.name.text===name);return found.length===1?found[0]:undefined}
function directVariable(body:ts.Block,name:string){const found=body.statements.filter(ts.isVariableStatement).flatMap(n=>[...n.declarationList.declarations]).filter(n=>ts.isIdentifier(n.name)&&n.name.text===name);return found.length===1?found[0]:undefined}
function requestExecution(body:ts.Block){
 const returns=body.statements.filter(ts.isReturnStatement);if(returns.length!==1||!returns[0].expression||!ts.isArrowFunction(returns[0].expression)||!ts.isBlock(returns[0].expression.body))return undefined
 const returned=returns[0].expression.body,decl=uniqueVariable(returned,'executeRequest'),init=decl?.initializer
 if(!init||!ts.isArrowFunction(init)||!ts.isBlock(init.body))return undefined
 const dispatched=lexical(returned).filter(ts.isReturnStatement)
 if(!dispatched.some(n=>same(n,'return await executeRequest()'))||!dispatched.some(n=>same(n,'return await withCanonicalApiContext(executeRequest)')))return undefined
 return init.body
}
function imported(file:ts.SourceFile,module:string,name:string){
 return file.statements.filter(ts.isImportDeclaration).some(n=>ts.isStringLiteral(n.moduleSpecifier)&&n.moduleSpecifier.text===module&&n.importClause?.namedBindings&&ts.isNamedImports(n.importClause.namedBindings)&&n.importClause.namedBindings.elements.some(e=>!e.isTypeOnly&&e.name.text===name&&(!e.propertyName||e.propertyName.text===name)))
}
function shadows(root:ts.Node,name:string){return nodes(root).some(n=>(ts.isVariableDeclaration(n)||ts.isParameter(n)||ts.isBindingElement(n)||ts.isFunctionDeclaration(n)||ts.isClassDeclaration(n))&&n.name&&ts.isIdentifier(n.name)&&n.name.text===name)}
function calls(root:ts.Node,name:string){return nodes(root).filter(ts.isCallExpression).filter(n=>ts.isIdentifier(n.expression)&&n.expression.text===name)}
function field(root:ts.Expression,name:string){
 if(!ts.isObjectLiteralExpression(root))return undefined
 return root.properties.filter(ts.isPropertyAssignment).find(p=>(ts.isIdentifier(p.name)||ts.isStringLiteral(p.name))&&p.name.text===name)?.initializer
}
function value(expression:ts.Expression){return ts.isStringLiteral(expression)?expression.text:undefined}
function returnedCall(statement:ts.Statement,name:string){return ts.isReturnStatement(statement)&&statement.expression&&ts.isCallExpression(statement.expression)&&ts.isIdentifier(statement.expression.expression)&&statement.expression.expression.text===name?statement.expression:undefined}
function reader(root:string,read?:SourceReader):SourceReader{return read??(name=>{const file=resolve(root,name);if(file!==resolve(root,RUNTIME_TARGET_SOURCE)&&!file.startsWith(resolve(root,'apps/union-eyes')+sep))throw Error('UE_SOURCE_SCOPE_REQUIRED');return readFileSync(file,'utf8')})}
function routePath(root:string,file:string){return relative(root,file).split(sep).join('/')}
function safely(check:()=>boolean){try{return check()}catch{return false}}
function hasThrow(node:ts.Node){return nodes(node).some(ts.isThrowStatement)}
function authFoundation(read:SourceReader){
 const framework=parse(read(UE+'lib/api/framework.ts')),api=parse(read(UE+'lib/api/with-api.ts'))
 if(!framework||!api)return false
 const reexport=framework.statements.filter(ts.isExportDeclaration).some(n=>n.moduleSpecifier&&ts.isStringLiteral(n.moduleSpecifier)&&n.moduleSpecifier.text==='./with-api'&&n.exportClause&&ts.isNamedExports(n.exportClause)&&n.exportClause.elements.some(e=>e.name.text==='withApi'&&!e.propertyName))
 const body=fn(api,'withApi')?.body;if(!reexport||!body||!imported(api,'@/lib/api-auth-guard','getCurrentUser')||shadows(api,'getCurrentUser'))return false
 const execution=requestExecution(body);if(!execution)return false
 const auth=directVariable(body,'requireAuth')?.initializer,org=directVariable(body,'requireOrg')?.initializer
 if(!auth||!org||!same(auth,'options.auth?.required !== false && !options.auth?.cron && !machineAuthenticator')||!same(org,'options.requireOrg ?? requireAuth'))return false
  const dispatch=directVariable(execution,'runHandler');if(!dispatch)return false
 const authBlock=execution.statements.filter(ts.isIfStatement).find(n=>same(n.expression,'requireAuth || (!requireCron && !machineAuthenticator)'))
 const authentication=authBlock&&ts.isBlock(authBlock.thenStatement)?authBlock.thenStatement.statements.filter(ts.isIfStatement).find(n=>same(n.expression,'requireAuth && !user')):undefined
 const organization=execution.statements.filter(ts.isIfStatement).find(n=>same(n.expression,'requireOrg && user && !resolvedOrganizationId'))
 const roleBlock=execution.statements.filter(ts.isIfStatement).find(n=>same(n.expression,'user && minRoleLevel !== null'))
 const role=roleBlock&&ts.isBlock(roleBlock.thenStatement)?roleBlock.thenStatement.statements.filter(ts.isIfStatement).find(n=>same(n.expression,'userLevel < minRoleLevel')):undefined,roleLevel=directVariable(body,'minRoleLevel')?.initializer
 return !!authentication&&!!organization&&!!role&&[authentication,organization,role].every(n=>n.end<dispatch.pos)&&!!roleLevel&&same(roleLevel,"options.auth?.minRole ? (ROLE_HIERARCHY[options.auth.minRole] ?? 0) : null")&&!!role&&nodes(role.thenStatement).some(ts.isReturnStatement)&&lexical(execution).some(n=>ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text==='getCurrentUser')&&!!authentication&&!!organization&&nodes(authentication.thenStatement).some(ts.isReturnStatement)&&nodes(organization.thenStatement).some(ts.isReturnStatement)
}
function rlsFoundation(read:SourceReader){
 if(!authFoundation(read))return false
 const api=parse(read(UE+'lib/api/with-api.ts')),scope=parse(read(UE+'lib/db/with-rls-context.ts')),database=parse(read(UE+'db/db.ts'))
 if(!api||!scope||!database)return false
 const body=fn(api,'withApi')?.body;if(!body)return false
 const execution=requestExecution(body);if(!execution)return false
 const handler=directVariable(execution,'runHandler')?.initializer,result=directVariable(execution,'result')?.initializer
 if(!handler||!result||!same(handler,'async () => handler(ctx)'))return false
 const dispatched=nodes(result).filter(ts.isArrowFunction).filter(n=>ts.isBlock(n.body));if(dispatched.length!==1||!ts.isBlock(dispatched[0].body))return false
 const outer=dispatched[0].body.statements.filter(ts.isIfStatement).find(n=>same(n.expression,'(options.rlsOrgContext || (currentStateContextEnabled() && requireAuth && requireOrg)) && resolvedOrganizationId'))
 if(!outer)return false
 const inactive=ts.isBlock(outer.thenStatement)?outer.thenStatement.statements.filter(ts.isIfStatement).find(n=>same(n.expression,'!getActiveTenantDb()')):undefined
 const guarded=inactive&&ts.isBlock(inactive.thenStatement)?inactive.thenStatement.statements.filter(ts.isIfStatement).find(n=>same(n.expression,'options.rlsOrgContext !== false')):undefined
 if(!guarded||!nodes(guarded.thenStatement).filter(ts.isReturnStatement).some(n=>n.expression&&same(n.expression,'withRLSContext({ organizationId: resolvedOrganizationId }, runHandler)')))return false
 if(!nodes(guarded.thenStatement).some(n=>ts.isStringLiteral(n)&&n.text==='@/lib/db/with-rls-context'))return false
 const scoped=fn(scope,'withRLSContext')?.body
 if(!scoped||!calls(scoped,'withCanonicalTenantScope').some(n=>same(n,'withCanonicalTenantScope(tx,binding,operation)'))||!calls(scoped,'authenticatedOrgBindingSql').some(n=>same(n,'authenticatedOrgBindingSql(binding)')))return false
 if(!nodes(scoped).some(n=>ts.isTaggedTemplateExpression(n)&&n.template.getText().includes('SET LOCAL ROLE union_eyes_runtime')))return false
 const db=uniqueVariable(database,'db')?.initializer;if(!db)return false
 if(!ts.isNewExpression(db)||!same(db.expression,'Proxy')||!db.arguments||db.arguments.length!==2||!ts.isObjectLiteralExpression(db.arguments[1]))return false
 const getters=db.arguments[1].properties.filter(ts.isMethodDeclaration).filter(n=>same(n.name,'get'));if(getters.length!==1||!getters[0].body)return false
 const get=getters[0].body,active=directVariable(get,'activeTenantDb')?.initializer
 const branch=get.statements.filter(ts.isIfStatement).find(n=>same(n.expression,'activeTenantDb'))
 return !!active&&same(active,'getActiveTenantDb()')&&!!branch&&nodes(branch.thenStatement).filter(ts.isReturnStatement).some(n=>n.expression&&nodes(n.expression).some(x=>ts.isIdentifier(x)&&x.text==='activeTenantDb'))
}
/** Only a thin route delegating every exported HTTP method to the genuine closed factory qualifies. */
export function hasInstitutionExitBoundary(root:string,file:string,content:string,readSource?:SourceReader){return safely(()=>{
 if(!routePath(root,file).startsWith(UE+'app/api/'))return false
 const route=parse(content),read=reader(root,readSource),boundary=parse(read(UE+'lib/institution-exit/http.ts'))
 if(!route||!boundary||!imported(route,'@/lib/institution-exit/http','institutionExitRoute')||shadows(route,'institutionExitRoute')||!rlsFoundation(read))return false
 if(route.statements.some(n=>!ts.isImportDeclaration(n)&&!ts.isVariableStatement(n)))return false
 let handlers=0
 for(const s of route.statements.filter(ts.isVariableStatement))for(const d of s.declarationList.declarations){
  if(!ts.isIdentifier(d.name)||!d.initializer)return false
  if(METHODS.has(d.name.text)){
   if(!s.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword)||!ts.isCallExpression(d.initializer)||!ts.isIdentifier(d.initializer.expression)||d.initializer.expression.text!=='institutionExitRoute'||d.initializer.arguments.length!==1||!ACTIONS.has(value(d.initializer.arguments[0])??''))return false
   handlers++
  }else if(!['dynamic','runtime','maxDuration','revalidate','preferredRegion','fetchCache','dynamicParams'].includes(d.name.text)||!(ts.isStringLiteral(d.initializer)||ts.isNumericLiteral(d.initializer)||d.initializer.kind===ts.SyntaxKind.TrueKeyword||d.initializer.kind===ts.SyntaxKind.FalseKeyword))return false
 }
 if(!handlers||!imported(boundary,'@/lib/api/framework','withApi')||!imported(boundary,'@/lib/db/with-rls-context','withRLSContext'))return false
 const factory=fn(boundary,'institutionExitRoute')?.body,handler=fn(boundary,'institutionExitHandler')?.body
 if(!factory||factory.statements.length!==1||!handler)return false
 const call=returnedCall(factory.statements[0],'withApi');if(!call||call.arguments.length!==2)return false
 const options=call.arguments[0],auth=field(options,'auth'),required=auth&&field(auth,'required')
 if(!required||required.kind!==ts.SyntaxKind.TrueKeyword||!same(options,'{auth:{required:true},bodyLimitBytes:16384}'))return false
 if(!same(call.arguments[1],'(ctx) => institutionExitHandler(action,ctx)'))return false
 const main=handler.statements[0];if(handler.statements.length!==1||!ts.isTryStatement(main))return false
 const guard=main.tryBlock.statements.findIndex(n=>ts.isIfStatement(n)&&same(n.expression,'!ctx.userId || !ctx.organizationId')&&hasThrow(n.thenStatement))
 const scopeCall=calls(main.tryBlock,'withRLSContext');if(guard<0||scopeCall.length!==1||scopeCall[0].pos<=main.tryBlock.statements[guard].end)return false
 if(!same(scopeCall[0].arguments[0],'{organizationId:actor.organizationId,userId:actor.userId}'))return false
 const actor=variable(main.tryBlock,'actor')?.initializer;if(!actor||!same(actor,'{userId:ctx.userId,organizationId:ctx.organizationId}'))return false
 const callback=scopeCall[0].arguments[1];if(!callback||!ts.isArrowFunction(callback))return false
 const serviceCalls=nodes(handler).filter(ts.isCallExpression).filter(n=>ts.isIdentifier(n.expression)&&n.expression.text.endsWith('In'))
 const commands=['openInstitutionExitIn','listInstitutionExitsIn','readInstitutionExitIn','assessInstitutionExitIn','checkpointInstitutionExitIn','recordSelectedCaseReceiptIn','cancelInstitutionExitIn','observeInstitutionExitCaseIn']
 return serviceCalls.length===8&&commands.every(name=>imported(boundary,'./service',name)&&serviceCalls.some(n=>ts.isIdentifier(n.expression)&&n.expression.text===name))&&serviceCalls.every(n=>n.pos>=callback.pos&&n.end<=callback.end)
})}
/** This does not accept a schema-free consumed body: the validated JSON result must be ignored. */
export function hasUnusedBoundedTenantExitBody(root:string,file:string,content:string,readSource?:SourceReader){return safely(()=>{
 if(!routePath(root,file).startsWith(UE+'app/api/'))return false
 const route=parse(content),read=reader(root,readSource),http=parse(read(UE+'lib/tenant-exit/http.ts')),bounded=parse(read(UE+'lib/api/bounded-json.ts'))
 if(!route||!http||!bounded||!imported(route,'@/lib/tenant-exit/http','readTenantExitJson')||shadows(route,'readTenantExitJson')||!imported(http,'@/lib/api/bounded-json','readBoundedJson'))return false
 const reads=calls(route,'readTenantExitJson');if(reads.length!==1||!ts.isAwaitExpression(reads[0].parent)||!ts.isExpressionStatement(reads[0].parent.parent)||!same(reads[0],'readTenantExitJson(request)'))return false
 if(nodes(route).filter(ts.isIdentifier).filter(n=>n.text==='request').length!==2)return false
 if(nodes(route).some(n=>ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&ts.isIdentifier(n.expression.expression)&&n.expression.expression.text==='request'&&['json','text','formData','arrayBuffer'].includes(n.expression.name.text)))return false
 const body=fn(http,'readTenantExitJson')?.body;if(!body)return false
 const guards=body.statements.filter(ts.isIfStatement)
 if(!guards.some(n=>same(n.expression,"type !== 'application/json'")&&hasThrow(n.thenStatement))||!guards.some(n=>same(n.expression,"request.headers.get('sec-fetch-site') === 'cross-site' || (origin && origin !== expected)")&&hasThrow(n.thenStatement)))return false
 const end=body.statements.at(-1);if(!end||!returnedCall(end,'readBoundedJson')||!same(end,'return readBoundedJson(request,16384)'))return false
 const core=fn(bounded,'readBoundedJson')?.body
 return !!core&&nodes(core).filter(ts.isIfStatement).some(n=>same(n.expression,'bytes > maxBytes')&&hasThrow(n.thenStatement))&&nodes(core).filter(ts.isReturnStatement).some(n=>n.expression&&same(n.expression,'JSON.parse(text) as unknown'))
})}
/** Every direct DB call must be inside the authenticated, tenant-RLS withApi callback, with real proxy dispatch. */
export function hasWithApiTenantRls(root:string,file:string,content:string,readSource?:SourceReader){return safely(()=>{
 if(!routePath(root,file).startsWith(UE+'app/api/'))return false
 const route=parse(content),read=reader(root,readSource);if(!route||!imported(route,'@/lib/api/framework','withApi')||!imported(route,'@/db/db','db')||shadows(route,'db')||shadows(route,'withApi')||!rlsFoundation(read))return false
 const dbCalls:ts.CallExpression[]=[]
 for(const reference of nodes(route).filter(ts.isIdentifier).filter(n=>n.text==='db')){
  if(ts.isImportSpecifier(reference.parent)&&reference.parent.name===reference)continue
  let chain:ts.Node=reference
  if(!ts.isPropertyAccessExpression(chain.parent)||chain.parent.expression!==chain)return false
  while(ts.isPropertyAccessExpression(chain.parent)&&chain.parent.expression===chain)chain=chain.parent
  // Brackets, aliases, passing the client and detached methods are deliberately not recognized.
  if(!ts.isCallExpression(chain.parent)||chain.parent.expression!==chain)return false
  dbCalls.push(chain.parent)
 }
 if(!dbCalls.length)return false
 const scopes=calls(route,'withApi').filter(n=>{
  const declaration=n.parent
  if(!ts.isVariableDeclaration(declaration)||!ts.isIdentifier(declaration.name)||!METHODS.has(declaration.name.text)||!ts.isVariableDeclarationList(declaration.parent)||!ts.isVariableStatement(declaration.parent.parent)||!declaration.parent.parent.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword))return false
  const options=n.arguments[0],callback=n.arguments[1],rls=options&&field(options,'rlsOrgContext'),auth=options&&field(options,'auth')
  if(!rls||rls.kind!==ts.SyntaxKind.TrueKeyword||!auth||!callback||!ts.isArrowFunction(callback))return false
  if(field(options,'requireOrg')?.kind===ts.SyntaxKind.FalseKeyword||field(auth,'required')?.kind===ts.SyntaxKind.FalseKeyword||field(auth,'machine')||field(auth,'cron'))return false
  const role=field(auth,'minRole');return !!role&&value(role)==='admin'
 })
 return scopes.length===1&&dbCalls.every(n=>n.pos>=scopes[0].arguments[1].pos&&n.end<=scopes[0].arguments[1].end)
})}
/** A Playwright-only owned-fixture observer is not production application DB access. No route path qualifies. */
export function isOwnedRuntimeReadOnlyProbe(root:string,file:string,content:string,readSource?:SourceReader){return safely(()=>{
 const path=routePath(root,file);if(!/^apps\/union-eyes\/e2e\/runtime\/[a-z0-9-]+\.spec\.ts$/.test(path))return false
 const source=parse(content),read=reader(root,readSource),auth=parse(read(UE+'scripts/runtime/fixture-auth.ts'))
 if(!source||!auth||!imported(source,'@playwright/test','test')||!imported(source,'../../scripts/runtime/fixture-auth','ownedRuntimeOperatorUrl')||shadows(source,'ownedRuntimeOperatorUrl'))return false
 const namespace=parse(read(RUNTIME_TARGET_SOURCE));if(!namespace||!imported(auth,'../../../../'+RUNTIME_TARGET_SOURCE,'isOwnedRuntimeDatabasePath')||shadows(auth,'isOwnedRuntimeDatabasePath'))return false
 const legacy=uniqueVariable(namespace,'LEGACY_RUNTIME_DATABASE'),canonical=uniqueVariable(namespace,'CANONICAL_RUNTIME_DATABASE'),allowed=fn(namespace,'isOwnedRuntimeDatabasePath')
 const directExport=(declaration:ts.VariableDeclaration)=>ts.isVariableDeclarationList(declaration.parent)&&ts.isVariableStatement(declaration.parent.parent)&&declaration.parent.parent.parent===namespace&&declaration.parent.parent.modifiers?.some(n=>n.kind===ts.SyntaxKind.ExportKeyword)
 if(!legacy||!canonical||!directExport(legacy)||!directExport(canonical)||!allowed?.modifiers?.some(n=>n.kind===ts.SyntaxKind.ExportKeyword)||allowed.modifiers.some(n=>n.kind===ts.SyntaxKind.DefaultKeyword))return false
 if(namespace.statements.filter(ts.isExportDeclaration).some(n=>n.exportClause&&ts.isNamedExports(n.exportClause)&&n.exportClause.elements.some(e=>['LEGACY_RUNTIME_DATABASE','CANONICAL_RUNTIME_DATABASE','isOwnedRuntimeDatabasePath'].includes(e.name.text))))return false
 if(!legacy?.initializer||!canonical?.initializer||!same(legacy.initializer,"'ue_runtime'")||!same(canonical.initializer,"'ue_v2_clean_runtime'")||!ts.isVariableDeclarationList(legacy.parent)||!ts.isVariableDeclarationList(canonical.parent)||(legacy.parent.flags&ts.NodeFlags.Const)===0||(canonical.parent.flags&ts.NodeFlags.Const)===0)return false
 if(!allowed?.body||allowed.parameters.length!==1||!same(allowed.parameters[0].name,'pathname')||allowed.body.statements.length!==1||!same(allowed.body.statements[0],"return pathname==='/' + LEGACY_RUNTIME_DATABASE || pathname==='/' + CANONICAL_RUNTIME_DATABASE"))return false
 // The reviewed exported declaration must remain the actual imported value, not an assignable decoy.
 for(const ref of nodes(namespace).filter(ts.isIdentifier).filter(n=>n.text==='isOwnedRuntimeDatabasePath')){
  if(ref===allowed.name)continue
  const p=ref.parent
  if((ts.isPropertyAccessExpression(p)||ts.isPropertyAssignment(p))&&p.name===ref)continue
  if(ts.isCallExpression(p)&&p.expression===ref&&p.arguments.length===1)continue
  return false
 }
 const operator=fn(auth,'ownedRuntimeOperatorUrl')?.body;if(!operator)return false
 const guards=operator.statements.filter(ts.isIfStatement)
 const requirements=["!value || process.env.QA_TEST_ENV !== 'true' || process.env.UE_CANONICAL_BOOTSTRAP_V2 !== '1'","url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || url.username !== 'uev2admin' || !isOwnedRuntimeDatabasePath(url.pathname) || !url.port","!readRuntimeFixtureAuth(value)"]
 if(!requirements.every(text=>guards.some(n=>same(n.expression,text)&&hasThrow(n.thenStatement)))||operator.statements.filter(ts.isReturnStatement).length!==1||!operator.statements.some(n=>same(n,'return value')))return false
 const fingerprintBody=fn(auth,'fingerprint')?.body
 if(!fingerprintBody||!fingerprintBody.statements.filter(ts.isIfStatement).some(n=>same(n.expression,"url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || !isOwnedRuntimeDatabasePath(url.pathname)")&&hasThrow(n.thenStatement))||!fingerprintBody.statements.filter(ts.isReturnStatement).some(n=>n.expression&&same(n.expression,"createHash('sha256').update(`${url.hostname}:${url.port}${url.pathname}`).digest('hex')")))return false
 const operatorValue=variable(operator,'value')?.initializer,privateReader=fn(auth,'readRuntimeFixtureAuth')?.body
 if(!operatorValue||!same(operatorValue,'process.env.UE_RUNTIME_OPERATOR_DATABASE_URL')||!privateReader)return false
 const privateGuards=privateReader.statements.filter(ts.isIfStatement)
 if(!privateGuards.some(n=>same(n.expression,'(statSync(file).mode & 0o077) !== 0')&&hasThrow(n.thenStatement))||!privateGuards.some(n=>same(n.expression,"doc?.contractVersion !== '1' || doc.databaseFingerprint !== fingerprint(databaseUrl) || !doc.users || typeof doc.users !== 'object' || Array.isArray(doc.users)")&&hasThrow(n.thenStatement)))return false
 if(source.statements.filter(ts.isImportDeclaration).some(n=>ts.isStringLiteral(n.moduleSpecifier)&&['postgres','@neondatabase/serverless'].includes(n.moduleSpecifier.text)))return false
 const pgImports=source.statements.filter(ts.isImportDeclaration).filter(n=>ts.isStringLiteral(n.moduleSpecifier)&&n.moduleSpecifier.text==='pg')
 const pg=pgImports[0];if(pgImports.length!==1||pg.importClause?.name?.text!=='pg'||pg.importClause.namedBindings)return false
 if(nodes(source).some(n=>ts.isCallExpression(n)&&n.arguments.some(a=>ts.isStringLiteral(a)&&['pg','postgres','@neondatabase/serverless'].includes(a.text))&&(n.expression.kind===ts.SyntaxKind.ImportKeyword||(ts.isIdentifier(n.expression)&&n.expression.text==='require'))))return false
 const own=variable(source,'ownState')?.initializer
 const ownOperator=own&&variable(own,'operator')?.initializer
 const genuineOwn=!!own&&!!ownOperator&&same(ownOperator,'ownedRuntimeOperatorUrl()')&&calls(own,'ownedRuntimeOperatorUrl').length===1&&nodes(own).filter(ts.isReturnStatement).some(n=>n.expression&&ts.isObjectLiteralExpression(n.expression)&&n.expression.properties.some(p=>ts.isShorthandPropertyAssignment(p)&&p.name.text==='operator'))
 const connection=(n:ts.Expression):boolean=>{
  if(same(n,'ownedRuntimeOperatorUrl()'))return true
  if(!ts.isPropertyAccessExpression(n)||n.name.text!=='operator'||!genuineOwn)return false
  if(same(n.expression,'ownState()'))return true
  if(ts.isIdentifier(n.expression)){const init=variable(source,n.expression.text)?.initializer;return !!init&&same(init,'ownState()')}
  return false
 }
 const clients=nodes(source).filter(ts.isNewExpression).filter(n=>same(n.expression,'pg.Client'))
 if(!clients.length||!clients.every(n=>n.arguments?.length===1&&!!field(n.arguments[0],'connectionString')&&connection(field(n.arguments[0],'connectionString')!)))return false
 const queries=closedClientQueries(source,clients);if(!queries)return false
 let begins=0
 for(const q of queries){const arg=q.arguments[0];if(!arg)return false;const text=ts.isStringLiteral(arg)||ts.isNoSubstitutionTemplateLiteral(arg)?arg.text:ts.isTemplateExpression(arg)&&closedTableTemplate(arg)?arg.head.text:null;if(text===null)return false;const chunks=ts.isTemplateExpression(arg)?[arg.head.text,...arg.templateSpans.map(span=>span.literal.text)]:[text];if(chunks.some(chunk=>chunk.includes(';')))return false;const start=text.trim().toUpperCase();if(start==='BEGIN READ ONLY')begins++;else if(start!=='ROLLBACK'&&!/^SELECT\b/.test(start))return false}
 return begins>=clients.length&&queries.some(q=>same(q.arguments[0],"'ROLLBACK'"))
})}

/** The only recognized raw-client surface is a directly bound owned pg.Client. */
function closedClientQueries(source:ts.SourceFile,clients:ts.NewExpression[]){
 const names=new Set<string>(),queries:ts.CallExpression[]=[]
 for(const client of clients){
  const parent=client.parent
  if(ts.isVariableDeclaration(parent)&&parent.initializer===client&&ts.isIdentifier(parent.name))names.add(parent.name.text)
  else if(ts.isBinaryExpression(parent)&&parent.right===client&&parent.operatorToken.kind===ts.SyntaxKind.EqualsToken&&ts.isIdentifier(parent.left))names.add(parent.left.text)
  else return null
 }
 for(const ref of nodes(source).filter(ts.isIdentifier)){
  const p=ref.parent
  if(ref.text==='pg'){
   if(ts.isImportClause(p)&&p.name===ref)continue
   if(ts.isQualifiedName(p)&&p.left===ref&&p.right.text==='Client')continue
   if(ts.isPropertyAccessExpression(p)&&p.expression===ref&&p.name.text==='Client'&&ts.isNewExpression(p.parent)&&clients.includes(p.parent))continue
   return null
  }
  if(!names.has(ref.text))continue
  if(ts.isVariableDeclaration(p)&&p.name===ref){
   if(p.initializer&&ts.isNewExpression(p.initializer)&&clients.includes(p.initializer))continue
   if(!p.initializer&&p.type&&same(p.type,'pg.Client'))continue
   return null
  }
  if(ts.isBinaryExpression(p)&&p.left===ref&&p.operatorToken.kind===ts.SyntaxKind.EqualsToken&&ts.isNewExpression(p.right)&&clients.includes(p.right))continue
  // Existing teardown tests only the client reference's truthiness; it neither copies nor exposes it.
  if(ts.isBinaryExpression(p)&&p.left===ref&&same(p,'db && baseline')&&ts.isIfStatement(p.parent)&&p.parent.expression===p)continue
  if(!ts.isPropertyAccessExpression(p)||p.expression!==ref||!['query','connect','end'].includes(p.name.text)||!ts.isCallExpression(p.parent)||p.parent.expression!==p)return null
  const call=p.parent
  if(p.name.text==='query'){if(call.arguments.length<1||call.arguments.length>2)return null;queries.push(call)}
  else if(call.arguments.length!==0)return null
 }
 return queries.length?queries:null
}
function ancestor(node:ts.Node,match:(n:ts.Node)=>boolean){for(let n=node.parent;n;n=n.parent)if(match(n))return n;return undefined}
function literalTables(node:ts.Expression){
 const array=ts.isAsExpression(node)&&same(node.type,'const')?node.expression:node
 if(!ts.isArrayLiteralExpression(array)||!array.elements.length)return undefined
 const names=array.elements.map(n=>ts.isStringLiteral(n)?n.text:'')
 return names.every(n=>/^[a-z][a-z0-9_]*$/.test(n))&&new Set(names).size===names.length?names:undefined
}
/** Recognize only the actual observer's closed table-identifier interpolation, never SQL text input. */
function closedTableTemplate(template:ts.TemplateExpression){
 if(template.templateSpans.length!==1||!same(template.templateSpans[0].expression,'table')||!template.head.text.endsWith('public.')||!/^ t\b/.test(template.templateSpans[0].literal.text))return false
 const loop=ancestor(template,n=>ts.isForOfStatement(n))
 if(loop&&ts.isForOfStatement(loop)&&ts.isVariableDeclarationList(loop.initializer)){
  const declaration=loop.initializer.declarations[0],binding=declaration?.name,first=binding&&ts.isArrayBindingPattern(binding)?binding.elements[0]:undefined
  const array=ts.isAsExpression(loop.expression)&&same(loop.expression.type,'const')?loop.expression.expression:undefined
  if(!binding||!ts.isArrayBindingPattern(binding)||!first||!ts.isBindingElement(first)||!ts.isIdentifier(first.name)||first.name.text!=='table'||!array||!ts.isArrayLiteralExpression(array))return false
  if(!array.elements.length||!array.elements.every(row=>ts.isArrayLiteralExpression(row)&&row.elements.length>0&&ts.isStringLiteral(row.elements[0])&&/^[a-z][a-z0-9_]*$/.test(row.elements[0].text)))return false
  // No reassignment, capture or escaping use of the identifier is accepted in this lexical loop.
  return nodes(loop.statement).filter(ts.isIdentifier).filter(n=>n.text==='table').every(n=>ts.isTemplateSpan(n.parent)||ts.isArrayLiteralExpression(n.parent))
 }
 const arrow=ancestor(template,n=>ts.isArrowFunction(n));if(!arrow||!ts.isArrowFunction(arrow)||!ts.isVariableDeclaration(arrow.parent)||!ts.isIdentifier(arrow.parent.name))return false
 const declaration=arrow.parent,name=declaration.name.text,parameter=arrow.parameters.find(n=>ts.isIdentifier(n.name)&&n.name.text==='table')
 if(!['rows','audited'].includes(name)||!parameter?.type||!same(parameter.type,'(typeof tables)[number]'))return false
 if(!nodes(arrow).filter(ts.isIdentifier).filter(n=>n.text==='table').every(n=>n.parent===parameter||ts.isTemplateSpan(n.parent)||ts.isArrayLiteralExpression(n.parent)||ts.isShorthandPropertyAssignment(n.parent)))return false
 const block=ancestor(declaration,n=>ts.isBlock(n));if(!block||!ts.isBlock(block))return false
 const tables=directVariable(block,'tables')?.initializer,names=tables&&literalTables(tables);if(!names)return false
 // The typed identifier set must be const and must never escape or be mutated.
 const list=directVariable(block,'tables');if(!list||!ts.isVariableDeclarationList(list.parent)||(list.parent.flags&ts.NodeFlags.Const)===0)return false
 for(const ref of nodes(block).filter(ts.isIdentifier).filter(n=>n.text==='tables')){
  const p=ref.parent
  if(p===list||ts.isTypeQueryNode(p))continue
  if(ts.isForOfStatement(p)&&p.expression===ref&&same(p.initializer,'const table'))continue
  if(ts.isPropertyAccessExpression(p)&&p.expression===ref&&p.name.text==='map'&&ts.isCallExpression(p.parent)&&same(p.parent,'tables.map(rows)'))continue
  return false
 }
 for(const ref of nodes(block).filter(ts.isIdentifier).filter(n=>n.text===name)){
  const p=ref.parent
  if(p===declaration||(ts.isPropertyAccessExpression(p)&&p.name===ref))continue
  if(ts.isCallExpression(p)&&p.expression===ref){
   const argument=p.arguments[name==='rows'?0:1];if(!argument)return false
   if(ts.isStringLiteral(argument)&&names.includes(argument.text))continue
   if(name==='rows'&&same(argument,'table')){const current=ancestor(p,n=>ts.isForOfStatement(n));if(current&&ts.isForOfStatement(current)&&same(current.initializer,'const table')&&same(current.expression,'tables'))continue}
   if(name==='rows'&&same(argument,'row.table as (typeof tables)[number]')){
    const current=ancestor(p,n=>ts.isForOfStatement(n))
    if(current&&ts.isForOfStatement(current)&&same(current.initializer,'const row')&&same(current.expression,'baseline')&&closedBaseline(block,current))continue
   }
   return false
  }
  if(name==='rows'&&ts.isCallExpression(p)&&p.arguments.length===1&&p.arguments[0]===ref&&same(p,'tables.map(rows)'))continue
  return false
 }
 return true
}

/** The actual immutable readback baseline cannot acquire table names through later mutation or escape. */
function closedBaseline(block:ts.Block,loop:ts.ForOfStatement){
 const declaration=directVariable(block,'baseline');if(!declaration||declaration.initializer)return false
 const assignments=nodes(block).filter(ts.isBinaryExpression).filter(n=>same(n.left,'baseline')&&n.operatorToken.kind===ts.SyntaxKind.EqualsToken)
 if(assignments.length!==1||!same(assignments[0].right,'(await Promise.all(tables.map(rows))).flat()'))return false
 for(const ref of nodes(block).filter(ts.isIdentifier).filter(n=>n.text==='baseline')){
  const p=ref.parent
  if(p===declaration||(p===assignments[0]&&assignments[0].left===ref))continue
  if(p===loop&&loop.expression===ref)continue
  if(ts.isBinaryExpression(p)&&p.right===ref&&same(p,'db && baseline')&&ts.isIfStatement(p.parent)&&p.parent.expression===p)continue
  return false
 }
 for(const ref of nodes(loop).filter(ts.isIdentifier).filter(n=>n.text==='row')){
  const p=ref.parent
  if(ts.isVariableDeclaration(p)&&p.name===ref&&same(loop.initializer,'const row'))continue
  if(ts.isPropertyAccessExpression(p)&&p.expression===ref){
   if(p.name.text==='table'&&ts.isAsExpression(p.parent)&&p.parent.expression===p&&same(p.parent,'row.table as (typeof tables)[number]'))continue
   if(p.name.text==='id'&&ts.isBinaryExpression(p.parent)&&same(p.parent,'value.id === row.id'))continue
  }
  if(ts.isCallExpression(p)&&same(p,"expect(current,'pre-existing fixture authority preserved').toEqual(row)"))continue
  return false
 }
 return true
}
