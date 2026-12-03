/** Reduced component fixtures install the genuine bounded hash reader, not a simulated head.
 * These fixtures intentionally omit the predecessor trigger: synthetic pre-existing audit
 * rows and fault injection are separate from the source-installed native chain-guard proof.
 * Session/RLS acceptance remains the native suite's responsibility.
 */
import { canonicalAuditHeadViolations, CANONICAL_AUDIT_HEAD_CATALOG_QUERY, compileCanonicalAuditHeadSql } from '../auth/canonical-audit-head-authority'

export interface AuditHeadFixtureDb {
  exec(sql: string): Promise<unknown>
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>
}
export async function installCanonicalAuditHeadFixture(db: AuditHeadFixtureDb): Promise<string> {
  // This fixture owns this disposable relation. Match the compiler prerequisites;
  // do not widen the closed reader or manufacture an authorization function.
  await db.exec('ALTER TABLE public.audit_logs OWNER TO ue_v2_owner;ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;ALTER TABLE public.audit_logs FORCE ROW LEVEL SECURITY')
  const programme = compileCanonicalAuditHeadSql()
  await db.exec(programme)
  const violations = canonicalAuditHeadViolations((await db.query(CANONICAL_AUDIT_HEAD_CATALOG_QUERY)).rows)
  if (violations.length) throw new Error('Component canonical audit reader differs from genuine source: ' + violations.join('; '))
  return programme
}
