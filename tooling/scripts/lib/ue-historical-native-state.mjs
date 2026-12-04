/** Exact source boundary for local/CI disposable historical fixtures. No deployed target. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
export const sha = bytes => createHash('sha256').update(bytes).digest('hex')
export const reference = file => ({ path: file, sha256: sha(fs.readFileSync(file)) })
export function boundJson(reference) {
  assert(path.isAbsolute(reference.path)); assert.match(reference.sha256, /^[a-f0-9]{64}$/)
  assert.equal(fs.lstatSync(reference.path).isFile(), true)
  assert.deepEqual(reference, { path: reference.path, sha256: sha(fs.readFileSync(reference.path)) })
  return JSON.parse(fs.readFileSync(reference.path))
}
export function writePrivate(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  return reference(file)
}
export function sourceSnapshot(root) {
  assert(path.isAbsolute(root))
  const git = args => execFileSync('git', args, { cwd: root, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } })
  const names = git(['ls-files', '--cached', '--others', '--exclude-standard', '-z']).toString().split('\0').filter(Boolean)
  const files = {}
  for (const name of [...new Set(names)].sort()) {
    assert(!path.isAbsolute(name) && !name.split('/').includes('..'))
    try {
      const file = path.join(root, name), stat = fs.lstatSync(file)
      assert(stat.isFile() || stat.isSymbolicLink())
      files[name] = { kind: stat.isSymbolicLink() ? 'symlink' : 'file', sha256: sha(stat.isSymbolicLink() ? 'SYMLINK\0' + fs.readlinkSync(file) : fs.readFileSync(file)) }
    } catch (error) { if (error.code === 'ENOENT') files[name] = { kind: 'missing', sha256: null }; else throw error }
  }
  const head = git(['rev-parse', 'HEAD']).toString().trim()
  assert.match(head, /^[a-f0-9]{40}$/)
  return { head, files, digest: sha(JSON.stringify({ head, files })) }
}
export function assertSource(expected, actual) {
  for (const record of [expected, actual]) assert.equal(record.digest, sha(JSON.stringify({ head: record.head, files: record.files })))
  assert.equal(actual.head, expected.head); assert.equal(actual.digest, expected.digest, 'Historical fixture source changed')
}
