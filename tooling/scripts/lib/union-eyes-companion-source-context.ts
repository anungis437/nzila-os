/** One complete source-created context, shared by installation and every runtime inspector. */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import type { V2Plan } from '../../../apps/union-eyes/scripts/bootstrap-v2/source'
import type { PhysicalGuardContract } from '../../../apps/union-eyes/db/auth/physical-guard-catalog'
import type { InstallerOwnerContext } from '../../../apps/union-eyes/db/auth/installer-owner-context'
import { sourceTableShapes } from '../../../apps/union-eyes/scripts/bootstrap-v2/source-schema-shape'
import { assertPolicySourceArtifactBytes, assertPolicySourceBinding, policySourceInputs, CURRENT_POLICY_SOURCE_PATH, type PolicySourceBinding, type PolicySourceTable } from './union-eyes-policy-source-contract'
import { assertTableGeometryArtifactBytes, assertTableGeometrySourceBinding, tableGeometrySourceIdentity, tableGeometryCatalogQuery, tableGeometryViolations, type TableGeometry, type TableGeometrySourceArtifact } from './union-eyes-table-geometry'

export const COMPANION_SOURCE_CONTEXT_VERSION = 'UE_COMPLETE_COMPANION_SOURCE_CONTEXT/1'
export const CURRENT_GEOMETRY_SOURCE_PATH = 'apps/union-eyes/db/auth/current-table-geometry-contract.json'
export const CURRENT_SOURCE_CONTEXT_PATH = 'apps/union-eyes/db/auth/current-security-source-context.json'
export interface CompleteCompanionSourceContext {
  version: typeof COMPANION_SOURCE_CONTEXT_VERSION
  sourcePlanDigest: string
  programmes: readonly string[]
  physicalProgrammes: readonly string[]
  tables: readonly PolicySourceTable[]
  policyArtifactBytes: string
  policyArtifactSha256: string
  geometryArtifactBytes: string
  geometryArtifactSha256: string
  ownerTopology: InstallerOwnerContext
}
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const quote = (value: string) => '"' + value.replaceAll('"','""') + '"'

/** Match the installer's source constraint convergence without querying an admission target. */
export async function currentPhysicalSourceProgrammes(plan: V2Plan, contracts: readonly PhysicalGuardContract[], additionalProgrammes: readonly string[] = []) {
  const programmes = plan.statements.map(statement => statement.sql)
  const scope = [...new Set(contracts.flatMap(contract => contract.constraints.map(c => c.table_name)))].sort()
  const constraintTriggerProgrammes = contracts.flatMap(contract => contract.triggers.map(trigger => trigger.definition))
  if (!scope.length) return [...programmes, ...constraintTriggerProgrammes, ...additionalProgrammes]
  const declared = await sourceTableShapes(programmes, scope)
  const conflicts: Array<{table: string; constraint: string; declared: unknown; guard: unknown}> = []
  for (const contract of contracts) for (const spec of contract.constraints) {
    const sql = `ALTER TABLE public.${quote(spec.table_name)} ADD CONSTRAINT ${quote(spec.name)} ${(spec.createDefinition ?? spec.definition).replace(/REFERENCES (ue_authority_[a-z_]+)/g, 'REFERENCES public.$1')};`
    const proposed = (await sourceTableShapes([sql], [spec.table_name]))[spec.table_name].constraints[spec.name]
    const current = declared[spec.table_name]?.constraints ?? {}
    if (current[spec.name] && !isDeepStrictEqual(current[spec.name], proposed)) {
      conflicts.push({table: spec.table_name, constraint: spec.name, declared: current[spec.name], guard: proposed})
      continue
    }
    if (!Object.values(current).some(value => isDeepStrictEqual(value, proposed))) {
      programmes.push(sql)
      declared[spec.table_name] ??= { columns: {}, constraints: {}, indexes: {} }
      declared[spec.table_name].constraints[spec.name] = proposed
    }
  }
  if (conflicts.length) throw Error('UE_CURRENT_PHYSICAL_SOURCE_CONSTRAINT_CONFLICTS:' + JSON.stringify(conflicts))
  return [...programmes, ...constraintTriggerProgrammes, ...additionalProgrammes]
}

export async function completeCompanionContextInputs(plan: V2Plan, programmes: readonly string[], physicalProgrammes: readonly string[], scope: readonly string[]) {
  const policy = await policySourceInputs(programmes, scope, plan.tables)
  const physical = await tableGeometrySourceIdentity(physicalProgrammes, scope)
  return { version: COMPANION_SOURCE_CONTEXT_VERSION, scope: [...scope].sort(), programmesSha256: sha(JSON.stringify(programmes)), sourceSha256: policy.sourceSha256, schemaTypesSha256: policy.schemaTypesSha256, physicalSourceSha256: physical.sourceSha256 }
}

/** Published artifacts are constructor inputs, not catalogues learned from the target. Missing/stale bytes refuse. */
export async function loadCompleteCompanionSourceContext(plan: V2Plan, programmes: readonly string[], physicalProgrammes: readonly string[], scope: readonly string[]): Promise<CompleteCompanionSourceContext> {
  const read = (name: string) => {
    const bytes = readFileSync(new URL('../../../' + name, import.meta.url), 'utf8')
    if (!/^[a-f0-9]{64}$/.test(plan.sourceCommitments[name] ?? '') || sha(bytes) !== plan.sourceCommitments[name])
      throw Error('UE_COMPANION_SOURCE_CONTEXT_ASSET_DRIFT:' + name)
    return bytes
  }
  const policyArtifactBytes = read(CURRENT_POLICY_SOURCE_PATH), geometryArtifactBytes = read(CURRENT_GEOMETRY_SOURCE_PATH)
  assertPolicySourceArtifactBytes(policyArtifactBytes, plan.sourceCommitments[CURRENT_POLICY_SOURCE_PATH])
  assertTableGeometryArtifactBytes(geometryArtifactBytes, plan.sourceCommitments[CURRENT_GEOMETRY_SOURCE_PATH])
  await assertPolicySourceBinding(programmes, scope, plan.tables, JSON.parse(policyArtifactBytes) as PolicySourceBinding)
  await assertTableGeometrySourceBinding(physicalProgrammes, scope, JSON.parse(geometryArtifactBytes) as TableGeometrySourceArtifact)
  const receipt = JSON.parse(read(CURRENT_SOURCE_CONTEXT_PATH))
  const inputs = await completeCompanionContextInputs(plan, programmes, physicalProgrammes, scope)
  if (!isDeepStrictEqual(receipt.inputs, inputs)) throw Error('UE_COMPLETE_COMPANION_SOURCE_INPUTS_DRIFT')
  const topology = receipt.ownerTopology as InstallerOwnerContext
  if (!topology || topology.databaseOwner !== 'ue_v2_owner' || topology.schemaOwner !== 'pg_database_owner' || topology.ownerPublicCreate !== true ||
    !Array.isArray(topology.acl) || topology.acl.some(row => row.grantable !== false || row.role === 'PUBLIC'))
    throw Error('UE_COMPLETE_COMPANION_CANONICAL_TOPOLOGY_REQUIRED')
  return {
    version: COMPANION_SOURCE_CONTEXT_VERSION, sourcePlanDigest: sha(JSON.stringify(plan)), programmes, physicalProgrammes, tables: plan.tables,
    policyArtifactBytes, policyArtifactSha256: sha(policyArtifactBytes), geometryArtifactBytes, geometryArtifactSha256: sha(geometryArtifactBytes), ownerTopology: topology,
  }
}

/** A programme's exact scope is a source-only projection of the validated global constructor. */
export async function scopeCompleteCompanionSourceContext(context: CompleteCompanionSourceContext | undefined, requested: readonly string[]) {
  if (!context) throw Error('UE_COMPLETE_COMPANION_SOURCE_CONTEXT_REQUIRED')
  assertPolicySourceArtifactBytes(context.policyArtifactBytes, context.policyArtifactSha256)
  assertTableGeometryArtifactBytes(context.geometryArtifactBytes, context.geometryArtifactSha256)
  const wholePolicy = JSON.parse(context.policyArtifactBytes) as PolicySourceBinding
  const wholeGeometry = JSON.parse(context.geometryArtifactBytes) as TableGeometrySourceArtifact
  const scope = [...requested].sort()
  if (!scope.length || new Set(scope).size !== scope.length || scope.some(name => !wholeGeometry.scope.includes(name)))
    throw Error('UE_COMPANION_PROGRAMME_SCOPE_OUTSIDE_COMPLETE_SOURCE')
  await assertPolicySourceBinding(context.programmes, wholeGeometry.scope, context.tables, wholePolicy)
  await assertTableGeometrySourceBinding(context.physicalProgrammes, wholeGeometry.scope, wholeGeometry)
  const policyInputs = await policySourceInputs(context.programmes, scope, context.tables)
  const policy = {...wholePolicy, sourceSha256: policyInputs.sourceSha256, schemaTypesSha256: policyInputs.schemaTypesSha256,
    policies: wholePolicy.policies.filter(row => scope.includes(row.schema + '.' + row.table))}
  const physicalInputs = await tableGeometrySourceIdentity(context.physicalProgrammes, scope)
  const geometry = {...wholeGeometry, ...physicalInputs, tables: wholeGeometry.tables.filter(row => scope.includes(row.schema + '.' + row.table))}
  await assertPolicySourceBinding(context.programmes, scope, context.tables, policy)
  await assertTableGeometrySourceBinding(context.physicalProgrammes, scope, geometry)
  const policyArtifactBytes = JSON.stringify(policy, null, 2) + '\n'
  const geometryArtifactBytes = JSON.stringify(geometry, null, 2) + '\n'
  return {...context, policyArtifactBytes, policyArtifactSha256: sha(policyArtifactBytes), geometryArtifactBytes, geometryArtifactSha256: sha(geometryArtifactBytes)}
}

/** Every protected programme table is checked globally before any function is eligible. */
export async function completeCompanionGeometryViolations(context: CompleteCompanionSourceContext, scope: readonly string[], execute: (sql: string) => Promise<Record<string, unknown>[]>) {
  assertTableGeometryArtifactBytes(context.geometryArtifactBytes, context.geometryArtifactSha256)
  const artifact = JSON.parse(context.geometryArtifactBytes) as TableGeometrySourceArtifact
  if (!isDeepStrictEqual([...scope].sort(), artifact.scope)) throw Error('UE_COMPLETE_COMPANION_GEOMETRY_SCOPE_REQUIRED')
  await assertTableGeometrySourceBinding(context.physicalProgrammes, scope, artifact)
  const observed = await execute(tableGeometryCatalogQuery(scope))
  return tableGeometryViolations(artifact.tables, observed as unknown as TableGeometry[], scope)
}
