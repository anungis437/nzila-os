'use client'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { useOrganizationId } from '@/lib/hooks/use-organization'
import {useCanonicalActorScope} from '@/lib/hooks/use-canonical-actor-scope'
import { isRecord } from '@/lib/client/api-envelope'
import { assessUpload } from '@/lib/documents/ocr-intake'
import {
  AgreementSourceRequestError,
  attachAndReadAgreementSource,
  readAgreementSourceClient,
  requestSourceJson,
  uploadAgreementDocument,
  retryAgreementDocumentUpload,
  type PendingAgreementUpload,
  type PendingAgreementSource,
  type SourceAgreement,
  type SourceAttachment,
} from '@/lib/cba/source-client'

const words = {
  en: {
    title: 'Agreement source documents',
    agreement: 'Agreement',
    choose: 'Select an agreement',
    loading: 'Loading…',
    empty: 'No agreements on this page.',
    previous: 'Previous',
    next: 'Next',
    create: 'Record agreement details',
    number: 'Agreement number',
    name: 'Title',
    employer: 'Employer',
    union: 'Union / organization',
    jurisdiction: 'Jurisdiction',
    language: 'Source language',
    sector: 'Industry / sector',
    effective: 'Effective date and time',
    expiry: 'Expiry date and time',
    device: 'Dates and times use your device time zone.',
    save: 'Save agreement details',
    saved: 'Agreement details saved.',
    file: 'Agreement source file',
    share: 'This source may be shared with all members of this organization.',
    upload: 'Upload and record source',
    retry: 'Retry source verification',
    busy: 'Recording source…',
    source: 'Recorded source',
    none: 'No source document recorded.',
    version: 'Agreement record version',
    scan: 'Last recorded malware scan',
    recorded: 'Source recorded and read back.',
    note: 'Recording a source does not adopt procedural rules.',
    pending:
      'The document is saved. Source verification remains unfinished; retry uses the same document.',
    denied: 'This action is no longer authorized. Reload the page to check access.',
    changed: 'The agreement or document changed. Reload it before trying again.',
    unavailable:
      'The scanner or storage service is unavailable. The source was not confirmed; try verification again later.',
    failed: 'The result could not be confirmed. Reload the agreement before trying again.',
    context: 'The organization changed. Reload this page before continuing.',
    invalid: 'Choose a supported, non-empty file up to 50 MB.',
    reload: 'Reload agreements',
    readOnly:
      'You can read agreement source records. Changes require agreement administration access.',
    languages: { en: 'English', fr: 'French', bilingual: 'English and French' },
    location: {
      federal: 'Federal',
      ontario: 'Ontario',
      bc: 'British Columbia',
      alberta: 'Alberta',
      quebec: 'Quebec',
      manitoba: 'Manitoba',
      saskatchewan: 'Saskatchewan',
      nova_scotia: 'Nova Scotia',
      new_brunswick: 'New Brunswick',
      pei: 'Prince Edward Island',
      newfoundland: 'Newfoundland and Labrador',
      northwest_territories: 'Northwest Territories',
      yukon: 'Yukon',
      nunavut: 'Nunavut',
    },
  },
  fr: {
    title: 'Documents sources des conventions',
    agreement: 'Convention',
    choose: 'Choisir une convention',
    loading: 'Chargement…',
    empty: 'Aucune convention sur cette page.',
    previous: 'Précédent',
    next: 'Suivant',
    create: 'Enregistrer les renseignements de la convention',
    number: 'Numéro de convention',
    name: 'Titre',
    employer: 'Employeur',
    union: 'Syndicat / organisation',
    jurisdiction: 'Compétence',
    language: 'Langue de la source',
    sector: 'Industrie / secteur',
    effective: 'Date et heure d’entrée en vigueur',
    expiry: 'Date et heure d’expiration',
    device: 'Les dates et heures utilisent le fuseau horaire de votre appareil.',
    save: 'Enregistrer les renseignements',
    saved: 'Renseignements de la convention enregistrés.',
    file: 'Fichier source de la convention',
    share: 'Cette source peut être partagée avec tous les membres de cette organisation.',
    upload: 'Téléverser et enregistrer la source',
    retry: 'Réessayer la vérification de la source',
    busy: 'Enregistrement de la source…',
    source: 'Source enregistrée',
    none: 'Aucun document source enregistré.',
    version: 'Version du dossier de convention',
    scan: 'Dernière analyse antivirus enregistrée',
    recorded: 'Source enregistrée et relue.',
    note: 'Enregistrer une source n’adopte pas de règles de procédure.',
    pending:
      'Le document est enregistré. La vérification de la source reste inachevée; la nouvelle tentative utilise le même document.',
    denied: 'Cette action n’est plus autorisée. Rechargez la page pour vérifier l’accès.',
    changed: 'La convention ou le document a changé. Rechargez-le avant de réessayer.',
    unavailable:
      'Le service d’analyse ou de stockage est indisponible. La source n’a pas été confirmée; réessayez la vérification plus tard.',
    failed: 'Le résultat n’a pas pu être confirmé. Rechargez la convention avant de réessayer.',
    context: 'L’organisation a changé. Rechargez cette page avant de continuer.',
    invalid: 'Choisissez un fichier pris en charge, non vide, de 50 Mo au maximum.',
    reload: 'Recharger les conventions',
    readOnly:
      'Vous pouvez lire les sources des conventions. Les modifications exigent l’accès d’administration des conventions.',
    languages: { en: 'Anglais', fr: 'Français', bilingual: 'Anglais et français' },
    location: {
      federal: 'Fédérale',
      ontario: 'Ontario',
      bc: 'Colombie-Britannique',
      alberta: 'Alberta',
      quebec: 'Québec',
      manitoba: 'Manitoba',
      saskatchewan: 'Saskatchewan',
      nova_scotia: 'Nouvelle-Écosse',
      new_brunswick: 'Nouveau-Brunswick',
      pei: 'Île-du-Prince-Édouard',
      newfoundland: 'Terre-Neuve-et-Labrador',
      northwest_territories: 'Territoires du Nord-Ouest',
      yukon: 'Yukon',
      nunavut: 'Nunavut',
    },
  },
}
const inputClass = 'w-full rounded border border-input bg-background px-3 py-2'

export function AgreementSourceConsole({
  organizationId,
  canManage,
  userId,
}: {
  organizationId: string
  canManage: boolean
  userId: string
}) {
  const copy = words[useLocale().startsWith('fr') ? 'fr' : 'en']
  const activeOrg = useOrganizationId(),scope=useCanonicalActorScope(organizationId)
  if (activeOrg !== organizationId)
    return (
      <Card className="mt-8">
        <CardHeader>
          <CardTitle>{copy.title}</CardTitle>
        </CardHeader>
        <CardContent>
          <p role="status">{copy.context}</p>
        </CardContent>
      </Card>
    )
  if(!scope.actorId||scope.actorId!==userId)return null
  return (
    <AgreementSourceWorkspace
      key={`${scope.key}:${userId}:${canManage}`}
      organizationId={organizationId}
      canManage={canManage}
    />
  )
}

function AgreementSourceWorkspace({
  organizationId,
  canManage,
}: {
  organizationId: string
  canManage: boolean
}) {
  const copy = words[useLocale().startsWith('fr') ? 'fr' : 'en']
  const [agreements, setAgreements] = useState<SourceAgreement[]>([])
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [selected, setSelected] = useState('')
  const [view, setView] = useState<SourceAttachment | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [shared, setShared] = useState(false)
  const [pending, setPending] = useState<PendingAgreementSource | null>(null)
  const [pendingUpload, setPendingUpload] = useState<PendingAgreementUpload | null>(null)
  const receiptCopy = useTranslations('documentsPage.repository')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const controller = useRef<AbortController | null>(null)
  const sourceRead = useRef<AbortController | null>(null)
  const listRead = useRef<AbortController | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const displayFailure = useCallback(
    (error: unknown) =>
      error instanceof AgreementSourceRequestError
        ? [401, 403, 404].includes(error.status)
          ? copy.denied
          : error.status === 409
            ? copy.changed
            : error.status === 503
              ? copy.unavailable
              : error.status === 400
                ? copy.invalid
                : copy.failed
        : copy.failed,
    [copy],
  )
  useEffect(
    () => () => {
      controller.current?.abort()
      sourceRead.current?.abort()
      listRead.current?.abort()
    },
    [],
  )
  const chooseAgreement = (id: string) => {
    controller.current?.abort()
    sourceRead.current?.abort()
    setSelected(id)
    setPending(null)
    setPendingUpload(null)
    setFile(null)
    setShared(false)
    setView(null)
    setBusy(false)
    setNotice(null)
    setFailure(null)
    if (fileRef.current) fileRef.current.value = ''
  }
  useEffect(() => {
    const task = new AbortController()
    listRead.current = task
    void requestSourceJson(
      `/api/cbas?organizationId=${encodeURIComponent(organizationId)}&page=${page}&limit=50`,
      { signal: task.signal, cache: 'no-store' },
      copy.failed,
    )
      .then((body) => {
        if (task.signal.aborted) return
        if (!isRecord(body) || !Array.isArray(body.cbas) || typeof body.total !== 'number')
          throw new Error(copy.failed)
        const rows = body.cbas
        if (
          !rows.every(
            (row) =>
              isRecord(row) &&
              typeof row.id === 'string' &&
              typeof row.title === 'string' &&
              typeof row.cbaNumber === 'string' &&
              typeof row.version === 'number',
          )
        )
          throw new Error(copy.failed)
        setAgreements(rows as SourceAgreement[])
        setTotal(body.total)
      })
      .catch((error) => {
        if (!task.signal.aborted) setFailure(displayFailure(error))
      })
    return () => task.abort()
  }, [organizationId, page, revision, copy.failed, displayFailure])
  useEffect(() => {
    if (!selected) return
    const task = new AbortController()
    sourceRead.current = task
    void readAgreementSourceClient(selected, task.signal, copy.failed)
      .then((value) => {
        if (!task.signal.aborted) setView(value)
      })
      .catch((error) => {
        if (!task.signal.aborted) setFailure(displayFailure(error))
      })
    return () => task.abort()
  }, [selected, revision, copy.failed, displayFailure])
  const begin = () => {
    controller.current?.abort()
    sourceRead.current?.abort()
    listRead.current?.abort()
    const task = new AbortController()
    controller.current = task
    setBusy(true)
    setNotice(null)
    setFailure(null)
    return task
  }
  const confirmSource = async (saved: PendingAgreementSource, task: AbortController) => {
    const result = await attachAndReadAgreementSource(saved, task.signal, copy.failed)
    if (task.signal.aborted) return
    setView(result)
    setPending(null)
    setPendingUpload(null)
    setFile(null)
    setShared(false)
    if (fileRef.current) fileRef.current.value = ''
    setAgreements((current) =>
      current.map((row) =>
        row.id === result.agreementId ? { ...row, version: result.agreementVersion } : row,
      ),
    )
    setNotice(copy.recorded)
  }
  const upload = async (event: FormEvent) => {
    event.preventDefault()
    const agreement = agreements.find((row) => row.id === selected)
    if (busy || pending || pendingUpload || !canManage || !agreement || !file || !shared) return
    if (!assessUpload(file).ok) {
      setFailure(copy.invalid)
      return
    }
    const task = begin()
    try {
      const saved = await uploadAgreementDocument(
        agreement,
        file,
        task.signal,
        copy.failed,
        (receipt) => {
          if (!task.signal.aborted) setPendingUpload(receipt)
        },
      )
      if (task.signal.aborted) return
      setPending(saved)
      setPendingUpload(null)
      await confirmSource(saved, task)
    } catch (error) {
      if (!task.signal.aborted) setFailure(displayFailure(error))
    } finally {
      if (!task.signal.aborted) setBusy(false)
    }
  }
  const retry = async () => {
    if (busy || (!pending && !pendingUpload) || !canManage) return
    const task = begin()
    try {
      const saved =
        pending ??
        (await retryAgreementDocumentUpload(pendingUpload!, task.signal, copy.failed, (receipt) => {
          if (!task.signal.aborted) setPendingUpload(receipt)
        }))
      if (task.signal.aborted) return
      setPending(saved)
      setPendingUpload(null)
      await confirmSource(saved, task)
    } catch (error) {
      if (!task.signal.aborted) setFailure(displayFailure(error))
    } finally {
      if (!task.signal.aborted) setBusy(false)
    }
  }
  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canManage) return
    const form = event.currentTarget
    const data = new FormData(form)
    const task = begin()
    try {
      const effectiveAt = new Date(String(data.get('effectiveDate')))
      const expiryAt = new Date(String(data.get('expiryDate')))
      if (
        !Number.isFinite(effectiveAt.getTime()) ||
        !Number.isFinite(expiryAt.getTime()) ||
        expiryAt <= effectiveAt
      ) {
        setFailure(copy.invalid)
        return
      }
      const effectiveDate = effectiveAt.toISOString()
      const expiryDate = expiryAt.toISOString()
      const body = await requestSourceJson(
        '/api/cbas',
        {
          method: 'POST',
          signal: task.signal,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            organizationId,
            ...Object.fromEntries(data),
            effectiveDate,
            expiryDate,
          }),
        },
        copy.failed,
      )
      if (task.signal.aborted) return
      if (!isRecord(body) || typeof body.id !== 'string') throw new Error(copy.failed)
      form.reset()
      chooseAgreement(body.id)
      setPage(1)
      setRevision((value) => value + 1)
      setNotice(copy.saved)
    } catch (error) {
      if (!task.signal.aborted) setFailure(displayFailure(error))
    } finally {
      if (!task.signal.aborted) setBusy(false)
    }
  }
  return (
    <Card className="mt-8">
      <CardHeader>
        <CardTitle>{copy.title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <>
          {failure && (
            <p role="alert" className="text-destructive">
              {failure}
            </p>
          )}
          {notice && <p role="status">{notice}</p>}
          <label className="block space-y-1">
            <span>{copy.agreement}</span>
            <select
              className={inputClass}
              value={selected}
              disabled={busy}
              onChange={(event) => chooseAgreement(event.target.value)}
            >
              <option value="">{copy.choose}</option>
              {agreements.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.cbaNumber} — {row.title}
                </option>
              ))}
            </select>
          </label>
          {!agreements.length && <p>{copy.empty}</p>}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy || page <= 1}
              onClick={() => {
                chooseAgreement('')
                setPage((value) => value - 1)
              }}
            >
              {copy.previous}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy || page * 50 >= total}
              onClick={() => {
                chooseAgreement('')
                setPage((value) => value + 1)
              }}
            >
              {copy.next}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setFailure(null)
                setRevision((value) => value + 1)
              }}
            >
              {copy.reload}
            </Button>
          </div>
          {selected && (
            <section aria-label={copy.source} className="space-y-2">
              <h3 className="font-semibold">{copy.source}</h3>
              {view ? (
                <>
                  {view.source ? (
                    <>
                      <p>
                        {copy.version}: {view.agreementVersion}
                      </p>
                      <p>
                        {copy.scan}: {new Date(view.source.scan.scannedAt).toLocaleString()}
                      </p>
                    </>
                  ) : (
                    <p>{copy.none}</p>
                  )}
                </>
              ) : (
                <p>{copy.loading}</p>
              )}
              {canManage && (
                <form onSubmit={upload} className="space-y-3">
                  <label className="block">
                    <span>{copy.file}</span>
                    <input
                      ref={fileRef}
                      className={inputClass}
                      type="file"
                      disabled={busy || Boolean(pending) || Boolean(pendingUpload)}
                      onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                    />
                  </label>
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      checked={shared}
                      disabled={busy || Boolean(pending) || Boolean(pendingUpload)}
                      onChange={(event) => setShared(event.target.checked)}
                    />
                    <span>{copy.share}</span>
                  </label>
                  {pending || pendingUpload ? (
                    <>
                      <p role="status">
                        {pendingUpload ? receiptCopy('createPending') : copy.pending}
                      </p>
                      <Button type="button" disabled={busy} onClick={retry}>
                        {busy ? copy.busy : copy.retry}
                      </Button>
                    </>
                  ) : (
                    <Button type="submit" disabled={busy || !file || !shared}>
                      {busy ? copy.busy : copy.upload}
                    </Button>
                  )}
                </form>
              )}
            </section>
          )}
          <p className="text-sm text-muted-foreground">{copy.note}</p>
          {!canManage && <p>{copy.readOnly}</p>}
          {canManage && (
            <details>
              <summary className="cursor-pointer font-semibold">{copy.create}</summary>
              <form onSubmit={create} className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                {(
                  [
                    ['cbaNumber', copy.number],
                    ['title', copy.name],
                    ['employerName', copy.employer],
                    ['unionName', copy.union],
                    ['industrySector', copy.sector],
                  ] as const
                ).map(([name, label]) => (
                  <label key={name} className="block">
                    <span>{label}</span>
                    <input
                      className={inputClass}
                      name={name}
                      required
                      maxLength={
                        name === 'title'
                          ? 500
                          : name === 'cbaNumber'
                            ? 100
                            : name === 'industrySector'
                              ? 200
                              : 300
                      }
                      disabled={busy}
                    />
                  </label>
                ))}
                <label>
                  <span>{copy.jurisdiction}</span>
                  <select
                    name="jurisdiction"
                    className={inputClass}
                    required
                    defaultValue=""
                    disabled={busy}
                  >
                    <option value="">—</option>
                    {Object.entries(copy.location).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>{copy.language}</span>
                  <select name="language" className={inputClass} defaultValue="en" disabled={busy}>
                    {Object.entries(copy.languages).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>{copy.effective}</span>
                  <input
                    className={inputClass}
                    type="datetime-local"
                    name="effectiveDate"
                    required
                    disabled={busy}
                  />
                </label>
                <label>
                  <span>{copy.expiry}</span>
                  <input
                    className={inputClass}
                    type="datetime-local"
                    name="expiryDate"
                    required
                    disabled={busy}
                  />
                </label>
                <p className="text-sm sm:col-span-2">{copy.device}</p>
                <Button type="submit" disabled={busy}>
                  {copy.save}
                </Button>
              </form>
            </details>
          )}
        </>
      </CardContent>
    </Card>
  )
}
