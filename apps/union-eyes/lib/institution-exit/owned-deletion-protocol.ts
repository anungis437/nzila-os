/** Qualification-only owned local objects. No API route creates these capabilities.
 * The constructor chooses its own temporary directory, loopback server and opaque bearer.
 * There is no caller-supplied provider URL, directory, live tenant object or cloud client. */
import { createServer, type Server } from 'node:http'
import { mkdtemp, writeFile, readFile, rename, unlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, randomUUID, randomBytes } from 'node:crypto'
import type { InstitutionExitActor, InstitutionExitReceipt } from './contract'
type Binding = InstitutionExitActor & { requestId: string }
type Payload = Extract<InstitutionExitReceipt, { kind: 'owned_synthetic_deletion_observation' }>
declare const targetBrand: unique symbol
declare const observationBrand: unique symbol
export type OwnedSyntheticTarget = { readonly [targetBrand]: true }
export type OwnedSyntheticObservation = { readonly [observationBrand]: true }
interface ObjectRecord {
  version: string
  etag: string
  bytes: string
}
interface Lease {
  fixtureId: string
  binding: Binding
  url: string
  cap: string
  directory: string
  server: Server
  expires: number
  disposed: boolean
  known: Set<string>
  dropAfterDelete: boolean
  replaceAfterHead: Buffer | null
  queue: Promise<unknown>
}
const targets = new WeakMap<object, Lease>(),
  observations = new WeakMap<object, { binding: Binding; payload: Payload }>()
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const digest = (value: Buffer | string) => createHash('sha256').update(value).digest('hex')
function leaseFor(target: OwnedSyntheticTarget) {
  const lease = target && typeof target === 'object' ? targets.get(target) : undefined
  if (!lease || lease.disposed || Date.now() > lease.expires)
    throw Error('OWNED_SYNTHETIC_TARGET_REQUIRED')
  return lease
}
export function readOwnedSyntheticObservation(
  value: OwnedSyntheticObservation,
  binding: Binding,
): Payload {
  const record = value && typeof value === 'object' ? observations.get(value) : undefined
  if (
    !record ||
    (['organizationId', 'userId', 'requestId'] as const).some(
      (key) => binding[key] !== record.binding[key],
    )
  )
    throw Error('OWNED_SYNTHETIC_OBSERVATION_REQUIRED')
  return { ...record.payload }
}
function observation(
  lease: Lease,
  objectId: string,
  deletionOperationId: string,
  expectedETag: string,
  outcome: Payload['outcome'],
  attempt: number,
) {
  // Deterministic per-attempt/outcome id makes lost-ack retry safe without reusing another operation.
  const hex = digest(lease.cap + ':' + deletionOperationId + ':' + attempt + ':' + outcome)
  const operationId =
    hex.slice(0, 8) +
    '-' +
    hex.slice(8, 12) +
    '-4' +
    hex.slice(13, 16) +
    '-8' +
    hex.slice(17, 20) +
    '-' +
    hex.slice(20, 32)
  const payload: Payload = {
    kind: 'owned_synthetic_deletion_observation',
    fixtureId: lease.fixtureId,
    objectId,
    operationId,
    deletionOperationId,
    expectedETag,
    outcome,
    attempt,
    liveTenantDeletion: false,
    scope: 'owned_synthetic_fixture_only',
  }
  const opaque = Object.freeze({}) as OwnedSyntheticObservation
  observations.set(opaque, { binding: lease.binding, payload })
  return opaque
}
const recordFor = async (lease: Lease, id: string) => {
  try {
    return JSON.parse(await readFile(join(lease.directory, id), 'utf8')) as ObjectRecord
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}
async function put(lease: Lease, id: string, bytes: Buffer) {
  if (!lease.known.has(id) || bytes.length > 65536) throw Error('OWNED_OBJECT_REQUIRED')
  const version = randomUUID(),
    record = {
      version,
      etag: digest(Buffer.concat([Buffer.from(version + ':'), bytes])),
      bytes: bytes.toString('base64'),
    }
  const temporary = join(lease.directory, id + '.' + randomUUID() + '.tmp')
  await writeFile(temporary, JSON.stringify(record), { mode: 0o600 })
  await rename(temporary, join(lease.directory, id))
  return record
}
/** Explicit disposable test factory. Its only destructive cleanup is its own unexposed mkdtemp directory. */
export async function createOwnedSyntheticExitTarget(binding: Binding) {
  if (
    !uuid.test(binding.organizationId) ||
    !uuid.test(binding.requestId) ||
    !binding.userId ||
    binding.userId.length > 255
  )
    throw Error('EXPLICIT_SYNTHETIC_BINDING_REQUIRED')
  const directory = await mkdtemp(join(tmpdir(), 'ue-exit-owned-')),
    cap = randomBytes(32).toString('hex'),
    fixtureId = randomUUID()
  const lease = {} as Lease
  const server = createServer((request, response) => {
    const run = async () => {
      if (
        lease.disposed ||
        Date.now() > lease.expires ||
        request.headers.authorization !== 'Bearer ' + lease.cap
      ) {
        response.writeHead(403)
        response.end()
        return
      }
      const id = request.url?.slice(1) ?? ''
      if (!uuid.test(id) || !lease.known.has(id)) {
        response.writeHead(404)
        response.end()
        return
      }
      const record = await recordFor(lease, id)
      if (request.method === 'HEAD') {
        response.writeHead(
          record ? 200 : 404,
          record ? { ETag: '"' + record.etag + '"', 'X-Owned-Version': record.version } : {},
        )
        response.end()
        if (record && lease.replaceAfterHead) {
          const bytes = lease.replaceAfterHead
          lease.replaceAfterHead = null
          await put(lease, id, bytes)
        }
        return
      }
      if (request.method === 'DELETE') {
        if (!record) {
          response.writeHead(404)
          response.end()
          return
        }
        if (request.headers['if-match'] !== '"' + record.etag + '"') {
          response.writeHead(412)
          response.end()
          return
        }
        await unlink(join(lease.directory, id))
        if (lease.dropAfterDelete) {
          lease.dropAfterDelete = false
          request.socket.destroy()
          return
        }
        response.writeHead(204)
        response.end()
        return
      }
      response.writeHead(405)
      response.end()
    }
    lease.queue = lease.queue.then(run, run).catch(() => {
      if (!response.headersSent) response.writeHead(503)
      response.end()
    })
  })
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
  } catch (error) {
    await rm(directory, { recursive: true })
    throw error
  }
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('OWNED_LOOPBACK_LISTENER_REQUIRED')
  Object.assign(lease, {
    fixtureId,
    binding: { ...binding },
    url: 'http://127.0.0.1:' + address.port,
    cap,
    directory,
    server,
    expires: Date.now() + 300000,
    disposed: false,
    known: new Set<string>(),
    dropAfterDelete: false,
    replaceAfterHead: null,
    queue: Promise.resolve(),
  })
  const target = Object.freeze({}) as OwnedSyntheticTarget
  targets.set(target, lease)
  return {
    target,
    fixtureId,
    async createObject(bytes: Buffer) {
      leaseFor(target)
      const objectId = randomUUID()
      lease.known.add(objectId)
      const record = await put(lease, objectId, bytes)
      return { objectId, etag: record.etag }
    },
    async inspect(objectId: string) {
      leaseFor(target)
      if (!lease.known.has(objectId)) throw Error('OWNED_OBJECT_REQUIRED')
      await lease.queue
      const record = await recordFor(lease, objectId)
      return record ? { etag: record.etag, bytes: Buffer.from(record.bytes, 'base64') } : null
    },
    loseNextDeleteAcknowledgement() {
      leaseFor(target)
      lease.dropAfterDelete = true
    },
    replaceAfterNextHead(bytes: Buffer) {
      leaseFor(target)
      if (bytes.length > 65536) throw Error('OWNED_OBJECT_SIZE')
      lease.replaceAfterHead = Buffer.from(bytes)
    },
    async dispose() {
      if (lease.disposed) return
      lease.disposed = true
      await lease.queue
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      )
      await rm(directory, { recursive: true })
      targets.delete(target)
    },
  }
}
export async function verifyOwnedSyntheticDeletion(
  target: OwnedSyntheticTarget,
  input: { objectId: string; deletionOperationId: string; expectedETag: string; attempt: number },
  record: (observation: OwnedSyntheticObservation) => Promise<unknown>,
) {
  const lease = leaseFor(target)
  if (
    !lease.known.has(input.objectId) ||
    !uuid.test(input.deletionOperationId) ||
    !/^[a-f0-9]{64}$/.test(input.expectedETag) ||
    !Number.isInteger(input.attempt) ||
    input.attempt < 1 ||
    input.attempt > 10
  )
    throw Error('EXACT_OWNED_DELETE_PLAN_REQUIRED')
  const emit = async (outcome: Payload['outcome']) => {
    await record(
      observation(
        lease,
        input.objectId,
        input.deletionOperationId,
        input.expectedETag,
        outcome,
        input.attempt,
      ),
    )
    return outcome
  }
  // Durable intent must commit before any provider effect. A failure here makes no DELETE call.
  await emit('started')
  const headers = { Authorization: 'Bearer ' + lease.cap },
    url = lease.url + '/' + input.objectId
  let response: Response
  try {
    response = await fetch(url, { method: 'HEAD', headers, signal: AbortSignal.timeout(2000) })
  } catch {
    return emit('uncertain')
  }
  if (response.status === 404) return emit('verified_absent')
  if (response.status !== 200) return emit('uncertain')
  if (response.headers.get('etag') !== '"' + input.expectedETag + '"') return emit('blocked_etag')
  try {
    response = await fetch(url, {
      method: 'DELETE',
      headers: { ...headers, 'If-Match': '"' + input.expectedETag + '"' },
      signal: AbortSignal.timeout(2000),
    })
  } catch {
    return emit('uncertain')
  }
  if (response.status === 412) return emit('blocked_etag')
  if (![204, 404].includes(response.status)) return emit('uncertain')
  try {
    response = await fetch(url, { method: 'HEAD', headers, signal: AbortSignal.timeout(2000) })
  } catch {
    return emit('uncertain')
  }
  return emit(response.status === 404 ? 'verified_absent' : 'uncertain')
}
