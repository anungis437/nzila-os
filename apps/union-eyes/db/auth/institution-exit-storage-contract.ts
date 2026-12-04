/** Current source-owned requester metadata storage. Policy deparse must come
 * from the complete independently bound source context, never the target. */
import type { CurrentPolicyDescriptor } from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import { completePolicySourceViolations } from '../../../../tooling/scripts/lib/union-eyes-policy-source-contract'
import type { SecurityCompanionInspectionContext } from './security-companions'
export { compileInstitutionExitStorageSql } from '../../lib/institution-exit/storage-policy'
export const INSTITUTION_EXIT_STORAGE_SCOPE = [
  'public.ue_institution_exit_receipts',
  'public.ue_institution_exit_requests',
] as const
export const INSTITUTION_EXIT_STORAGE_CATALOG_QUERY = `SELECT c.relname AS name,pg_get_userbyid(c.relowner) AS owner,c.relrowsecurity AS "rowSecurity",c.relforcerowsecurity AS "forceRowSecurity",
 COALESCE((SELECT jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantor',pg_get_userbyid(a.grantor),'privilege',a.privilege_type,'grantable',a.is_grantable) ORDER BY a.grantee,a.privilege_type) FROM aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner)))a),'[]'::jsonb) AS acl,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('column',a.attname,'acl',a.attacl::text) ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND a.attacl IS NOT NULL),'[]'::jsonb) AS "columnAcl",
 COALESCE((SELECT jsonb_agg(jsonb_build_object('schema','public','table',c.relname,'name',p.polname,'command',p.polcmd,'permissive',p.polpermissive,
 'roles',ARRAY(SELECT CASE WHEN r.oid=0 THEN 'PUBLIC' ELSE pg_get_userbyid(r.oid) END FROM unnest(p.polroles)r(oid) ORDER BY 1),
 'using',pg_get_expr(p.polqual,p.polrelid),'check',pg_get_expr(p.polwithcheck,p.polrelid)) ORDER BY p.polname) FROM pg_policy p WHERE p.polrelid=c.oid),'[]'::jsonb) AS policies
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relname IN('ue_institution_exit_receipts','ue_institution_exit_requests') ORDER BY c.relname`
const normalize = (values: unknown[]) =>
  JSON.stringify(
    values
      .map((value) => {
        if (
          !value ||
          typeof value !== 'object' ||
          JSON.stringify(Object.keys(value).sort()) !==
            JSON.stringify(['grantable', 'grantor', 'privilege', 'role'])
        )
          return ['INVALID_ACL_ENTRY']
        const row = value as Record<string, unknown>
        return [row.role, row.grantor, row.privilege, row.grantable]
      })
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  )
export function institutionExitStorageViolations(
  rows: Record<string, unknown>[],
  context?: SecurityCompanionInspectionContext,
): string[] {
  const failures: string[] = [],
    names = INSTITUTION_EXIT_STORAGE_SCOPE.map((name) => name.slice('public.'.length))
  if (
    rows.length !== names.length ||
    new Set(rows.map((row) => row.name)).size !== names.length ||
    rows.some((row) => !names.includes(String(row.name)))
  )
    return ['institution-exit exact two-store metadata is required']
  const actual: CurrentPolicyDescriptor[] = []
  for (const row of rows) {
    const name = String(row.name)
    if (row.owner !== 'ue_v2_owner' || row.rowSecurity !== true || row.forceRowSecurity !== true)
      failures.push('institution-exit owner/forced RLS differs: ' + name)
    const privileges =
      name === 'ue_institution_exit_requests' ? ['SELECT', 'INSERT', 'UPDATE'] : ['SELECT', 'INSERT']
    const expected = [
      ...['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'].map(
        (privilege) => ({
          role: 'ue_v2_owner',
          grantor: 'ue_v2_owner',
          privilege,
          grantable: false,
        }),
      ),
      ...privileges.map((privilege) => ({
        role: 'union_eyes_runtime',
        grantor: 'ue_v2_owner',
        privilege,
        grantable: false,
      })),
    ]
    if (
      !Array.isArray(row.acl) ||
      normalize(row.acl) !== normalize(expected) ||
      !Array.isArray(row.columnAcl) ||
      row.columnAcl.length !== 0
    )
      failures.push('institution-exit exact requester-only table/column grants differ: ' + name)
    if (!Array.isArray(row.policies) || row.policies.some((p) => !p || typeof p !== 'object'))
      failures.push('institution-exit complete policy catalogue is required: ' + name)
    else actual.push(...(row.policies as CurrentPolicyDescriptor[]))
  }
  if (
    !context?.policies ||
    !INSTITUTION_EXIT_STORAGE_SCOPE.every((table) => context.policyTables?.includes(table))
  )
    failures.push('institution-exit complete source-bound policy context is required')
  else {
    const source = context.policies.filter((row) =>
      INSTITUTION_EXIT_STORAGE_SCOPE.includes(
        `${row.schema}.${row.table}` as (typeof INSTITUTION_EXIT_STORAGE_SCOPE)[number],
      ),
    )
    if (!names.every((name) => source.some((row) => row.table === name)))
      failures.push('institution-exit complete source policy scopes are absent')
    else failures.push(...completePolicySourceViolations(source, actual, INSTITUTION_EXIT_STORAGE_SCOPE))
  }
  return failures
}
