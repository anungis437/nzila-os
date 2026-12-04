/** Raw execute() rows from postgres-js, node-postgres or PGlite. Unknown
 * envelopes must fail closed: an unread head must never become a genesis. */
export function databaseResultRows<T>(result: unknown): T[] {
  const rows = Array.isArray(result)
    ? result
    : result !== null && typeof result === 'object' && Object.hasOwn(result, 'rows')
      ? (result as { rows: unknown }).rows
      : undefined
  if (!Array.isArray(rows)) throw new Error('UE_DATABASE_RESULT_ROWS_REQUIRED')
  for (const row of rows) {
    if (row === null || typeof row !== 'object' || Array.isArray(row))
      throw new Error('UE_DATABASE_RESULT_ROWS_REQUIRED')
  }
  return rows as T[]
}
