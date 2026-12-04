/** Pure snapshot encoding from the existing canonical compact producer. These functions read no relations and confer no business authority. */
import { EXTERNAL_PACKET_INSTITUTION_FUNCTIONS } from '../../lib/representation-workflows/external-packet-institution-program'
import { admissionQueries, currentFunctionViolations, currentFunctionExecutionViolations } from '../../lib/operations/catalog-admission-core.mjs'
import { projectCurrentCompilerSecurity } from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import { projectFunctionExecutionAttributes } from '../../../../tooling/scripts/lib/union-eyes-function-execution-attributes'

const names = ['ue_external_packet_json_key_v1', 'ue_external_packet_compact_json_v1']
export const CASE_DECISION_JSON_FUNCTIONS = names.map(name => {
  const producer = EXTERNAL_PACKET_INSTITUTION_FUNCTIONS.find(spec => spec.name === name)
  if (!producer || producer.securityDefiner || producer.volatility !== 'i') throw Error('CASE_DECISION_COMPACT_JSON_PRODUCER_REQUIRED')
  return { schema: 'public', name: name.replace('ue_external_packet_', 'ue_case_decision_'),
    body: producer.body.replaceAll('ue_external_packet_', 'ue_case_decision_'), returns: producer.returns, args: producer.args,
    language: 'plpgsql', owner: 'ue_v2_owner', volatility: 'i', searchPath: ['pg_catalog'] }
})
export function compileCaseDecisionJsonSql(): string {
  return CASE_DECISION_JSON_FUNCTIONS.map(spec => {
    const signature = `public.${spec.name}(${spec.args})`
    return `CREATE FUNCTION public.${spec.name}(${spec.args}) RETURNS ${spec.returns} LANGUAGE plpgsql IMMUTABLE
      SECURITY INVOKER CALLED ON NULL INPUT PARALLEL UNSAFE COST 100 SET search_path=pg_catalog
      AS $case_decision_json$${spec.body}$case_decision_json$;
      ALTER FUNCTION ${signature} OWNER TO ue_v2_owner;
      REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC,union_eyes_runtime,union_eyes_system;
      GRANT EXECUTE ON FUNCTION ${signature} TO union_eyes_runtime,union_eyes_system;`
  }).join('\n')
}
const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'"
const fullQuery = admissionQueries.find(query => query.name === 'currentFunctions')
if (!fullQuery) throw Error('CASE_DECISION_COMPLETE_FUNCTION_CATALOGUE_REQUIRED')
/** Query every overload of each producer-owned name. Metadata comes from the same existing full catalogue transport. */
export const CASE_DECISION_JSON_CATALOG_QUERY = `SELECT source.* FROM (${fullQuery.sql}) source
  WHERE source.schema='public' AND source.name IN (${CASE_DECISION_JSON_FUNCTIONS.map(spec => quote(spec.name)).join(',')})`

export async function caseDecisionJsonViolations(rows: Record<string, unknown>[]): Promise<string[]> {
  const programme = compileCaseDecisionJsonSql()
  const expected = await projectCurrentCompilerSecurity([programme])
  const attributes = await projectFunctionExecutionAttributes([programme])
  return [
    ...(rows.length === expected.functions.length ? [] : ['Case-decision pure function catalogue family is incomplete or overloaded']),
    ...currentFunctionViolations(expected.functions, rows),
    ...currentFunctionExecutionViolations(expected.functions, attributes, rows),
  ]
}
