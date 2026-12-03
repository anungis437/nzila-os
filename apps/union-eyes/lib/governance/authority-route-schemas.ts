/**
 * Request bodies of the governance authority routes. The organization and the acting principal are never part of a body:
 * both come from the authenticated session.
 */
import { z } from 'zod'
import { zInstant, zPrincipal } from './authority-route-support'

const CAPACITIES = ['member', 'steward', 'chief_steward', 'officer', 'executive', 'financial_officer', 'trustee', 'auditor', 'governance_reviewer', 'privacy_officer'] as const
const RESOURCE_TYPES = ['case', 'financial_transaction', 'member_financial_record', 'approval_request', 'governance_review', 'workaid_matter', 'message_thread', 'message_retention', 'council_election'] as const

/**
 * The mandate kinds an organization issues through these routes. Financial authority has its own governed lifecycle
 * (lib/finance/financial-mandate-lifecycle.ts), emergency access its own independently approved process, and platform-wide
 * authority exists only in the platform organization; none of them is issued here.
 */
export const ROUTE_MANDATE_KINDS = ['supervisory', 'executive_office', 'governance_review'] as const

const scope = z.object({
  unitIds: z.array(z.guid()).max(200).optional(),
  territoryIds: z.array(z.guid()).max(200).optional(),
  resourceIds: z.array(z.guid()).max(200).optional(),
  classificationCeiling: z.enum(['standard', 'confidential']).optional(),
}).strict()

export const draftRuleBody = z.object({
  domain: z.enum(['supervisory', 'executive_office', 'governance_review', 'delegation', 'case_assignment', 'recusal']),
  operation: z.enum(['issue', 'amend', 'suspend', 'revoke', 'lift']),
  issuerCapacities: z.array(z.enum(CAPACITIES)).max(10),
  issuerMandateKind: z.enum(ROUTE_MANDATE_KINDS).optional(),
  issuerMandatePower: z.string().min(1).max(64).optional(),
  allowedPowers: z.array(z.string().min(1).max(64)).max(32),
  maxTermDays: z.number().int().positive().max(3650).nullable(),
  requiresAcceptance: z.boolean(),
  requiredIndependentApprovals: z.number().int().min(0).max(5),
}).strict()

export const draftRulesBody = z.union([z.object({ templates: z.literal('default') }).strict(), draftRuleBody])

export const ruleAdoptionBody = z.object({
  sourceInstrument: z.string().trim().min(3).max(500),
  namedApproverIds: z.array(zPrincipal).min(2).max(10),
}).strict()

export const ruleActivationBody = z.object({ approvalRequestId: z.guid() }).strict()

const mandateFields = {
  holderUserId: zPrincipal,
  kind: z.enum(ROUTE_MANDATE_KINDS),
  powers: z.array(z.string().min(1).max(64)).min(1).max(32),
  scope: scope.optional(),
  sourceInstrument: z.string().trim().min(3).max(500).optional(),
  justification: z.string().max(2000).optional(),
  effectiveAt: zInstant,
  expiresAt: zInstant,
}

export const issueMandateBody = z.object({ ...mandateFields, id: z.guid().optional(), approvalRequestId: z.guid().optional() }).strict()
export const mandateApprovalBody = z.object({ ...mandateFields, namedApproverIds: z.array(zPrincipal).max(10).optional() }).strict()
export const mandateStateBody = z.object({ change: z.enum(['revoke', 'suspend', 'resume']) }).strict()

export const approvalDecisionBody = z.object({
  decision: z.enum(['approved', 'rejected']),
  delegationId: z.guid().optional(),
  rationale: z.string().max(2000).optional(),
}).strict()

export const issueDelegationBody = z.object({
  id: z.guid().optional(),
  delegateUserId: zPrincipal,
  office: z.string().trim().min(2).max(200),
  actions: z.array(z.string().min(3).max(64)).min(1).max(16),
  resourceTypes: z.array(z.enum(RESOURCE_TYPES)).min(1).max(9),
  effectiveAt: zInstant,
  expiresAt: zInstant,
  approvalRequestId: z.guid().optional(),
}).strict()

export const declareRecusalBody = z.object({
  resourceType: z.enum(RESOURCE_TYPES),
  resourceId: z.guid(),
  reason: z.string().trim().min(3).max(2000),
}).strict()

export const successionBody = z.object({
  outgoingUserId: zPrincipal,
  incoming: z.object({
    id: z.guid().optional(),
    holderUserId: zPrincipal,
    powers: z.array(z.string().min(1).max(64)).min(1).max(32),
    scope: scope.optional(),
    sourceInstrument: z.string().trim().min(3).max(500).optional(),
    justification: z.string().max(2000).optional(),
    effectiveAt: zInstant,
    expiresAt: zInstant,
    approvalRequestId: z.guid().optional(),
  }).strict(),
}).strict()

export const proposeStewardBody = z.object({
  stewardUserId: zPrincipal,
  stewardType: z.enum(['chief_steward', 'steward', 'alternate_steward']),
  unitId: z.guid().optional(),
  worksiteId: z.guid().optional(),
  department: z.string().max(255).optional(),
  area: z.string().max(255).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  isInterim: z.boolean().optional(),
  namedApproverIds: z.array(zPrincipal).max(10).optional(),
}).strict()

export const endStewardBody = z.object({ reason: z.string().trim().min(3).max(2000) }).strict()

/** Policies and authorized interpretations are versioned here; the representation protocol has its own administrator route. */
export const ROUTE_INSTRUMENT_KINDS = ['policy', 'interpretation'] as const
export const instrumentParams = z.object({
  kind: z.enum(ROUTE_INSTRUMENT_KINDS),
  key: z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,99}$/),
})
export const appendInstrumentBody = z.object({
  content: z.record(z.string(), z.unknown()).refine((v) => JSON.stringify(v).length <= 100_000, 'content is too large'),
  sourceInstrument: z.string().trim().min(3).max(500).optional(),
  /** Named approvers. When empty, only holders of a live executive-office mandate with `approve` may decide. */
  namedApproverIds: z.array(zPrincipal).max(10).optional(),
}).strict()

export const proposeTrusteeshipBody = z.object({
  trusteeUserId: zPrincipal,
  scope: z.object({ powers: z.array(z.string().min(1).max(64)).min(1).max(32), unitIds: z.array(z.guid()).max(200).optional() }).strict(),
  sourceInstrument: z.string().trim().min(3).max(500),
  reason: z.string().trim().min(3).max(2000),
  effectiveAt: zInstant,
  expiresAt: zInstant,
  suspendMandateIds: z.array(z.guid()).max(50),
  namedApproverIds: z.array(zPrincipal).max(10).optional(),
}).strict()

export const trusteeshipEndRequestBody = z.object({ namedApproverIds: z.array(zPrincipal).max(10).optional() }).strict()

export const endTrusteeshipBody = z.object({
  approvalRequestId: z.guid(),
  restore: z.array(z.guid()).max(50),
  revoke: z.array(z.guid()).max(50),
  reason: z.string().trim().min(3).max(2000),
}).strict()
