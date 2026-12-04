'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { useOrganizationId } from '@/lib/hooks/use-organization'
import {useCanonicalActorScope} from '@/lib/hooks/use-canonical-actor-scope'
import { failureText } from '@/lib/client/api-envelope'
import { decideLifecycleTransition } from '@/lib/procedural-rules/lifecycle'
import {
  RULE_SOURCE_KINDS,
  CLOCK_KINDS,
  RECEIPT_MODES,
  type RuleLifecycleStatus,
} from '@/lib/procedural-rules/types'
import {
  SourceView,
  RuleView,
  CalendarView,
  procedureRequest,
  jsonBody,
  sourceFromForm,
  calendarFromForm,
  ruleFromForm,
  human,
  text,
  type RuleDisplay,
  type SourceDisplay,
  type CalendarDisplay,
  PROCEDURE_CASE_STATUSES,
  procedureLabel,
} from '@/lib/procedural-rules/client/model'
import { AgreementPicker } from './agreement-picker'
import {
  Action,
  Area,
  Check,
  Field,
  Form,
  Select,
  useProcedureOperation,
  useProcedureWords,
} from './controls'
const statuses = PROCEDURE_CASE_STATUSES
const TransitionResponse = z.object({ id: z.string().uuid(), from: z.string(), to: z.string() })
interface Props {
  organizationId: string
  userId: string
  canDraft: boolean
  canAdopt: boolean
}
export function RuleAdministrationConsole(props: Props) {
  const live = useOrganizationId(), scope = useCanonicalActorScope(props.organizationId)
  const t = useProcedureWords()
  if (live === props.organizationId && (!scope.actorId || scope.actorId !== props.userId)) return null
  return live !== props.organizationId ? (
    <p role="alert">
      {t(
        'The organization changed. Reload before continuing.',
        'L’organisation a changé. Rechargez avant de continuer.',
      )}
    </p>
  ) : (
    <Workspace
      key={`${scope.key}:${props.userId}:${props.canDraft}:${props.canAdopt}`}
      {...props}
    />
  )
}
function Workspace({ organizationId, userId, canDraft, canAdopt }: Props) {
  const t = useProcedureWords()
  const operation = useProcedureOperation()
  const [sources, setSources] = useState<SourceDisplay[]>([])
  const [rules, setRules] = useState<RuleDisplay[]>([])
  const [calendars, setCalendars] = useState<CalendarDisplay[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [revision, setRevision] = useState<RuleDisplay | undefined>()
  const [editor, setEditor] = useState(0)
  const load = useCallback(async (signal: AbortSignal) => {
    const results = await Promise.all([
      procedureRequest('/api/procedural-rules/sources', z.array(SourceView), signal),
      procedureRequest('/api/procedural-rules/rule-sets', z.array(RuleView), signal),
      procedureRequest('/api/procedural-rules/holiday-calendars', z.array(CalendarView), signal),
    ])
    if (signal.aborted) return results
    setSources(results[0])
    setRules(results[1])
    setCalendars(results[2])
    setLoaded(true)
    setLoadError(null)
    return results
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    void Promise.resolve()
      .then(() => {
        if (!controller.signal.aborted) return load(controller.signal)
      })
      .catch((problem) => {
        if (!controller.signal.aborted)
          setLoadError(
            failureText(
              problem,
              t(
                'The procedural administration record could not be read.',
                'Impossible de lire les procédures administratives.',
              ),
            ),
          )
      })
    return () => controller.abort()
  }, [load, t])
  function lifecycle(
    kind: 'rule-sets' | 'holiday-calendars',
    id: string,
    expectedFrom: string,
    form: FormData,
  ) {
    void operation.run(async (signal, accepted) => {
      const target = text(form, 'target')
      const result = await procedureRequest(
        `/api/procedural-rules/${kind}/${id}/lifecycle`,
        TransitionResponse,
        signal,
        jsonBody('POST', { target, reason: text(form, 'reason') }),
      )
      accepted()
      if (result.id !== id || result.from !== expectedFrom || result.to !== target)
        throw new Error('Lifecycle readback mismatch')
      const [, nextRules, nextCalendars] = await load(signal)
      if (
        !(kind === 'rule-sets' ? nextRules : nextCalendars).some(
          (row) => row.id === id && row.status === target,
        )
      )
        throw new Error('Lifecycle not read back')
    })
  }
  function actions(
    row: Pick<RuleDisplay, 'id' | 'status' | 'origin' | 'draftedBy' | 'reviewedBy'>,
    kind: 'rule-sets' | 'holiday-calendars',
  ) {
    const allowed = (
      ['reviewed', 'adopted', 'draft', 'superseded', 'retired'] as RuleLifecycleStatus[]
    ).filter(
      (target) =>
        (target === 'reviewed' || target === 'draft' ? canDraft : canAdopt) &&
        decideLifecycleTransition(row, target, { userId, kind: 'human' }).ok,
    )
    return allowed.length ? (
      <Form
        busy={operation.busy || operation.requiresReload}
        onSubmit={(data) => lifecycle(kind, row.id, row.status, data)}
      >
        <Select label={t('Lifecycle action', 'Action de cycle de vie')} name="target" required>
          {allowed.map((target) => (
            <option key={target} value={target}>
              {lifecycleLabel(target, t)}
            </option>
          ))}
        </Select>
        <Field
          label={t('Reason for this decision', 'Motif de la décision')}
          name="reason"
          required
          maxLength={1000}
        />
        <Action type="submit">{t('Record decision', 'Enregistrer la décision')}</Action>
      </Form>
    ) : (
      <p className="text-sm">
        {t(
          'No lifecycle action is available to your current account. Review and adoption require an authorized person other than the drafter.',
          'Aucune action n’est offerte à votre compte actuel. La révision et l’adoption exigent une personne autorisée autre que le rédacteur.',
        )}
      </p>
    )
  }
  return (
    <section
      aria-label={t('Procedural rule administration', 'Administration des règles de procédure')}
      className="my-8 space-y-6 rounded border p-4"
    >
      <h2 className="text-xl font-semibold">
        {t('Procedural rules and calendars', 'Règles de procédure et calendriers')}
      </h2>
      <p>
        {t(
          'Record the source and the rules it actually supports. Only adopted versions execute, after human review. No legal time limit or holiday is supplied automatically.',
          'Enregistrez la source et les règles qu’elle justifie. Seules les versions adoptées sont exécutées, après une révision humaine. Aucun délai légal ni jour férié n’est présumé.',
        )}
      </p>
      {operation.feedback}
      {loadError && <p role="alert">{loadError}</p>}
      <Action
        disabled={operation.busy}
        onClick={() => {
          void operation.reconcile(async (signal) => {
            await load(signal)
            setRevision(undefined)
            setEditor((value) => value + 1)
          })
        }}
      >
        {t('Reload procedural records', 'Recharger les procédures')}
      </Action>
      {!loaded ? (
        <p>{t('Loading procedural records…', 'Chargement des procédures…')}</p>
      ) : (
        <>
          <details>
            <summary className="cursor-pointer font-semibold">
              {t('Sources and editions', 'Sources et éditions')}
            </summary>
            <ul className="space-y-3 py-3">
              {sources.map((source) => (
                <li key={source.id}>
                  <strong>
                    {source.title} — {source.edition}
                  </strong>
                  <p>
                    {source.reference} · {source.language} · {source.effectiveFrom} —{' '}
                    {source.effectiveTo ?? t('Open ended', 'Sans échéance')}
                  </p>
                </li>
              ))}
            </ul>
            {canDraft && (
              <Form
                busy={operation.busy || operation.requiresReload}
                onSubmit={(data) => {
                  void operation.run(async (signal, accepted) => {
                    const result = await procedureRequest(
                      '/api/procedural-rules/sources',
                      SourceView,
                      signal,
                      jsonBody('POST', sourceFromForm(data)),
                    )
                    accepted()
                    const [next] = await load(signal)
                    if (!next.some((s) => s.id === result.id))
                      throw new Error('Source not read back')
                  })
                }}
              >
                <h3 className="font-semibold">
                  {t('Record a source edition', 'Enregistrer une édition source')}
                </h3>
                <Select label={t('Source type', 'Type de source')} name="kind" required>
                  {RULE_SOURCE_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {procedureLabel(kind, t)}
                    </option>
                  ))}
                </Select>
                <Field
                  label={t('Source title', 'Titre de la source')}
                  name="title"
                  required
                  maxLength={200}
                />
                <Field
                  label={t('Edition or revision', 'Édition ou révision')}
                  name="edition"
                  required
                  maxLength={120}
                />
                <Select
                  label={t('Source language', 'Langue de la source')}
                  name="language"
                  required
                >
                  <option value="en">{t('English', 'Anglais')}</option>
                  <option value="fr">Français</option>
                </Select>
                <Field
                  label={t(
                    'Findable document or clause citation',
                    'Référence au document ou à la clause',
                  )}
                  name="reference"
                  required
                  maxLength={500}
                />
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field
                    label={t('Source effective from', 'Source en vigueur à compter du')}
                    name="effectiveFrom"
                    type="date"
                    required
                  />
                  <Field
                    label={t(
                      'Source effective until, exclusive (optional)',
                      'Source en vigueur jusqu’au, exclusif (facultatif)',
                    )}
                    name="effectiveTo"
                    type="date"
                  />
                </div>
                <Select
                  label={t('Replaces source (optional)', 'Remplace la source (facultatif)')}
                  name="supersedesSourceId"
                >
                  {sources.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title} — {s.edition}
                    </option>
                  ))}
                </Select>
                <Action type="submit">
                  {t('Save source edition', 'Enregistrer l’édition source')}
                </Action>
              </Form>
            )}
          </details>
          <details>
            <summary className="cursor-pointer font-semibold">
              {t('Holiday calendar versions', 'Versions des calendriers de jours fériés')}
            </summary>
            <div className="space-y-4 py-3">
              {calendars.map((c) => (
                <article key={c.id} className="space-y-2 rounded border p-3">
                  <h3>
                    {human(c.calendarKey)} · {t('Version', 'Version')} {c.version} ·{' '}
                    {lifecycleLabel(c.status, t)}
                  </h3>
                  <p>
                    {c.calendarKey} · {c.sourceReference} · {c.coverageFrom} — {c.coverageTo}
                  </p>
                  <p>
                    {t('Origin', 'Origine')}: {procedureLabel(c.origin, t)} ·{' '}
                    {t('Drafted by', 'Rédigé par')}: {c.draftedBy} ·{' '}
                    {t('Reviewed by', 'Révisé par')}:{' '}
                    {c.reviewedBy ?? t('Not recorded', 'Non consigné')} ·{' '}
                    {t('Adopted by', 'Adopté par')}:{' '}
                    {c.adoptedBy ?? t('Not recorded', 'Non consigné')}
                  </p>
                  <p>
                    {c.days.join(', ') ||
                      t(
                        'No holidays listed for this explicit coverage period.',
                        'Aucun jour férié inscrit pour cette période explicite.',
                      )}
                  </p>
                  {actions(c, 'holiday-calendars')}
                </article>
              ))}
            </div>
            {canDraft && (
              <Form
                busy={operation.busy || operation.requiresReload}
                onSubmit={(data) => {
                  void operation.run(async (signal, accepted) => {
                    const result = await procedureRequest(
                      '/api/procedural-rules/holiday-calendars',
                      CalendarView,
                      signal,
                      jsonBody('POST', calendarFromForm(data)),
                    )
                    accepted()
                    const [, , next] = await load(signal)
                    if (!next.some((c) => c.id === result.id))
                      throw new Error('Calendar not read back')
                  })
                }}
              >
                <h3>
                  {t(
                    'Draft the next calendar version',
                    'Rédiger la prochaine version du calendrier',
                  )}
                </h3>
                <Field
                  label={t(
                    'Calendar reference (reuse exactly for its next version)',
                    'Référence du calendrier (réutilisez-la exactement pour la prochaine version)',
                  )}
                  name="calendarName"

                  required
                />
                <Field
                  label={t('Calendar source reference', 'Référence source du calendrier')}
                  name="sourceReference"
                  required
                  maxLength={500}
                />
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field
                    label={t('Coverage from', 'Période couverte du')}
                    name="coverageFrom"
                    type="date"
                    required
                  />
                  <Field
                    label={t('Coverage through, inclusive', 'Période couverte jusqu’au, inclusif')}
                    name="coverageTo"
                    type="date"
                    required
                  />
                </div>
                <Area
                  label={t(
                    'Exact holiday dates, one per line (YYYY-MM-DD)',
                    'Dates exactes des jours fériés, une par ligne (AAAA-MM-JJ)',
                  )}
                  name="days"
                />
                <Action type="submit">
                  {t('Save calendar draft', 'Enregistrer le calendrier provisoire')}
                </Action>
              </Form>
            )}
          </details>
          <details open>
            <summary className="cursor-pointer font-semibold">
              {t('Rule versions and decisions', 'Versions des règles et décisions')}
            </summary>
            <div className="space-y-4 py-3">
              {rules.length === 0 && (
                <p>{t('No recorded rule versions.', 'Aucune version de règle enregistrée.')}</p>
              )}
              {rules.map((rule) => (
                <article key={rule.id} className="space-y-3 rounded border p-3">
                  <h3 className="font-semibold">
                    {human(rule.key)} · {t('Version', 'Version')} {rule.version} ·{' '}
                    {lifecycleLabel(rule.status, t)}
                  </h3>
                  <RuleSummary rule={rule} />
                  {actions(rule, 'rule-sets')}
                  {canDraft && (
                    <Action
                      disabled={operation.busy || operation.requiresReload}
                      onClick={() => {
                        setRevision(rule)
                        setEditor((v) => v + 1)
                      }}
                    >
                      {t(
                        'Use this version as a revised draft',
                        'Utiliser cette version pour une révision',
                      )}
                    </Action>
                  )}
                </article>
              ))}
            </div>
          </details>
          {canDraft && (
            <details open>
              <summary className="cursor-pointer font-semibold">
                {t('Draft procedural rules', 'Rédiger des règles de procédure')}
              </summary>
              <RuleBuilder
                key={editor}
                organizationId={organizationId}
                sources={sources}
                calendars={calendars}
                initial={revision}
                busy={operation.busy || operation.requiresReload}
                submit={(data) => {
                  void operation.run(async (signal, accepted) => {
                    const result = await procedureRequest(
                      '/api/procedural-rules/rule-sets',
                      RuleView,
                      signal,
                      jsonBody('POST', data),
                    )
                    accepted()
                    const [, next] = await load(signal)
                    if (!next.some((rule) => rule.id === result.id && rule.status === 'draft'))
                      throw new Error('Draft not read back')
                  })
                }}
              />
            </details>
          )}
        </>
      )}
    </section>
  )
}
function lifecycleLabel(value: string, t: (en: string, fr: string) => string) {
  const labels: Record<string, [string, string]> = {
    draft: ['Draft', 'Brouillon'],
    reviewed: ['Reviewed', 'Révisé'],
    adopted: ['Adopted', 'Adopté'],
    superseded: ['Superseded', 'Remplacé'],
    retired: ['Retired', 'Retiré'],
  }
  return labels[value] ? t(...labels[value]) : value
}
export function RuleSummary({ rule }: { rule: RuleDisplay }) {
  const t = useProcedureWords()
  return (
    <div className="space-y-2 text-sm">
      <p>
        {t('Origin', 'Origine')}: {procedureLabel(rule.origin, t)} · {t('Drafted by', 'Rédigé par')}
        : {rule.draftedBy} · {t('Reviewed by', 'Révisé par')}:{' '}
        {rule.reviewedBy ?? t('Not recorded', 'Non consigné')} · {t('Adopted by', 'Adopté par')}:{' '}
        {rule.adoptedBy ?? t('Not recorded', 'Non consigné')}
      </p>
      <p>
        {rule.source.title} — {rule.source.edition} · {rule.source.reference}
      </p>
      <p>
        {rule.applicability.regime} / {rule.applicability.procedureRoute} · {rule.effectiveFrom} —{' '}
        {rule.effectiveTo ?? t('Open ended', 'Sans échéance')}
      </p>
      <dl>
        {(['employerIds', 'bargainingGroups', 'classifications'] as const).map((key, i) => (
          <div key={key}>
            <dt className="inline font-medium">
              {
                [
                  t('Employers', 'Employeurs'),
                  t('Bargaining groups', 'Unités de négociation'),
                  t('Classifications', 'Classifications'),
                ][i]
              }
              :{' '}
            </dt>
            <dd className="inline">
              {rule.applicability[key] === '*'
                ? t('All, explicitly included', 'Tous, explicitement inclus')
                : (rule.applicability[key] as string[]).join(', ')}
            </dd>
          </div>
        ))}
      </dl>
      <ol className="list-inside list-decimal">
        {rule.stages.map((stage) => (
          <li key={stage.key}>
            {stage.label}
            {stage.isFinal ? t(' (final)', ' (final)') : ''}
            {stage.waivable ? t(' (waivable by agreement)', ' (renonciation par accord)') : ''}
          </li>
        ))}
      </ol>
      <ul className="space-y-2">
        {rule.clocks.map((clock) => (
          <li key={clock.key}>
            {procedureLabel(clock.kind, t)}: {clock.days} {procedureLabel(clock.calendar.mode, t)} ·{' '}
            {t('Trigger', 'Déclencheur')}: {human(clock.triggerEvent)} /{' '}
            {procedureLabel(clock.receiptMode, t)} · {clock.sourceClause}
            <p>
              {t('Excluded weekdays', 'Jours de semaine exclus')}:{' '}
              {clock.calendar.weekendDays.join(', ') || t('None', 'Aucun')} ·{' '}
              {t('Holiday calendar', 'Calendrier des jours fériés')}:{' '}
              {clock.holidayCalendarKey ?? t('Not applicable', 'Sans objet')} ·{' '}
              {t('End-day adjustment', 'Report de l’échéance')}:{' '}
              {procedureLabel(clock.calendar.rollForward, t)}
            </p>
            <p>
              {t('Pause permitted', 'Suspension permise')}:{' '}
              {clock.pausable ? t('Yes', 'Oui') : t('No', 'Non')} ·{' '}
              {t('Extension permitted', 'Prorogation permise')}:{' '}
              {clock.extension.permitted ? t('Yes', 'Oui') : t('No', 'Non')}
              {clock.extension.permitted && (
                <>
                  {' · '}
                  {t('Mutual agreement required', 'Accord mutuel requis')}:{' '}
                  {clock.extension.mutualAgreementRequired ? t('Yes', 'Oui') : t('No', 'Non')}
                  {' · '}
                  {t(
                    'Parent participation required',
                    'Participation de l’organisme parent requise',
                  )}
                  : {clock.extension.parentParticipationRequired ? t('Yes', 'Oui') : t('No', 'Non')}
                  {' · '}
                  {t('Maximum extension days', 'Nombre maximal de jours de prorogation')}:{' '}
                  {clock.extension.maxTotalCalendarDays ??
                    t('No recorded maximum', 'Aucun maximum consigné')}
                </>
              )}
            </p>
          </li>
        ))}
      </ul>
      <p>
        {t(
          'Different employer decision-maker at each level',
          'Décideur patronal distinct à chaque niveau',
        )}
        :{' '}
        {rule.distinctDecisionMakerPerLevel
          ? t('Required', 'Requis')
          : t('Not required by this rule', 'Non requis par cette règle')}
      </p>
      {rule.transitions.length > 0 && (
        <ul>
          {rule.transitions.map((move, index) => (
            <li key={index}>
              {rule.stages.find((s) => s.key === move.from)?.label} →{' '}
              {rule.stages.find((s) => s.key === move.to)?.label} ·{' '}
              {move.kind === 'escalate'
                ? t('Ordinary escalation', 'Renvoi ordinaire')
                : move.kind === 'waive_intermediate'
                  ? t('Waiver by agreement', 'Renonciation par accord')
                  : t('Direct route', 'Voie directe')}
              {move.qualifyingCategory ? `: ${move.qualifyingCategory}` : ''}
            </li>
          ))}
        </ul>
      )}
      {rule.agreementEdition && (
        <p>
          {t('Recorded agreement version', 'Version enregistrée de la convention')}:{' '}
          {rule.agreementEdition.version}
        </p>
      )}
      {rule.requiredDeterminations.length > 0 && (
        <p>
          {t('Required human determinations', 'Décisions humaines requises')}:{' '}
          {rule.requiredDeterminations.map(human).join(', ')}
        </p>
      )}
      {rule.workflow?.policyApprovalOffices && (
        <p>
          {t('Policy filing approval offices', 'Fonctions d’approbation du grief de principe')}:{' '}
          {rule.workflow.policyApprovalOffices
            .map((office) => procedureLabel(office, t))
            .join(', ')}
        </p>
      )}
      {rule.workflow && (
        <ul>
          {Array.from(
            new Set([
              ...Object.keys(rule.workflow.statusStages),
              ...Object.keys(rule.workflow.statusClocks),
            ]),
          ).map((status) => (
            <li key={status}>
              {procedureLabel(status, t)} →{' '}
              {rule.stages.find((s) => s.key === rule.workflow?.statusStages[status])?.label ??
                t('Whole case', 'Dossier entier')}
              ; {t('clocks', 'délais')}:{' '}
              {rule.workflow?.statusClocks[status]?.join(', ') || t('None', 'Aucun')}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function RuleBuilder({
  organizationId,
  sources,
  calendars,
  initial,
  busy,
  submit,
}: {
  organizationId: string
  sources: SourceDisplay[]
  calendars: CalendarDisplay[]
  initial?: RuleDisplay
  busy: boolean
  submit: (data: ReturnType<typeof ruleFromForm>) => void
}) {
  const t = useProcedureWords()
  const [stageRows, setStages] = useState(initial?.stages.map((_, i) => i + 1) ?? [1])
  const [clockRows, setClocks] = useState(initial?.clocks.map((_, i) => i + 1) ?? [1])
  const [transitionRows, setTransitions] = useState(initial?.transitions.map((_, i) => i + 1) ?? [])
  const initialStatuses = initial?.workflow
    ? Array.from(
        new Set([
          ...Object.keys(initial.workflow.statusStages),
          ...Object.keys(initial.workflow.statusClocks),
        ]),
      )
    : []
  const [statusRows, setStatuses] = useState(initialStatuses.map((_, i) => i + 1))
  const sequence = useRef(101)
  const [formError, setFormError] = useState<string | null>(null)
  function add(update: (fn: (rows: number[]) => number[]) => void) {
    const id = sequence.current++
    update((rows) => [...rows, id])
  }
  const stageChoice = (label: string, name: string, value?: string, required = true) => (
    <Select label={label} name={name} defaultValue={value} required={required}>
      {stageRows.map((id, i) => (
        <option key={id} value={id}>
          {initial?.stages[id - 1]?.label ?? t(`Stage ${i + 1}`, `Étape ${i + 1}`)}
        </option>
      ))}
    </Select>
  )
  const stageIndex = (key: string | null | undefined) => {
    const index = initial?.stages.findIndex((s) => s.key === key)
    return index === undefined || index < 0 ? '' : String(index + 1)
  }
  const scopeFields = (name: string, label: string, value?: string[] | '*') => (
    <div className="space-y-2">
      <Area name={name} label={label} value={Array.isArray(value) ? value.join('\n') : ''} />
      <Check
        name={`${name}.all`}
        label={t(
          'Explicitly include every value in this category',
          'Inclure explicitement toutes les valeurs de cette catégorie',
        )}
        checked={value === '*'}
      />
    </div>
  )
  return (
    <Form
      busy={busy}
      onSubmit={(form) => {
        try {
          setFormError(null)
          submit(ruleFromForm(form, stageRows, clockRows, transitionRows, statusRows))
        } catch {
          setFormError(
            t(
              'Check stage and clock definitions, unique workflow statuses, required fields, dates and explicit applicability scopes. Nothing was submitted.',
              'Vérifiez les étapes, les délais, l’unicité des statuts, les champs requis, les dates et les portées explicites. Rien n’a été soumis.',
            ),
          )
        }
      }}
    >
      <p>
        {t(
          'Every count and condition must come from the cited source. A new version is always a draft.',
          'Chaque nombre et condition doit provenir de la source citée. Une nouvelle version est toujours un brouillon.',
        )}
      </p>
      {formError && <p role="alert">{formError}</p>}
      <Field
        label={t(
          'Rule reference (reuse exactly for its next version)',
          'Référence de la règle (réutilisez-la exactement pour la prochaine version)',
        )}
        name="ruleName"

        required
        value={initial?.key ?? ''}
      />
      <Select
        label={t('Source edition', 'Édition source')}
        name="sourceId"
        defaultValue={initial?.source.id}
        required
      >
        {sources.map((s) => (
          <option key={s.id} value={s.id}>
            {s.title} — {s.edition}
          </option>
        ))}
      </Select>
      <AgreementPicker organizationId={organizationId} initial={initial?.agreementEdition} />
      <Field
        label={t('Applicable regime', 'Régime applicable')}
        name="regime"
        required
        value={initial?.applicability.regime}
      />
      <Field
        label={t('Procedure route', 'Voie de procédure')}
        name="procedureRoute"
        required
        value={initial?.applicability.procedureRoute}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label={t('Rule effective from', 'Règle en vigueur à compter du')}
          name="effectiveFrom"
          type="date"
          required
          value={initial?.effectiveFrom}
        />
        <Field
          label={t(
            'Rule effective until, exclusive (optional)',
            'Règle en vigueur jusqu’au, exclusif (facultatif)',
          )}
          name="effectiveTo"
          type="date"
          value={initial?.effectiveTo ?? ''}
        />
      </div>
      {scopeFields(
        'employers',
        t(
          'Applicable employer references, one per line',
          'Références des employeurs applicables, une par ligne',
        ),
        initial?.applicability.employerIds,
      )}
      {scopeFields(
        'groups',
        t(
          'Applicable bargaining groups, one per line',
          'Unités de négociation applicables, une par ligne',
        ),
        initial?.applicability.bargainingGroups,
      )}
      {scopeFields(
        'classifications',
        t('Applicable classifications, one per line', 'Classifications applicables, une par ligne'),
        initial?.applicability.classifications,
      )}
      <Area
        label={t(
          'Required human determinations, one per line',
          'Décisions humaines requises, une par ligne',
        )}
        name="determinations"
        value={initial?.requiredDeterminations.join('\n')}
      />
      <Check
        label={t(
          'Require a different employer decision-maker at every level',
          'Exiger un décideur patronal distinct à chaque niveau',
        )}
        name="distinct"
        checked={initial?.distinctDecisionMakerPerLevel}
      />
      <fieldset className="space-y-1">
        <legend className="text-sm">
          {t(
            'Pauses this procedure admits (none ticked: any recorded pause, reviewed by a person)',
            'Suspensions admises par cette procédure (aucune cochée : toute suspension consignée, examinée par une personne)',
          )}
        </legend>
        {(['joint_mediation', 'abeyance', 'other'] as const).map((kind) => (
          <Check
            key={kind}
            label={kind === 'joint_mediation' ? t('Joint mediation request', 'Demande conjointe de médiation') : kind === 'abeyance' ? t('Abeyance granted by an empowered office', 'Mise en suspens accordée par une fonction habilitée') : t('Other recorded pause', 'Autre suspension consignée')}
            name="pauseKinds"
            value={kind}
            checked={initial?.pauseGovernance?.kinds.includes(kind)}
          />
        ))}
      </fieldset>
      <Field
        label={t('Mandate power that grants an abeyance', 'Pouvoir du mandat qui accorde une mise en suspens')}
        name="abeyancePower"
        maxLength={120}
        value={initial?.pauseGovernance?.abeyanceAuthority?.power ?? ''}
      />
      <Field
        label={t('Source instrument of that power', 'Instrument source de ce pouvoir')}
        name="abeyanceSource"
        maxLength={500}
        value={initial?.pauseGovernance?.abeyanceAuthority?.sourceInstrument ?? ''}
      />
      <h3 className="font-semibold">
        {t('Ordered procedure stages', 'Étapes ordonnées de la procédure')}
      </h3>
      {stageRows.map((id, i) => (
        <div className="space-y-2 rounded border p-3" key={id}>
          <input
            type="hidden"
            name={`stage.${id}.key`}
            value={initial?.stages[id - 1]?.key ?? `stage_${id}`}
          />
          <Field
            label={t(`Stage ${i + 1} name`, `Nom de l’étape ${i + 1}`)}
            name={`stage.${id}.label`}
            required
            value={initial?.stages[id - 1]?.label}
          />
          <Check
            label={t(
              'This stage may be waived by recorded agreement',
              'Cette étape peut faire l’objet d’une renonciation par accord consigné',
            )}
            name={`stage.${id}.waivable`}
            checked={initial?.stages[id - 1]?.waivable}
          />
          <label className="flex gap-2 text-sm">
            <input
              type="radio"
              name="finalStage"
              value={id}
              required
              defaultChecked={initial?.stages[id - 1]?.isFinal}
            />
            {t('This is the final stage', 'Il s’agit de l’étape finale')}
          </label>
          <Action
            disabled={stageRows.length === 1}
            onClick={() => setStages((rows) => rows.filter((row) => row !== id))}
          >
            {t('Remove stage', 'Retirer l’étape')}
          </Action>
        </div>
      ))}
      <Action disabled={stageRows.length >= 20} onClick={() => add(setStages)}>
        {t('Add stage', 'Ajouter une étape')}
      </Action>
      <h3 className="font-semibold">
        {t('Source-backed deadline clocks', 'Délais justifiés par la source')}
      </h3>
      {clockRows.map((id, i) => {
        const clock = initial?.clocks[id - 1]
        const p = `clock.${id}.`
        return (
          <div key={id} className="space-y-3 rounded border p-3">
            <h4>
              {t('Clock', 'Délai')} {i + 1}
            </h4>
            <input type="hidden" name={`clock.${id}.key`} value={clock?.key ?? `clock_${id}`} />
            <Select
              label={t('Clock purpose', 'Objet du délai')}
              name={p + 'kind'}
              defaultValue={clock?.kind}
              required
            >
              {CLOCK_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {procedureLabel(kind, t)}
                </option>
              ))}
            </Select>
            {stageChoice(
              t(
                'Stage (optional for a whole-case deadline)',
                'Étape (facultative pour un délai global)',
              ),
              p + 'stage',
              stageIndex(clock?.stageKey),
              false,
            )}
            <Field
              label={t('Trigger event name', 'Nom de l’événement déclencheur')}
              name={p + 'event'}
              required
              value={clock?.triggerEvent ?? ''}
            />
            <Select
              label={t(
                'Which event instant starts counting?',
                'Quel moment de l’événement déclenche le calcul ?',
              )}
              name={p + 'receipt'}
              defaultValue={clock?.receiptMode}
              required
            >
              {RECEIPT_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {procedureLabel(mode, t)}
                </option>
              ))}
            </Select>
            <Field
              label={t(
                'Deemed receipt: days after postmark (only if applicable)',
                'Réception présumée : jours après le cachet postal (si applicable)',
              )}
              name={p + 'deemedDays'}
              type="number"
              min={0}
              max={365}
              value={clock?.deemedReceiptDays}
            />
            <Field
              label={t('Number of counted days', 'Nombre de jours comptés')}
              name={p + 'days'}
              type="number"
              min={0}
              max={3650}
              required
              value={clock?.days}
            />
            <Select
              label={t('Counting policy', 'Règle de calcul')}
              name={p + 'count'}
              defaultValue={clock?.calendar.mode}
              required
            >
              <option value="calendar_days">{t('Calendar days', 'Jours civils')}</option>
              <option value="business_days">{t('Working days', 'Jours ouvrables')}</option>
            </Select>
            <fieldset className="space-y-2">
              <legend>
                {t(
                  'Non-working weekdays (explicitly choose any exclusions)',
                  'Jours de semaine non ouvrables (choisissez explicitement les exclusions)',
                )}
              </legend>
              {[
                'Sunday|Dimanche',
                'Monday|Lundi',
                'Tuesday|Mardi',
                'Wednesday|Mercredi',
                'Thursday|Jeudi',
                'Friday|Vendredi',
                'Saturday|Samedi',
              ].map((name, day) => (
                <Check
                  key={day}
                  name={p + 'weekends'}
                  value={day}
                  label={t(name.split('|')[0], name.split('|')[1])}
                  checked={clock?.calendar.weekendDays.includes(day)}
                />
              ))}
            </fieldset>
            <Select
              label={t(
                'Exclude holidays using this calendar (blank means not applicable)',
                'Exclure les jours fériés de ce calendrier (vide : sans objet)',
              )}
              name={p + 'holidayCalendarKey'}
              defaultValue={clock?.holidayCalendarKey ?? ''}
            >
              {Array.from(new Set(calendars.map((c) => c.calendarKey))).map((key) => (
                <option key={key} value={key}>
                  {human(key)}
                </option>
              ))}
            </Select>
            <Select
              label={t('If the due day is non-working', 'Si l’échéance est un jour non ouvrable')}
              name={p + 'roll'}
              defaultValue={clock?.calendar.rollForward}
              required
            >
              <option value="none">
                {t('Keep the counted due day', 'Garder la date calculée')}
              </option>
              <option value="next_working_day">
                {t('Move to the next working day', 'Reporter au prochain jour ouvrable')}
              </option>
            </Select>
            <Check
              label={t(
                'A recorded pause may stop this clock',
                'Une suspension consignée peut arrêter ce délai',
              )}
              name={p + 'pausable'}
              checked={clock?.pausable}
            />
            <Check
              label={t('Extensions are permitted', 'Les prorogations sont permises')}
              name={p + 'extension'}
              checked={clock?.extension.permitted}
            />
            <Check
              label={t(
                'Extension requires both union and employer agreement',
                'La prorogation exige l’accord du syndicat et de l’employeur',
              )}
              name={p + 'mutual'}
              checked={clock?.extension.mutualAgreementRequired}
            />
            <Check
              label={t(
                'Extension also requires parent-body participation',
                'La prorogation exige aussi la participation de l’organisme parent',
              )}
              name={p + 'parent'}
              checked={clock?.extension.parentParticipationRequired}
            />
            <Field
              label={t(
                'Maximum total extension in calendar days (blank: no recorded maximum)',
                'Prorogation maximale totale en jours civils (vide : aucun maximum consigné)',
              )}
              name={p + 'max'}
              type="number"
              min={0}
              max={3650}
              value={clock?.extension.maxTotalCalendarDays ?? ''}
            />
            <Field
              label={t(
                'Mandate power of the empowered extension decision-maker (blank: extensions by agreement only)',
                'Pouvoir du mandat du décideur habilité des prorogations (vide : prorogations par accord seulement)',
              )}
              name={p + 'decisionPower'}
              maxLength={120}
              value={clock?.extension.decisionAuthority?.power ?? ''}
            />
            <Field
              label={t('Source instrument of that power', 'Instrument source de ce pouvoir')}
              name={p + 'decisionSource'}
              maxLength={500}
              value={clock?.extension.decisionAuthority?.sourceInstrument ?? ''}
            />
            <Check
              label={t('The instrument permits a grant after expiry', 'L’instrument permet un octroi après l’échéance')}
              name={p + 'lateGrant'}
              checked={clock?.extension.lateGrantPermitted}
            />
            <Check
              label={t('An application made before expiry preserves a later decision', 'Une demande présentée avant l’échéance préserve une décision ultérieure')}
              name={p + 'timelyApplication'}
              checked={clock?.extension.timelyApplicationPreserves}
            />
            <Field
              label={t('Exact source clause for this clock', 'Clause source exacte de ce délai')}
              name={p + 'clause'}
              required
              maxLength={300}
              value={clock?.sourceClause}
            />
            <Action
              disabled={clockRows.length === 1}
              onClick={() => setClocks((rows) => rows.filter((row) => row !== id))}
            >
              {t('Remove clock', 'Retirer le délai')}
            </Action>
          </div>
        )
      })}
      <Action disabled={clockRows.length >= 100} onClick={() => add(setClocks)}>
        {t('Add clock', 'Ajouter un délai')}
      </Action>
      <h3 className="font-semibold">
        {t('Permitted stage movements', 'Passages autorisés entre étapes')}
      </h3>
      {transitionRows.map((id) => {
        const transition = initial?.transitions[id - 1]
        return (
          <div className="space-y-2 rounded border p-3" key={id}>
            {stageChoice(
              t('From stage', 'Étape de départ'),
              `transition.${id}.from`,
              stageIndex(transition?.from),
            )}
            {stageChoice(
              t('To stage', 'Étape d’arrivée'),
              `transition.${id}.to`,
              stageIndex(transition?.to),
            )}
            <Select
              name={`transition.${id}.kind`}
              label={t('Movement authority', 'Autorité du passage')}
              required
              defaultValue={transition?.kind}
            >
              <option value="escalate">{t('Ordinary escalation', 'Renvoi ordinaire')}</option>
              <option value="waive_intermediate">
                {t(
                  'Waive intermediate stages by agreement',
                  'Renonciation aux étapes intermédiaires par accord',
                )}
              </option>
              <option value="direct_route">
                {t(
                  'Direct route for a qualifying category',
                  'Voie directe pour une catégorie admissible',
                )}
              </option>
            </Select>
            <Field
              label={t(
                'Qualifying category (required for a direct route)',
                'Catégorie admissible (requise pour une voie directe)',
              )}
              name={`transition.${id}.category`}
              value={transition?.qualifyingCategory ?? ''}
            />
            <Action onClick={() => setTransitions((rows) => rows.filter((row) => row !== id))}>
              {t('Remove movement', 'Retirer le passage')}
            </Action>
          </div>
        )
      })}
      <Action disabled={transitionRows.length >= 100} onClick={() => add(setTransitions)}>
        {t('Add permitted movement', 'Ajouter un passage autorisé')}
      </Action>
      <h3 className="font-semibold">
        {t('Operational case status mapping', 'Correspondance avec les statuts du dossier')}
      </h3>
      <p>
        {t(
          'Map every operational status that this procedure governs. A case status does not itself prove receipt or start a clock.',
          'Associez chaque statut opérationnel régi par cette procédure. Un statut ne prouve pas la réception et ne déclenche pas à lui seul un délai.',
        )}
      </p>
      {statusRows.map((id) => {
        const status = initial?.workflow ? initialStatuses[id - 1] : undefined
        return (
          <div className="space-y-2 rounded border p-3" key={id}>
            <Select
              label={t('Case status', 'Statut du dossier')}
              name={`status.${id}.name`}
              required
              defaultValue={status}
            >
              {statuses.map((value) => (
                <option key={value} value={value}>
                  {procedureLabel(value, t)}
                </option>
              ))}
            </Select>
            {stageChoice(
              t('Stage for this status (optional)', 'Étape de ce statut (facultative)'),
              `status.${id}.stage`,
              stageIndex(status ? initial?.workflow?.statusStages[status] : null),
              false,
            )}
            <fieldset>
              <legend>{t('Recalculate these clocks', 'Recalculer ces délais')}</legend>
              {clockRows.map((clockId, i) => (
                <Check
                  key={clockId}
                  name={`status.${id}.clocks`}
                  value={initial?.clocks[clockId - 1]?.key ?? `clock_${clockId}`}
                  label={`${t('Clock', 'Délai')} ${i + 1}`}
                  checked={
                    status
                      ? initial?.workflow?.statusClocks[status]?.includes(
                          initial.clocks[clockId - 1]?.key,
                        )
                      : false
                  }
                />
              ))}
            </fieldset>
            <Action onClick={() => setStatuses((rows) => rows.filter((row) => row !== id))}>
              {t('Remove status mapping', 'Retirer la correspondance')}
            </Action>
          </div>
        )
      })}
      <Action disabled={statusRows.length >= statuses.length} onClick={() => add(setStatuses)}>
        {t('Add operational status', 'Ajouter un statut opérationnel')}
      </Action>
      <Area
        label={t(
          'Policy filing approval offices: exact references, one per line (optional; at least two distinct offices)',
          'Fonctions d’approbation du grief de principe : références exactes, une par ligne (facultatif ; au moins deux fonctions distinctes)',
        )}
        name="offices"
        value={initial?.workflow?.policyApprovalOffices?.join('\n') ?? ''}
      />
      <fieldset className="space-y-3 rounded border p-3">
        <legend>{t('Documentary abandonment and review', 'Abandon documenté et révision')}</legend>
        <Check name="disposition.enabled" checked={!!initial?.workflow?.disposition} label={t('This source defines abandonment and beyond-control review', 'Cette source définit l’abandon et la révision des circonstances indépendantes de la volonté')} />
        <Field name="disposition.abandonmentClause" value={initial?.workflow?.disposition?.abandonmentClause} label={t('Abandonment clause', 'Disposition sur l’abandon')} />
        <Field name="disposition.beyondControlClause" value={initial?.workflow?.disposition?.beyondControlClause} label={t('Beyond-control clause', 'Disposition sur les circonstances indépendantes de la volonté')} />
        <Area name="disposition.clocks" value={initial?.workflow?.disposition?.escalationClockKeys.join('\n')} label={t('Applicable escalation clock keys, one per line', 'Clés des délais de progression applicables, une par ligne')} />
        <Select name="disposition.independence" defaultValue={initial?.workflow?.disposition ? (initial.workflow.disposition.reviewIndependent ? 'independent' : 'same_author_permitted') : ''} label={t('Source requirement for reviewer independence', 'Exigence de la source concernant l’indépendance du réviseur')}>
          <option value="independent">{t('Source requires an independent reviewer', 'La source exige un réviseur indépendant')}</option>
          <option value="same_author_permitted">{t('Source permits review by the original author', 'La source permet la révision par l’auteur original')}</option>
        </Select>
        <Field name="disposition.review.power" value={initial?.workflow?.disposition?.reviewAuthority.power} label={t('Explicit review mandate power', 'Pouvoir explicite du mandat de révision')} />
        <Field name="disposition.review.instrument" value={initial?.workflow?.disposition?.reviewAuthority.sourceInstrument} label={t('Institutional instrument authorizing that review power', 'Instrument institutionnel autorisant ce pouvoir de révision')} />
      </fieldset>
      <fieldset className="space-y-3 rounded border p-3">
        <legend>{t('Adjudicability and required institutional decisions', 'Admissibilité à l’arbitrage et décisions institutionnelles requises')}</legend>
        <Check name="adjudication.enabled" checked={!!initial?.workflow?.adjudication} label={t('This source defines an adjudication route', 'Cette source définit une voie d’arbitrage')} />
        <Field name="adjudication.clause" value={initial?.workflow?.adjudication?.sourceClause} label={t('Applicable adjudication clause', 'Disposition applicable à l’arbitrage')} />
        <Area name="adjudication.categories" value={initial?.workflow?.adjudication?.eligibleCategories.join('\n')} label={t('Explicit eligible matter categories, one per line', 'Catégories de dossiers admissibles explicites, une par ligne')} />
        <Field name="adjudication.clock" value={initial?.workflow?.adjudication?.referralClockKey} label={t('Adopted referral clock key', 'Clé du délai de renvoi adopté')} />
        <Field name="adjudication.determination.power" value={initial?.workflow?.adjudication?.determinationAuthority.power} label={t('Adjudicability determination mandate power', 'Pouvoir du mandat de détermination de l’admissibilité')} />
        <Field name="adjudication.determination.instrument" value={initial?.workflow?.adjudication?.determinationAuthority.sourceInstrument} label={t('Determination authority instrument', 'Instrument autorisant la détermination')} />
        {(['parent', 'representation'] as const).map(purpose => {
          const requirement = purpose === 'parent' ? initial?.workflow?.adjudication?.parentApproval : initial?.workflow?.adjudication?.representationAuthority
          const prefix = `adjudication.${purpose}`
          return <fieldset key={purpose} className="space-y-2 rounded border p-2">
            <legend>{purpose === 'parent' ? t('Affiliated-parent approval', 'Approbation de l’organisme parent affilié') : t('Adjudication representation', 'Représentation à l’arbitrage')}</legend>
            <Select name={`${prefix}.requirement`} defaultValue={initial?.workflow?.adjudication ? (requirement ? 'required' : 'not_required') : ''} label={t('Explicit source requirement', 'Exigence explicite de la source')}>
              <option value="">{t('Review the source and choose', 'Examinez la source et choisissez')}</option>
              <option value="required">{t('Required by the source', 'Exigée par la source')}</option>
              <option value="not_required">{t('Not required by the source', 'Non exigée par la source')}</option>
            </Select>
            {purpose === 'parent' && <Select name={`${prefix}.mode`} defaultValue={initial?.workflow?.adjudication?.parentApproval?.recordingMode ?? ''} label={t('Approved parent-decision recording model', 'Modèle approuvé de consignation de la décision parentale')}>
              <option value="approved_delegated_signatory">{t('Named accepted delegate records documentary parent approval as themselves', 'Un délégué nommé et accepté consigne lui-même l’approbation parentale documentée')}</option>
            </Select>}
            {purpose === 'parent' && <Field name={`${prefix}.party`} value={initial?.workflow?.adjudication?.parentApproval?.partyRef} label={t('Affiliated-parent party reference', 'Référence de l’organisme parent affilié')} />}
            <Field name={`${prefix}.power`} value={requirement?.power} label={t('Required accepted mandate power', 'Pouvoir du mandat accepté requis')} />
            <Field name={`${prefix}.instrument`} value={requirement?.sourceInstrument} label={t('Adopted institutional authority instrument', 'Instrument d’autorité institutionnelle adopté')} />
          </fieldset>
        })}
        <p>{t('Saving a rule grants no authority. The institution must separately adopt the applicable source and issue accepted case-specific mandates. Missing authority prevents referral.', 'L’enregistrement d’une règle n’accorde aucune autorité. L’institution doit adopter séparément la source applicable et délivrer les mandats acceptés propres au dossier. L’absence d’autorité empêche le renvoi.')}</p>
      </fieldset>
      <Action type="submit">{t('Save rule draft', 'Enregistrer le brouillon de règle')}</Action>
    </Form>
  )
}
