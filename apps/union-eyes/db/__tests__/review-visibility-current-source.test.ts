import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseSql } from '../../scripts/lib/sql-census/parse'
import { compileSecurity } from '../../scripts/bootstrap-v2/security'
import { compileMinimumRoleProvisioningSql } from '../../scripts/bootstrap-v2/minimum-installer'
import type { V2Plan } from '../../scripts/bootstrap-v2/source'
import { compileCurrentReviewVisibilitySql, CURRENT_REVIEW_VISIBILITY_PREDICATE, CURRENT_REVIEW_EVENT_VISIBILITY_PREDICATE, CURRENT_REVIEW_AUDIT_VISIBILITY_PREDICATE,
  REVIEW_VISIBILITY_SCOPE } from '../auth/review-visibility-current'
import { completePolicySourceViolations } from '../../../../tooling/scripts/lib/union-eyes-policy-source-contract'
import type { CurrentPolicyDescriptor } from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'

const plan = JSON.parse(readFileSync(resolve(__dirname, '../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'), 'utf8')) as V2Plan
const source = (): CurrentPolicyDescriptor[] => [
  { schema: 'public', table: 'ue_authority_reviews', name: 'ue_authority_reviews_visibility', command: 'r', permissive: false, roles: ['union_eyes_runtime'], using: CURRENT_REVIEW_VISIBILITY_PREDICATE, check: null },
  { schema: 'public', table: 'ue_authority_events', name: 'ue_authority_events_review_visibility', command: 'r', permissive: false, roles: ['union_eyes_runtime'], using: CURRENT_REVIEW_EVENT_VISIBILITY_PREDICATE, check: null },
  { schema: 'public', table: 'audit_logs', name: 'ue_authority_review_audit_visibility', command: 'r', permissive: false, roles: ['union_eyes_runtime'], using: CURRENT_REVIEW_AUDIT_VISIBILITY_PREDICATE, check: null },
  { schema: 'public', table: 'ue_authority_events', name: 'private_purpose_control', command: 'r', permissive: true, roles: ['source_private_reader'], using: "source_table='ue_authority_requests'", check: null },
]
it('compiles precisely three restrictive runtime SELECT policies without granting any role, function or table privilege', async () => {
  const sql = compileCurrentReviewVisibilitySql(plan.tables), parsed = await parseSql(sql)
  expect(parsed.ok).toBe(true)
  if (!parsed.ok) return
  const policies = parsed.statements.flatMap(node => node.CreatePolicyStmt ? [node.CreatePolicyStmt] : [])
  expect(policies).toHaveLength(3)
  expect(policies.map(p => p.policy_name).sort()).toEqual(['ue_authority_events_review_visibility', 'ue_authority_review_audit_visibility', 'ue_authority_reviews_visibility'])
  for (const policy of policies) {
    expect(policy.permissive === true).toBe(false)
    expect(policy.cmd_name).toBe('select')
    expect(policy.roles.map((role: { RoleSpec: { rolename: string } }) => role.RoleSpec.rolename)).toEqual(['union_eyes_runtime'])
  }
  expect(sql).not.toMatch(/\b(?:GRANT|REVOKE|CREATE\s+(?:ROLE|FUNCTION)|SECURITY\s+DEFINER)\b/i)
})
it('the actual canonical security compiler includes the confidentiality family once', () => {
  const statements = compileSecurity(plan).statements
  expect(statements.filter(sql => sql.includes('CREATE POLICY ue_authority_reviews_visibility'))).toEqual([compileCurrentReviewVisibilitySql(plan.tables)])
  expect(statements.filter(sql => sql.includes('CREATE POLICY ue_authority_events_review_visibility'))).toHaveLength(1)
})
it('refuses an incomplete source family instead of silently dropping one confidentiality boundary', () => {
  for (const name of ['audit_logs', 'ue_authority_events', 'ue_authority_mandates', 'ue_authority_acceptances', 'ue_authority_recusals'])
    expect(() => compileCurrentReviewVisibilitySql(plan.tables.filter(table => table.name !== name))).toThrow('CURRENT_REVIEW_VISIBILITY_EXACT_SOURCE_FAMILY_REQUIRED')
})
it('refuses a changed field or selected declaration owner before producing SQL', () => {
  for (const mode of ['field', 'source']) {
    const tables = structuredClone(plan.tables)
    const table = tables.find(table => table.name === 'ue_authority_reviews')!
    if (mode === 'field') table.columns = table.columns.filter(column => column.name !== 'adverse_user_ids')
    else table.source = 'unreviewed/other-source.ts'
    expect(() => compileCurrentReviewVisibilitySql(tables)).toThrow('CURRENT_REVIEW_VISIBILITY_EXACT_SOURCE_FAMILY_REQUIRED')
  }
})
it('the existing whole-policy comparator refuses the original tenant-only context', () => {
  expect(completePolicySourceViolations(source(), source().slice(2), REVIEW_VISIBILITY_SCOPE)).not.toEqual([])
})
it('the existing whole-policy comparator refuses an OR-broadened review or snapshot predicate', () => {
  for (const index of [0, 1, 2]) {
    const actual = source(); actual[index].using = '(' + actual[index].using + ') OR true'
    expect(completePolicySourceViolations(source(), actual, REVIEW_VISIBILITY_SCOPE)).not.toEqual([])
  }
})
it('the existing whole-policy comparator binds runtime roles, SELECT command and restrictive mode', () => {
  const mutations: ((p: CurrentPolicyDescriptor) => void)[] = [
    p => { p.roles = ['PUBLIC'] }, p => { p.command = '*' }, p => { p.permissive = true },
  ]
  for (const mutate of mutations) {
    const actual = source(); mutate(actual[0])
    expect(completePolicySourceViolations(source(), actual, REVIEW_VISIBILITY_SCOPE)).not.toEqual([])
  }
})
it('the complete comparator preserves fixed-purpose reader policies without adding another catalogue query', () => {
  expect(completePolicySourceViolations(source(), source(), REVIEW_VISIBILITY_SCOPE)).toEqual([])
  const omitted = source().filter(policy => policy.name !== 'private_purpose_control')
  expect(completePolicySourceViolations(source(), omitted, REVIEW_VISIBILITY_SCOPE)).not.toEqual([])
  const broadened = source(); broadened.find(policy => policy.name === 'private_purpose_control')!.using = 'true'
  expect(completePolicySourceViolations(source(), broadened, REVIEW_VISIBILITY_SCOPE)).not.toEqual([])
})

it('accepts the actual canonical NOLOGIN application group without confusing its INHERIT flag with restricted LOGIN identity', () => {
  const roles = compileMinimumRoleProvisioningSql(), sql = compileCurrentReviewVisibilitySql(plan.tables)
  expect(roles).toContain('CREATE ROLE "union_eyes_runtime" NOLOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;')
  expect(sql).toContain("rolname='union_eyes_runtime' AND NOT(rolsuper OR rolbypassrls OR rolcanlogin OR rolcreatedb OR rolcreaterole)")
  expect(sql).not.toMatch(/rolname='union_eyes_runtime'[^\n]*rolinherit/)
})
