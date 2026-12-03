/** Read-only measurements for the existing owned native/Next workload harness. No server or database bootstrap. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import os from 'node:os'
import type pg from 'pg'

export interface CapacityObservation {
  sampledAt: string
  host: {
    cpuCount: number
    availableParallelism: number
    totalMemoryBytes: number
    freeMemoryBytes: number
    loadAverage: number[]
  }
  next: { pid: number; residentBytes: number; cpuPercent: number }
  database: {
    activeConnections: number
    waitingConnections: number
    totalConnections: number
    maxConnections: number
    committed: number
    rolledBack: number
    blocksRead: number
    blocksHit: number
    deadlocks: number
    tempBytes: number
  }
  reminders: {
    due: number
    expiredLeases: number
    oldestDueAgeSeconds: number | null
    sent: number
    failed: number
    deadLetter: number
  }
}

/** Parses `vm_stat`: macOS reports reclaimable inactive and speculative pages apart from fully free ones. */
export function darwinAvailableBytes(vmStat: string): number {
  const pageSize = Number(/page size of (\d+) bytes/.exec(vmStat)?.[1])
  const pages = (label: string) => Number(new RegExp(`^${label}:\\s+(\\d+)\\.`, 'm').exec(vmStat)?.[1])
  const counts = [pages('Pages free'), pages('Pages inactive'), pages('Pages speculative')]
  assert.ok(Number.isInteger(pageSize) && pageSize > 0 && counts.every(Number.isInteger), 'HOST_MEMORY_UNOBSERVED')
  return counts.reduce((sum, n) => sum + n, 0) * pageSize
}

/** Memory a new process can obtain without swapping. Node's os.freemem() counts only fully free pages on macOS, which
 * leaves reclaimable inactive pages out; elsewhere it already reports the kernel's available memory. */
export function availableMemoryBytes(): number {
  if (process.platform !== 'darwin') return os.freemem()
  return darwinAvailableBytes(execFileSync('vm_stat', { encoding: 'utf8', timeout: 5000 }))
}

/** Only an actual same-owner Next process is measured; caller labels such as "sized" are not capacity evidence. */
export async function observeEnterpriseCapacity(
  seed: pg.Client,
  nextPid: number,
): Promise<CapacityObservation> {
  assert.ok(Number.isInteger(nextPid) && nextPid > 1, 'OWNED_NEXT_PID_REQUIRED')
  const processRow = execFileSync('ps', ['-o', 'uid=,pid=,rss=,%cpu=', '-p', String(nextPid)], {
    encoding: 'utf8',
    timeout: 5000,
  })
    .trim()
    .split(/\s+/)
    .map(Number)
  assert.equal(processRow.length, 4, 'NEXT_PROCESS_NOT_FOUND')
  assert.equal(processRow[0], process.getuid?.(), 'NEXT_PROCESS_OWNER_MISMATCH')
  assert.equal(processRow[1], nextPid)
  assert.ok(
    processRow.every(Number.isFinite) && processRow[2] > 0,
    'INVALID_NEXT_PROCESS_MEASUREMENT',
  )
  const database = (
    await seed.query<CapacityObservation['database']>(`SELECT
    (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND state='active') AS "activeConnections",
    (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock') AS "waitingConnections",
    (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database()) AS "totalConnections",
    current_setting('max_connections')::int AS "maxConnections",xact_commit::float8 AS committed,xact_rollback::float8 AS "rolledBack",
    blks_read::float8 AS "blocksRead",blks_hit::float8 AS "blocksHit",deadlocks::float8 AS deadlocks,temp_bytes::float8 AS "tempBytes"
    FROM pg_stat_database WHERE datname=current_database()`)
  ).rows[0]
  assert.ok(database && database.maxConnections > 0, 'DATABASE_CAPACITY_UNOBSERVED')
  const reminders = (
    await seed.query<CapacityObservation['reminders']>(`SELECT
    count(*) FILTER (WHERE status='pending' AND scheduled_for<=now())::int AS due,
    count(*) FILTER (WHERE status='claimed' AND lease_expires_at<now())::int AS "expiredLeases",
    extract(epoch FROM now()-min(scheduled_for) FILTER (WHERE status='pending' AND scheduled_for<=now()))::float8 AS "oldestDueAgeSeconds",
    count(*) FILTER (WHERE status='sent')::int AS sent,count(*) FILTER (WHERE status='failed')::int AS failed,
    count(*) FILTER (WHERE status='dead_letter')::int AS "deadLetter" FROM deadline_reminders`)
  ).rows[0]
  assert.ok(reminders, 'REMINDER_LAG_UNOBSERVED')
  return {
    sampledAt: new Date().toISOString(),
    host: {
      cpuCount: os.cpus().length,
      availableParallelism: os.availableParallelism(),
      totalMemoryBytes: os.totalmem(),
      freeMemoryBytes: availableMemoryBytes(),
      loadAverage: os.loadavg(),
    },
    next: { pid: nextPid, residentBytes: processRow[2] * 1024, cpuPercent: processRow[3] },
    database,
    reminders,
  }
}

/** These are engineering resource reserves, not approved service-level promises or proof of performance. */
export function assertObservedCapacity(
  concurrency: number,
  observation: CapacityObservation,
  now = Date.now(),
) {
  assert.ok([100, 500, 1000].includes(concurrency), 'UNKNOWN_ENTERPRISE_CONCURRENCY')
  assert.ok(
    now - Date.parse(observation.sampledAt) >= 0 &&
      now - Date.parse(observation.sampledAt) <= 30_000,
    'CAPACITY_OBSERVATION_STALE',
  )
  assert.ok(
    observation.host.availableParallelism > 0 &&
      observation.host.totalMemoryBytes > 0 &&
      observation.next.residentBytes > 0,
    'CAPACITY_MEASUREMENT_REQUIRED',
  )
  assert.ok(observation.host.freeMemoryBytes >= 1024 ** 3, 'LESS_THAN_ONE_GIB_HOST_RESERVE')
  assert.ok(
    observation.database.totalConnections < observation.database.maxConnections - 5,
    'DATABASE_CONNECTION_RESERVE_EXHAUSTED',
  )
}
