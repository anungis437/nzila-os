const fs = require('node:fs')
const crypto = require('node:crypto')
const path = require('node:path')

// Validate every input before updating any generated registration artifact.
function registerMigration({ root, stream, tag, note, purpose, introducedBy = 'agents/ue-cursor-final-closure' }) {
  if (!/^\d{4}_[a-z0-9_]+$/.test(tag || '') || !note || (stream === 'platform' && !purpose)) {
    throw new Error('A numeric migration tag, lineage note and platform purpose are required')
  }
  const dir = path.join(root, 'apps/union-eyes/db', stream === 'platform' ? 'migrations-platform' : 'migrations-cache')
  const journalPath = path.join(dir, 'meta/_journal.json')
  const lineagePath = path.join(root, 'tooling/scripts/lib/ue-approved-migration-lineage.json')
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'))
  const lineage = JSON.parse(fs.readFileSync(lineagePath, 'utf8'))
  const entries = lineage.registeredAdditions?.[stream]
  if (!Array.isArray(entries) || !Array.isArray(lineage[stream]) || !journal.entries?.length) {
    throw new Error('Malformed migration journal or approved lineage')
  }
  const sql = fs.readFileSync(path.join(dir, tag + '.sql'), 'utf8').replace(/\r\n/g, '\n')
  const sha256 = crypto.createHash('sha256').update(sql).digest('hex')
  const allRegistered = [...lineage[stream], ...entries]
  const registered = allRegistered.find((entry) => entry.tag === tag)
  if (registered && registered.sha256 !== sha256) {
    throw new Error(`Registered migration content changed: ${tag}; preserve its digest and add a forward migration`)
  }
  const prefix = tag.slice(0, 4)
  const collision = [...journal.entries, ...allRegistered].find((entry) => entry.tag !== tag && entry.tag.slice(0, 4) === prefix)
  if (collision) throw new Error(`Migration number collision: ${tag} conflicts with ${collision.tag}`)
  if (journal.entries.some((entry) => entry.tag === tag) !== Boolean(registered)) {
    throw new Error(`Migration registration is inconsistent: ${tag}; reconcile the journal and lineage before registering`)
  }
  const last = journal.entries.at(-1)
  if (!registered && Number(prefix) <= Number(last.tag.slice(0, 4))) {
    throw new Error(`Migration must follow the current journal tail: ${tag} <= ${last.tag}`)
  }
  const readmePath = path.join(dir, 'README.md')
  let readme = stream === 'platform' ? fs.readFileSync(readmePath, 'utf8') : null
  if (registered) return { tag, sha256 }
  if (readme !== null && !readme.includes('`' + tag + '`')) {
    const rows = readme.split('\n')
    const lastRow = rows.map((row, index) => (/^\| `\d{4}_/.test(row) ? index : -1)).filter((index) => index >= 0).pop()
    if (lastRow === undefined) throw new Error('Platform README migration table is absent')
    rows.splice(lastRow + 1, 0, `| \`${tag}\` | ${purpose} Registered as an UNQUALIFIED addition in \`tooling/scripts/lib/ue-approved-migration-lineage.json\`. |`)
    readme = rows.join('\n')
  }
  journal.entries.push({ idx: last.idx + 1, version: '7', when: last.when + 10_000_000, tag, breakpoints: true })
  entries.push({ tag, sha256, status: 'UNQUALIFIED', introducedBy, note })
  fs.writeFileSync(journalPath, JSON.stringify(journal, null, 2) + '\n')
  fs.writeFileSync(lineagePath, JSON.stringify(lineage, null, 2) + '\n')
  if (readme !== null) fs.writeFileSync(readmePath, readme)
  return { tag, sha256 }
}

module.exports = { registerMigration }
