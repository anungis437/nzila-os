/** Canonical workload preparation: adopted issuance rules, approved/accepted supervisory mandate,
 * then primary case assignments through the existing lifecycle. No direct authority-row seeding.
 */
import assert from 'node:assert/strict'
import type { AuthenticationBudget } from './load-authentication-budget'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { withBearerOrgBinding } from '../../../../packages/platform-auth/src/org-binding'
import { DEFAULT_ISSUANCE_TEMPLATES } from '../../lib/authority/issuance'
import { activeMembershipSource } from '../../lib/authority/store/active-membership-source'
import type { SqlExecutor } from '../../lib/authority/store/executor'
import {
  activateIssuanceRule,
  draftIssuanceRule,
  requestRuleAdoption,
  requestIssuanceApproval,
  issueMandate,
  acceptInstrument,
  assignCase,
} from '../../lib/authority/store/lifecycle'
import { recordApprovalDecision } from '../../lib/authority/store/mutations'
import { login, runOwnedRuntimeAuthorityTransaction } from './authenticated-casework-load'
import { assertDisposableTarget } from '../provisioning/disposable-target'
import type { EnterpriseGovernancePerson } from './enterprise-principal-fixture'
import type { EnterpriseLoadPerson } from './enterprise-authenticated-load'

export async function prepareEnterpriseAssignments(input: {
  origin: string
  runtimeUrl: string
  authUrl: string
  confirmDatabase: string
  people: readonly EnterpriseLoadPerson[]
  leaders: readonly EnterpriseGovernancePerson[]
  password: string
  mfaSecret: string
  authentication?: AuthenticationBudget
}) {
  assertDisposableTarget(input.runtimeUrl, { confirmDatabase: input.confirmDatabase })
  assertDisposableTarget(input.authUrl, { confirmDatabase: input.confirmDatabase })
  const previousAuth = process.env.AUTH_DATABASE_URL,
    previousMode = process.env.UE_CANONICAL_BOOTSTRAP_V2
  process.env.AUTH_DATABASE_URL = input.authUrl
  process.env.UE_CANONICAL_BOOTSTRAP_V2 = '1'
  const dependencies = { memberships: activeMembershipSource }
  let assignments = 0,
    mandates = 0,
    adoptedRules = 0,
    authenticatedGovernancePrincipals = 0
  try {
    const branches = [
      ...new Set(
        input.people
          .filter((person) => person.persona === 'steward')
          .map((person) => person.organizationId),
      ),
    ]
    for (const organizationId of branches) {
      const stewards = input.people.filter(
        (person) => person.persona === 'steward' && person.organizationId === organizationId,
      )
      const leaders = input.leaders.filter((person) => person.organizationId === organizationId)
      const roles = ['president', 'vice_president', 'secretary_treasurer', 'chief_steward'] as const
      assert.equal(
        leaders.length,
        roles.length,
        'ONE_DECLARED_GOVERNANCE_PRINCIPAL_PER_ROLE_REQUIRED',
      )
      assert.equal(new Set(leaders.map((person) => person.userId)).size, roles.length)
      const personFor = (role: (typeof roles)[number]) => {
        const person = leaders.find((person) => person.role === role)
        assert.ok(person, 'GOVERNANCE_ROLE_MISSING')
        return person
      }
      const cookies = new Map<string, string>()
      for (const role of roles) {
        const person = personFor(role)
        cookies.set(
          role,
          await login(
            input.origin,
            { id: person.userId, email: person.email },
            input.password,
            input.mfaSecret,
            organizationId,
            input.authentication,
          ),
        )
        authenticatedGovernancePrincipals++
      }
      const as = async <T>(
        role: (typeof roles)[number],
        work: (executor: SqlExecutor) => Promise<T>,
      ) => {
        const person = personFor(role)
        const raw = cookies
          .get(role)!
          .split(';')
          .map((item) => item.trim())
          .find((item) => item.startsWith('nzila_session='))
          ?.slice('nzila_session='.length)
        assert.ok(raw, 'CANONICAL_AUTHENTICATED_SESSION_REQUIRED')
        return withBearerOrgBinding(
          decodeURIComponent(raw),
          { organizationId, expectedActorUserId: person.userId },
          async (binding) => {
            const connection = new pg.Client({ connectionString: input.runtimeUrl })
            await connection.connect()
            try {
              return await runOwnedRuntimeAuthorityTransaction(
                connection,
                { organizationId, userId: person.userId, sessionToken: binding.sessionToken },
                work,
              )
            } finally {
              await connection.end()
            }
          },
        )
      }
      for (const domain of ['supervisory', 'case_assignment'] as const) {
        const template = DEFAULT_ISSUANCE_TEMPLATES.find(
          (item) => item.domain === domain && item.operation === 'issue',
        )!
        const ruleId = await as('president', (tx) =>
          draftIssuanceRule(tx, dependencies, {
            ...template,
            organizationId,
            draftedBy: personFor('president').userId,
          }),
        )
        const requestId = await as('president', (tx) =>
          requestRuleAdoption(tx, dependencies, {
            organizationId,
            ruleId,
            actorUserId: personFor('president').userId,
            sourceInstrument:
              'Owned synthetic enterprise workload fixture; fixture governance resolution',
            namedApproverIds: [
              personFor('vice_president').userId,
              personFor('secretary_treasurer').userId,
            ],
          }),
        )
        for (const role of ['vice_president', 'secretary_treasurer'] as const)
          await as(role, (tx) =>
            recordApprovalDecision(tx, dependencies, {
              organizationId,
              approvalRequestId: requestId,
              approverUserId: personFor(role).userId,
              decision: 'approved',
            }),
          )
        await as('vice_president', (tx) =>
          activateIssuanceRule(tx, dependencies, {
            organizationId,
            ruleId,
            actorUserId: personFor('vice_president').userId,
            approvalRequestId: requestId,
          }),
        )
        adoptedRules++
      }
      const mandateId = randomUUID(),
        effectiveAt = new Date(Date.now() - 1000),
        expiresAt = new Date(Date.now() + 60 * 60_000)
      const grant = {
        id: mandateId,
        organizationId,
        issuerUserId: personFor('president').userId,
        holderUserId: personFor('chief_steward').userId,
        kind: 'supervisory' as const,
        powers: ['read', 'assign'],
        scope: { resourceIds: stewards.map((person) => person.caseId) },
        sourceInstrument: 'Owned synthetic enterprise workload fixture supervisory resolution',
        effectiveAt,
        expiresAt,
      }
      const requestId = await as('president', (tx) =>
        requestIssuanceApproval(tx, dependencies, {
          ...grant,
          instrumentId: mandateId,
          namedApproverIds: [personFor('secretary_treasurer').userId],
        }),
      )
      await as('secretary_treasurer', (tx) =>
        recordApprovalDecision(tx, dependencies, {
          organizationId,
          approvalRequestId: requestId,
          approverUserId: personFor('secretary_treasurer').userId,
          decision: 'approved',
        }),
      )
      await as('president', (tx) =>
        issueMandate(tx, dependencies, { ...grant, approvalRequestId: requestId }),
      )
      await as('chief_steward', (tx) =>
        acceptInstrument(tx, {
          organizationId,
          instrumentType: 'mandate',
          instrumentId: mandateId,
          holderUserId: personFor('chief_steward').userId,
        }),
      )
      mandates++
      for (const person of stewards) {
        await as('chief_steward', (tx) =>
          assignCase(tx, dependencies, {
            organizationId,
            issuerUserId: personFor('chief_steward').userId,
            caseId: person.caseId,
            assigneeUserId: person.userId,
            effectiveAt,
            expiresAt,
          }),
        )
        assignments++
      }
    }
    assert.equal(assignments, input.people.filter((person) => person.persona === 'steward').length)
    return {
      assignments,
      mandates,
      adoptedRules,
      authenticatedGovernancePrincipals,
      method: 'canonical-lifecycle-under-real-password-mfa-bound-sessions',
    }
  } finally {
    if (previousAuth === undefined) delete process.env.AUTH_DATABASE_URL
    else process.env.AUTH_DATABASE_URL = previousAuth
    if (previousMode === undefined) delete process.env.UE_CANONICAL_BOOTSTRAP_V2
    else process.env.UE_CANONICAL_BOOTSTRAP_V2 = previousMode
  }
}
