import { createHash } from 'node:crypto'
import { sourceProjectionMemo } from '../../../apps/union-eyes/scripts/lib/source-projection-memo'
import { canonicalAndChains, canonicalDumpExpression } from '../../../apps/union-eyes/scripts/bootstrap-v2/catalog-normalization'
import { parseSql, type ParseNode } from '../../../apps/union-eyes/scripts/lib/sql-census/parse'
import type { CurrentPolicyDescriptor } from './union-eyes-current-security-contract'

export const CURRENT_POLICY_SOURCE_VERSION = 'UE_COMPLETE_SOURCE_POLICIES_PG16/1'
export const CURRENT_POLICY_SOURCE_PATH = 'apps/union-eyes/db/auth/current-policy-source-contract.json'
/** Public-only source scopes use one qualified identity in plans, registries and catalogues. */
export function publicPolicyTableIdentity(name: string): string {
  if (!/^(?:public\.)?[a-z_][a-z0-9_]*$/.test(name)) throw Error('UE_POLICY_SOURCE_PUBLIC_TABLE_IDENTITY_REQUIRED')
  return name.startsWith('public.') ? name : 'public.' + name
}
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const key = (value: { schema: string; table: string; name: string }) => `${value.schema}.${value.table}:${value.name}`
const sorted = <T extends { schema: string; table: string; name: string }>(rows: readonly T[]) => [...rows].sort((a,b)=>key(a).localeCompare(key(b)))
const withoutLocations = (value: unknown): unknown => Array.isArray(value) ? value.map(withoutLocations) : value && typeof value === 'object'
  ? Object.fromEntries(Object.entries(value).filter(([name])=>name!=='location').map(([name,item])=>[name,withoutLocations(item)])) : value

export interface PolicySourceTable {
  name: string
  columns: readonly { name: string; type: string; notNull: boolean }[]
}
export interface PolicySourceIdentity {
  schema: string; table: string; name: string; command: string; permissive: boolean; roles: readonly string[]
}
export interface PolicySourceBinding {
  version: typeof CURRENT_POLICY_SOURCE_VERSION
  postgresMajor: 16
  sourceSha256: string
  schemaTypesSha256: string
  policies: readonly CurrentPolicyDescriptor[]
}

/** Projects every policy from the same complete installation programme list.
 * A policy body is never obtained from the admission target. PostgreSQL's
 * source-created deparse is published separately and bound to these inputs. */
const policyInputs = sourceProjectionMemo(compilePolicySourceInputs)
export async function policySourceInputs(programs: readonly string[], scope: readonly string[], tables: readonly PolicySourceTable[]) {
  return policyInputs(programs, scope, tables)
}
async function compilePolicySourceInputs(programs: readonly string[], scope: readonly string[], tables: readonly PolicySourceTable[]) {
  if (new Set(scope).size!==scope.length || scope.some(name=>!/^public\.[a-z_][a-z0-9_]*$/.test(name)))
    throw new Error('UE_POLICY_SOURCE_EXACT_SCOPE_REQUIRED')
  const selected=new Set(scope)
  const policies=new Map<string,{identity:PolicySourceIdentity;node:unknown;sql:string}>()
  for (const program of programs) {
    const parsed=await parseSql(program)
    if (!parsed.ok) throw new Error('UE_POLICY_SOURCE_PROGRAM_PARSE_REQUIRED')
    for (const [index,node] of parsed.statements.entries()) {
      // Conditional/dynamic policies cannot silently disappear from projection.
      if (node.DoStmt && /\b(?:CREATE|ALTER|DROP)\s+POLICY\b/i.test(parsed.texts[index]))
        throw new Error('UE_POLICY_SOURCE_NESTED_POLICY_REQUIRES_PRODUCER')
      const policy: ParseNode | undefined=node.CreatePolicyStmt ?? node.AlterPolicyStmt
      if (policy) {
        const schema=policy.table.schemaname
        if (!schema) throw new Error('UE_POLICY_SOURCE_QUALIFIED_TABLE_REQUIRED')
        if (!selected.has(`${schema}.${policy.table.relname}`)) continue
        if (node.AlterPolicyStmt) throw new Error('UE_POLICY_SOURCE_ALTER_REQUIRES_REVIEWED_PRODUCER')
        let roles=policy.roles.map((role: ParseNode)=>role.RoleSpec.roletype==='ROLESPEC_PUBLIC'?'PUBLIC':role.RoleSpec.rolename).sort()
        if (roles.some((role: unknown)=>typeof role!=='string') || new Set(roles).size!==roles.length)
          throw new Error('UE_POLICY_SOURCE_LITERAL_ROLES_REQUIRED')
        // PostgreSQL stores PUBLIC alone when it appears in a role list.
        // The original AST remains in the source hash, including that spelling.
        if(roles.includes('PUBLIC'))roles=['PUBLIC']
        const identity:PolicySourceIdentity={schema,table:policy.table.relname,name:policy.policy_name,
          command:({select:'r',insert:'a',update:'w',delete:'d',all:'*'} as Record<string,string>)[policy.cmd_name],permissive:policy.permissive===true,roles}
        if (!identity.command || policies.has(key(identity))) throw new Error('UE_POLICY_SOURCE_DUPLICATE_OR_INVALID_IDENTITY:'+key(identity))
        policies.set(key(identity),{identity,node:withoutLocations(policy),sql:parsed.texts[index]})
      } else if (node.DropStmt?.removeType==='OBJECT_POLICY') {
        for (const object of node.DropStmt.objects) {
          const parts=object.List?.items?.map((part:ParseNode)=>part.String?.sval)
          if (parts?.length!==3) throw new Error('UE_POLICY_SOURCE_QUALIFIED_DROP_REQUIRED')
          if (selected.has(`${parts[0]}.${parts[1]}`)) policies.delete(`${parts[0]}.${parts[1]}:${parts[2]}`)
        }
      }
    }
  }
  const columns=[...scope].sort().map(name=>{
    const matches=tables.filter(table=>(table.name.includes('.')?table.name:'public.'+table.name)===name)
    if(matches.length!==1)throw new Error('UE_POLICY_SOURCE_EXACT_TABLE_REQUIRED:'+name)
    const values=matches[0].columns.map(column=>({name:column.name,type:column.type,notNull:column.notNull})).sort((a,b)=>a.name.localeCompare(b.name))
    if(new Set(values.map(column=>column.name)).size!==values.length)throw new Error('UE_POLICY_SOURCE_DUPLICATE_COLUMN:'+name)
    return {table:name,columns:values}
  })
  const ordered=sorted([...policies.values()].map(value=>({...value.identity,node:value.node,sql:value.sql})))
  return {scope:[...scope].sort(),columns,policies:ordered.map(value=>({schema:value.schema,table:value.table,name:value.name,command:value.command,permissive:value.permissive,roles:value.roles})),statements:ordered.map(value=>value.sql),
    sourceSha256:digest(ordered.map(value=>({identity:{schema:value.schema,table:value.table,name:value.name,command:value.command,permissive:value.permissive,roles:value.roles},node:value.node}))),schemaTypesSha256:digest(columns)}
}

/** Exact source AST + actual declared column types bind the independently
 * published PostgreSQL deparse, including permissive and restrictive policies. */
export async function assertPolicySourceBinding(programs: readonly string[], scope: readonly string[], tables: readonly PolicySourceTable[], artifact: PolicySourceBinding) {
  const source=await policySourceInputs(programs,scope,tables)
  if(artifact.version!==CURRENT_POLICY_SOURCE_VERSION || artifact.postgresMajor!==16 || artifact.sourceSha256!==source.sourceSha256 || artifact.schemaTypesSha256!==source.schemaTypesSha256)
    throw new Error('UE_POLICY_SOURCE_BINDING_DRIFT')
  const actual=artifact.policies.map(({schema,table,name,command,permissive,roles})=>({schema,table,name,command,permissive,roles:[...roles].sort()}))
  if(JSON.stringify(sorted(actual))!==JSON.stringify(source.policies))throw new Error('UE_POLICY_SOURCE_COMPLETE_GEOMETRY_DRIFT')
  for(const policy of artifact.policies)if(![policy.using,policy.check].every(value=>value===null||typeof value==='string'))
    throw new Error('UE_POLICY_SOURCE_DEPARSED_BODY_REQUIRED')
  return artifact.policies
}

export function assertPolicySourceArtifactBytes(bytes: string, expectedSha256: string | undefined) {
  if(!/^[a-f0-9]{64}$/.test(expectedSha256??'') || createHash('sha256').update(bytes).digest('hex')!==expectedSha256)
    throw new Error('UE_POLICY_SOURCE_COMMITTED_BYTES_DRIFT')
}

/** Admission receives all policies for each registered scope, never only
 * known names. An additional permissive policy can widen RLS just as a changed body can. */
export function completePolicySourceViolations(expected: readonly CurrentPolicyDescriptor[], actual: readonly CurrentPolicyDescriptor[], scope: readonly string[]) {
  const selected=new Set(scope)
  // Reuse only the existing lossless PG16 dump/reparse normalization.
  // Every literal, operator, role, command and policy identity remains bound.
  const expression=(value:string|null)=>value===null?null:canonicalAndChains(canonicalDumpExpression(value))
  const normalize=(rows:readonly CurrentPolicyDescriptor[])=>sorted(rows.filter(row=>selected.has(`${row.schema}.${row.table}`)).map(row=>({schema:row.schema,table:row.table,name:row.name,command:row.command,permissive:row.permissive,roles:[...row.roles].sort(),using:expression(row.using),check:expression(row.check)})))
  const source=normalize(expected),target=normalize(actual)
  if(source.length!==expected.length || new Set(source.map(key)).size!==source.length || new Set(target.map(key)).size!==target.length)
    return ['complete source policy scope or multiplicity differs']
  return JSON.stringify(source)===JSON.stringify(target)?[]:['complete source policy geometry or body differs']
}

/** Complete public dependency scope comes from actual source authority, never target catalogue names. */
export function currentPolicyDependencyScope(declared: readonly string[], grants: readonly {schema: string;table: string;role: string}[], triggers: readonly {schema: string;table_name: string}[]) {
  const businessPrincipals = new Set(['PUBLIC','union_eyes_runtime','union_eyes_system','ue_v2_owner'])
  return [...new Set([...declared.map(publicPolicyTableIdentity),
    ...grants.filter(grant => grant.schema === 'public' && !businessPrincipals.has(grant.role)).map(grant => publicPolicyTableIdentity(grant.table)),
    ...triggers.filter(trigger => trigger.schema === 'public').map(trigger => publicPolicyTableIdentity(trigger.table_name)),
  ])].sort()
}
