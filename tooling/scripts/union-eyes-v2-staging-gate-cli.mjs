#!/usr/bin/env node
/**
 * Evaluates one Union Eyes V2 staging release gate from evidence files and
 * exits non-zero when the gate reports any defect. Legacy gates read files only;
 * a new CHG admission also obtains read-only Git/GitHub evidence. No Azure writes.
 *
 *   --gate manifest       --manifest <file>
 *   --gate attest         --manifest <file> --acr-app <file> --acr-clamav <file> --acr-cron <file>
 *   --gate parameters     --manifest <file> --parameters <file>
 *   --gate account        --account <file>            (az account show -o json)
 *   --gate what-if        --what-if <file> --registry-resource-group <rg>
 *   --gate change-record  --change-id <CHG-YYYY-NNNN> --source-sha <sha> [--change-dir ops/change-records] [--now <iso>]
 *                         [--source-admission <exact CHG-referenced file> --repo-root <actual Git repository>]
 *   --gate drift          --reviewed <file> --fresh <file>
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  changeRecordDefects,
  issueStagingSourceAdmission,
  STAGING_SOURCE_ADMISSION_PATH,
  sha256Hex,
  deploymentParameterDefects,
  registryAttestationDefects,
  releaseManifestDefects,
  subscriptionDefects,
  whatIfDefects,
  whatIfFingerprint,
} from './lib/union-eyes-v2-staging-release.mjs'

function arg(name) {
  const index = process.argv.indexOf(name)
  if (index < 0) return undefined
  const value = process.argv[index + 1]
  return value === undefined || value.startsWith('--') ? undefined : value
}

function readJson(name) {
  const file = arg(name)
  if (!file) {
    process.stderr.write(`missing ${name}\n`)
    process.exit(2)
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

const gate = arg('--gate')
let defects
let detail = {}
switch (gate) {
  case 'manifest':
    defects = releaseManifestDefects(readJson('--manifest'))
    break
  case 'attest': {
    const manifest = readJson('--manifest')
    defects = [
      ...releaseManifestDefects(manifest),
      ...registryAttestationDefects(manifest, {
        app: readJson('--acr-app'),
        clamav: readJson('--acr-clamav'),
        cron: readJson('--acr-cron'),
      }),
    ]
    break
  }
  case 'parameters': {
    const manifest = readJson('--manifest')
    defects = [...releaseManifestDefects(manifest), ...deploymentParameterDefects(readJson('--parameters'), manifest)]
    break
  }
  case 'account':
    defects = subscriptionDefects(readJson('--account'))
    break
  case 'what-if': {
    const whatIf = readJson('--what-if')
    defects = whatIfDefects(whatIf, { registryResourceGroup: arg('--registry-resource-group') })
    detail = { fingerprint: whatIfFingerprint(whatIf) }
    break
  }
  case 'change-record': {
    const changeId = arg('--change-id') ?? ''
    const dir = arg('--change-dir') ?? 'ops/change-records'
    const file = path.join(dir, `${path.basename(changeId)}.json`)
    const record = /^CHG-\d{4}-\d{4}$/.test(changeId) && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
    const now = arg('--now') ?? new Date().toISOString()
    let sourceAdmissionContext
    const admissionFile = arg('--source-admission'), pointer = record?.staging_source_admission_ref
    const admissionDefects = []
    if (pointer || admissionFile) {
      if (!pointer || pointer.path !== STAGING_SOURCE_ADMISSION_PATH || !admissionFile) admissionDefects.push('STAGING_SOURCE_ADMISSION_EXACT_FILE_REQUIRED')
      else {
        try {
          const expected = path.resolve(dir, path.basename(pointer.path))
          const stat = fs.lstatSync(admissionFile)
          if (!stat.isFile() || stat.isSymbolicLink() || fs.realpathSync(admissionFile) !== fs.realpathSync(expected)) throw Error('Unexpected admission file')
          const admissionBytes = fs.readFileSync(admissionFile)
          if (sha256Hex(admissionBytes) !== pointer.sha256) throw Error('Admission bytes changed')
          const admission = JSON.parse(admissionBytes.toString('utf8'))
          const { loadStagingSourceAdmissionObservations } = await import('./lib/ue-v2-forward-operator-admission.mjs')
          const observations = await loadStagingSourceAdmissionObservations(admission, { repoRoot: path.resolve(arg('--repo-root') ?? '.') })
          sourceAdmissionContext = issueStagingSourceAdmission(admission, { record, changeId, sourceSha: arg('--source-sha'),
            admissionBytes, admissionPath: pointer.path, observations })
        } catch {
          admissionDefects.push('STAGING_SOURCE_ADMISSION_REAL_SOURCE_OR_CI_OBSERVATIONS_REFUSED')
        }
      }
    }
    defects = [...admissionDefects, ...changeRecordDefects(record, { changeId, sourceSha: arg('--source-sha'), nowMs: Date.parse(now), sourceAdmissionContext })]
    detail = { file, ...(sourceAdmissionContext ? { sourceAdmission: sourceAdmissionContext } : {}) }
    break
  }
  case 'drift': {
    const reviewed = whatIfFingerprint(readJson('--reviewed'))
    const fresh = whatIfFingerprint(readJson('--fresh'))
    defects = reviewed === fresh ? [] : ['WHAT_IF_DRIFT_SINCE_REVIEW']
    detail = { reviewed, fresh }
    break
  }
  default:
    process.stderr.write('usage: union-eyes-v2-staging-gate-cli.mjs --gate <manifest|attest|parameters|account|what-if|change-record|drift> ...\n')
    process.exit(2)
}

const ok = defects.length === 0
process.stdout.write(`${JSON.stringify({ gate, ok, defects, ...detail })}\n`)
process.exit(ok ? 0 : 1)
