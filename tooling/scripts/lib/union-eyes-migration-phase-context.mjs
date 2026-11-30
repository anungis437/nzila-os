/** Source-verified installed history. This transports journal identities, never
 * observed policy/function names or a catalogue-derived desired programme. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import {
  assertMigrationLedgerIntegrity,
  readLedgerRows,
  readLedgerExceptions,
  ledgerDigest,
} from './union-eyes-migration-ledger.mjs'
export const MIGRATION_PHASE_CONTEXT_VERSION = 'UE_SOURCE_VERIFIED_MIGRATION_PHASE/1'
const witnessed = new WeakSet()
const hash = (value) => createHash('sha256').update(value).digest('hex')
const freeze = (value) => {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze)
    Object.freeze(value)
  }
  return value
}
function sourceJournals(repoRoot) {
  return ['platform', 'scoped'].map((stream) => {
    const directory = path.join(
      repoRoot,
      'apps/union-eyes/db',
      stream === 'platform' ? 'migrations-platform' : 'migrations-cache',
    )
    const journalBytes = fs.readFileSync(path.join(directory, 'meta/_journal.json'), 'utf8'),
      journal = JSON.parse(journalBytes)
    assert(Array.isArray(journal.entries), 'MIGRATION_PHASE_SOURCE_JOURNAL_REQUIRED')
    const tags = new Set(),
      hashes = new Set()
    const entries = journal.entries.map((entry) => {
      assert(
        typeof entry.tag === 'string' &&
          /^\d{4}_[a-z0-9_]+$/.test(entry.tag) &&
          !tags.has(entry.tag),
        'MIGRATION_PHASE_SOURCE_TAG_REFUSED',
      )
      tags.add(entry.tag)
      const sha256 = hash(fs.readFileSync(path.join(directory, entry.tag + '.sql'), 'utf8'))
      assert(!hashes.has(sha256), 'MIGRATION_PHASE_DUPLICATE_SOURCE_HASH_REFUSED')
      hashes.add(sha256)
      return { tag: entry.tag, sha256 }
    })
    return { stream, journalSha256: hash(journalBytes), entries }
  })
}
export function assertSourceVerifiedMigrationPhase(context) {
  assert(
    context && typeof context === 'object' && witnessed.has(context),
    'MIGRATION_PHASE_LIVE_SOURCE_WITNESS_REQUIRED',
  )
  return context
}
export function hasAppliedSourceMigration(context, { stream, tag, sha256 }) {
  assertSourceVerifiedMigrationPhase(context)
  assert(stream === 'platform' || stream === 'scoped', 'MIGRATION_PHASE_STREAM_REFUSED')
  const journal = context.journals.find((value) => value.stream === stream),
    source = journal.entries.find((value) => value.tag === tag)
  assert(source && source.sha256 === sha256, 'MIGRATION_PHASE_UNKNOWN_SOURCE_REFERENCE')
  return journal.appliedPrefix.some((value) => value.tag === tag)
}
/** All source hashes, the full cross-stream ledger and every available sealed
 * attestation must agree before any phase is returned. No ledger row is stamped. */
export async function readSourceVerifiedMigrationPhase(client, { repoRoot }) {
  const journals = sourceJournals(repoRoot)
  const exceptionsPath = path.join(repoRoot, 'apps/union-eyes/db/migration-ledger-exceptions.json')
  const exceptionSource = fs.existsSync(exceptionsPath)
    ? fs.readFileSync(exceptionsPath, 'utf8')
    : null
  const exceptions = readLedgerExceptions(exceptionsPath)
  const integrityJournals = journals.map((journal) => ({
    name: journal.stream,
    entries: journal.entries.map((entry) => ({ tag: entry.tag, hash: entry.sha256 })),
  }))
  const before = await assertMigrationLedgerIntegrity(client, {
    journals: integrityJournals,
    exceptions,
    useAttestation: true,
  })
  const rows = await readLedgerRows(client),
    recorded = new Set(rows.map((row) => row.hash))
  const observed = journals.map((journal) => ({
    ...journal,
    appliedPrefix: journal.entries.filter((entry) => recorded.has(entry.sha256)),
  }))
  const after = await assertMigrationLedgerIntegrity(client, {
    journals: integrityJournals,
    exceptions,
    useAttestation: true,
  })
  assert.deepEqual(before, after, 'MIGRATION_PHASE_LEDGER_CHANGED_DURING_CAPTURE')
  assert(
    rows.length === after.rowCount && ledgerDigest(rows) === after.digest,
    'MIGRATION_PHASE_ROWS_CHANGED_DURING_CAPTURE',
  )
  assert.deepEqual(
    sourceJournals(repoRoot),
    journals,
    'MIGRATION_PHASE_SOURCE_CHANGED_DURING_CAPTURE',
  )
  assert.equal(
    fs.existsSync(exceptionsPath) ? fs.readFileSync(exceptionsPath, 'utf8') : null,
    exceptionSource,
    'MIGRATION_PHASE_EXCEPTION_SOURCE_CHANGED',
  )
  const body = {
    version: MIGRATION_PHASE_CONTEXT_VERSION,
    journals: observed,
    ledger: { rowCount: after.rowCount, sha256: after.digest },
    exceptionsSha256: exceptionSource === null ? null : hash(exceptionSource),
  }
  const context = freeze({ ...body, contextSha256: hash(JSON.stringify(body)) })
  witnessed.add(context)
  return context
}
