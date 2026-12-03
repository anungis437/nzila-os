import { auditPublishedToolchains } from './lib/ue-published-toolchain-config.mjs';
import{publishedDependencyExports}from'./lib/ue-historical-module-namespace.mjs';
/** Provision native-only historical contexts using the shipped constructors.
 * Four new owned parents: legacy SOURCE/validation and managed SOURCE/validation.
 * Never a serving bootstrap, a live target, a source-target oracle, or staging GO. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { sourceSnapshot, assertSource, sha, reference, boundJson, writePrivate } from './lib/ue-historical-native-state.mjs'
import { deriveRuntimeCredentials, runtimeDatabaseUrl } from './lib/ue-runtime-canonical-auth.mjs'
import { assertHistoricalProvisioningCohort, assertHistoricalProtocolResults, assertLibrarySiblingResults, NATIVE_HISTORICAL_BINDING_VERSION } from './lib/ue-historical-native-bindings.mjs'
const W = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const pg = createRequire(W + '/package.json')('pg')
const option = name => { const index = process.argv.indexOf(name); return index < 0 ? undefined : process.argv[index + 1] }
const git = args => execFileSync('git', args, { cwd: W, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } })
const privateSemantic = () => ({ head: git(['rev-parse', 'HEAD']).toString().trim(), entries: sha(git(['ls-files', '--stage', '-z'])), flags: sha(git(['ls-files', '-v', '-z'])), cached: sha(git(['diff', '--cached', '--raw', '-z', 'HEAD', '--no-ext-diff'])) })
const free = () => { const stat = fs.statfsSync(W); return stat.bavail * stat.bsize }
const literal = name => { assert.match(name, /^[a-z_][a-z0-9_]{1,62}$/); return '"' + name + '"' }
async function connect(connectionString) { const client = new pg.Client({ connectionString }); await client.connect(); return client }
const dockerObject = name => { const rows = JSON.parse(execFileSync('docker', ['inspect', name], { encoding: 'utf8' })); assert.equal(rows.length, 1); return rows[0] }
async function verifyResults() {
  const bindingPath = option('--bindings'), digest = option('--bindings-sha256'), resultsPath = option('--results'), output = option('--receipt')
  assert(bindingPath && digest && resultsPath && output)
  const config = boundJson({ path: bindingPath, sha256: digest })
  assert.equal(config.version, NATIVE_HISTORICAL_BINDING_VERSION); assert.equal(config.repoRoot, W)
  const frozen = boundJson(config.sourceSnapshot); assertSource(frozen, sourceSnapshot(W))
  const results = JSON.parse(fs.readFileSync(resultsPath)), identities = JSON.parse(fs.readFileSync(W + '/tooling/scripts/lib/ue-historical-original-case-identities.json'))
  const api = await import('./lib/ue-additional-historical-context-v1.mjs'), source = api.compileAdditionalDefinition(W), programme = await api.compileAdditionalCommentProgramme(W)
  const counts = assertHistoricalProtocolResults(results, identities.cases, source.definition.cases);const sibling=JSON.parse(fs.readFileSync(W+'/tooling/scripts/lib/ue-historical-library-cohort-v1.json'));const siblingCounts=assertLibrarySiblingResults(results,sibling)
  const preimage = await import('./lib/ue-historical-protocol-preimage-v1.mjs'), catalogue = await preimage.historicalProtocolCatalogProgramme(W)
  const parent = await connect(boundJson(config.legacyParentCredential).connectionString)
  try { await preimage.verifyHistoricalProtocolContext(parent, { repoRoot: W, preimageBytes: fs.readFileSync(config.legacySourcePreimage.path), preimageSha256: config.legacySourcePreimage.sha256, validationContainerId: config.legacyTarget.id }) } finally { await parent.end() }
  const contexts = boundJson(config.additionalBindings)
  for (const binding of contexts.bindings) {
    const profile = api.readAdditionalSourceProfile(source, programme, fs.readFileSync(binding.sourceProfile.path), binding.sourceProfile.sha256)
    // A managed canonical predecessor denies its operator the application schema; it is read as the owner through the installer.
    const managed = Boolean(binding.installerCredential)
    const client = await connect(boundJson(managed ? binding.installerCredential : binding.operatorCredential).connectionString)
    try {
      const finalCase = source.definition.cases.filter(row => row.profile === binding.profileId).at(-1)
      const expected = profile.artifact.phases.find(row => row.id === finalCase.afterPhase)
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;' + (managed ? 'SET LOCAL ROLE ue_v2_owner;' : '') + 'SET LOCAL search_path=pg_catalog,public')
      try {
        assert.equal(api.additionalDigest(await preimage.observeHistoricalProtocolCatalogue(client, catalogue)), expected.catalogueDigest)
        assert.deepEqual(api.compareProtocolComments(expected.comments, await api.observeProtocolComments(client, programme)), [])
      } finally { await client.query('ROLLBACK') }
    } finally { await client.end() }
  }
  assertSource(frozen, sourceSnapshot(W))
  writePrivate(output, { classification: 'NATIVE_HISTORICAL_PROTOCOL_RESULTS_ONLY', sourceSha: frozen.head, ...counts, ...siblingCounts, original54ScopeUnchanged: true, completeFinalIndependentSourcePhasesHeld: true, currentApplicationQualified: false, stagingAcceptance: false, productionDeployment: false })
  process.stdout.write(JSON.stringify({ original54Passed: 54, additional12Passed: 12, library26Passed:26, applicationReady: false })+'\n')
}
async function provision() {
  const out = option('--out'), baselinePath = option('--baseline-binding'), basePort = Number(option('--port-base'))
  assert(out && path.isAbsolute(out) && !fs.existsSync(out) && out!==W && !out.startsWith(W+'/')); assert(baselinePath && path.isAbsolute(baselinePath))
  assert(Number.isInteger(basePort) && basePort > 1024 && basePort <= 65532)
  assert(free() >= 8 * 1024 ** 3, 'Historical native admission requires8GiB')
  assert(!process.env.UE_DB_RESTORE_SNAPSHOT_URL && process.env.UE_LINEAGE_REPLAY_OVERRIDE !== '1')
  const baseline = JSON.parse(fs.readFileSync(baselinePath)); assert.equal(baseline.classification, 'PREPARED_REVIEWED_SOURCE_INPUT_ONLY_NOT_EXECUTION_WITNESS')
  assert.equal(baseline.manifest.sha256, '702a07dabdb2a04b8efffa6b7aef0daa6e5b55b850a24c601bf078967d44ecdc')
  boundJson(baseline.manifest); boundJson(baseline.layout)
  fs.mkdirSync(out, { mode: 0o700 })
  const frozen = sourceSnapshot(W), sourceReference = writePrivate(path.join(out, 'source-map.private.json'), frozen), semantic = privateSemantic()
  const boundary = () => { assertSource(frozen, sourceSnapshot(W)); assert.deepEqual(privateSemantic(), semantic) }
  const sourceMap = () => { const changed = [...new Set([...git(['diff', '--name-only', 'HEAD']).toString().trim().split('\n'), ...git(['ls-files', '--others', '--exclude-standard']).toString().trim().split('\n')].filter(Boolean))].sort(); return Object.fromEntries(changed.map(name => { assert.equal(frozen.files[name]?.kind, 'file'); return [name, frozen.files[name].sha256] })) }
  const inputs = Object.keys(frozen.files).filter(name => frozen.files[name].kind === 'file' && (name.startsWith('tooling/scripts/') || name === 'apps/union-eyes/scripts/bootstrap-v2/native-postgres-image.ts')).map(name => reference(path.join(W, name)))
  const extraModule = reference(W + '/tooling/scripts/lib/ue-additional-historical-context-v1.mjs')
  let sequence = 0
  async function run(name, relative, args, limit = 600_000) {
    boundary(); assert(free() >= 8 * 1024 ** 3, 'Historical stage admission requires8GiB')
    const log = path.join(out, (++sequence) + '-' + name + '.private.log'), fd = fs.openSync(log, 'wx', 0o600)
    const child = spawn(process.execPath, ['--import', 'tsx', relative, ...args], { cwd: W, env: { ...process.env, TSX_TSCONFIG_PATH: W + '/apps/union-eyes/tsconfig.json' }, detached: true, stdio: ['ignore', fd, fd] })
    let pressure = false, expired = false, forceTimer
    const stop = () => { try { process.kill(-child.pid, 'SIGTERM') } catch {} ; if (!forceTimer) forceTimer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL') } catch {} }, 10000) }
    const timer = setTimeout(() => { expired = true; stop() }, limit)
    const watchdog = setInterval(() => { if (free() < 2.5 * 1024 ** 3) { pressure = true; stop() } }, 1000)
    let result
    try { result = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', (code, signal) => resolve({ code, signal })) }) } finally { clearTimeout(timer); clearInterval(watchdog); if (forceTimer) clearTimeout(forceTimer); fs.closeSync(fd) }
    assert(!pressure && !expired, 'Owned historical child stopped; retain all parents and private logs')
    assert.equal(result.code, 0, 'Owned historical child failed; private log retained at ' + log)
    boundary()
  }
  async function executePlan(name, script, config) {
    const plan = writePrivate(path.join(out, name + '.plan.private.json'), config)
    await run(name, script, [plan.path, plan.sha256])
  }
  boundary(); auditPublishedToolchains(W, path.join(out, 'published-toolchain-admission')); boundary()
  const graphs = {}
  for (const purpose of ['declared', 'convergence']) {
    const graphOut = path.join(out, 'published-' + purpose)
    await run('published-' + purpose, 'tooling/scripts/ue-native-historical-published-source.mjs', [purpose, graphOut])
    const referenceFile = reference(path.join(graphOut, 'SOURCE_GRAPH.json')); assert.equal(boundJson(referenceFile).kind, purpose === 'convergence' ? 'DECLARATION_MEASUREMENT_ONLY' : 'DECLARED_MANIFEST_MEASUREMENT_ONLY'); graphs[purpose] = referenceFile
  }
  const minimum = await import('./lib/ue-historical-minimum-installer.mjs'); const minimumSelection = await minimum.loadPublished6aMinimumInstaller(W); boundary()
  if (process.argv.includes('--preflight-only')) { writePrivate(path.join(out, 'PURE_PUBLISHED_PREFLIGHT.json'), { classification: 'EXACT_PUBLISHED_SOURCE_AND_TOOLCHAIN_ONLY', sourceSnapshot: sourceReference, graphs, toolchainAdmission: reference(path.join(out, 'published-toolchain-admission/PUBLISHED_TOOLCHAIN_ADMISSION.json')), minimumSelection: minimumSelection.provenance, historicalResourcesCreated: false, nativeExecuted: false }); return }
  const nonce = randomBytes(6).toString('hex'), sourceId = 'hist-src-' + nonce, validationId = 'hist-val-' + nonce
  const sourceOut = path.join(out, 'legacy-source')
  await executePlan('legacy-source', 'tooling/scripts/ue-native-historical-source.mjs', { version: 'REVIEWED_HISTORICAL_SOURCE_PREIMAGE_EXECUTION/1', role: 'INDEPENDENT_SOURCE_COMPILER', executionAuthorized: true, repoRoot: W, runtimeId: sourceId, port: basePort, initialFreeBytesRequired: 8 * 1024 ** 3, watchdogFreeBytes: 2.5 * 1024 ** 3, applicationOr54Qualification: false, sourceSnapshot: sourceReference, indexDigest: semantic.entries, changedPathHashes: sourceMap(), outputDirectory: sourceOut })
  const publicationRef = reference(path.join(sourceOut, 'ACTUAL_SOURCE_COMPILER_PROCESS.json')), publication = boundJson(publicationRef), basePreimage = publication.artifact
  assert(publication.sourceCompilerConstructed && publication.sourcePreimagePublished && publication.fullSourceScopeAndIndexHeld)
  const sourceArtifact = boundJson(basePreimage)
  // Reuse the existing fresh legacy constructor for a distinct validation parent.
  const validationName = 'ue-runtime-pg-' + validationId
  assert.equal(execFileSync('docker', ['ps', '-aq', '--filter', 'name=^/' + validationName + '$'], { encoding: 'utf8' }).trim(), '')
  assert(!fs.existsSync(path.join(W, '.ue-runtime/runs', validationId)))
  const portInspector=process.platform==='darwin'?'/usr/sbin/lsof':'/usr/bin/lsof';fs.accessSync(portInspector,fs.constants.X_OK);const listener=spawnSync(portInspector,['-nP','-iTCP:'+String(basePort+1),'-sTCP:LISTEN'],{stdio:'ignore'});assert.equal(listener.status,1,'A distinct unused validation listener is mandatory')
  await run('legacy-validation', 'tooling/scripts/ue-runtime-up.mjs', ['db', '--legacy-bootstrap', '--fresh', '--historical-qualification-prefix', '--runtime-id', validationId, '--port-db', String(basePort + 1), '--postgres-version', '16'], 180_000)
  const nativeImage = publishedDependencyExports(await import(pathToFileURL(W + '/apps/union-eyes/scripts/bootstrap-v2/native-postgres-image.ts')),['nativePostgres16Image']).nativePostgres16Image()
  const actual = dockerObject(validationName), owner = fs.readFileSync(W + '/.ue-runtime/runtime-owner.txt', 'utf8').trim()
  const owned = await import('./lib/ue-historical-qualification.mjs'); owned.validateHistoricalOwnedContainer(actual, { container: validationName, port: String(basePort + 1) }, owner, nativeImage)
  assert.notEqual(actual.Id, sourceArtifact.sourceCompiler.containerId)
  const secretFile = W + '/.ue-runtime/secrets.json'; assert.equal(fs.statSync(secretFile).mode & 0o077, 0)
  const credentials = deriveRuntimeCredentials(JSON.parse(fs.readFileSync(secretFile)).db)
  const legacyUrl = runtimeDatabaseUrl({ database: 'ue_runtime', port: basePort + 1, credential: credentials.operator })
  const maintenanceUrl = new URL(legacyUrl); maintenanceUrl.pathname = '/postgres'
  const legacyParentCredential = writePrivate(path.join(out, 'legacy-parent-credential.private.json'), { connectionString: legacyUrl })
  const preimage = await import('./lib/ue-historical-protocol-preimage-v1.mjs')
  const parent = await connect(legacyUrl)
  const target = { id: actual.Id, name: validationName, port: basePort + 1, image: nativeImage, owner }
  let parentContext
  try { parentContext = await preimage.verifyHistoricalProtocolContext(parent, { repoRoot: W, preimageBytes: fs.readFileSync(basePreimage.path), preimageSha256: basePreimage.sha256, validationContainerId: actual.Id }) } finally { await parent.end() }
  const parentReceipt = writePrivate(path.join(out, 'qualified-legacy-validation-parent.private.json'), parentContext)
  const {provisionEnhancedLibraryNativeContext}=await import('./lib/ue-historical-library-native-v1.mjs');const sourceOperatorUrl=runtimeDatabaseUrl({database:'ue_runtime',port:basePort,credential:credentials.operator});const librarySibling=await provisionEnhancedLibraryNativeContext({repoRoot:W,outputDirectory:path.join(out,'library-sibling26'),sourceOperatorUrl,validationOperatorUrl:legacyUrl,sourcePreimage:basePreimage,sourcePublicationReceipt:publicationRef,qualifiedValidationParentReceipt:parentReceipt,validationTarget:target})
  const phaseOut = path.join(out, 'legacy-source-phases')
  await executePlan('legacy-source-phases', 'tooling/scripts/ue-native-historical-phases.mjs', { version: 'REVIEWED_ADDITIONAL_LEGACY_SOURCE_COMPILER/1', executionAuthorized: true, role: 'INDEPENDENT_SOURCE_COMPILER', repoRoot: W, applicationReady: false, initialFreeBytesRequired: 8 * 1024 ** 3, watchdogFreeBytes: 2.5 * 1024 ** 3, sourceSnapshot: sourceReference, semanticIndex: semantic, sourceControl: { runtimeId: sourceId, port: basePort, containerId: sourceArtifact.sourceCompiler.containerId }, sourcePublicationReceipt: publicationRef, basePreimage, declarationGraphs: graphs, codeInputs: inputs, additionalModule: extraModule, outputDirectory: phaseOut })
  const legacyPublicationRef = reference(path.join(phaseOut, 'ACTUAL_SOURCE_PHASE_COMPILER.json')), legacyPublication = boundJson(legacyPublicationRef)
  assert(legacyPublication.allPublished && legacyPublication.fullSourceAndSemanticIndexHeld)
  const original = JSON.parse(fs.readFileSync(W + '/tooling/scripts/lib/ue-historical-original-case-identities.json'))
  const originalBindings = [], additionalBindings = []
  const maintenance = await connect(maintenanceUrl.toString())
  try {
    for (const [index, file] of original.files.entries()) {
      const database = 'ue_hist54_' + nonce + '_' + index
      await maintenance.query('CREATE DATABASE ' + literal(database) + ' OWNER uev2admin TEMPLATE ue_runtime')
      const url = new URL(legacyUrl); url.pathname = '/' + database
      const client = await connect(url.toString())
      try { await preimage.verifyHistoricalProtocolContext(client, { repoRoot: W, preimageBytes: fs.readFileSync(basePreimage.path), preimageSha256: basePreimage.sha256, validationContainerId: actual.Id }) } finally { await client.end() }
      originalBindings.push({ file, caseProfile: writePrivate(path.join(out, 'original-' + index + '.binding.private.json'), { version: 'UE_SOURCE_QUALIFIED_HISTORICAL_CASE_BINDING/1', caseFile: file, cloneDatabase: database, sourcePreimage: basePreimage, sourcePublicationReceipt: publicationRef, qualifiedParentReceipt: parentReceipt, target, applicationReady: false }), operatorCredential: writePrivate(path.join(out, 'original-' + index + '.credential.private.json'), { connectionString: url.toString() }) })
    }
    const api = await import('./lib/ue-additional-historical-context-v1.mjs'), definition = api.compileAdditionalDefinition(W), commentProgramme = await api.compileAdditionalCommentProgramme(W)
    for (const sourceProfile of legacyPublication.profiles) {
      const profile = api.readAdditionalSourceProfile(definition, commentProgramme, fs.readFileSync(sourceProfile.path), sourceProfile.sha256), profileId = profile.artifact.profileId
      const database = 'ue_hist12_' + randomBytes(8).toString('hex')
      await maintenance.query('CREATE DATABASE ' + literal(database) + ' OWNER uev2admin TEMPLATE ue_runtime')
      const url = new URL(legacyUrl); url.pathname = '/' + database
      additionalBindings.push({ version: 'UE_ADDITIONAL_HISTORICAL_CASE_BINDING/1', profileId, profileSha256: sourceProfile.sha256, sourceProfile, basePreimage, sourcePublicationReceipt: legacyPublicationRef, sourceContainerId: sourceArtifact.sourceCompiler.containerId, validationContainerId: actual.Id, containerName: validationName, port: basePort + 1, database, caseKeys: profile.artifact.caseKeys, applicationReady: false, operatorCredential: writePrivate(path.join(out, profileId + '.credential.private.json'), { connectionString: url.toString() }), measurementDirectory: out })
    }
  } finally { await maintenance.end() }
  const capacityPublications = []
  for (const [index, role] of ['INDEPENDENT_SOURCE_COMPILER', 'VALIDATION_TARGET'].entries()) {
    const suffix = randomBytes(8).toString('hex'), sourceMode = index === 0, outputDirectory = path.join(out, 'capacity-' + index)
    await executePlan('capacity-' + index, 'tooling/scripts/ue-native-historical-capacity.mjs', { version: 'REVIEWED_CAPACITY_MANAGED_SOURCE_PUBLICATION/1', executionAuthorized: true, role, applicationReady: false, repoRoot: W, sourceSnapshot: sourceReference, semanticIndex: semantic, containerName: (sourceMode ? 'ue-capacity-source-' : 'ue-capacity-validation-') + suffix, port: basePort + 2 + index, database: (sourceMode ? 'ue_native_capacity_src_' : 'ue_native_capacity_val_') + suffix, image: nativeImage, initialFreeBytesRequired: 8 * 1024 ** 3, watchdogFreeBytes: 2.5 * 1024 ** 3, baselineManifest: baseline.manifest, baselineLayout: baseline.layout, codeInputs: inputs, programmeModule: reference(W + '/tooling/scripts/lib/ue-historical-capacity-prefix.mjs'), additionalModule: extraModule, minimumInstallerModule: reference(W + '/tooling/scripts/lib/ue-historical-minimum-installer.mjs'), outputDirectory })
    capacityPublications.push(reference(path.join(outputDirectory, 'ACTUAL_CAPACITY_SOURCE_PUBLICATION.json')))
  }
  const capacitySource = boundJson(capacityPublications[0]), capacityValidation = boundJson(capacityPublications[1])
  assert(capacitySource.allPublished && capacitySource.fullSourceAndSemanticIndexHeld && capacityValidation.validationPrepared && capacityValidation.fullSourceAndSemanticIndexHeld)
  const api = await import('./lib/ue-additional-historical-context-v1.mjs'), definition = api.compileAdditionalDefinition(W), commentProgramme = await api.compileAdditionalCommentProgramme(W)
  const capacityProfile = capacitySource.profiles[0], profile = api.readAdditionalSourceProfile(definition, commentProgramme, fs.readFileSync(capacityProfile.path), capacityProfile.sha256)
  const capacityDatabase = new URL(boundJson(capacityValidation.operatorCredential).connectionString).pathname.slice(1)
  additionalBindings.push({ version: 'UE_ADDITIONAL_HISTORICAL_CASE_BINDING/1', profileId: profile.artifact.profileId, profileSha256: capacityProfile.sha256, sourceProfile: capacityProfile, basePreimage: capacitySource.basePreimage, sourcePublicationReceipt: capacityPublications[0], sourceContainerId: capacitySource.sourceControl.containerId, validationContainerId: capacityValidation.sourceControl.containerId, containerName: capacityValidation.sourceControl.name, owner: capacityValidation.sourceControl.owner, port: capacityValidation.sourceControl.port, database: capacityDatabase, caseKeys: profile.artifact.caseKeys, applicationReady: false, operatorCredential: capacityValidation.operatorCredential, installerCredential: capacityValidation.installerCredential, measurementDirectory: out })
  const counts = assertHistoricalProvisioningCohort({ definition: definition.definition, originalCohort: original, originalBindings, additionalBindings, sourceIds: [sourceArtifact.sourceCompiler.containerId, capacitySource.sourceControl.containerId], validationIds: [actual.Id, capacityValidation.sourceControl.containerId] })
  // Every additional context performs actual owned PG16/SOURCE comparison before any config is published.
  for (const binding of additionalBindings) {
    const source = api.readAdditionalSourceProfile(definition, commentProgramme, fs.readFileSync(binding.sourceProfile.path), binding.sourceProfile.sha256)
    const client = await connect(boundJson(binding.operatorCredential).connectionString)
    try { const context = await api.issueAdditionalCaseContext(definition, source, binding, client, { repoRoot: W, basePreimageBytes: fs.readFileSync(binding.basePreimage.path), basePreimageSha256: binding.basePreimage.sha256 }); await api.closeAdditionalHistoricalContext(context) } finally { await client.end() }
  }
  boundary()
  const additional = writePrivate(path.join(out, 'additional-bindings.private.json'), { version: 'UE_SOURCE_QUALIFIED_ADDITIONAL_CASE_DISPATCH/1', repoRoot: W, applicationReady: false, bindings: additionalBindings })
  const dispatch = writePrivate(path.join(out, 'native-dispatch.private.json'), { version: NATIVE_HISTORICAL_BINDING_VERSION, repoRoot: W, sourceSnapshot: sourceReference, sourceValidationDistinct: true, ...counts, originalBindings, additionalBindings: additional, librarySibling, legacyParentCredential, legacySourcePreimage: basePreimage, legacyTarget: target })
  if (process.env.GITHUB_ENV) fs.appendFileSync(process.env.GITHUB_ENV, ['UE_ADDITIONAL_HISTORICAL_BINDINGS=' + additional.path, 'UE_ADDITIONAL_HISTORICAL_BINDINGS_SHA256=' + additional.sha256, 'UE_NATIVE_HISTORICAL_CASE_BINDINGS=' + dispatch.path, 'UE_NATIVE_HISTORICAL_CASE_BINDINGS_SHA256=' + dispatch.sha256].join('\n') + '\n'+Object.entries(librarySibling.environment).map(([key,value])=>key+'='+value).join('\n')+'\n')
  writePrivate(path.join(out, 'PREPARED_CONTEXTS_RECEIPT.json'), { classification: 'SOURCE_QUALIFIED_DISPOSABLE_PROTOCOL_CONTEXTS_NOT_TEST_RESULTS', sourceSha: frozen.head, originalCases: 54, additionalCases: 12, independentParents: 4, sourceValidationDistinct: true, original54Executed: false, additional12Executed: false, library26Executed:false, applicationReady: false, stagingAcceptance: false, privateDispatch: dispatch })
  process.stdout.write(JSON.stringify({ contextsPrepared: true, original54Executed: false, additional12Executed: false, applicationReady: false })+'\n')
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { if (process.argv.includes('--verify-results')) await verifyResults(); else await provision() } catch (error) { console.error(error instanceof Error ? error.message : 'Historical native provisioning refused'); process.exitCode = 1 }
}
