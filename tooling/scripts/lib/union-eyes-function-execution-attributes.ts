import { sourceProjectionMemo } from '../../../apps/union-eyes/scripts/lib/source-projection-memo'
/** Additional source-owned executable headers; never inferred from a target catalogue. */
import { parseSql, type ParseNode } from '../../../apps/union-eyes/scripts/lib/sql-census/parse'
import { projectCurrentCompilerSecurity } from './union-eyes-current-security-contract'
export interface FunctionExecutionAttributes {signature: string; functionKind: string; parallel: string; cost: number; rows: number; variadic: string | null; support: string | null}
const strings = (nodes: ParseNode[] = []) => nodes.map(node => String(node.String.sval))
const aliases: Record<string,string> = {bool:'boolean',int2:'smallint',int4:'integer',int8:'bigint',float4:'real',float8:'double precision',varchar:'character varying',bpchar:'character',timestamptz:'timestamp with time zone',timestamp:'timestamp without time zone'}
const typeName = (type: ParseNode) => {const names=strings(type.names);if(names[0]==='pg_catalog')names.shift();const name=names.join('.');return (aliases[name]??name)+(type.arrayBounds?.length?'[]':'')}
const number = (option: ParseNode | undefined, fallback: number) => {if(!option)return fallback;const value=Number(option.arg?.Integer?.ival??option.arg?.Float?.fval);if(!Number.isFinite(value)||value<=0)throw Error('SOURCE_FUNCTION_EXECUTION_NUMBER_REQUIRED');return value}
const functionExecutionAttributes = sourceProjectionMemo(compileFunctionExecutionAttributes)
export async function projectFunctionExecutionAttributes(programs: readonly string[], options: { immutableReferenceOnly?: boolean } = {}): Promise<FunctionExecutionAttributes[]> {
  return functionExecutionAttributes(programs, options)
}
async function compileFunctionExecutionAttributes(programs: readonly string[], options: { immutableReferenceOnly?: boolean } = {}): Promise<FunctionExecutionAttributes[]> {
  // Preserving-forward preimage producers may explicitly project immutable
  // released CREATE OR REPLACE references using the same existing contract.
  // Fresh/current callers retain the additive-only default.
  const base = await projectCurrentCompilerSecurity(programs,'ue_v2_owner',options), result = new Map<string,FunctionExecutionAttributes>()
  for(const program of programs){const parsed=await parseSql(program);if(!parsed.ok)throw Error(parsed.message)
    for(const statement of parsed.statements){
      if(statement.AlterFunctionStmt?.actions?.some((item:ParseNode)=>['parallel','cost','rows','support'].includes(item.DefElem?.defname)))throw Error('SOURCE_EXECUTION_ALTER_HEADER_REVIEW_REQUIRED')
      const fn=statement.CreateFunctionStmt;if(!fn)continue
      if(fn.is_procedure)throw Error('SOURCE_EXECUTION_PROCEDURE_UNSUPPORTED')
      const parameters:ParseNode[]=(fn.parameters??[]).map((item:ParseNode)=>item.FunctionParameter)
      if(parameters.some(p=>p.mode==='FUNC_PARAM_VARIADIC'))throw Error('SOURCE_EXECUTION_VARIADIC_REVIEW_REQUIRED')
      const names=strings(fn.funcname);if(options.immutableReferenceOnly&&names.length===1)names.unshift('public')
      const signature=names.join('.')+'('+parameters.filter(p=>['FUNC_PARAM_DEFAULT','FUNC_PARAM_IN','FUNC_PARAM_INOUT'].includes(p.mode)).map(p=>typeName(p.argType)).join(',')+')'
      const descriptor=base.functions.find(row=>row.signature===signature);if(!descriptor)throw Error('SOURCE_EXECUTION_FUNCTION_REQUIRED:'+signature)
      const declarations:ParseNode[]=(fn.options??[]).map((o:ParseNode)=>o.DefElem), get=(name:string)=>declarations.find(o=>o.defname===name)
      if(get('support'))throw Error('SOURCE_EXECUTION_SUPPORT_REVIEW_REQUIRED')
      const parallel=get('parallel')?.arg?.String?.sval??'unsafe', code=({unsafe:'u',safe:'s',restricted:'r'} as Record<string,string>)[parallel]
      if(!code)throw Error('SOURCE_EXECUTION_PARALLEL_REQUIRED')
      result.set(signature,{signature,functionKind:'f',parallel:code,cost:number(get('cost'),['internal','c'].includes(descriptor.language)?1:100),rows:descriptor.returnsSet?number(get('rows'),1000):0,variadic:null,support:null})
    }
  }
  return [...result.values()].sort((a,b)=>a.signature.localeCompare(b.signature))
}
