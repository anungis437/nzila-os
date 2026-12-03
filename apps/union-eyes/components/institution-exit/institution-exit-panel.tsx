'use client'
import { useEffect, useRef, useState } from 'react'
import { useOrganizationId } from '@/contexts/organization-context'
import { institutionExitInput } from '@/lib/institution-exit/contract'
import {
  fetchInstitutionExit,
  listInstitutionExits,
  loadPendingInstitutionExit,
  submitInstitutionExit,
  type ExitIdentity,
  type InstitutionExitView,
  type PendingInstitutionExit,
} from '@/lib/institution-exit/client'
const COPY = {
  en: {
    title: 'Organization exit: request and blocked requirements',
    boundary:
      'This page records your own request and verified metadata receipts. Declared objects are unverified references, not an inventory of the organization. It does not read another organization’s content, authorize deletion or verify an external transfer.',
    blocked:
      'Exit remains blocked. Controller authority and retention requirements have not been adopted, legal holds are unverified, and whole-organization coverage is unknown.',
    reason: 'Reason for the request',
    target: 'Target organization reference (metadata only)',
    reference: 'Optional object reference',
    kind: 'Reference type',
    id: 'Object ID',
    open: 'Record request',
    resume: 'Retry the saved operation',
    list: 'Your metadata requests',
    none: 'No requests in this page.',
    loading: 'Loading your request page…',
    refresh: 'Reload request page',
    more: 'Load more requests',
    read: 'Read verified receipt history',
    assess: 'Record current blocked assessment',
    checkpoint: 'Record recovery checkpoint',
    receipt: 'Attach my prior selected-case receipt',
    prior: 'Selected-case request ID',
    cancel: 'Cancel request',
    pending: 'An operation is saved. Retry it before starting a new one.',
    failed: 'The action could not be verified. Any saved operation is kept for retry.',
    saved: 'The request or receipt was recorded. Institutional exit remains blocked.',
    changed: 'The active organization changed. Reload to continue.',
    unavailable: 'Session storage is unavailable. No operation was sent.',
    unknown: 'Coverage unknown; organization completeness is not certified.',
    history: 'Verified metadata receipt history',
    observe: 'Check current case authority',
    unavailableScope: 'This resource family is not evaluated by this metadata workflow.',
    observedAllow:
      'Case read, internal and export authority was present at the recorded instant. Recheck before any content action.',
    observedDeny: 'This case reference was not available for this check.',
    notloaded: 'Receipt history has not been loaded.',
    cancelled: 'Cancelled',
    allblocked: 'Blocked',
    types: {
      primary_case: 'Primary case',
      formal_grievance: 'Formal grievance',
      document: 'Document',
      conversation: 'Conversation',
      account: 'Account',
      other_system: 'Other system',
    },
    blockers: {
      controller_authority_not_adopted: 'Controller authority is not adopted.',
      cross_resource_retention_not_adopted: 'Cross-resource retention policy is not adopted.',
      cross_resource_holds_not_verified: 'Cross-resource legal holds are not verified.',
      whole_institution_inventory_unknown: 'Whole-institution inventory is unknown.',
      external_transfer_not_verified: 'External transfer is not verified.',
      live_deletion_not_authorized: 'Live deletion is not authorized.',
    },
    observations: {
      assessment: 'Blocked assessment',
      recovery_checkpoint: 'Recovery checkpoint',
      prior_selected_case_self_receipt: 'Prior own selected-case receipt (partial coverage)',
      owned_synthetic_deletion_observation:
        'Owned synthetic deletion test observation (no live deletion)',
      case_authority_observation: 'Historical case authority observation (no content exported)',
    },
  },
  fr: {
    title: 'Sortie de l’organisation : demande et exigences bloquées',
    boundary:
      'Cette page conserve votre propre demande et les reçus de métadonnées vérifiés. Les objets déclarés sont des références non vérifiées, pas un inventaire de l’organisation. Elle ne lit pas le contenu d’une autre organisation, n’autorise aucune suppression et ne vérifie aucun transfert externe.',
    blocked:
      'La sortie demeure bloquée. L’autorité du responsable et les règles de conservation ne sont pas adoptées, les mises en suspens ne sont pas vérifiées et la couverture complète est inconnue.',
    reason: 'Motif de la demande',
    target: 'Référence de l’organisation visée (métadonnées seulement)',
    reference: 'Référence facultative d’un objet',
    kind: 'Type de référence',
    id: 'Identifiant de l’objet',
    open: 'Enregistrer la demande',
    resume: 'Réessayer l’opération sauvegardée',
    list: 'Vos demandes de métadonnées',
    none: 'Aucune demande dans cette page.',
    loading: 'Chargement de votre page de demandes…',
    refresh: 'Recharger la page des demandes',
    more: 'Charger d’autres demandes',
    read: 'Lire l’historique des reçus vérifiés',
    assess: 'Enregistrer l’évaluation bloquée actuelle',
    checkpoint: 'Enregistrer un point de reprise',
    receipt: 'Joindre mon reçu antérieur de dossiers sélectionnés',
    prior: 'Identifiant de la demande de dossiers sélectionnés',
    cancel: 'Annuler la demande',
    pending: 'Une opération est sauvegardée. Réessayez-la avant d’en commencer une autre.',
    failed:
      'L’action n’a pas pu être vérifiée. Toute opération sauvegardée est conservée pour une nouvelle tentative.',
    saved: 'La demande ou le reçu a été enregistré. La sortie de l’organisation demeure bloquée.',
    changed: 'L’organisation active a changé. Rechargez la page pour continuer.',
    unavailable: 'Le stockage de session est indisponible. Aucune opération n’a été envoyée.',
    unknown: 'Couverture inconnue; l’exhaustivité pour l’organisation n’est pas certifiée.',
    history: 'Historique vérifié des reçus de métadonnées',
    observe: 'Vérifier l’autorité actuelle sur le dossier',
    unavailableScope:
      'Cette famille de ressources n’est pas évaluée par ce processus de métadonnées.',
    observedAllow:
      'L’autorité de lecture, de lecture interne et d’export était présente à l’instant enregistré. Vérifiez-la de nouveau avant toute action sur le contenu.',
    observedDeny: 'Cette référence de dossier n’était pas disponible pour cette vérification.',
    notloaded: 'L’historique des reçus n’a pas été chargé.',
    cancelled: 'Annulée',
    allblocked: 'Bloquée',
    types: {
      primary_case: 'Dossier primaire',
      formal_grievance: 'Grief formel',
      document: 'Document',
      conversation: 'Conversation',
      account: 'Compte',
      other_system: 'Autre système',
    },
    blockers: {
      controller_authority_not_adopted: 'L’autorité du responsable n’est pas adoptée.',
      cross_resource_retention_not_adopted:
        'La politique de conservation entre ressources n’est pas adoptée.',
      cross_resource_holds_not_verified:
        'Les mises en suspens entre ressources ne sont pas vérifiées.',
      whole_institution_inventory_unknown: 'L’inventaire complet de l’institution est inconnu.',
      external_transfer_not_verified: 'Le transfert externe n’est pas vérifié.',
      live_deletion_not_authorized: 'La suppression des données réelles n’est pas autorisée.',
    },
    observations: {
      assessment: 'Évaluation bloquée',
      recovery_checkpoint: 'Point de reprise',
      prior_selected_case_self_receipt:
        'Reçu personnel antérieur de dossiers sélectionnés (couverture partielle)',
      owned_synthetic_deletion_observation:
        'Observation de suppression synthétique contrôlée (aucune suppression réelle)',
      case_authority_observation:
        'Observation historique de l’autorité sur le dossier (aucun contenu exporté)',
    },
  },
} as const
type PanelProps = { identity: ExitIdentity; locale: 'en' | 'fr'; platformMetadata: boolean }
export function InstitutionExitPanel(props: PanelProps) {
  const active = useOrganizationId()
  if (active !== props.identity.organizationId)
    return <p role="alert">{COPY[props.locale].changed}</p>
  return (
    <BoundInstitutionExitPanel
      key={props.identity.organizationId + ':' + props.identity.userId + ':' + props.locale}
      {...props}
    />
  )
}
function BoundInstitutionExitPanel({ identity, locale, platformMetadata }: PanelProps) {
  const t = COPY[locale],
    valid = true
  const [rows, setRows] = useState<InstitutionExitView[]>([]),
    [listStatus, setListStatus] = useState<'loading' | 'loaded' | 'failed'>('loading'),
    [cursor, setCursor] = useState<{ at: string; id: string } | null>(null),
    [reason, setReason] = useState(''),
    [target, setTarget] = useState(identity.organizationId),
    [kind, setKind] = useState<keyof typeof t.types>('primary_case'),
    [objectId, setObjectId] = useState(''),
    [prior, setPrior] = useState(''),
    [pending, setPending] = useState<PendingInstitutionExit | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('')
  const controller = useRef<AbortController | null>(null)
  useEffect(() => {
    const c = new AbortController()
    controller.current?.abort()
    controller.current = c
    if (valid) {
      void Promise.resolve()
        .then(() => loadPendingInstitutionExit(sessionStorage, identity))
        .then((value) => {
          if (!c.signal.aborted) setPending(value)
        })
        .catch(() => {
          if (!c.signal.aborted) setError(t.unavailable)
        })
      void listInstitutionExits(identity, c.signal)
        .then((page) => {
          if (!c.signal.aborted) {
            setRows(page.items)
            setCursor(page.nextCursor)
            setListStatus('loaded')
          }
        })
        .catch(() => {
          if (!c.signal.aborted) {
            setError(t.failed)
            setListStatus('failed')
          }
        })
    }
    return () => c.abort()
  }, [identity, valid, t.failed, t.unavailable])
  function upsert(row: InstitutionExitView) {
    setRows((old) =>
      old.some((x) => x.id === row.id)
        ? old.map((x) => (x.id === row.id ? row : x))
        : [row, ...old],
    )
  }
  async function run(work: (signal: AbortSignal) => Promise<void>) {
    if (!valid || busy) return
    const c = new AbortController()
    controller.current?.abort()
    controller.current = c
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await work(c.signal)
    } catch {
      if (!c.signal.aborted) setError(t.failed)
    } finally {
      if (!c.signal.aborted) setBusy(false)
    }
  }
  function send(value: PendingInstitutionExit) {
    void run(async (signal) => {
      // submit persists and reads back this exact operation before any network request.
      try {
        const result = await submitInstitutionExit(sessionStorage, identity, value, signal)
        if (!signal.aborted) {
          upsert(result)
          setPending(loadPendingInstitutionExit(sessionStorage, identity))
          setMessage(t.saved)
        }
      } finally {
        if (!signal.aborted) {
          try {
            setPending(loadPendingInstitutionExit(sessionStorage, identity))
          } catch {
            setError(t.unavailable)
          }
        }
      }
    })
  }
  const action = (name: 'assess' | 'checkpoint' | 'cancel', id: string) =>
    send({ action: name, id, body: { operationId: crypto.randomUUID() } })
  function observeDeclared(
    row: InstitutionExitView,
    ref: InstitutionExitView['declaredObjects'][number],
  ) {
    if (ref.kind === 'primary_case' || ref.kind === 'formal_grievance')
      send({
        action: 'observe-case',
        id: row.id,
        body: { operationId: crypto.randomUUID(), kind: ref.kind, id: ref.id },
      })
  }
  const button = 'min-h-11 rounded-md border px-3 py-2 text-sm disabled:opacity-50'
  return (
    <div className="mx-auto max-w-3xl space-y-5 p-4">
      <h1 className="text-2xl font-semibold">{t.title}</h1>
      <p>{t.boundary}</p>
      <p className="rounded border p-3">{t.blocked}</p>
      {!valid && <p role="alert">{t.changed}</p>}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {pending && (
        <div className="rounded border p-3">
          <p>{t.pending}</p>
          <button
            type="button"
            className={button}
            disabled={!valid || busy || listStatus === 'loading'}
            onClick={() => send(pending)}
          >
            {t.resume}
          </button>
        </div>
      )}
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (pending || !valid || busy) return
          try {
            send({
              action: 'open',
              body: institutionExitInput.parse({
                operationId: crypto.randomUUID(),
                targetOrganizationId: platformMetadata ? target : identity.organizationId,
                reason,
                declaredObjects: objectId ? [{ kind, id: objectId.trim() }] : [],
              }),
            })
          } catch {
            setError(t.failed)
          }
        }}
      >
        <label className="block">
          {t.reason}
          <textarea
            required
            maxLength={1000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="block w-full rounded border p-2"
            disabled={!valid || busy || !!pending}
          />
        </label>
        {platformMetadata && (
          <label className="block">
            {t.target}
            <input
              required
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              className="block w-full rounded border p-2"
              disabled={!valid || busy || !!pending}
            />
          </label>
        )}
        <fieldset disabled={!valid || busy || !!pending} className="rounded border p-3">
          <legend>{t.reference}</legend>
          <label>
            {t.kind}
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value as typeof kind)}
              className="m-2 min-h-11 border"
            >
              {Object.entries(t.types).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            {t.id}
            <input
              value={objectId}
              onChange={(e) => setObjectId(e.target.value)}
              className="block w-full rounded border p-2"
            />
          </label>
        </fieldset>
        <button
          className={button}
          disabled={!valid || busy || !!pending || !reason.trim() || listStatus === 'loading'}
        >
          {t.open}
        </button>
      </form>
      <section className="space-y-3">
        <h2 className="text-xl font-semibold">{t.list}</h2>
        {valid && listStatus === 'loading' && <p role="status">{t.loading}</p>}
        {listStatus === 'loaded' && !rows.length && <p>{t.none}</p>}
        {listStatus === 'failed' && (
          <button
            type="button"
            className={button}
            disabled={!valid || busy}
            onClick={() =>
              void run(async (signal) => {
                const page = await listInstitutionExits(identity, signal)
                if (!signal.aborted) {
                  setRows(page.items)
                  setCursor(page.nextCursor)
                  setListStatus('loaded')
                }
              })
            }
          >
            {t.refresh}
          </button>
        )}
        {rows.map((row) => (
          <article key={row.id} className="space-y-3 rounded border p-3">
            <h3 className="font-semibold">{row.reason}</h3>
            <p>
              {row.phase === 'cancelled' ? t.cancelled : t.allblocked} — {t.unknown}
            </p>
            <p className="break-all">{row.id}</p>
            <ul className="space-y-2">
              {row.declaredObjects.map((ref) => (
                <li className="break-all" key={ref.kind + ':' + ref.id}>
                  {t.types[ref.kind]} — {ref.id}
                  {(ref.kind === 'primary_case' || ref.kind === 'formal_grievance') &&
                  !platformMetadata &&
                  row.phase === 'open' ? (
                    <button
                      type="button"
                      className={button}
                      disabled={busy || !!pending}
                      onClick={() => observeDeclared(row, ref)}
                    >
                      {t.observe}
                    </button>
                  ) : (
                    <p>{t.unavailableScope}</p>
                  )}
                </li>
              ))}
            </ul>
            <ul className="list-disc pl-5">
              {row.blockers.map((code) => (
                <li key={code}>{t.blockers[code]}</li>
              ))}
            </ul>
            <p>{row.receiptHistory === 'verified' ? t.history : t.notloaded}</p>
            {row.receipts && (
              <ol className="list-decimal pl-5">
                {row.receipts.map((receipt) => (
                  <li key={receipt.id}>
                    {t.observations[receipt.observation.kind]} — {receipt.recordedAt}
                    {receipt.observation.kind === 'case_authority_observation' && (
                      <p>
                        {receipt.observation.authority === 'present_at_checked_instant'
                          ? t.observedAllow
                          : t.observedDeny}{' '}
                        — {receipt.observation.checkedAt}
                      </p>
                    )}
                  </li>
                ))}
              </ol>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={button}
                disabled={!valid || busy}
                onClick={() =>
                  void run(async (signal) => {
                    const result = await fetchInstitutionExit(identity, row.id, signal)
                    if (!signal.aborted) upsert(result)
                  })
                }
              >
                {t.read}
              </button>
              {row.phase === 'open' && (
                <>
                  <button
                    type="button"
                    className={button}
                    disabled={!valid || busy || !!pending}
                    onClick={() => action('assess', row.id)}
                  >
                    {t.assess}
                  </button>
                  <button
                    type="button"
                    className={button}
                    disabled={!valid || busy || !!pending}
                    onClick={() => action('checkpoint', row.id)}
                  >
                    {t.checkpoint}
                  </button>
                  <button
                    type="button"
                    className={button}
                    disabled={!valid || busy || !!pending}
                    onClick={() => action('cancel', row.id)}
                  >
                    {t.cancel}
                  </button>
                </>
              )}
            </div>
            {!platformMetadata && row.phase === 'open' && (
              <div>
                <label className="block">
                  {t.prior}
                  <input
                    value={prior}
                    onChange={(e) => setPrior(e.target.value)}
                    className="block w-full rounded border p-2"
                    disabled={!valid || busy || !!pending}
                  />
                </label>
                <button
                  type="button"
                  className={button}
                  disabled={!valid || busy || !!pending || !prior.trim()}
                  onClick={() =>
                    send({
                      action: 'selected-receipt',
                      id: row.id,
                      body: {
                        operationId: crypto.randomUUID(),
                        selectedCaseRequestId: prior.trim(),
                      },
                    })
                  }
                >
                  {t.receipt}
                </button>
              </div>
            )}
          </article>
        ))}
        {cursor && (
          <button
            type="button"
            className={button}
            disabled={!valid || busy}
            onClick={() =>
              void run(async (signal) => {
                const page = await listInstitutionExits(identity, signal, cursor)
                if (!signal.aborted) {
                  setRows((old) => [
                    ...old,
                    ...page.items.filter((row) => !old.some((x) => x.id === row.id)),
                  ])
                  setCursor(page.nextCursor)
                }
              })
            }
          >
            {t.more}
          </button>
        )}
      </section>
    </div>
  )
}
