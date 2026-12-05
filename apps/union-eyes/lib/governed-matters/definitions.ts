/**
 * Governed matter types: typed confidential matters kept apart from employer grievances, each an append-only sequence of
 * acts. A type fixes which acts exist, what each records, the order they may follow, which need linked evidence and which
 * are DECISIONS. Who may decide is never fixed here: the organization's adopted `policy/governed-matters` instrument names
 * the mandate kind and power for each decision, and with no adopted entry the decision is refused. Institution-specific
 * procedure (forums, offices, periods) is configuration, not code.
 */
import { z } from 'zod'

const ref = z.string().trim().min(1).max(200)
const text = z.string().trim().min(3).max(4000)
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a calendar day (YYYY-MM-DD)')
const none = z.object({}).strict()

export interface ActDefinition {
  payload: z.ZodTypeAny
  /** Acts of which at least one must already be recorded. Empty: allowed right after opening. */
  after?: readonly string[]
  /** A decision: needs the adopted decision authority and a named, effective mandate of the decider. */
  decision?: boolean
  evidenceRequired?: boolean
  /** Ends the matter: nothing but `reopened` may follow. */
  terminal?: boolean
  /** Only a designated handler (party role) may record it. */
  handlerOnly?: boolean
}

export interface MatterTypeDefinition {
  key: string
  requirement: string
  label: { en: string; fr: string }
  /** The opener's own first roster entry: the person handling it, or the member it concerns opening their own request. */
  openerRole: 'handler' | 'subject'
  subjectRequired: boolean
  opening: z.ZodTypeAny
  acts: Readonly<Record<string, ActDefinition>>
}

const decided = (after: readonly string[], outcome: z.ZodTypeAny): ActDefinition => ({
  payload: z.object({ outcome, reasons: text }).strict(),
  after,
  decision: true,
})

const TYPES: MatterTypeDefinition[] = [
  {
    key: 'jurisdiction_dispute',
    requirement: 'UEQ-GOV-02',
    label: { en: 'Jurisdiction dispute', fr: 'Conflit de compétence' },
    openerRole: 'handler',
    subjectRequired: false,
    opening: z.object({ claimantComponentRef: ref, respondentComponentRef: ref, summary: text }).strict(),
    acts: {
      decided: decided([], z.enum(['claimant', 'respondent', 'shared', 'dismissed'])),
      appealed: { payload: z.object({ forum: z.enum(['board', 'convention']), grounds: text }).strict(), after: ['decided', 'appeal_decided'] },
      appeal_decided: {
        payload: z.object({ forum: z.enum(['board', 'convention']), outcome: z.enum(['upheld', 'varied', 'overturned']), reasons: text }).strict(),
        after: ['appealed'],
        decision: true,
      },
      closed: { payload: z.object({ finalDisposition: text }).strict(), after: ['decided'], terminal: true },
    },
  },
  {
    key: 'internal_discipline',
    requirement: 'UEQ-GOV-06',
    label: { en: 'Internal membership discipline', fr: 'Discipline interne des membres' },
    openerRole: 'handler',
    subjectRequired: true,
    opening: z.object({ charges: text, constitutionalRefs: z.array(ref).min(1).max(20) }).strict(),
    acts: {
      hearing_scheduled: { payload: z.object({ hearingDay: day, bodyRef: ref }).strict() },
      hearing_held: { payload: z.object({ summary: text }).strict(), after: ['hearing_scheduled'], evidenceRequired: true },
      decided: decided(['hearing_held'], z.enum(['dismissed', 'reprimand', 'suspension', 'expulsion', 'other'])),
      appealed: { payload: z.object({ grounds: text }).strict(), after: ['decided'] },
      appeal_decided: decided(['appealed'], z.enum(['upheld', 'varied', 'overturned'])),
      closed: { payload: z.object({ finalDisposition: text }).strict(), after: ['decided'], terminal: true },
    },
  },
  {
    key: 'release_from_duty',
    requirement: 'UEQ-GOV-15',
    label: { en: 'Release from duty (union leave)', fr: 'Libération syndicale' },
    openerRole: 'subject',
    subjectRequired: true,
    opening: z.object({ fromDay: day, toDay: day, purpose: text, policyRef: ref }).strict()
      .refine((v) => v.toDay >= v.fromDay, 'the release must end on or after its first day'),
    acts: {
      decided: decided([], z.enum(['approved', 'refused'])),
      evidence_recorded: { payload: z.object({ description: text }).strict(), after: ['decided'], evidenceRequired: true },
      closed: { payload: none, after: ['decided'], terminal: true },
    },
  },
  {
    key: 'essential_services_agreement',
    requirement: 'UEQ-SVC-01',
    label: { en: 'Essential services agreement', fr: 'Entente sur les services essentiels' },
    openerRole: 'handler',
    subjectRequired: false,
    opening: z.object({ bargainingUnitRef: ref, employerRef: ref, summary: text }).strict(),
    acts: {
      committee_appointed: { payload: z.object({ members: z.array(ref).min(1).max(50) }).strict() },
      constituency_recorded: { payload: z.object({ worksites: z.array(ref).min(1).max(500) }).strict(), after: ['committee_appointed'] },
      consultation_recorded: { payload: z.object({ summary: text }).strict(), after: ['constituency_recorded'], evidenceRequired: true },
      negotiation_recorded: { payload: z.object({ summary: text, draftVersionRef: ref }).strict(), after: ['consultation_recorded'] },
      national_review_decided: decided(['negotiation_recorded'], z.enum(['endorsed', 'returned'])),
      ratification_received: { payload: z.object({ receivedDay: day }).strict(), after: ['national_review_decided'], evidenceRequired: true },
      version_effective: {
        payload: z.object({ agreementVersionRef: ref, effectiveDay: day }).strict(),
        after: ['ratification_received'],
        decision: true,
        terminal: true,
      },
    },
  },
  {
    key: 'workforce_adjustment',
    requirement: 'UEQ-SVC-02',
    label: { en: 'Workforce adjustment', fr: 'Réaménagement des effectifs' },
    openerRole: 'handler',
    subjectRequired: true,
    opening: z.object({ cohortRef: ref, agreementVersionRef: ref, summary: text }).strict(),
    acts: {
      options_recorded: { payload: z.object({ options: z.array(ref).min(1).max(20) }).strict() },
      deadline_set: { payload: z.object({ deadlineDay: day, purpose: text }).strict(), after: ['options_recorded'] },
      choice_recorded: { payload: z.object({ option: ref }).strict(), after: ['options_recorded'], evidenceRequired: true },
      decided: decided(['options_recorded'], z.enum(['confirmed', 'varied', 'refused'])),
      closed: { payload: none, after: ['decided'], terminal: true },
    },
  },
  {
    key: 'staffing_recourse',
    requirement: 'UEQ-SVC-05',
    label: { en: 'Staffing or classification recourse', fr: 'Recours en dotation ou en classification' },
    openerRole: 'handler',
    subjectRequired: true,
    opening: z.object({ recourseKind: z.enum(['staffing', 'classification']), deadlineDay: day, summary: text }).strict(),
    acts: {
      referred: { payload: z.object({ forumRef: ref, referenceRef: ref }).strict(), evidenceRequired: true },
      decided: decided([], z.enum(['upheld', 'dismissed', 'withdrawn'])),
      closed: { payload: none, after: ['decided'], terminal: true },
    },
  },
  {
    key: 'access_request',
    requirement: 'UEQ-SVC-06',
    label: { en: 'Member-authorized access request', fr: 'Demande d’accès autorisée par le membre' },
    openerRole: 'handler',
    subjectRequired: true,
    opening: z.object({ institutionRef: ref, purpose: text }).strict(),
    acts: {
      authorization_recorded: { payload: z.object({ scope: text }).strict(), evidenceRequired: true },
      request_sent: { payload: z.object({ sentDay: day }).strict(), after: ['authorization_recorded'] },
      material_received: {
        payload: z.object({ receivedDay: day, retentionRule: z.enum(['until_matter_closed', 'fixed_period']), retainUntilDay: day.nullable() }).strict()
          .refine((v) => (v.retentionRule === 'fixed_period') === (v.retainUntilDay !== null), 'a fixed retention period names its last day'),
        after: ['request_sent'],
        evidenceRequired: true,
      },
      material_disposed: { payload: z.object({ disposedDay: day }).strict(), after: ['material_received'], evidenceRequired: true },
      closed: { payload: none, after: ['authorization_recorded'], terminal: true },
    },
  },
  {
    key: 'restricted_investigation',
    requirement: 'UEQ-SVC-07',
    label: { en: 'Restricted disciplinary investigation', fr: 'Enquête disciplinaire restreinte' },
    openerRole: 'handler',
    subjectRequired: true,
    opening: z.object({ summary: text, employerRef: ref }).strict(),
    acts: {
      material_received: {
        payload: z.object({ classification: z.enum(['unclassified', 'protected', 'classified']), description: text }).strict(),
        evidenceRequired: true,
        handlerOnly: true,
      },
      findings_recorded: { payload: z.object({ summary: text }).strict(), handlerOnly: true },
      decided: decided(['findings_recorded'], z.enum(['no_action', 'represented', 'referred'])),
      closed: { payload: none, after: ['decided'], terminal: true },
    },
  },
  {
    key: 'accommodation',
    requirement: 'UEQ-SVC-08',
    label: { en: 'Accommodation', fr: 'Mesures d’adaptation' },
    openerRole: 'handler',
    subjectRequired: true,
    opening: z.object({ needSummary: text, restrictedMedicalDetail: z.string().trim().max(4000).nullable() }).strict(),
    acts: {
      employer_response_recorded: { payload: z.object({ summary: text }).strict(), evidenceRequired: true },
      decided: decided([], z.enum(['accommodated', 'partially_accommodated', 'refused', 'withdrawn'])),
      closed: { payload: none, after: ['decided'], terminal: true },
    },
  },
  {
    key: 'human_rights_notice',
    requirement: 'UEQ-FED-07',
    label: { en: 'Statutory human-rights notice', fr: 'Avis légal relatif aux droits de la personne' },
    openerRole: 'handler',
    subjectRequired: false,
    opening: z.object({ recipientRef: ref, statuteRef: ref, relatedMatterRef: ref.nullable() }).strict(),
    acts: {
      notice_served: { payload: z.object({ servedDay: day, method: ref }).strict(), evidenceRequired: true },
      notice_filed: { payload: z.object({ filedDay: day, forumRef: ref }).strict(), after: ['notice_served'], evidenceRequired: true, terminal: true },
    },
  },
  {
    key: 'final_binding_decision',
    requirement: 'UEQ-FED-10',
    label: { en: 'Final binding decision', fr: 'Décision définitive et exécutoire' },
    openerRole: 'handler',
    subjectRequired: false,
    opening: z.object({ grievanceKind: z.enum(['individual', 'group', 'policy']), grievanceRef: ref, forumRef: ref }).strict(),
    acts: {
      decision_recorded: {
        payload: z.object({
          decisionDay: day,
          decisionMakerRef: ref,
          remedies: z.array(z.enum(['declaration', 'compensation', 'reinstatement', 'policy_change', 'other'])).min(1).max(5),
          summary: text,
        }).strict(),
        decision: true,
        evidenceRequired: true,
        terminal: true,
      },
    },
  },
  {
    key: 'parent_referral',
    requirement: 'UEQ-AFP-01',
    label: { en: 'Referral to the affiliated parent', fr: 'Renvoi à l’organisation affiliée' },
    openerRole: 'handler',
    subjectRequired: false,
    opening: z.object({ parentRef: ref, caseRef: ref, summary: text }).strict(),
    acts: {
      exhaustion_recorded: { payload: z.object({ internalStepsRef: ref, summary: text }).strict(), evidenceRequired: true },
      consultation_recorded: { payload: z.object({ summary: text }).strict(), after: ['exhaustion_recorded'] },
      release_consented: { payload: z.object({ releasedMaterialRef: ref }).strict(), after: ['consultation_recorded'], evidenceRequired: true },
      referred: decided(['release_consented'], z.enum(['referred', 'not_referred'])),
      receipt_recorded: { payload: z.object({ receivedDay: day }).strict(), after: ['referred'], evidenceRequired: true, terminal: true },
    },
  },
  {
    key: 'delegated_adjudication_exception',
    requirement: 'UEQ-AFP-02',
    label: { en: 'Delegated adjudication exception', fr: 'Exception d’arbitrage déléguée' },
    openerRole: 'handler',
    subjectRequired: false,
    opening: z.object({ parentRef: ref, caseRef: ref, scope: text }).strict(),
    acts: {
      exception_decided: decided([], z.enum(['approved', 'refused'])),
      grant_recorded: { payload: z.object({ externalGrantRef: ref, expiresDay: day }).strict(), after: ['exception_decided'], evidenceRequired: true },
      receipt_recorded: { payload: z.object({ receivedDay: day }).strict(), after: ['grant_recorded'], evidenceRequired: true, terminal: true },
    },
  },
]

const role = z.enum(['handler', 'body_member', 'subject', 'representative', 'observer'])

/** Acts every type shares. Roster changes are recorded acts; a note is never a decision. */
export const COMMON_ACTS: Readonly<Record<string, ActDefinition>> = {
  party_granted: { payload: z.object({ principalUserId: ref, role }).strict(), handlerOnly: true },
  party_revoked: { payload: z.object({ principalUserId: ref, role }).strict(), handlerOnly: true },
  note_recorded: { payload: z.object({ note: text }).strict() },
  reopened: { payload: z.object({ reason: text }).strict(), decision: true },
}

export const MATTER_TYPES: Readonly<Record<string, MatterTypeDefinition>> = Object.freeze(Object.fromEntries(TYPES.map((t) => [t.key, t])))
export const MATTER_TYPE_KEYS = TYPES.map((t) => t.key)

export function actDefinition(type: MatterTypeDefinition, act: string): ActDefinition | undefined {
  return Object.hasOwn(type.acts, act) ? type.acts[act] : Object.hasOwn(COMMON_ACTS, act) ? COMMON_ACTS[act] : undefined
}

/** Remedies a policy grievance may carry when the adopted policy does not name its own list (FED-10). */
export const DEFAULT_POLICY_GRIEVANCE_REMEDIES: readonly string[] = ['declaration', 'policy_change']
