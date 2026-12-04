/** Exact ordinary-function source headers/ACL/execution checks; trigger-only guard contracts retain their existing invariants. */
import { describe, expect, it } from 'vitest'
import { CASE_DECISION_JSON_FUNCTIONS, compileCaseDecisionJsonSql, caseDecisionJsonViolations } from '../case-decision-json-source'
import { projectCurrentCompilerSecurity } from '../../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import { projectFunctionExecutionAttributes } from '../../../../../tooling/scripts/lib/union-eyes-function-execution-attributes'
async function snapshot(){
 const programme=compileCaseDecisionJsonSql(),projection=await projectCurrentCompilerSecurity([programme]),headers=await projectFunctionExecutionAttributes([programme])
 return projection.functions.map(spec=>({...spec,body:CASE_DECISION_JSON_FUNCTIONS.find(producer=>producer.name===spec.name)!.body,...headers.find(header=>header.signature===spec.signature)!}))
}
describe('pure case-decision JSON companion',()=>{
 it('preserves exact full source, owner, ordinary immutable headers, bounded EXECUTE and execution attributes',async()=>{const rows=await snapshot();expect(rows).toHaveLength(2);expect(rows.every(row=>row.volatility==='i'&&!row.definer&&!row.returnsSet&&row.owner==='ue_v2_owner')).toBe(true);expect(rows.every(row=>row.executeAcl.every(acl=>['ue_v2_owner','union_eyes_runtime','union_eyes_system'].includes(acl.role)&&!acl.grantable))).toBe(true);expect(await caseDecisionJsonViolations(rows)).toEqual([])})
 it.each([
  ['body','forged body'],['owner','union_eyes_runtime'],['language','sql'],['volatility','v'],['definer',true],['strict',true],['leakproof',true],
  ['returns','boolean'],['returnsSet',true],['defaultCount',1],['defaults',"'fallback'"],['argumentNames',['unbound']],['argumentModes',['b']],
  ['allArgumentTypes',['integer']],['config',['search_path=pg_catalog,public']],['executeAcl',[{role:'PUBLIC',grantable:false}]],
  ['functionKind','p'],['parallel','s'],['cost',1],['rows',1],['variadic','integer'],['support','rogue.support'],
 ] as const)('refuses changed %s without a metadata/header waiver',async(field,value)=>{const rows=await snapshot();expect(await caseDecisionJsonViolations([{...rows[0],[field]:value},rows[1]])).not.toEqual([])})
 it('refuses absent/duplicate/same-name overload transport',async()=>{const rows=await snapshot();for(const actual of [rows.slice(1),[rows[0],rows[0]], [...rows,{...rows[0],signature:rows[0].signature.replace('(text)','(integer)')}]] )expect(await caseDecisionJsonViolations(actual)).not.toEqual([])})
})
