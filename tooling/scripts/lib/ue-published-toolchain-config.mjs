/** Close configuration from the selected publication; never substitute checkout configuration. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const safe = name => { assert(!path.posix.isAbsolute(name) && !name.split('/').some(part => !part || part === '.' || part === '..'), 'Published config path escaped its source graph'); return name }
export function compilePublishedToolchainConfig({ entries, read }) {
  const files = new Set(), edges = [], links = new Map(), active = new Set(), done = new Set()
  const include = name => { safe(name); assert(entries.has(name), 'Required published config absent: ' + name); assert.equal(entries.get(name).mode, '100644'); files.add(name); return JSON.parse(read(name).toString()) }
  const packages = new Map()
  for (const name of entries.keys()) if (/^packages\/[^/]+\/package.json$/.test(name)) { const value = JSON.parse(read(name).toString()); if (value.name) { assert(!packages.has(value.name), 'Ambiguous published config package'); packages.set(value.name, { manifest: name, folder: path.posix.dirname(name), value }) } }
  function visit(name) {
    assert(!active.has(name), 'Published config extends cycle: ' + name)
    if (done.has(name)) return
    active.add(name)
    const value = include(name)
    if (value.extends !== undefined) {
      const bases = Array.isArray(value.extends) ? value.extends : [value.extends]
      assert(bases.length > 0)
      for (const spec of bases) {
        assert.equal(typeof spec, 'string'); let target
        if (spec.startsWith('.')) {
          target = safe(path.posix.normalize(path.posix.join(path.posix.dirname(name), spec)))
          if (!entries.has(target) && entries.has(target + '.json')) target += '.json'
        } else {
          const pkgName = [...packages.keys()].filter(pkg => spec === pkg || spec.startsWith(pkg + '/')).sort((a,b) => b.length-a.length)[0]
          assert(pkgName, 'Published config package absent: ' + spec)
          const pkg = packages.get(pkgName), key = spec === pkgName ? '.' : './' + spec.slice(pkgName.length + 1)
          include(pkg.manifest)
          const exported = typeof pkg.value.exports === 'string' && key === '.' ? pkg.value.exports : pkg.value.exports?.[key]
          assert.equal(typeof exported, 'string', 'Published config export must be a fixed source path: ' + spec)
          assert(exported.startsWith('./'), 'Published config package export escaped its package')
          target = safe(path.posix.normalize(path.posix.join(pkg.folder, exported)))
          assert(target.startsWith(pkg.folder + '/'), 'Published config package export escaped its package')
          // An app-local overlay avoids writing through the shared root node_modules symlink.
          const alias = 'apps/union-eyes/node_modules/' + pkgName
          links.set(alias, { path: alias, target: pkg.folder, package: pkgName, manifest: pkg.manifest })
          edges.push({ from: name, spec, to: pkg.manifest, kind: 'PUBLISHED_CONFIG_PACKAGE_EXPORT' })
        }
        edges.push({ from: name, spec, to: target, kind: 'PUBLISHED_CONFIG_EXTENDS' }); visit(target)
      }
    }
    active.delete(name); done.add(name)
  }
  const optionalRoot = ['tsconfig.json', 'tsconfig.base.json'].map(name => ({ path: name, presentInPublication: entries.has(name) }))
  for (const row of optionalRoot) if (row.presentInPublication) visit(row.path)
  visit('apps/union-eyes/tsconfig.json')
  return Object.freeze({ version: 'UE_PUBLISHED_TOOLCHAIN_CONFIG_CLOSURE/1', files: [...files].sort().map(name => ({ path: name, sha256: sha(read(name)) })), edges, packageLinks: [...links.values()], optionalRoot, sourceSelection: 'EXACT_PUBLICATION_BLOBS', currentConfigFallback: false })
}
export function installPublishedToolchainLinks(root, closure) {
  const base = fs.realpathSync(root)
  for (const link of closure.packageLinks) {
    safe(link.path); safe(link.target)
    const destination = path.join(base, link.path), target = path.join(base, link.target)
    assert(fs.lstatSync(target).isDirectory(), 'Published config package was not materialized')
    let current = base
    for (const part of path.posix.dirname(link.path).split('/')) {
      current = path.join(current, part)
      if (!fs.existsSync(current)) fs.mkdirSync(current, { mode: 0o700 })
      assert(fs.lstatSync(current).isDirectory() && !fs.lstatSync(current).isSymbolicLink(), 'Refuse shared dependency mutation')
    }
    assert(!fs.existsSync(destination), 'Published config alias already exists')
    fs.symlinkSync(path.relative(path.dirname(destination), target), destination, 'dir')
    assert.equal(fs.realpathSync(destination), fs.realpathSync(target))
  }
}
export function assertPublishedToolchainConfig(root, closure) {
  for (const file of closure.files) { const name = path.join(root, file.path); assert(fs.lstatSync(name).isFile()); assert.equal(sha(fs.readFileSync(name)), file.sha256, 'Published config changed: ' + file.path) }
  for (const link of closure.packageLinks) assert.equal(fs.realpathSync(path.join(root, link.path)), fs.realpathSync(path.join(root, link.target)))
}

/** Pure source/toolchain admission, before any historical container or PG connection. */
export function auditPublishedToolchains(repoRoot, outputDirectory) {
  assert(path.isAbsolute(outputDirectory) && !fs.existsSync(outputDirectory))
  assert(outputDirectory !== repoRoot && !outputDirectory.startsWith(repoRoot + path.sep))
  fs.mkdirSync(outputDirectory, { mode: 0o700 })
  const git = args => execFileSync('git', ['-c', 'core.fsmonitor=false', ...args], { cwd: repoRoot, maxBuffer: 64 * 1024 ** 2, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } })
  const tsxCli = createRequire(path.join(repoRoot, 'package.json')).resolve('tsx/cli'), results = []
  for (const [epoch, publication] of Object.entries({ declared: 'fbd697f5144ef369d818808079ed7fee84a945b9', convergence: 'fbd697f5144ef369d818808079ed7fee84a945b9', minimum: '6a60c95c9de17e9343e0414bb51766afbc190054', p4: '3c57086c84ed81039afebc4bb0f98d99ce7ced2a' })) {
    assert.equal(git(['rev-parse', publication + '^{commit}']).toString().trim(), publication)
    const entries = new Map(git(['ls-tree', '-rz', '--full-tree', publication]).toString().split('\0').filter(Boolean).map(row => { const match = row.match(/^(\d+) blob ([a-f0-9]{40})\t(.+)$/); assert(match); return [match[3], { mode: match[1], blob: match[2] }] }))
    const read = name => { assert(entries.has(name)); return git(['cat-file', 'blob', entries.get(name).blob]) }
    const closure = compilePublishedToolchainConfig({ entries, read }), root = path.join(outputDirectory, epoch)
    fs.mkdirSync(root, { mode: 0o700 })
    for (const name of new Set([...closure.files.map(file => file.path), 'package.json', 'apps/union-eyes/package.json'])) { const target = path.join(root, name); fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 }); fs.writeFileSync(target, read(name), { flag: 'wx', mode: 0o600 }) }
    fs.symlinkSync(path.join(repoRoot, 'node_modules'), path.join(root, 'node_modules'), 'dir')
    installPublishedToolchainLinks(root, closure); assertPublishedToolchainConfig(root, closure)
    const probe = path.join(root, 'apps/union-eyes/UE_TOOLCHAIN_PROBE.ts'), entry = path.join(root, 'apps/union-eyes/UE_TOOLCHAIN_ENTRY.cts')
    fs.writeFileSync(probe, 'export const publishedConfigProbe: string = "PUBLISHED_TOOLCHAIN_PROBE";\n', { flag: 'wx', mode: 0o600 })
    fs.writeFileSync(entry, 'const source = require("@/UE_TOOLCHAIN_PROBE");if(source.publishedConfigProbe!=="PUBLISHED_TOOLCHAIN_PROBE")throw Error("Published alias failed");process.stdout.write(source.publishedConfigProbe);\n', { flag: 'wx', mode: 0o600 })
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, LANG: process.env.LANG, NODE_ENV: 'test', TSX_TSCONFIG_PATH: path.join(root, 'apps/union-eyes/tsconfig.json') }
    const run = () => spawnSync(process.execPath, [tsxCli, entry], { cwd: root, env, encoding: 'utf8', timeout: 30000, maxBuffer: 1024 ** 2 })
    const positive = run(); fs.writeFileSync(path.join(root, 'TSX_POSITIVE.json'), JSON.stringify({ status: positive.status, signal: positive.signal, stdout: positive.stdout, stderr: positive.stderr }, null, 2), { flag: 'wx', mode: 0o600 })
    assert.equal(positive.status, 0, 'Actual published TSX config admission failed: ' + epoch); assert.equal(positive.stdout, 'PUBLISHED_TOOLCHAIN_PROBE')
    // Prove the real loader reads the recovered base, rather than finding a current fallback.
    const base = path.join(root, 'packages/config/tsconfig.base.json'), saved = fs.readFileSync(base)
    let negative
    try { fs.unlinkSync(base); negative = run() } finally { fs.writeFileSync(base, saved, { flag: 'wx', mode: 0o600 }) }
    fs.writeFileSync(path.join(root, 'TSX_MISSING_PUBLISHED_BASE.json'), JSON.stringify({ status: negative.status, signal: negative.signal, stdout: negative.stdout, stderr: negative.stderr }, null, 2), { flag: 'wx', mode: 0o600 })
    assert.notEqual(negative.status, 0, 'Actual TSX silently substituted a missing published config'); assert.match(negative.stderr, /tsconfig\.base\.json/)
    assertPublishedToolchainConfig(root, closure)
    results.push({ epoch, publication, closure, files: closure.files.map(file => ({ ...file, gitBlob: entries.get(file.path).blob })), actualTsxPassed: true, actualTsxMissingPublishedBaseRefused: true, selectedMinimumFunctionUsesExplicitCompilerOptions: epoch === 'minimum', nativeExecuted: false })
  }
  const report = { version: 'UE_PUBLISHED_TOOLCHAIN_CONFIG_ADMISSION/1', publishedEpochs: results, actualTsxCli: { path: tsxCli, sha256: sha(fs.readFileSync(tsxCli)) }, currentConfigFallback: false, nativeExecuted: false }
  fs.writeFileSync(path.join(outputDirectory, 'PUBLISHED_TOOLCHAIN_ADMISSION.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  return report
}
