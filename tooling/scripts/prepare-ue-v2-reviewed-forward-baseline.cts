/** Materialize hash-pinned source inputs only. No database, Azure, key or business data is accessed. */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { transformSchemaDump } from '../../apps/union-eyes/scripts/production/prepare-bootstrap-restore'
import { loadObservedForwardBaseline, type BoundFile } from './lib/ue-observed-forward-baseline'
import { decodeReviewedBaselineInput } from './lib/ue-reviewed-baseline-ci-input'

const SOURCE_ARCHIVE_SHA256 = '66a3e5838541e3eb71a0fff796d6e34ff20c2faaf5c4fc026467463b53b6a422'
const SOURCE_ARCHIVE_APPLICATION = '6a60c95c9de17e9343e0414bb51766afbc190054'
const root = path.resolve(__dirname, '../..')
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
function refuse(condition: unknown, code: string): asserts condition { if (!condition) throw Error(code) }
function argument(name: string) {
  const index = process.argv.indexOf(name)
  refuse(index > 0 && process.argv[index + 1] && path.isAbsolute(process.argv[index + 1]), 'UE_BASELINE_INPUT_ABSOLUTE_ARGUMENT_REQUIRED')
  return path.resolve(process.argv[index + 1])
}
function main() {
  // The private input exists in this step's environment only. Children never inherit it.
  const input = process.env.UE_V2_REVIEWED_BASELINE_CI_INPUT ?? ''
  delete process.env.UE_V2_REVIEWED_BASELINE_CI_INPUT
  refuse(input.length > 0, 'UE_BASELINE_INPUT_ENCRYPTED_CI_SECRET_REQUIRED')
  const archive = argument('--archive'), out = argument('--out')
  const temporary = process.env.RUNNER_TEMP
  refuse(temporary && path.isAbsolute(temporary) && path.dirname(out) === path.resolve(temporary) && !fs.existsSync(out), 'UE_BASELINE_INPUT_OWNED_TEMPORARY_DIRECTORY_REQUIRED')
  refuse(fs.lstatSync(archive).isFile() && sha(fs.readFileSync(archive)) === SOURCE_ARCHIVE_SHA256, 'UE_BASELINE_INPUT_ARCHIVE_DIGEST_REFUSED')
  const approved = JSON.parse(fs.readFileSync(path.join(root, 'apps/union-eyes/db/auth/canonical-managed-forward-provenance.json'), 'utf8'))
  const predecessor = JSON.parse(fs.readFileSync(path.join(root, 'apps/union-eyes/db/auth/managed-predecessor-table-geometry-contract.json'), 'utf8'))
  const decoded = decodeReviewedBaselineInput(input, { manifest: predecessor.sourceBaselineManifestSha256, metadata: approved.metadataFileSha256, roles: approved.files['roles.sql'] })
  const manifest = JSON.parse(decoded.manifest.toString())
  refuse(manifest.applicationSourceSha === SOURCE_ARCHIVE_APPLICATION && approved.applicationSourceSha === SOURCE_ARCHIVE_APPLICATION, 'UE_BASELINE_INPUT_RELEASE_SOURCE_REFUSED')
  fs.mkdirSync(out, { mode: 0o700 })
  try {
    fs.writeFileSync(path.join(out, '.ue-reviewed-baseline-owner'), 'UE_REVIEWED_BASELINE_INPUT/1\n', { mode: 0o600, flag: 'wx' })
    const write = (name: string, bytes: Buffer | string) => {
      const file = path.join(out, name)
      fs.writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' })
      return { path: file, sha256: sha(bytes) }
    }
    const entries: Record<string, string> = {
      'assets/manifest.json': 'artifact-manifest.json',
      'assets/schema.sql': 'schema.sql',
      'assets/expected-catalog.json': 'expected-catalog.json',
      'assets/export-qualification.json': 'export-qualification.json',
      'assets/catalog-queries.json': 'catalog-queries.json',
    }
    for (const [entry, name] of Object.entries(entries)) {
      // Read only five named data entries. Never extract or execute archived main.cjs/native modules.
      const bytes = execFileSync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); n=sys.argv[2]; assert z.namelist().count(n)==1; sys.stdout.buffer.write(z.read(n))', archive, entry], { maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
      write(name, bytes)
    }
    const sourcePlan = execFileSync('git', ['show', SOURCE_ARCHIVE_APPLICATION + ':docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'], { cwd: root, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
    write('source-plan.json', sourcePlan)
    write('roles.sql', decoded.roles)
    write('migration-metadata.json', decoded.metadata)
    write('schema-restore.sql', transformSchemaDump(fs.readFileSync(path.join(out, 'schema.sql'), 'utf8'), { vectorExtensionExpected: false }))
    const reviewed = write('manifest.json', decoded.manifest)
    const localNames = [
      [manifest.artifactManifest, 'artifact-manifest.json'], [manifest.sourcePlan, 'source-plan.json'],
      ...Object.entries(manifest.files).map(([name, reference]) => [reference, name]),
      [manifest.observedMetadata, 'migration-metadata.json'],
    ] as [BoundFile, string][]
    const layout = write('layout.json', JSON.stringify({ version: 'UE_REVIEWED_BASELINE_FILE_LAYOUT/1', manifestSha256: reviewed.sha256, files: Object.fromEntries(localNames.map(([reference, name]) => [reference.path, name])) }, null, 2) + '\n')
    const checked = loadObservedForwardBaseline(reviewed.path, reviewed.sha256, layout)
    refuse(checked.manifestSha256 === predecessor.sourceBaselineManifestSha256 && checked.metadataFileSha256 === approved.metadataFileSha256, 'UE_BASELINE_INPUT_FINAL_SOURCE_BINDING_REFUSED')
    write('binding.json', JSON.stringify({ classification: 'PREPARED_REVIEWED_SOURCE_INPUT_ONLY_NOT_EXECUTION_WITNESS', manifest: reviewed, layout, archiveSha256: SOURCE_ARCHIVE_SHA256, sourceFiles: localNames.length, historicalPrefixExecuted: false, databaseExecuted: false, stagingAcceptance: false }, null, 2) + '\n')
    process.stdout.write(JSON.stringify({ status: 'PREPARED_REVIEWED_SOURCE_INPUT_ONLY', files: localNames.length, historicalPrefixExecuted: false, databaseExecuted: false }) + '\n')
  } catch (error) {
    // This directory was created exclusively by this invocation. Never remove another input or output.
    fs.rmSync(out, { recursive: true, force: true })
    throw error
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try { main() } catch (error) {
    const message = error instanceof Error && /^UE_BASELINE_[A-Z0-9_]+$/.test(error.message) ? error.message : 'UE_BASELINE_INPUT_PREPARATION_REFUSED'
    // Never serialize the input, assertion diff, file bytes or subprocess stderr.
    process.stderr.write(message + '\n'); process.exitCode = 1
  }
}
