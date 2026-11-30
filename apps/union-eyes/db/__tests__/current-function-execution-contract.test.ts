/** Actual PostgreSQL metadata: an unchanged body cannot hide an altered executable header. */
import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import { admissionQueries, currentFunctionExecutionViolations, currentFunctionViolations } from '../../lib/operations/catalog-admission-core.mjs'
import { projectCurrentCompilerSecurity } from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import { projectFunctionExecutionAttributes } from '../../../../tooling/scripts/lib/union-eyes-function-execution-attributes'

const source = `CREATE FUNCTION public.header_source_probe() RETURNS SETOF integer LANGUAGE sql STABLE PARALLEL SAFE COST 19 ROWS 2 SET search_path=pg_catalog AS $$SELECT unnest(ARRAY[1,2])$$;
ALTER FUNCTION public.header_source_probe() OWNER TO ue_v2_owner;
REVOKE ALL ON FUNCTION public.header_source_probe() FROM PUBLIC;`
const query = admissionQueries.find(q => q.name === 'currentFunctions')!.sql

it('compares real kind/parallel/cost/row/variadic/support metadata to the actual reviewed source', async () => {
  const db = new PGlite()
  try {
    await db.exec('CREATE ROLE ue_v2_owner NOLOGIN NOINHERIT; ' + source)
    const { functions } = await projectCurrentCompilerSecurity([source])
    const headers = await projectFunctionExecutionAttributes([source])
    const read = async () => (await db.query<Record<string, unknown>>(query)).rows
    expect(currentFunctionViolations(functions, await read())).toEqual([])
    expect(currentFunctionExecutionViolations(functions, headers, await read())).toEqual([])
    for (const change of ['PARALLEL UNSAFE','PARALLEL RESTRICTED','COST 999','ROWS 7']) {
      await db.exec('BEGIN; ALTER FUNCTION public.header_source_probe() ' + change)
      try {
        const rows = await read()
        expect(currentFunctionViolations(functions, rows)).toEqual([])
        expect(currentFunctionExecutionViolations(functions, headers, rows)).not.toEqual([])
      } finally { await db.exec('ROLLBACK') }
    }
  } finally { await db.close() }
})

it('refuses incomplete source coverage, duplicates and dropped or forged metadata transport', async () => {
  const { functions } = await projectCurrentCompilerSecurity([source])
  const headers = await projectFunctionExecutionAttributes([source])
  const transported = headers.map(header => ({ ...header }))
  expect(currentFunctionExecutionViolations(functions, undefined, transported)).not.toEqual([])
  expect(currentFunctionExecutionViolations(functions, [...headers, ...headers], transported)).not.toEqual([])
  for (const field of ['functionKind','parallel','cost','rows','variadic','support']) {
    const absent: Record<string, unknown>[] = structuredClone(transported)
    delete absent[0][field]
    expect(currentFunctionExecutionViolations(functions, headers, absent), field).not.toEqual([])
    const forged: Record<string, unknown>[] = structuredClone(transported)
    forged[0][field] = field === 'functionKind' ? 'p' : field === 'variadic' ? 'text' : field === 'support' ? 'public.unreviewed_support' : 999
    expect(currentFunctionExecutionViolations(functions, headers, forged), field).not.toEqual([])
  }
})
