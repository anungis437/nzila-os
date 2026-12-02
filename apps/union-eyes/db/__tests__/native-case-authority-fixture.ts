/** Owned native fixtures acquire case authority through the production lifecycle. */
import { randomUUID } from 'node:crypto'
import type { GuardedActor, GuardedWithin } from '../../scripts/bootstrap-v2/runtime-guarded-case-fixtures'
import { DEFAULT_ISSUANCE_TEMPLATES } from '../../lib/authority/issuance'
import { activeMembershipSource } from '../../lib/authority/store/active-membership-source'
import {
  acceptInstrument, activateIssuanceRule, assignCase, draftIssuanceRule,
  issueMandate, requestIssuanceApproval, requestRuleAdoption,
} from '../../lib/authority/store/lifecycle'
import { recordApprovalDecision } from '../../lib/authority/store/mutations'

/** No direct authority rows, policy changes, role elevation, or caller-supplied verdicts. */
export async function establishNativeCaseAssignment(input: {
  within: GuardedWithin
  organizationId: string
  executives: readonly [GuardedActor, GuardedActor, GuardedActor]
  assigner: GuardedActor
  assignee: GuardedActor
  caseId: string
}): Promise<string> {
  const { within, organizationId, executives, assigner, assignee, caseId } = input
  for (const actor of [...executives, assigner, assignee])
    if (actor.organizationId !== organizationId) throw Error('NATIVE_CASE_FIXTURE_ORGANIZATION_DIFFERS')
  if (new Set(executives.map(actor => actor.userId)).size !== 3)
    throw Error('NATIVE_CASE_FIXTURE_DISTINCT_EXECUTIVES_REQUIRED')
  const deps = { memberships: activeMembershipSource }
  for (const [domain, operation] of [['supervisory', 'issue'], ['case_assignment', 'issue']] as const) {
    const template = DEFAULT_ISSUANCE_TEMPLATES.find(value => value.domain === domain && value.operation === operation)
    if (!template) throw Error('NATIVE_CASE_FIXTURE_SOURCE_TEMPLATE_REQUIRED')
    const { rationale: _rationale, ...source } = template
    const ruleId = await within(executives[0], (_tx, exec) => draftIssuanceRule(exec, deps, {
      ...source, organizationId, draftedBy: executives[0].userId,
    }))
    const approvalRequestId = await within(executives[0], (_tx, exec) => requestRuleAdoption(exec, deps, {
      organizationId, ruleId, actorUserId: executives[0].userId,
      sourceInstrument: `Owned native case assignment fixture ${ruleId}`,
      namedApproverIds: executives.slice(1).map(actor => actor.userId),
    }))
    for (const executive of executives.slice(1))
      await within(executive, (_tx, exec) => recordApprovalDecision(exec, deps, {
        organizationId, approvalRequestId, approverUserId: executive.userId, decision: 'approved',
      }))
    await within(executives[1], (_tx, exec) => activateIssuanceRule(exec, deps, {
      organizationId, ruleId, actorUserId: executives[1].userId, approvalRequestId,
    }))
  }
  const mandateId = randomUUID()
  const mandate = {
    id: mandateId, instrumentId: mandateId, organizationId, issuerUserId: executives[0].userId,
    holderUserId: assigner.userId, kind: 'supervisory' as const, powers: ['read', 'assign'],
    scope: { resourceIds: [caseId] }, sourceInstrument: `Owned native supervisory fixture ${mandateId}`,
    effectiveAt: new Date(Date.now() - 60_000), expiresAt: new Date(Date.now() + 86_400_000),
  }
  const approvalRequestId = await within(executives[0], (_tx, exec) => requestIssuanceApproval(exec, deps, {
    ...mandate, namedApproverIds: [executives[1].userId],
  }))
  await within(executives[1], (_tx, exec) => recordApprovalDecision(exec, deps, {
    organizationId, approvalRequestId, approverUserId: executives[1].userId, decision: 'approved',
  }))
  await within(executives[0], (_tx, exec) => issueMandate(exec, deps, { ...mandate, approvalRequestId }))
  await within(assigner, (_tx, exec) => acceptInstrument(exec, {
    organizationId, instrumentType: 'mandate', instrumentId: mandateId, holderUserId: assigner.userId,
  }))
  return within(assigner, (_tx, exec) => assignCase(exec, deps, {
    organizationId, issuerUserId: assigner.userId, caseId, assigneeUserId: assignee.userId,
    effectiveAt: new Date(Date.now() - 60_000),
  }))
}
