/** Existing, immutable source declarations for lossless managed upgrades.
 * These are not executed as historical migrations or stamped into a ledger.
 * Only literal initialization, the declared UUID spelling and declared nullable
 * case pointers can supplement the ordinary stored-shape preservation rule. */
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import source from './ue-preserving-forward-shape-source.json'
import {parseSql, type ParseNode} from '../../../apps/union-eyes/scripts/lib/sql-census/parse'
import type {UpgradeObject, UpgradeStatement} from './ue-v2-forward-upgrade'

const pins: Record<string,string> = {
  'apps/union-eyes/db/migrations-platform/0103_member_history_integrity.sql':'04dfaa96b3b870a979e4a886465ee6d36313ff80e28c8da4b7bfce05345bfec2',
  'apps/union-eyes/db/migrations-platform/0104_case_procedure_sources.sql':'0c062fdce555e45c612660ad4e643e5efcfdedac89426d3aa4c767fff862c0d2',
}
const q=(s:string)=>{assert(/^[a-z_][a-z0-9_]{0,62}$/.test(s),'UE_UPGRADE_SHAPE_IDENTIFIER_REFUSED');return '"'+s+'"'}
const table=(id:string)=>{const [schema,name,column,...extra]=id.split('.');assert(!extra.length&&column,'UE_UPGRADE_SHAPE_IDENTITY_REFUSED');return {name:q(schema)+'.'+q(name),column:q(column)}}
const clean=(value:unknown):unknown=>Array.isArray(value)?value.map(clean):value&&typeof value==='object'
  ?Object.fromEntries(Object.entries(value).filter(([key])=>key!=='location').map(([key,item])=>[key,clean(item)])):value
const same=(a:unknown,b:unknown)=>JSON.stringify(clean(a))===JSON.stringify(clean(b))
const canonicalType=(node:ParseNode)=>{
  const names=node.names?.map((part:ParseNode)=>part.String?.sval)
  assert(Array.isArray(names)&&names.length>0&&names.every((n:unknown)=>typeof n==='string'),'UE_UPGRADE_SOURCE_TYPE_REQUIRED')
  assert(names.length===1||(names.length===2&&names[0]==='pg_catalog'),'UE_UPGRADE_SOURCE_BUILTIN_TYPE_REQUIRED')
  return {...clean(node) as object,names:[names.at(-1)]}
}
async function parsedType(sqlType:string){
  assert(/^[a-z][a-z0-9_ .()[\]]{0,127}$/.test(sqlType),'UE_UPGRADE_TARGET_TYPE_TEXT_REFUSED')
  const parsed=await parseSql('ALTER TABLE public.source_type ADD COLUMN source_column '+sqlType)
  assert(parsed.ok&&parsed.statements.length===1,'UE_UPGRADE_TARGET_TYPE_REQUIRED')
  const cmds=parsed.statements[0].AlterTableStmt?.cmds
  assert(cmds?.length===1&&cmds[0].AlterTableCmd?.subtype==='AT_AddColumn','UE_UPGRADE_TARGET_TYPE_REQUIRED')
  const definition=cmds[0].AlterTableCmd.def?.ColumnDef
  assert(definition&&!definition.constraints?.length,'UE_UPGRADE_TARGET_TYPE_ONLY_REQUIRED')
  return canonicalType(definition.typeName)
}
function literal(node:ParseNode):string{
  assert(node&&typeof node==='object','UE_UPGRADE_SOURCE_LITERAL_REQUIRED')
  if(node.A_Const?.sval)return "'"+String(node.A_Const.sval.sval).replaceAll("'","''")+"'"
  if(node.A_Const?.ival)return String(node.A_Const.ival.ival)
  if(node.TypeCast){
    const type=canonicalType(node.TypeCast.typeName)
    assert(same(type,{names:['jsonb'],typemod:-1}),'UE_UPGRADE_SOURCE_LITERAL_CAST_REFUSED')
    return literal(node.TypeCast.arg)+'::jsonb'
  }
  if(node.A_ArrayExpr){
    assert(node.A_ArrayExpr.elements?.every((n:ParseNode)=>n.A_Const?.ival),'UE_UPGRADE_SOURCE_LITERAL_ARRAY_REFUSED')
    return 'ARRAY['+node.A_ArrayExpr.elements.map(literal).join(',')+']'
  }
  assert.fail('UE_UPGRADE_SOURCE_LITERAL_REQUIRED')
}
interface AddedColumn {type:ParseNode;notNull:boolean;initialization?:string}
interface CompiledShapeSource {
  nullable:Set<string>
  uuidText:Set<string>
  added:Map<string,AddedColumn>
}
export interface PreservingShapeSource {readonly version:'UE_PRESERVING_FORWARD_SHAPE_SOURCE/1'}
const compilations=new WeakMap<PreservingShapeSource,CompiledShapeSource>()
function compiledSource(source:PreservingShapeSource){const value=compilations.get(source);assert(value,'UE_UPGRADE_GENUINE_SHAPE_SOURCE_REQUIRED');return value}
let compiled:Promise<PreservingShapeSource>|undefined
export function preservingShapeSource(){
  return compiled??=compile()
}
async function compile():Promise<PreservingShapeSource>{
  assert.deepEqual(source.map(entry=>entry.path).sort(),Object.keys(pins).sort(),'UE_UPGRADE_SHAPE_SOURCE_SET_CHANGED')
  const result:CompiledShapeSource={nullable:new Set(),uuidText:new Set(),added:new Map()}
  for(const entry of source){
    assert.equal(entry.sha256,pins[entry.path],'UE_UPGRADE_SHAPE_SOURCE_PIN_CHANGED')
    assert.equal(createHash('sha256').update(entry.sql).digest('hex'),entry.sha256,'UE_UPGRADE_SHAPE_SOURCE_BYTES_CHANGED')
    const parsed=await parseSql(entry.sql);assert(parsed.ok,'UE_UPGRADE_SHAPE_SOURCE_PARSE_REQUIRED')
    for(const statement of parsed.statements){
      const alter=statement.AlterTableStmt
      if(!alter)continue
      assert.equal(alter.relation.schemaname,'public','UE_UPGRADE_SHAPE_SOURCE_SCHEMA_REFUSED')
      for(const item of alter.cmds??[]){
        const cmd=item.AlterTableCmd
        const id='public.'+alter.relation.relname+'.'+(cmd.name??cmd.def?.ColumnDef?.colname)
        if(cmd.subtype==='AT_DropNotNull')result.nullable.add(id)
        if(cmd.subtype==='AT_AlterColumnType'){
          const def=cmd.def?.ColumnDef
          // This source explicitly retains UUID spelling without asserting a
          // canonical identity. Other casts/conversions remain unsupported.
          assert.equal(id,'public.member_history_events.user_id','UE_UPGRADE_SOURCE_CAST_IDENTITY_REFUSED')
          assert(same(canonicalType(def.typeName),{names:['text'],typemod:-1}),'UE_UPGRADE_SOURCE_CAST_TYPE_REFUSED')
          assert(same(def.raw_default,{TypeCast:{arg:{ColumnRef:{fields:[{String:{sval:'user_id'}}]}},typeName:{names:[{String:{sval:'text'}}],typemod:-1}}}),'UE_UPGRADE_SOURCE_CAST_EXPRESSION_REFUSED')
          result.uuidText.add(id)
        }
        if(cmd.subtype==='AT_AddColumn'){
          const def=cmd.def.ColumnDef,constraints=def.constraints?.map((c:ParseNode)=>c.Constraint)??[]
          // Complex declarations still use the ordinary nullable-column rule.
          if(constraints.some((c:ParseNode)=>!['CONSTR_NOTNULL','CONSTR_DEFAULT'].includes(c.contype)))continue
          const initial=constraints.find((c:ParseNode)=>c.contype==='CONSTR_DEFAULT')
          assert(!result.added.has(id),'UE_UPGRADE_DUPLICATE_SOURCE_COLUMN')
          result.added.set(id,{type:canonicalType(def.typeName),notNull:constraints.some((c:ParseNode)=>c.contype==='CONSTR_NOTNULL'),...(initial?{initialization:literal(initial.raw_expr)}:{})})
        }
      }
    }
  }
  const token=Object.freeze({version:'UE_PRESERVING_FORWARD_SHAPE_SOURCE/1' as const})
  compilations.set(token,result)
  return token
}
export function sourcePreservesChangedFacet(source:PreservingShapeSource,previous:UpgradeObject,next:UpgradeObject,field:string){
  const compiled=compiledSource(source)
  if(previous.kind!=='column'||next.kind!=='column'||previous.id!==next.id)return false
  const a=previous.definition,b=next.definition
  if(field==='notnull')return compiled.nullable.has(previous.id)&&a.notnull===true&&b.notnull===false
  if(!compiled.uuidText.has(previous.id)||a.type!=='uuid'||b.type!=='text')return false
  return field==='type'||(field==='collation'&&a.collation===null&&b.collation==='"default"')
}
export async function sourceAddedColumnStatement(source:PreservingShapeSource,column:UpgradeObject):Promise<UpgradeStatement[]|undefined>{
  const declaration=compiledSource(source).added.get(column.id)
  if(!declaration?.initialization)return undefined
  const definition=column.definition
  assert(same(await parsedType(String(definition.type)),declaration.type),'UE_UPGRADE_ADDED_SOURCE_TYPE_CHANGED:'+column.id)
  assert.equal(definition.notnull,declaration.notNull,'UE_UPGRADE_ADDED_SOURCE_NULLABILITY_CHANGED:'+column.id)
  assert.equal(definition.identity,'','UE_UPGRADE_ADDED_SOURCE_IDENTITY_REFUSED')
  assert.equal(definition.generated,'','UE_UPGRADE_ADDED_SOURCE_GENERATED_REFUSED')
  let typmodCast=false
  if(definition.default!==null){
    const parsed=await parseSql('SELECT '+String(definition.default));assert(parsed.ok&&parsed.statements.length===1,'UE_UPGRADE_ADDED_DEFAULT_PARSE_REQUIRED')
    const written=parsed.statements[0].SelectStmt?.targetList?.[0]?.ResTarget?.val
    typmodCast=Boolean(written?.TypeCast?.typeName?.typmods?.length)
    // The same literal may be spelled with or without a cast to the column's own type; any other cast or value differs.
    const bare=written?.TypeCast&&same(canonicalType(written.TypeCast.typeName),declaration.type)?written.TypeCast.arg:written
    const spellings=[bare,written].flatMap(node=>{try{return[literal(node)]}catch{return[]}})
    assert(spellings.length>0,'UE_UPGRADE_SOURCE_LITERAL_REQUIRED')
    assert(spellings.includes(declaration.initialization),'UE_UPGRADE_ADDED_SOURCE_DEFAULT_CHANGED:'+column.id)
  }
  const id=table(column.id)
  const sql=`ALTER TABLE ${id.name} ADD COLUMN ${id.column} ${String(definition.type)}${declaration.notNull?' NOT NULL':''} DEFAULT ${declaration.initialization}`
  const statements:UpgradeStatement[]=[{phase:'source-initialized-column',object:column.id,sql}]
  // Initialization describes legacy rows; it must not silently become an
  // ongoing default when the current source requires explicit new evidence.
  if(definition.default===null)statements.push({phase:'source-initialization-default-retired',object:column.id,sql:`ALTER TABLE ${id.name} ALTER COLUMN ${id.column} DROP DEFAULT`})
  // The ongoing default is the same verified literal; a target cast that carries the column's length typmod is not
  // reproduced by the bare initialization, so store it exactly as the canonical target spells it. No row is rewritten.
  else if(typmodCast)statements.push({phase:'source-initialization-default-spelling',object:column.id,sql:`ALTER TABLE ${id.name} ALTER COLUMN ${id.column} SET DEFAULT ${String(definition.default)}`})
  return statements
}
export function sourceExistingColumnStatements(source:PreservingShapeSource,before:UpgradeObject[],after:UpgradeObject[]):UpgradeStatement[]{
  const old=new Map(before.filter(o=>o.kind==='column').map(o=>[o.id,o]))
  return after.filter(o=>o.kind==='column'&&old.has(o.id)).flatMap(column=>{
    const previous=old.get(column.id)!,id=table(column.id),statements:UpgradeStatement[]=[]
    if(previous.definition.notnull!==column.definition.notnull&&sourcePreservesChangedFacet(source,previous,column,'notnull'))statements.push({phase:'source-nullability-relaxation',object:column.id,sql:`ALTER TABLE ${id.name} ALTER COLUMN ${id.column} DROP NOT NULL`})
    if(previous.definition.type!==column.definition.type&&sourcePreservesChangedFacet(source,previous,column,'type'))statements.push({phase:'source-lossless-identity-spelling',object:column.id,sql:`ALTER TABLE ${id.name} ALTER COLUMN ${id.column} TYPE text USING ${id.column}::text`})
    return statements
  })
}
