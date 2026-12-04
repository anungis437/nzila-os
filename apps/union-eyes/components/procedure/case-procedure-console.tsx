'use client'
import { useCallback, useEffect, useState } from 'react'
import { z } from 'zod'
import { useOrganizationId } from '@/lib/hooks/use-organization'
import {useCanonicalActorScope} from '@/lib/hooks/use-canonical-actor-scope'
import { failureText } from '@/lib/client/api-envelope'
import { FACT_KINDS, type FactKind } from '@/lib/procedural-rules/definition-schema'
import {
  CaseProcedureView,
  ProcedureRequestError,
  RuleView,
  BindingAnswer,
  FactAnswer,
  VoidAnswer,
  ResolveAnswer,
  CalculationAnswer,
  procedureCaseUrl,
  procedureRequest,
  jsonBody,
  procedureBindingFromForm,
  procedureFactFromForm,
  text,
  human,
  procedureLabel,
  type CaseProcedureKind,
  type CaseProcedureDisplay,
  type RuleDisplay,
  type CalculationDisplay,
} from '@/lib/procedural-rules/client/model'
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

type Props = {
  caseId: string
  caseKind: CaseProcedureKind
  organizationId: string
  initialAccessProbe?: boolean
}
/** Parent namespaces are explicit. A primary phase never silently turns into its formal mirror. */
export function CaseProcedureConsole(props: Props) {
  const t = useProcedureWords(),
    org = useOrganizationId(), scope = useCanonicalActorScope(props.organizationId)
  if (org !== props.organizationId)
    return (
      <p role="alert">
        {t(
          'The organization changed. Reload the case before continuing.',
          'L’organisation a changé. Rechargez le dossier avant de continuer.',
        )}
      </p>
    )
  if (!scope.actorId) return null
  if (!z.string().uuid().safeParse(props.caseId).success)
    return (
      <p role="alert">
        {t('The case reference is not valid.', 'La référence du dossier est invalide.')}
      </p>
    )
  return props.initialAccessProbe ? (
    <InternalAccessProbe
      key={`${scope.key}:${props.caseKind}:${props.caseId}`}
      {...props}
    />
  ) : (
    <Workspace key={`${scope.key}:${props.caseKind}:${props.caseId}`} {...props} />
  )
}
/** A denied initial primary-detail probe renders no private panel; later read failures stay visible in Workspace. */
function InternalAccessProbe(props: Props) {
  const t = useProcedureWords(),
    [record, setRecord] = useState<CaseProcedureDisplay | null>(null),
    [unavailable, setUnavailable] = useState(false),
    [error, setError] = useState(false),
    [retry, setRetry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void procedureRequest(
      procedureCaseUrl(props.caseKind, props.caseId),
      CaseProcedureView,
      controller.signal,
    )
      .then((value) => {
        if (!controller.signal.aborted) {
          setRecord(value)
          setError(false)
        }
      })
      .catch((problem) => {
        if (!controller.signal.aborted) {
          if (problem instanceof ProcedureRequestError && [403, 404].includes(problem.status ?? 0))
            setUnavailable(true)
          else setError(true)
        }
      })
    return () => controller.abort()
  }, [props.caseKind, props.caseId, retry])
  if (unavailable) return null
  if (record) return <Workspace {...props} initialRecord={record} />
  return error ? (
    <div role="alert">
      <p>
        {t(
          'The procedural access check could not be completed.',
          'La vérification de l’accès à la procédure n’a pas pu être terminée.',
        )}
      </p>
      <Action
        onClick={() => {
          setError(false)
          setRetry((v) => v + 1)
        }}
      >
        {t('Retry procedural access check', 'Réessayer la vérification de l’accès à la procédure')}
      </Action>
    </div>
  ) : null
}
function Workspace({
  caseId,
  caseKind,
  initialRecord,
}: Props & { initialRecord?: CaseProcedureDisplay }) {
  const t = useProcedureWords(),
    operation = useProcedureOperation(),
    base = procedureCaseUrl(caseKind, caseId)
  const [record, setRecord] = useState<CaseProcedureDisplay | null>(initialRecord ?? null),
    [error, setError] = useState<string | null>(null)
  const [rules, setRules] = useState<RuleDisplay[] | null>(null),
    [libraryError, setLibraryError] = useState<string | null>(null)
  const [ruleId, setRuleId] = useState(''),
    [editor, setEditor] = useState(0),
    [calculation, setCalculation] = useState<CalculationDisplay | null>(null),
    [factCheck, setFactCheck] = useState<z.infer<typeof FactAnswer> | null>(null)
  const load = useCallback(
    async (signal: AbortSignal, knownRecord?: CaseProcedureDisplay) => {
      let next: CaseProcedureDisplay
      try {
        next = knownRecord ?? (await procedureRequest(base, CaseProcedureView, signal))
      } catch (problem) {
        if (!signal.aborted) {
          setRecord(null)
          setRules(null)
          setError(
            t(
              'The private procedure record could not be read. Access errors and unavailable records are not empty results.',
              'Le dossier privé de procédure n’a pas pu être lu. Une erreur d’accès ou une indisponibilité ne constitue pas un résultat vide.',
            ),
          )
        }
        throw problem
      }
      let library: RuleDisplay[] | null = null,
        libraryProblem: string | null = null
      if (next.permissions.canManage && next.permissions.canReadRuleLibrary) {
        try {
          library = await procedureRequest(
            '/api/procedural-rules/rule-sets',
            z.array(RuleView),
            signal,
          )
        } catch (problem) {
          if (!signal.aborted)
            libraryProblem = failureText(
              problem,
              t(
                'The rule library could not be read.',
                'Le répertoire de règles n’a pas pu être lu.',
              ),
            )
        }
      }
      if (!signal.aborted) {
        setRecord(next)
        setRules(library)
        setLibraryError(libraryProblem)
        setError(null)
      }
      return next
    },
    [base, t],
  )
  useEffect(() => {
    const controller = new AbortController()
    void Promise.resolve()
      .then(() => {
        if (!controller.signal.aborted) return load(controller.signal, initialRecord)
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(t('The private procedure record could not be read.', 'Le dossier privé de procédure n’a pas pu être lu.'))
      })
    return () => controller.abort()
  }, [load, initialRecord])
  const locked =
    operation.busy ||
    operation.requiresReload ||
    !record?.permissions.canManage ||
    record.permissions.primaryArchived
  const adopted = rules?.filter((rule) => rule.status === 'adopted') ?? null
  const selected = adopted?.find((rule) => rule.id === ruleId)
  function saveBinding(form: FormData, determinations: string[]) {
    void operation.run(async (signal, accepted) => {
      const body = procedureBindingFromForm(form, determinations)
      const saved = await procedureRequest(base, BindingAnswer, signal, jsonBody('PUT', body))
      accepted()
      const next = await load(signal)
      if (next.binding?.id !== saved.bindingId) throw new Error('Binding was not read back')
      setEditor((v) => v + 1)
    })
  }
  function saveFact(kind: FactKind, form: FormData) {
    void operation.run(async (signal, accepted) => {
      const saved = await procedureRequest(
        base + '/facts',
        FactAnswer,
        signal,
        jsonBody('POST', procedureFactFromForm(kind, form)),
      )
      accepted()
      const next = await load(signal)
      if (!next.facts.some((row) => row.id === saved.factId && row.voided_at === null))
        throw new Error('Fact was not read back')
      setFactCheck(saved)
      setEditor((v) => v + 1)
    })
  }
  function voidFact(id: string, form: FormData) {
    void operation.run(async (signal, accepted) => {
      const reason = z.string().min(5).max(1000).parse(text(form, 'reason'))
      const saved = await procedureRequest(
        `${base}/facts/${id}/void`,
        VoidAnswer,
        signal,
        jsonBody('POST', { reason }),
      )
      accepted()
      const next = await load(signal)
      if (saved.factId !== id || !next.facts.some((row) => row.id === id && row.voided_at !== null))
        throw new Error('Voided fact was not read back')
      setEditor((v) => v + 1)
    })
  }
  function calculate(form: FormData) {
    void operation.run(async (signal, accepted) => {
      const clockKey = z
        .string()
        .regex(/^[A-Za-z0-9][A-Za-z0-9_./-]{0,119}$/)
        .parse(text(form, 'clockKey'))
      const saved = await procedureRequest(
        base + '/calculate',
        CalculationAnswer,
        signal,
        jsonBody('POST', { clockKey }),
      )
      accepted()
      const next = await load(signal)
      if (saved.status === 'computed') {
        if (
          !next.deadlines.some(
            (row) =>
              row.id === saved.deadlineId &&
              row.calculated_due_date &&
              new Date(row.calculated_due_date).getTime() === new Date(saved.dueAt).getTime(),
          )
        )
          throw new Error('Calculated deadline was not read back')
      } else if (!next.exceptions.some((row) => row.id === saved.exceptionId))
        throw new Error('Exception was not read back')
      setCalculation(saved)
    })
  }
  function resolve(id: string, form: FormData) {
    void operation.run(async (signal, accepted) => {
      const resolution = z.string().min(10).max(2000).parse(text(form, 'resolution'))
      const saved = await procedureRequest(
        `${base}/exceptions/${id}`,
        ResolveAnswer,
        signal,
        jsonBody('POST', { resolution }),
      )
      accepted()
      const next = await load(signal)
      if (
        saved.exceptionId !== id ||
        !next.exceptions.some(
          (row) => row.id === id && row.status === 'resolved' && row.resolution === resolution,
        )
      )
        throw new Error('Resolution was not read back')
    })
  }
  return (
    <section
      className="space-y-5 rounded border p-4"
      aria-label={t('Case procedural work', 'Travail de procédure du dossier')}
    >
      <h2 className="text-xl font-semibold">
        {t(
          'Procedure and source-backed deadlines',
          'Procédure et délais justifiés par les sources',
        )}
      </h2>
      <p>
        {caseKind === 'claim'
          ? t('Primary case phase', 'Phase initiale du dossier')
          : t('Formal grievance phase', 'Phase du grief formel')}
      </p>
      <p>
        {t(
          'Record facts from the actual source. A calculation is not human confirmation or legal approval. Calendar dates have no time-of-day; recorded instants require their explicit UTC offset. Counting uses the organization’s configured time zone.',
          'Consignez les faits provenant de la source réelle. Un calcul ne constitue ni une confirmation humaine ni une approbation juridique. Les dates civiles n’ont pas d’heure ; les moments consignés exigent leur décalage UTC explicite. Le calcul utilise le fuseau configuré de l’organisation.',
        )}
      </p>
      {operation.feedback}
      {error && <p role="alert">{error}</p>}
      <Action
        disabled={operation.busy}
        onClick={() => {
          void operation.reconcile(async (signal) => {
            await load(signal)
            setEditor((v) => v + 1)
            setCalculation(null)
            setFactCheck(null)
          })
        }}
      >
        {t('Reload case procedure', 'Recharger la procédure du dossier')}
      </Action>
      {!record && !error && (
        <p role="status">
          {t('Loading the private procedure record…', 'Chargement du dossier privé de procédure…')}
        </p>
      )}
      {record && (
        <>
          {record.permissions.primaryArchived && (
            <p role="status">
              {t(
                'This primary phase is archived after governed formalization. Its history is preserved; record new procedural work on the formal grievance.',
                'Cette phase initiale est archivée après sa formalisation autorisée. L’historique est conservé ; consignez les nouveaux actes dans le grief formel.',
              )}
            </p>
          )}
          {!record.permissions.canManage && !record.permissions.primaryArchived && (
            <p>
              {t(
                'Your current case access is read only for procedural work.',
                'Votre accès actuel permet uniquement de lire les actes de procédure.',
              )}
            </p>
          )}
          {libraryError && <p role="alert">{libraryError}</p>}
          {record.permissions.canManage && !record.permissions.canReadRuleLibrary && (
            <p>
              {t(
                'Your case authority does not include the global rule library. Use references from the recorded source; the server still verifies the applicable adopted rule.',
                'Votre autorité sur ce dossier ne donne pas accès au répertoire global de règles. Utilisez les références de la source enregistrée ; le serveur vérifie toujours la règle adoptée applicable.',
              )}
            </p>
          )}
          <details open>
            <summary className="cursor-pointer font-semibold">
              {t('Applicability and governing source', 'Applicabilité et source applicable')}
            </summary>
            {record.binding ? (
              <dl className="space-y-1 py-3">
                {[
                  [t('Regime', 'Régime'), record.binding.regime],
                  [t('Procedure route', 'Voie de procédure'), record.binding.procedure_route],
                  [
                    t('Employer reference', 'Référence de l’employeur'),
                    record.binding.employer_ref,
                  ],
                  [t('Bargaining group', 'Unité de négociation'), record.binding.bargaining_group],
                  [t('Classification', 'Classification'), record.binding.classification],
                  [t('Matter category', 'Catégorie du dossier'), record.binding.matter_category],
                  [t('Reference day', 'Date de référence'), record.binding.reference_day],
                  [
                    t('Recorded agreement ID', 'Identifiant de la convention enregistrée'),
                    record.binding.agreement_id,
                  ],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt className="inline font-medium">{label}: </dt>
                    <dd className="inline">{value ?? t('Not recorded', 'Non consigné')}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p>
                {t(
                  'No applicability binding is recorded.',
                  'Aucun rattachement d’applicabilité n’est consigné.',
                )}
              </p>
            )}
            {record.permissions.canManage && !record.permissions.primaryArchived && (
              <>
                {adopted && (
                  <Select
                    label={t(
                      'Adopted rule source to review (not an override of server selection)',
                      'Source d’une règle adoptée à examiner (ne remplace pas la sélection du serveur)',
                    )}
                    name="ruleChoice"
                    value={ruleId}
                    onChange={setRuleId}
                  >
                    {adopted.map((rule) => (
                      <option key={rule.id} value={rule.id}>
                        {rule.source.title} — {rule.key} · {t('Version', 'Version')} {rule.version}
                      </option>
                    ))}
                  </Select>
                )}
                {adopted?.length === 0 && (
                  <p>
                    {t(
                      'The server returned no adopted rule versions to choose.',
                      'Le serveur n’a renvoyé aucune version de règle adoptée à sélectionner.',
                    )}
                  </p>
                )}
                {selected && (
                  <p>
                    {selected.source.reference} · {selected.source.edition} ·{' '}
                    {selected.effectiveFrom} —{' '}
                    {selected.effectiveTo ?? t('Open ended', 'Sans échéance')}
                  </p>
                )}
                <BindingForm
                  key={`${record.binding?.id ?? 'new'}:${ruleId}:${editor}`}
                  record={record}
                  rule={selected}
                  busy={locked}
                  submit={saveBinding}
                />
              </>
            )}
          </details>
          <details open>
            <summary className="cursor-pointer font-semibold">
              {t('Recorded facts and corrections', 'Faits consignés et corrections')}
            </summary>
            {record.facts.length === 0 && (
              <p>
                {t('No procedural facts are recorded.', 'Aucun fait de procédure n’est consigné.')}
              </p>
            )}
            <ul className="space-y-3 py-3">
              {record.facts.map((fact) => (
                <li key={fact.id} className="space-y-2 rounded border p-3">
                  <h3 className="font-semibold">{factKindLabel(fact.fact_kind, t)}</h3>
                  <FactSummary fact={fact} />
                  <p>
                    {t('Recorded by', 'Consigné par')}: {fact.recorded_by} · {fact.recorded_at}
                  </p>
                  {fact.voided_at ? (
                    <p>
                      {t('Voided, retained as history', 'Invalidé et conservé dans l’historique')}:{' '}
                      {fact.voided_at} · {fact.voided_by} · {fact.void_reason}
                    </p>
                  ) : (
                    record.permissions.canManage &&
                    !record.permissions.primaryArchived && (
                      <Form busy={locked} onSubmit={(form) => voidFact(fact.id, form)}>
                        <Field
                          label={t('Reason to void this fact', 'Motif d’invalidation de ce fait')}
                          name="reason"
                          required
                          minLength={5}
                          maxLength={1000}
                        />
                        <Action type="submit">
                          {t('Void recorded fact', 'Invalider le fait consigné')}
                        </Action>
                      </Form>
                    )
                  )}
                </li>
              ))}
            </ul>
            {factCheck && (
              <p role={factCheck.decisionMakerCheck === 'unavailable' ? 'alert' : 'status'}>
                {factCheck.decisionMakerCheck === 'unavailable'
                  ? t(
                      'The fact was recorded, but decision-maker consistency could not be checked. Human review is required.',
                      'Le fait a été consigné, mais la cohérence du décideur n’a pas pu être vérifiée. Une révision humaine est requise.',
                    )
                  : factCheck.decisionMakerCheck === 'passed'
                    ? t(
                        'The server recorded a passed decision-maker consistency check.',
                        'Le serveur a consigné une vérification réussie de la cohérence du décideur.',
                      )
                    : t(
                        'No decision-maker check was required for this fact.',
                        'Aucune vérification du décideur n’était requise pour ce fait.',
                      )}
              </p>
            )}
            {record.permissions.canManage && !record.permissions.primaryArchived && (
              <FactForm key={editor} rule={selected} busy={locked} submit={saveFact} />
            )}
          </details>
          <details open>
            <summary className="cursor-pointer font-semibold">
              {t('Calculate and review deadlines', 'Calculer et examiner les délais')}
            </summary>
            {record.permissions.canManage && !record.permissions.primaryArchived && (
              <Form busy={locked} onSubmit={calculate}>
                <ReferenceChoice
                  label={t(
                    'Clock reference from the governing source',
                    'Référence du délai dans la source applicable',
                  )}
                  name="clockKey"
                  choices={selected?.clocks.map((clock) => ({
                    key: clock.key,
                    label: `${clock.sourceClause} — ${clock.key}`,
                  }))}
                />
                <Action type="submit">
                  {t('Calculate recorded clock', 'Calculer le délai consigné')}
                </Action>
              </Form>
            )}
            {calculation && (
              <div
                role={calculation.status === 'exception' ? 'alert' : 'status'}
                className="space-y-2 rounded border p-3"
              >
                <p>
                  {calculation.status === 'computed'
                    ? t(
                        'Calculated deadline recorded; human confirmation is still a separate decision.',
                        'Échéance calculée consignée ; la confirmation humaine demeure une décision distincte.',
                      )
                    : t(
                        'A reviewable exception was recorded. This is not a calculated or confirmed deadline.',
                        'Une exception à examiner a été consignée. Il ne s’agit pas d’une échéance calculée ou confirmée.',
                      )}
                </p>
                <p>
                  {t('Organization time zone used', 'Fuseau de l’organisation utilisé')}:{' '}
                  {calculation.evidence.inputs.timeZone}
                </p>
                {calculation.status === 'computed' ? (
                  <p>
                    {t('Calculated calendar day', 'Date civile calculée')}: {calculation.dueDay} ·{' '}
                    {t('Calculated instant', 'Moment calculé')}: {calculation.dueAt}
                  </p>
                ) : (
                  <ul>
                    {calculation.exceptions.map((issue, i) => (
                      <li key={i}>
                        {human(issue.code)}: {issue.message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <ul className="space-y-2 py-3">
              {record.deadlines.map((deadline) => (
                <li key={deadline.id}>
                  <strong>{deadline.deadline_type.replace(/^procedural:/, '')}</strong>
                  <p>
                    {t('Recorded due instant', 'Moment d’échéance consigné')}: {deadline.due_date}
                  </p>
                  <p>
                    {t('Calculated instant', 'Moment calculé')}:{' '}
                    {deadline.calculated_due_date ?? t('Not recorded', 'Non consigné')} ·{' '}
                    {t('Confirmation state', 'État de confirmation')}:{' '}
                    {procedureLabel(deadline.confirmation_status, t)} · {t('Status', 'Statut')}:{' '}
                    {procedureLabel(deadline.status, t)}
                  </p>
                </li>
              ))}
            </ul>
          </details>
          <details open>
            <summary className="cursor-pointer font-semibold">
              {t('Review exceptions', 'Examiner les exceptions')}
            </summary>
            <p>
              {t(
                'A resolution records the reviewer’s reasoning. It does not approve a source, create a date, or confirm an existing deadline.',
                'Une résolution consigne le raisonnement de la personne responsable de la révision. Elle n’approuve pas une source, ne crée pas de date et ne confirme pas une échéance existante.',
              )}
            </p>
            {record.exceptions.length === 0 && (
              <p>
                {t(
                  'No procedural review exceptions are recorded.',
                  'Aucune exception de procédure à examiner n’est consignée.',
                )}
              </p>
            )}
            <ul className="space-y-3 py-3">
              {record.exceptions.map((issue) => (
                <li key={issue.id} className="space-y-2 rounded border p-3">
                  <h3>
                    {issue.clock_key} · {procedureLabel(issue.status, t)}
                  </h3>
                  <ul>
                    {issue.codes.map((code) => (
                      <li key={code}>{human(code)}</li>
                    ))}
                  </ul>
                  <p>
                    {t('Raised at', 'Soulevée le')}: {issue.raised_at}
                  </p>
                  {issue.resolution && (
                    <p>
                      {issue.resolution} · {issue.resolved_by} · {issue.resolved_at}
                    </p>
                  )}
                  {issue.status === 'open' &&
                    record.permissions.canManage &&
                    !record.permissions.primaryArchived && (
                      <Form busy={locked} onSubmit={(form) => resolve(issue.id, form)}>
                        <Area
                          label={t(
                            'Review resolution (at least 10 characters)',
                            'Résolution de la révision (au moins 10 caractères)',
                          )}
                          name="resolution"
                          required
                        />
                        <Action type="submit">
                          {t('Record review resolution', 'Consigner la résolution de la révision')}
                        </Action>
                      </Form>
                    )}
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
    </section>
  )
}
function ReferenceChoice({
  label,
  name,
  choices,
}: {
  label: string
  name: string
  choices?: Array<{ key: string; label: string }>
}) {
  return choices?.length ? (
    <Select label={label} name={name} required>
      {choices.map((choice) => (
        <option key={choice.key} value={choice.key}>
          {choice.label}
        </option>
      ))}
    </Select>
  ) : (
    <Field label={label} name={name} required maxLength={120} />
  )
}
function BindingForm({
  record,
  rule,
  busy,
  submit,
}: {
  record: CaseProcedureDisplay
  rule?: RuleDisplay
  busy: boolean
  submit: (form: FormData, keys: string[]) => void
}) {
  const t = useProcedureWords(),
    binding = record.binding,
    determinations = Array.from(
      new Set([
        ...Object.keys(binding?.determinations ?? {}),
        ...(rule?.requiredDeterminations ?? []),
      ]),
    )
  return (
    <Form busy={busy} onSubmit={(form) => submit(form, determinations)}>
      <h3>{t('Record applicability facts', 'Consigner les faits d’applicabilité')}</h3>
      <Field
        label={t('Regime reference', 'Référence du régime')}
        name="regime"
        value={rule?.applicability.regime ?? binding?.regime ?? ''}
      />
      <Field
        label={t('Procedure route reference', 'Référence de la voie de procédure')}
        name="procedureRoute"
        value={rule?.applicability.procedureRoute ?? binding?.procedure_route ?? ''}
      />
      <Field
        label={t(
          'Recorded agreement ID (optional)',
          'Identifiant de la convention enregistrée (facultatif)',
        )}
        name="agreementId"
        value={rule?.agreementEdition?.agreementId ?? binding?.agreement_id ?? ''}
      />
      <Field
        label={t(
          'Employer reference from the case source',
          'Référence de l’employeur provenant du dossier source',
        )}
        name="employerRef"
        value={binding?.employer_ref ?? ''}
      />
      <Field
        label={t('Bargaining group reference', 'Référence de l’unité de négociation')}
        name="bargainingGroup"
        value={binding?.bargaining_group ?? ''}
      />
      <Field
        label={t('Classification reference', 'Référence de la classification')}
        name="classification"
        value={binding?.classification ?? ''}
      />
      <Field
        label={t('Matter category reference', 'Référence de la catégorie du dossier')}
        name="matterCategory"
        value={binding?.matter_category ?? ''}
      />
      <Field
        label={t(
          'Reference calendar day for rule applicability',
          'Date civile de référence pour l’applicabilité de la règle',
        )}
        name="referenceDay"
        type="date"
        value={binding?.reference_day ?? ''}
      />
      {determinations.map((key) => (
        <Select
          key={key}
          label={`${t('Human determination', 'Décision humaine')}: ${key}`}
          name={'determination.' + key}
          defaultValue={
            binding?.determinations[key] === undefined ? '' : String(binding.determinations[key])
          }
        >
          <option value="true">
            {t('Established by the recorded source', 'Établie par la source enregistrée')}
          </option>
          <option value="false">{t('Not established', 'Non établie')}</option>
        </Select>
      ))}
      <Area
        label={t(
          'Additional established determinations: exact references, one per line',
          'Autres décisions établies : références exactes, une par ligne',
        )}
        name="confirmedDeterminations"
      />
      <Area
        label={t(
          'Additional determinations not established: exact references, one per line',
          'Autres décisions non établies : références exactes, une par ligne',
        )}
        name="unconfirmedDeterminations"
      />
      <Action type="submit">
        {t('Record applicability binding', 'Consigner le rattachement d’applicabilité')}
      </Action>
    </Form>
  )
}
function factKindLabel(kind: FactKind, t: (en: string, fr: string) => string) {
  const labels: Record<FactKind, [string, string]> = {
    trigger: ['Trigger and receipt', 'Déclenchement et réception'],
    pause: ['Pause', 'Suspension'],
    extension: ['Extension agreement', 'Accord de prorogation'],
    level_hearing: ['Level hearing', 'Audience de palier'],
    level_waiver: ['Level waiver agreement', 'Accord de renonciation à un palier'],
  }
  return t(...labels[kind])
}
function FactForm({
  rule,
  busy,
  submit,
}: {
  rule?: RuleDisplay
  busy: boolean
  submit: (kind: FactKind, form: FormData) => void
}) {
  const t = useProcedureWords(),
    [kind, setKind] = useState<FactKind>('trigger'),
    [extensionMode, setExtensionMode] = useState('newDueDay')
  const stages = rule?.stages.map((stage) => ({ key: stage.key, label: stage.label })),
    clocks = rule?.clocks.map((clock) => ({
      key: clock.key,
      label: `${clock.sourceClause} — ${clock.key}`,
    }))
  return (
    <div className="space-y-3">
      <Select
        label={t('Fact to record', 'Fait à consigner')}
        name="factKind"
        value={kind}
        onChange={(value) => {
          if (FACT_KINDS.includes(value as FactKind)) setKind(value as FactKind)
        }}
      >
        {FACT_KINDS.map((value) => (
          <option key={value} value={value}>
            {factKindLabel(value, t)}
          </option>
        ))}
      </Select>
      <Form key={kind} busy={busy} onSubmit={(form) => submit(kind, form)}>
        {kind === 'trigger' && (
          <>
            <ReferenceChoice
              label={t(
                'Trigger event reference from the rule',
                'Référence de l’événement déclencheur dans la règle',
              )}
              name="event"
              choices={
                rule
                  ? Array.from(new Set(rule.clocks.map((clock) => clock.triggerEvent))).map(
                      (key) => ({ key, label: key }),
                    )
                  : undefined
              }
            />
            <p>
              {t(
                'Record at least one evidenced instant. Leave unrecorded instants blank. Use the source’s UTC offset, not a guessed browser or daylight offset.',
                'Consignez au moins un moment étayé. Laissez vides les moments non consignés. Utilisez le décalage UTC de la source, sans supposer celui du navigateur ou de l’heure avancée.',
              )}
            </p>
            {[
              ['occurredAt', t('Occurrence', 'Survenance')],
              ['sentAt', t('Postmark or sending', 'Cachet postal ou envoi')],
              ['deliveredAt', t('Delivery', 'Livraison')],
              ['receivedAt', t('Receipt', 'Réception')],
            ].map(([name, label]) => (
              <div key={name} className="grid gap-2 sm:grid-cols-2">
                <Field
                  label={`${label}: ${t('date and time', 'date et heure')}`}
                  name={name}
                  type="datetime-local"
                  step={1}
                />
                <Field
                  label={`${label}: ${t('recorded UTC offset (for example -05:00 or Z)', 'décalage UTC consigné (par exemple -05:00 ou Z)')}`}
                  name={name + 'Offset'}
                />
              </div>
            ))}
            <Field
              label={t('Evidence reference (optional)', 'Référence de la preuve (facultative)')}
              name="evidenceRef"
              maxLength={200}
            />
          </>
        )}
        {kind === 'pause' && (
          <>
            <Field
              label={t('Pause start calendar day', 'Date civile de début de la suspension')}
              name="startDay"
              type="date"
              required
            />
            <Field
              label={t(
                'Pause end calendar day (blank if not ended)',
                'Date civile de fin de la suspension (vide si non terminée)',
              )}
              name="endDay"
              type="date"
            />
            <Field
              label={t('Reason for pause', 'Motif de la suspension')}
              name="reason"
              required
              maxLength={500}
            />
            <Field
              label={t('Recorded authority for pause', 'Autorité consignée pour la suspension')}
              name="authority"
              required
              maxLength={200}
            />
            <Select label={t('Kind of pause (when the procedure governs pauses)', 'Type de suspension (si la procédure les encadre)')} name="pauseKind">
              <option value="joint_mediation">{t('Joint mediation request', 'Demande conjointe de médiation')}</option>
              <option value="abeyance">{t('Abeyance granted by an empowered office', 'Mise en suspens accordée par une fonction habilitée')}</option>
              <option value="other">{t('Other recorded pause', 'Autre suspension consignée')}</option>
            </Select>
            <Field label={t('Union party (joint mediation)', 'Partie syndicale (médiation conjointe)')} name="pauseUnionPartyRef" maxLength={200} />
            <Field label={t('Employer party (joint mediation)', 'Partie patronale (médiation conjointe)')} name="pauseEmployerPartyRef" maxLength={200} />
            <Field label={t('Empowered mandate id (abeyance)', 'Mandat habilité (mise en suspens)')} name="pauseMandateId" maxLength={36} />
          </>
        )}
        {kind === 'extension' && (
          <>
            <ReferenceChoice
              label={t('Clock covered by the extension', 'Délai visé par la prorogation')}
              name="clockKey"
              choices={clocks}
            />
            <Field
              label={t('Agreement calendar day', 'Date civile de l’accord')}
              name="agreedOnDay"
              type="date"
              required
            />
            <Field
              label={t('Application day (when the procedure decides extensions)', 'Date de la demande (si la procédure tranche les prorogations)')}
              name="applicationDay"
              type="date"
            />
            <Select label={t('Recorded decision', 'Décision consignée')} name="decisionKind">
              <option value="granted">{t('Granted', 'Accordée')}</option>
              <option value="refused">{t('Refused', 'Refusée')}</option>
            </Select>
            <Field label={t('Decision calendar day', 'Date civile de la décision')} name="decidedOnDay" type="date" />
            <Field label={t('Empowered mandate id of the decision-maker', 'Mandat habilité du décideur')} name="decisionMandateId" maxLength={36} />
            <Check label={t('The decision-maker records that the instrument permits a grant after expiry', 'Le décideur consigne que l’instrument permet un octroi après l’échéance')} name="permittedLate" />
            <Field
              label={t(
                'Union party reference (if recorded)',
                'Référence de la partie syndicale (si consignée)',
              )}
              name="unionPartyRef"
              maxLength={200}
            />
            <Field
              label={t(
                'Employer party reference (if recorded)',
                'Référence de la partie patronale (si consignée)',
              )}
              name="employerPartyRef"
              maxLength={200}
            />
            <Field
              label={t(
                'Parent-body party reference (if recorded)',
                'Référence de l’organisme parent (si consignée)',
              )}
              name="parentPartyRef"
              maxLength={200}
            />
            <Field
              label={t('Recorded form of agreement', 'Forme consignée de l’accord')}
              name="form"
              required
              maxLength={120}
            />
            <Select
              label={t('Recorded extension measure', 'Mesure consignée de la prorogation')}
              name="extensionMode"
              value={extensionMode}
              onChange={setExtensionMode}
              required
            >
              <option value="newDueDay">
                {t('New due calendar day', 'Nouvelle date civile d’échéance')}
              </option>
              <option value="additionalDays">
                {t('Additional counted days', 'Jours de calcul supplémentaires')}
              </option>
            </Select>
            {extensionMode === 'newDueDay' ? (
              <Field
                label={t('Agreed new due calendar day', 'Nouvelle date civile d’échéance convenue')}
                name="newDueDay"
                type="date"
                required
              />
            ) : (
              <Field
                label={t('Agreed additional days', 'Jours supplémentaires convenus')}
                name="additionalDays"
                type="number"
                min={1}
                max={365}
                required
              />
            )}
          </>
        )}
        {kind === 'level_hearing' && (
          <>
            <ReferenceChoice
              label={t('Hearing stage', 'Palier de l’audience')}
              name="stageKey"
              choices={stages}
            />
            <Field
              label={t(
                'Actual employer decision-maker reference',
                'Référence du décideur patronal réel',
              )}
              name="employerDecisionMakerRef"
              required
              maxLength={200}
            />
            <Field
              label={t(
                'Hearing calendar day (if recorded)',
                'Date civile de l’audience (si consignée)',
              )}
              name="heardOnDay"
              type="date"
            />
          </>
        )}
        {kind === 'level_waiver' && (
          <>
            <ReferenceChoice
              label={t('From stage', 'Palier de départ')}
              name="fromStageKey"
              choices={stages}
            />
            <ReferenceChoice
              label={t('To stage', 'Palier d’arrivée')}
              name="toStageKey"
              choices={stages}
            />
            <Field
              label={t(
                'Recorded union party reference',
                'Référence consignée de la partie syndicale',
              )}
              name="unionPartyRef"
              required
              maxLength={200}
            />
            <Field
              label={t(
                'Recorded employer party reference',
                'Référence consignée de la partie patronale',
              )}
              name="employerPartyRef"
              required
              maxLength={200}
            />
            <Field
              label={t('Waiver agreement calendar day', 'Date civile de l’accord de renonciation')}
              name="agreedOnDay"
              type="date"
              required
            />
          </>
        )}
        <Action type="submit">
          {t('Record procedural fact', 'Consigner le fait de procédure')}
        </Action>
      </Form>
    </div>
  )
}
function FactSummary({ fact }: { fact: CaseProcedureDisplay['facts'][number] }) {
  const t = useProcedureWords(),
    fields: Record<FactKind, Array<[string, string]>> = {
      trigger: [
        ['event', t('Event', 'Événement')],
        ['occurredAt', t('Occurrence', 'Survenance')],
        ['sentAt', t('Postmark or sending', 'Cachet postal ou envoi')],
        ['deliveredAt', t('Delivery', 'Livraison')],
        ['receivedAt', t('Receipt', 'Réception')],
        ['evidenceRef', t('Evidence', 'Preuve')],
      ],
      pause: [
        ['startDay', t('Start day', 'Date de début')],
        ['endDay', t('End day', 'Date de fin')],
        ['reason', t('Reason', 'Motif')],
        ['authority', t('Authority', 'Autorité')],
      ],
      extension: [
        ['clockKey', t('Clock', 'Délai')],
        ['agreedOnDay', t('Agreement day', 'Date de l’accord')],
        ['unionPartyRef', t('Union party', 'Partie syndicale')],
        ['employerPartyRef', t('Employer party', 'Partie patronale')],
        ['parentPartyRef', t('Parent body', 'Organisme parent')],
        ['form', t('Agreement form', 'Forme de l’accord')],
        ['newDueDay', t('New due day', 'Nouvelle date d’échéance')],
        ['additionalDays', t('Additional days', 'Jours supplémentaires')],
      ],
      level_hearing: [
        ['stageKey', t('Stage', 'Palier')],
        ['employerDecisionMakerRef', t('Employer decision-maker', 'Décideur patronal')],
        ['heardOnDay', t('Hearing day', 'Date de l’audience')],
      ],
      level_waiver: [
        ['fromStageKey', t('From stage', 'Palier de départ')],
        ['toStageKey', t('To stage', 'Palier d’arrivée')],
        ['unionPartyRef', t('Union party', 'Partie syndicale')],
        ['employerPartyRef', t('Employer party', 'Partie patronale')],
        ['agreedOnDay', t('Agreement day', 'Date de l’accord')],
      ],
    }
  return (
    <dl>
      {fields[fact.fact_kind].map(([key, label]) => {
        const value = fact.payload[key]
        return (
          <div key={key}>
            <dt className="inline font-medium">{label}: </dt>
            <dd className="inline">
              {typeof value === 'string' || typeof value === 'number'
                ? String(value)
                : value === null || value === undefined
                  ? t('Not recorded', 'Non consigné')
                  : t(
                      'Recorded value requires source review',
                      'La valeur consignée exige une révision de la source',
                    )}
            </dd>
          </div>
        )
      })}
    </dl>
  )
}
