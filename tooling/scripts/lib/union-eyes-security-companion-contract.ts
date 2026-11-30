import {completeCompanionGeometryViolations} from './union-eyes-companion-source-context'
/** Source-only registration completeness and verifier-gated native function admission. */
import { registeredSecurityCompanions, type SecurityCompanion, type SecurityCompanionInspectionContext } from '../../../apps/union-eyes/db/auth/security-companions'
import { admissionQueries, currentFunctionViolations, currentFunctionExecutionViolations, physicalTriggerViolations } from '../../../apps/union-eyes/lib/operations/catalog-admission-core.mjs'
import { projectSourcePhysicalTriggers } from '../../../apps/union-eyes/scripts/bootstrap-v2/physical-trigger-source'
import { projectCurrentCompilerSecurity, type CurrentFunctionDescriptor } from './union-eyes-current-security-contract'
import { completePolicySourceViolations, publicPolicyTableIdentity, currentPolicyDependencyScope } from './union-eyes-policy-source-contract'
import { projectFunctionExecutionAttributes } from './union-eyes-function-execution-attributes'

/** Includes PUBLIC (OID zero) even when a policy also names concrete roles. */
export const SECURITY_COMPANION_POLICY_CATALOG_QUERY = `SELECT n.nspname AS schema_name,c.relname AS table_name,
 p.polname,p.polcmd,p.polpermissive,pg_catalog.pg_get_expr(p.polqual,p.polrelid) AS qual,
 pg_catalog.pg_get_expr(p.polwithcheck,p.polrelid) AS with_check,
 ARRAY(SELECT CASE WHEN role_oid=0 THEN 'PUBLIC'::text ELSE r.rolname::text END
   FROM unnest(p.polroles) AS roles(role_oid) LEFT JOIN pg_catalog.pg_roles r ON r.oid=role_oid
   ORDER BY CASE WHEN role_oid=0 THEN 'PUBLIC'::text ELSE r.rolname::text END)::text[] AS roles
 FROM pg_catalog.pg_policy p JOIN pg_catalog.pg_class c ON c.oid=p.polrelid
 JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'`

export async function assertSecurityCompanionRegistration(
  tables: readonly { name: string }[], programs: readonly string[],
  registry: readonly SecurityCompanion[] = registeredSecurityCompanions(tables),
  sourceCommitments?: Readonly<Record<string,string>>,
) {
  if (sourceCommitments && registry.some(entry=>! /^[a-f0-9]{64}$/.test(sourceCommitments[entry.source] ?? '')))
    throw new Error('UE_SECURITY_COMPANION_SOURCE_COMMITMENT_REQUIRED')
  if (programs.length !== registry.length || new Set(registry.map(entry=>entry.id)).size !== registry.length ||
    registry.some((entry,index)=>typeof entry.compile !== 'function' || entry.compile()!==programs[index] ||
      typeof entry.inspect !== 'function' || !entry.catalogQuery || !entry.source))
    throw new Error('UE_SECURITY_COMPANION_REGISTRATION_INCOMPLETE')
  const publicTables=new Set(tables.filter(table=>!table.name.includes('.')||table.name.startsWith('public.')).map(table=>publicPolicyTableIdentity(table.name)))
  for(const entry of registry)if(entry.policyTables){
    const scope=entry.policyTables.map(publicPolicyTableIdentity)
    if(!scope.length||new Set(scope).size!==scope.length||scope.some(name=>!publicTables.has(name)))throw new Error('UE_SECURITY_COMPANION_POLICY_SCOPE_REQUIRED:'+entry.id)
  }
  const identities = new Set<string>()
  const projected = []
  for (const [index,entry] of registry.entries()) {
    const functions=(await projectCurrentCompilerSecurity([programs[index]])).functions
    if ((entry.kind==='POLICY_ONLY') !== (functions.length===0))
      throw new Error(`UE_SECURITY_COMPANION_FUNCTION_VERIFIER_REQUIRED:${entry.id}`)
    for (const fn of functions) {
      if (identities.has(fn.signature)) throw new Error(`UE_SECURITY_COMPANION_DUPLICATE_FUNCTION:${fn.signature}`)
      identities.add(fn.signature)
    }
    projected.push({entry,functions})
  }
  return projected
}

export interface EffectiveCompanionSource extends SecurityCompanionInspectionContext {}

export async function qualifyRegisteredSecurityCompanions(
  tables: readonly { name: string }[], execute: (query: string) => Promise<Record<string, unknown>[]>,
  registry: readonly SecurityCompanion[] = registeredSecurityCompanions(tables),
  effectiveSource?: EffectiveCompanionSource,
) {
  const compiled=await assertSecurityCompanionRegistration(tables,registry.map(entry=>entry.compile()),registry)
  const declaredPolicyTables=[...new Set(registry.flatMap(entry=>entry.policyTables??[]).map(publicPolicyTableIdentity))].sort()
  const completeProjection=effectiveSource?.completeSource?await projectCurrentCompilerSecurity(effectiveSource.completeSource.programmes):undefined
  const policyTables=completeProjection?currentPolicyDependencyScope(declaredPolicyTables,[...completeProjection.columnGrants,...completeProjection.tableGrants],effectiveSource!.requiredPhysicalTriggers??[]):declaredPolicyTables
  if(policyTables.length && (!effectiveSource?.policies || JSON.stringify((effectiveSource.policyTables??[]).map(publicPolicyTableIdentity).sort())!==JSON.stringify(policyTables)))
    throw new Error('UE_SECURITY_COMPANION_COMPLETE_POLICY_SOURCE_REQUIRED')
  const policyFailures:string[]=[]
  if(policyTables.length){
    const rows=await execute(SECURITY_COMPANION_POLICY_CATALOG_QUERY)
    if(rows.some(row=>!Array.isArray(row.roles)||row.roles.some(role=>typeof role!=='string')))
      throw new Error('UE_SECURITY_COMPANION_POLICY_ROLE_TRANSPORT_REQUIRED')
    const actualPolicies=rows.map(row=>({schema:String(row.schema_name),table:String(row.table_name),name:String(row.polname),
      command:String(row.polcmd),permissive:row.polpermissive===true,roles:row.roles as string[],using:row.qual as string|null,check:row.with_check as string|null}))
    policyFailures.push(...completePolicySourceViolations(effectiveSource!.policies!,actualPolicies,policyTables))
  }
  if(effectiveSource?.completeSource)policyFailures.push(...await completeCompanionGeometryViolations(effectiveSource.completeSource,policyTables,execute))
  const functionQuery=admissionQueries.find(query=>query.name==='currentFunctions')!.sql
  const actual=(compiled.some(item=>item.functions.length) || effectiveSource?.functions.length) ? await execute(functionQuery) : []
  const relationOwners=Object.fromEntries(tables.map(table=>[table.name.includes('.')?table.name:'public.'+table.name,'ue_v2_owner']))
  const sourceFunctions=effectiveSource?.functions ?? compiled.flatMap(item=>item.functions)
  const executionAttributes=effectiveSource
    ? effectiveSource.executionAttributes ?? (sourceFunctions.length ? undefined : [])
    : await projectFunctionExecutionAttributes(registry.map(entry=>entry.compile()))
  const triggers=effectiveSource?.requiredPhysicalTriggers ?? await projectSourcePhysicalTriggers([],registry.map(entry=>entry.compile()),relationOwners)
  const sourceFailures=[...policyFailures,...currentFunctionViolations(sourceFunctions,actual),...currentFunctionExecutionViolations(sourceFunctions,executionAttributes,actual)]
  const triggerFailures=triggers.length ? physicalTriggerViolations(triggers,await execute(admissionQueries.find(query=>query.name==='physicalTriggers')!.sql),sourceFunctions) : []
  const failures: string[]=[...sourceFailures,...triggerFailures]
  const verifiedFunctions=new Map<string,CurrentFunctionDescriptor>()
  for (const {entry,functions:createdFunctions} of compiled) {
    const functions=createdFunctions.map(created=>{
      const final=sourceFunctions.find(source=>source.signature===created.signature)
      if(!final)throw new Error(`UE_SECURITY_COMPANION_EFFECTIVE_SOURCE_REQUIRED:${created.signature}`)
      return final
    })
    const violations=[...currentFunctionViolations(functions,actual),...await entry.inspect(await execute(entry.catalogQuery),effectiveSource)]
    failures.push(...violations.map(violation=>`${entry.id}: ${violation}`))
    if (!violations.length && !triggerFailures.length && !sourceFailures.length) for (const fn of functions) verifiedFunctions.set(fn.signature,fn)
  }
  return {failures,verifiedFunctions}
}

export interface NativeCompanionFunction {
  schema:string;name:string;signature:string;owner:string;language:string;definer:boolean;config:string[]|null;
  extension:string|null;publicExecute:boolean;runtimeExecute:boolean;systemExecute:boolean
}
export function matchesVerifiedSecurityCompanion(
  actual: NativeCompanionFunction, verified: ReadonlyMap<string,CurrentFunctionDescriptor>,
): boolean {
  const signature=actual.signature.startsWith(actual.schema+'.') ? actual.signature : actual.schema+'.'+actual.signature
  const source=verified.get(signature)
  return !!source && actual.schema===source.schema && actual.name===source.name && actual.owner===source.owner &&
    actual.language===source.language && actual.definer===source.definer && actual.extension===null &&
    JSON.stringify(actual.config)===JSON.stringify(source.config) && !actual.publicExecute &&
    actual.runtimeExecute===source.executeAcl.some(grant=>grant.role==='union_eyes_runtime') &&
    actual.systemExecute===source.executeAcl.some(grant=>grant.role==='union_eyes_system')
}
