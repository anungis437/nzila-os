/**
 * Fail-closed release gates for the Union Eyes V2 staging stack in the new
 * Azure subscription (infrastructure/bicep/ue-v2, env=staging).
 *
 * Pure comparisons and opaque in-process contexts: nothing here calls Azure, reads secrets or mutates a
 * resource. The workflow .github/workflows/ue-v2-staging-deploy.yml feeds it
 * evidence files and may apply only when the matching gate returns no defects.
 *
 * It reuses the primitives of the legacy release gate
 * (./union-eyes-deployment-safety.mjs): the ACR attestation shape and
 * canonical JSON. The legacy approval/restored-clone gate does not apply to a
 * fresh synthetic-data staging database and is not invoked here.
 */
import crypto from 'node:crypto'
import reviewedCandidate from './ue-v2-staging-candidate.json' with { type: 'json' }
import { assembleAcrAttestation, canonicalJson } from './union-eyes-deployment-safety.mjs'

export { assembleAcrAttestation }

export const NEW_SUBSCRIPTION_ID = 'd562ba7f-d891-4504-a489-10917c0ebaaf'
export const NEW_TENANT_ID = 'cc15259a-d2bf-421f-8e44-dccf8dc6232a'
export const LEGACY_SUBSCRIPTION_ID = '5d819f33-d16f-429c-a3c0-5b0e94740ba3'
export const STAGING_RESOURCE_GROUP = 'nzila-canada-staging-rg'
export const REGISTRY_NAME = 'nzilaventuresacr'
export const MANIFEST_SCHEMA = 'ue-v2-staging-release-manifest/v1'

const STAGING_APP_IDENTITY_NAME = 'nzila-ue-v2-staging-id'
const ACR_PULL_ROLE_ID = '7f951dda-4ed3-4680-a7ca-43fe172d538d'

/** Images the V2 template consumes; `revisionLabel` marks images built from this repository. */
export const V2_IMAGES = Object.freeze([
  { key: 'app', parameter: 'appImageDigest', repositoryParameter: 'appImageRepository', defaultRepository: 'nzila-os-union-eyes-v2', revisionLabel: true },
  { key: 'clamav', parameter: 'clamavImageDigest', repositoryParameter: 'clamavImageRepository', defaultRepository: 'ue-clamav-http-adapter', revisionLabel: false },
  { key: 'cron', parameter: 'cronImageDigest', repositoryParameter: 'cronImageRepository', defaultRepository: 'ue-cron-curl', revisionLabel: false },
])

/** Test-only bypasses that must never reach a deployed environment. */
export const FORBIDDEN_RUNTIME_FLAGS = Object.freeze([
  'PLAYWRIGHT_TEST_AUTH',
  'UE_E2E_RISK_BYPASS',
  'UNION_EYES_ACCEPTANCE_AUTH_ENABLED',
])

/** what-if change types an apply may carry. Deletes are never applied by this pipeline. */
const ALLOWED_CHANGE_TYPES = new Set(['Create', 'Modify', 'NoChange', 'Ignore', 'Deploy', 'Unsupported'])

const SHA_RE = /^[0-9a-f]{40}$/
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/
const CHANGE_ID_RE = /^CHG-\d{4}-\d{4}$/

// Keep this reviewed binding beside the gate so the workflow's isolated copy
// retains its policy when the application checkout changes. Capture a primitive.
const REVIEWED_CANDIDATE_SOURCE_SHA = reviewedCandidate.schemaVersion === 1
  && reviewedCandidate.changeId === 'CHG-2026-0114'
  && reviewedCandidate.environment === 'STAGING'
  && SHA_RE.test(String(reviewedCandidate.applicationSourceSha ?? ''))
  ? reviewedCandidate.applicationSourceSha : null

function isExactSymbolicRegistryPull(change, registryResourceGroup) {
  if (!registryResourceGroup || change?.changeType !== 'Unsupported') return false
  const registryId = `/subscriptions/${NEW_SUBSCRIPTION_ID}/resourceGroups/${registryResourceGroup}/providers/Microsoft.ContainerRegistry/registries/${REGISTRY_NAME}`
  const identityId = `/subscriptions/${NEW_SUBSCRIPTION_ID}/resourceGroups/${STAGING_RESOURCE_GROUP}/providers/Microsoft.ManagedIdentity/userAssignedIdentities/${STAGING_APP_IDENTITY_NAME}`
  const principalReference = `reference('${identityId}', '2023-01-31').principalId`
  const expectedResourceId = `[extensionResourceId('${registryId}', 'Microsoft.Authorization/roleAssignments', guid('${registryId}', ${principalReference}, '${ACR_PULL_ROLE_ID}'))]`
  const after = change?.after
  const properties = after?.properties
  return (
    String(change?.resourceId ?? '').toLowerCase() === expectedResourceId.toLowerCase()
    && String(after?.id ?? '').toLowerCase() === expectedResourceId.toLowerCase()
    && String(after?.apiVersion ?? '').toLowerCase() === '2022-04-01'
    && String(after?.resourceGroup ?? '').toLowerCase() === registryResourceGroup.toLowerCase()
    && String(after?.type ?? '').toLowerCase() === 'microsoft.authorization/roleassignments'
    && String(properties?.principalId ?? '').toLowerCase() === `[${principalReference}]`.toLowerCase()
    && properties?.principalType === 'ServicePrincipal'
    && String(properties?.roleDefinitionId ?? '').toLowerCase() === `/subscriptions/${NEW_SUBSCRIPTION_ID}/providers/Microsoft.Authorization/roleDefinitions/${ACR_PULL_ROLE_ID}`.toLowerCase()
  )
}

export function sha256Hex(text) {
  return crypto.createHash('sha256').update(text).digest('hex')
}

/**
 * Accepts only a bare `sha256:<64 hex>` digest. Anything that looks like a tag
 * (`:latest`, `repo:tag`, `repo@sha256:...:tag`) is rejected by name so the
 * workflow log says why.
 */
export function digestDefects(name, value) {
  const raw = String(value ?? '').trim()
  if (!raw) return [`DIGEST_MISSING:${name}`]
  if (DIGEST_RE.test(raw)) return []
  if (/^[0-9a-f]{64}$/.test(raw)) return [`DIGEST_PREFIX_MISSING:${name}`]
  if (raw.includes(':') && !raw.startsWith('sha256:')) return [`TAG_REFERENCE_REJECTED:${name}`]
  if (raw.includes('@') || raw.includes('/')) return [`IMAGE_REFERENCE_NOT_DIGEST:${name}`]
  return [`DIGEST_INVALID:${name}`]
}

export function buildReleaseManifest({ sourceSha, registry = REGISTRY_NAME, images, workflowRunId, workflowSha, createdAt }) {
  const manifest = {
    schema: MANIFEST_SCHEMA,
    environment: 'staging',
    subscriptionId: NEW_SUBSCRIPTION_ID,
    resourceGroup: STAGING_RESOURCE_GROUP,
    registry,
    sourceSha,
    workflowSha: workflowSha ?? null,
    workflowRunId: workflowRunId ?? null,
    createdAt: createdAt ?? null,
    images: {},
  }
  for (const image of V2_IMAGES) {
    const entry = images?.[image.key] ?? {}
    manifest.images[image.key] = {
      repository: entry.repository ?? image.defaultRepository,
      digest: entry.digest ?? null,
      reference: `${registry}.azurecr.io/${entry.repository ?? image.defaultRepository}@${entry.digest ?? ''}`,
    }
  }
  return manifest
}

export function manifestFingerprint(manifest) {
  return sha256Hex(canonicalJson(manifest))
}

/** Image source and admitted deployment infrastructure are separate immutable inputs. */
export function infrastructureProvenance({ applicationSourceSha, workflowSha, infrastructureTreeSha, templateSha256 }) {
  for (const value of [applicationSourceSha, workflowSha, infrastructureTreeSha]) if (!/^[a-f0-9]{40}$/.test(value ?? '')) throw new Error('EXACT_INFRASTRUCTURE_PROVENANCE_REQUIRED')
  if (!/^[a-f0-9]{64}$/.test(templateSha256 ?? '')) throw new Error('EXACT_TEMPLATE_HASH_REQUIRED')
  return { schema: 'ue-v2-staging-infrastructure/v1', applicationSourceSha, infrastructureSha: workflowSha, workflowSha, parametersSourceSha: workflowSha, infrastructureTreeSha, templateSha256 }
}

export function releaseManifestDefects(manifest) {
  if (!manifest || typeof manifest !== 'object') return ['RELEASE_MANIFEST_MISSING']
  const defects = []
  if (manifest.schema !== MANIFEST_SCHEMA) defects.push('RELEASE_MANIFEST_SCHEMA')
  if (manifest.environment !== 'staging') defects.push('RELEASE_MANIFEST_NOT_STAGING')
  if (manifest.subscriptionId !== NEW_SUBSCRIPTION_ID) defects.push('RELEASE_MANIFEST_WRONG_SUBSCRIPTION')
  if (manifest.resourceGroup !== STAGING_RESOURCE_GROUP) defects.push('RELEASE_MANIFEST_WRONG_RESOURCE_GROUP')
  if (manifest.registry !== REGISTRY_NAME) defects.push('RELEASE_MANIFEST_WRONG_REGISTRY')
  if (!SHA_RE.test(manifest.sourceSha ?? '')) defects.push('RELEASE_MANIFEST_SOURCE_SHA_INVALID')
  for (const image of V2_IMAGES) {
    const entry = manifest.images?.[image.key]
    if (!entry) {
      defects.push(`RELEASE_MANIFEST_IMAGE_MISSING:${image.key}`)
      continue
    }
    defects.push(...digestDefects(image.key, entry.digest))
    if (!/^[a-z0-9]+(?:[._/-][a-z0-9]+)*$/.test(entry.repository ?? '')) defects.push(`RELEASE_MANIFEST_REPOSITORY_INVALID:${image.key}`)
    if (entry.reference !== `${manifest.registry}.azurecr.io/${entry.repository}@${entry.digest}`) {
      defects.push(`RELEASE_MANIFEST_REFERENCE_NOT_DIGEST_PINNED:${image.key}`)
    }
  }
  return defects
}

/**
 * Each image must exist in the registry under exactly the manifest digest.
 * Images built from this repository must also carry the source SHA as their
 * OCI revision label (the same rule the legacy gate applies).
 */
export function registryAttestationDefects(manifest, attestations) {
  const defects = []
  for (const image of V2_IMAGES) {
    const observed = attestations?.[image.key]
    const name = image.key.toUpperCase()
    if (!observed || observed.source !== 'acr') {
      defects.push(`IMAGE_ATTESTATION_MISSING_${name}`)
      continue
    }
    if (observed.digest !== manifest?.images?.[image.key]?.digest) defects.push(`WRONG_IMAGE_${name}_DIGEST`)
    if (image.revisionLabel) {
      const label = observed.labels?.['org.opencontainers.image.revision']
      if (label !== manifest?.sourceSha) defects.push(`WRONG_IMAGE_${name}_LABEL`)
    }
  }
  return defects
}

/** The deployment parameters handed to `az deployment group what-if|create`. */
export function deploymentParameterDefects(parameters, manifest) {
  const values = parameters?.parameters ?? parameters ?? {}
  const value = (name) => values?.[name]?.value
  const defects = []
  if (value('env') !== 'staging') defects.push('PARAMETERS_ENV_NOT_STAGING')
  const entraClient = value('entraClientId') ?? ''
  const entraTenant = value('entraTenantId') ?? ''
  const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (
    (entraClient !== '' || entraTenant !== '') &&
    (!guid.test(entraClient) || !guid.test(entraTenant))
  ) {
    defects.push('PARAMETERS_ENTRA_IDENTIFIERS_INVALID')
  }
  if (Object.prototype.hasOwnProperty.call(values, 'entraClientSecret'))
    defects.push('PARAMETERS_FILE_CARRIES_SECRET')
  if (Object.prototype.hasOwnProperty.call(values, 'bootstrapInfrastructureOnly') && typeof value('bootstrapInfrastructureOnly') !== 'boolean') {
    defects.push('PARAMETERS_BOOTSTRAP_MODE_NOT_BOOLEAN')
  }
  if (value('acrName') !== REGISTRY_NAME) defects.push('PARAMETERS_WRONG_REGISTRY')
  if (Object.prototype.hasOwnProperty.call(values, 'dbAdminPassword')) defects.push('PARAMETERS_FILE_CARRIES_SECRET')
  for (const image of V2_IMAGES) {
    const expected = manifest?.images?.[image.key]
    if (value(image.parameter) !== expected?.digest) defects.push(`PARAMETERS_DIGEST_MISMATCH:${image.key}`)
    const repository = value(image.repositoryParameter) ?? image.defaultRepository
    if (repository !== expected?.repository) defects.push(`PARAMETERS_REPOSITORY_MISMATCH:${image.key}`)
  }
  const text = JSON.stringify(values)
  for (const flag of FORBIDDEN_RUNTIME_FLAGS) {
    if (text.includes(flag)) defects.push(`FORBIDDEN_RUNTIME_FLAG:${flag}`)
  }
  for (const [name, entry] of Object.entries(values)) {
    if (typeof entry?.value === 'string' && /prod/i.test(entry.value) && /(publicHostName|siteUrl|appDatabaseName|prefix)/.test(name)) {
      defects.push(`PARAMETERS_PRODUCTION_VALUE:${name}`)
    }
  }
  return defects
}

/** Immutable application admission under the approved change record. Operator
 * source is deliberately absent: it is independently bound by package provenance. */
export const STAGING_SOURCE_ADMISSION_PATH = 'ops/change-records/CHG-2026-0114.staging-source-admission.json'
export const STAGING_SOURCE_ADMISSION_SCOPES = Object.freeze({
  ci: { path: '.github/workflows/ci.yml', jobs: ['Lint & Typecheck', 'Unit Tests', 'Build All', 'Contract Tests (Architectural Invariants)'] },
  repositoryFive: { path: '.github/workflows/ue-full-regression.yml', jobs: ['Five Required Repository Checks'] },
  native: { path: '.github/workflows/ue-native-postgres.yml', jobs: ['Canonical current Django + Drizzle PostgreSQL 16', 'Unsupported PostgreSQL 15 canonical-version denial'] },
  managedPreservation: { path: '.github/workflows/ue-v2-staging-forward-upgrade.yml', jobs: ['Native managed upgrade and preservation proof'] },
  servedSource: { path: '.github/workflows/ue-http-runtime.yml', jobs: ['V2 production build, real login, four browser profiles and full casework load', 'Production-build HTTP, cross-tenant and restart QA'] },
  security: { path: '.github/workflows/ue-security-regression.yml', jobs: ['R-51–R-55 CRUD, publication and UI contract'] },
  e2e: { path: '.github/workflows/e2e.yml', jobs: ['E2E · union-eyes'] },
})
/** Existing merge-authority surface, kept separate from the engineering scope
 * proofs above. The real adapter reads these exports from Git C, never main. */
export const STAGING_SOURCE_REQUIRED_CONTEXTS = Object.freeze(["Merge Authority / Lint & Typecheck", "Merge Authority / Unit Tests", "Merge Authority / Schema Integrity", "Merge Authority / PostgreSQL RLS", "Merge Authority / Migration Chain", "Merge Authority / Affected Build", "Merge Authority / Architectural Contracts", "Merge Authority / Repository Inventory", "Merge Authority / Governance Integrity", "Merge Authority / Hash Chain Integrity", "Merge Authority / Operating Layer", "Merge Authority / IaC Security", "Merge Authority / Ops Documentation", "Gitleaks", "TruffleHog OSS", "Docker Secret Policy"])
export const STAGING_SOURCE_SECURITY_CHECKS = Object.freeze([
  { name: 'Security Design Review Required', appId: 15368 },
  { name: 'CodeQL', appId: 57789 },
  { name: 'Analyze (actions)', appId: 15368 },
  { name: 'Analyze (javascript-typescript)', appId: 15368 },
  { name: 'Analyze (python)', appId: 15368 },
])
const admissionContexts = new WeakMap()
const admissionSha = /^[a-f0-9]{64}$/
const runIdentifier = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value)
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const sameKeys = (value, keys) => isRecord(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
/** Exclude only the admission pointer, preventing a circular digest. The actual
 * complete CHG file bytes are separately pinned by operator provenance. */
export function stagingChangeAuthorizationSha256(record) {
  if (!isRecord(record)) throw Error('STAGING_SOURCE_ADMISSION_CHANGE_RECORD_REQUIRED')
  const authorization = { ...record }
  delete authorization.staging_source_admission_ref
  return sha256Hex(canonicalJson(authorization))
}
function admissionArtifactNames(scope, admission) {
  const source = admission.applicationSourceSha, id = admission.ciRunIds?.[scope]
  return ({ ci: [`coverage-reports-${id}-union-eyes`], repositoryFive: [`repository-five-${source}`],
    native: [`ue-native-pg-16-${source}`], managedPreservation: [`ue-forward-upgrade-proof-${id}`],
    servedSource: [`ue-v2-next-engineering-${source}-${admission.ciRunAttempts?.servedSource}`, `ue-http-runtime-${source}`],
    security: [`ue-security-regression-${source}`],
    e2e: [...[1,2,3,4].map(shard => `ue-e2e-worker-${id}-${admission.ciRunAttempts?.e2e}-${shard}`), 'ue-e2e-shard-receipt'] })[scope]
}
function observedArtifactDefects(reference, artifacts, run, scope) {
  const prefix = 'STAGING_SOURCE_ADMISSION_ARTIFACT:' + scope
  if (!isRecord(reference) || !runIdentifier(reference.id) || typeof reference.name !== 'string' || !admissionSha.test(reference.sha256 ?? '')) return [prefix + ':INVALID_REFERENCE']
  const matches = Array.isArray(artifacts) ? artifacts.filter(row => String(row?.id) === reference.id) : []
  if (matches.length !== 1) return [prefix + ':NOT_UNIQUE']
  const artifact = matches[0], created = Date.parse(artifact.created_at), started = Date.parse(run.run_started_at), ended = Date.parse(run.updated_at)
  if (artifact.name !== reference.name || artifact.digest !== 'sha256:' + reference.sha256 || artifact.expired !== false ||
      !Number.isFinite(created) || !Number.isFinite(started) || !Number.isFinite(ended) || created < started || created > ended ||
      (artifact.workflow_run && String(artifact.workflow_run.id) !== String(run.id))) return [prefix + ':METADATA_DIFFERS']
  return []
}
function observedRunDefects(observed, { id, attempt, workflow, jobs, sourceSha, scope }) {
  const defects = [], prefix = 'STAGING_SOURCE_ADMISSION_RUN:' + scope, run = observed?.run
  if (!isRecord(run) || String(run.id) !== id || run.run_attempt !== attempt || run.path !== workflow || run.head_sha !== sourceSha ||
      run.repository?.full_name !== 'anungis437/nzila-os' || run.head_repository?.full_name !== 'anungis437/nzila-os' ||
      run.status !== 'completed' || run.conclusion !== 'success') defects.push(prefix + ':METADATA_DIFFERS')
  for (const name of jobs) {
    const matches = Array.isArray(observed?.jobs) ? observed.jobs.filter(job => job?.name === name) : []
    if (matches.length !== 1 || matches[0].status !== 'completed' || matches[0].conclusion !== 'success' ||
        (matches[0].run_id !== undefined && String(matches[0].run_id) !== id) ||
        (matches[0].head_sha !== undefined && matches[0].head_sha !== sourceSha)) defects.push(prefix + ':REQUIRED_JOB_NOT_PASSED:' + name)
  }
  return defects
}
/** Pure comparison only. Synthetic positive controls prove this comparator;
 * only the CLI/packager's real Git/GitHub observation adapter obtains live facts. */
export function stagingSourceAdmissionDefects(admission, { record, changeId, sourceSha, admissionBytes, admissionPath, observations } = {}) {
  const defects = [], prefix = 'STAGING_SOURCE_ADMISSION'
  const keys = ['schema', 'purpose', 'changeId', 'environment', 'stagingOnly', 'productionAuthorized', 'dataResetAuthorized',
    'applicationSourceSha', 'applicationTreeSha', 'sourcePlanFileSha256', 'sourcePlanDigest', 'applicationImageRef',
    'applicationBuildRunId', 'applicationBuildRunAttempt', 'releaseManifestArtifact', 'approvedChangeRecord', 'ciRunIds', 'ciRunAttempts', 'ciArtifacts']
  if (!sameKeys(admission, keys)) return [prefix + ':EXACT_SCHEMA_REQUIRED']
  if (admission.schema !== 'UE_CHG_STAGING_SOURCE_ADMISSION/1' || admission.purpose !== 'ENGINEERING_QUALIFIED_STAGING_EXECUTION' ||
      admission.changeId !== 'CHG-2026-0114' || changeId !== admission.changeId || admission.environment !== 'STAGING' ||
      admission.stagingOnly !== true || admission.productionAuthorized !== false || admission.dataResetAuthorized !== false) defects.push(prefix + ':SCOPE_INVALID')
  const pointer = record?.staging_source_admission_ref
  if (!sameKeys(pointer, ['path', 'sha256']) || pointer.path !== STAGING_SOURCE_ADMISSION_PATH || admissionPath !== pointer.path ||
      !admissionSha.test(pointer.sha256 ?? '') || !(typeof admissionBytes === 'string' || Buffer.isBuffer(admissionBytes))) defects.push(prefix + ':CHG_REFERENCE_REQUIRED')
  else {
    try {
      if (sha256Hex(admissionBytes) !== pointer.sha256 || canonicalJson(JSON.parse(String(admissionBytes))) !== canonicalJson(admission)) defects.push(prefix + ':CHG_BYTES_MISMATCH')
    } catch { defects.push(prefix + ':CHG_BYTES_MISMATCH') }
  }
  if (!sameKeys(admission.approvedChangeRecord, ['path', 'authorizationSha256']) ||
      admission.approvedChangeRecord.path !== 'ops/change-records/CHG-2026-0114.json' || !isRecord(record) ||
      admission.approvedChangeRecord.authorizationSha256 !== stagingChangeAuthorizationSha256(record)) defects.push(prefix + ':APPROVED_CHG_BINDING_DIFFERS')
  const founder = record?.founder_staging_authorization
  if (record?.change_id !== changeId || record?.environment !== 'STAGING' || record?.service !== 'union-eyes' ||
      record?.status !== 'APPROVED' || record?.approval_status !== 'APPROVED' || founder?.candidate_sha !== sourceSha ||
      founder?.staging_only !== true || founder?.production_authorized !== false || founder?.technical_gates_required !== true ||
      founder?.continuing_qualified_staging_repairs !== true || founder?.finance_implementation_authorized !== false ||
      founder?.live_data_reset_authorized !== false || record?.requested_by !== 'anungis437' || record?.change_type !== 'NORMAL' || record?.risk_level !== 'HIGH' ||
      founder?.mission !== 'UE_V2_ISOLATED_STAGING_QUALIFICATION' || founder?.operating_mode !== 'SOLO_FOUNDER' ||
      founder?.owner_github_login !== 'anungis437' || founder?.alternate_github_login !== 'anungis' ||
      founder?.owner_authorization_ref !== 'ops/change-records/CHG-2026-0114.founder-authorization.md' ||
      founder?.authority_origin !== 'OWNER_DIRECTIVE_IN_CONVERSATION' || founder?.subscription_id !== NEW_SUBSCRIPTION_ID ||
      !Array.isArray(record?.approvers_required) || record.approvers_required.length !== 1 || record.approvers_required[0] !== 'anungis437' ||
      !Array.isArray(record?.approved_by) || record.approved_by.length !== 1 || record.approved_by[0] !== 'anungis437' ||
      !Array.isArray(record?.test_evidence_refs) || !record.test_evidence_refs.includes(founder?.owner_authorization_ref) ||
      (!Array.isArray(record?.linked_commits) || !record.linked_commits.includes(sourceSha))) defects.push(prefix + ':CONDITIONAL_FOUNDER_SCOPE_REQUIRED')
  const application = observations?.application
  if (!SHA_RE.test(sourceSha ?? '') || admission.applicationSourceSha !== sourceSha || !SHA_RE.test(admission.applicationTreeSha ?? '') ||
      !admissionSha.test(admission.sourcePlanFileSha256 ?? '') || !admissionSha.test(admission.sourcePlanDigest ?? '') ||
      application?.sourceSha !== sourceSha || application?.treeSha !== admission.applicationTreeSha ||
      application?.planFileSha256 !== admission.sourcePlanFileSha256 || application?.planDigest !== admission.sourcePlanDigest ||
      application?.mainContained !== true) defects.push(prefix + ':ACTUAL_APPLICATION_SOURCE_DIFFERS')
  if (!/^nzilaventuresacr\.azurecr\.io\/nzila-os-union-eyes-v2@sha256:[a-f0-9]{64}$/.test(admission.applicationImageRef ?? '')) defects.push(prefix + ':IMAGE_NOT_IMMUTABLE')
  const scopes = Object.keys(STAGING_SOURCE_ADMISSION_SCOPES)
  if (![admission.ciRunIds, admission.ciRunAttempts, admission.ciArtifacts].every(value => sameKeys(value, scopes))) defects.push(prefix + ':EXACT_QUALITY_SCOPES_REQUIRED')
  else for (const scope of scopes) {
    const id = admission.ciRunIds[scope], attempt = admission.ciRunAttempts[scope], observed = observations?.runs?.[scope]
    if (!runIdentifier(id) || !Number.isSafeInteger(attempt) || attempt < 1) defects.push(prefix + ':RUN_ID_ATTEMPT_INVALID:' + scope)
    const jobs = [...STAGING_SOURCE_ADMISSION_SCOPES[scope].jobs]
    if (scope === 'e2e') {
      const event = observed?.run?.event
      if (!['pull_request', 'push'].includes(event) || (event === 'push' && observed.run.head_branch !== 'main')) defects.push(prefix + ':E2E_EVENT_INVALID')
      jobs.push(...[1,2,3,4].map(shard => `${event === 'pull_request' ? 'UE PR E2E worker' : 'UE E2E worker'} (${shard}/4)`))
    }
    defects.push(...observedRunDefects(observed, { id, attempt, workflow: STAGING_SOURCE_ADMISSION_SCOPES[scope].path,
      jobs, sourceSha, scope }))
    const references = admission.ciArtifacts[scope], wanted = admissionArtifactNames(scope, admission)
    if (!Array.isArray(references) || references.length !== wanted.length ||
        references.some(reference => !sameKeys(reference, ['id', 'name', 'sha256'])) ||
        references.map(reference => reference.name).sort().join('\0') !== [...wanted].sort().join('\0') ||
        new Set(references.map(reference => reference.id)).size !== references.length) defects.push(prefix + ':EXACT_ARTIFACT_SCOPES_REQUIRED:' + scope)
    else for (const reference of references) defects.push(...observedArtifactDefects(reference, observed?.artifacts, observed?.run ?? {}, scope))
  }
  const five = observations?.repositoryFiveReceipt, checkNames = ['lint', 'typecheck', 'test-fast', 'validate-docs', 'governance-audit']
  if (five?.kind !== 'FIVE_REQUIRED_REPOSITORY_CHECKS' || five?.sourceSha !== sourceSha || String(five?.runId) !== admission.ciRunIds?.repositoryFive ||
      Number(five?.runAttempt) !== admission.ciRunAttempts?.repositoryFive || five?.finished !== true || five?.allPassed !== true ||
      !Array.isArray(five?.unexpectedSourceChanges) || five.unexpectedSourceChanges.length || !Array.isArray(five?.checks) ||
      five.checks.length !== 5 || five.checks.map(check => check?.name).sort().join('\0') !== [...checkNames].sort().join('\0') ||
      five.checks.some(check => !isRecord(check) || check.status !== 'PASSED' || check.exitCode !== 0 || !admissionSha.test(check.logSha256 ?? '') ||
        observations?.repositoryFiveLogSha256?.[check.name] !== check.logSha256)) defects.push(prefix + ':REPOSITORY_FIVE_NOT_PROVEN')
  const engineering = observations?.servedSourceEngineering, verified = engineering?.verification, expected = engineering?.expected
  if (verified?.status !== 'PASS_REQUIRED_ENGINEERING_COMPONENTS' || verified?.sourceSha !== sourceSha ||
      verified?.rawCliExitCode !== 1 || verified?.globalAcceptanceStatus !== 'HTTP_SMOKE_PASS_FINAL_ACCEPTANCE_NOT_PROVEN' ||
      verified?.stagingAcceptance !== 'NOT_PROVEN' || verified?.productionDeployment !== false ||
      verified?.executionId !== expected?.executionId || expected?.sourceSha !== sourceSha ||
      expected?.sourcePlanDigest !== admission.sourcePlanDigest || expected?.sourcePlanFileSha256 !== admission.sourcePlanFileSha256 ||
      !admissionSha.test(expected?.boundarySourceDigest ?? '') || !admissionSha.test(engineering?.componentReceiptSha256 ?? '') ||
      !admissionSha.test(engineering?.rawArtifactsIndexSha256 ?? '')) defects.push(prefix + ':SERVED_ENGINEERING_NOT_PROVEN')
  // The trusted adapter executes the existing four-shard oracle on downloaded
  // worker files. Compare its complete output with the real aggregate artifact;
  // HTTP smoke/navigation cannot substitute for this full E2E cohort.
  const e2e = observations?.e2eReceipt, e2eWorkers = observations?.e2eWorkerReceipts
  const e2eMode = observations?.runs?.e2e?.run?.event === 'pull_request' ? 'synthetic-pr' : 'canonical-main'
  if (!sameKeys(e2e, ['version','kind','repository','headSha','headTree','runId','runAttempt','mode','status','workers']) ||
      e2e.version !== 1 || e2e.kind !== 'ue-e2e-aggregate' || e2e.repository !== 'anungis437/nzila-os' ||
      e2e.headSha !== sourceSha || e2e.headTree !== admission.applicationTreeSha || String(e2e.runId) !== admission.ciRunIds?.e2e ||
      e2e.runAttempt !== admission.ciRunAttempts?.e2e || e2e.mode !== e2eMode || e2e.status !== 'success' ||
      !Array.isArray(e2eWorkers) || e2eWorkers.length !== 4 || !Array.isArray(e2e.workers) || e2e.workers.length !== 4 ||
      new Set(e2eWorkers.map(worker => worker?.shard)).size !== 4 ||
      e2eWorkers.some(worker => ![1,2,3,4].includes(worker?.shard) || worker?.kind !== 'ue-e2e-worker' || worker?.status !== 'success' ||
        worker?.headSha !== sourceSha || worker?.headTree !== admission.applicationTreeSha || worker?.runId !== e2e.runId ||
        worker?.runAttempt !== e2e.runAttempt || worker?.mode !== e2eMode || worker?.outcomes?.job !== 'success' ||
        worker?.outcomes?.build !== 'success' || worker?.outcomes?.playwright !== 'success' ||
        worker?.outcomes?.performance !== (e2eMode === 'synthetic-pr' && worker?.shard === 1 ? 'success' : 'not-required')) ||
      canonicalJson(e2e) !== canonicalJson(observations?.e2eVerification) ||
      canonicalJson(e2e.workers) !== canonicalJson([...e2eWorkers].sort((left,right) => left.shard - right.shard))) defects.push(prefix + ':FOUR_SHARD_E2E_NOT_PROVEN')
  const sourceChecks = observations?.sourceChecks
  const required = sourceChecks?.requiredContexts
  if (sourceChecks?.sourceSha !== sourceSha || !Array.isArray(required) || required.length !== 16 || new Set(required).size !== 16 ||
      !STAGING_SOURCE_REQUIRED_CONTEXTS.every(name => required.includes(name)) || !Array.isArray(sourceChecks?.checkRuns) ||
      !Array.isArray(sourceChecks?.statuses)) defects.push(prefix + ':ACTUAL_CHECK_SURFACE_REQUIRED')
  else for (const policy of [...STAGING_SOURCE_REQUIRED_CONTEXTS.map(name => ({ name, appId: 15368 })), ...STAGING_SOURCE_SECURITY_CHECKS]) {
    const candidates = sourceChecks.checkRuns.filter(check => check?.name === policy.name && check?.head_sha === sourceSha && check?.app?.id === policy.appId)
      .sort((left,right) => Date.parse(right.started_at ?? right.completed_at) - Date.parse(left.started_at ?? left.completed_at) || Number(right.id) - Number(left.id))
    const check = candidates[0]
    if (!check || !runIdentifier(String(check.id)) || !Number.isFinite(Date.parse(check.started_at)) ||
        !Number.isFinite(Date.parse(check.completed_at)) || check.status !== 'completed' || check.conclusion !== 'success')
      defects.push(prefix + ':APPLICABLE_CHECK_NOT_PASSED:' + policy.name)
    // A status never grants authority or replaces the provider-bound check. A
    // newer relevant failed/pending status cannot be hidden behind an old pass.
    const status = sourceChecks.statuses.filter(row => row?.context === policy.name)
      .sort((left,right) => Date.parse(right.updated_at) - Date.parse(left.updated_at) || Number(right.id) - Number(left.id))[0]
    if (status && (!Number.isFinite(Date.parse(status.updated_at)) || (status.sha !== undefined && status.sha !== sourceSha) ||
        ((!check || Date.parse(status.updated_at) >= Date.parse(check.completed_at ?? check.started_at)) && status.state !== 'success')))
      defects.push(prefix + ':APPLICABLE_STATUS_NOT_PASSED:' + policy.name)
  }
  const runIds = [...scopes.map(scope => admission.ciRunIds?.[scope]), admission.applicationBuildRunId]
  if (new Set(runIds).size !== scopes.length + 1) defects.push(prefix + ':RUN_IDS_NOT_DISTINCT')
  const build = observations?.runs?.build, manifest = observations?.releaseManifest, releaseArtifact = admission.releaseManifestArtifact
  if (!runIdentifier(admission.applicationBuildRunId) || !Number.isSafeInteger(admission.applicationBuildRunAttempt) || admission.applicationBuildRunAttempt < 1 ||
      observations?.buildWorkflowMainContained !== true || !SHA_RE.test(build?.run?.head_sha ?? '')) defects.push(prefix + ':BUILD_BINDING_INVALID')
  defects.push(...observedRunDefects(build, { id: admission.applicationBuildRunId, attempt: admission.applicationBuildRunAttempt,
    workflow: '.github/workflows/ue-v2-staging-build.yml', jobs: ['UE V2 Staging Build · Plan', 'UE V2 Staging Build · Build, push, manifest'],
    sourceSha: build?.run?.head_sha, scope: 'build' }))
  if (!sameKeys(releaseArtifact, ['id', 'name', 'sha256', 'manifestFileSha256']) || releaseArtifact.name !== 'ue-v2-staging-release-manifest-' + sourceSha ||
      !admissionSha.test(releaseArtifact.manifestFileSha256 ?? '') || observations?.releaseManifestFileSha256 !== releaseArtifact.manifestFileSha256) defects.push(prefix + ':RELEASE_ARTIFACT_BINDING_DIFFERS')
  else defects.push(...observedArtifactDefects(releaseArtifact, build?.artifacts, build?.run ?? {}, 'build'))
  if (releaseManifestDefects(manifest).length || manifest?.sourceSha !== sourceSha || manifest?.workflowSha !== build?.run?.head_sha ||
      String(manifest?.workflowRunId) !== admission.applicationBuildRunId || manifest?.images?.app?.reference !== admission.applicationImageRef) defects.push(prefix + ':RELEASE_MANIFEST_DIFFERS')
  return [...new Set(defects)]
}
/** Opaque in-process context; a serialized object or boolean cannot authorize a source. */
export function issueStagingSourceAdmission(admission, options) {
  const defects = stagingSourceAdmissionDefects(admission, options)
  if (defects.length) throw Error('STAGING_SOURCE_ADMISSION_REFUSED:' + defects.join(';'))
  const context = Object.freeze({ schema: 'UE_ISSUED_CHG_STAGING_SOURCE_ADMISSION/1', changeId: admission.changeId,
    applicationSourceSha: admission.applicationSourceSha, applicationTreeSha: admission.applicationTreeSha,
    sourcePlanFileSha256: admission.sourcePlanFileSha256, sourcePlanDigest: admission.sourcePlanDigest,
    applicationImageRef: admission.applicationImageRef, admissionSha256: sha256Hex(options.admissionBytes) })
  admissionContexts.set(context, { changeId: options.changeId, sourceSha: options.sourceSha,
    authorizationSha256: stagingChangeAuthorizationSha256(options.record), reference: canonicalJson(options.record.staging_source_admission_ref) })
  return context
}
function issuedAdmissionMatches(context, record, changeId, sourceSha) {
  const issued = context && admissionContexts.get(context)
  return Boolean(issued && issued.changeId === changeId && issued.sourceSha === sourceSha &&
    issued.authorizationSha256 === stagingChangeAuthorizationSha256(record) && issued.reference === canonicalJson(record.staging_source_admission_ref))
}

/**
 * Change record gate for an apply. Stricter than validate-change-window.ts:
 * the record is named by the operator, must be a Union Eyes STAGING record,
 * approved, inside its window, and must link the exact source SHA.
 */
export function changeRecordDefects(record, { changeId, sourceSha, nowMs, sourceAdmissionContext }) {
  if (!CHANGE_ID_RE.test(String(changeId ?? ''))) return ['CHANGE_RECORD_ID_INVALID']
  if (!record || typeof record !== 'object') return ['CHANGE_RECORD_MISSING']
  const defects = []
  if (record.change_id !== changeId) defects.push('CHANGE_RECORD_ID_MISMATCH')
  if (record.service !== 'union-eyes') defects.push('CHANGE_RECORD_WRONG_SERVICE')
  if (record.environment !== 'STAGING') defects.push('CHANGE_RECORD_WRONG_ENVIRONMENT')
  if (record.approval_status !== 'APPROVED' || record.status !== 'APPROVED') defects.push('CHANGE_RECORD_NOT_APPROVED')
  const required = Array.isArray(record.approvers_required) ? record.approvers_required : []
  const approved = Array.isArray(record.approved_by) ? record.approved_by : []
  if (required.length === 0 || required.some((role) => !approved.includes(role))) defects.push('CHANGE_RECORD_APPROVALS_MISSING')
  const admissionRequired = Object.hasOwn(record, 'staging_source_admission_ref')
  const admissionValid = issuedAdmissionMatches(sourceAdmissionContext, record, changeId, sourceSha)
  if (admissionRequired && !admissionValid) defects.push('STAGING_SOURCE_ADMISSION_CONTEXT_REQUIRED')
  if (sourceAdmissionContext && !admissionValid) defects.push('STAGING_SOURCE_ADMISSION_CONTEXT_UNISSUED')
  const continuedQualifiedScope = admissionValid && record.founder_staging_authorization?.continuing_qualified_staging_repairs === true
  const start = Date.parse(record.implementation_window_start ?? '')
  const end = Date.parse(record.implementation_window_end ?? '')
  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(nowMs) || nowMs < start || (nowMs > end && !continuedQualifiedScope)) {
    defects.push('CHANGE_RECORD_OUTSIDE_WINDOW')
  }
  // Founder authorization is operationally sufficient for this narrowly scoped
  // staging change, not independent human review or technical release proof.
  const founder = record.founder_staging_authorization
  if (founder) {
    const valid =
      record.change_id === 'CHG-2026-0114' &&
      record.service === 'union-eyes' &&
      record.environment === 'STAGING' &&
      record.change_type === 'NORMAL' &&
      record.risk_level === 'HIGH' &&
      record.requested_by === 'anungis437' &&
      founder.mission === 'UE_V2_ISOLATED_STAGING_QUALIFICATION' &&
      founder.operating_mode === 'SOLO_FOUNDER' &&
      founder.owner_github_login === 'anungis437' &&
      founder.alternate_github_login === 'anungis' &&
      founder.owner_authorization_ref === 'ops/change-records/CHG-2026-0114.founder-authorization.md' &&
      founder.authority_origin === 'OWNER_DIRECTIVE_IN_CONVERSATION' &&
      founder.subscription_id === NEW_SUBSCRIPTION_ID &&
      (admissionRequired ? admissionValid && founder.candidate_sha === sourceSha : founder.candidate_sha === REVIEWED_CANDIDATE_SOURCE_SHA) &&
      founder.staging_only === true &&
      founder.production_authorized === false &&
      founder.technical_gates_required === true &&
      required.length === 1 && required[0] === 'anungis437' &&
      approved.length === 1 && approved[0] === 'anungis437' &&
      Array.isArray(record.test_evidence_refs) &&
      record.test_evidence_refs.includes(founder.owner_authorization_ref) &&
      record.approval_status === 'APPROVED' &&
      record.status === 'APPROVED'
    if (!valid) defects.push('FOUNDER_STAGING_AUTHORIZATION_INVALID')
  }
  const commits = Array.isArray(record.linked_commits) ? record.linked_commits : []
  if (!SHA_RE.test(String(sourceSha ?? '')) || !commits.includes(sourceSha)) defects.push('CHANGE_RECORD_SOURCE_SHA_NOT_LINKED')
  if (founder && founder.candidate_sha !== sourceSha) defects.push('FOUNDER_STAGING_CANDIDATE_MISMATCH')
  return defects
}

function changeList(whatIf) {
  if (Array.isArray(whatIf?.changes)) return whatIf.changes
  if (Array.isArray(whatIf?.properties?.changes)) return whatIf.properties.changes
  return null
}

/**
 * Scope rules for the `az deployment group what-if --result-format FullResourcePayloads -o json`
 * output. Changes must stay in the staging resource group of the new
 * subscription; the only cross-group change allowed is the AcrPull role
 * assignment the template places on the shared registry. Deletes are refused.
 */
export function whatIfDefects(whatIf, { registryResourceGroup } = {}) {
  const changes = changeList(whatIf)
  if (!changes) return ['WHAT_IF_OUTPUT_INVALID']
  if (whatIf?.status && whatIf.status !== 'Succeeded') return ['WHAT_IF_NOT_SUCCEEDED']
  const defects = []
  const subPrefix = `/subscriptions/${NEW_SUBSCRIPTION_ID}/`.toLowerCase()
  const stagingPrefix = `${subPrefix}resourcegroups/${STAGING_RESOURCE_GROUP}/`.toLowerCase()
  const registryId = registryResourceGroup
    ? `${subPrefix}resourcegroups/${registryResourceGroup}/providers/microsoft.containerregistry/registries/${REGISTRY_NAME}/`.toLowerCase()
    : null
  for (const change of changes) {
    const id = String(change?.resourceId ?? '').toLowerCase()
    const type = change?.changeType
    if (!ALLOWED_CHANGE_TYPES.has(type)) defects.push(`WHAT_IF_CHANGE_TYPE_REFUSED:${type}:${change?.resourceId}`)
    if (isExactSymbolicRegistryPull(change, registryResourceGroup)) continue
    if (!id.startsWith(subPrefix)) {
      defects.push(`WHAT_IF_OUTSIDE_SUBSCRIPTION:${change?.resourceId}`)
      continue
    }
    if (id.startsWith(stagingPrefix)) continue
    if (type === 'NoChange' || type === 'Ignore') continue
    const isRegistryPull = registryId && id.startsWith(registryId) && id.includes('/providers/microsoft.authorization/roleassignments/')
    if (!isRegistryPull) defects.push(`WHAT_IF_OUTSIDE_STAGING_RESOURCE_GROUP:${change?.resourceId}`)
  }
  return defects
}

/**
 * The reviewed what-if and the fresh what-if taken by the apply job must
 * describe the same change set; otherwise the environment drifted after
 * review and the apply refuses.
 */
export function whatIfFingerprint(whatIf) {
  const changes = changeList(whatIf) ?? []
  const summary = changes
    .map((change) => `${String(change?.resourceId ?? '').toLowerCase()}|${change?.changeType}`)
    .sort()
  return sha256Hex(summary.join('\n'))
}

export function subscriptionDefects(account) {
  const defects = []
  if (account?.id !== NEW_SUBSCRIPTION_ID) defects.push('WRONG_SUBSCRIPTION')
  if (account?.tenantId !== NEW_TENANT_ID) defects.push('WRONG_TENANT')
  return defects
}
