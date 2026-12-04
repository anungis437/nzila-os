/** The tenant-policy helper the scoped RLS closures call, taken verbatim from its source migration (cache 0010).
 * A canonical current database never installs this historical helper, so legacy migration suites read it from source. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const source = readFileSync(resolve(__dirname, '../../migrations-cache/0010_tenant_isolation_rls_foundation.sql'), 'utf8')
const helper = source.match(/CREATE OR REPLACE FUNCTION ue_create_direct_org_rls_policy\([\s\S]*?\$\$ LANGUAGE plpgsql;/)?.[0]
if (!helper) throw new Error('ue_create_direct_org_rls_policy not found in cache 0010')
export const DIRECT_ORG_RLS_POLICY_HELPER_SQL: string = helper
