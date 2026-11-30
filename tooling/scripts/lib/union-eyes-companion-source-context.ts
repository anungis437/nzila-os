/** One complete source-created context, shared by installation and every runtime inspector. */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import type { V2Plan } from '../../../apps/union-eyes/scripts/bootstrap-v2/source'
import type { PhysicalGuardContract } from '../../../apps/union-eyes/db/auth/physical-guard-catalog'
import type { InstallerOwnerContext } from '../../../apps/union-eyes/db/auth/installer-owner-context'
import { sourceTableShapes } from '../../../apps/union-eyes/scripts/bootstrap-v2/source-schema-shape'
import { assertPolicySourceArtifactBytes, assertPolicySourceBinding, policySourceInputs, CURRENT_POLICY_SOURCE_PATH, type PolicySourceBinding, type PolicySourceTable } from './union-eyes-policy-source-contract'
import { assertTableGeometryArtifactBytes, assertTableGeometrySourceBinding, tableGeometrySourceIdentity, tableGeometryCatalogQuery, tableGeometryViolations, type TableGeometry, type TableGeometrySourceArtifact, projectManagedTableGeometry, type ManagedGeometrySourceInputs, type ManagedInstalledProfileRecipe, type IndependentPredecessorGeometry } from './union-eyes-table-geometry'

import { CATALOG_INSTALLED_PROFILE_QUERY, CATALOG_INSTALLED_TARGET_QUERY, catalogInstalledProfileViolations } from '../../../apps/union-eyes/db/auth/catalog-installed-profile-source'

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
  /** Managed profiles are live source projections, never accepted from serialized caller flags. */
  geometryProfile?: 'CANONICAL_MANAGED_CURRENT'
  installedSourceProof?: InstalledCompanionSourceProof
}
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const quote = (value: string) => '"' + value.replaceAll('"','""') + '"'

const freezeSource = <T>(value: T): T => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) freezeSource(item)
    Object.freeze(value)
  }
  return value
}
export interface InstalledCompanionSourceProof {
  sourcePlanDigest: string
  freshReceiptDigest: string
  managed?: {
    recipeArtifactBytes: string; recipeArtifactSha256: string
    predecessorArtifactBytes: string; predecessorArtifactSha256: string
    approvedOriginalSource: { sourcePlanDigest: string; schemaSqlSha256: string; restoreSqlSha256: string; receiptDigest: string; metadataSourceSha256: string; ledgerRows: 40 }
  }
}
export interface InstalledCompanionSourceSelection {
  readonly version: 'UE_OPAQUE_INSTALLED_COMPANION_SOURCE_SELECTION/1'
  readonly sourcePlanDigest: string
  readonly geometryArtifactSha256: string
  readonly mode: 'FRESH_CURRENT' | 'MANAGED_CURRENT'
}
const installedSelections = new WeakMap<object, { original: CompleteCompanionSourceContext; selected: CompleteCompanionSourceContext; execute: (sql: string) => Promise<Record<string, unknown>[]>; proof: Record<string, unknown>; target: unknown }>()

/** Published recipes carry source bytes/hashes, never a serialized installed witness. */
export async function attachInstalledCompanionSourceProof(context: CompleteCompanionSourceContext, proof: InstalledCompanionSourceProof) {
  if (context.geometryProfile !== undefined || context.sourcePlanDigest !== proof.sourcePlanDigest || !/^[a-f0-9]{64}$/.test(proof.freshReceiptDigest))
    throw Error('UE_INSTALLED_PROFILE_CURRENT_SOURCE_BINDING_REQUIRED')
  const fresh = await assertCompleteCompanionGeometrySource(context)
  if (proof.managed) {
    const source = proof.managed
    assertTableGeometryArtifactBytes(source.recipeArtifactBytes, source.recipeArtifactSha256)
    assertTableGeometryArtifactBytes(source.predecessorArtifactBytes, source.predecessorArtifactSha256)
    const recipe = JSON.parse(source.recipeArtifactBytes) as ManagedInstalledProfileRecipe
    const predecessor = JSON.parse(source.predecessorArtifactBytes) as IndependentPredecessorGeometry
    const currentInputs = await completeCompanionContextInputs({ tables: context.tables }, context.programmes, context.physicalProgrammes, fresh.scope)
    if (recipe.version !== 'UE_SOURCE_MANAGED_INSTALLED_PROFILE_PG16/1' || recipe.postgresMajor !== 16 ||
        !isDeepStrictEqual(recipe.currentInputs, currentInputs) || recipe.freshGeometryArtifactSha256 !== context.geometryArtifactSha256 ||
        recipe.predecessorGeometryArtifactSha256 !== source.predecessorArtifactSha256 || recipe.originalMetadata.ledgerRows !== 40 || source.approvedOriginalSource.ledgerRows !== 40 ||
        recipe.originalMetadata.receiptDigest !== source.approvedOriginalSource.receiptDigest ||
        recipe.originalMetadata.metadataSourceSha256 !== source.approvedOriginalSource.metadataSourceSha256 ||
        recipe.geometryInputs.baseline.sourcePlanDigest !== source.approvedOriginalSource.sourcePlanDigest ||
        recipe.geometryInputs.baseline.schemaSqlSha256 !== source.approvedOriginalSource.schemaSqlSha256 ||
        recipe.geometryInputs.baseline.restoreSqlSha256 !== source.approvedOriginalSource.restoreSqlSha256 ||
        !/^[a-f0-9]{64}$/.test(recipe.originalMetadata.receiptDigest) || !/^[a-f0-9]{64}$/.test(recipe.originalMetadata.metadataDigest) ||
        !/^[a-f0-9]{64}$/.test(recipe.originalMetadata.metadataSourceSha256) ||
        !isDeepStrictEqual(recipe.metadataPrivileges, predecessor.managedMetadataSource?.privileges) ||
        catalogInstalledProfileViolations(recipe.metadataPrivileges).length)
      throw Error('UE_INSTALLED_MANAGED_RECIPE_SOURCE_DRIFT')
    const managed = projectManagedTableGeometry(fresh, { ...recipe.geometryInputs, predecessor, predecessorSha256: source.predecessorArtifactSha256 })
    if (sha(JSON.stringify(managed, null, 2) + '\n') !== recipe.managedGeometryArtifactSha256)
      throw Error('UE_INSTALLED_MANAGED_WHOLE_PROFILE_RECIPE_DRIFT')
  }
  return freezeSource({ ...context, installedSourceProof: structuredClone(proof) })
}

async function readInstalledSourceProof(execute: (sql: string) => Promise<Record<string, unknown>[]>) {
  const rows = await execute(CATALOG_INSTALLED_PROFILE_QUERY), targets = await execute(CATALOG_INSTALLED_TARGET_QUERY)
  if (rows.length !== 1 || targets.length !== 1 || !rows[0].proof || typeof rows[0].proof !== 'object' || Array.isArray(rows[0].proof))
    throw Error('UE_INSTALLED_SOURCE_LIVE_PROOF_REQUIRED')
  const proof = rows[0].proof as Record<string, unknown>, target = targets[0].target
  if (proof.version !== 'UE_FIXED_INSTALLED_SOURCE_PROOF/1' || !target || typeof target !== 'object' || Array.isArray(target) ||
      !isDeepStrictEqual(proof.target, target) || typeof (target as Record<string, unknown>).serverVersion !== 'number' ||
      Number((target as Record<string, unknown>).serverVersion) < 160000 || Number((target as Record<string, unknown>).serverVersion) >= 170000 ||
      !/^[0-9]+$/.test(String((target as Record<string, unknown>).databaseOid)) ||
      (!Number.isSafeInteger((target as Record<string, unknown>).backendPid) || Number((target as Record<string, unknown>).backendPid) < 1) ||
      typeof (target as Record<string, unknown>).transactionStarted !== 'string' || typeof (target as Record<string, unknown>).serverStarted !== 'string')
    throw Error('UE_INSTALLED_SOURCE_DATABASE_TRANSACTION_BINDING_REQUIRED')
  return { proof, target }
}

/** Provisional whole-profile selection from exact source + actual metadata + same DB/transaction.
 * Full role/function/body/ACL/policy/geometry inspection remains mandatory before the caller may admit the app. */
export async function selectInstalledCompanionSource(context: CompleteCompanionSourceContext, execute: (sql: string) => Promise<Record<string, unknown>[]>): Promise<InstalledCompanionSourceSelection> {
  const source = context.installedSourceProof
  if (!source) throw Error('UE_PACKAGED_INSTALLED_SOURCE_PROOF_REQUIRED')
  const checked = await attachInstalledCompanionSourceProof(context, source)
  const { proof, target } = await readInstalledSourceProof(execute)
  let selected: CompleteCompanionSourceContext, mode: InstalledCompanionSourceSelection['mode']
  if (proof.receiptRows === 1 && proof.receiptDigest === source.freshReceiptDigest && proof.ledgerPresent === false && proof.ledgerRows === null && proof.metadataDigest === null) {
    selected = checked; mode = 'FRESH_CURRENT'
  } else {
    const published = source.managed
    if (!published) throw Error('UE_INSTALLED_MANAGED_SOURCE_RECIPE_REQUIRED')
    const recipe = JSON.parse(published.recipeArtifactBytes) as ManagedInstalledProfileRecipe
    if (proof.receiptRows !== 1 || proof.receiptDigest !== recipe.originalMetadata.receiptDigest || proof.ledgerPresent !== true ||
        proof.ledgerRows !== 40 || proof.metadataDigest !== recipe.originalMetadata.metadataDigest)
      throw Error('UE_INSTALLED_ORIGINAL_RECEIPT_AND_COMPLETE_HISTORY_REQUIRED')
    selected = await createManagedCompanionSourceContext(checked, { ...recipe.geometryInputs,
      predecessor: JSON.parse(published.predecessorArtifactBytes) as IndependentPredecessorGeometry,
      predecessorSha256: published.predecessorArtifactSha256 })
    if (selected.geometryArtifactSha256 !== recipe.managedGeometryArtifactSha256) throw Error('UE_INSTALLED_MANAGED_SOURCE_PROFILE_CHANGED')
    mode = 'MANAGED_CURRENT'
  }
  const selection: InstalledCompanionSourceSelection = Object.freeze({ version: 'UE_OPAQUE_INSTALLED_COMPANION_SOURCE_SELECTION/1',
    sourcePlanDigest: context.sourcePlanDigest, geometryArtifactSha256: selected.geometryArtifactSha256, mode })
  installedSelections.set(selection, { original: context, selected, execute, proof: structuredClone(proof), target: structuredClone(target) })
  return selection
}
export function installedCompanionSourceContext(selection: InstalledCompanionSourceSelection) {
  const saved = installedSelections.get(selection)
  if (!saved || selection.version !== 'UE_OPAQUE_INSTALLED_COMPANION_SOURCE_SELECTION/1' ||
      selection.sourcePlanDigest !== saved.original.sourcePlanDigest || selection.geometryArtifactSha256 !== saved.selected.geometryArtifactSha256)
    throw Error('UE_OPAQUE_INSTALLED_SOURCE_SELECTION_REQUIRED')
  return saved.selected
}
export async function revalidateInstalledCompanionSource(selection: InstalledCompanionSourceSelection, execute: (sql: string) => Promise<Record<string, unknown>[]>) {
  installedCompanionSourceContext(selection)
  const saved = installedSelections.get(selection)!
  if (saved.execute !== execute) throw Error('UE_INSTALLED_SOURCE_EXECUTOR_CHANGED')
  const current = await readInstalledSourceProof(execute)
  if (!isDeepStrictEqual(current.proof, saved.proof) || !isDeepStrictEqual(current.target, saved.target))
    throw Error('UE_INSTALLED_SOURCE_METADATA_OR_TRANSACTION_CHANGED')
  await assertCompleteCompanionGeometrySource(saved.selected)
}

const managedSelections = new WeakMap<object, { fresh: CompleteCompanionSourceContext; inputs: ManagedGeometrySourceInputs }>()

/** Validate the entire selected source profile before any programme may project a subset.
 * A managed profile is recomputed from its immutable independent source inputs, never from observed tables. */
export async function assertCompleteCompanionGeometrySource(context: CompleteCompanionSourceContext) {
  assertTableGeometryArtifactBytes(context.geometryArtifactBytes, context.geometryArtifactSha256)
  const geometry = JSON.parse(context.geometryArtifactBytes) as TableGeometrySourceArtifact
  const selection = managedSelections.get(context)
  if (context.geometryProfile === undefined) {
    if (selection || 'managedSource' in geometry) throw Error('UE_MANAGED_GEOMETRY_PROFILE_MARKER_REQUIRED')
    await assertTableGeometrySourceBinding(context.physicalProgrammes, geometry.scope, geometry)
    return geometry
  }
  if (context.geometryProfile !== 'CANONICAL_MANAGED_CURRENT' || !selection) throw Error('UE_OPAQUE_MANAGED_GEOMETRY_SOURCE_REQUIRED')
  const fresh = await assertCompleteCompanionGeometrySource(selection.fresh)
  if (selection.fresh.sourcePlanDigest !== context.sourcePlanDigest ||
      !isDeepStrictEqual(selection.fresh.physicalProgrammes, context.physicalProgrammes))
    throw Error('UE_MANAGED_GEOMETRY_COMPLETE_SOURCE_CHANGED')
  const whole = projectManagedTableGeometry(fresh, selection.inputs)
  const physical = await tableGeometrySourceIdentity(context.physicalProgrammes, geometry.scope)
  const expected = { ...whole, ...physical, tables: whole.tables.filter(row => geometry.scope.includes(row.schema + '.' + row.table)) }
  if (!isDeepStrictEqual(expected, geometry)) throw Error('UE_MANAGED_GEOMETRY_WHOLE_PROFILE_DRIFT')
  return geometry
}

/** Source projection only. This grants no execution or installed-state authority.
 * The existing managed admission issuer must separately qualify the complete source bundle and bind real metadata/transaction. */
export async function createManagedCompanionSourceContext(fresh: CompleteCompanionSourceContext, inputs: ManagedGeometrySourceInputs): Promise<CompleteCompanionSourceContext> {
  if (fresh.geometryProfile !== undefined) throw Error('UE_MANAGED_GEOMETRY_REQUIRES_FRESH_SOURCE_CONSTRUCTOR')
  const current = await assertCompleteCompanionGeometrySource(fresh)
  const savedInputs = freezeSource(structuredClone(inputs))
  const geometry = projectManagedTableGeometry(current, savedInputs)
  const geometryArtifactBytes = JSON.stringify(geometry, null, 2) + '\n'
  const selected: CompleteCompanionSourceContext = { ...fresh, geometryProfile: 'CANONICAL_MANAGED_CURRENT',
    geometryArtifactBytes, geometryArtifactSha256: sha(geometryArtifactBytes) }
  managedSelections.set(selected, { fresh, inputs: savedInputs })
  await assertCompleteCompanionGeometrySource(selected)
  return freezeSource(selected)
}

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

export async function completeCompanionContextInputs(plan: { tables: readonly PolicySourceTable[] }, programmes: readonly string[], physicalProgrammes: readonly string[], scope: readonly string[]) {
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
  await assertCompleteCompanionGeometrySource(context)
  const policyInputs = await policySourceInputs(context.programmes, scope, context.tables)
  const policy = {...wholePolicy, sourceSha256: policyInputs.sourceSha256, schemaTypesSha256: policyInputs.schemaTypesSha256,
    policies: wholePolicy.policies.filter(row => scope.includes(row.schema + '.' + row.table))}
  const physicalInputs = await tableGeometrySourceIdentity(context.physicalProgrammes, scope)
  const geometry = {...wholeGeometry, ...physicalInputs, tables: wholeGeometry.tables.filter(row => scope.includes(row.schema + '.' + row.table))}
  await assertPolicySourceBinding(context.programmes, scope, context.tables, policy)
  const policyArtifactBytes = JSON.stringify(policy, null, 2) + '\n'
  const geometryArtifactBytes = JSON.stringify(geometry, null, 2) + '\n'
  const selected = {...context, policyArtifactBytes, policyArtifactSha256: sha(policyArtifactBytes), geometryArtifactBytes, geometryArtifactSha256: sha(geometryArtifactBytes)}
  const managed = managedSelections.get(context)
  if (managed) managedSelections.set(selected, managed)
  await assertCompleteCompanionGeometrySource(selected)
  return freezeSource(selected)
}

/** Every protected programme table is checked globally before any function is eligible. */
export async function completeCompanionGeometryViolations(context: CompleteCompanionSourceContext, scope: readonly string[], execute: (sql: string) => Promise<Record<string, unknown>[]>) {
  assertTableGeometryArtifactBytes(context.geometryArtifactBytes, context.geometryArtifactSha256)
  const artifact = JSON.parse(context.geometryArtifactBytes) as TableGeometrySourceArtifact
  if (!isDeepStrictEqual([...scope].sort(), artifact.scope)) throw Error('UE_COMPLETE_COMPANION_GEOMETRY_SCOPE_REQUIRED')
  await assertCompleteCompanionGeometrySource(context)
  const observed = await execute(tableGeometryCatalogQuery(scope))
  return tableGeometryViolations(artifact.tables, observed as unknown as TableGeometry[], scope)
}
