const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')
const { test } = require('node:test')

const source = process.env.REGISTRATION_SOURCE || __dirname
const digest = (sql) => crypto.createHash('sha256').update(sql).digest('hex')
for (const stream of ['platform', 'cache']) {
  const key = stream === 'platform' ? 'platform' : 'scoped'
  const tail = stream === 'platform' ? '0088_baseline' : '0062_baseline'
  const tag = stream === 'platform' ? '0089_forward' : '0063_forward'
  const fixture = (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ue-migration-registration-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const codemods = path.join(root, 'apps/union-eyes/scripts/codemods')
    const dir = path.join(root, 'apps/union-eyes/db', `migrations-${stream}`)
    fs.mkdirSync(codemods, { recursive: true })
    fs.mkdirSync(path.join(dir, 'meta'), { recursive: true })
    for (const name of [`register-${stream}-migration.cjs`, 'migration-registration.cjs']) {
      if (fs.existsSync(path.join(source, name))) fs.copyFileSync(path.join(source, name), path.join(codemods, name))
    }
    const journal = path.join(dir, 'meta/_journal.json')
    const lineage = path.join(root, 'tooling/scripts/lib/ue-approved-migration-lineage.json')
    const readme = path.join(dir, 'README.md')
    fs.mkdirSync(path.dirname(lineage), { recursive: true })
    fs.writeFileSync(journal, JSON.stringify({ entries: [{ idx: 0, version: '7', when: 1000, tag: tail, breakpoints: true }] }, null, 2) + '\n')
    fs.writeFileSync(lineage, JSON.stringify({ platform: key === 'platform' ? [{ tag: tail, sha256: digest('SELECT 1;\n') }] : [], scoped: key === 'scoped' ? [{ tag: tail, sha256: digest('SELECT 1;\n') }] : [], registeredAdditions: { platform: [], scoped: [] } }, null, 2) + '\n')
    fs.writeFileSync(path.join(dir, tail + '.sql'), 'SELECT 1;\n')
    fs.writeFileSync(path.join(dir, tag + '.sql'), 'SELECT 2;\n')
    fs.writeFileSync(readme, `| Migration | Purpose |\n| --- | --- |\n| \`${tail}\` | Baseline |\n`)
    return {
      dir, journal, lineage,
      snapshot: () => [journal, lineage, readme].map((file) => fs.readFileSync(file, 'utf8')),
      run: (target = tag) => spawnSync(process.execPath, [path.join(codemods, `register-${stream}-migration.cjs`), target, 'Neutral forward migration', ...(stream === 'platform' ? ['Neutral purpose'] : []), 'codex/ue-migration-convergence'], { encoding: 'utf8' }),
    }
  }

  test(`${stream}: registers a forward addition once and derives increasing journal coordinates`, (t) => {
    const f = fixture(t)
    assert.equal(f.run().status, 0)
    const after = f.snapshot()
    assert.equal(f.run().status, 0)
    assert.deepEqual(f.snapshot(), after)
    const entry = JSON.parse(fs.readFileSync(f.journal)).entries.at(-1)
    assert.equal(entry.idx, 1)
    assert.ok(entry.when > 1000)
    assert.equal(entry.tag, tag)
    const registered = JSON.parse(fs.readFileSync(f.lineage)).registeredAdditions[key][0]
    assert.equal(registered.sha256, digest('SELECT 2;\n'))
    assert.equal(registered.status, 'UNQUALIFIED')
    assert.equal(registered.introducedBy, 'codex/ue-migration-convergence')
  })

  test(`${stream}: refuses changed registered content without changing any generated artifact`, (t) => {
    const f = fixture(t)
    assert.equal(f.run().status, 0)
    const before = f.snapshot()
    fs.writeFileSync(path.join(f.dir, tag + '.sql'), 'SELECT 3;\n')
    assert.notEqual(f.run().status, 0)
    assert.deepEqual(f.snapshot(), before)
  })

  test(`${stream}: refuses a number collision before writes`, (t) => {
    const f = fixture(t)
    const other = tail.replace('_baseline', '_collision')
    fs.writeFileSync(path.join(f.dir, other + '.sql'), 'SELECT 2;\n')
    const before = f.snapshot()
    assert.notEqual(f.run(other).status, 0)
    assert.deepEqual(f.snapshot(), before)
  })

  test(`${stream}: refuses missing SQL before journal writes`, (t) => {
    const f = fixture(t)
    fs.unlinkSync(path.join(f.dir, tag + '.sql'))
    const before = f.snapshot()
    assert.notEqual(f.run().status, 0)
    assert.deepEqual(f.snapshot(), before)
  })

  test(`${stream}: refuses an addition before the existing journal tail`, (t) => {
    const f = fixture(t)
    fs.writeFileSync(path.join(f.dir, '0002_out_of_order.sql'), 'SELECT 2;\n')
    const before = f.snapshot()
    assert.notEqual(f.run('0002_out_of_order').status, 0)
    assert.deepEqual(f.snapshot(), before)
  })

  test(`${stream}: refuses inconsistent existing registration before writes`, (t) => {
    const f = fixture(t)
    const journal = JSON.parse(fs.readFileSync(f.journal))
    journal.entries.push({ idx: 1, when: 2000, tag, version: '7', breakpoints: true })
    fs.writeFileSync(f.journal, JSON.stringify(journal))
    const before = f.snapshot()
    assert.notEqual(f.run().status, 0)
    assert.deepEqual(f.snapshot(), before)
  })

  test(`${stream}: refuses altered baseline content without registering a replacement digest`, (t) => {
    const f = fixture(t)
    const before = f.snapshot()
    fs.writeFileSync(path.join(f.dir, tail + '.sql'), 'SELECT 9;\n')
    assert.notEqual(f.run(tail).status, 0)
    assert.deepEqual(f.snapshot(), before)
  })
}
