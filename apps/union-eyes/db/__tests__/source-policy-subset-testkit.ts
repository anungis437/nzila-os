/** Component fixtures use a subset of the independently source-constructed
 * current contract. Observations never supply their own expected policy. */
import {root} from '../../scripts/bootstrap-v2/source'
import {parseSql,type ParseNode} from '../../scripts/lib/sql-census/parse'
import {currentSecurityProjection,loadCurrentSecurityPlan} from '../../../../tooling/scripts/lib/union-eyes-current-security-programs'
import {policySourceInputs,completePolicySourceViolations} from '../../../../tooling/scripts/lib/union-eyes-policy-source-contract'
import type {CurrentPolicyDescriptor} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'

interface PolicyRow extends Omit<CurrentPolicyDescriptor,'schema'>{schema?:string;functions?:readonly string[]}
export function sourcePolicySubsetAssertor(scope:readonly string[],programmes:()=>string[],functionDependencies=false){
  let expectation:ReturnType<typeof derive>|undefined
  async function derive(){
    const plan=loadCurrentSecurityPlan(root),sql=programmes(),projection=await currentSecurityProjection(plan)
    if(!sql.length||sql.some(statement=>!projection.sourcePrograms.includes(statement)))throw Error('Complete current source policy programme required')
    const subset=await policySourceInputs(sql,scope,plan.tables)
    const key=(p:{schema:string;table:string;name:string})=>p.schema+'.'+p.table+':'+p.name
    const keys=new Set(subset.policies.map(key))
    if(!keys.size||keys.size!==subset.policies.length)throw Error('Exact current source policy identities required')
    const expected=projection.policies.filter(policy=>keys.has(key(policy)))
    if(expected.length!==keys.size)throw Error('Independent source policy deparse incomplete')
    const functions=new Map<string,string[]>(),declaredFunctions=new Set(projection.functions.map(f=>f.schema+'.'+f.name))
    if(functionDependencies)for(const statement of sql){
      const parsed=await parseSql(statement)
      if(!parsed.ok||parsed.statements.length!==1||!parsed.statements[0].CreatePolicyStmt)throw Error('Single source policy declaration required')
      const policy=parsed.statements[0].CreatePolicyStmt,called=new Set<string>()
      const visit=(node:ParseNode)=>{
        if(!node||typeof node!=='object')return
        if(node.FuncCall){const parts=node.FuncCall.funcname.map((p:ParseNode)=>p.String.sval);const name=parts.length===1?'public.'+parts[0]:parts.join('.');if(declaredFunctions.has(name))called.add(name)}
        for(const value of Object.values(node))if(Array.isArray(value))value.forEach(visit);else if(value&&typeof value==='object')visit(value)
      }
      visit(policy)
      functions.set((policy.table.schemaname??'public')+'.'+policy.table.relname+':'+policy.policy_name,[...called].sort())
    }
    return{expected,functions}
  }
  return async<T extends PolicyRow>(rows:T[])=>{
    const {expected,functions}=await(expectation??=derive())
    const actual=rows.map(row=>({schema:'public',...row}))
    if(actual.some(row=>!scope.includes(row.schema+'.'+row.table))||completePolicySourceViolations(expected,actual,scope).length)throw Error('Complete canonical policy body/roles/command/geometry differs from independent source')
    if(functionDependencies)for(const row of actual){
      const wanted=functions.get(row.schema+'.'+row.table+':'+row.name)
      if(!wanted||!Array.isArray(row.functions)||JSON.stringify([...row.functions].sort())!==JSON.stringify(wanted))throw Error('Exact source policy function dependencies required')
    }
    return rows
  }
}
