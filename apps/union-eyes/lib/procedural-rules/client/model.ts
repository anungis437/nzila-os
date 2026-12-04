/** Browser contracts and form translation. Form controls describe source-backed decisions; no raw definition JSON. */
import { z } from 'zod'
import { envelopeData, readApiError } from '@/lib/client/api-envelope'
import {
  RuleSourceInputSchema,
  RuleDefinitionSchema,
  RuleSetDraftInputSchema,
  ApplicabilitySchema,
  HolidayCalendarDraftInputSchema,
  ProcedureBindingInputSchema,
  FACT_PAYLOAD_SCHEMAS,
  type FactKind,
} from '../definition-schema'
import { RULE_LIFECYCLE_STATUSES, RULE_ORIGINS } from '../types'

export const SourceView = RuleSourceInputSchema.safeExtend({ id: z.string().uuid() })
export const RuleView = RuleDefinitionSchema.safeExtend({
  id: z.string().uuid(),
  key: z.string(),
  version: z.number().int().positive(),
  status: z.enum(RULE_LIFECYCLE_STATUSES),
  source: SourceView,
  applicability: ApplicabilitySchema,
  effectiveFrom: z.string(),
  effectiveTo: z.string().nullable(),
  origin: z.enum(RULE_ORIGINS),
  contentDigest: z.string().regex(/^[a-f0-9]{64}$/),
  draftedBy: z.string(),
  reviewedBy: z.string().nullable(),
  adoptedBy: z.string().nullable(),
  agreementEdition: z
    .object({
      agreementId: z.string().uuid(),
      version: z.number(),
      documentHash: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .passthrough()
    .optional(),
})
export const CalendarView = z.object({
  id: z.string().uuid(),
  calendarKey: z.string(),
  version: z.number(),
  status: z.enum(RULE_LIFECYCLE_STATUSES),
  sourceReference: z.string(),
  coverageFrom: z.string(),
  coverageTo: z.string(),
  days: z.array(z.string()),
  origin: z.enum(RULE_ORIGINS),
  contentDigest: z.string().regex(/^[a-f0-9]{64}$/),
  draftedBy: z.string(),
  reviewedBy: z.string().nullable(),
  adoptedBy: z.string().nullable(),
})
export type RuleDisplay = z.infer<typeof RuleView>
export type CalendarDisplay = z.infer<typeof CalendarView>
export type SourceDisplay = z.infer<typeof SourceView>
export const AgreementChoices = z
  .object({
    cbas: z.array(
      z.object({
        id: z.string().uuid(),
        title: z.string(),
        cbaNumber: z.string(),
        version: z.number(),
      }),
    ),
    total: z.number().int().nonnegative(),
  })
  .passthrough()
export class ProcedureRequestError extends Error {
  constructor(
    message: string,
    public readonly requiresReload: boolean,
    public readonly status?: number,
  ) {
    super(message)
    this.name = 'ProcedureRequestError'
  }
}
/** A write whose response is missing/malformed may already be committed. Reconcile by reading before another write. */
export async function procedureRequest<S extends z.ZodType>(
  url: string,
  schema: S,
  signal: AbortSignal,
  init: RequestInit = {},
): Promise<z.output<S>> {
  signal.throwIfAborted()
  const writing = !!init.method && !['GET', 'HEAD'].includes(init.method.toUpperCase())
  let response: Response
  try {
    response = await fetch(url, { cache: 'no-store', credentials: 'same-origin', ...init, signal })
  } catch (problem) {
    if (writing)
      throw new ProcedureRequestError(
        'The write response was not received. Reload the records before repeating the change.',
        true,
      )
    throw problem
  }
  signal.throwIfAborted()
  if (!response.ok)
    throw new ProcedureRequestError(
      await readApiError(response, `HTTP ${response.status}`),
      writing && ([401, 403, 409].includes(response.status) || response.status >= 500),
      response.status,
    )
  try {
    const body=await response.json()
    signal.throwIfAborted()
    return schema.parse(envelopeData(body).data)
  } catch (problem) {
    if (writing)
      throw new ProcedureRequestError(
        'The write response could not be verified. Reload the records before repeating the change.',
        true,
      )
    throw problem
  }
}
export const jsonBody = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})
export const text = (form: FormData, name: string) => String(form.get(name) ?? '').trim()
export const optional = (form: FormData, name: string) => text(form, name) || null
export const checked = (form: FormData, name: string) => form.has(name)
export const lines = (value: string) =>
  value
    .split(/[,\n]/)
    .map((v) => v.trim())
    .filter(Boolean)
export const human = (key: string) => key.replaceAll('_', ' ')
const scope = (form: FormData, key: string) =>
  checked(form, `${key}.all`) ? ('*' as const) : lines(text(form, key))
export function sourceFromForm(form: FormData) {
  return RuleSourceInputSchema.parse({
    kind: text(form, 'kind'),
    title: text(form, 'title'),
    edition: text(form, 'edition'),
    language: text(form, 'language'),
    reference: text(form, 'reference'),
    effectiveFrom: text(form, 'effectiveFrom'),
    effectiveTo: optional(form, 'effectiveTo'),
    supersedesSourceId: optional(form, 'supersedesSourceId'),
  })
}
export function calendarFromForm(form: FormData) {
  return HolidayCalendarDraftInputSchema.parse({
    calendarKey: text(form, 'calendarName'),
    origin: 'human_authored',
    sourceReference: text(form, 'sourceReference'),
    coverageFrom: text(form, 'coverageFrom'),
    coverageTo: text(form, 'coverageTo'),
    days: lines(text(form, 'days')),
  })
}
export function ruleFromForm(
  form: FormData,
  stageRows: number[],
  clockRows: number[],
  transitionRows: number[],
  statusRows: number[],
) {
  const stageKey = (id: string) =>
    id === '' ? null : text(form, `stage.${id}.key`) || `stage_${id}`
  const stages = stageRows.map((id, i) => ({
    key: stageKey(String(id))!,
    level: i + 1,
    label: text(form, `stage.${id}.label`),
    waivable: checked(form, `stage.${id}.waivable`),
    isFinal: text(form, 'finalStage') === String(id),
  }))
  const clocks = clockRows.map((id) => {
    const p = `clock.${id}.`
    const holidays = optional(form, p + 'holidayCalendarKey')
    return {
      key: text(form, `clock.${id}.key`) || `clock_${id}`,
      kind: text(form, p + 'kind'),
      stageKey: stageKey(text(form, p + 'stage')),
      triggerEvent: text(form, p + 'event'),
      receiptMode: text(form, p + 'receipt'),
      ...(text(form, p + 'deemedDays')
        ? { deemedReceiptDays: Number(text(form, p + 'deemedDays')) }
        : {}),
      days: text(form, p + 'days') === '' ? Number.NaN : Number(text(form, p + 'days')),
      calendar: {
        mode: text(form, p + 'count'),
        weekendDays: form.getAll(p + 'weekends').map(Number),
        holidays: holidays ? 'excluded' : 'not_applicable',
        rollForward: text(form, p + 'roll'),
      },
      holidayCalendarKey: holidays,
      pausable: checked(form, p + 'pausable'),
      extension: {
        permitted: checked(form, p + 'extension'),
        mutualAgreementRequired: checked(form, p + 'mutual'),
        parentParticipationRequired: checked(form, p + 'parent'),
        maxTotalCalendarDays: text(form, p + 'max') ? Number(text(form, p + 'max')) : null,
        ...(text(form, p + 'decisionPower')
          ? {
              decisionAuthority: { power: text(form, p + 'decisionPower'), sourceInstrument: text(form, p + 'decisionSource') },
              lateGrantPermitted: checked(form, p + 'lateGrant'),
              timelyApplicationPreserves: checked(form, p + 'timelyApplication'),
            }
          : {}),
      },
      sourceClause: text(form, p + 'clause'),
    }
  })
  const transitions = transitionRows.map((id) => ({
    from: stageKey(text(form, `transition.${id}.from`)),
    to: stageKey(text(form, `transition.${id}.to`)),
    kind: text(form, `transition.${id}.kind`),
    ...(text(form, `transition.${id}.category`)
      ? { qualifyingCategory: text(form, `transition.${id}.category`) }
      : {}),
  }))
  const statusStages: Record<string, string> = {}
  const statusClocks: Record<string, string[]> = {}
  for (const id of statusRows) {
    const status = text(form, `status.${id}.name`)
    const stage = stageKey(text(form, `status.${id}.stage`))
    if (Object.hasOwn(statusClocks, status))
      throw new Error(
        'Each case status may appear only once / Chaque statut ne peut apparaître qu’une fois',
      )
    if (stage) statusStages[status] = stage
    statusClocks[status] = form.getAll(`status.${id}.clocks`).map(String)
  }
  const authority = (prefix: string) => ({ power: text(form, `${prefix}.power`), sourceInstrument: text(form, `${prefix}.instrument`) })
  const independence = text(form, 'disposition.independence')
  if (checked(form, 'disposition.enabled') && !['independent', 'same_author_permitted'].includes(independence))
    throw new Error('Explicitly record the source requirement for reviewer independence.')
  const configured = checked(form, 'disposition.enabled') || checked(form, 'adjudication.enabled')
  if (configured && !statusRows.length) throw new Error('A reviewed operational workflow mapping is required for case decisions.')
  const requirement = (prefix: string) => {
    const value = text(form, `${prefix}.requirement`)
    if (value === 'required') return authority(prefix)
    if (value === 'not_required') return null
    throw new Error('Explicitly determine whether each institutional decision is required by the source.')
  }
  const agreementId = optional(form, 'agreementId')
  return RuleSetDraftInputSchema.parse({
    ruleKey: text(form, 'ruleName'),
    sourceId: text(form, 'sourceId'),
    origin: 'human_authored',
    applicability: {
      regime: text(form, 'regime'),
      procedureRoute: text(form, 'procedureRoute'),
      employerIds: scope(form, 'employers'),
      bargainingGroups: scope(form, 'groups'),
      classifications: scope(form, 'classifications'),
    },
    effectiveFrom: text(form, 'effectiveFrom'),
    effectiveTo: optional(form, 'effectiveTo'),
    definition: {
      stages,
      clocks,
      transitions,
      requiredDeterminations: lines(text(form, 'determinations')),
      distinctDecisionMakerPerLevel: checked(form, 'distinct'),
      ...(form.getAll('pauseKinds').length
        ? {
            pauseGovernance: {
              kinds: form.getAll('pauseKinds').map(String),
              abeyanceAuthority: text(form, 'abeyancePower')
                ? { power: text(form, 'abeyancePower'), sourceInstrument: text(form, 'abeyanceSource') }
                : null,
            },
          }
        : {}),
      ...(agreementId
        ? {
            agreementEdition: {
              agreementId,
              version: Number(text(form, 'agreementVersion')),
              documentHash: text(form, 'agreementHash'),
            },
          }
        : {}),
      ...(statusRows.length
        ? {
            workflow: {
              statusStages,
              statusClocks,
              ...(checked(form, 'disposition.enabled') ? { disposition: {
                abandonmentClause: text(form, 'disposition.abandonmentClause'), beyondControlClause: text(form, 'disposition.beyondControlClause'),
                escalationClockKeys: lines(text(form, 'disposition.clocks')), reviewAuthority: authority('disposition.review'), reviewIndependent: independence === 'independent',
              } } : {}),
              ...(checked(form, 'adjudication.enabled') ? { adjudication: {
                sourceClause: text(form, 'adjudication.clause'), eligibleCategories: lines(text(form, 'adjudication.categories')),
                referralClockKey: text(form, 'adjudication.clock'), determinationAuthority: authority('adjudication.determination'),
                parentApproval: (() => { const value = requirement('adjudication.parent'); return value ? { ...value, partyRef: text(form, 'adjudication.parent.party'), recordingMode: text(form, 'adjudication.parent.mode') } : null })(),
                representationAuthority: requirement('adjudication.representation'),
              } } : {}),
              ...(lines(text(form, 'offices')).length
                ? { policyApprovalOffices: lines(text(form, 'offices')) }
                : {}),
            },
          }
        : {}),
    },
  })
}

export async function agreementChoices(organizationId: string, page: number, signal: AbortSignal) {
  const response = await fetch(
    `/api/cbas?organizationId=${encodeURIComponent(organizationId)}&page=${page}&limit=50`,
    { signal, cache: 'no-store' },
  )
  if (!response.ok) throw new Error(await readApiError(response, `HTTP ${response.status}`))
  return AgreementChoices.parse(await response.json())
}

/** Both actual primary-claim and formal grievance workflow vocabularies. Server validation remains authoritative. */
export const PROCEDURE_CASE_STATUSES = [
  'submitted',
  'under_review',
  'assigned',
  'investigation',
  'pending_documentation',
  'resolved',
  'rejected',
  'draft',
  'new',
  'filed',
  'acknowledged',
  'investigating',
  'response_due',
  'response_received',
  'escalated',
  'mediation',
  'arbitration',
  'settled',
  'withdrawn',
  'denied',
  'closed',
  'converted',
  'closed_no_case',
] as const
export function procedureLabel(value: string, t: (en: string, fr: string) => string) {
  const labels: Record<string, [string, string]> = {
    submitted: ['Submitted', 'Soumis'],
    under_review: ['Under review', 'En révision'],
    assigned: ['Assigned', 'Attribué'],
    investigation: ['Investigation', 'Enquête'],
    pending_documentation: ['Awaiting documents', 'Documents attendus'],
    resolved: ['Resolved', 'Résolu'],
    rejected: ['Rejected', 'Rejeté'],
    draft: ['Draft', 'Brouillon'],
    new: ['New', 'Nouveau'],
    filed: ['Filed', 'Déposé'],
    acknowledged: ['Acknowledged', 'Accusé de réception'],
    investigating: ['Investigating', 'En cours d’enquête'],
    response_due: ['Response due', 'Réponse attendue'],
    response_received: ['Response received', 'Réponse reçue'],
    escalated: ['Escalated', 'Transmis au palier suivant'],
    mediation: ['Mediation', 'Médiation'],
    arbitration: ['Arbitration', 'Arbitrage'],
    settled: ['Settled', 'Réglé'],
    withdrawn: ['Withdrawn', 'Retiré'],
    denied: ['Denied', 'Refusé'],
    closed: ['Closed', 'Fermé'],
    converted: ['Converted', 'Converti'],
    closed_no_case: ['Closed without case', 'Fermé sans dossier'],
    collective_agreement: ['Collective agreement', 'Convention collective'],
    legislation: ['Legislation', 'Législation'],
    statute: ['Statute', 'Loi'],
    regulation: ['Regulation', 'Règlement'],
    side_letter: ['Side letter', 'Lettre accessoire'],
    letter_of_understanding: ['Letter of understanding', 'Lettre d’entente'],
    policy: ['Policy', 'Politique'],
    other: ['Other', 'Autre'],
    filing_limit: ['Filing limit', 'Délai de dépôt'],
    employer_reply: ['Employer reply', 'Réponse de l’employeur'],
    member_escalation: ['Member escalation', 'Recours du membre'],
    non_response_escalation: ['Escalation after no response', 'Recours en l’absence de réponse'],
    referral_limit: ['Referral limit', 'Délai de renvoi'],
    occurrence: ['Occurrence', 'Survenance'],
    postmark: ['Postmark', 'Cachet postal'],
    delivery: ['Delivery', 'Livraison'],
    receipt: ['Receipt', 'Réception'],
    deemed_receipt: ['Deemed receipt', 'Réception présumée'],
    calendar_days: ['Calendar days', 'Jours civils'],
    business_days: ['Working days', 'Jours ouvrables'],
    next_working_day: ['Next working day', 'Prochain jour ouvrable'],
    none: ['None', 'Aucun'],
    president: ['President', 'Présidence'],
    vice_president: ['Vice-president', 'Vice-présidence'],
    secretary_treasurer: ['Secretary-treasurer', 'Secrétariat-trésorerie'],
    national_officer: ['National officer', 'Dirigeant national'],
    SYSTEM_CALCULATED: ['System calculated', 'Calculé par le système'],
    HUMAN_CONFIRMED: ['Human confirmed', 'Confirmé par une personne'],
    OVERRIDDEN: ['Human override', 'Dérogation humaine'],
    LEGACY_RECORDED: ['Legacy recorded', 'Consigné dans l’ancien système'],
    SUPERSEDED: ['Superseded', 'Remplacé'],
    pending: ['Pending', 'En attente'],
    extended: ['Extended', 'Prorogé'],
    missed: ['Missed', 'Dépassé'],
    completed: ['Completed', 'Terminé'],
    met: ['Met', 'Respecté'],
    waived: ['Waived', 'Levée'],
    cancelled: ['Cancelled', 'Annulé'],
    open: ['Open', 'Ouvert'],
    human_authored: ['Human authored', 'Rédaction humaine'],
    ai_assisted_extraction: ['AI-assisted extraction', 'Extraction assistée par IA'],
    imported: ['Imported', 'Importé'],
  }
  return labels[value] ? t(...labels[value]) : human(value)
}

// Case-work views are distinct from the global rule-administration library. The server projects current case permissions.
export const CaseProcedureView = z.object({
  binding: z
    .object({
      id: z.string().uuid(),
      agreement_id: z.string().uuid().nullable(),
      regime: z.string().nullable(),
      procedure_route: z.string().nullable(),
      employer_ref: z.string().nullable(),
      bargaining_group: z.string().nullable(),
      classification: z.string().nullable(),
      matter_category: z.string().nullable(),
      reference_day: z.string().nullable(),
      determinations: z.record(z.string(), z.boolean()),
    })
    .nullable(),
  facts: z.array(
    z.object({
      id: z.string().uuid(),
      fact_kind: z.enum(['trigger', 'pause', 'extension', 'level_hearing', 'level_waiver']),
      payload: z.record(z.string(), z.unknown()),
      recorded_by: z.string(),
      recorded_at: z.string(),
      voided_at: z.string().nullable(),
      voided_by: z.string().nullable(),
      void_reason: z.string().nullable(),
    }),
  ),
  exceptions: z.array(
    z.object({
      id: z.string().uuid(),
      clock_key: z.string(),
      codes: z.array(z.string()),
      evidence_digest: z.string().nullable(),
      status: z.string(),
      raised_at: z.string(),
      resolved_by: z.string().nullable(),
      resolved_at: z.string().nullable(),
      resolution: z.string().nullable(),
    }),
  ),
  deadlines: z.array(
    z.object({
      id: z.string().uuid(),
      deadline_type: z.string(),
      due_date: z.string(),
      calculated_due_date: z.string().nullable(),
      confirmation_status: z.string(),
      status: z.string(),
      evidence_digest: z.string().nullable(),
    }),
  ),
  permissions: z.object({
    canManage: z.boolean(),
    primaryArchived: z.boolean(),
    canReadRuleLibrary: z.boolean(),
  }),
})
export type CaseProcedureDisplay = z.infer<typeof CaseProcedureView>
export type CaseProcedureKind = 'claim' | 'grievance'
export function procedureCaseUrl(kind: CaseProcedureKind, id: string) {
  z.enum(['claim', 'grievance']).parse(kind)
  z.string().uuid().parse(id)
  return `/api/${kind === 'claim' ? 'cases' : 'grievances'}/${encodeURIComponent(id)}/procedure`
}
export const BindingAnswer = z.object({
  bindingId: z.string().uuid(),
  supersededBindingId: z.string().uuid().nullable(),
})
export const FactAnswer = z.object({
  factId: z.string().uuid(),
  decisionMakerCheck: z.enum(['passed', 'not_required', 'unavailable']),
  unavailableReason: z.string().optional(),
})
export const VoidAnswer = z.object({ factId: z.string().uuid(), voided: z.literal(true) })
export const ResolveAnswer = z.object({
  exceptionId: z.string().uuid(),
  status: z.literal('resolved'),
})
const CalculationEvidenceView = z.object({
  evidenceDigest: z.string(),
  inputs: z.object({ timeZone: z.string() }),
})
export const CalculationAnswer = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('computed'),
    deadlineId: z.string().uuid(),
    dueDay: z.string(),
    dueAt: z.string(),
    written: z.enum(['created', 'recalculated', 'unchanged']),
    evidence: CalculationEvidenceView,
  }),
  z.object({
    status: z.literal('exception'),
    exceptionId: z.string().uuid(),
    exceptions: z.array(z.object({ code: z.string(), message: z.string() })),
    evidence: CalculationEvidenceView,
  }),
])
export type CalculationDisplay = z.infer<typeof CalculationAnswer>

/** No browser-local zone or daylight offset is guessed. Each entered wall time requires its recorded UTC offset. */
function factInstant(form: FormData, name: string) {
  const value = text(form, name),
    offset = text(form, name + 'Offset')
  if (!value && !offset) return null
  if (
    !value ||
    !/^([+-](0[0-9]|1[0-4]):[0-5][0-9]|Z)$/.test(offset) ||
    /^[+-]14:(?!00)/.test(offset)
  )
    throw new Error(
      'Enter a date/time and its recorded UTC offset / Entrez la date et l’heure avec leur décalage UTC consigné',
    )
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value))
    throw new Error('Invalid recorded instant / Moment consigné invalide')
  return value + (value.length === 16 ? ':00' : '') + offset
}
function determinationEntries(form: FormData, keys: string[]) {
  const values: Record<string, boolean> = Object.fromEntries(
    keys
      .filter((key) => text(form, 'determination.' + key) !== '')
      .map((key) => [key, text(form, 'determination.' + key) === 'true']),
  )
  for (const [name, value] of [
    ['confirmedDeterminations', true],
    ['unconfirmedDeterminations', false],
  ] as const)
    for (const key of lines(text(form, name))) {
      if (Object.hasOwn(values, key) && values[key] !== value)
        throw new Error(
          'Resolve contradictory determinations / Résolvez les décisions contradictoires',
        )
      values[key] = value
    }
  return values
}
export function procedureBindingFromForm(form: FormData, determinations: string[]) {
  return ProcedureBindingInputSchema.parse({
    agreementId: optional(form, 'agreementId'),
    regime: optional(form, 'regime'),
    procedureRoute: optional(form, 'procedureRoute'),
    employerRef: optional(form, 'employerRef'),
    bargainingGroup: optional(form, 'bargainingGroup'),
    classification: optional(form, 'classification'),
    matterCategory: optional(form, 'matterCategory'),
    referenceDay: optional(form, 'referenceDay'),
    determinations: determinationEntries(form, determinations),
  })
}
export function procedureFactFromForm(kind: FactKind, form: FormData) {
  let payload: unknown
  if (kind === 'trigger')
    payload = {
      event: text(form, 'event'),
      occurredAt: factInstant(form, 'occurredAt'),
      sentAt: factInstant(form, 'sentAt'),
      deliveredAt: factInstant(form, 'deliveredAt'),
      receivedAt: factInstant(form, 'receivedAt'),
      evidenceRef: optional(form, 'evidenceRef'),
    }
  else if (kind === 'pause') {
    const pauseKind = optional(form, 'pauseKind')
    payload = {
      startDay: text(form, 'startDay'),
      endDay: optional(form, 'endDay'),
      reason: text(form, 'reason'),
      authority: text(form, 'authority'),
      ...(pauseKind ? { kind: pauseKind } : {}),
      ...(pauseKind === 'joint_mediation'
        ? { unionPartyRef: optional(form, 'pauseUnionPartyRef'), employerPartyRef: optional(form, 'pauseEmployerPartyRef') }
        : {}),
      ...(pauseKind === 'abeyance' ? { mandateId: optional(form, 'pauseMandateId') } : {}),
    }
  }
  else if (kind === 'extension') {
    const mode = text(form, 'extensionMode')
    if (!['newDueDay', 'additionalDays'].includes(mode))
      throw new Error(
        'Choose one recorded extension form / Choisissez une seule forme de prorogation consignée',
      )
    payload = {
      agreedOnDay: text(form, 'agreedOnDay'),
      unionPartyRef: optional(form, 'unionPartyRef'),
      employerPartyRef: optional(form, 'employerPartyRef'),
      parentPartyRef: optional(form, 'parentPartyRef'),
      form: text(form, 'form'),
      clockKey: text(form, 'clockKey'),
      ...(optional(form, 'applicationDay') ? { applicationDay: optional(form, 'applicationDay') } : {}),
      ...(optional(form, 'decisionKind')
        ? {
            decision: {
              kind: optional(form, 'decisionKind'),
              decidedOnDay: text(form, 'decidedOnDay'),
              permittedLate: checked(form, 'permittedLate'),
              mandateId: optional(form, 'decisionMandateId'),
            },
          }
        : {}),
      ...(mode === 'newDueDay'
        ? { newDueDay: text(form, 'newDueDay') }
        : {
            additionalDays: text(form, 'additionalDays')
              ? Number(text(form, 'additionalDays'))
              : Number.NaN,
          }),
    }
  } else if (kind === 'level_hearing')
    payload = {
      stageKey: text(form, 'stageKey'),
      employerDecisionMakerRef: text(form, 'employerDecisionMakerRef'),
      heardOnDay: optional(form, 'heardOnDay'),
    }
  else
    payload = {
      fromStageKey: text(form, 'fromStageKey'),
      toStageKey: text(form, 'toStageKey'),
      unionPartyRef: text(form, 'unionPartyRef'),
      employerPartyRef: text(form, 'employerPartyRef'),
      agreedOnDay: text(form, 'agreedOnDay'),
    }
  return { kind, payload: FACT_PAYLOAD_SCHEMAS[kind].parse(payload) }
}
