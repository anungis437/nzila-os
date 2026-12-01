import { EXTERNAL_PACKET_OWNER } from '../../../apps/union-eyes/lib/representation-workflows/external-packet-owner'
import { assertExternalPacketCurrentSourceBinding } from '../../../apps/union-eyes/db/auth/external-packet-companion'
import { registeredSecurityCompanions } from '../../../apps/union-eyes/db/auth/security-companions'
import { assertSecurityCompanionRegistration } from './union-eyes-security-companion-contract'
import { currentEnterpriseWorkflowGuards } from '../../../apps/union-eyes/db/auth/enterprise-workflow-guards'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { compileAuthBootstrapSql } from '../../../apps/union-eyes/scripts/bootstrap-v2/auth-sql'
import { compileFrameworkSql } from '../../../apps/union-eyes/scripts/bootstrap-v2/framework-sql'
import { compileSecurity } from '../../../apps/union-eyes/scripts/bootstrap-v2/security'
import { assertCurrentSourceCommitments, hash, type V2Plan } from '../../../apps/union-eyes/scripts/bootstrap-v2/source'
import { compileAuthorityMembershipReaderSql } from '../../../apps/union-eyes/lib/authority/store/platform-identity'
import { CASE_PRIMARY_DOMAIN_GUARDS } from '../../../apps/union-eyes/db/auth/case-primary-domain-guards'
import { AUTHORITY_PHYSICAL_GUARDS } from '../../../apps/union-eyes/db/auth/authority-physical-guards'
import { CASE_SCOPE_PHYSICAL_GUARDS } from '../../../apps/union-eyes/db/auth/case-scope-physical-guards'
import { AUTHORITY_ISSUER_GUARDS } from '../../../apps/union-eyes/db/auth/authority-issuer-guards'
import { compileGuardFunction } from '../../../apps/union-eyes/db/auth/physical-guard-catalog'
import { BUSINESS_SESSION_POLICY, BUSINESS_SESSION_CATALOG_PREDICATE } from '../../../apps/union-eyes/db/auth/business-session-policy'
import { parseSql } from '../../../apps/union-eyes/scripts/lib/sql-census/parse'
import { projectCurrentCompilerSecurity } from './union-eyes-current-security-contract'
import { projectFunctionExecutionAttributes } from './union-eyes-function-execution-attributes'
import { compileMessagingPhysicalGuards } from '../../../apps/union-eyes/db/auth/messaging-physical-guards'
import type { CanonicalPostgresMajor } from '../../../packages/db/src/auth-storage-authority/membership-semantics'
import { EXTERNAL_READ_OWNER, compileExternalReadRolePreparationSql, compileExternalReadSql, compileExternalReadRoleFinalizationSql, compileExternalReadPrerequisiteGrantsSql } from '../../../apps/union-eyes/lib/external-resource-read/source'
import { compileExternalAuthBridgeSql } from '../../../apps/union-eyes/lib/external-resource-read/auth-bridge'
import { REWARD_NOMINATION_GUARDS } from '../../../apps/union-eyes/db/auth/reward-nomination-guards'
import { AUDIT_AUTHOR_GUARDS } from '../../../apps/union-eyes/db/auth/audit-author-guards'
import { projectSourcePhysicalTriggers } from '../../../apps/union-eyes/scripts/bootstrap-v2/physical-trigger-source'
import { assertPolicySourceArtifactBytes, assertPolicySourceBinding, currentPolicyDependencyScope, CURRENT_POLICY_SOURCE_PATH, type PolicySourceBinding } from './union-eyes-policy-source-contract'
import { currentPhysicalSourceProgrammes, loadCompleteCompanionSourceContext } from './union-eyes-companion-source-context'

export const CURRENT_CASE_GUARDS = [AUTHORITY_PHYSICAL_GUARDS, CASE_SCOPE_PHYSICAL_GUARDS, AUTHORITY_ISSUER_GUARDS, CASE_PRIMARY_DOMAIN_GUARDS, REWARD_NOMINATION_GUARDS, AUDIT_AUTHOR_GUARDS] as const

export function loadCurrentSecurityPlan(root: string): V2Plan {
  const plan = JSON.parse(readFileSync(path.join(root, 'docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'), 'utf8')) as V2Plan
  if (plan.contractVersion !== '2.0' || plan.lineage !== 'PROSPECTIVE_UE_BOOTSTRAP_V2' || !plan.authExecution || !plan.frameworkExecution)
    throw new Error('Current canonical auth/framework source plan required')
  assertCurrentSourceCommitments(plan)
  return plan
}

/** Same source producers as canonical V2; no historical SQL is replayed here. */
export function currentSecurityPrograms(plan: V2Plan, options: { postgresMajor?: CanonicalPostgresMajor } = {}) {
  return {
    auth: [compileAuthBootstrapSql({ rolesPreprovisioned: true, ...options }), compileAuthorityMembershipReaderSql(), compileExternalReadPrerequisiteGrantsSql('auth')],
    framework: compileFrameworkSql(plan, { rolesPreprovisioned: true, ...options }),
    companions: registeredSecurityCompanions(plan.tables).map(companion => companion.compile()),
    guardFunctions: [...CURRENT_CASE_GUARDS, ...currentEnterpriseWorkflowGuards(plan.tables)].flatMap(contract => contract.functions.flatMap(compileGuardFunction)),
    preCompanionGuards: [AUTHORITY_PHYSICAL_GUARDS, CASE_SCOPE_PHYSICAL_GUARDS, AUTHORITY_ISSUER_GUARDS, ...currentEnterpriseWorkflowGuards(plan.tables)].flatMap(contract => contract.functions.flatMap(compileGuardFunction)),
    postCompanionGuards: [CASE_PRIMARY_DOMAIN_GUARDS, REWARD_NOMINATION_GUARDS, AUDIT_AUTHOR_GUARDS].flatMap(contract => contract.functions.flatMap(compileGuardFunction)),
    messaging: compileMessagingPhysicalGuards(plan.tables),
    externalRead: {
      prepare: compileExternalReadRolePreparationSql({ rolesPreprovisioned: true }),
      install: compileExternalReadSql({ rolesPreprovisioned: true }),
      authBridge: compileExternalAuthBridgeSql({ rolesPreprovisioned: true }),
      finalize: compileExternalReadRoleFinalizationSql(),
    },
  }
}

export async function currentSecuritySourceInputs(plan: V2Plan, options: { postgresMajor?: CanonicalPostgresMajor } = {}) {
  const security = compileSecurity(plan)
  if (security.blockers.length) throw new Error('Unresolved current canonical security authority: ' + JSON.stringify(security.blockers))
  const programs = currentSecurityPrograms(plan, options)
  await assertSecurityCompanionRegistration(plan.tables, programs.companions, undefined, plan.sourceCommitments)
  const publicTableGrants: string[] = []
  for (const sql of security.statements) {
    const parsed = await parseSql(sql)
    if (!parsed.ok) throw new Error('Current canonical privilege compiler must parse')
    if (parsed.statements.some(node => node.GrantStmt?.objtype === 'OBJECT_TABLE')) publicTableGrants.push(sql)
  }
  const sourcePrograms = [
    // Effective source order follows installV2: auth/framework, source grants,
    // physical preconditions, companions, remaining case guards, external read.
    ...programs.auth, programs.framework, ...security.statements,
    ...programs.messaging, ...programs.preCompanionGuards,
    ...programs.companions, ...programs.postCompanionGuards,
    programs.externalRead.prepare, programs.externalRead.install, programs.externalRead.authBridge, programs.externalRead.finalize,
  ]
  const projection = await projectCurrentCompilerSecurity(sourcePrograms)

  // Both supported installation paths create or converge every declared
  // source relation to this canonical owner. Never infer an owner from a DB.
  const relationOwners = Object.fromEntries(plan.tables.map(table => [
    table.name.includes('.') ? table.name : `public.${table.name}`, 'ue_v2_owner',
  ]))
  const requiredPhysicalTriggers = await projectSourcePhysicalTriggers([...CURRENT_CASE_GUARDS, ...currentEnterpriseWorkflowGuards(plan.tables)], sourcePrograms, relationOwners)
  const policyTables = currentPolicyDependencyScope(registeredSecurityCompanions(plan.tables).flatMap(entry=>entry.policyTables??[]), [...projection.columnGrants, ...projection.tableGrants], requiredPhysicalTriggers)
  const physicalProgrammes = await currentPhysicalSourceProgrammes(plan, [...CURRENT_CASE_GUARDS, ...currentEnterpriseWorkflowGuards(plan.tables)], [...programs.messaging,...programs.companions])
  const externalPacket = registeredSecurityCompanions(plan.tables).findIndex(companion => companion.id === 'external-packet')
  if (externalPacket >= 0) await assertExternalPacketCurrentSourceBinding({ physicalProgrammes, programme: programs.companions[externalPacket] })
  return {
    security, programs, publicTableGrants,
    functions: projection.functions,
    executionAttributes: await projectFunctionExecutionAttributes(sourcePrograms),
    columnGrants: projection.columnGrants,
    tableGrants: projection.tableGrants,
    sourcePrograms, policyTables,
    physicalProgrammes,
    requiredContainedParentPolicies: security.containedParentPolicies,
    requiredPhysicalTriggers,
    requiredSessionPolicy: {
      name: BUSINESS_SESSION_POLICY, command: '*', permissive: false,
      roles: ['union_eyes_runtime'], predicate: BUSINESS_SESSION_CATALOG_PREDICATE,
    },
  }
}

/** Admission consumes separately published source-constructor artifacts. */
export async function currentSecurityProjection(plan: V2Plan, options: { postgresMajor?: CanonicalPostgresMajor } = {}) {
  const source = await currentSecuritySourceInputs(plan, options)
  let policies: PolicySourceBinding['policies'] = []
  if (source.policyTables.length) {
    const bytes = readFileSync(new URL('../../../' + CURRENT_POLICY_SOURCE_PATH, import.meta.url), 'utf8')
    assertPolicySourceArtifactBytes(bytes, plan.sourceCommitments[CURRENT_POLICY_SOURCE_PATH])
    policies = await assertPolicySourceBinding(source.sourcePrograms, source.policyTables, plan.tables, JSON.parse(bytes) as PolicySourceBinding)
  }
  const completeSource = source.policyTables.length
    ? await loadCompleteCompanionSourceContext(plan, source.sourcePrograms, source.physicalProgrammes, source.policyTables)
    : undefined
  return { ...source, policies, completeSource }
}


/** One source-only mapping for operator constructors and packaged overlay publication.
 * It never selects an installed profile or depends on a whole-plan hash inside emitted SQL. */
export function currentSecurityInspectionSource(plan: V2Plan, projection: Awaited<ReturnType<typeof currentSecurityProjection>>) {
  return {
      contractVersion: '1', sourcePlanDigest: hash(JSON.stringify(plan)),
      currentFunctions: projection.functions,
      currentFunctionExecutionAttributes: projection.executionAttributes,
      policies: projection.policies,
      policyTables: projection.policyTables,
      completeCompanionSource: projection.completeSource,
      approvedColumnGrants: projection.columnGrants,
      dedicatedRolePrivileges: projection.tableGrants.filter(grant => /^(nzila_auth_|ue_framework_)/.test(grant.role) || grant.role === EXTERNAL_READ_OWNER || grant.role === EXTERNAL_PACKET_OWNER),
      requiredSessionPolicy: projection.requiredSessionPolicy,
      requiredContainedParentPolicies: projection.requiredContainedParentPolicies,
      requiredPhysicalTriggers: projection.requiredPhysicalTriggers,
      nonPublic: [
        ...plan.tables.filter(table => table.name.startsWith('user_management.')).map(table => ({ schema: 'user_management', table: table.name.split('.')[1], runtime: [], system: [] })),
        { schema: 'audit_security', table: 'audit_logs', runtime: [], system: [] },
      ],
      runtimeSchemaUsage: ['public', 'user_management'], systemSchemaUsage: ['public'],

  }
}
