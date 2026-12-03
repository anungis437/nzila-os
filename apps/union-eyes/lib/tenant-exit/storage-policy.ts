/** Exact requester/session boundary. Ciphertext grants do not grant plaintext release. */
export const TENANT_EXIT_TABLES = ['ue_tenant_exit_requests', 'ue_tenant_exit_artifacts'] as const
export function compileTenantExitStorageSql() {
  return TENANT_EXIT_TABLES.flatMap((table) => {
    const own = `organization_id=NULLIF(current_setting('app.current_org_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.current_user_id',true),'') AND user_management.auth_business_org_authorized(organization_id,NULL::text[])`
    const actions =
      table === 'ue_tenant_exit_requests' ? ['SELECT', 'INSERT', 'UPDATE'] : ['SELECT', 'INSERT']
    return [
      `ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`,
      `ALTER TABLE public.${table} FORCE ROW LEVEL SECURITY;`,
      `REVOKE ALL ON TABLE public.${table} FROM PUBLIC,union_eyes_runtime,union_eyes_system;`,
      `GRANT ${actions.join(',')} ON TABLE public.${table} TO union_eyes_runtime;`,
      `CREATE POLICY ${table}_requester_boundary ON public.${table} AS RESTRICTIVE FOR ALL TO union_eyes_runtime USING(${own}) WITH CHECK(${own});`,
      ...actions.map(
        (action) =>
          `CREATE POLICY ${table}_${action.toLowerCase()} ON public.${table} AS PERMISSIVE FOR ${action} TO union_eyes_runtime ${action === 'INSERT' ? `WITH CHECK(${own})` : action === 'SELECT' ? `USING(${own})` : `USING(${own}) WITH CHECK(${own})`};`,
      ),
    ]
  }).join('\n')
}
