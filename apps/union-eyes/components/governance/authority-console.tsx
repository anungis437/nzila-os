'use client'
/**
 * Governance authority console: the caller's own instruments, the approval queue, the organization's issuance rules,
 * mandate issuance, delegation, recusal, office succession, trusteeship, versioned policies and interpretations, and
 * steward appointment. Every action goes through the existing kernel-decided routes and is read back from the server;
 * the screen never decides authority, it shows what the kernel answered.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { z } from 'zod'
import { useOrganizationId } from '@/lib/hooks/use-organization'
import { useCanonicalActorScope } from '@/lib/hooks/use-canonical-actor-scope'
import { failureText } from '@/lib/client/api-envelope'
import {
  ApprovalView,
  AuthorityRequestError,
  CAPACITIES,
  INSTRUMENT_KINDS,
  InstrumentHistoryView,
  InstrumentView,
  MANDATE_KINDS,
  RECUSAL_RESOURCE_TYPES,
  RESOURCE_TYPES,
  RULE_DOMAINS,
  RULE_OPERATIONS,
  RecusalView,
  RuleView,
  STEWARD_TYPES,
  StewardDirectoryView,
  TrusteeshipView,
  Written,
  authorityRequest,
  field,
  instant,
  list,
  optionalField,
  post,
  readPreparedMandates,
  writePreparedMandates,
  type ApprovalDisplay,
  type InstrumentDisplay,
  type InstrumentHistoryDisplay,
  type PreparedMandate,
  type RecusalDisplay,
  type RuleDisplay,
  type StewardDisplay,
  type TrusteeshipDisplay,
} from '@/lib/governance/authority-client'
import { Action, Area, Check, Field, Form, Select, useProcedureWords } from '@/components/procedure/controls'

interface Props {
  organizationId: string
  userId: string
}

export function AuthorityConsole(props: Props) {
  const live = useOrganizationId()
  const scope = useCanonicalActorScope(props.organizationId)
  const t = useProcedureWords()
  if (live === props.organizationId && (!scope.actorId || scope.actorId !== props.userId)) return null
  return live !== props.organizationId ? (
    <p role="alert">{t('The organization changed. Reload before continuing.', 'L’organisation a changé. Rechargez avant de continuer.')}</p>
  ) : (
    <Workspace key={`${scope.key}:${props.userId}`} {...props} />
  )
}

interface Register {
  instruments: InstrumentDisplay[]
  approvals: ApprovalDisplay[]
  rules: RuleDisplay[]
  recusals: RecusalDisplay[]
  trusteeships: TrusteeshipDisplay[]
  stewards: StewardDisplay[] | null
}

function useOperation() {
  const t = useProcedureWords()
  const current = useRef<AbortController | null>(null)
  const running = useRef(false)
  const [busy, setBusy] = useState(false)
  const [requiresReload, setRequiresReload] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => () => current.current?.abort(), [])
  async function run(task: (signal: AbortSignal, accepted: () => void) => Promise<void>, readOnly = false) {
    if (running.current || (requiresReload && !readOnly)) return
    const controller = new AbortController()
    current.current = controller
    running.current = true
    setBusy(true)
    setError(null)
    setNotice(null)
    let written = false
    try {
      await task(controller.signal, () => {
        written = true
      })
      if (!controller.signal.aborted) {
        if (readOnly) setRequiresReload(false)
        setNotice(readOnly
          ? t('Records reloaded from the server.', 'Données rechargées depuis le serveur.')
          : t('Saved and read back from the server.', 'Enregistré et relu depuis le serveur.'))
      }
    } catch (problem) {
      if (controller.signal.aborted) return
      const uncertain = written || (problem instanceof AuthorityRequestError && problem.requiresReload)
      if (uncertain) setRequiresReload(true)
      const code = problem instanceof AuthorityRequestError && problem.code ? ` (${problem.code})` : ''
      setError(uncertain
        ? t('The change could not be fully confirmed. Reload and review the register before another change.', 'La modification n’a pas pu être entièrement confirmée. Rechargez et vérifiez le registre avant une autre modification.') + code
        : problem instanceof z.ZodError
          ? t('Check the required fields. No change was submitted.', 'Vérifiez les champs requis. Aucune modification n’a été soumise.')
          : failureText(problem, t('The request was refused.', 'La demande a été refusée.')) + code)
    } finally {
      running.current = false
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return {
    busy,
    requiresReload,
    run,
    feedback: (
      <div aria-live="polite">
        {notice && <p role="status" className="text-sm">{notice}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
    ),
  }
}

const Section = ({ id, title, children }: { id: string; title: string; children: ReactNode }) => (
  <section aria-labelledby={id} className="space-y-3 rounded border p-4">
    <h2 id={id} className="text-lg font-semibold">{title}</h2>
    {children}
  </section>
)
const human = (value: string) => value.replaceAll('_', ' ')
const when = (value: string | null) => (value ? new Date(value).toLocaleString() : '—')

function Workspace({ organizationId, userId }: Props) {
  const t = useProcedureWords()
  const op = useOperation()
  const [register, setRegister] = useState<Register | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [prepared, setPrepared] = useState<PreparedMandate[]>([])
  const [history, setHistory] = useState<InstrumentHistoryDisplay | null>(null)

  const load = useCallback(async (signal: AbortSignal): Promise<Register> => {
    const [instruments, approvals, rules, recusals, trusteeships] = await Promise.all([
      authorityRequest('/api/governance/authority/mandates', z.array(InstrumentView), signal),
      authorityRequest('/api/governance/authority/approvals', z.array(ApprovalView), signal),
      authorityRequest('/api/governance/authority/rules', z.array(RuleView), signal),
      authorityRequest('/api/governance/authority/recusals', z.array(RecusalView), signal),
      authorityRequest('/api/governance/trusteeships', z.array(TrusteeshipView), signal),
    ])
    // The steward directory answers in the framework envelope; a reader without it still sees everything else.
    const stewards = await fetch('/api/stewards?limit=100', { cache: 'no-store', credentials: 'same-origin', signal })
      .then(async (r) => (r.ok ? StewardDirectoryView.parse(((await r.json()) as { data?: unknown }).data).data : null))
      .catch(() => null)
    const next = { instruments, approvals, rules, recusals, trusteeships, stewards }
    if (!signal.aborted) {
      setRegister(next)
      setLoadError(null)
    }
    return next
  }, [])

  useEffect(() => {
    setPrepared(readPreparedMandates(organizationId, userId))
    const controller = new AbortController()
    load(controller.signal).catch((problem) => {
      if (!controller.signal.aborted)
        setLoadError(failureText(problem, t('The governance register could not be read.', 'Impossible de lire le registre de gouvernance.')))
    })
    return () => controller.abort()
  }, [load, organizationId, userId, t])

  /** One write, then an independent read of the register that must show the expected state. */
  function write(url: string, body: unknown, confirm?: (r: Register, answer: Record<string, unknown>) => boolean) {
    void op.run(async (signal, accepted) => {
      const answer = await authorityRequest(url, Written, signal, post(body))
      accepted()
      const next = await load(signal)
      if (confirm && !confirm(next, answer)) throw new Error(t('The change was not read back from the server.', 'La modification n’a pas été relue depuis le serveur.'))
    })
  }
  const reload = () => void op.run(async (signal) => void (await load(signal)), true)

  if (loadError) return <p role="alert">{loadError}</p>
  if (!register) return <p role="status">{t('Loading the governance register…', 'Chargement du registre de gouvernance…')}</p>
  const busy = op.busy || op.requiresReload
  const mandateStatus = (r: Register, id: string) => r.instruments.find((x) => x.id === id)?.status

  function savePrepared(next: PreparedMandate[]) {
    setPrepared(next)
    writePreparedMandates(organizationId, userId, next)
  }

  function mandateFields(form: FormData): PreparedMandate['fields'] {
    const unitIds = list(field(form, 'unitIds'))
    return {
      holderUserId: field(form, 'holderUserId'),
      kind: z.enum(MANDATE_KINDS).parse(field(form, 'kind')),
      powers: z.array(z.string().min(1)).min(1).parse(list(field(form, 'powers'))),
      ...(unitIds.length ? { scope: { unitIds } } : {}),
      sourceInstrument: optionalField(form, 'sourceInstrument'),
      justification: optionalField(form, 'justification'),
      effectiveAt: instant(field(form, 'effectiveAt')),
      expiresAt: instant(field(form, 'expiresAt')),
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Action onClick={reload} disabled={op.busy}>{t('Reload register', 'Recharger le registre')}</Action>
        {op.feedback}
      </div>

      <Section id="authority-instruments" title={t('My mandates and delegations', 'Mes mandats et délégations')}>
        {register.instruments.length === 0 ? (
          <p className="text-sm">{t('You hold and have issued no instruments.', 'Vous ne détenez et n’avez émis aucun instrument.')}</p>
        ) : (
          <table className="w-full text-sm">
            <caption className="sr-only">{t('Instruments', 'Instruments')}</caption>
            <thead><tr>
              <th scope="col">{t('Instrument', 'Instrument')}</th><th scope="col">{t('Role', 'Rôle')}</th>
              <th scope="col">{t('Powers', 'Pouvoirs')}</th><th scope="col">{t('Status', 'Statut')}</th>
              <th scope="col">{t('Kernel verdict now', 'Verdict actuel du noyau')}</th><th scope="col">{t('Expires', 'Expire')}</th>
              <th scope="col">{t('Actions', 'Actions')}</th>
            </tr></thead>
            <tbody>
              {register.instruments.map((x) => (
                <tr key={`${x.instrumentType}:${x.id}`}>
                  <td>{human(x.kind)}</td>
                  <td>{x.role === 'holder' ? t('Holder', 'Titulaire') : t('Issuer', 'Émetteur')} · {x.role === 'holder' ? x.issuerUserId : x.holderUserId}</td>
                  <td>{x.powers.join(', ')}</td>
                  <td>{human(x.status)}</td>
                  <td>{x.effective ? t('In force', 'En vigueur') : `${t('Not in force', 'Pas en vigueur')}: ${x.reasons.join(', ')}`}</td>
                  <td>{when(x.expiresAt)}</td>
                  <td className="space-x-2">
                    {x.role === 'holder' && x.status === 'active' && !x.effective && (
                      <Action disabled={busy} onClick={() => write(`/api/governance/authority/${x.instrumentType === 'mandate' ? 'mandates' : 'delegations'}/${x.id}/accept`, {})}>
                        {t('Accept', 'Accepter')}
                      </Action>
                    )}
                    {x.instrumentType === 'mandate' && x.status === 'active' && x.role === 'issuer' && (
                      <Action disabled={busy} onClick={() => write(`/api/governance/authority/mandates/${x.id}/state`, { change: 'suspend' }, (r) => mandateStatus(r, x.id) === 'suspended')}>
                        {t('Suspend', 'Suspendre')}
                      </Action>
                    )}
                    {x.instrumentType === 'mandate' && x.status === 'suspended' && x.role === 'issuer' && (
                      <Action disabled={busy} onClick={() => write(`/api/governance/authority/mandates/${x.id}/state`, { change: 'resume' }, (r) => mandateStatus(r, x.id) === 'active')}>
                        {t('Resume', 'Rétablir')}
                      </Action>
                    )}
                    {x.instrumentType === 'mandate' && x.status !== 'revoked' && (
                      <Action disabled={busy} onClick={() => write(`/api/governance/authority/mandates/${x.id}/state`, { change: 'revoke' }, (r) => mandateStatus(r, x.id) === 'revoked')}>
                        {x.role === 'holder' ? t('Surrender', 'Renoncer') : t('Revoke', 'Révoquer')}
                      </Action>
                    )}
                    {x.instrumentType === 'delegation' && x.status !== 'revoked' && (
                      <Action disabled={busy} onClick={() => write(`/api/governance/authority/delegations/${x.id}/revoke`, {}, (r) => r.instruments.find((y) => y.id === x.id)?.status === 'revoked')}>
                        {t('Revoke delegation', 'Révoquer la délégation')}
                      </Action>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      <Section id="authority-approvals" title={t('Approval queue', 'File des approbations')}>
        {register.approvals.length === 0 ? (
          <p className="text-sm">{t('No approval request names you or awaits you.', 'Aucune demande d’approbation ne vous vise ou ne vous attend.')}</p>
        ) : (
          <ul className="space-y-3">
            {register.approvals.map((a) => (
              <li key={a.id} className="rounded border p-3 text-sm">
                <p><strong>{human(a.subjectType)}</strong> · {a.subjectId} · {t('risk', 'risque')} {a.riskClass}</p>
                <p>{t('Requested by', 'Demandée par')} {a.proposedBy} · {a.approvals}/{a.requiredApprovals} {t('approvals', 'approbations')} · {a.rejections} {t('rejections', 'refus')} · {human(a.status)}</p>
                <p>{t('Request id', 'Identifiant de la demande')}: <code>{a.id}</code></p>
                {a.myDecision && <p>{t('Your decision', 'Votre décision')}: {human(a.myDecision)}</p>}
                {a.status === 'open' && !a.canDecide && a.relation !== 'proposer' && (
                  <p>{t('The kernel does not let you decide this request now', 'Le noyau ne vous permet pas de trancher cette demande maintenant')}: {a.denialReasons.join(', ')}</p>
                )}
                {a.status === 'open' && a.canDecide && (
                  <Form busy={busy} onSubmit={(form) => write(`/api/governance/authority/approvals/${a.id}/decisions`, {
                    decision: z.enum(['approved', 'rejected']).parse(field(form, 'decision')),
                    rationale: optionalField(form, 'rationale'),
                  }, (r) => r.approvals.some((y) => y.id === a.id && y.myDecision === field(form, 'decision')) || !r.approvals.some((y) => y.id === a.id && y.status === 'open'))}>
                    <Select label={t('Decision', 'Décision')} name="decision" required>
                      <option value="approved">{t('Approve', 'Approuver')}</option>
                      <option value="rejected">{t('Reject', 'Refuser')}</option>
                    </Select>
                    <Area label={t('Rationale', 'Motifs')} name="rationale" />
                    <Action type="submit" disabled={busy}>{t('Record decision', 'Consigner la décision')}</Action>
                  </Form>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section id="authority-rules" title={t('Issuance rules', 'Règles d’attribution')}>
        <p className="text-sm">{t('A rule is drafted inactive and takes effect only after two independent adopters approve it on a real source instrument.', 'Une règle est rédigée inactive et ne prend effet qu’après l’approbation de deux adoptants indépendants sur un instrument source réel.')}</p>
        <Action disabled={busy} onClick={() => write('/api/governance/authority/rules', { templates: 'default' }, (r) => r.rules.some((x) => x.status === 'draft'))}>
          {t('Draft the default templates', 'Rédiger les modèles par défaut')}
        </Action>
        <table className="w-full text-sm">
          <caption className="sr-only">{t('Issuance rules', 'Règles d’attribution')}</caption>
          <thead><tr>
            <th scope="col">{t('Domain / act', 'Domaine / acte')}</th><th scope="col">{t('Version', 'Version')}</th>
            <th scope="col">{t('Status', 'Statut')}</th><th scope="col">{t('Issuers', 'Émetteurs')}</th>
            <th scope="col">{t('Powers and term', 'Pouvoirs et durée')}</th><th scope="col">{t('Source instrument', 'Instrument source')}</th>
            <th scope="col">{t('Actions', 'Actions')}</th>
          </tr></thead>
          <tbody>
            {register.rules.map((rule) => (
              <tr key={rule.id}>
                <td>{human(rule.domain)} / {rule.operation}</td>
                <td>{rule.version}</td>
                <td>{human(rule.status)}{rule.adoptionStatus ? ` · ${t('adoption', 'adoption')} ${rule.adoptionStatus}` : ''}</td>
                <td>{[...rule.issuerCapacities, rule.issuerMandateKind ? `${rule.issuerMandateKind}:${rule.issuerMandatePower}` : ''].filter(Boolean).join(', ')}</td>
                <td>{rule.allowedPowers.join(', ') || '—'}{rule.maxTermDays ? ` · ${rule.maxTermDays} ${t('days', 'jours')}` : ''}{rule.requiredIndependentApprovals ? ` · ${rule.requiredIndependentApprovals} ${t('approvals', 'approbations')}` : ''}</td>
                <td>{rule.sourceInstrument}</td>
                <td className="space-y-2">
                  {rule.status === 'draft' && !rule.adoptionRequestId && (
                    <Form busy={busy} onSubmit={(form) => write(`/api/governance/authority/rules/${rule.id}/adoption`, {
                      sourceInstrument: field(form, 'sourceInstrument'),
                      namedApproverIds: list(field(form, 'approvers')),
                    }, (r) => r.rules.some((x) => x.id === rule.id && x.adoptionRequestId))}>
                      <Field label={t('Source instrument', 'Instrument source')} name="sourceInstrument" required />
                      <Field label={t('Named adopters (two or more, comma separated)', 'Adoptants nommés (deux ou plus, séparés par des virgules)')} name="approvers" required />
                      <Action type="submit" disabled={busy}>{t('Request adoption', 'Demander l’adoption')}</Action>
                    </Form>
                  )}
                  {rule.status === 'draft' && rule.adoptionRequestId && rule.adoptionStatus === 'satisfied' && (
                    <Action disabled={busy} onClick={() => write(`/api/governance/authority/rules/${rule.id}/activate`, { approvalRequestId: rule.adoptionRequestId }, (r) => r.rules.some((x) => x.id === rule.id && x.status === 'active'))}>
                      {t('Activate', 'Activer')}
                    </Action>
                  )}
                  {rule.status !== 'retired' && (
                    <Action disabled={busy} onClick={() => write(`/api/governance/authority/rules/${rule.id}/retire`, {}, (r) => r.rules.some((x) => x.id === rule.id && x.status === 'retired'))}>
                      {t('Retire', 'Retirer')}
                    </Action>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <details>
          <summary className="cursor-pointer text-sm font-medium">{t('Draft one rule', 'Rédiger une règle')}</summary>
          <Form busy={busy} onSubmit={(form) => {
            const mandateKind = optionalField(form, 'issuerMandateKind')
            write('/api/governance/authority/rules', {
              domain: z.enum(RULE_DOMAINS).parse(field(form, 'domain')),
              operation: z.enum(RULE_OPERATIONS).parse(field(form, 'operation')),
              issuerCapacities: form.getAll('issuerCapacities').map(String),
              ...(mandateKind ? { issuerMandateKind: mandateKind, issuerMandatePower: field(form, 'issuerMandatePower') } : {}),
              allowedPowers: list(field(form, 'allowedPowers')),
              maxTermDays: field(form, 'maxTermDays') ? Number(field(form, 'maxTermDays')) : null,
              requiresAcceptance: form.has('requiresAcceptance'),
              requiredIndependentApprovals: Number(field(form, 'requiredIndependentApprovals') || '0'),
            }, (r, answer) => Array.isArray(answer.ruleIds) && answer.ruleIds.every((id) => r.rules.some((x) => x.id === id && x.status === 'draft')))
          }}>
            <Select label={t('Domain', 'Domaine')} name="domain" required>{RULE_DOMAINS.map((d) => <option key={d} value={d}>{human(d)}</option>)}</Select>
            <Select label={t('Act', 'Acte')} name="operation" required>{RULE_OPERATIONS.map((d) => <option key={d} value={d}>{d}</option>)}</Select>
            <fieldset className="space-y-1"><legend className="text-sm">{t('Issuer capacities', 'Capacités de l’émetteur')}</legend>
              {CAPACITIES.map((c) => <Check key={c} label={human(c)} name="issuerCapacities" value={c} />)}
            </fieldset>
            <Select label={t('Issuer mandate kind (optional)', 'Type de mandat de l’émetteur (facultatif)')} name="issuerMandateKind">{MANDATE_KINDS.map((d) => <option key={d} value={d}>{human(d)}</option>)}</Select>
            <Field label={t('Issuer mandate power', 'Pouvoir du mandat de l’émetteur')} name="issuerMandatePower" />
            <Field label={t('Allowed powers (comma separated)', 'Pouvoirs permis (séparés par des virgules)')} name="allowedPowers" />
            <Field label={t('Maximum term in days', 'Durée maximale en jours')} name="maxTermDays" type="number" min={1} max={3650} />
            <Field label={t('Independent approvals required', 'Approbations indépendantes requises')} name="requiredIndependentApprovals" type="number" min={0} max={5} value={0} />
            <Check label={t('The holder must accept', 'Le titulaire doit accepter')} name="requiresAcceptance" />
            <Action type="submit" disabled={busy}>{t('Draft rule', 'Rédiger la règle')}</Action>
          </Form>
        </details>
      </Section>

      <Section id="authority-issue" title={t('Issue a mandate', 'Attribuer un mandat')}>
        <p className="text-sm">{t('Issuance is decided by the active rule. When the rule requires independent approval, request it first; the approved request is bound to this exact mandate.', 'L’attribution est tranchée par la règle active. Lorsque la règle exige une approbation indépendante, demandez-la d’abord; la demande approuvée est liée à ce mandat précis.')}</p>
        <Form busy={busy} onSubmit={(form) => {
          const fields = mandateFields(form)
          if (form.get('mode') === 'approval') {
            const id = crypto.randomUUID()
            void op.run(async (signal, accepted) => {
              const answer = await authorityRequest(`/api/governance/authority/mandates/${id}/approval-request`, z.object({ approvalRequestId: z.string().uuid() }).passthrough(), signal, post({ ...fields, namedApproverIds: list(field(form, 'approvers')) }))
              accepted()
              savePrepared([...prepared, { id, approvalRequestId: answer.approvalRequestId, fields }])
              const next = await load(signal)
              if (!next.approvals.some((a) => a.id === answer.approvalRequestId)) throw new Error(t('The approval request was not read back.', 'La demande d’approbation n’a pas été relue.'))
            })
          } else {
            write('/api/governance/authority/mandates', fields, (r, answer) => r.instruments.some((x) => x.id === answer.mandateId))
          }
        }}>
          <Field label={t('Holder (principal id)', 'Titulaire (identifiant)')} name="holderUserId" required />
          <Select label={t('Kind', 'Type')} name="kind" required>{MANDATE_KINDS.map((d) => <option key={d} value={d}>{human(d)}</option>)}</Select>
          <Field label={t('Powers (comma separated)', 'Pouvoirs (séparés par des virgules)')} name="powers" required />
          <Field label={t('Bargaining unit ids in scope (optional)', 'Unités de négociation visées (facultatif)')} name="unitIds" />
          <Field label={t('Source instrument', 'Instrument source')} name="sourceInstrument" />
          <Area label={t('Justification', 'Justification')} name="justification" />
          <Field label={t('Effective from', 'En vigueur à compter du')} name="effectiveAt" type="datetime-local" required />
          <Field label={t('Expires at', 'Expire le')} name="expiresAt" type="datetime-local" required />
          <Field label={t('Named approvers for an approval request (optional)', 'Approbateurs nommés pour une demande d’approbation (facultatif)')} name="approvers" />
          <Select label={t('Action', 'Action')} name="mode" required defaultValue="issue">
            <option value="issue">{t('Issue now', 'Attribuer maintenant')}</option>
            <option value="approval">{t('Request independent approval first', 'Demander d’abord une approbation indépendante')}</option>
          </Select>
          <Action type="submit" disabled={busy}>{t('Submit', 'Soumettre')}</Action>
        </Form>
        {prepared.length > 0 && (
          <ul className="space-y-2 text-sm">
            {prepared.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-2">
                <span>{human(p.fields.kind)} → {p.fields.holderUserId} · {t('approval', 'approbation')} <code>{p.approvalRequestId}</code></span>
                <Action disabled={busy} onClick={() => write('/api/governance/authority/mandates', { ...p.fields, id: p.id, approvalRequestId: p.approvalRequestId }, (r) => {
                  const ok = r.instruments.some((x) => x.id === p.id)
                  if (ok) savePrepared(prepared.filter((y) => y.id !== p.id))
                  return ok
                })}>{t('Issue with this approval', 'Attribuer avec cette approbation')}</Action>
                <Action disabled={busy} onClick={() => savePrepared(prepared.filter((y) => y.id !== p.id))}>{t('Forget', 'Oublier')}</Action>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section id="authority-delegation" title={t('Delegate office actions', 'Déléguer des actes de fonction')}>
        <Form busy={busy} onSubmit={(form) => write('/api/governance/authority/delegations', {
          delegateUserId: field(form, 'delegateUserId'),
          office: field(form, 'office'),
          actions: list(field(form, 'actions')),
          resourceTypes: form.getAll('resourceTypes').map(String),
          effectiveAt: instant(field(form, 'effectiveAt')),
          expiresAt: instant(field(form, 'expiresAt')),
          approvalRequestId: optionalField(form, 'approvalRequestId'),
        }, (r, answer) => r.instruments.some((x) => x.id === answer.delegationId))}>
          <Field label={t('Delegate (principal id)', 'Délégataire (identifiant)')} name="delegateUserId" required />
          <Field label={t('Office', 'Fonction')} name="office" required />
          <Field label={t('Actions (comma separated, e.g. case:read)', 'Actes (séparés par des virgules, p. ex. case:read)')} name="actions" required />
          <fieldset className="space-y-1"><legend className="text-sm">{t('Resource types', 'Types de ressources')}</legend>
            {RESOURCE_TYPES.map((c) => <Check key={c} label={human(c)} name="resourceTypes" value={c} />)}
          </fieldset>
          <Field label={t('Effective from', 'En vigueur à compter du')} name="effectiveAt" type="datetime-local" required />
          <Field label={t('Expires at', 'Expire le')} name="expiresAt" type="datetime-local" required />
          <Field label={t('Approval request id (when the rule requires one)', 'Demande d’approbation (si la règle l’exige)')} name="approvalRequestId" />
          <Action type="submit" disabled={busy}>{t('Delegate', 'Déléguer')}</Action>
        </Form>
      </Section>

      <Section id="authority-recusals" title={t('Recusals', 'Récusations')}>
        {register.recusals.length > 0 && (
          <ul className="space-y-2 text-sm">
            {register.recusals.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2">
                <span>{r.own ? t('You', 'Vous') : r.principalUserId} · {human(r.resourceType)} {r.resourceId} · {when(r.declaredAt)}{r.reason ? ` · ${r.reason}` : ''}{r.liftedAt ? ` · ${t('lifted', 'levée')} ${when(r.liftedAt)}` : ''}</span>
                {r.canLift && (
                  <Action disabled={busy} onClick={() => write(`/api/governance/authority/recusals/${r.id}/lift`, {}, (next) => !next.recusals.some((y) => y.id === r.id && !y.liftedAt))}>
                    {t('Lift recusal', 'Lever la récusation')}
                  </Action>
                )}
              </li>
            ))}
          </ul>
        )}
        <Form busy={busy} onSubmit={(form) => write('/api/governance/authority/recusals', {
          resourceType: z.enum(RECUSAL_RESOURCE_TYPES).parse(field(form, 'resourceType')),
          resourceId: field(form, 'resourceId'),
          reason: field(form, 'reason'),
        }, (r, answer) => r.recusals.some((x) => x.id === answer.recusalId))}>
          <Select label={t('Resource type', 'Type de ressource')} name="resourceType" required>{RECUSAL_RESOURCE_TYPES.map((d) => <option key={d} value={d}>{human(d)}</option>)}</Select>
          <Field label={t('Resource id', 'Identifiant de la ressource')} name="resourceId" required />
          <Area label={t('Reason', 'Motif')} name="reason" required />
          <Action type="submit" disabled={busy}>{t('Recuse myself', 'Me récuser')}</Action>
        </Form>
      </Section>

      <Section id="authority-succession" title={t('Office succession', 'Succession à une fonction')}>
        <p className="text-sm">{t('In one transaction the outgoing holder’s office mandates and issued delegations are revoked and the successor’s mandate is issued; if any step is refused, nothing changes.', 'En une seule transaction, les mandats de fonction et les délégations émises du titulaire sortant sont révoqués et le mandat du successeur est attribué; si une étape est refusée, rien ne change.')}</p>
        <Form busy={busy} onSubmit={(form) => write('/api/governance/authority/succession', {
          outgoingUserId: field(form, 'outgoingUserId'),
          incoming: {
            holderUserId: field(form, 'holderUserId'),
            powers: list(field(form, 'powers')),
            sourceInstrument: optionalField(form, 'sourceInstrument'),
            effectiveAt: instant(field(form, 'effectiveAt')),
            expiresAt: instant(field(form, 'expiresAt')),
            approvalRequestId: optionalField(form, 'approvalRequestId'),
          },
        })}>
          <Field label={t('Outgoing holder (principal id)', 'Titulaire sortant (identifiant)')} name="outgoingUserId" required />
          <Field label={t('Successor (principal id)', 'Successeur (identifiant)')} name="holderUserId" required />
          <Field label={t('Powers (comma separated)', 'Pouvoirs (séparés par des virgules)')} name="powers" required />
          <Field label={t('Source instrument', 'Instrument source')} name="sourceInstrument" />
          <Field label={t('Effective from', 'En vigueur à compter du')} name="effectiveAt" type="datetime-local" required />
          <Field label={t('Expires at', 'Expire le')} name="expiresAt" type="datetime-local" required />
          <Field label={t('Approval request id (when the rule requires one)', 'Demande d’approbation (si la règle l’exige)')} name="approvalRequestId" />
          <Action type="submit" disabled={busy}>{t('Install successor', 'Installer le successeur')}</Action>
        </Form>
      </Section>

      <Section id="authority-trusteeships" title={t('Trusteeships', 'Tutelles')}>
        {register.trusteeships.map((tr) => (
          <div key={tr.id} className="space-y-2 rounded border p-3 text-sm">
            <p><strong>{human(tr.state)}</strong> · {t('trustee', 'tuteur')} {tr.trusteeUserId} · {when(tr.effectiveAt)} → {when(tr.expiresAt)}</p>
            <p>{tr.reason} · {tr.sourceInstrument}</p>
            <p>{t('Suspended mandates', 'Mandats suspendus')}: {tr.suspendedMandateIds.join(', ') || '—'}</p>
            {tr.status === 'pending' && (
              <Action disabled={busy} onClick={() => write(`/api/governance/trusteeships/${tr.id}/activate`, {}, (r) => r.trusteeships.some((x) => x.id === tr.id && x.status === 'active'))}>
                {t('Activate (after approval)', 'Activer (après approbation)')}
              </Action>
            )}
            {tr.status === 'active' && !tr.endRequest && (
              <Form busy={busy} onSubmit={(form) => write(`/api/governance/trusteeships/${tr.id}/end-request`, { namedApproverIds: list(field(form, 'approvers')) }, (r) => r.trusteeships.some((x) => x.id === tr.id && x.endRequest))}>
                <Field label={t('Named approvers of the end (optional)', 'Approbateurs nommés de la fin (facultatif)')} name="approvers" />
                <Action type="submit" disabled={busy}>{t('Request end of trusteeship', 'Demander la fin de la tutelle')}</Action>
              </Form>
            )}
            {tr.status === 'active' && tr.endRequest?.status === 'satisfied' && (
              <Form busy={busy} onSubmit={(form) => {
                const restore = tr.suspendedMandateIds.filter((id) => form.get(`disposition.${id}`) === 'restore')
                const revoke = tr.suspendedMandateIds.filter((id) => form.get(`disposition.${id}`) === 'revoke')
                write(`/api/governance/trusteeships/${tr.id}/end`, { approvalRequestId: tr.endRequest!.id, restore, revoke, reason: field(form, 'reason') }, (r) => r.trusteeships.some((x) => x.id === tr.id && x.status === 'ended'))
              }}>
                {tr.suspendedMandateIds.map((id) => (
                  <Select key={id} label={`${t('Disposition of mandate', 'Sort du mandat')} ${id}`} name={`disposition.${id}`} required>
                    <option value="restore">{t('Restore', 'Rétablir')}</option>
                    <option value="revoke">{t('Revoke', 'Révoquer')}</option>
                  </Select>
                ))}
                <Area label={t('Reason for ending', 'Motif de la fin')} name="reason" required />
                <Action type="submit" disabled={busy}>{t('End trusteeship', 'Mettre fin à la tutelle')}</Action>
              </Form>
            )}
          </div>
        ))}
        <details>
          <summary className="cursor-pointer text-sm font-medium">{t('Propose a trusteeship', 'Proposer une tutelle')}</summary>
          <Form busy={busy} onSubmit={(form) => {
            const unitIds = list(field(form, 'unitIds'))
            write('/api/governance/trusteeships', {
              trusteeUserId: field(form, 'trusteeUserId'),
              scope: { powers: list(field(form, 'powers')), ...(unitIds.length ? { unitIds } : {}) },
              sourceInstrument: field(form, 'sourceInstrument'),
              reason: field(form, 'reason'),
              effectiveAt: instant(field(form, 'effectiveAt')),
              expiresAt: instant(field(form, 'expiresAt')),
              suspendMandateIds: list(field(form, 'suspendMandateIds')),
              namedApproverIds: list(field(form, 'approvers')),
            }, (r, answer) => r.trusteeships.some((x) => x.id === answer.trusteeshipId && x.status === 'pending'))
          }}>
            <Field label={t('Trustee (principal id)', 'Tuteur (identifiant)')} name="trusteeUserId" required />
            <Field label={t('Powers covered (comma separated)', 'Pouvoirs visés (séparés par des virgules)')} name="powers" required />
            <Field label={t('Bargaining unit ids (optional)', 'Unités de négociation (facultatif)')} name="unitIds" />
            <Field label={t('Source instrument', 'Instrument source')} name="sourceInstrument" required />
            <Area label={t('Reason', 'Motif')} name="reason" required />
            <Field label={t('Effective from', 'En vigueur à compter du')} name="effectiveAt" type="datetime-local" required />
            <Field label={t('Expires at', 'Expire le')} name="expiresAt" type="datetime-local" required />
            <Field label={t('Mandate ids to suspend (comma separated)', 'Mandats à suspendre (séparés par des virgules)')} name="suspendMandateIds" />
            <Field label={t('Named approvers (optional)', 'Approbateurs nommés (facultatif)')} name="approvers" />
            <Action type="submit" disabled={busy}>{t('Propose', 'Proposer')}</Action>
          </Form>
        </details>
      </Section>

      <Section id="authority-instruments-versions" title={t('Policies and authorized interpretations', 'Politiques et interprétations autorisées')}>
        <p className="text-sm">{t('Versions are append-only. A new version stays pending until its bound approval is satisfied; the earlier approved version remains the one in force and is never rewritten.', 'Les versions s’ajoutent sans jamais être réécrites. Une nouvelle version reste en attente jusqu’à ce que son approbation soit accordée; la version approuvée antérieure demeure en vigueur.')}</p>
        <Form busy={op.busy} onSubmit={(form) => {
          const kind = z.enum(INSTRUMENT_KINDS).parse(field(form, 'kind'))
          const key = field(form, 'key')
          void op.run(async (signal) => {
            setHistory(await authorityRequest(`/api/governance/instruments/${kind}/${encodeURIComponent(key)}/versions`, InstrumentHistoryView, signal))
          }, true)
        }}>
          <Select label={t('Kind', 'Type')} name="kind" required>{INSTRUMENT_KINDS.map((d) => <option key={d} value={d}>{d === 'policy' ? t('Policy', 'Politique') : t('Interpretation', 'Interprétation')}</option>)}</Select>
          <Field label={t('Key (lowercase, e.g. leave-policy)', 'Clé (minuscules, p. ex. leave-policy)')} name="key" required pattern="[a-z0-9][a-z0-9_.\-]{0,99}" />
          <Action type="submit" disabled={op.busy}>{t('Open history', 'Ouvrir l’historique')}</Action>
        </Form>
        {history && (
          <div className="space-y-2 text-sm">
            <p>{t('In force', 'En vigueur')}: {history.current ? `v${history.current.version} · ${when(history.current.approvedAt)}` : t('none approved', 'aucune approuvée')}</p>
            <ol className="list-decimal pl-6">
              {history.versions.map((v) => (
                <li key={v.id}>
                  v{v.version} · {v.approvedAt ? `${t('approved', 'approuvée')} ${when(v.approvedAt)}` : t('pending', 'en attente')} · {v.contentSha256.slice(0, 12)}
                  {!v.approvedAt && history.pending.some((p) => p.id === v.id) && (
                    <Action disabled={busy} onClick={() => void op.run(async (signal, accepted) => {
                      await authorityRequest(`/api/governance/instruments/${history.kind}/${history.key}/versions/${v.id}/approve`, Written, signal, post({}))
                      accepted()
                      const next = await authorityRequest(`/api/governance/instruments/${history.kind}/${history.key}/versions`, InstrumentHistoryView, signal)
                      setHistory(next)
                      if (next.current?.id !== v.id) throw new Error(t('The approved version was not read back.', 'La version approuvée n’a pas été relue.'))
                    })}>{t('Put in force (after approval)', 'Mettre en vigueur (après approbation)')}</Action>
                  )}
                </li>
              ))}
            </ol>
            <Form busy={busy} onSubmit={(form) => void op.run(async (signal, accepted) => {
              const content = z.record(z.string(), z.unknown()).parse(JSON.parse(field(form, 'content') || 'null'))
              await authorityRequest(`/api/governance/instruments/${history.kind}/${history.key}/versions`, Written, signal, post({
                content, sourceInstrument: optionalField(form, 'sourceInstrument'), namedApproverIds: list(field(form, 'approvers')),
              }))
              accepted()
              const next = await authorityRequest(`/api/governance/instruments/${history.kind}/${history.key}/versions`, InstrumentHistoryView, signal)
              setHistory(next)
              if (next.versions.length !== history.versions.length + 1) throw new Error(t('The new version was not read back.', 'La nouvelle version n’a pas été relue.'))
            })}>
              <Area label={t('Content (JSON object)', 'Contenu (objet JSON)')} name="content" required />
              <Field label={t('Source instrument', 'Instrument source')} name="sourceInstrument" />
              <Field label={t('Named approvers (optional)', 'Approbateurs nommés (facultatif)')} name="approvers" />
              <Action type="submit" disabled={busy}>{t('Append version', 'Ajouter une version')}</Action>
            </Form>
          </div>
        )}
      </Section>

      <Section id="authority-stewards" title={t('Steward appointments', 'Nominations de délégués syndicaux')}>
        {register.stewards === null ? (
          <p className="text-sm">{t('The steward directory could not be read.', 'Le répertoire des délégués n’a pas pu être lu.')}</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {register.stewards.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-2">
                <span>{s.stewardId} · {human(s.stewardType)} · {human(s.status)} · {s.startDate} → {s.endDate ?? '—'}</span>
                {s.status === 'pending_approval' && (
                  <Action disabled={busy} onClick={() => write(`/api/stewards/${s.id}/activate`, {}, (r) => r.stewards?.some((x) => x.id === s.id && x.status === 'active') ?? false)}>
                    {t('Activate (after approval)', 'Activer (après approbation)')}
                  </Action>
                )}
                {(s.status === 'active' || s.status === 'pending_approval') && (
                  <Form busy={busy} onSubmit={(form) => write(`/api/stewards/${s.id}/end`, { reason: field(form, 'reason') }, (r) => r.stewards?.some((x) => x.id === s.id && x.status !== 'active' && x.status !== 'pending_approval') ?? true)}>
                    <Field label={t('Reason to end', 'Motif de la fin')} name="reason" required />
                    <Action type="submit" disabled={busy}>{t('End appointment', 'Mettre fin à la nomination')}</Action>
                  </Form>
                )}
              </li>
            ))}
          </ul>
        )}
        <details>
          <summary className="cursor-pointer text-sm font-medium">{t('Propose a steward appointment', 'Proposer une nomination')}</summary>
          <Form busy={busy} onSubmit={(form) => write('/api/stewards', {
            stewardUserId: field(form, 'stewardUserId'),
            stewardType: z.enum(STEWARD_TYPES).parse(field(form, 'stewardType')),
            unitId: optionalField(form, 'unitId'),
            area: optionalField(form, 'area'),
            startDate: field(form, 'startDate'),
            endDate: field(form, 'endDate'),
            isInterim: form.has('isInterim'),
            namedApproverIds: list(field(form, 'approvers')),
          }, (r, answer) => r.stewards?.some((x) => x.id === answer.assignmentId) ?? true)}>
            <Field label={t('Steward (principal id)', 'Délégué (identifiant)')} name="stewardUserId" required />
            <Select label={t('Type', 'Type')} name="stewardType" required>{STEWARD_TYPES.map((d) => <option key={d} value={d}>{human(d)}</option>)}</Select>
            <Field label={t('Bargaining unit id (optional)', 'Unité de négociation (facultatif)')} name="unitId" />
            <Field label={t('Area (optional)', 'Secteur (facultatif)')} name="area" />
            <Field label={t('Start date', 'Date de début')} name="startDate" type="date" required />
            <Field label={t('End date', 'Date de fin')} name="endDate" type="date" required />
            <Check label={t('Interim appointment', 'Nomination intérimaire')} name="isInterim" />
            <Field label={t('Named approvers (optional)', 'Approbateurs nommés (facultatif)')} name="approvers" />
            <Action type="submit" disabled={busy}>{t('Propose appointment', 'Proposer la nomination')}</Action>
          </Form>
        </details>
      </Section>
    </div>
  )
}
