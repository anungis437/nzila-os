/** Actual current source admission before synthetic fixture writes; no raw historical replay. */
import { readFileSync } from 'node:fs'
import type pg from 'pg'
import { root, type V2Plan } from '../../../scripts/bootstrap-v2/source'
import { nativeActionUrl } from '../../../scripts/runtime/native-canonical-fixture'
import {
  issueCanonicalFreshCurrentWitness, assertCanonicalCurrentWitness,
  projectCanonicalCurrentAdmission, assertSourceAdmissionEnvelope,
  loadCurrentAdmissionCensusSource, type CanonicalCurrentWitness,
} from '../../../../../tooling/scripts/lib/union-eyes-current-admission-source'
import { currentSecurityProjection } from '../../../../../tooling/scripts/lib/union-eyes-current-security-programs'
import { completePolicySourceViolations } from '../../../../../tooling/scripts/lib/union-eyes-policy-source-contract'
import type { CurrentPolicyDescriptor, CurrentTableGrant, CurrentColumnGrant } from '../../../../../tooling/scripts/lib/union-eyes-current-security-contract'

export interface CurrentCensusContext {
  readonly mode: 'CANONICAL_FRESH_CURRENT'
  readonly sourcePlanDigest: string
}
const contexts = new WeakMap<object, {
  plan: V2Plan; witness: CanonicalCurrentWitness; client: pg.Client;
  projection: Awaited<ReturnType<typeof currentSecurityProjection>>;
  policySource: Awaited<ReturnType<typeof loadCurrentAdmissionCensusSource>>;
}>()

/** Only the two actual driver-visible privilege probes used by this cohort. */
export function sourceCensusPrivileges(
  source: { tableGrants: readonly CurrentTableGrant[]; columnGrants: readonly CurrentColumnGrant[] },
  role: string, table: string,
): string[] {
  if (!['union_eyes_runtime', 'union_eyes_system'].includes(role) || !/^[a-z_][a-z0-9_]*$/.test(table))
    throw Error('CURRENT_CENSUS_EXACT_ROLE_AND_TABLE_REQUIRED')
  return ['SELECT', 'INSERT', 'UPDATE', 'DELETE'].filter(privilege =>
    source.tableGrants.some(grant => grant.schema === 'public' && grant.table === table &&
      [role, 'PUBLIC'].includes(grant.role) && grant.privileges.includes(privilege)) ||
    (privilege !== 'DELETE' && source.columnGrants.some(grant => grant.schema === 'public' &&
      grant.table === table && [role, 'PUBLIC'].includes(grant.role) &&
      grant.privilege === privilege && grant.columns.length > 0)),
  )
}

export async function qualifyCurrentCensusContext(client: pg.Client, operatorUrl: string): Promise<CurrentCensusContext | null> {
  const flag = process.env.UE_CANONICAL_BOOTSTRAP_V2
  if (flag !== '0' && flag !== '1') throw Error('CURRENT_CENSUS_EXPLICIT_MODE_REQUIRED')
  const receiptPresent = (await client.query("SELECT to_regclass('public.ue_v2_bootstrap_receipt') IS NOT NULL AS present, to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NOT NULL AS canonical_context")).rows
  if (flag === '0') {
    if (receiptPresent.length !== 1 || receiptPresent[0]?.present !== false || receiptPresent[0]?.canonical_context !== false) throw Error('CURRENT_CENSUS_CANONICAL_TARGET_CANNOT_SELECT_LEGACY_MODE')
    throw Error('ADDITIONAL_HISTORICAL_CENSUS_PROFILE_UNQUALIFIED')
  }
  if (process.env.UE_NATIVE_OPERATOR_URL !== operatorUrl) throw Error('CURRENT_CENSUS_OWNED_OPERATOR_BINDING_REQUIRED')
  nativeActionUrl('union_eyes_runtime', operatorUrl)
  const plan = JSON.parse(readFileSync(root + '/docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json', 'utf8')) as V2Plan
  let witness: CanonicalCurrentWitness
  await client.query('BEGIN')
  try {
    witness = await issueCanonicalFreshCurrentWitness(plan, client, 'OWNED_NATIVE_QA')
    const envelope = await projectCanonicalCurrentAdmission(plan, witness)
    assertSourceAdmissionEnvelope(envelope, witness, plan, 'replay-current')
    await client.query(envelope.sql)
  } finally { await client.query('ROLLBACK') }
  assertCanonicalCurrentWitness(witness!, plan)
  const projection = await currentSecurityProjection(plan)
  const policySource = await loadCurrentAdmissionCensusSource(plan)
  if (policySource.sourcePlanDigest !== witness!.sourcePlanDigest) throw Error('CURRENT_CENSUS_POLICY_SOURCE_WITNESS_DRIFT')
  const context = Object.freeze({ mode: witness!.mode, sourcePlanDigest: witness!.sourcePlanDigest })
  if (context.mode !== 'CANONICAL_FRESH_CURRENT') throw Error('CURRENT_CENSUS_FRESH_WITNESS_REQUIRED')
  contexts.set(context, { plan, witness: witness!, projection, policySource, client })
  return context as CurrentCensusContext
}
function stored(context: CurrentCensusContext) {
  const value = contexts.get(context)
  if (!value) throw Error('CURRENT_CENSUS_OPAQUE_SOURCE_CONTEXT_REQUIRED')
  assertCanonicalCurrentWitness(value.witness, value.plan)
  return value
}
export function expectedCurrentCensusPrivileges(context: CurrentCensusContext, role: string, table: string) {
  const { plan, projection } = stored(context)
  if (!plan.tables.some(row => row.name === table || row.name === 'public.' + table))
    throw Error('CURRENT_CENSUS_SOURCE_TABLE_REQUIRED')
  return sourceCensusPrivileges(projection, role, table)
}
/** Source-created complete catalogue, including base and companion policies.
 * Only the source loader supplies this immutable catalogue in an opaque context;
 * target observations never supply or extend an expected policy. */
export function sourceCurrentCensusPolicies(
  source: Awaited<ReturnType<typeof loadCurrentAdmissionCensusSource>>, tables: readonly string[],
): CurrentPolicyDescriptor[] {
  if (!tables.length || new Set(tables).size !== tables.length ||
    tables.some(table => !/^[a-z_][a-z0-9_]*$/.test(table))) throw Error('CURRENT_CENSUS_EXACT_POLICY_SCOPE_REQUIRED')
  const scope = tables.map(table => 'public.' + table)
  const policies = source.catalogue.filter(row => row.kind === 'policy').flatMap(row => {
    const parts = row.id.split('.')
    if (parts.length !== 3 || parts.some(part => !/^[a-z_][a-z0-9_]*$/.test(part)))
      throw Error('CURRENT_CENSUS_SOURCE_POLICY_IDENTITY_REQUIRED')
    if (!scope.includes(parts[0] + '.' + parts[1])) return []
    const value = row.definition as Record<string, unknown>
    const command = ({ SELECT: 'r', INSERT: 'a', UPDATE: 'w', DELETE: 'd', ALL: '*' } as Record<string, string>)[String(value.command)]
    if (!command || !['PERMISSIVE', 'RESTRICTIVE'].includes(String(value.permissive)) ||
      !Array.isArray(value.roles) || value.roles.some(role => typeof role !== 'string') ||
      !value.roles.length || new Set(value.roles).size !== value.roles.length ||
      ![value.using, value.check].every(expression => expression === null || typeof expression === 'string'))
      throw Error('CURRENT_CENSUS_SOURCE_POLICY_DESCRIPTOR_REQUIRED')
    return [{ schema: parts[0], table: parts[1], name: parts[2], command,
      permissive: value.permissive === 'PERMISSIVE', roles: value.roles as string[],
      using: value.using as string | null, check: value.check as string | null }]
  })
  if (new Set(policies.map(row => row.schema + '.' + row.table + ':' + row.name)).size !== policies.length ||
    scope.some(table => !policies.some(row => row.schema + '.' + row.table === table)))
    throw Error('CURRENT_CENSUS_SOURCE_POLICY_SCOPE_INCOMPLETE')
  return policies
}
export async function assertCurrentCensusPolicies(client: pg.Client, context: CurrentCensusContext, tables: readonly string[]) {
  const { policySource, client: originalClient } = stored(context)
  if (client !== originalClient) throw Error('CURRENT_CENSUS_ORIGINAL_CLIENT_REQUIRED')
  const expected = sourceCurrentCensusPolicies(policySource, tables)
  const scope = tables.map(table => 'public.' + table)
  const actual = (await client.query<CurrentPolicyDescriptor>(`SELECT n.nspname AS schema,c.relname AS table,
    p.polname AS name,p.polcmd AS command,p.polpermissive AS permissive,
    ARRAY(SELECT CASE WHEN role_oid=0 THEN 'PUBLIC'::text ELSE pg_get_userbyid(role_oid)::text END FROM unnest(p.polroles) role_oid) AS roles,
    pg_get_expr(p.polqual,p.polrelid) AS using,pg_get_expr(p.polwithcheck,p.polrelid) AS check
    FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname=ANY($1::text[]) ORDER BY n.nspname,c.relname,p.polname`, [tables])).rows
  const differences = completePolicySourceViolations(expected, actual, scope)
  if (differences.length) throw Error('CURRENT_CENSUS_COMPLETE_SOURCE_POLICY_DIFFERS:' + differences.join(';'))
  return actual
}
/** Historical protocol consumers require a separately qualified source profile.
 * Current receipt/witness never authorizes rollback or migration-tag mutation. */
export function requireHistoricalCensusStage(context: CurrentCensusContext | null): void {
  if (context) stored(context)
  // Receipt absence and a null current witness never certify the pending additional historical profiles.
  throw Error('SOURCE_QUALIFIED_HISTORICAL_PROTOCOL_CONTEXT_REQUIRED')
}

/** Return selected source declarations, keeping excluded legacy declarations explicit. */
export function selectedCurrentCensusTables(context: CurrentCensusContext, cohort: readonly string[]) {
  const { plan } = stored(context)
  if (!cohort.length || new Set(cohort).size !== cohort.length || cohort.some(table => !/^[a-z_][a-z0-9_]*$/.test(table)))
    throw Error('CURRENT_CENSUS_EXACT_DECLARED_COHORT_REQUIRED')
  const selected = cohort.filter(table => plan.tables.some(row => row.name === table || row.name === 'public.' + table))
  const excluded = cohort.filter(table => !selected.includes(table))
  if (excluded.some(table => !plan.exclusions.some(row => row.table === 'public.' + table)))
    throw Error('CURRENT_CENSUS_EXPLICIT_SOURCE_EXCLUSION_REQUIRED')
  return { selected, excluded }
}
export function selectedCurrentCensusColumns(context: CurrentCensusContext, table: string) {
  const { plan } = stored(context)
  const matches = plan.tables.filter(row => row.name === table || row.name === 'public.' + table)
  if (matches.length !== 1) throw Error('CURRENT_CENSUS_ONE_SELECTED_DECLARATION_REQUIRED')
  return matches[0].columns.map(column => ({ name: column.name, notNull: column.notNull, type: column.type }))
}
/** The issued witness remains bound to the original client and source. Verify
 * complete source geometry again inside a discarded transaction after fixtures:
 * a fresh exact witness (whole catalogue and every source facet) is issued in
 * that transaction and must name the same source, inputs, geometry and target
 * database as the original; only the transaction identity may differ. */
export async function assertCurrentCensusSourceUnchanged(client: pg.Client, context: CurrentCensusContext) {
  const value = stored(context)
  if (value.client !== client) throw Error('CURRENT_CENSUS_ORIGINAL_CLIENT_REQUIRED')
  await client.query('BEGIN')
  try {
    const witness = await issueCanonicalFreshCurrentWitness(value.plan, client, 'OWNED_NATIVE_QA')
    const { transactionId: _now, ...target } = witness.target
    const { transactionId: _then, ...original } = value.witness.target
    if (witness.mode !== value.witness.mode || witness.sourcePlanDigest !== value.witness.sourcePlanDigest ||
      witness.sourceInputsDigest !== value.witness.sourceInputsDigest || witness.geometryProfileDigest !== value.witness.geometryProfileDigest ||
      JSON.stringify(target) !== JSON.stringify(original)) throw Error('CURRENT_CENSUS_SOURCE_WITNESS_CHANGED')
    const envelope = await projectCanonicalCurrentAdmission(value.plan, witness)
    assertSourceAdmissionEnvelope(envelope, witness, value.plan, 'replay-current')
    await client.query(envelope.sql)
  } finally { await client.query('ROLLBACK') }
}
