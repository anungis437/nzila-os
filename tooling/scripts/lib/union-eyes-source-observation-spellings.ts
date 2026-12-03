/** Source-derived spelling pairs only. No target observations enter this compiler. */
import {canonicalAndChains,canonicalDumpExpression} from '../../../apps/union-eyes/scripts/bootstrap-v2/catalog-normalization'

type Row=Record<string,unknown>
export interface SourceObservationSpellingRule {
 readonly identity:Readonly<Record<string,string>>
 readonly path:readonly string[]
 readonly original:string
 readonly canonical:string
}
const identities:Readonly<Record<string,readonly string[]>>={
 'public:policies':['table_name','polname'],
 'complete:policies':['schema_name','table_name','polname'],
 'complete:geometry':['schema','table'],
}
const geometryExpressions=new Set(['default','expression','predicate','partitionBound'])
const policyExpressions=new Set(['qual','with_check'])
const json=(value:unknown)=>`pg_catalog.convert_from(pg_catalog.decode('${Buffer.from(JSON.stringify(value),'utf8').toString('base64')}','base64'),'UTF8')::jsonb`
const sqlPath=(path:readonly string[])=>`ARRAY(SELECT pg_catalog.jsonb_array_elements_text(${json(path)}))`

export function sourceObservationSpellingRules(name:string,sourceRows:readonly Row[]):readonly SourceObservationSpellingRule[]{
 const keys=identities[name]
 if(!keys)return Object.freeze([])
 const expressions=name==='complete:geometry'?geometryExpressions:policyExpressions
 const rules:SourceObservationSpellingRule[]=[],seen=new Set<string>()
 for(const row of sourceRows){
  const identity:Record<string,string>={}
  for(const key of keys){if(typeof row[key]!=='string')throw Error('UE_SOURCE_SPELLING_ROW_IDENTITY_REQUIRED:'+name);identity[key]=row[key] as string}
  const id=JSON.stringify(identity)
  if(seen.has(id))throw Error('UE_SOURCE_SPELLING_DUPLICATE_ROW_IDENTITY:'+name)
  seen.add(id)
  const walk=(value:unknown,path:string[],key?:string)=>{
   if(typeof value==='string'&&expressions.has(key??'')){
    const canonical=canonicalAndChains(canonicalDumpExpression(value))
    if(canonical!==value)rules.push(Object.freeze({identity:Object.freeze({...identity}),path:Object.freeze([...path]),original:value,canonical}))
   }else if(Array.isArray(value))value.forEach((item,index)=>walk(item,[...path,String(index)]))
   else if(value&&typeof value==='object')for(const [child,item] of Object.entries(value))walk(item,[...path,child],child)
  }
  walk(row,[])
 }
 return Object.freeze(rules)
}

/** Map an exact, known canonical SOURCE spelling back to its original spelling
 * at that same source row and leaf path. All other JSON remains untouched for
 * the caller's existing complete row/collection equality check. */
export function sourceObservationValueSql(name:string,sourceRows:readonly Row[]):string{
 const base='pg_catalog.to_jsonb(source_row)',groups=new Map<string,SourceObservationSpellingRule[]>()
 for(const rule of sourceObservationSpellingRules(name,sourceRows)){
  const id=JSON.stringify(rule.identity);groups.set(id,[...(groups.get(id)??[]),rule])
 }
 if(!groups.size)return base
 const arms:string[]=[]
 for(const rules of groups.values()){
  let value=base
  for(const rule of rules){
   const path=sqlPath(rule.path),original=`(${base} #> ${path})`
   // Each distinct leaf reads the original row, keeping SQL growth linear.
   const replacement=`CASE WHEN ${original}=${json(rule.canonical)} THEN ${json(rule.original)} ELSE COALESCE(${original},'null'::jsonb) END`
   value=`pg_catalog.jsonb_set(${value},${path},${replacement},false)`
  }
  arms.push(`WHEN ${base} @> ${json(rules[0].identity)} THEN ${value}`)
 }
 return `CASE ${arms.join(' ')} ELSE ${base} END`
}
