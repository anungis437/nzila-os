'use client'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useLocale } from 'next-intl'
import {
  identityReviewRequestSchema,
  identityReviewDecisionSchema,
} from '@/lib/membership/lifecycle/contract'
import { Button } from '@/components/ui/button'
import { useOrganizationId } from '@/lib/hooks/use-organization'
import {
  readIdentityReviews,
  verifyMembershipCommand,
  MembershipClientError,
  type IdentityView,
  type PendingMembershipCommand,
} from '@/lib/membership/lifecycle/client'
const problemMessages: Record<string, [string, string]> = {
  identity_refused: [
    'The command was refused. Reload the record and review its requirements before trying again.',
    'La commande a été refusée. Rechargez le dossier et examinez ses exigences avant de réessayer.',
  ],
  identity_load: [
    'Identity reviews could not be loaded. Retry.',
    'Les examens d’identité n’ont pas pu être chargés. Réessayez.',
  ],
  identity_read: [
    'Identity records could not be read.',
    'Les dossiers d’identité n’ont pas pu être lus.',
  ],
  identity_invalid: [
    'Choose actual candidates and provide a valid source reference.',
    'Choisissez des candidats réels et fournissez une référence source valide.',
  ],
  identity_unconfirmed: [
    'The result is unconfirmed. Retry verification of the same review command.',
    'Le résultat n’est pas confirmé. Réessayez la vérification de la même commande d’examen.',
  ],
}
function problemText(code: string, fr: boolean) {
  return problemMessages[code]?.[fr ? 1 : 0] ?? code
}
const field = 'block w-full rounded border p-2'
export function MemberIdentityReviewConsole() {
  const org = useOrganizationId()
  if (!org) return null
  return <Workspace key={org} organizationId={org} />
}
function Workspace({ organizationId }: { organizationId: string }) {
  const fr = useLocale().startsWith('fr'),
    t = useCallback((en: string, f: string) => (fr ? f : en), [fr])
  const [view, setView] = useState<IdentityView | null>(null),
    [page, setPage] = useState(1),
    [error, setError] = useState(''),
    [denied, setDenied] = useState(false),
    [busy, setBusy] = useState(false),
    [pending, setPending] = useState<PendingMembershipCommand | null>(null)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => {
    const task = new AbortController()
    controller.current = task
    void readIdentityReviews(organizationId, task.signal)
      .then((v) => {
        if (!task.signal.aborted) setView(v)
      })
      .catch((e) => {
        if (task.signal.aborted) return
        if (e instanceof MembershipClientError && [403, 404].includes(e.status)) setDenied(true)
        else setError('identity_load')
      })
    return () => {
      task.abort()
      controller.current?.abort()
    }
  }, [organizationId])
  const load = async (next = page) => {
    const task = new AbortController()
    controller.current?.abort()
    controller.current = task
    setError('')
    try {
      const v = await readIdentityReviews(organizationId, task.signal, next)
      if (!task.signal.aborted) {
        setView(v)
        setPage(next)
      }
    } catch {
      if (!task.signal.aborted) setError('identity_read')
    }
  }
  const execute = async (c: PendingMembershipCommand) => {
    if (busy) return
    const schema =
      c.url === '/api/member-identity-reviews'
        ? identityReviewRequestSchema
        : identityReviewDecisionSchema
    if (!schema.safeParse(c.body).success) {
      setError('identity_invalid')
      return
    }
    const task = new AbortController()
    controller.current?.abort()
    controller.current = task
    setPending(c)
    setBusy(true)
    setError('')
    try {
      await verifyMembershipCommand(
        c,
        task.signal,
        async () => {
          const v = await readIdentityReviews(organizationId, task.signal)
          if (!task.signal.aborted) setView(v)
          return v.events
        },
        (id) => {
          if (!task.signal.aborted) setPending({ ...c, acceptedId: id })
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
          setError('identity_refused')
        } else setError('identity_unconfirmed')
      }
    } finally {
      if (!task.signal.aborted) setBusy(false)
    }
  }
  const open = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (pending || busy) return
    const f = new FormData(e.currentTarget)
    void execute({
      url: '/api/member-identity-reviews',
      body: {
        operationId: crypto.randomUUID(),
        sourceSystem: String(f.get('sourceSystem')),
        externalMemberId: String(f.get('externalMemberId')),
        candidateMemberIds: f.getAll('candidate'),
        evidenceRef: String(f.get('evidenceRef')),
        note: String(f.get('note') ?? '').trim() || null,
      },
    })
  }
  const decide = (e: FormEvent<HTMLFormElement>, reviewId: string, revision: number) => {
    e.preventDefault()
    if (pending || busy) return
    const f = new FormData(e.currentTarget),
      decision = String(f.get('decision'))
    void execute({
      url: `/api/member-identity-reviews/${reviewId}`,
      body: {
        operationId: crypto.randomUUID(),
        expectedRevision: revision,
        decision,
        selectedMemberId: decision === 'resolve' ? String(f.get('selected')) || null : null,
        evidenceRef: String(f.get('evidenceRef')),
        note: String(f.get('note') ?? '').trim() || null,
      },
    })
  }
  const proposeCandidates = (e: FormEvent<HTMLFormElement>, reviewId: string, revision: number) => {
    e.preventDefault()
    if (pending || busy) return
    const f = new FormData(e.currentTarget)
    void execute({
      url: `/api/member-identity-reviews/${reviewId}`,
      body: {
        operationId: crypto.randomUUID(),
        expectedRevision: revision,
        decision: 'review_candidates',
        selectedMemberId: null,
        candidateMemberIds: f.getAll('candidate'),
        evidenceRef: String(f.get('evidenceRef')),
        note: String(f.get('note') ?? '').trim() || null,
      },
    })
  }
  if (denied) return null
  const latest = Object.values(
    (view?.events ?? []).reduce<Record<string, IdentityView['events'][number]>>((a, e) => {
      if (!a[e.reviewId] || a[e.reviewId].revision < e.revision) a[e.reviewId] = e
      return a
    }, {}),
  )
  return (
    <section
      className="space-y-4 rounded border p-4"
      aria-label={t('Member identity reconciliation', 'Rapprochement des identités de membres')}
    >
      <h2 className="text-xl font-semibold">
        {t('Member identity reconciliation', 'Rapprochement des identités de membres')}
      </h2>
      <p>
        {t(
          'Review ambiguous source records using actual roster candidates. A resolution can bind an unbound source identifier to one canonical member; it never merges people, deletes records or grants access.',
          'Examinez les dossiers sources ambigus à l’aide de candidats réels du registre. Une résolution peut lier un identifiant source non lié à un membre canonique; elle ne fusionne jamais des personnes, ne supprime aucun dossier et n’accorde aucun accès.',
        )}
      </p>
      {error && <p role="alert">{problemText(error, fr)}</p>}
      <Button type="button" disabled={busy} onClick={() => void load()}>
        {t('Reload reconciliation', 'Recharger le rapprochement')}
      </Button>
      {pending && (
        <Button disabled={busy} onClick={() => void execute(pending)}>
          {t('Retry verification', 'Réessayer la vérification')}
        </Button>
      )}
      {view && (
        <>
          <table className="w-full text-left">
            <caption>
              {t(
                'Current source counts in this organization',
                'Décomptes sources actuels dans cette organisation',
              )}
            </caption>
            <thead>
              <tr>
                <th>{t('Source', 'Source')}</th>
                <th>{t('Roster records', 'Dossiers du registre')}</th>
                <th>{t('Stable identifiers bound', 'Identifiants stables liés')}</th>
              </tr>
            </thead>
            <tbody>
              {view.sourceCounts.map((x) => (
                <tr key={x.source ?? 'unbound'}>
                  <td>{x.source ?? t('No source recorded', 'Aucune source consignée')}</td>
                  <td>{x.members}</td>
                  <td>{x.bound}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <form onSubmit={open}>
            <fieldset disabled={busy || pending !== null} className="space-y-3">
              <h3 className="font-semibold">
                {t('Open a source identity review', 'Ouvrir un examen d’identité source')}
              </h3>
              <label>
                {t('Source system', 'Système source')}
                <input name="sourceSystem" className={field} required maxLength={100} />
              </label>
              <label>
                {t('Exact external member identifier', 'Identifiant externe exact du membre')}
                <input name="externalMemberId" className={field} required maxLength={255} />
              </label>
              <fieldset className="space-y-1">
                <legend>
                  {t(
                    'Actual candidate roster records (select up to 20)',
                    'Dossiers réels candidats du registre (20 au maximum)',
                  )}
                </legend>
                {view.candidates.map((c) => (
                  <label key={c.id} className="flex gap-2">
                    <input type="checkbox" name="candidate" value={c.id} />
                    <span>
                      {c.name} ·{' '}
                      {c.canonicalIdentity
                        ? t('Canonical identity linked', 'Identité canonique liée')
                        : t(
                            'Identity unresolved; cannot be selected for resolution',
                            'Identité non résolue; ne peut être choisie pour la résolution',
                          )}
                      {c.externalId ? ' · ' + c.externalId : ''}
                    </span>
                  </label>
                ))}
              </fieldset>
              <label>
                {t('Source evidence reference', 'Référence de preuve source')}
                <input name="evidenceRef" required maxLength={200} className={field} />
              </label>
              <label>
                {t('Review note (optional)', 'Note d’examen (facultative)')}
                <textarea name="note" maxLength={2000} className={field} />
              </label>
              <Button type="submit">{t('Open review', 'Ouvrir l’examen')}</Button>
            </fieldset>
          </form>
          {latest.map((x) => (
            <article key={x.reviewId} className="space-y-2 rounded border p-3">
              <h3>
                {x.sourceSystem} · {x.externalMemberId}
              </h3>
              <p>
                {x.origin === 'import'
                  ? t('Opened from a source import', 'Ouvert à partir d’une importation source')
                  : t('Opened through administrative review', 'Ouvert par examen administratif')}
                {' · '}
                {x.recordedBy}
                {' · '}
                {new Date(x.recordedAt).toLocaleString(fr ? 'fr-CA' : 'en-CA')}
              </p>
              <p>
                {x.status === 'opened'
                  ? t('Review open', 'Examen ouvert')
                  : x.status === 'resolved'
                    ? t(
                        'Source identity resolved; original rows retained',
                        'Identité source résolue; lignes originales conservées',
                      )
                    : t(
                        'Resolution rejected; original rows retained',
                        'Résolution rejetée; lignes originales conservées',
                      )}
              </p>
              <p>{x.evidenceRef}</p>
              {x.status === 'opened' && (
                <>
                  <details>
                    <summary>
                      {t(
                        'Review or add actual candidates',
                        'Examiner ou ajouter des candidats réels',
                      )}
                    </summary>
                    <form onSubmit={(e) => proposeCandidates(e, x.reviewId, x.revision)}>
                      <fieldset disabled={busy || pending !== null} className="space-y-2">
                        <legend>
                          {t('Current roster candidates', 'Candidats actuels du registre')}
                        </legend>
                        {view.candidates.map((c) => (
                          <label key={c.id} className="flex gap-2">
                            <input name="candidate" type="checkbox" value={c.id} />
                            {c.name} ·{' '}
                            {c.canonicalIdentity
                              ? t('Canonical identity linked', 'Identité canonique liée')
                              : t('Identity unresolved', 'Identité non résolue')}
                          </label>
                        ))}
                        <label>
                          {t(
                            'Candidate review evidence reference',
                            'Référence de preuve d’examen des candidats',
                          )}
                          <input required name="evidenceRef" maxLength={200} className={field} />
                        </label>
                        <label>
                          {t('Review note (optional)', 'Note d’examen (facultative)')}
                          <textarea name="note" maxLength={2000} className={field} />
                        </label>
                        <Button type="submit">
                          {t('Record candidate review', 'Consigner l’examen des candidats')}
                        </Button>
                      </fieldset>
                    </form>
                  </details>
                  <form onSubmit={(e) => decide(e, x.reviewId, x.revision)}>
                    <fieldset disabled={busy || pending !== null} className="space-y-2">
                      <label>
                        {t('Decision', 'Décision')}
                        <select name="decision" className={field}>
                          <option value="resolve">
                            {t(
                              'Resolve to an existing canonical candidate',
                              'Résoudre vers un candidat canonique existant',
                            )}
                          </option>
                          <option value="reject">
                            {t('Reject the proposed resolution', 'Rejeter la résolution proposée')}
                          </option>
                        </select>
                      </label>
                      <label>
                        {t('Canonical candidate', 'Candidat canonique')}
                        <select name="selected" className={field}>
                          <option value="">
                            {t(
                              'Choose a verified candidate for resolution',
                              'Choisir un candidat vérifié pour la résolution',
                            )}
                          </option>
                          {view.candidates
                            .filter(
                              (c) => x.candidateMemberIds.includes(c.id) && c.canonicalIdentity,
                            )
                            .map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                                {c.externalId ? ' · ' + c.externalId : ''}
                              </option>
                            ))}
                        </select>
                      </label>
                      <label>
                        {t('Decision evidence reference', 'Référence de preuve de décision')}
                        <input required name="evidenceRef" maxLength={200} className={field} />
                      </label>
                      <label>
                        {t('Decision note (optional)', 'Note de décision (facultative)')}
                        <textarea name="note" maxLength={2000} className={field} />
                      </label>
                      <Button type="submit">
                        {t('Record and verify decision', 'Consigner et vérifier la décision')}
                      </Button>
                    </fieldset>
                  </form>
                </>
              )}
            </article>
          ))}
          <p>
            {t(
              'Candidate and review lists are paged. Counts cover the organization; visible candidates cover this page.',
              'Les listes de candidats et d’examens sont paginées. Les décomptes couvrent l’organisation; les candidats visibles couvrent cette page.',
            )}
          </p>
          <div className="flex gap-2">
            <Button disabled={busy || page === 1} onClick={() => void load(page - 1)}>
              {t('Previous', 'Précédent')}
            </Button>
            <Button
              disabled={busy || (!view.hasMoreCandidates && !view.hasMoreEvents)}
              onClick={() => void load(page + 1)}
            >
              {t('Next', 'Suivant')}
            </Button>
          </div>
        </>
      )}
    </section>
  )
}
