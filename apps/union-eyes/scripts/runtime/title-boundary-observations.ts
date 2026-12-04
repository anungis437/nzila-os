/** Readback by the owned fixture operator; never a serving-app credential. */
import pg from 'pg'
import { ownedRuntimeOperatorUrl } from './fixture-auth'
import { CUSTOMER_TITLE_COUNTEREXAMPLES } from '../../tests/fixtures/title-only-users'

export async function countTitleOnlyCases(userId: string, organizationId: string): Promise<number> {
  if (!CUSTOMER_TITLE_COUNTEREXAMPLES.some(person => person.userId === userId && person.orgId === organizationId))
    throw new Error('Exact synthetic title counterexample required')
  const client = new pg.Client({ connectionString: ownedRuntimeOperatorUrl() })
  await client.connect()
  try {
    await client.query('BEGIN READ ONLY')
    const result = await client.query<{ count: number }>(
      'SELECT count(*)::integer AS count FROM public.claims WHERE organization_id=$1 AND member_id=$2',
      [organizationId, userId],
    )
    await client.query('COMMIT')
    return result.rows[0].count
  } finally { await client.end() }
}
