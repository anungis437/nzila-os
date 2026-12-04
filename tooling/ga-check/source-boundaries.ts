/** Syntax-only GA source classification. It grants no runtime identity or persistence authority. */
import ts from 'typescript'
export type SourceReader=(path:string)=>string
const NATIVE='apps/union-eyes/db/__tests__/catalog-admission-native-check.ts'
const TRANSPORT='apps/union-eyes/db/__tests__/catalog-admission-transport.postgres.test.ts'
function parse(file:string,source:string){
 const sf=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,file.endsWith('.tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS)
 return (Reflect.get(sf,'parseDiagnostics') as readonly unknown[]).length?null:sf
}
function nodes(node:ts.Node){const out:ts.Node[]=[];const visit=(n:ts.Node)=>{out.push(n);ts.forEachChild(n,visit)};visit(node);return out}
function tokens(text:string){const scanner=ts.createScanner(ts.ScriptTarget.Latest,true,ts.LanguageVariant.Standard,text),out:string[]=[];for(let k=scanner.scan();k!==ts.SyntaxKind.EndOfFileToken;k=scanner.scan()){if(k!==ts.SyntaxKind.SemicolonToken)out.push(k===ts.SyntaxKind.StringLiteral?JSON.stringify(scanner.getTokenValue()):scanner.getTokenText())}return out.join('\0')}
const same=(n:ts.Node,text:string)=>tokens(n.getText())===tokens(text)
function imported(sf:ts.SourceFile,module:string,name:string){return sf.statements.filter(ts.isImportDeclaration).some(d=>ts.isStringLiteral(d.moduleSpecifier)&&d.moduleSpecifier.text===module&&d.importClause?.namedBindings&&ts.isNamedImports(d.importClause.namedBindings)&&d.importClause.namedBindings.elements.some(e=>!e.isTypeOnly&&!e.propertyName&&e.name.text===name))}
function noShadowedValueBinding(sf:ts.SourceFile,name:string){return !nodes(sf).filter(ts.isIdentifier).filter(n=>n.text===name).some(n=>{const p=n.parent;return (ts.isVariableDeclaration(p)||ts.isParameter(p)||ts.isBindingElement(p)||ts.isFunctionDeclaration(p)||ts.isClassDeclaration(p))&&p.name===n})}
function sourceFunction(sf:ts.SourceFile,name:string){const found=sf.statements.filter(ts.isFunctionDeclaration).filter(f=>f.name?.text===name&&f.body);return found.length===1?found[0]:null}
function enclosingNamedFunction(n:ts.Node){for(let p=n.parent;p;p=p.parent)if(ts.isFunctionDeclaration(p))return p.name?.text;return undefined}
function inside(n:ts.Node,container:ts.Node){for(let p:ts.Node|undefined=n;p;p=p.parent)if(p===container)return true;return false}
function schemaTable(sf:ts.SourceFile,name:string){return sf.statements.filter(ts.isImportDeclaration).some(d=>ts.isStringLiteral(d.moduleSpecifier)&&/(?:^|\/)db\/schema(?:\/|$)/.test(d.moduleSpecifier.text)&&d.importClause?.namedBindings&&ts.isNamedImports(d.importClause.namedBindings)&&d.importClause.namedBindings.elements.some(e=>!e.isTypeOnly&&e.name.text===name))}
/** A module constant containing schema names/column names and only direct lookup uses is metadata, never a mutable row store. */
function closedSchemaNameMap(sf:ts.SourceFile,d:ts.VariableDeclaration){
 if(!ts.isIdentifier(d.name)||!ts.isVariableDeclarationList(d.parent)||(d.parent.flags&ts.NodeFlags.Const)===0)return false
 const init=d.initializer;if(!init||!ts.isNewExpression(init)||!ts.isIdentifier(init.expression)||init.expression.text!=='Map'||!unshadowedGlobalConstructor(sf,'Map')||init.arguments?.length!==1)return false
 const entries=init.arguments[0];if(!ts.isArrayLiteralExpression(entries)||!entries.elements.length)return false
 for(const entry of entries.elements){
  if(!ts.isArrayLiteralExpression(entry)||entry.elements.length!==2)return false
  const [key,value]=entry.elements
  if(!ts.isCallExpression(key)||!ts.isIdentifier(key.expression)||key.expression.text!=='getTableName'||key.arguments.length!==1||!ts.isIdentifier(key.arguments[0])||!imported(sf,'drizzle-orm','getTableName')||!noShadowedValueBinding(sf,'getTableName')||!schemaTable(sf,key.arguments[0].text)||!noShadowedValueBinding(sf,key.arguments[0].text))return false
  if(!ts.isPropertyAccessExpression(value)||value.name.text!=='name'||!ts.isPropertyAccessExpression(value.expression)||!ts.isIdentifier(value.expression.expression)||value.expression.expression.text!==key.arguments[0].text)return false
 }
 for(const ref of nodes(sf).filter(ts.isIdentifier).filter(n=>n.text===d.name.getText())){
  if(ref===d.name)continue
  const p=ref.parent;if(ts.isPropertyAccessExpression(p)&&p.expression===ref&&p.name.text==='get'&&ts.isCallExpression(p.parent)&&p.parent.expression===p&&p.parent.arguments.length===1)continue
  return false
 }
 return true
}
function unshadowedGlobalConstructor(sf:ts.SourceFile,name:string){
 if(!noShadowedValueBinding(sf,name))return false
 for(const n of nodes(sf).filter(ts.isIdentifier).filter(n=>n.text===name)){
  const p=n.parent
  if((ts.isImportClause(p)&&p.name===n)||(ts.isImportSpecifier(p)&&p.name===n)||(ts.isNamespaceImport(p)&&p.name===n)||((ts.isModuleDeclaration(p)||ts.isEnumDeclaration(p)||ts.isFunctionExpression(p))&&p.name===n))return false
 }
 return true
}
/** Existing literal prompt metadata uses only its row/local values, real guardrail formatters, trim and Error. */
function closedLiteralTransform(sf:ts.SourceFile,callback:ts.ArrowFunction){
 if(callback.parameters.length!==1||!ts.isIdentifier(callback.parameters[0].name)||callback.parameters[0].initializer||callback.parameters[0].dotDotDotToken||callback.modifiers?.some(m=>m.kind===ts.SyntaxKind.AsyncKeyword))return false
 const parameter=callback.parameters[0].name.text,locals=new Set([parameter])
 for(const declaration of nodes(callback.body).filter(ts.isVariableDeclaration)){
  if(!ts.isIdentifier(declaration.name)||!ts.isVariableDeclarationList(declaration.parent)||(declaration.parent.flags&ts.NodeFlags.Const)===0||locals.has(declaration.name.text))return false
  locals.add(declaration.name.text)
 }
 for(const n of nodes(callback)){
  if(n.kind===ts.SyntaxKind.ThisKeyword||n.kind===ts.SyntaxKind.SuperKeyword)return false
  if(ts.isCallExpression(n)){
   if(ts.isIdentifier(n.expression)&&['stampGuardrail','hasGuardrail'].includes(n.expression.text)&&imported(sf,'./promptGuardrails',n.expression.text)&&noShadowedValueBinding(sf,n.expression.text)&&n.arguments.length===1)continue
   if(ts.isPropertyAccessExpression(n.expression)&&n.expression.name.text==='trim'&&n.arguments.length===0&&ts.isPropertyAccessExpression(n.expression.expression)&&ts.isIdentifier(n.expression.expression.expression)&&n.expression.expression.expression.text===parameter)continue
   return false
  }
  if(ts.isNewExpression(n)&&(!ts.isIdentifier(n.expression)||n.expression.text!=='Error'||!unshadowedGlobalConstructor(sf,'Error')))return false
  if(!ts.isIdentifier(n))continue
  const p=n.parent
  if((ts.isPropertyAccessExpression(p)||ts.isPropertyAssignment(p))&&p.name===n)continue
  if(locals.has(n.text))continue
  if(['stampGuardrail','hasGuardrail'].includes(n.text)&&ts.isCallExpression(p)&&p.expression===n&&imported(sf,'./promptGuardrails',n.text)&&noShadowedValueBinding(sf,n.text))continue
  if(n.text==='Error'&&ts.isNewExpression(p)&&p.expression===n&&unshadowedGlobalConstructor(sf,'Error'))continue
  return false
 }
 return true
}
/** Literal metadata and one closed transformation of a literal module constant are configuration inputs. */
function literalMetadata(sf:ts.SourceFile,n:ts.Node):boolean{
 if(ts.isStringLiteral(n)||ts.isNoSubstitutionTemplateLiteral(n)||ts.isNumericLiteral(n)||[ts.SyntaxKind.TrueKeyword,ts.SyntaxKind.FalseKeyword,ts.SyntaxKind.NullKeyword].includes(n.kind))return true
 if(ts.isArrayLiteralExpression(n))return n.elements.every(value=>literalMetadata(sf,value))
 if(ts.isObjectLiteralExpression(n))return n.properties.every(p=>ts.isPropertyAssignment(p)&&!ts.isComputedPropertyName(p.name)&&literalMetadata(sf,p.initializer))
 return ts.isNewExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text==='Set'&&unshadowedGlobalConstructor(sf,'Set')&&(!n.arguments?.length||(n.arguments.length===1&&literalMetadata(sf,n.arguments[0])))
}
function closedReadonlyMetadataMap(sf:ts.SourceFile,d:ts.VariableDeclaration){
 if(!ts.isIdentifier(d.name)||!ts.isVariableDeclarationList(d.parent)||(d.parent.flags&ts.NodeFlags.Const)===0||!d.type||!ts.isTypeReferenceNode(d.type)||!ts.isIdentifier(d.type.typeName)||d.type.typeName.text!=='ReadonlyMap')return false
 const init=d.initializer;if(!init||!ts.isNewExpression(init)||!ts.isIdentifier(init.expression)||init.expression.text!=='Map'||!unshadowedGlobalConstructor(sf,'Map')||init.arguments?.length!==1)return false
 const input=init.arguments[0]
 if(!literalMetadata(sf,input)){
  if(!ts.isCallExpression(input)||!ts.isPropertyAccessExpression(input.expression)||input.expression.name.text!=='map'||!ts.isIdentifier(input.expression.expression)||input.arguments.length!==1||!ts.isArrowFunction(input.arguments[0])||!closedLiteralTransform(sf,input.arguments[0]))return false
  const name=input.expression.expression.text
  const declarations=sf.statements.filter(ts.isVariableStatement).flatMap(s=>[...s.declarationList.declarations]).filter(v=>ts.isIdentifier(v.name)&&v.name.text===name)
  if(declarations.length!==1||!ts.isVariableDeclarationList(declarations[0].parent)||(declarations[0].parent.flags&ts.NodeFlags.Const)===0||!declarations[0].initializer||!ts.isArrayLiteralExpression(declarations[0].initializer)||!literalMetadata(sf,declarations[0].initializer))return false
  for(const ref of nodes(sf).filter(ts.isIdentifier).filter(n=>n.text===name))if(ref!==declarations[0].name&&ref!==input.expression.expression)return false
 }
 for(const ref of nodes(sf).filter(ts.isIdentifier).filter(n=>n.text===d.name.getText())){
  if(ref===d.name)continue
  const p=ref.parent;if(!ts.isPropertyAccessExpression(p)||p.expression!==ref)return false
  if(p.name.text==='size'){
   const use=p.parent
   if((ts.isBinaryExpression(use)&&use.left===p&&use.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&use.operatorToken.kind<=ts.SyntaxKind.LastAssignment)||ts.isDeleteExpression(use)||((ts.isPrefixUnaryExpression(use)||ts.isPostfixUnaryExpression(use))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(use.operator)))return false
   continue
  }
  const count=p.name.text==='get'||p.name.text==='has'?1:p.name.text==='values'?0:null
  if(count===null||!ts.isCallExpression(p.parent)||p.parent.expression!==p||p.parent.arguments.length!==count)return false
 }
 return true
}
export interface MapStoreFinding{line:number;snippet:string}
/** Preserve the existing Map rule and safe-name/comment conventions; replace indentation with actual lexical scope. */
export function moduleMapStoreFindings(file:string,source:string):MapStoreFinding[]{
 const sf=parse(file,source);if(!sf)return[{line:1,snippet:'Unparseable source; module Map scope cannot be established'}]
 const lines=source.split('\n'),out:MapStoreFinding[]=[]
 for(const d of nodes(sf).filter(ts.isVariableDeclaration)){
  const blockScoped=ts.isVariableDeclarationList(d.parent)&&(d.parent.flags&(ts.NodeFlags.Const|ts.NodeFlags.Let))!==0
  let local=false;for(let p=d.parent;p&&!ts.isSourceFile(p);p=p.parent){
   if(ts.isFunctionLike(p)||ts.isClassDeclaration(p)||ts.isClassExpression(p)||(blockScoped&&(ts.isBlock(p)||ts.isModuleBlock(p)||ts.isCaseBlock(p)||ts.isForStatement(p)||ts.isForOfStatement(p)||ts.isForInStatement(p)||ts.isCatchClause(p)))){local=true;break}
  }
  if(local)continue
  const hasMapType=d.type&&ts.isTypeReferenceNode(d.type)&&ts.isIdentifier(d.type.typeName)&&d.type.typeName.text==='Map'
  const hasMapInitializer=d.initializer&&ts.isNewExpression(d.initializer)&&ts.isIdentifier(d.initializer.expression)&&d.initializer.expression.text==='Map'
  if(!hasMapType&&!hasMapInitializer)continue
  const index=sf.getLineAndCharacterOfPosition(d.getStart(sf)).line,line=lines[index],previous=index?lines[index-1]:''
  const existingSafe=/(?:Route|Config|Schema|Type|Mime|Status|Header)/.test(line)||line.includes('as const')||line.includes('readonly')||/ga-check:exempt/i.test(line+previous)
  if(!existingSafe&&!closedSchemaNameMap(sf,d)&&!closedReadonlyMetadataMap(sf,d))out.push({line:index+1,snippet:line.trim().slice(0,80)})
 }
 return out
}
/** Only real top-level proof statements count. Comments, nested decoys and early-return markers never do. */
function directNativeProofAssertions(sf:ts.SourceFile,proof:ts.FunctionDeclaration){
 if(!proof.body||!noShadowedValueBinding(sf,'assert'))return false
 const imports=sf.statements.filter(ts.isImportDeclaration).filter(d=>ts.isStringLiteral(d.moduleSpecifier)&&d.moduleSpecifier.text==='node:assert/strict'&&d.importClause?.name?.text==='assert')
 if(imports.length!==1)return false
 for(const ref of nodes(sf).filter(ts.isIdentifier).filter(n=>n.text==='assert')){
  if(ts.isImportClause(ref.parent)&&ref.parent.name===ref)continue
  const p=ref.parent;if(!ts.isPropertyAccessExpression(p)||p.expression!==ref||!['ok','equal','deepEqual'].includes(p.name.text)||!ts.isCallExpression(p.parent)||p.parent.expression!==p)return false
 }
 const statements=proof.body.statements,last=statements[statements.length-1]
 const lexicalExits=nodes(proof.body).filter(n=>ts.isReturnStatement(n)||ts.isThrowStatement(n)).filter(n=>{
  for(let p=n.parent;p&&p!==proof.body;p=p.parent)if(ts.isFunctionLike(p))return false
  return true
 })
 if(lexicalExits.length!==1||lexicalExits[0]!==last||!ts.isReturnStatement(last))return false
 const required=["assert.ok(['127.0.0.1','localhost'].includes(url.hostname),'Owned local database required')","assert.equal(denied,true,'Unscoped login must remain unable to read business relations')"]
 return required.every(expected=>statements.filter(ts.isExpressionStatement).filter(n=>ts.isCallExpression(n.expression)&&same(n.expression,expected)).length===1)
}
/** These two native ports intentionally exercise the unscoped pool. Every db/tx receiver is closed below; no test-directory exemption exists. */
export function isClosedNativeCatalogDbPort(file:string,source:string,read:SourceReader):boolean{
 if(file!==NATIVE&&file!==TRANSPORT)return false
 const sf=parse(file,source);if(!sf||!imported(sf,'@nzila/db','db'))return false
 const refs=nodes(sf).filter(ts.isIdentifier).filter(n=>n.text==='db')
 if(file===TRANSPORT){
  if(!imported(sf,'./catalog-admission-native-check','proveNativeCatalogReadTransport')||!isClosedNativeCatalogDbPort(NATIVE,read(NATIVE),read))return false
  if(!nodes(sf).some(n=>ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text==='proveNativeCatalogReadTransport'&&n.arguments.length===0))return false
  let ends=0
  for(const ref of refs){
   if(ts.isImportSpecifier(ref.parent)&&ref.parent.name===ref)continue
   let node:ts.Node=ref;while(ts.isAsExpression(node.parent)||ts.isParenthesizedExpression(node.parent))node=node.parent
   const client=node.parent;if(!ts.isPropertyAccessExpression(client)||client.expression!==node||client.name.text!=='$client')return false
   const end=client.parent;if(!ts.isPropertyAccessExpression(end)||end.expression!==client||end.name.text!=='end')return false
   const call=end.parent;if(!ts.isCallExpression(call)||call.expression!==end||call.arguments.length!==1||!same(call.arguments[0],'{timeout:5}'))return false
   ends++
  }
  return ends===1
 }
 if(!imported(sf,'drizzle-orm','sql')||!noShadowedValueBinding(sf,'sql')||!imported(sf,'../../lib/operations/catalog-admission','evaluateCatalogAdmission')||!noShadowedValueBinding(sf,'evaluateCatalogAdmission'))return false
 const snapshot=sourceFunction(sf,'withNativeCatalogReadOnlySnapshot'),proof=sourceFunction(sf,'proveNativeCatalogReadTransport');if(!snapshot||!proof)return false
 // SQL construction is the real imported port, never an assignable, aliased or detached receiver.
 for(const ref of nodes(sf).filter(ts.isIdentifier).filter(n=>n.text==='sql'&&!((ts.isPropertyAccessExpression(n.parent)||ts.isPropertyAssignment(n.parent))&&n.parent.name===n))){
  if(ts.isImportSpecifier(ref.parent)&&ref.parent.name===ref)continue
  const p=ref.parent;if(!ts.isPropertyAccessExpression(p)||p.expression!==ref||p.name.text!=='raw'||!ts.isCallExpression(p.parent)||p.parent.expression!==p||p.parent.arguments.length!==1)return false
 }
 const literalReads=new Set(["SELECT session_user AS login,current_user AS role,has_schema_privilege(current_user,'public','USAGE') AS public_usage,current_setting('jit') AS jit",'SELECT id FROM public.claims LIMIT 0'])
 let transaction:ts.CallExpression|undefined,reads=0
 for(const ref of refs){
  if(ts.isImportSpecifier(ref.parent)&&ref.parent.name===ref)continue
  const access=ref.parent;if(!ts.isPropertyAccessExpression(access)||access.expression!==ref)return false
  const call=access.parent;if(!ts.isCallExpression(call)||call.expression!==access)return false
  if(access.name.text==='transaction'){
   if(transaction||enclosingNamedFunction(call)!=='withNativeCatalogReadOnlySnapshot'||call.arguments.length!==2||!same(call.arguments[1],"{accessMode:'read only',isolationLevel:'repeatable read'}"))return false
   transaction=call
  }else if(access.name.text==='execute'){
   const raw=call.arguments[0];if(enclosingNamedFunction(call)!=='proveNativeCatalogReadTransport'||call.arguments.length!==1||!raw||!ts.isCallExpression(raw)||!same(raw.expression,'sql.raw')||raw.arguments.length!==1||!ts.isStringLiteral(raw.arguments[0])||!literalReads.has(raw.arguments[0].text))return false
   reads++
  }else return false
 }
 if(!transaction||reads!==2)return false
 const callback=transaction.arguments[0];if(!ts.isArrowFunction(callback)||!ts.isBlock(callback.body)||callback.parameters.length!==1||!same(callback.parameters[0],'tx'))return false
 const executors=nodes(callback.body).filter(ts.isVariableDeclaration).filter(d=>ts.isIdentifier(d.name)&&d.name.text==='execute');if(executors.length!==1||!executors[0].initializer||!same(executors[0].initializer,'async statement=>Array.from(await tx.execute(sql.raw(statement))) as CatalogRow[]'))return false
 const setupControls=["sql.raw('SET LOCAL ROLE union_eyes_runtime')","sql.raw('SET LOCAL jit=off')"]
 const seenControls=new Set<string>()
 let txCalls=0
 for(const ref of nodes(callback).filter(ts.isIdentifier).filter(n=>n.text==='tx')){
  if(ref===callback.parameters[0].name)continue
  const access=ref.parent,call=access.parent
  if(!ts.isPropertyAccessExpression(access)||access.expression!==ref||access.name.text!=='execute'||!ts.isCallExpression(call)||call.expression!==access||call.arguments.length!==1)return false
  if(!inside(call,executors[0].initializer)){
   const control=setupControls.find(expected=>same(call.arguments[0],expected))
   if(!control||seenControls.has(control))return false
   seenControls.add(control)
  }
  txCalls++
 }
 return txCalls===3&&seenControls.size===setupControls.length&&directNativeProofAssertions(sf,proof)
}
