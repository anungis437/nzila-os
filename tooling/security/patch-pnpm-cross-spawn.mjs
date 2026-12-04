/** Docker build-only substitution of one exact published pnpm10.33.0 vendor bundle.
 * Replace both executable bundled code and the external package; never metadata alone.
 * Unknown upstream bytes or package trees refuse before any write. No workspace install.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, writeFileSync, readdirSync, copyFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const sha = value => createHash('sha256').update(value).digest('hex')
const ORIGINAL_BUNDLE = 'cdd88c62c16accc702dcf6a6103b4c5ca61e1f0d3883ed24a8941423248f8dca'
const ORIGINAL_BLOCK = '793314559acfab9b71f01a10a430b155cac8b594ea5d78085c58b26d2063db9d'
const VENDOR_FILES = {
  "LICENSE": "aaa78451b6fecd1b9c4594c796c133c0e90cad100372ff8bc6de615e9ef9adf1",
  "lib/enoent.js": "0f9aab5c708991cf01d3fda557318c4600a46071138742ee8596244f7fd73ef5",
  "lib/util/escape.js": "794cf4deead681eb67d425179b349efb7d22e0cf20b39bb6de2682dbe923270a",
  "index.js": "b8e01cb18ba87ee1b0e5eb2eb1ce6cbb25a2bdd229f9e08671f8a10ed7e3ad35",
  "lib/parse.js": "6e0e19bd5e93ed64d79c26d3ef8a2ee3efe212b24bc74af4520c69e418ddc6fd",
  "lib/util/readShebang.js": "db43f4cd694638b5bc9d2f5ce8d215d1a1a6780ceeffec6412327098b52bbee9",
  "lib/util/resolveCommand.js": "e525fe739aba01cf5eee6473df449cdda93df6266effa8eae0fcfb9a4e6c5de6",
  "package.json": "d52ca1a499ad77b112979897e31b7f225cffde5bba73eab925dddb8eecd33c30",
  "README.md": "907f2b5bad5e9132dfbaae36a55d03261dca99091860f352f639a53ce7d5e504"
}
function regular(file) { assert(lstatSync(file).isFile() && !lstatSync(file).isSymbolicLink(), 'Regular vendor file required'); return readFileSync(file) }
export function patchPnpmCrossSpawn(pnpmRoot, replacementRoot) {
  assert(path.isAbsolute(pnpmRoot) && path.isAbsolute(replacementRoot), 'Absolute private build roots required')
  for (const root of [pnpmRoot, replacementRoot]) assert(lstatSync(root).isDirectory() && !lstatSync(root).isSymbolicLink(), 'Real package directory required')
  const pkg = JSON.parse(regular(path.join(pnpmRoot, 'package.json')))
  assert(pkg.name === 'pnpm' && pkg.version === '10.33.0', 'Exact pnpm10.33.0 required')
  const bundle = path.join(pnpmRoot, 'dist/pnpm.cjs'), original = regular(bundle).toString()
  assert.equal(sha(original), ORIGINAL_BUNDLE, 'Unknown upstream pnpm executable; substitution refused')
  const target = path.join(pnpmRoot, 'dist/node_modules/cross-spawn')
  const old = JSON.parse(regular(path.join(target, 'package.json')))
  assert(old.name === 'cross-spawn' && old.version === '7.0.6', 'Exact original external package required')
  for (const [relative, digest] of Object.entries(VENDOR_FILES)) {
    assert.equal(sha(regular(path.join(replacementRoot, relative))), digest, 'Official cross-spawn7.1.0 bytes required: ' + relative)
    if (existsSync(path.join(target, relative))) regular(path.join(target, relative))
    else assert.equal(relative, 'README.md', 'Only the unbundled upstream README may be absent')
  }
  const expected = JSON.parse(regular(path.join(replacementRoot, 'package.json')))
  assert.deepEqual(expected.dependencies, old.dependencies, 'Unchanged vendor dependency ranges required')
  const dependencyVersions = { 'node_modules/which': '2.0.2', '../path-key': '3.1.1', '../shebang-command': '2.0.0' }
  for (const [relative, version] of Object.entries(dependencyVersions))
    assert.equal(JSON.parse(regular(path.join(target, relative, 'package.json'))).version, version, 'Exact existing compatible vendor dependency required')
  const found = []
  function visit(root) {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const file = path.join(root, entry.name)
      assert(!entry.isSymbolicLink(), 'Vendor package tree must not contain links')
      if (entry.isDirectory()) visit(file)
      else if (entry.name === 'package.json' && JSON.parse(regular(file)).name === 'cross-spawn') found.push(file)
    }
  }
  visit(path.join(pnpmRoot, 'dist/node_modules'))
  assert.deepEqual(found, [path.join(target, 'package.json')], 'Exactly one external cross-spawn copy required')
  const start = original.indexOf('// ../node_modules/.pnpm/cross-spawn@7.0.6/node_modules/cross-spawn/lib/util/resolveCommand.js')
  const last = original.indexOf('// ../node_modules/.pnpm/cross-spawn@7.0.6/node_modules/cross-spawn/index.js', start)
  const end = original.indexOf('\n// ', last + 5)
  assert(start >= 0 && last > start && end > last, 'Complete embedded vendor family required')
  const block = original.slice(start, end)
  assert.equal(sha(block), ORIGINAL_BLOCK)
  const outside = original.slice(0, start) + original.slice(end)
  for (const name of ['require_resolveCommand', 'require_escape', 'require_shebang_regex', 'require_shebang_command', 'require_readShebang', 'require_parse3', 'require_enoent'])
    assert(!new RegExp('\\b' + name + '\\b').test(outside), 'Shared internal helper cannot be removed: ' + name)
  assert(!outside.includes('cross-spawn@7.0.6'), 'Unreplaced embedded vendor copy')
  const replacement = '// Official cross-spawn7.1.0 external vendor module (all original embedded helpers removed).\nvar require_cross_spawn = () => require("cross-spawn");\n'
  const patched = original.slice(0, start) + replacement + original.slice(end)
  for (const relative of Object.keys(VENDOR_FILES)) copyFileSync(path.join(replacementRoot, relative), path.join(target, relative))
  writeFileSync(bundle, patched)
  for (const [relative, digest] of Object.entries(VENDOR_FILES)) assert.equal(sha(regular(path.join(target, relative))), digest)
  assert.equal(readFileSync(bundle, 'utf8'), patched)
  return { pnpmVersion: pkg.version, crossSpawnVersion: expected.version, embeddedOriginalRemoved: true, replacementVendorFiles: Object.keys(VENDOR_FILES).length, originalBundleSha256: ORIGINAL_BUNDLE, patchedBundleSha256: sha(patched) }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv.length, 4, 'pnpm root and official replacement root required')
  console.log(JSON.stringify(patchPnpmCrossSpawn(process.argv[2], process.argv[3])))
}
