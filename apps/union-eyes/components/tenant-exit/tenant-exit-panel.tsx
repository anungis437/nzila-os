'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useOrganizationId } from '@/contexts/organization-context'
import {
  readExitRequestView,
  verifyExitDownload,
  type ExitRequestView,
} from '@/lib/tenant-exit/client'
import { tenantExitRequestSchema, type TenantExitRequestInput } from '@/lib/tenant-exit/contract'
const COPY = {
  en: {
    title: 'Export selected case records',
    boundary:
      'This export contains selected case fields, member and staff notes, and audit summaries you are currently allowed to export. It excludes attachments, member identity, restricted note categories and other omitted fields. It does not export the whole organization or close its account.',
    policy:
      'Organization-wide exit and deletion are blocked: adopted controller, retention and hold requirements have not been verified. No records will be deleted.',
    cases: 'Cases available to you',
    reason: 'Reason for this export',
    create: 'Record request',
    resume: 'Resume saved request',
    prepare: 'Prepare selected records',
    download: 'Download and verify',
    confirm: 'I saved this verified file',
    cancel: 'Cancel request',
    more: 'Load more',
    history: 'Your requests',
    empty: 'No eligible cases in this page. Load more if available.',
    none: 'No requests yet.',
    failed: 'This action could not be completed. Your saved request is kept for a safe retry.',
    saved:
      'Request recorded. Current access will be checked again before preparing or downloading.',
    verified: 'File verified. Save it before confirming below.',
    receipt:
      'Download acknowledged. This confirms your own receipt of this file, not an institution-wide transfer.',
    storage: 'Session storage is unavailable. No request was sent.',
    selected: 'selected (maximum 10)',
    requested: 'Requested',
    partial_ready: 'Export recorded; verification required',
    blocked: 'Blocked',
    transfer_recorded: 'Download acknowledged',
    cancelled: 'Cancelled',
    changed: 'The active organization changed. Reload this page to continue.',
    missing: 'Some selected cases were unavailable for export. Coverage remains partial.',
  },
  fr: {
    title: 'Exporter les dossiers sélectionnés',
    boundary:
      'Cet export contient les champs sélectionnés, les notes de membre et du personnel et les sommaires d’audit que vous pouvez actuellement exporter. Les pièces jointes, l’identité du membre, les catégories de notes restreintes et d’autres champs en sont exclus. Il n’exporte pas toute l’organisation et ne ferme pas son compte.',
    policy:
      'La sortie complète de l’organisation et la suppression sont bloquées : les exigences adoptées concernant le responsable, la conservation et les mises en suspens ne sont pas vérifiées. Aucun dossier ne sera supprimé.',
    cases: 'Dossiers à votre disposition',
    reason: 'Motif de cet export',
    create: 'Enregistrer la demande',
    resume: 'Reprendre la demande sauvegardée',
    prepare: 'Préparer les dossiers sélectionnés',
    download: 'Télécharger et vérifier',
    confirm: 'J’ai sauvegardé ce fichier vérifié',
    cancel: 'Annuler la demande',
    more: 'Charger plus',
    history: 'Vos demandes',
    empty: 'Aucun dossier admissible dans cette page. Chargez-en davantage si possible.',
    none: 'Aucune demande.',
    failed:
      'Cette action n’a pas pu être effectuée. Votre demande sauvegardée est conservée pour une nouvelle tentative sûre.',
    saved:
      'Demande enregistrée. L’accès sera vérifié à nouveau avant la préparation ou le téléchargement.',
    verified: 'Fichier vérifié. Sauvegardez-le avant de confirmer ci-dessous.',
    receipt:
      'Téléchargement confirmé. Il s’agit de votre réception de ce fichier, et non d’un transfert complet de l’organisation.',
    storage: 'Le stockage de session est indisponible. Aucune demande n’a été envoyée.',
    selected: 'sélectionnés (maximum 10)',
    requested: 'Demandée',
    partial_ready: 'Export enregistré; vérification requise',
    blocked: 'Bloquée',
    transfer_recorded: 'Téléchargement confirmé',
    cancelled: 'Annulée',
    changed: 'L’organisation active a changé. Rechargez cette page pour continuer.',
    missing:
      'Certains dossiers sélectionnés n’étaient pas disponibles à l’export. La couverture reste partielle.',
  },
} as const
interface Candidate {
  id: string
  claimNumber: string | null
  claimType: string | null
}
type Cursor = { createdAt: string | null; id: string } | null
type Receipt = {
  downloadToken: string
  artifactId: string
  sha256: string
  bytes: number
  confirmation: 'downloaded_and_digest_verified'
}
const cursorParam = (cursor: Cursor) =>
  cursor
    ? '?cursor=' +
      encodeURIComponent(
        btoa(JSON.stringify(cursor)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', ''),
      )
    : ''
export function TenantExitPanel({
  identity,
  locale,
}: {
  identity: { organizationId: string; userId: string }
  locale: 'en' | 'fr'
}) {
  const t = COPY[locale],
    activeOrg = useOrganizationId(),
    scope = identity.organizationId + ':' + identity.userId,
    storageKey = 'ue.tenant-exit.pending:' + scope
  const [cases, setCases] = useState<Candidate[]>([]),
    [caseCursor, setCaseCursor] = useState<Cursor>(null),
    [requests, setRequests] = useState<ExitRequestView[]>([]),
    [requestCursor, setRequestCursor] = useState<Cursor>(null),
    [selected, setSelected] = useState<string[]>([]),
    [reason, setReason] = useState(''),
    [pending, setPending] = useState<TenantExitRequestInput | null>(null),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [error, setError] = useState(''),
    [receipt, setReceipt] = useState<{ requestId: string; value: Receipt } | null>(null)
  const controller = useRef<AbortController | null>(null),
    generation = useRef(0)
  const valid = activeOrg === identity.organizationId
  const json = useCallback(async (url: string, signal: AbortSignal, body?: unknown) => {
    const response = await fetch(url, {
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
      ...(body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
    })
    if (!response.ok) throw Error('request_refused')
    return response.json()
  }, [])
  const loadCases = useCallback(
    async (signal: AbortSignal, cursor: Cursor = null, append = false) => {
      const result = await json('/api/tenant-exit/candidates' + cursorParam(cursor), signal)
      if (!Array.isArray(result.items)) throw Error('invalid')
      if (signal.aborted) return
      setCases((old) =>
        append
          ? [...old, ...result.items.filter((row: Candidate) => !old.some((x) => x.id === row.id))]
          : result.items,
      )
      setCaseCursor(result.nextCursor ?? null)
    },
    [json],
  )
  const loadRequests = useCallback(
    async (signal: AbortSignal, cursor: Cursor = null, append = false) => {
      const result = await json('/api/tenant-exit/requests' + cursorParam(cursor), signal)
      if (!Array.isArray(result.items)) throw Error('invalid')
      const rows = result.items.map((row: unknown) => readExitRequestView(row, identity))
      if (signal.aborted) return
      setRequests((old) =>
        append
          ? [...old, ...rows.filter((row: ExitRequestView) => !old.some((x) => x.id === row.id))]
          : rows,
      )
      setRequestCursor(result.nextCursor ?? null)
    },
    [identity, json],
  )
  useEffect(() => {
    const epoch = ++generation.current
    controller.current?.abort()
    setCases([])
    setRequests([])
    setReceipt(null)
    setPending(null)
    setMessage('')
    setError('')
    if (!valid) return
    const ac = new AbortController()
    controller.current = ac
    try {
      const raw = sessionStorage.getItem(storageKey)
      if (raw) setPending(tenantExitRequestSchema.parse(JSON.parse(raw)))
    } catch {
      setError(t.storage)
    }
    setBusy(true)
    Promise.all([loadCases(ac.signal), loadRequests(ac.signal)])
      .catch(() => {
        if (!ac.signal.aborted && generation.current === epoch) setError(t.failed)
      })
      .finally(() => {
        if (generation.current === epoch) setBusy(false)
      })
    return () => ac.abort()
  }, [scope, storageKey, valid, loadCases, loadRequests, t])
  async function perform(action: (signal: AbortSignal) => Promise<void>) {
    if (!valid || busy) return
    const epoch = generation.current,
      ac = new AbortController()
    controller.current?.abort()
    controller.current = ac
    setBusy(true)
    setError('')
    try {
      await action(ac.signal)
    } catch {
      if (!ac.signal.aborted && generation.current === epoch) setError(t.failed)
    } finally {
      if (generation.current === epoch) setBusy(false)
    }
  }
  const replace = (row: ExitRequestView) =>
    setRequests((old) => [row, ...old.filter((x) => x.id !== row.id)])
  async function create(signal: AbortSignal) {
    const input =
      pending ??
      tenantExitRequestSchema.parse({
        operationId: crypto.randomUUID(),
        reason,
        cases: selected.map((id) => ({ kind: 'claim', id })),
      })
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(input))
    } catch {
      setError(t.storage)
      return
    }
    setPending(input)
    const row = readExitRequestView(
      await json('/api/tenant-exit/requests', signal, input),
      identity,
      { operationId: input.operationId },
    )
    if (signal.aborted) return
    sessionStorage.removeItem(storageKey)
    setPending(null)
    setSelected([])
    setReason('')
    replace(row)
    setMessage(t.saved)
  }
  async function action(id: string, name: 'prepare' | 'cancel', signal: AbortSignal) {
    const row = readExitRequestView(
      await json(`/api/tenant-exit/requests/${id}/${name}`, signal, {}),
      identity,
      { id },
    )
    if (signal.aborted) return
    replace(row)
  }
  async function download(id: string, signal: AbortSignal) {
    const row = readExitRequestView(
        await json(`/api/tenant-exit/requests/${id}`, signal),
        identity,
        { id },
      ),
      response = await fetch(`/api/tenant-exit/requests/${id}/artifact`, {
        signal,
        credentials: 'same-origin',
        cache: 'no-store',
      }),
      verified = await verifyExitDownload(response, signal, row)
    if (signal.aborted) return
    const url = URL.createObjectURL(
        new Blob([new Uint8Array(verified.bytes)], { type: 'application/json' }),
      ),
      a = document.createElement('a')
    a.href = url
    a.download = `selected-case-export-${verified.receipt.artifactId}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 0)
    replace(row)
    setReceipt({ requestId: id, value: verified.receipt })
    setMessage(t.verified)
  }
  async function confirm(signal: AbortSignal) {
    if (!receipt) return
    const row = readExitRequestView(
      await json(`/api/tenant-exit/requests/${receipt.requestId}/receipt`, signal, receipt.value),
      identity,
      { id: receipt.requestId },
    )
    if (signal.aborted) return
    replace(row)
    setReceipt(null)
    setMessage(t.receipt)
  }
  return (
    <section aria-labelledby="tenant-exit-title" className="mx-auto max-w-4xl space-y-6 p-4">
      <h1 id="tenant-exit-title" className="text-2xl font-semibold">
        {t.title}
      </h1>
      <Link href={`/${locale}/dashboard/settings/institution-exit`} className="inline-flex min-h-11 items-center underline">
        {locale==='fr'?'Demande de sortie de l’organisation et exigences bloquées':'Organization exit request and blocked requirements'}
      </Link>
      <p>{t.boundary}</p>
      <p className="rounded border border-amber-700 p-3" role="note">
        {t.policy}
      </p>
      {!valid ? (
        <p role="alert">{t.changed}</p>
      ) : (
        <>
          {error && (
            <p role="alert" className="text-red-800 dark:text-red-200">
              {error}
            </p>
          )}
          {message && <p role="status">{message}</p>}
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void perform(create)
            }}
            className="space-y-4"
          >
            <fieldset disabled={busy || !!pending}>
              <legend className="font-semibold">{t.cases}</legend>
              {!cases.length && <p>{t.empty}</p>}
              <div className="max-h-80 space-y-2 overflow-y-auto">
                {cases.map((row) => (
                  <label key={row.id} className="flex gap-2">
                    <input
                      type="checkbox"
                      checked={selected.includes(row.id)}
                      disabled={!selected.includes(row.id) && selected.length >= 10}
                      onChange={(event) =>
                        setSelected((old) =>
                          event.target.checked
                            ? [...old, row.id]
                            : old.filter((id) => id !== row.id),
                        )
                      }
                    />
                    <span>{row.claimNumber ?? row.id.slice(0, 8)}</span>
                  </label>
                ))}
              </div>
              <p>
                {selected.length} {t.selected}
              </p>
              <label className="block">
                {t.reason}
                <textarea
                  required
                  maxLength={1000}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  className="block w-full rounded border p-2"
                />
              </label>
            </fieldset>
            {caseCursor && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void perform((signal) => loadCases(signal, caseCursor, true))}
                className="rounded border px-3 py-2"
              >
                {t.more}
              </button>
            )}
            <button
              disabled={busy || (!pending && (!selected.length || !reason.trim()))}
              className="rounded bg-blue-800 px-4 py-2 text-white"
            >
              {pending ? t.resume : t.create}
            </button>
          </form>
          <section aria-labelledby="exit-history">
            <h2 id="exit-history" className="text-xl font-semibold">
              {t.history}
            </h2>
            {!requests.length && <p>{t.none}</p>}
            <ul className="space-y-3">
              {requests.map((row) => (
                <li key={row.id} className="space-y-2 rounded border p-3">
                  <p>{row.reason}</p>
                  <p>{t[row.status]}</p>
                  <div className="flex flex-wrap gap-3">
                    {row.status === 'requested' && (
                      <button
                        disabled={busy}
                        onClick={() => void perform((signal) => action(row.id, 'prepare', signal))}
                        className="rounded border px-3 py-2"
                      >
                        {t.prepare}
                      </button>
                    )}
                    {['partial_ready', 'transfer_recorded'].includes(row.status) && (
                      <button
                        disabled={busy}
                        onClick={() => void perform((signal) => download(row.id, signal))}
                        className="rounded border px-3 py-2"
                      >
                        {t.download}
                      </button>
                    )}
                    {['requested', 'partial_ready'].includes(row.status) && (
                      <button
                        disabled={busy}
                        onClick={() => void perform((signal) => action(row.id, 'cancel', signal))}
                        className="rounded border px-3 py-2"
                      >
                        {t.cancel}
                      </button>
                    )}
                    {receipt?.requestId === row.id && (
                      <button
                        disabled={busy}
                        onClick={() => void perform(confirm)}
                        className="rounded bg-blue-800 px-3 py-2 text-white"
                      >
                        {t.confirm}
                      </button>
                    )}
                  </div>
                  {row.artifact?.state === 'stored_verified' &&
                    row.artifact.inventory.some((x) => x.disposition !== 'included') && (
                      <p>{t.missing}</p>
                    )}
                </li>
              ))}
            </ul>
            {requestCursor && (
              <button
                disabled={busy}
                onClick={() => void perform((signal) => loadRequests(signal, requestCursor, true))}
                className="mt-3 rounded border px-3 py-2"
              >
                {t.more}
              </button>
            )}
          </section>
        </>
      )}
    </section>
  )
}
