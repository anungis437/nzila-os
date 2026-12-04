/** Read-only evidence from the owned fixture operator, outside the serving app. */
import pg from 'pg'
import { UE_TEST_USERS } from '../../tests/fixtures/test-users'
import { ownedRuntimeOperatorUrl } from './fixture-auth'

export async function financeBoundarySnapshot() {
  const connectionString = ownedRuntimeOperatorUrl()
  const client = new pg.Client({ connectionString })
  await client.connect()
  try {
    await client.query('BEGIN READ ONLY')
    const row = (
      await client.query(
        `SELECT count(*)::integer AS n FROM public.ue_authority_mandates WHERE kind='financial' AND principal_user_id=ANY($1::text[])`,
        [Object.values(UE_TEST_USERS).map((person) => person.userId)],
      )
    ).rows[0]
    const tables: Record<string, { exists: boolean; rows: number | null }> = {}
    for (const table of [
      'donations',
      'employer_remittances',
      'dues_ledger',
      'financial_transactions',
    ]) {
      const exists = Boolean(
        (await client.query('SELECT pg_catalog.to_regclass($1) AS relation', [`public.${table}`]))
          .rows[0].relation,
      )
      tables[table] = {
        exists,
        rows: exists
          ? (await client.query(`SELECT count(*)::integer AS n FROM public."${table}"`)).rows[0].n
          : null,
      }
    }
    await client.query('COMMIT')
    return { fixtureFinancialMandates: row.n as number, tables }
  } finally {
    await client.end()
  }
}

/** Metadata-only readback for the existing primary QA actors; never returns incident content. */
export async function healthSafetyBoundarySnapshot() {
  const organizationId=UE_TEST_USERS.memberPrimary.orgId
  if(UE_TEST_USERS.adminPrimary.orgId!==organizationId)throw new Error('Exact primary QA actor tuple required')
  const actors=[UE_TEST_USERS.memberPrimary.userId,UE_TEST_USERS.adminPrimary.userId]
  const client=new pg.Client({connectionString:ownedRuntimeOperatorUrl()})
  await client.connect()
  try{
    await client.query('BEGIN READ ONLY')
    const counts=(await client.query<{incidents:number;bindings:number}>(`SELECT
      (SELECT count(*)::int FROM public.workplace_incidents WHERE organization_id=$1) AS incidents,
      (SELECT count(*)::int FROM public.ue_health_safety_incident_bindings WHERE organization_id=$1) AS bindings`,[organizationId])).rows[0]
    const listAudits=(await client.query<{id:string;user_id:string;details:unknown;content_hash:string}>(`SELECT id::text,user_id,details,content_hash FROM public.audit_logs
      WHERE organization_id=$1 AND user_id=ANY($2::text[]) AND action='health_safety.incident.list_read' ORDER BY id`,[organizationId,actors])).rows
    const itemAudits=(await client.query<{count:number}>(`SELECT count(*)::int AS count FROM public.audit_logs
      WHERE organization_id=$1 AND user_id=ANY($2::text[]) AND action='health_safety.incident.read'
        AND resource_id='00000000-0000-4000-8000-000000000001'`,[organizationId,actors])).rows[0].count
    await client.query('COMMIT')
    return {organizationId,incidents:counts.incidents,bindings:counts.bindings,listAudits,itemAudits}
  }finally{await client.end()}
}
