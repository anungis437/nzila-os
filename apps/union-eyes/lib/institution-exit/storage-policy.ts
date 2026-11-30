import { institutionExitMetadataPredicate } from '../../db/auth/institution-exit-guards'
export function compileInstitutionExitStorageSql() {
  return ['ue_institution_exit_requests', 'ue_institution_exit_receipts']
    .flatMap((table) => {
      const org = "NULLIF(current_setting('app.current_org_id',true),'')::uuid",
        actor = "NULLIF(current_setting('app.current_user_id',true),'')"
      const boundary =
        `organization_id=${org} AND user_id=${actor} AND ` +
        (table === 'ue_institution_exit_requests'
          ? institutionExitMetadataPredicate(
              table + '.organization_id',
              table + '.user_id',
              table + '.target_organization_id',
            )
          : `EXISTS(SELECT FROM public.ue_institution_exit_requests own_parent WHERE own_parent.id=ue_institution_exit_receipts.request_id AND own_parent.organization_id=${org} AND own_parent.user_id=${actor})`)
      const actions =
        table === 'ue_institution_exit_requests'
          ? ['SELECT', 'INSERT', 'UPDATE']
          : ['SELECT', 'INSERT']
      return [
        `ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`,
        `ALTER TABLE public.${table} FORCE ROW LEVEL SECURITY;`,
        `REVOKE ALL ON public.${table} FROM PUBLIC,union_eyes_runtime,union_eyes_system;`,
        `GRANT ${actions.join(',')} ON public.${table} TO union_eyes_runtime;`,
        `CREATE POLICY ${table}_boundary ON public.${table} AS RESTRICTIVE FOR ALL TO union_eyes_runtime USING(${boundary}) WITH CHECK(${boundary});`,
        ...actions.map(
          (action) =>
            `CREATE POLICY ${table}_${action.toLowerCase()} ON public.${table} AS PERMISSIVE FOR ${action} TO union_eyes_runtime ${action === 'INSERT' ? `WITH CHECK(${boundary})` : action === 'SELECT' ? `USING(${boundary})` : `USING(${boundary}) WITH CHECK(${boundary})`};`,
        ),
      ]
    })
    .join('\n')
}
