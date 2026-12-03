import assert from 'node:assert/strict'
import { spawnSync, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createWorkerReceipt, validateShardReceipts } from '../../ci/ue-e2e-shard-receipts.mjs'
import { fileURLToPath } from 'node:url'
import {
  NEW_SUBSCRIPTION_ID,
  NEW_TENANT_ID,
  LEGACY_SUBSCRIPTION_ID,
  buildReleaseManifest,
  infrastructureProvenance,
  changeRecordDefects,
  stagingSourceAdmissionDefects,
  stagingChangeAuthorizationSha256,
  issueStagingSourceAdmission,
  STAGING_SOURCE_ADMISSION_PATH,
  STAGING_SOURCE_ADMISSION_SCOPES,
  STAGING_SOURCE_REQUIRED_CONTEXTS,
  STAGING_SOURCE_SECURITY_CHECKS,
  sha256Hex,
  deploymentParameterDefects,
  digestDefects,
  registryAttestationDefects,
  releaseManifestDefects,
  subscriptionDefects,
  whatIfDefects,
  whatIfFingerprint,
} from './union-eyes-v2-staging-release.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
// Historical6a60 control only: exact published CHG bytes from Git2ff, not a
// current candidate approval or a fresh staging GO claim.
const HISTORICAL_CHG_ORIGIN = Object.freeze({ commit: '2ff517e249e8804457401c55c2e598a713a21c12',
  path: 'ops/change-records/CHG-2026-0114.json', sha256: '219a87576364559acf60026da84de37573d08cc1fc291e76c5ba58bd7d31f8d5' })
function historicalFounderRecord() {
  const bytes = fs.readFileSync(new URL('./fixtures/CHG-2026-0114.6a60-historical.json', import.meta.url))
  assert.equal(sha256Hex(bytes), HISTORICAL_CHG_ORIGIN.sha256)
  return JSON.parse(bytes.toString('utf8'))
}
const SHA = 'a'.repeat(40)
const D = (c) => `sha256:${c.repeat(64)}`
const STAGING = `/subscriptions/${NEW_SUBSCRIPTION_ID}/resourceGroups/nzila-canada-staging-rg`
const REGISTRY = `/subscriptions/${NEW_SUBSCRIPTION_ID}/resourceGroups/nzila-canada-prod-rg/providers/Microsoft.ContainerRegistry/registries/nzilaventuresacr`

test('deployment provenance separately binds immutable image source and every admitted infrastructure module', () => {
  const input = { applicationSourceSha: SHA, workflowSha: 'b'.repeat(40), infrastructureTreeSha: 'c'.repeat(40), templateSha256: 'd'.repeat(64) }
  const result = infrastructureProvenance(input)
  assert.equal(result.applicationSourceSha, SHA)
  assert.equal(result.infrastructureSha, input.workflowSha)
  assert.equal(result.parametersSourceSha, input.workflowSha)
  assert.equal(result.infrastructureTreeSha, input.infrastructureTreeSha)
  for (const field of Object.keys(input)) assert.throws(() => infrastructureProvenance({ ...input, [field]: 'main' }))
  const workflow = fs.readFileSync(path.join(REPO, '.github/workflows/ue-v2-staging-deploy.yml'), 'utf8')
  assert.match(workflow, /git worktree add --detach "\$SRC" "\$GITHUB_SHA"/)
  assert.equal((workflow.match(/verify-ue-v2-staging-infrastructure.mjs --verify/g) ?? []).length, 2)
  assert(!workflow.includes('source/$TEMPLATE'))
})

test('real Git provenance admits a separate infrastructure commit and refuses a changed module even when main template is unchanged', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ue-infrastructure-provenance-'))
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  try {
    git('init', '-q'); git('config', 'user.name', 'Synthetic provenance fixture'); git('config', 'user.email', 'synthetic@example.invalid')
    fs.writeFileSync(path.join(directory, 'application.txt'), 'qualified immutable application')
    git('add', '.'); git('commit', '-qm', 'application source')
    const source = git('rev-parse', 'HEAD')
    const infra = path.join(directory, 'infrastructure/bicep/ue-v2')
    fs.mkdirSync(path.join(infra, 'modules'), { recursive: true })
    fs.writeFileSync(path.join(infra, 'main.bicep'), '// immutable main template')
    const moduleFile = path.join(infra, 'modules/alerts.bicep'); fs.writeFileSync(moduleFile, '// admitted alert correction')
    git('add', '.'); git('commit', '-qm', 'separate infrastructure correction')
    const workflow = git('rev-parse', 'HEAD'), receipt = path.join(directory, 'provenance.json')
    const run = (operation, changes = {}) => spawnSync(process.execPath, [path.join(REPO, 'tooling/scripts/verify-ue-v2-staging-infrastructure.mjs'), operation, receipt], { cwd: directory, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/heads/main', SOURCE_SHA: source, GITHUB_SHA: workflow, TEMPLATE: 'infrastructure/bicep/ue-v2/main.bicep', ...changes } })
    assert.equal(run('--record').status, 0); assert.equal(run('--verify').status, 0)
    assert.notEqual(run('--verify', { GITHUB_SHA: source }).status, 0)
    fs.writeFileSync(moduleFile, '// unreviewed module mutation; unchanged main template')
    assert.notEqual(run('--verify').status, 0)
    const actual = JSON.parse(fs.readFileSync(receipt, 'utf8'))
    assert.equal(actual.applicationSourceSha, source); assert.equal(actual.infrastructureSha, workflow)
  } finally { fs.rmSync(directory, { recursive: true, force: true }) }
})

function manifest() {
  return buildReleaseManifest({ sourceSha: SHA, images: { app: { digest: D('1') }, clamav: { digest: D('2') }, cron: { digest: D('3') } } })
}

function parameters(overrides = {}) {
  return {
    parameters: {
      env: { value: 'staging' },
      acrName: { value: 'nzilaventuresacr' },
      appImageDigest: { value: D('1') },
      clamavImageDigest: { value: D('2') },
      cronImageDigest: { value: D('3') },
      publicHostName: { value: 'staging-app.unioneyes.app' },
      ...overrides,
    },
  }
}

function record(overrides = {}) {
  return {
    change_id: 'CHG-2026-0200',
    service: 'union-eyes',
    environment: 'STAGING',
    approval_status: 'APPROVED',
    status: 'APPROVED',
    approvers_required: ['service_owner'],
    approved_by: ['service_owner'],
    implementation_window_start: '2026-11-01T00:00:00Z',
    implementation_window_end: '2026-11-30T00:00:00Z',
    linked_commits: [SHA],
    ...overrides,
  }
}

test('digests are the only accepted image references', () => {
  assert.deepEqual(digestDefects('app', D('f')), [])
  assert.deepEqual(digestDefects('app', 'latest'), ['DIGEST_INVALID:app'])
  assert.deepEqual(digestDefects('app', 'nzila-os-union-eyes-v2:staging'), ['TAG_REFERENCE_REJECTED:app'])
  assert.deepEqual(digestDefects('app', `repo@${D('f')}`), ['TAG_REFERENCE_REJECTED:app'])
  assert.deepEqual(digestDefects('app', 'f'.repeat(64)), ['DIGEST_PREFIX_MISSING:app'])
  assert.deepEqual(digestDefects('app', ''), ['DIGEST_MISSING:app'])
})

test('a complete digest manifest passes; a tag anywhere fails', () => {
  assert.deepEqual(releaseManifestDefects(manifest()), [])
  const tagged = buildReleaseManifest({ sourceSha: SHA, images: { app: { digest: 'v2-staging' }, clamav: { digest: D('2') }, cron: { digest: D('3') } } })
  assert.ok(releaseManifestDefects(tagged).includes('DIGEST_INVALID:app'))
  const wrongEnv = { ...manifest(), environment: 'prod' }
  assert.ok(releaseManifestDefects(wrongEnv).includes('RELEASE_MANIFEST_NOT_STAGING'))
  const legacy = { ...manifest(), subscriptionId: LEGACY_SUBSCRIPTION_ID }
  assert.ok(releaseManifestDefects(legacy).includes('RELEASE_MANIFEST_WRONG_SUBSCRIPTION'))
  assert.ok(releaseManifestDefects({ ...manifest(), registry: 'nzilacanadaacr' }).includes('RELEASE_MANIFEST_WRONG_REGISTRY'))
})

test('registry attestation must match digest and the app revision label', () => {
  const m = manifest()
  const att = (digest, revision) => ({ source: 'acr', digest, tags: [], labels: revision ? { 'org.opencontainers.image.revision': revision } : {} })
  assert.deepEqual(registryAttestationDefects(m, { app: att(D('1'), SHA), clamav: att(D('2')), cron: att(D('3')) }), [])
  assert.deepEqual(registryAttestationDefects(m, { app: att(D('9'), SHA), clamav: att(D('2')), cron: att(D('3')) }), ['WRONG_IMAGE_APP_DIGEST'])
  assert.deepEqual(registryAttestationDefects(m, { app: att(D('1'), 'b'.repeat(40)), clamav: att(D('2')), cron: att(D('3')) }), ['WRONG_IMAGE_APP_LABEL'])
  assert.deepEqual(registryAttestationDefects(m, { app: att(D('1'), SHA), clamav: att(D('2')) }), ['IMAGE_ATTESTATION_MISSING_CRON'])
})

test('deployment parameters must be staging, digest-bound and free of test bypasses', () => {
  const m = manifest()
  assert.deepEqual(deploymentParameterDefects(parameters(), m), [])
  assert.ok(deploymentParameterDefects(parameters({ env: { value: 'prod' } }), m).includes('PARAMETERS_ENV_NOT_STAGING'))
  assert.ok(deploymentParameterDefects(parameters({ appImageDigest: { value: D('9') } }), m).includes('PARAMETERS_DIGEST_MISMATCH:app'))
  assert.ok(deploymentParameterDefects(parameters({ dbAdminPassword: { value: 'x' } }), m).includes('PARAMETERS_FILE_CARRIES_SECRET'))
  assert.ok(deploymentParameterDefects(parameters({ publicHostName: { value: 'prod.unioneyes.app' } }), m).includes('PARAMETERS_PRODUCTION_VALUE:publicHostName'))
  for (const flag of ['PLAYWRIGHT_TEST_AUTH', 'UE_E2E_RISK_BYPASS', 'UNION_EYES_ACCEPTANCE_AUTH_ENABLED']) {
    const p = parameters({ extraEnv: { value: [{ name: flag, value: 'true' }] } })
    assert.ok(deploymentParameterDefects(p, m).includes(`FORBIDDEN_RUNTIME_FLAG:${flag}`), flag)
  }
})

test('Entra identifiers must be a complete pair and credentials stay out of parameters', () => {
  const m = manifest()
  const client = { value: 'c0a29862-9432-4b54-bb25-796ff987091f' }
  const tenant = { value: '5082b8be-b04d-4a13-b61c-b6397670177b' }
  assert.deepEqual(
    deploymentParameterDefects(parameters({ entraClientId: client, entraTenantId: tenant }), m),
    [],
  )
  for (const invalid of [
    { entraClientId: client },
    { entraTenantId: tenant },
    { entraClientId: client, entraTenantId: { value: 'common' } },
  ]) {
    assert.ok(
      deploymentParameterDefects(parameters(invalid), m).includes(
        'PARAMETERS_ENTRA_IDENTIFIERS_INVALID',
      ),
    )
  }
  assert.ok(
    deploymentParameterDefects(
      parameters({
        entraClientId: client,
        entraTenantId: tenant,
        entraClientSecret: { value: 'must-not-be-in-source' },
      }),
      m,
    ).includes('PARAMETERS_FILE_CARRIES_SECRET'),
  )
})

test('infrastructure bootstrap requires an explicit boolean and retains staging and digest gates', () => {
  const m = manifest()
  for (const value of [true, false]) {
    assert.deepEqual(deploymentParameterDefects(parameters({ bootstrapInfrastructureOnly: { value } }), m), [])
  }
  for (const value of ['false', 'true', 0, null]) {
    assert.ok(deploymentParameterDefects(parameters({ bootstrapInfrastructureOnly: { value } }), m).includes('PARAMETERS_BOOTSTRAP_MODE_NOT_BOOLEAN'))
  }
  assert.ok(deploymentParameterDefects(parameters({ bootstrapInfrastructureOnly: { value: true }, env: { value: 'prod' } }), m).includes('PARAMETERS_ENV_NOT_STAGING'))
  assert.ok(deploymentParameterDefects(parameters({ bootstrapInfrastructureOnly: { value: true }, appImageDigest: { value: D('9') } }), m).includes('PARAMETERS_DIGEST_MISMATCH:app'))
})

test('change record must be a named, approved, in-window UE staging record linking the SHA', () => {
  const now = Date.parse('2026-11-04T12:00:00Z')
  assert.deepEqual(changeRecordDefects(record(), { changeId: 'CHG-2026-0200', sourceSha: SHA, nowMs: now }), [])
  assert.deepEqual(changeRecordDefects(record(), { changeId: '', sourceSha: SHA, nowMs: now }), ['CHANGE_RECORD_ID_INVALID'])
  assert.deepEqual(changeRecordDefects(null, { changeId: 'CHG-2026-0200', sourceSha: SHA, nowMs: now }), ['CHANGE_RECORD_MISSING'])
  assert.ok(changeRecordDefects(record({ environment: 'PROD' }), { changeId: 'CHG-2026-0200', sourceSha: SHA, nowMs: now }).includes('CHANGE_RECORD_WRONG_ENVIRONMENT'))
  assert.ok(changeRecordDefects(record({ service: 'web' }), { changeId: 'CHG-2026-0200', sourceSha: SHA, nowMs: now }).includes('CHANGE_RECORD_WRONG_SERVICE'))
  assert.ok(changeRecordDefects(record({ approval_status: 'PENDING' }), { changeId: 'CHG-2026-0200', sourceSha: SHA, nowMs: now }).includes('CHANGE_RECORD_NOT_APPROVED'))
  assert.ok(changeRecordDefects(record({ approved_by: [] }), { changeId: 'CHG-2026-0200', sourceSha: SHA, nowMs: now }).includes('CHANGE_RECORD_APPROVALS_MISSING'))
  assert.ok(changeRecordDefects(record(), { changeId: 'CHG-2026-0200', sourceSha: SHA, nowMs: Date.parse('2026-12-04T00:00:00Z') }).includes('CHANGE_RECORD_OUTSIDE_WINDOW'))
  assert.ok(changeRecordDefects(record({ linked_commits: [] }), { changeId: 'CHG-2026-0200', sourceSha: SHA, nowMs: now }).includes('CHANGE_RECORD_SOURCE_SHA_NOT_LINKED'))
})

test('what-if stays in the staging group; only the registry AcrPull assignment may cross groups', () => {
  const ok = {
    status: 'Succeeded',
    changes: [
      { resourceId: `${STAGING}/providers/Microsoft.App/containerApps/nzila-ue-v2-staging-app`, changeType: 'Create' },
      { resourceId: `${REGISTRY}/providers/Microsoft.Authorization/roleAssignments/abc`, changeType: 'Create' },
      { resourceId: `/subscriptions/${NEW_SUBSCRIPTION_ID}/resourceGroups/nzila-canada-prod-rg/providers/Microsoft.OperationalInsights/workspaces/nzila-canada-prod-law`, changeType: 'NoChange' },
    ],
  }
  assert.deepEqual(whatIfDefects(ok, { registryResourceGroup: 'nzila-canada-prod-rg' }), [])
  const deletes = { changes: [{ resourceId: `${STAGING}/providers/Microsoft.KeyVault/vaults/kv`, changeType: 'Delete' }] }
  assert.equal(whatIfDefects(deletes, {})[0].startsWith('WHAT_IF_CHANGE_TYPE_REFUSED:Delete'), true)
  const prodWrite = { changes: [{ resourceId: `/subscriptions/${NEW_SUBSCRIPTION_ID}/resourceGroups/nzila-canada-prod-rg/providers/Microsoft.App/containerApps/nzila-os-web-prod`, changeType: 'Modify' }] }
  assert.equal(whatIfDefects(prodWrite, { registryResourceGroup: 'nzila-canada-prod-rg' })[0].startsWith('WHAT_IF_OUTSIDE_STAGING_RESOURCE_GROUP'), true)
  const legacy = { changes: [{ resourceId: `/subscriptions/${LEGACY_SUBSCRIPTION_ID}/resourceGroups/nzila-canada-staging-rg/x`, changeType: 'Create' }] }
  assert.equal(whatIfDefects(legacy, {})[0].startsWith('WHAT_IF_OUTSIDE_SUBSCRIPTION'), true)
  assert.deepEqual(whatIfDefects({}, {}), ['WHAT_IF_OUTPUT_INVALID'])
  assert.deepEqual(whatIfDefects({ status: 'Failed', changes: [] }, {}), ['WHAT_IF_NOT_SUCCEEDED'])
})

test('what-if accepts only the exact symbolic AcrPull assignment Azure emits for a new identity', () => {
  const registryId = `/subscriptions/${NEW_SUBSCRIPTION_ID}/resourceGroups/nzila-canada-prod-rg/providers/Microsoft.ContainerRegistry/registries/nzilaventuresacr`
  const identityId = `/subscriptions/${NEW_SUBSCRIPTION_ID}/resourceGroups/nzila-canada-staging-rg/providers/Microsoft.ManagedIdentity/userAssignedIdentities/nzila-ue-v2-staging-id`
  const principalReference = `reference('${identityId}', '2023-01-31').principalId`
  const roleId = '7f951dda-4ed3-4680-a7ca-43fe172d538d'
  const resourceId = `[extensionResourceId('${registryId}', 'Microsoft.Authorization/roleAssignments', guid('${registryId}', ${principalReference}, '${roleId}'))]`
  const symbolic = {
    status: 'Succeeded',
    changes: [{
      resourceId,
      changeType: 'Unsupported',
      after: {
        apiVersion: '2022-04-01',
        id: resourceId,
        resourceGroup: 'nzila-canada-prod-rg',
        type: 'Microsoft.Authorization/roleAssignments',
        properties: {
          principalId: `[${principalReference}]`,
          principalType: 'ServicePrincipal',
          roleDefinitionId: `/subscriptions/${NEW_SUBSCRIPTION_ID}/providers/Microsoft.Authorization/roleDefinitions/${roleId}`,
        },
      },
    }],
  }
  assert.deepEqual(whatIfDefects(symbolic, { registryResourceGroup: 'nzila-canada-prod-rg' }), [])

  const wrongRole = structuredClone(symbolic)
  wrongRole.changes[0].after.properties.roleDefinitionId = `/subscriptions/${NEW_SUBSCRIPTION_ID}/providers/Microsoft.Authorization/roleDefinitions/owner`
  assert.ok(whatIfDefects(wrongRole, { registryResourceGroup: 'nzila-canada-prod-rg' }).some(defect => defect.startsWith('WHAT_IF_OUTSIDE_SUBSCRIPTION')))

  const wrongIdentity = structuredClone(symbolic)
  wrongIdentity.changes[0].after.properties.principalId = "[reference('/subscriptions/other/resourceGroups/other/providers/Microsoft.ManagedIdentity/userAssignedIdentities/other', '2023-01-31').principalId]"
  assert.ok(whatIfDefects(wrongIdentity, { registryResourceGroup: 'nzila-canada-prod-rg' }).some(defect => defect.startsWith('WHAT_IF_OUTSIDE_SUBSCRIPTION')))
})

test('what-if fingerprint ignores order and case but not change type', () => {
  const a = { changes: [{ resourceId: `${STAGING}/A`, changeType: 'Create' }, { resourceId: `${STAGING}/B`, changeType: 'NoChange' }] }
  const b = { changes: [{ resourceId: `${STAGING}/b`, changeType: 'NoChange' }, { resourceId: `${STAGING}/a`, changeType: 'Create' }] }
  const c = { changes: [{ resourceId: `${STAGING}/A`, changeType: 'Modify' }, { resourceId: `${STAGING}/B`, changeType: 'NoChange' }] }
  assert.equal(whatIfFingerprint(a), whatIfFingerprint(b))
  assert.notEqual(whatIfFingerprint(a), whatIfFingerprint(c))
})

test('Azure provider contracts use the live AcrPull role and PostgreSQL SKU names', () => {
  const acrModule = fs.readFileSync(path.join(REPO, 'infrastructure/bicep/ue-v2/modules/acr-pull.bicep'), 'utf8')
  const postgresModule = fs.readFileSync(path.join(REPO, 'infrastructure/bicep/modules/postgres.bicep'), 'utf8')
  const stagingParameters = JSON.parse(fs.readFileSync(path.join(REPO, 'infrastructure/bicep/ue-v2/main.staging.parameters.json'), 'utf8'))
  assert.match(acrModule, /7f951dda-4ed3-4680-a7ca-43fe172d538d/)
  assert.doesNotMatch(acrModule, /7f951dda-4ed3-4680-a7ca-43fe172d0f3b/)
  assert.equal(stagingParameters.parameters.dbSku.value, 'Standard_B1ms')
  assert.match(postgresModule, /startsWith\(sku, 'Standard_B'\)/)
})

test('only the new subscription and tenant are accepted', () => {
  assert.deepEqual(subscriptionDefects({ id: NEW_SUBSCRIPTION_ID, tenantId: NEW_TENANT_ID }), [])
  assert.deepEqual(subscriptionDefects({ id: LEGACY_SUBSCRIPTION_ID, tenantId: NEW_TENANT_ID }), ['WRONG_SUBSCRIPTION'])
})

test('CLI fails closed on a missing change record and a tag manifest', () => {
  const cli = path.join(REPO, 'tooling/scripts/union-eyes-v2-staging-gate-cli.mjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ue-v2-gate-'))
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })

  const missing = run('--gate', 'change-record', '--change-id', 'CHG-2099-9999', '--source-sha', SHA, '--change-dir', dir)
  assert.equal(missing.status, 1)
  assert.deepEqual(JSON.parse(missing.stdout).defects, ['CHANGE_RECORD_MISSING'])

  const empty = run('--gate', 'change-record', '--change-id', '', '--source-sha', SHA, '--change-dir', dir)
  assert.equal(empty.status, 1)

  fs.writeFileSync(path.join(dir, 'CHG-2026-0200.json'), JSON.stringify(record()))
  const present = run('--gate', 'change-record', '--change-id', 'CHG-2026-0200', '--source-sha', SHA, '--change-dir', dir, '--now', '2026-11-04T12:00:00Z')
  assert.equal(present.status, 0, present.stdout)

  const tagged = { ...manifest(), images: { ...manifest().images, app: { repository: 'nzila-os-union-eyes-v2', digest: 'staging', reference: 'nzilaventuresacr.azurecr.io/nzila-os-union-eyes-v2:staging' } } }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(tagged))
  const result = run('--gate', 'manifest', '--manifest', path.join(dir, 'manifest.json'))
  assert.equal(result.status, 1)
  assert.ok(JSON.parse(result.stdout).defects.includes('DIGEST_INVALID:app'))
})

test('CHG-2026-0114 founder direction accepts only the exact candidate and preserves staging boundaries', () => {
  const approved = historicalFounderRecord()
  const sha = '6a60c95c9de17e9343e0414bb51766afbc190054'
  const opts = { changeId: 'CHG-2026-0114', sourceSha: sha, nowMs: Date.parse('2026-11-10T12:00:00Z') }
  assert.deepEqual(changeRecordDefects(approved, opts), [])
  for (const candidate of ['d4124cd1b9e3fa28ff9b5fa3f72e3cdafb000366', 'aa545415cfe4b172733000cfc6510712d4de0cba', '57728a2a750b28ee3dfd4b9eb82c54e03ad0bed3', 'f3aad7ffb41b9f5a673f41f1509a3e23b30dca1c', 'a9c47099242c13e23efc72562ca63f3a6cabcc8b', 'f'.repeat(40)]) {
    const changed = { ...approved, linked_commits: [...approved.linked_commits, candidate],
      founder_staging_authorization: { ...approved.founder_staging_authorization, candidate_sha: candidate } }
    assert.ok(changeRecordDefects(changed, { ...opts, sourceSha: candidate }).includes('FOUNDER_STAGING_AUTHORIZATION_INVALID'))
  }
  assert.ok(changeRecordDefects({ ...approved, founder_staging_authorization: { ...approved.founder_staging_authorization, candidate_sha: 'cccfc8c311a1017f80241bf089c00ef0c6828751' } }, opts).includes('FOUNDER_STAGING_AUTHORIZATION_INVALID'))
  assert.ok(changeRecordDefects({ ...approved, founder_staging_authorization: { ...approved.founder_staging_authorization, candidate_sha: '41dba402dd53fec280091f11f46a99077dd91465' } }, opts).includes('FOUNDER_STAGING_AUTHORIZATION_INVALID'))
  assert.ok(changeRecordDefects({ ...approved, founder_staging_authorization: { ...approved.founder_staging_authorization, candidate_sha: '7d939bf5399ef768cc71a837730a6ff143d079d1' } }, opts).includes('FOUNDER_STAGING_AUTHORIZATION_INVALID'))
  assert.ok(changeRecordDefects({ ...approved, founder_staging_authorization: { ...approved.founder_staging_authorization, candidate_sha: '78301eecc968ff3a21b602a9c9307c50f73cd5f8' } }, opts).includes('FOUNDER_STAGING_AUTHORIZATION_INVALID'))
  assert.ok(changeRecordDefects({ ...approved, founder_staging_authorization: { ...approved.founder_staging_authorization, candidate_sha: '241006d302c14567e541d619675fbead3ec3f258' } }, opts).includes('FOUNDER_STAGING_AUTHORIZATION_INVALID'))
  assert.ok(changeRecordDefects({ ...approved, founder_staging_authorization: { ...approved.founder_staging_authorization, candidate_sha: '0fa684a15641e84cb2aa3c94a2fad49428d64f60' } }, opts).includes('FOUNDER_STAGING_AUTHORIZATION_INVALID'))
  assert.ok(changeRecordDefects({ ...approved, founder_staging_authorization: { ...approved.founder_staging_authorization, candidate_sha: 'd57aa1f3dde18d44120141c22f3e4fbf8c062153' } }, opts).includes('FOUNDER_STAGING_AUTHORIZATION_INVALID'))
  assert.ok(changeRecordDefects({ ...approved, founder_staging_authorization: { ...approved.founder_staging_authorization, candidate_sha: 'c09de4557236b615fad0a1c992d6ee2b8820bf62' } }, opts).includes('FOUNDER_STAGING_AUTHORIZATION_INVALID'))
  assert.ok(changeRecordDefects({ ...approved, founder_staging_authorization: { ...approved.founder_staging_authorization, candidate_sha: '5b5d0a2f402e3f11e8d2cccfe528e9a3a5e4bebb' } }, opts).includes('FOUNDER_STAGING_AUTHORIZATION_INVALID'))
  assert.ok(changeRecordDefects({ ...approved, founder_staging_authorization: { ...approved.founder_staging_authorization, candidate_sha: '80651983dcdf114b488813c64f88ca3aca7ab88d' } }, opts).includes('FOUNDER_STAGING_AUTHORIZATION_INVALID'))
  assert.ok(changeRecordDefects({ ...approved, founder_staging_authorization: { ...approved.founder_staging_authorization, candidate_sha: '2107feeb1c2949042d97bd0606efb18e7aa95beb' } }, opts).includes('FOUNDER_STAGING_AUTHORIZATION_INVALID'))
  assert.ok(changeRecordDefects({ ...approved, environment: 'PROD' }, opts).includes('CHANGE_RECORD_WRONG_ENVIRONMENT'))
  assert.ok(changeRecordDefects({ ...approved, environment: 'PROD' }, opts).includes('FOUNDER_STAGING_AUTHORIZATION_INVALID'))
  assert.ok(changeRecordDefects({ ...approved, approved_by: [] }, opts).includes('CHANGE_RECORD_APPROVALS_MISSING'))
  assert.ok(changeRecordDefects({ ...approved, approved_by: [] }, opts).includes('FOUNDER_STAGING_AUTHORIZATION_INVALID'))
  assert.ok(changeRecordDefects(approved, { ...opts, sourceSha: 'f'.repeat(40) }).includes('FOUNDER_STAGING_CANDIDATE_MISMATCH'))
  assert.ok(changeRecordDefects({ ...approved, founder_staging_authorization: { ...approved.founder_staging_authorization, technical_gates_required: false } }, opts).includes('FOUNDER_STAGING_AUTHORIZATION_INVALID'))
  assert.ok(changeRecordDefects(approved, { ...opts, nowMs: Date.parse('2028-01-01T00:00:00Z') }).includes('CHANGE_RECORD_OUTSIDE_WINDOW'))
})

test('registry attestation selects the single linux/amd64 image manifest from an OCI index and fails closed otherwise', () => {
  const select = path.join(REPO, 'tooling/scripts/union-eyes-select-image-manifest.sh')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ue-select-'))
  const d = (c) => `sha256:${c.repeat(64)}`
  const run = (doc) => {
    const file = path.join(dir, 'doc.json')
    fs.writeFileSync(file, JSON.stringify(doc))
    return spawnSync('bash', [select, file], { encoding: 'utf8' })
  }
  const image = { schemaVersion: 2, mediaType: 'application/vnd.oci.image.manifest.v1+json', config: { digest: d('c') }, layers: [] }
  const amd64 = { mediaType: 'application/vnd.oci.image.manifest.v1+json', digest: d('a'), platform: { os: 'linux', architecture: 'amd64' } }
  const attestation = {
    mediaType: 'application/vnd.oci.image.manifest.v1+json', digest: d('b'), platform: { os: 'unknown', architecture: 'unknown' },
    annotations: { 'vnd.docker.reference.type': 'attestation-manifest', 'vnd.docker.reference.digest': d('a') },
  }
  const index = (manifests) => ({ schemaVersion: 2, mediaType: 'application/vnd.oci.image.index.v1+json', manifests })
  // A single image manifest needs no selection.
  assert.equal(run(image).status, 0)
  assert.equal(run(image).stdout.trim(), '')
  // BuildKit image + attestation index (current runner Docker push).
  assert.equal(run(index([amd64, attestation])).stdout.trim(), d('a'))
  // Multi-architecture upstream index (digest-pinned mirror) and a Docker manifest list.
  const arm64 = { ...amd64, digest: d('e'), platform: { os: 'linux', architecture: 'arm64', variant: 'v8' } }
  assert.equal(run(index([arm64, amd64, attestation])).stdout.trim(), d('a'))
  assert.equal(run({ ...index([arm64, amd64]), mediaType: 'application/vnd.docker.distribution.manifest.list.v2+json' }).stdout.trim(), d('a'))
  // Fail closed: no amd64 image, an attestation dressed as amd64, two candidates, unknown documents.
  assert.notEqual(run(index([arm64, attestation])).status, 0)
  assert.notEqual(run(index([{ ...attestation, platform: { os: 'linux', architecture: 'amd64' } }])).status, 0)
  assert.notEqual(run(index([amd64, { ...amd64, digest: d('f') }])).status, 0)
  assert.notEqual(run(index([{ ...amd64, digest: 'sha256:short' }])).status, 0)
  assert.notEqual(run({ schemaVersion: 2 }).status, 0)
  fs.rmSync(dir, { recursive: true, force: true })
})


test('candidate projection check refuses stale output without rewriting it, and regeneration is deterministic', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ue-reviewed-candidate-'))
  try {
    const script = 'tooling/scripts/generate-ue-v2-staging-candidate.mjs'
    const binding = 'tooling/scripts/lib/ue-v2-staging-candidate.json'
    const projection = 'packages/platform-change-management/src/ue-v2-staging-candidate.ts'
    for (const name of [script, binding, projection]) {
      fs.mkdirSync(path.dirname(path.join(directory, name)), { recursive: true })
      fs.copyFileSync(path.join(REPO, name), path.join(directory, name))
    }
    const target = path.join(directory, projection)
    fs.writeFileSync(target, 'stale candidate projection\n')
    const run = mode => spawnSync(process.execPath, [path.join(directory, script), mode], { encoding: 'utf8' })
    assert.notEqual(run('--check').status, 0)
    assert.equal(fs.readFileSync(target, 'utf8'), 'stale candidate projection\n')
    assert.equal(run('--write').status, 0)
    assert.equal(fs.readFileSync(target, 'utf8'), fs.readFileSync(path.join(REPO, projection), 'utf8'))
    assert.equal(run('--check').status, 0)
    const before = fs.readFileSync(target, 'utf8')
    assert.equal(run('--write').status, 0)
    assert.equal(fs.readFileSync(target, 'utf8'), before)
  } finally { fs.rmSync(directory, { recursive: true, force: true }) }
})

test('the workflow-style portable gate copy keeps its reviewed candidate after the application source changes', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ue-portable-candidate-'))
  try {
    fs.cpSync(path.join(REPO, 'tooling/scripts'), path.join(directory, 'scripts'), { recursive: true })
    const changes = path.join(directory, 'changes')
    fs.mkdirSync(changes)
    const record = historicalFounderRecord()
    const file = path.join(changes, 'CHG-2026-0114.json')
    fs.writeFileSync(file, JSON.stringify(record))
    const cli = path.join(directory, 'scripts/union-eyes-v2-staging-gate-cli.mjs')
    const run = source => spawnSync(process.execPath, [cli, '--gate', 'change-record', '--change-id', 'CHG-2026-0114',
      '--source-sha', source, '--change-dir', changes, '--now', '2026-11-23T00:00:00Z'], { cwd: directory, encoding: 'utf8' })
    const admitted = run('6a60c95c9de17e9343e0414bb51766afbc190054')
    assert.equal(admitted.status, 0, admitted.stdout + admitted.stderr)
    assert.deepEqual(JSON.parse(admitted.stdout).defects, [])
    const stale = 'f3aad7ffb41b9f5a673f41f1509a3e23b30dca1c'
    record.linked_commits.push(stale)
    record.founder_staging_authorization.candidate_sha = stale
    fs.writeFileSync(file, JSON.stringify(record))
    const refused = run(stale)
    assert.equal(refused.status, 1)
    assert.ok(JSON.parse(refused.stdout).defects.includes('FOUNDER_STAGING_AUTHORIZATION_INVALID'))
  } finally { fs.rmSync(directory, { recursive: true, force: true }) }
})


// Mock observations exercise pure comparisons only. These tests do not perform
// real CI, admit a real source, authorize a deployment, or establish staging GO.
function mockedStagingAdmission(mode = 'synthetic-pr') {
  const source = 'c'.repeat(40), buildSource = 'd'.repeat(40)
  const record = structuredClone(JSON.parse(fs.readFileSync(path.join(REPO, 'ops/change-records/CHG-2026-0114.json'), 'utf8')))
  record.linked_commits.push(source)
  Object.assign(record.founder_staging_authorization, { candidate_sha: source,
    continuing_qualified_staging_repairs: true, finance_implementation_authorized: false, live_data_reset_authorized: false })
  record.staging_source_admission_ref = { path: STAGING_SOURCE_ADMISSION_PATH, sha256: '0'.repeat(64) }
  const admission = { schema: 'UE_CHG_STAGING_SOURCE_ADMISSION/1', purpose: 'ENGINEERING_QUALIFIED_STAGING_EXECUTION',
    changeId: 'CHG-2026-0114', environment: 'STAGING', stagingOnly: true, productionAuthorized: false, dataResetAuthorized: false,
    applicationSourceSha: source, applicationTreeSha: 'e'.repeat(40), sourcePlanFileSha256: 'f'.repeat(64), sourcePlanDigest: '1'.repeat(64),
    applicationImageRef: `nzilaventuresacr.azurecr.io/nzila-os-union-eyes-v2@${D('2')}`,
    applicationBuildRunId: '90008', applicationBuildRunAttempt: 1,
    releaseManifestArtifact: { id: '91008', name: `ue-v2-staging-release-manifest-${source}`, sha256: '3'.repeat(64), manifestFileSha256: '4'.repeat(64) },
    approvedChangeRecord: { path: 'ops/change-records/CHG-2026-0114.json', authorizationSha256: stagingChangeAuthorizationSha256(record) },
    ciRunIds: {}, ciRunAttempts: {}, ciArtifacts: {} }
  const observationRun = (id, head, workflow, jobs) => ({ run: { id: Number(id), run_attempt: 1, head_sha: head, path: workflow,
    repository: { full_name: 'anungis437/nzila-os' }, head_repository: { full_name: 'anungis437/nzila-os' },
    status: 'completed', conclusion: 'success', run_started_at: '2026-12-02T09:00:00Z', updated_at: '2026-12-02T10:00:00Z' },
    jobs: jobs.map((name, index) => ({ id: Number(id) + index + 1000, run_id: Number(id), head_sha: head, name, status: 'completed', conclusion: 'success' })), artifacts: [] })
  const observations = { application: { sourceSha: source, treeSha: admission.applicationTreeSha, planFileSha256: admission.sourcePlanFileSha256,
    planDigest: admission.sourcePlanDigest, mainContained: true }, buildWorkflowMainContained: true, runs: {},
    releaseManifest: buildReleaseManifest({ sourceSha: source, workflowSha: buildSource, workflowRunId: admission.applicationBuildRunId,
      images: { app: { digest: D('2') }, clamav: { digest: D('5') }, cron: { digest: D('6') } } }),
    releaseManifestFileSha256: admission.releaseManifestArtifact.manifestFileSha256 }
  let ordinal = 0
  for (const [scope, policy] of Object.entries(STAGING_SOURCE_ADMISSION_SCOPES)) {
    const id = String(90001 + ordinal++); admission.ciRunIds[scope] = id; admission.ciRunAttempts[scope] = 1
    const names = { ci: [`coverage-reports-${id}-union-eyes`], repositoryFive: [`repository-five-${source}`], native: [`ue-native-pg-16-${source}`],
      managedPreservation: [`ue-forward-upgrade-proof-${id}`], servedSource: [`ue-v2-next-engineering-${source}-1`, `ue-http-runtime-${source}`],
      security: [`ue-security-regression-${source}`],
      e2e: [...[1,2,3,4].map(shard => `ue-e2e-worker-${id}-1-${shard}`), 'ue-e2e-shard-receipt'] }[scope]
    admission.ciArtifacts[scope] = names.map((name, i) => ({ id: String(92000 + ordinal * 10 + i), name, sha256: '7'.repeat(64) }))
    const jobs = scope === 'e2e' ? [...policy.jobs, ...[1,2,3,4].map(shard => `${mode === 'synthetic-pr' ? 'UE PR E2E worker' : 'UE E2E worker'} (${shard}/4)`)] : policy.jobs
    const observed = observationRun(id, source, policy.path, jobs)
    if (scope === 'e2e') { observed.run.event = mode === 'synthetic-pr' ? 'pull_request' : 'push'; if (mode === 'canonical-main') observed.run.head_branch = 'main' }
    observed.artifacts = admission.ciArtifacts[scope].map(reference => ({ id: Number(reference.id), name: reference.name, digest: 'sha256:' + reference.sha256,
      expired: false, created_at: '2026-12-02T09:50:00Z', workflow_run: { id: Number(id) } }))
    observations.runs[scope] = observed
  }
  observations.runs.build = observationRun(admission.applicationBuildRunId, buildSource, '.github/workflows/ue-v2-staging-build.yml',
    ['UE V2 Staging Build · Plan', 'UE V2 Staging Build · Build, push, manifest'])
  observations.runs.build.artifacts = [{ id: Number(admission.releaseManifestArtifact.id), name: admission.releaseManifestArtifact.name,
    digest: 'sha256:' + admission.releaseManifestArtifact.sha256, expired: false, created_at: '2026-12-02T09:50:00Z', workflow_run: { id: Number(admission.applicationBuildRunId) } }]
  const names = ['lint', 'typecheck', 'test-fast', 'validate-docs', 'governance-audit']
  observations.repositoryFiveReceipt = { kind: 'FIVE_REQUIRED_REPOSITORY_CHECKS', sourceSha: source, runId: admission.ciRunIds.repositoryFive,
    runAttempt: '1', finished: true, allPassed: true, unexpectedSourceChanges: [], checks: names.map(name => ({ name, status: 'PASSED', exitCode: 0, logSha256: '8'.repeat(64) })) }
  observations.repositoryFiveLogSha256 = Object.fromEntries(names.map(name => [name, '8'.repeat(64)]))
  observations.servedSourceEngineering = { expected: { sourceSha: source, executionId: 'f66f53cb-c169-4f02-b39c-c35860d74152',
    sourcePlanDigest: admission.sourcePlanDigest, sourcePlanFileSha256: admission.sourcePlanFileSha256, boundarySourceDigest: '9'.repeat(64) },
    verification: { status: 'PASS_REQUIRED_ENGINEERING_COMPONENTS', sourceSha: source, executionId: 'f66f53cb-c169-4f02-b39c-c35860d74152',
      rawCliExitCode: 1, globalAcceptanceStatus: 'HTTP_SMOKE_PASS_FINAL_ACCEPTANCE_NOT_PROVEN', stagingAcceptance: 'NOT_PROVEN', productionDeployment: false },
    componentReceiptSha256: 'a'.repeat(64), rawArtifactsIndexSha256: 'b'.repeat(64) }
  const e2eExpected = { repository: 'anungis437/nzila-os', headSha: source, headTree: admission.applicationTreeSha,
    runId: Number(admission.ciRunIds.e2e), runAttempt: 1, mode }
  observations.e2eWorkerReceipts = [1,2,3,4].map(shard => createWorkerReceipt({ ...e2eExpected, shard,
    outcomes: { job: 'success', build: 'success', playwright: 'success', performance: mode === 'synthetic-pr' && shard === 1 ? 'success' : 'not-required' } }))
  observations.e2eVerification = validateShardReceipts(observations.e2eWorkerReceipts, e2eExpected)
  observations.e2eReceipt = structuredClone(observations.e2eVerification)
  observations.sourceChecks = { sourceSha: source, requiredContexts: [...STAGING_SOURCE_REQUIRED_CONTEXTS], statuses: [],
    checkRuns: [...STAGING_SOURCE_REQUIRED_CONTEXTS.map(name => ({ name, appId: 15368 })), ...STAGING_SOURCE_SECURITY_CHECKS]
      .map((policy, index) => ({ id: 93000 + index, name: policy.name, app: { id: policy.appId }, head_sha: source,
        status: 'completed', conclusion: 'success', started_at: '2026-12-02T09:00:00Z', completed_at: '2026-12-02T10:00:00Z' })) }
  const fixture = { admission, record, observations, source }
  return rebindMockAdmission(fixture)
}
function rebindMockAdmission(fixture) {
  fixture.admission.approvedChangeRecord.authorizationSha256 = stagingChangeAuthorizationSha256(fixture.record)
  fixture.bytes = JSON.stringify(fixture.admission, null, 2) + '\n'
  fixture.record.staging_source_admission_ref.sha256 = cryptoHash(fixture.bytes)
  return fixture
}
const cryptoHash = value => sha256Hex(value)
function mockAdmissionOptions(fixture) {
  return { record: fixture.record, changeId: 'CHG-2026-0114', sourceSha: fixture.source, admissionBytes: fixture.bytes,
    admissionPath: STAGING_SOURCE_ADMISSION_PATH, observations: fixture.observations }
}
function mockAdmissionDefects(fixture) { return stagingSourceAdmissionDefects(fixture.admission, mockAdmissionOptions(fixture)) }

test('staging source admission mocked comparator positive is not real CI; only its opaque handle binds a change', () => {
  const fixture = mockedStagingAdmission()
  assert.deepEqual(mockAdmissionDefects(fixture), [])
  const context = issueStagingSourceAdmission(fixture.admission, mockAdmissionOptions(fixture))
  const options = { changeId: 'CHG-2026-0114', sourceSha: fixture.source, nowMs: Date.parse('2026-12-02T12:00:00Z'), sourceAdmissionContext: context }
  assert.deepEqual(changeRecordDefects(fixture.record, options), [])
  assert(changeRecordDefects(fixture.record, { ...options, sourceAdmissionContext: JSON.parse(JSON.stringify(context)) }).includes('STAGING_SOURCE_ADMISSION_CONTEXT_UNISSUED'))
  assert(changeRecordDefects(fixture.record, { ...options, sourceAdmissionContext: true }).includes('STAGING_SOURCE_ADMISSION_CONTEXT_UNISSUED'))
  assert.equal(context.applicationSourceSha, fixture.source)
  assert.notEqual(fixture.observations.runs.build.run.head_sha, fixture.source)
  const canonical = mockedStagingAdmission('canonical-main')
  assert.deepEqual(mockAdmissionDefects(canonical), [])
  const canonicalContext = issueStagingSourceAdmission(canonical.admission, mockAdmissionOptions(canonical))
  assert.deepEqual(changeRecordDefects(canonical.record, { ...options, sourceAdmissionContext: canonicalContext }), [])
})

test('staging source admission future null bindings cannot issue authority', () => {
  const fixture = mockedStagingAdmission()
  for (const field of ['applicationSourceSha', 'applicationTreeSha', 'sourcePlanFileSha256', 'sourcePlanDigest', 'applicationImageRef', 'applicationBuildRunId']) fixture.admission[field] = null
  rebindMockAdmission(fixture)
  assert(mockAdmissionDefects(fixture).length > 0)
  assert.throws(() => issueStagingSourceAdmission(fixture.admission, mockAdmissionOptions(fixture)), /REFUSED/)
})

test('staging source admission requires exact CHG bytes, authorization projection and closed application-only schema', () => {
  for (const mutate of [f => { f.bytes += ' ' }, f => { f.record.requested_by = 'someone-else' },
    f => { f.record.staging_source_admission_ref.path = '../arbitrary.json' },
    f => { f.admission.operatorSourceSha = 'd'.repeat(40); rebindMockAdmission(f) },
    f => { f.admission.productionAuthorized = true; rebindMockAdmission(f) }]) {
    const fixture = mockedStagingAdmission(); mutate(fixture); assert(mockAdmissionDefects(fixture).length > 0)
  }
  const fixture = mockedStagingAdmission(), context = issueStagingSourceAdmission(fixture.admission, mockAdmissionOptions(fixture))
  fixture.record.risk_level = 'LOW'
  assert(changeRecordDefects(fixture.record, { changeId: 'CHG-2026-0114', sourceSha: fixture.source, nowMs: Date.parse('2026-12-02T12:00:00Z'), sourceAdmissionContext: context }).includes('STAGING_SOURCE_ADMISSION_CONTEXT_REQUIRED'))
})

test('staging source admission refuses source/main/plan/image drift rather than allowing an environment SHA selector', () => {
  for (const mutate of [f => { f.observations.application.mainContained = false }, f => { f.observations.application.treeSha = '0'.repeat(40) },
    f => { f.observations.application.planDigest = '0'.repeat(64) }, f => { f.observations.application.planFileSha256 = '0'.repeat(64) },
    f => { f.admission.applicationImageRef = 'nzilaventuresacr.azurecr.io/nzila-os-union-eyes-v2:latest'; rebindMockAdmission(f) },
    f => { f.record.environment = 'PROD'; rebindMockAdmission(f) }, f => { f.record.founder_staging_authorization.live_data_reset_authorized = true; rebindMockAdmission(f) }]) {
    const fixture = mockedStagingAdmission(); mutate(fixture); assert(mockAdmissionDefects(fixture).length > 0)
  }
})

test('staging source admission refuses real-style failed2ff evidence, wrong workflow, run attempt, head and repository', () => {
  for (const mutate of [f => { f.observations.runs.repositoryFive.run.head_sha = '2ff517e249e8804457401c55c2e598a713a21c12'; f.observations.runs.repositoryFive.run.conclusion = 'failure' },
    f => { f.observations.runs.native.run.path = '.github/workflows/publish-required-checks.yml' },
    f => { f.observations.runs.native.run.run_attempt = 2 }, f => { f.observations.runs.native.run.status = 'in_progress' },
    f => { f.observations.runs.security.run.head_repository.full_name = 'somebody/other-repo' }, f => { f.observations.runs.ci.run.head_sha = '0'.repeat(40) }]) {
    const fixture = mockedStagingAdmission(); mutate(fixture); assert(mockAdmissionDefects(fixture).some(defect => defect.includes('RUN:')))
  }
})

test('staging source admission cannot substitute all16 branch checks for missing source-phase jobs', () => {
  for (const scope of ['ci', 'repositoryFive', 'native', 'managedPreservation', 'servedSource', 'security', 'e2e']) {
    const fixture = mockedStagingAdmission(); fixture.observations.runs[scope].jobs[0].conclusion = 'failure'
    assert(mockAdmissionDefects(fixture).some(defect => defect.includes('REQUIRED_JOB_NOT_PASSED')))
  }
  const fixture = mockedStagingAdmission(); fixture.observations.runs.servedSource.jobs[1].conclusion = 'failure'
  assert(mockAdmissionDefects(fixture).some(defect => defect.includes('REQUIRED_JOB_NOT_PASSED')))
})

test('staging source admission binds artifact ZIP identity, current run attempt interval and unexpired exact scope', () => {
  for (const mutate of [f => { f.observations.runs.native.artifacts[0].digest = D('0') }, f => { f.observations.runs.native.artifacts[0].expired = true },
    f => { f.observations.runs.native.artifacts[0].created_at = '2026-12-01T00:00:00Z' },
    f => { f.observations.runs.native.artifacts[0].workflow_run.id = 1 }, f => { f.observations.runs.native.artifacts.push(f.observations.runs.native.artifacts[0]) },
    f => { f.admission.ciArtifacts.servedSource.pop(); rebindMockAdmission(f) }, f => { f.admission.ciRunIds.extra = '99999'; rebindMockAdmission(f) }]) {
    const fixture = mockedStagingAdmission(); mutate(fixture); assert(mockAdmissionDefects(fixture).length > 0)
  }
})

test('staging source admission proves all five actual repository commands and their downloaded log hashes', () => {
  for (const mutate of [f => { f.observations.repositoryFiveReceipt.checks[2].exitCode = 1 }, f => { f.observations.repositoryFiveReceipt.checks.pop() },
    f => { f.observations.repositoryFiveReceipt.allPassed = false }, f => { f.observations.repositoryFiveReceipt.finished = false },
    f => { f.observations.repositoryFiveReceipt.checks[0].name = 'only-branch-checks' },
    f => { f.observations.repositoryFiveReceipt.unexpectedSourceChanges = ['apps/union-eyes/app/page.tsx'] },
    f => { f.observations.repositoryFiveLogSha256.lint = '0'.repeat(64) }]) {
    const fixture = mockedStagingAdmission(); mutate(fixture); assert(mockAdmissionDefects(fixture).includes('STAGING_SOURCE_ADMISSION:REPOSITORY_FIVE_NOT_PROVEN'))
  }
})

test('staging source admission preserves real engineering rawexit1 and unproven final acceptance', () => {
  for (const mutate of [f => { f.observations.servedSourceEngineering.verification.rawCliExitCode = 0 },
    f => { f.observations.servedSourceEngineering.verification.stagingAcceptance = 'PROVEN' },
    f => { f.observations.servedSourceEngineering.verification.status = 'FINAL_ACCEPTANCE_PASS' },
    f => { f.observations.servedSourceEngineering.expected.sourcePlanDigest = '0'.repeat(64) },
    f => { f.observations.servedSourceEngineering.verification.executionId = 'another-execution' }]) {
    const fixture = mockedStagingAdmission(); mutate(fixture); assert(mockAdmissionDefects(fixture).includes('STAGING_SOURCE_ADMISSION:SERVED_ENGINEERING_NOT_PROVEN'))
  }
})

test('staging source admission binds actual build provenance and distinct ZIP versus inner release manifest bytes', () => {
  for (const mutate of [f => { f.observations.buildWorkflowMainContained = false }, f => { f.observations.releaseManifest.workflowSha = f.source },
    f => { f.observations.releaseManifest.sourceSha = '0'.repeat(40) }, f => { f.observations.releaseManifestFileSha256 = '0'.repeat(64) },
    f => { f.observations.runs.build.artifacts[0].digest = D('0') }, f => { f.observations.runs.build.jobs[1].conclusion = 'failure' }]) {
    const fixture = mockedStagingAdmission(); mutate(fixture); assert(mockAdmissionDefects(fixture).length > 0)
  }
})

test('staging source admission continuing founder scope is conditional, single founder and never unqualified approval', () => {
  const fixture = mockedStagingAdmission(), options = { changeId: 'CHG-2026-0114', sourceSha: fixture.source, nowMs: Date.parse('2026-12-02T12:00:00Z') }
  assert(changeRecordDefects(fixture.record, options).includes('STAGING_SOURCE_ADMISSION_CONTEXT_REQUIRED'))
  assert(changeRecordDefects(fixture.record, options).includes('CHANGE_RECORD_OUTSIDE_WINDOW'))
  const withoutContinuation = mockedStagingAdmission(); delete withoutContinuation.record.founder_staging_authorization.continuing_qualified_staging_repairs; rebindMockAdmission(withoutContinuation)
  assert(mockAdmissionDefects(withoutContinuation).includes('STAGING_SOURCE_ADMISSION:CONDITIONAL_FOUNDER_SCOPE_REQUIRED'))
  const otherFounder = mockedStagingAdmission(); otherFounder.record.approved_by.push('fictional-independent-reviewer'); rebindMockAdmission(otherFounder)
  assert(mockAdmissionDefects(otherFounder).includes('STAGING_SOURCE_ADMISSION:CONDITIONAL_FOUNDER_SCOPE_REQUIRED'))
  assert.throws(() => issueStagingSourceAdmission(otherFounder.admission, mockAdmissionOptions(otherFounder)), /REFUSED/)
})

test('staging source admission CLI refuses missing or unlinked admission file before any observation adapter', () => {
  const fixture = mockedStagingAdmission(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ue-chg-admission-refusal-'))
  try {
    const recordFile = path.join(dir, 'CHG-2026-0114.json'); fs.writeFileSync(recordFile, JSON.stringify(fixture.record))
    const args = [path.join(REPO, 'tooling/scripts/union-eyes-v2-staging-gate-cli.mjs'), '--gate', 'change-record', '--change-id', 'CHG-2026-0114',
      '--source-sha', fixture.source, '--change-dir', dir, '--now', '2026-12-02T12:00:00Z']
    const missing = spawnSync(process.execPath, args, { encoding: 'utf8' }); assert.equal(missing.status, 1)
    assert(JSON.parse(missing.stdout).defects.includes('STAGING_SOURCE_ADMISSION_EXACT_FILE_REQUIRED'))
    delete fixture.record.staging_source_admission_ref; fs.writeFileSync(recordFile, JSON.stringify(fixture.record))
    const unlinked = spawnSync(process.execPath, [...args, '--source-admission', path.join(dir, 'arbitrary.json')], { encoding: 'utf8' })
    assert.equal(unlinked.status, 1); assert(JSON.parse(unlinked.stdout).defects.includes('STAGING_SOURCE_ADMISSION_EXACT_FILE_REQUIRED'))
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})


test('staging source admission requires all existing E2E shards, actual successful seed/build/tests and exact run attempt', () => {
  for (const mutate of [f => { f.observations.runs.e2e.jobs[1].conclusion = 'failure' },
    f => { f.observations.runs.e2e.jobs[4].conclusion = 'failure' },
    f => { f.observations.e2eWorkerReceipts[0].outcomes.build = 'failure' },
    f => { f.observations.e2eWorkerReceipts[1].outcomes.playwright = 'failure' },
    f => { f.observations.e2eWorkerReceipts[2].runAttempt = 2 },
    f => { f.observations.e2eWorkerReceipts[3].headSha = '2ff517e249e8804457401c55c2e598a713a21c12' },
    f => { f.observations.e2eReceipt.headTree = '0'.repeat(40) },
    f => { f.observations.e2eWorkerReceipts.pop() },
    f => { f.admission.ciArtifacts.e2e.pop(); rebindMockAdmission(f) }]) {
    const fixture = mockedStagingAdmission(); mutate(fixture); assert(mockAdmissionDefects(fixture).length > 0)
  }
})


test('staging source admission retains actual provider-bound merge, secret, security review and CodeQL checks', () => {
  for (const mutate of [f => { f.observations.sourceChecks.checkRuns.find(check => check.name === 'CodeQL').conclusion = 'failure' },
    f => { f.observations.sourceChecks.checkRuns.find(check => check.name === 'Security Design Review Required').status = 'in_progress' },
    f => { f.observations.sourceChecks.checkRuns.find(check => check.name === 'Gitleaks').head_sha = '0'.repeat(40) },
    f => { f.observations.sourceChecks.checkRuns.find(check => check.name === 'Merge Authority / Unit Tests').conclusion = 'failure' },
    f => { f.observations.sourceChecks.checkRuns.find(check => check.name === 'CodeQL').app.id = 15368 },
    f => { f.observations.sourceChecks.requiredContexts[0] = 'arbitrary-passed-check' },
    f => { f.observations.sourceChecks.statuses.push({ id: 99999, context: 'TruffleHog OSS', state: 'pending', updated_at: '2026-12-02T10:01:00Z' }) },
    f => { const old = f.observations.sourceChecks.checkRuns.find(check => check.name === 'CodeQL'); f.observations.sourceChecks.checkRuns.push({ ...old, id: 99999, started_at: '2026-12-02T10:01:00Z', completed_at: '2026-12-02T10:02:00Z', conclusion: 'failure' }) }]) {
    const fixture = mockedStagingAdmission(); mutate(fixture); assert(mockAdmissionDefects(fixture).length > 0)
  }
  const fixture = mockedStagingAdmission(), old = fixture.observations.sourceChecks.checkRuns.find(check => check.name === 'CodeQL')
  fixture.observations.sourceChecks.checkRuns.push({ ...old, id: 1, started_at: '2026-12-01T09:00:00Z', completed_at: '2026-12-01T10:00:00Z', conclusion: 'failure' })
  assert.deepEqual(mockAdmissionDefects(fixture), []) // a current real pass may supersede an old attempt on the same immutable C
  fixture.observations.sourceChecks.statuses.push({ id: 2, context: 'CodeQL', state: 'pending', updated_at: '2026-12-02T09:30:00Z' })
  assert.deepEqual(mockAdmissionDefects(fixture), []) // the completed10:00 pass also supersedes an older09:30 interim status
})
