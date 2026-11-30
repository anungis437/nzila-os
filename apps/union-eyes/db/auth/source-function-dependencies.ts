/** Conservative source-only PLpgSQL expression extraction, followed by PostgreSQL SQL ASTs.
 * This is not a PLpgSQL AST API. Unknown executable syntax refuses rather than learning a target allowlist. */
import {createHash} from 'node:crypto'
import type {CurrentFunctionDescriptor} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import {parseSql,type ParseNode} from '../../scripts/lib/sql-census/parse'
export interface SourceFunctionCall{schema:string|null;name:string}
export interface SourceInsertTarget{schema:string;table:string;columns:string[]}
export interface SourceBodyDependencies{functions:SourceFunctionCall[];insertTargets:SourceInsertTarget[]}
type Token={kind:'identifier'|'quoted'|'literal'|'symbol';value:string;start:number;end:number}
const protectedName=(value:string)=>/^(ue_|auth_)/i.test(value)
const reviewedCall=(parts:string[])=>protectedName(parts.at(-1)??'')||parts.length>1&&parts[0]!=='pg_catalog'
/** Preserve source offsets and distinguish executable identifiers from all quoted/comment atoms. */
function tokens(source:string):Token[]{
 const out:Token[]=[];let i=0
 const add=(kind:Token['kind'],start:number,value:string)=>out.push({kind,value,start,end:i})
 while(i<source.length){
  const start=i,c=source[i]
  if(/\s/.test(c)){i++;continue}
  if(source.startsWith('--',i)){const end=source.indexOf('\n',i+2);i=end<0?source.length:end+1;continue}
  if(source.startsWith('/*',i)){let depth=1;i+=2;while(i<source.length&&depth){if(source.startsWith('/*',i)){depth++;i+=2}else if(source.startsWith('*/',i)){depth--;i+=2}else i++}if(depth)throw Error('Unterminated source SQL comment');continue}
  const prefix=source.slice(i).match(/^(?:[eEbBxX]|[uU]&)(?=['"])/)?.[0]??''
  if(prefix)i+=prefix.length
  if(source[i]==="'"||source[i]==='"'){
   const quote=source[i++];let value='',closed=false
   while(i<source.length){const next=source[i++];if(next===quote){if(source[i]===quote){value+=quote;i++;continue}closed=true;break}if(quote==="'"&&/[eE]/.test(prefix)&&next==='\\'){if(i>=source.length)break;value+=next+source[i++]}else value+=next}
   if(!closed)throw Error('Unterminated source SQL quoted atom')
   add(quote==='"'?'quoted':'literal',start,value);continue
  }
  if(prefix)throw Error('Malformed source SQL quoted prefix')
  const dollar=source.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/)?.[0]
  if(dollar){const end=source.indexOf(dollar,i+dollar.length);if(end<0)throw Error('Unterminated source SQL dollar literal');i=end+dollar.length;add('literal',start,source.slice(start+dollar.length,end));continue}
  if(/[A-Za-z_\u0080-\uffff]/.test(c)){i++;while(i<source.length&&/[A-Za-z0-9_$\u0080-\uffff]/.test(source[i]))i++;add('identifier',start,source.slice(start,i).toLowerCase());continue}
  i+=['::',':=','=>'].includes(source.slice(i,i+2))?2:1;add('symbol',start,source.slice(start,i))
 }
 return out
}
const word=(token:Token|undefined,value:string)=>token?.kind==='identifier'&&token.value===value
const name=(node:ParseNode)=>((node??[]) as ParseNode[]).map(part=>part.String?.sval).filter((value:unknown)=>typeof value==='string') as string[]
function walk(value:unknown,visit:(node:ParseNode)=>void){
 if(Array.isArray(value)){value.forEach(item=>walk(item,visit));return}
 if(!value||typeof value!=='object')return
 visit(value as ParseNode);Object.values(value).forEach(item=>walk(item,visit))
}
function collect(nodes:ParseNode[],answer:SourceBodyDependencies){
 walk(nodes,node=>{
  if(node.FuncCall){const parts=name(node.FuncCall.funcname),last=parts.at(-1);if(!last||!reviewedCall(parts))return;if(parts.length>2)throw Error('Unreviewed qualified protected function reference');answer.functions.push({schema:parts.length===2?parts[0]:null,name:last})}
  if(node.InsertStmt){const insert=node.InsertStmt,table=insert.relation;if(table)answer.insertTargets.push({schema:table.schemaname??'public',table:table.relname,columns:(insert.cols??[]).map((column:ParseNode)=>column.ResTarget.name)})}
 })
}
const sameCall=(left:SourceFunctionCall,right:SourceFunctionCall)=>left.name===right.name&&left.schema===right.schema
/** Parse a source INSERT/CTE/alias header to prove that its parentheses are grammar, not a function call. */
async function structuralHeader(source:string,list:Token[],start:number,end:number,call:SourceFunctionCall){
 const candidates:Array<{kind:'insert'|'cte'|'alias';sql:string}>=[]
 for(let i=start-1;i>=0&&![';'].includes(list[i].value);i--){
  if(word(list[i],'insert')){candidates.push({kind:'insert',sql:source.slice(list[i].start,list[end].end)+' SELECT NULL'});break}
 }
 for(let i=start-1;i>=0&&list[i].value!==';';i--)if(word(list[i],'with')){candidates.push({kind:'cte',sql:source.slice(list[i].start,list[end].end)+' AS (SELECT 1) SELECT 1'});break}
 for(let i=start-1;i>=0&&list[i].value!==';';i--)if(word(list[i],'from')){candidates.push({kind:'alias',sql:'SELECT * '+source.slice(list[i].start,list[end].end)});break}
 for(const candidate of candidates){
  const parsed=await parseSql(candidate.sql);if(!parsed.ok||parsed.statements.length!==1)continue
  const found:SourceBodyDependencies={functions:[],insertTargets:[]};collect(parsed.statements,found)
  if(found.functions.some(value=>sameCall(value,call)))continue
  let proven=false
  walk(parsed.statements,node=>{
   if(candidate.kind==='insert'&&node.InsertStmt){const relation=node.InsertStmt.relation;proven ||= !!relation&&(relation.relname===call.name&&(relation.schemaname??null)===call.schema||call.schema===null&&relation.alias?.aliasname===call.name)&&!!node.InsertStmt.cols?.length}
   if(candidate.kind==='cte'&&call.schema===null&&node.CommonTableExpr?.ctename===call.name&&node.CommonTableExpr.aliascolnames?.length)proven=true
   if(candidate.kind==='alias'&&call.schema===null){for(const key of ['RangeVar','RangeSubselect','RangeFunction'])if(node[key]?.alias?.aliasname===call.name&&node[key]?.alias?.colnames?.length)proven=true}
  })
  if(proven)return found
 }
 return null
}
async function literalValue(source:string,token:Token){
 const parsed=await parseSql('SELECT '+source.slice(token.start,token.end));if(!parsed.ok||parsed.statements.length!==1)throw Error('Literal dynamic SQL must parse as an exact PostgreSQL constant')
 const value=parsed.statements[0].SelectStmt?.targetList?.[0]?.ResTarget?.val?.A_Const?.sval?.sval
 if(typeof value!=='string')throw Error('Exact literal dynamic SQL required');return value
}
function unique(answer:SourceBodyDependencies):SourceBodyDependencies{
 const by=(values:unknown[])=>[...new Map(values.map(value=>[JSON.stringify(value),value])).values()]
 return{functions:by(answer.functions) as SourceFunctionCall[],insertTargets:by(answer.insertTargets) as SourceInsertTarget[]}
}
/** Actual FuncCall nodes determine reviewed dependencies: every explicit non-pg_catalog call, plus unqualified ue_/auth_ calls.
 * Unqualified other names and pg_catalog builtins are outside this bounded census; this is not a general PLpgSQL parser.
 * Parenthesized relation/CTE/alias identifiers cannot become call exemptions by name. */
export async function sourceFunctionBodyDependencies(body:string,language:string):Promise<SourceBodyDependencies>{
 const answer:SourceBodyDependencies={functions:[],insertTargets:[]}
 if(language==='sql'){
  const parsed=await parseSql(body);if(!parsed.ok)throw Error('SQL function dependency source does not parse: '+parsed.message);collect(parsed.statements,answer);return unique(answer)
 }
 if(language!=='plpgsql')throw Error('Unreviewed function dependency language: '+language)
 const list=tokens(body)
 for(let i=0;i<list.length;i++){
  const token=list[i]
  if(word(token,'execute')&&list[i-1]?.value!=='.'){
   const literal=list[i+1],following=list[i+2]
   if(!literal||literal.kind!=='literal'||following&&following.value!==';'&&!word(following,'using')&&!word(following,'into'))throw Error('Nonliteral or concatenated dynamic SQL requires an explicit source dependency review')
   const sql=await literalValue(body,literal),parsed=await parseSql(sql);if(!parsed.ok)throw Error('Literal dynamic SQL dependency source does not parse')
   if(parsed.statements.some(node=>node.CreateFunctionStmt||node.DoStmt))throw Error('Dynamic executable declaration requires an explicit source dependency review')
   collect(parsed.statements,answer)
  }
  if(!['identifier','quoted'].includes(token.kind)||list[i-1]?.value==='.')continue
  const start=i,chain=[token];let cursor=i
  while(list[cursor+1]?.value==='.'&&['identifier','quoted'].includes(list[cursor+2]?.kind)){chain.push(list[cursor+2]);cursor+=2}
  if(list[cursor+1]?.value!=='('||!reviewedCall(chain.map(part=>part.value))&&chain.at(-1)!.kind!=='quoted')continue
  let depth=0,end=cursor+1
  for(;end<list.length;end++){if(list[end].value==='('&&list[end].kind==='symbol')depth++;else if(list[end].value===')'&&list[end].kind==='symbol'&&--depth===0)break}
  if(end>=list.length)throw Error('Unbalanced protected function-call source')
  if(list[start-1]?.value==='::')throw Error('Protected parameterized type reference requires explicit source review')
  const parsed=await parseSql('SELECT '+body.slice(list[start].start,list[end].end));if(!parsed.ok||parsed.statements.length!==1)throw Error('Protected function-call expression does not parse')
  const root=parsed.statements[0].SelectStmt?.targetList?.[0]?.ResTarget?.val?.FuncCall,parts=root?name(root.funcname):[]
  if(!parts.length)throw Error('Protected function reference is not a PostgreSQL function expression')
  const call={schema:parts.length===2?parts[0]:null,name:parts.at(-1)!}
  const header=await structuralHeader(body,list,start,end,call)
  collect(header?[]:parsed.statements,answer)
  if(header){answer.functions.push(...header.functions);answer.insertTargets.push(...header.insertTargets)}
  i=end
 }
 return unique(answer)
}
/** A structurally recognized INSERT target must exist, with its columns, in actual immutable physical source DDL. */
export async function assertSourceInsertTargets(targets:readonly SourceInsertTarget[],physicalProgrammes:readonly string[]){
 if(!targets.length)return
 const wanted=new Set(targets.map(target=>target.schema+'.'+target.table)),declarations=new Map<string,Set<string>>()
 for(const programme of physicalProgrammes){
  if(!targets.some(target=>programme.includes(target.table)))continue
  const parsed=await parseSql(programme);if(!parsed.ok)throw Error('Physical source dependency declarations must parse')
  for(const node of parsed.statements){
   const create=node.CreateStmt,alter=node.AlterTableStmt,relation=create?.relation??alter?.relation;if(!relation)continue
   const qualified=(relation.schemaname??'public')+'.'+relation.relname;if(!wanted.has(qualified))continue
   if(create){if(declarations.has(qualified))throw Error('Duplicate physical source INSERT target: '+qualified);declarations.set(qualified,new Set((create.tableElts??[]).flatMap((item:ParseNode)=>item.ColumnDef?[item.ColumnDef.colname]:[])))}
   if(alter)for(const item of alter.cmds??[])if(item.AlterTableCmd?.subtype==='AT_AddColumn'){const columns=declarations.get(qualified);if(!columns)throw Error('INSERT target ALTER lacks its complete source declaration');columns.add(item.AlterTableCmd.def.ColumnDef.colname)}
  }
 }
 for(const target of targets){const columns=declarations.get(target.schema+'.'+target.table);if(!columns||target.columns.some(column=>!columns.has(column)))throw Error('Exact physical source INSERT target/columns are missing: '+target.schema+'.'+target.table)}
}

/** Resolve the complete actual source call graph, never names learned from an installed target.
 * An actual call sharing a table name still requires exactly one function producer. */
export async function sourceFunctionDependencyClosure(input:{functions:readonly CurrentFunctionDescriptor[];programmes:readonly string[];physicalProgrammes:readonly string[];roots:readonly string[]}){
 const bodies=new Map<string,string>()
 for(const programme of input.programmes){
  const parsed=await parseSql(programme);if(!parsed.ok)throw Error('Complete function dependency source must parse')
  for(const node of parsed.statements){const fn=node.CreateFunctionStmt;if(!fn)continue;const options=(fn.options??[]).map((item:ParseNode)=>item.DefElem),body=options.find((option:ParseNode)=>option.defname==='as')?.arg?.List?.items?.[0]?.String?.sval;if(typeof body!=='string')throw Error('Exact dependency body source required');bodies.set(createHash('sha256').update(body).digest('hex'),body)}
 }
 const needed=new Set(input.roots),pending=[...needed],targets:SourceInsertTarget[]=[]
 while(pending.length){
  const qualified=pending.pop()!,matches=input.functions.filter(fn=>fn.schema+'.'+fn.name===qualified)
  if(matches.length!==1)throw Error('Exact source function dependency is missing or overloaded: '+qualified)
  const body=bodies.get(matches[0].bodyDigest);if(body===undefined)throw Error('Complete source function body is absent: '+qualified)
  const dependencies=await sourceFunctionBodyDependencies(body,matches[0].language).catch((cause:unknown)=>{throw new Error('Cannot bind exact source dependencies for '+qualified,{cause})});targets.push(...dependencies.insertTargets)
  for(const call of dependencies.functions){const schema=call.schema??'public';if(!['public','user_management'].includes(schema))throw Error('Protected function dependency outside reviewed source namespaces: '+schema+'.'+call.name);const dependency=schema+'.'+call.name;if(!needed.has(dependency)){needed.add(dependency);pending.push(dependency)}}
 }
 await assertSourceInsertTargets(targets,input.physicalProgrammes)
 return input.functions.filter(fn=>needed.has(fn.schema+'.'+fn.name))
}
