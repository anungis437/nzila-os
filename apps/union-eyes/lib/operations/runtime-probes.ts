/**
 * Runtime measurements for the operational console (G06) that need no external provider:
 *
 *   - schema convergence: the canonical catalog admission (the same one /api/ready answers from) — the database the
 *     application talks to has exactly the reviewed roles, policies, guards and table geometry;
 *   - tenant isolation: a synthetic cross-tenant read — one read-only transaction on the application's own tenant
 *     connection, bound to an organization that does not exist, counts the rows it can see in sensitive tenant tables.
 *     Any visible row is a leak, and so is a connection role that bypasses row-level security.
 *
 * A measurement that cannot run is `unknown`, never healthy.
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { db } from '@/db/db'
import { getActiveSystemDb } from '@/db/system-context-storage'
import { getActiveTenantDb } from '@/db/tenant-context-storage'
import { evaluateCatalogAdmission } from './catalog-admission'
import type { ProbeResult } from './service-probes'

export const ISOLATION_SENTINEL_TABLES = [
  'organization_members',
  'grievances',
  'claims',
  'documents',
  'member_documents',
  'member_history_events',
  'ue_governed_matters',
  'ue_governed_matter_acts',
  'audit_logs',
] as const

/** postgres-js answers an array of rows, node-postgres a result carrying `rows`. */
function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[]
  const rows = (result as { rows?: unknown } | null)?.rows
  return Array.isArray(rows) ? (rows as T[]) : []
}

export async function probeSchemaConvergence(): Promise<ProbeResult> {
  const start = Date.now()
  try {
    const report = await evaluateCatalogAdmission()
    return report.ok
      ? { state: 'ok', ms: Date.now() - start }
      : { state: 'fail', ms: Date.now() - start, note: `${report.violations.length} catalog admission violation(s)` }
  } catch (error) {
    return { state: 'unknown', ms: Date.now() - start, note: `catalog admission could not run: ${error instanceof Error ? error.name : 'error'}` }
  }
}

export async function probeTenantIsolation(): Promise<ProbeResult & { visibleRows?: number; tables?: number }> {
  const start = Date.now()
  // Inside a system context `db` is the system authority, and inside a tenant context the probe's settings would leak
  // into the caller's transaction; it measures only from a fresh transaction on the tenant pool.
  if (getActiveSystemDb() || getActiveTenantDb()) return { state: 'unknown', ms: 0, note: 'isolation probe refused inside an open database context' }
  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL search_path = pg_catalog, public, pg_temp`)
      await tx.execute(sql`SELECT set_config('app.current_org_id', ${randomUUID()}, true), set_config('app.current_user_id', '', true)`)
      const role = rowsOf<{ bypass: boolean }>(await tx.execute(sql`SELECT (rolsuper OR rolbypassrls) AS bypass FROM pg_roles WHERE rolname = current_user`))
      if (role[0]?.bypass !== false) return { visible: 0, measured: 0, bypass: true }
      let visible = 0
      let measured = 0
      for (const table of ISOLATION_SENTINEL_TABLES) {
        // A table the connection role holds no SELECT on is isolated by grant; only readable tables are counted.
        const readable = rowsOf<{ readable: boolean | null }>(await tx.execute(sql`SELECT has_table_privilege(c, 'SELECT') AS readable FROM (SELECT to_regclass(${`public.${table}`}) AS c) t`))
        if (readable[0]?.readable !== true) continue
        const rows = rowsOf<{ n: number }>(await tx.execute(sql.raw(`SELECT count(*)::int AS n FROM public.${table}`)))
        visible += Number(rows[0]?.n ?? 0)
        measured++
      }
      return { visible, measured, bypass: false }
    }, { accessMode: 'read only', isolationLevel: 'repeatable read' })
    if (result.bypass) return { state: 'fail', ms: Date.now() - start, note: 'the application connection role bypasses row-level security' }
    if (result.measured === 0) return { state: 'unknown', ms: Date.now() - start, note: 'no sentinel table present', tables: 0 }
    return result.visible === 0
      ? { state: 'ok', ms: Date.now() - start, visibleRows: 0, tables: result.measured }
      : { state: 'fail', ms: Date.now() - start, note: `${result.visible} row(s) visible to an organization that does not exist`, visibleRows: result.visible, tables: result.measured }
  } catch (error) {
    return { state: 'unknown', ms: Date.now() - start, note: `isolation probe could not run: ${error instanceof Error ? error.name : 'error'}` }
  }
}
