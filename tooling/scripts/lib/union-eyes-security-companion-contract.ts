/** Source-only registration completeness and verifier-gated native function admission. */
import { registeredSecurityCompanions, type SecurityCompanion } from '../../../apps/union-eyes/db/auth/security-companions'
import { admissionQueries, currentFunctionViolations, physicalTriggerViolations } from '../../../apps/union-eyes/lib/operations/catalog-admission-core.mjs'
import type { PhysicalTriggerDescriptor } from '../../../apps/union-eyes/db/auth/physical-guard-catalog'
import { projectSourcePhysicalTriggers } from '../../../apps/union-eyes/scripts/bootstrap-v2/physical-trigger-source'
import { projectCurrentCompilerSecurity, type CurrentFunctionDescriptor } from './union-eyes-current-security-contract'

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

export interface EffectiveCompanionSource { functions: readonly CurrentFunctionDescriptor[]; requiredPhysicalTriggers: readonly PhysicalTriggerDescriptor[] }

export async function qualifyRegisteredSecurityCompanions(
  tables: readonly { name: string }[], execute: (query: string) => Promise<Record<string, unknown>[]>,
  registry: readonly SecurityCompanion[] = registeredSecurityCompanions(tables),
  effectiveSource?: EffectiveCompanionSource,
) {
  const compiled=await assertSecurityCompanionRegistration(tables,registry.map(entry=>entry.compile()),registry)
  const functionQuery=admissionQueries.find(query=>query.name==='currentFunctions')!.sql
  const actual=(compiled.some(item=>item.functions.length) || effectiveSource?.functions.length) ? await execute(functionQuery) : []
  const relationOwners=Object.fromEntries(tables.map(table=>[table.name.includes('.')?table.name:'public.'+table.name,'ue_v2_owner']))
  const sourceFunctions=effectiveSource?.functions ?? compiled.flatMap(item=>item.functions)
  const triggers=effectiveSource?.requiredPhysicalTriggers ?? await projectSourcePhysicalTriggers([],registry.map(entry=>entry.compile()),relationOwners)
  const sourceFailures=currentFunctionViolations(sourceFunctions,actual)
  const triggerFailures=triggers.length ? physicalTriggerViolations(triggers,await execute(admissionQueries.find(query=>query.name==='physicalTriggers')!.sql),sourceFunctions) : []
  const failures: string[]=[...sourceFailures,...triggerFailures]
  const verifiedFunctions=new Map<string,CurrentFunctionDescriptor>()
  for (const {entry,functions:createdFunctions} of compiled) {
    const functions=createdFunctions.map(created=>{
      const final=sourceFunctions.find(source=>source.signature===created.signature)
      if(!final)throw new Error(`UE_SECURITY_COMPANION_EFFECTIVE_SOURCE_REQUIRED:${created.signature}`)
      return final
    })
    const violations=[...currentFunctionViolations(functions,actual),...await entry.inspect(await execute(entry.catalogQuery))]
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
