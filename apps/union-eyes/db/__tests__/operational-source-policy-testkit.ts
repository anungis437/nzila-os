/** Test fixture derivation from the actual current canonical compiler; never admit a policy merely by its name. */
import {readFileSync} from 'node:fs'
import {compileSecurity} from '../../scripts/bootstrap-v2/security'
import {root,type V2Plan} from '../../scripts/bootstrap-v2/source'
import {currentSecurityProjection,loadCurrentSecurityPlan} from '../../../../tooling/scripts/lib/union-eyes-current-security-programs'
import {policySourceInputs,completePolicySourceViolations} from '../../../../tooling/scripts/lib/union-eyes-policy-source-contract'
import type {OperationalPolicyContract} from '../auth/operational-controls-authority'
export const OPERATIONAL_EXISTING_ALERT_POLICIES_QUERY=`SELECT c.relname AS table,p.polname AS name,p.polcmd AS command,p.polpermissive AS permissive,
 ARRAY(SELECT CASE WHEN r=0 THEN 'PUBLIC'::text ELSE pg_get_userbyid(r)::text END FROM unnest(p.polroles) r) AS roles,
 pg_get_expr(p.polqual,p.polrelid) AS using,pg_get_expr(p.polwithcheck,p.polrelid) AS check
 FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid WHERE c.relname IN('alert_rules','alert_executions') ORDER BY c.relname,p.polname`
export function currentCanonicalAlertTableSql(){
 const plan=JSON.parse(readFileSync(new URL('../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json',import.meta.url),'utf8')) as V2Plan
 return plan.statements.filter(statement=>/^CREATE TABLE "(?:alert_rules|alert_executions)" /.test(statement.sql)).map(statement=>statement.sql)
}
export function currentCanonicalAlertPolicySql(){
 const plan=JSON.parse(readFileSync(new URL('../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json',import.meta.url),'utf8')) as V2Plan
 return compileSecurity(plan).statements.filter(sql=>/^CREATE POLICY .* ON public\."(?:alert_rules|alert_executions)" /s.test(sql))
}
/** Derive this exact fixture subset from the same independently constructed,
 * byte-committed current source contract used by full admission. The obsolete
 * predecessor snapshot is not a current-policy oracle; no target learns it. */
let expectedPromise:ReturnType<typeof expectedCurrentSourcePolicies>|undefined
async function expectedCurrentSourcePolicies(){
 const plan=loadCurrentSecurityPlan(root),programmes=currentCanonicalAlertPolicySql()
 const projection=await currentSecurityProjection(plan)
 if(programmes.some(sql=>!projection.sourcePrograms.includes(sql)))throw Error('Complete current alert source programme required')
 const scope=['public.alert_rules','public.alert_executions']
 const subset=await policySourceInputs(programmes,scope,plan.tables)
 const keys=new Set(subset.policies.map(p=>p.schema+'.'+p.table+':'+p.name))
 if(keys.size!==subset.policies.length||!keys.size)throw Error('Exact current alert source identities required')
 const expected=projection.policies.filter(p=>keys.has(p.schema+'.'+p.table+':'+p.name))
 if(expected.length!==keys.size)throw Error('Independent current source alert deparse incomplete')
 return{scope,expected}
}
export async function assertCurrentCanonicalAlertPolicies(rows:OperationalPolicyContract[]){
 const {scope,expected}=await (expectedPromise??=expectedCurrentSourcePolicies())
 if(completePolicySourceViolations(expected,rows.map(row=>({schema:'public',...row})),scope).length)
  throw Error('Complete canonical alert policy body/roles/command/geometry differs from source-only deparse')
 return rows
}
