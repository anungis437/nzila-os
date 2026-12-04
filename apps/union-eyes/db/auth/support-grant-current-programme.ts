/** Effective additive assembly; immutable0109/0080/0115 remain forward references. */
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { compileOperationalDiagnosticsSql, OPERATIONAL_RLS_V7_SHA256 } from './operational-controls-authority'
import { compileSupportGrantFreshPostAuthSql } from './support-grant-fresh-source'

export function compileSupportGrantCurrentSql() {
  const old = compileOperationalDiagnosticsSql()
  const start = 'GRANT SELECT(id,organization_id,grantee_user_id,scope,purpose,status,revoked_at,expires_at,created_at,decided_at,duration_minutes)'
  const finish = 'GRANT CREATE ON SCHEMA public TO nzila_auth_org_authority_reader;'
  if (old.split(start).length !== 2 || old.split(finish).length !== 2 || old.indexOf(start) >= old.indexOf(finish))
    throw Error('UE_SUPPORT_EXACT_PREDECESSOR_GRANT_POLICY_BOUNDARY_REQUIRED')
  const remainder = old.slice(old.indexOf(start), old.indexOf(finish))
  if (/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION|DROP\s|GRANT\s+CREATE/i.test(remainder))
    throw Error('UE_SUPPORT_PREDECESSOR_REMAINDER_MUST_BE_GRANTS_POLICIES_ONLY')
  const scoped = readFileSync(new URL('../migrations-cache/0080_operational_controls_rls_closure.sql', import.meta.url), 'utf8')
  if (createHash('sha256').update(scoped).digest('hex') !== OPERATIONAL_RLS_V7_SHA256 || !scoped.includes('CREATE POLICY'))
    throw Error('UE_SUPPORT_EXACT_PREDECESSOR_RUNTIME_POLICY_SOURCE_REQUIRED')
  return remainder + '\n' + scoped.slice(scoped.indexOf('CREATE POLICY')) + '\n' + compileSupportGrantFreshPostAuthSql()
}
