'use client'
import {z} from 'zod'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useLocale } from 'next-intl'
import Link from 'next/link'
import { useOrganizationId } from '@/lib/hooks/use-organization'
import { Button } from '@/components/ui/button'
import {
  factKinds,
  factCommandSchema,
  transferActionSchema,
  transferRequestSchema,
  factValues,
  type FactKind,
  type LifecycleView,
  type TransferEvent,
} from '@/lib/membership/lifecycle/contract'
import {
  readLifecycle,
  readTransfers,
  verifyMembershipCommand,
  MembershipClientError,
  type PendingMembershipCommand,
  type TransferView,
} from '@/lib/membership/lifecycle/client'
const directoryPageSchema=z.object({data:z.array(z.object({id:z.uuid(),name:z.string()}))})
const problemMessages: Record<string, [string, string]> = {
  lifecycle_refused: [
    'The command was refused. Reload the record and review its requirements before trying again.',
    'La commande a été refusée. Rechargez le dossier et examinez ses exigences avant de réessayer.',
  ],
  transfer_refused: [
    'The command was refused. Reload the record and review its requirements before trying again.',
    'La commande a été refusée. Rechargez le dossier et examinez ses exigences avant de réessayer.',
  ],
  lifecycle_load: [
    'Membership records could not be loaded. Retry.',
    'Les dossiers d’adhésion n’ont pas pu être chargés. Réessayez.',
  ],
  lifecycle_read: [
    'Membership records could not be read. Retry.',
    'Les dossiers d’adhésion n’ont pas pu être lus. Réessayez.',
  ],
  lifecycle_invalid: [
    'Choose valid dates, a state and a source reference.',
    'Choisissez des dates valides, un état et une référence source.',
  ],
  lifecycle_unconfirmed: [
    'The result is unconfirmed. Retry verification of the same command.',
    'Le résultat n’est pas confirmé. Réessayez la vérification de la même commande.',
  ],
  lifecycle_dates: [
    'Choose valid dates and a source reference.',
    'Choisissez des dates valides et une référence source.',
  ],
  transfer_load: ['Transfers could not be read.', 'Les transferts n’ont pas pu être lus.'],
  transfer_directory: [
    'Destination organizations could not be read. Reload before choosing a destination.',
    'Les organisations de destination n’ont pas pu être lues. Rechargez avant de choisir une destination.',
  ],
  transfer_invalid: [
    'Choose valid transfer details and evidence references.',
    'Choisissez des renseignements de transfert et des références de preuve valides.',
  ],
  transfer_unconfirmed: [
    'The transfer result is unconfirmed. Retry the same command. Onboarding or source authority review may still be required.',
    'Le résultat du transfert n’est pas confirmé. Réessayez la même commande. L’intégration ou l’examen des pouvoirs à l’origine peut encore être requis.',
  ],
  transfer_details: [
    'Choose valid transfer details.',
    'Choisissez des renseignements de transfert valides.',
  ],
  transfer_reload: ['Reload failed.', 'Échec du rechargement.'],
}
function problemText(code: string, fr: boolean) {
  return problemMessages[code]?.[fr ? 1 : 0] ?? code
}
const inputClass = 'w-full rounded border p-2'
const names: Record<string, [string, string]> = {
  represented_worker: ['Represented worker', 'Personne représentée'],
  membership_card: ['Membership card evidence', 'Preuve de carte de membre'],
  standing: ['Union standing', 'Statut syndical'],
  representation_rights: ['Representation rights', 'Droits de représentation'],
  democratic_rights: ['Democratic rights evidence', 'Preuve de droits démocratiques'],
  membership_status: ['Membership status', 'Situation d’adhésion'],
  represented: ['Represented', 'Représentée'],
  not_represented: ['Not represented', 'Non représentée'],
  unknown: ['Unknown', 'Inconnue'],
  recorded: ['Recorded', 'Consignée'],
  not_recorded: ['Not recorded', 'Non consignée'],
  withdrawn: ['Withdrawn', 'Retirée'],
  in_standing: ['In standing', 'En règle'],
  exception_recorded: ['Documented exception', 'Exception documentée'],
  not_in_standing: ['Not in standing', 'Pas en règle'],
  restricted: ['Restricted', 'Restreinte'],
  requires_review: ['Review required', 'Examen requis'],
  pending: ['Pending', 'En attente'],
  active: ['Active', 'Active'],
  on_leave: ['On leave', 'En congé'],
  suspended: ['Suspended', 'Suspendue'],
  inactive: ['Inactive', 'Inactive'],
  retired: ['Retired', 'Retraitée'],
  requested: [
    'Destination onboarding and source review pending',
    'Intégration à destination et examen à l’origine en attente',
  ],
  destination_confirmed: ['Verify destination membership', 'Vérifier l’adhésion à destination'],
  source_reviewed: [
    'Record source authority review',
    'Consigner l’examen des pouvoirs à l’origine',
  ],
  completed: ['Record completed allocation', 'Consigner l’affectation terminée'],
  disputed: ['Record a dispute', 'Consigner une contestation'],
  appealed: ['Record an appeal', 'Consigner un appel'],
  resolved: ['Record the reviewed resolution', 'Consigner la résolution examinée'],
  cancelled: ['Cancel the request', 'Annuler la demande'],
}
const word = (key: string, fr: boolean) => names[key]?.[fr ? 1 : 0] ?? key
const dateValue = (raw: FormDataEntryValue | null) => {
  const d = new Date(String(raw))
  if (!Number.isFinite(d.getTime())) throw new Error('Invalid date')
  return d.toISOString()
}
function Failure({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="text-sm text-red-800">
      {children}
    </p>
  )
}
export function MemberLifecycleConsole({ memberId }: { memberId: string }) {
  const org = useOrganizationId()
  if (!org) return null
  return <LifecycleWorkspace key={`${org}:${memberId}`} memberId={memberId} organizationId={org} />
}
function LifecycleWorkspace({
  memberId,
  organizationId,
}: {
  memberId: string
  organizationId: string
}) {
  const fr = useLocale().startsWith('fr'),
    t = useCallback((en: string, frText: string) => (fr ? frText : en), [fr])
  const [view, setView] = useState<LifecycleView | null>(null),
    [unavailable, setUnavailable] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
    [facet, setFacet] = useState<FactKind>('represented_worker'),
    [pending, setPending] = useState<PendingMembershipCommand | null>(null),
    [page, setPage] = useState(1)
  const controller = useRef<AbortController | null>(null),
    url = `/api/members/${encodeURIComponent(memberId)}/lifecycle`
  useEffect(() => {
    const task = new AbortController()
    controller.current = task
    void readLifecycle(url, task.signal, organizationId)
      .then((v) => {
        if (!task.signal.aborted) setView(v)
      })
      .catch((e) => {
        if (task.signal.aborted) return
        if (e instanceof MembershipClientError && [403, 404].includes(e.status))
          setUnavailable(true)
        else setError('lifecycle_load')
      })
    return () => {
      task.abort()
      controller.current?.abort()
    }
  }, [url, organizationId])
  const load = async (nextPage = page) => {
    const task = new AbortController()
    controller.current?.abort()
    controller.current = task
    setError('')
    try {
      const v = await readLifecycle(url + '?page=' + nextPage, task.signal, organizationId)
      if (!task.signal.aborted) {
        setView(v)
        setPage(nextPage)
      }
      return v
    } catch (e) {
      if (!task.signal.aborted) setError('lifecycle_read')
      // This function is used only by reload/pagination controls; its visible failure state is the result.
    }
  }
  const execute = async (command: PendingMembershipCommand) => {
    if (busy) return
    if (!factCommandSchema.safeParse(command.body).success) {
      setError('lifecycle_invalid')
      return
    }
    const task = new AbortController()
    controller.current?.abort()
    controller.current = task
    setBusy(true)
    setPending(command)
    setError('')
    setNotice('')
    try {
      await verifyMembershipCommand(
        command,
        task.signal,
        async () => {
          const v = await readLifecycle(url, task.signal, organizationId)
          if (!task.signal.aborted) setView(v)
          return v.history
        },
        (id) => {
          if (!task.signal.aborted) setPending({ ...command, acceptedId: id })
        },
      )
      if (!task.signal.aborted) {
        setPending(null)
        setPage(1)
        setNotice('verified')
      }
    } catch (error) {
      if (!task.signal.aborted) {
        if (error instanceof MembershipClientError && error.commandRejected) {
          setPending(null)
          setView(null)
          setError('lifecycle_refused')
        } else setError('lifecycle_unconfirmed')
      }
    } finally {
      if (!task.signal.aborted) setBusy(false)
    }
  }
  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!view?.canManage || pending || busy) return
    const f = new FormData(e.currentTarget)
    try {
      const body = {
        operationId: crypto.randomUUID(),
        facet,
        value: String(f.get('value')),
        expectedRevision: view.headRevisions[facet] ?? 0,
        effectiveFrom: dateValue(f.get('effectiveFrom')),
        effectiveUntil: f.get('effectiveUntil') ? dateValue(f.get('effectiveUntil')) : null,
        reviewState: String(f.get('reviewState')),
        evidenceRef: String(f.get('evidenceRef')),
        note: String(f.get('note') ?? '').trim() || null,
      }
      void execute({ url, body })
    } catch {
      setError('lifecycle_dates')
    }
  }
  if (unavailable) return null
  return (
    <section
      aria-label={t('Membership facts and continuity', 'Faits d’adhésion et continuité')}
      className="space-y-4 rounded border p-4"
    >
      <h2 className="text-xl font-semibold">
        {t('Membership facts and continuity', 'Faits d’adhésion et continuité')}
      </h2>
      <p>
        {t(
          'Membership, representation and portal access are separate. A retirement, standing or transfer record does not grant or remove account, case, office, voting or bargaining authority.',
          'L’adhésion, la représentation et l’accès au portail sont distincts. Une retraite, un statut syndical ou un transfert consigné n’accorde ni ne retire l’accès au compte, aux dossiers, aux fonctions, au vote ou à la négociation.',
        )}
      </p>
      {error && <Failure>{problemText(error, fr)}</Failure>}
      {notice && (
        <p role="status">
          {t(
            'Recorded and independently verified.',
            'Consigné et vérifié par une lecture indépendante.',
          )}
        </p>
      )}
      <Button type="button" disabled={busy} onClick={() => void load()}>
        {t('Reload records', 'Recharger les dossiers')}
      </Button>
      {!view && !error && (
        <p role="status">
          {t('Loading membership records…', 'Chargement des dossiers d’adhésion…')}
        </p>
      )}
      {view && (
        <>
          <dl className="grid gap-3 sm:grid-cols-2">
            {factKinds.map((kind) => {
              const fact = view.current.find((x) => x.facet === kind)
              return (
                <div key={kind}>
                  <dt className="font-medium">{word(kind, fr)}</dt>
                  <dd>
                    {fact
                      ? word(
                          fact.reviewState === 'requires_review' ? 'requires_review' : fact.value,
                          fr,
                        )
                      : word('unknown', fr)}
                    {fact && (
                      <span className="block text-sm">
                        {t('Effective', 'En vigueur')}{' '}
                        {new Date(fact.effectiveFrom).toLocaleString(fr ? 'fr-CA' : 'en-CA')} ·{' '}
                        {fact.evidenceRef}
                      </span>
                    )}
                  </dd>
                </div>
              )
            })}
          </dl>
          {view.scheduled.length > 0 && (
            <details>
              <summary>{t('Scheduled changes', 'Modifications à venir')}</summary>
              <ul>
                {view.scheduled.map((x) => (
                  <li key={x.id}>
                    {word(x.facet, fr)}: {word(x.value, fr)} ·{' '}
                    {new Date(x.effectiveFrom).toLocaleString()}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {view.canManage && (
            <form onSubmit={save} className="space-y-3">
              <h3 className="font-semibold">
                {t('Record a sourced fact', 'Consigner un fait sourcé')}
              </h3>
              <fieldset disabled={busy || pending !== null} className="space-y-3">
                <label className="block">
                  {t('Fact', 'Fait')}
                  <select
                    className={inputClass}
                    value={facet}
                    onChange={(e) => setFacet(e.target.value as FactKind)}
                  >
                    {factKinds.map((x) => (
                      <option key={x} value={x}>
                        {word(x, fr)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  {t('Recorded state', 'État consigné')}
                  <select key={facet} name="value" className={inputClass}>
                    {factValues[facet].map((x) => (
                      <option key={x} value={x}>
                        {word(x, fr)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  {t('Review state', 'État de l’examen')}
                  <select name="reviewState" className={inputClass}>
                    <option value="requires_review">{word('requires_review', fr)}</option>
                    <option value="documented">
                      {t('Source reviewed and documented', 'Source examinée et documentée')}
                    </option>
                  </select>
                </label>
                <p className="text-sm">
                  {t(
                    'Dates and times use your device time zone. An expired fact becomes unknown; no payment or legal conclusion is inferred.',
                    'Les dates et heures utilisent le fuseau de votre appareil. Un fait expiré devient inconnu; aucune conclusion juridique ou de paiement n’est déduite.',
                  )}
                </p>
                <label className="block">
                  {t('Effective from', 'En vigueur à compter du')}
                  <input
                    className={inputClass}
                    name="effectiveFrom"
                    type="datetime-local"
                    required
                  />
                </label>
                <label className="block">
                  {t('Effective until (optional)', 'En vigueur jusqu’au (facultatif)')}
                  <input className={inputClass} name="effectiveUntil" type="datetime-local" />
                </label>
                <label className="block">
                  {t('Source or evidence reference', 'Référence source ou de preuve')}
                  <input className={inputClass} name="evidenceRef" required maxLength={200} />
                </label>
                <label className="block">
                  {t('Review note (optional)', 'Note d’examen (facultative)')}
                  <textarea className={inputClass} name="note" maxLength={2000} />
                </label>
                <Button type="submit">{t('Record fact', 'Consigner le fait')}</Button>
              </fieldset>
            </form>
          )}
          {pending && (
            <Button type="button" disabled={busy} onClick={() => void execute(pending)}>
              {t('Retry verification', 'Réessayer la vérification')}
            </Button>
          )}
          <details>
            <summary>{t('Retained fact history', 'Historique conservé des faits')}</summary>
            <ul className="space-y-2">
              {view.history.map((x) => (
                <li key={x.id}>
                  {word(x.facet, fr)} · {word(x.value, fr)} · {x.evidenceRef} ·{' '}
                  {new Date(x.recordedAt).toLocaleString()}
                </li>
              ))}
            </ul>
            <Button
              type="button"
              disabled={busy || page === 1}
              onClick={() => void load(page - 1)}
            >
              {t('Previous', 'Précédent')}
            </Button>
            <Button
              type="button"
              disabled={busy || !view.hasMore}
              onClick={() => void load(page + 1)}
            >
              {t('Next', 'Suivant')}
            </Button>
          </details>
          <MembershipTransferConsole memberId={memberId} memberUserId={view.memberUserId} />
        </>
      )}
    </section>
  )
}
export function MembershipTransferConsole(props: { memberId?: string; memberUserId?: string }) {
  const org = useOrganizationId()
  if (!org) return null
  return (
    <TransferWorkspace
      key={`${org}:${props.memberId ?? 'inbox'}`}
      organizationId={org}
      {...props}
    />
  )
}
function TransferWorkspace({
  organizationId,
  memberId,
  memberUserId,
}: {
  organizationId: string
  memberId?: string
  memberUserId?: string
}) {
  const locale = useLocale(),
    fr = locale.startsWith('fr'),
    t = useCallback((en: string, f: string) => (fr ? f : en), [fr])
  const [view, setView] = useState<TransferView | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [pending, setPending] = useState<PendingMembershipCommand | null>(null),
    [page, setPage] = useState(1),
    [refresh, setRefresh] = useState(0),
    [destinations, setDestinations] = useState<Array<{ id: string; name: string }>>([])
  const controller = useRef<AbortController | null>(null)
  useEffect(() => {
    const task = new AbortController()
    controller.current = task
    void readTransfers(organizationId, task.signal)
      .then((v) => {
        if (!task.signal.aborted) setView(v)
      })
      .catch(() => {
        if (!task.signal.aborted) setError('transfer_load')
      })
    if (memberId)
      void fetch('/api/organizations', { signal: task.signal, cache: 'no-store' })
        .then(async (r) => {
          const body: unknown = await r.json()
          const parsed=directoryPageSchema.safeParse(body)
          if (!r.ok || !parsed.success) throw Error('transfer_directory')
          const list = parsed.data.data.filter(x => x.id !== organizationId)
          if (!task.signal.aborted) setDestinations(list)
        })
        .catch(() => {
          if (!task.signal.aborted) setError('transfer_directory')
        })
    return () => {
      task.abort()
      controller.current?.abort()
    }
  }, [organizationId, memberId, refresh])
  const execute = async (command: PendingMembershipCommand) => {
    if (busy) return
    const schema =
      command.url === '/api/membership-transfers' ? transferRequestSchema : transferActionSchema
    if (!schema.safeParse(command.body).success) {
      setError('transfer_invalid')
      return
    }
    const task = new AbortController()
    controller.current?.abort()
    controller.current = task
    setPending(command)
    setBusy(true)
    setError('')
    try {
      await verifyMembershipCommand(
        command,
        task.signal,
        async () => {
          const v = await readTransfers(organizationId, task.signal)
          if (!task.signal.aborted) setView(v)
          return v.events
        },
        (id) => {
          if (!task.signal.aborted) setPending({ ...command, acceptedId: id })
        },
      )
      if (!task.signal.aborted) {
        setPending(null)
        setPage(1)
      }
    } catch (error) {
      if (!task.signal.aborted) {
        if (error instanceof MembershipClientError && error.commandRejected) {
          setPending(null)
          setView(null)
          setError('transfer_refused')
        } else setError('transfer_unconfirmed')
      }
    } finally {
      if (!task.signal.aborted) setBusy(false)
    }
  }
  const request = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!memberId || !view?.canManage || pending || busy) return
    const f = new FormData(e.currentTarget)
    try {
      void execute({
        url: '/api/membership-transfers',
        body: {
          operationId: crypto.randomUUID(),
          memberId,
          destinationOrganizationId: String(f.get('destination')),
          effectiveFrom: dateValue(f.get('effectiveFrom')),
          evidenceRef: String(f.get('evidenceRef')),
          consentEvidenceRef: String(f.get('consentEvidenceRef')),
          note: String(f.get('note') ?? '').trim() || null,
        },
      })
    } catch {
      setError('transfer_details')
    }
  }
  const events = (view?.events ?? []).filter(
    (x) => !memberUserId || x.memberUserId === memberUserId,
  )
  // Keep the highest revision, regardless of response page ordering.
  const heads = Object.values(
    events.reduce<Record<string, TransferEvent>>((a, e) => {
      if (!a[e.transferId] || a[e.transferId].revision < e.revision) a[e.transferId] = e
      return a
    }, {}),
  )
  const advance = (e: FormEvent<HTMLFormElement>, transfer: TransferEvent) => {
    e.preventDefault()
    if (pending || busy) return
    const f = new FormData(e.currentTarget)
    void execute({
      url: `/api/membership-transfers/${transfer.transferId}`,
      body: {
        operationId: crypto.randomUUID(),
        expectedRevision: transfer.revision,
        action: String(f.get('action')),
        evidenceRef: String(f.get('evidenceRef')),
        note: String(f.get('note') ?? '').trim() || null,
      },
    })
  }
  return (
    <section
      className="space-y-3 rounded border p-3"
      aria-label={t('Branch allocation and transfers', 'Affectation et transferts de section')}
    >
      <h3 className="text-lg font-semibold">
        {t('Branch allocation and transfers', 'Affectation et transferts de section')}
      </h3>
      <p>
        {t(
          'Cases and retained evidence stay with the originating organization. Destination membership must be independently accepted; source offices and assignments require their own review. This workflow does not change portal access.',
          'Les dossiers et les preuves conservées restent dans l’organisation d’origine. L’adhésion à destination doit être acceptée séparément; les fonctions et affectations à l’origine exigent leur propre examen. Ce parcours ne modifie pas l’accès au portail.',
        )}
      </p>
      {view?.canManage && (
        <p>
          <Link href={`/${locale}/dashboard/admin/members`} className="underline">
            {t(
              'Open the existing invitation workflow in the selected organization',
              'Ouvrir le parcours d’invitation existant dans l’organisation sélectionnée',
            )}
          </Link>
        </p>
      )}
      {error && <Failure>{problemText(error, fr)}</Failure>}
      <Button
        type="button"
        disabled={busy || pending !== null}
        onClick={() => {
          setError('')
          setRefresh((n) => n + 1)
        }}
      >
        {t('Reload transfer records', 'Recharger les transferts')}
      </Button>
      {pending && (
        <Button type="button" disabled={busy} onClick={() => void execute(pending)}>
          {t('Retry verification', 'Réessayer la vérification')}
        </Button>
      )}
      {memberId && view?.canManage && (
        <form onSubmit={request}>
          <fieldset disabled={busy || pending !== null} className="space-y-2">
            <h4 className="font-semibold">
              {t('Request a sourced transfer', 'Demander un transfert sourcé')}
            </h4>
            <label className="block">
              {t('Destination organization', 'Organisation de destination')}
              <select required name="destination" className={inputClass}>
                <option value="">
                  {t('Select a visible organization', 'Choisir une organisation visible')}
                </option>
                {destinations.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            </label>
            {destinations.length === 0 && (
              <p>
                {t(
                  'No authorized directory destination is visible in this context. Destination onboarding and administration remain required.',
                  'Aucune destination autorisée du répertoire n’est visible dans ce contexte. L’intégration et l’administration à destination restent requises.',
                )}
              </p>
            )}
            <label className="block">
              {t(
                'Effective date and time (device time zone)',
                'Date et heure d’effet (fuseau de l’appareil)',
              )}
              <input type="datetime-local" name="effectiveFrom" required className={inputClass} />
            </label>
            <label className="block">
              {t('Allocation decision reference', 'Référence de décision d’affectation')}
              <input name="evidenceRef" required maxLength={200} className={inputClass} />
            </label>
            <label className="block">
              {t(
                'Member consent evidence reference',
                'Référence de la preuve de consentement du membre',
              )}
              <input name="consentEvidenceRef" required maxLength={200} className={inputClass} />
            </label>
            <label className="block">
              {t('Note (optional)', 'Note (facultative)')}
              <textarea name="note" maxLength={2000} className={inputClass} />
            </label>
            <Button type="submit" disabled={!destinations.length}>
              {t('Request transfer', 'Demander le transfert')}
            </Button>
          </fieldset>
        </form>
      )}
      {view && heads.length === 0 && (
        <p>
          {t('No recorded transfers on this page.', 'Aucun transfert consigné sur cette page.')}
        </p>
      )}
      {heads.map((x) => {
        const actions = ['completed', 'cancelled'].includes(x.action)
          ? view?.canManage || x.memberUserId === view?.actorUserId
            ? ['disputed', 'appealed']
            : []
          : view?.canManage
            ? organizationId === x.sourceOrganizationId
              ? ['source_reviewed', 'resolved', 'cancelled', 'disputed', 'appealed']
              : ['destination_confirmed', 'completed', 'disputed', 'appealed']
            : x.memberUserId === view?.actorUserId
              ? ['disputed', 'appealed']
              : []
        return (
          <article key={x.transferId} className="space-y-2 rounded border p-3">
            <p>
              {t('Current recorded step', 'Étape actuellement consignée')}: {word(x.action, fr)} ·{' '}
              {new Date(x.effectiveFrom).toLocaleString(locale)}
            </p>
            <p>{x.evidenceRef}</p>
            {actions.length > 0 && (
              <form onSubmit={(e) => advance(e, x)}>
                <fieldset disabled={busy || pending !== null} className="space-y-2">
                  <label className="block">
                    {t('Next recorded action', 'Prochaine action consignée')}
                    <select name="action" className={inputClass}>
                      {actions.map((y) => (
                        <option key={y} value={y}>
                          {word(y, fr)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    {t('Review evidence reference', 'Référence de preuve d’examen')}
                    <input required name="evidenceRef" maxLength={200} className={inputClass} />
                  </label>
                  <label className="block">
                    {t('Review note (optional)', 'Note d’examen (facultative)')}
                    <textarea name="note" maxLength={2000} className={inputClass} />
                  </label>
                  <Button type="submit">
                    {t('Record and verify action', 'Consigner et vérifier l’action')}
                  </Button>
                </fieldset>
              </form>
            )}
            <details>
              <summary>
                {t('Retained transfer history', 'Historique conservé du transfert')}
              </summary>
              <ol>
                {events
                  .filter((e) => e.transferId === x.transferId)
                  .sort((a, b) => a.revision - b.revision)
                  .map((e) => (
                    <li key={e.id}>
                      {word(e.action, fr)} · {e.evidenceRef}
                    </li>
                  ))}
              </ol>
            </details>
          </article>
        )
      })}
      {view && (
        <div className="flex gap-2">
          <Button
            disabled={busy || page === 1}
            onClick={() => {
              const task = new AbortController()
              controller.current = task
              void readTransfers(organizationId, task.signal, page - 1)
                .then((v) => {
                  if (!task.signal.aborted) {
                    setView(v)
                    setPage(page - 1)
                  }
                })
                .catch(() => setError('transfer_reload'))
            }}
          >
            {t('Previous', 'Précédent')}
          </Button>
          <Button
            disabled={busy || !view.hasMore}
            onClick={() => {
              const task = new AbortController()
              controller.current = task
              void readTransfers(organizationId, task.signal, page + 1)
                .then((v) => {
                  if (!task.signal.aborted) {
                    setView(v)
                    setPage(page + 1)
                  }
                })
                .catch(() => setError('transfer_reload'))
            }}
          >
            {t('Next', 'Suivant')}
          </Button>
        </div>
      )}
    </section>
  )
}
