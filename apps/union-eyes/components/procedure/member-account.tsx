'use client'
/**
 * An account reference chosen from the caller's permitted member directory. The directory decides what the caller may
 * see (a steward sees case-context members, an officer the organization); when it is unavailable the reference can
 * still be entered from an authorized source. The submitted value is always the account reference itself, so every
 * route keeps validating it as before. With `multiple`, references are kept comma separated.
 */
import { useState } from 'react'
import { z } from 'zod'
import { envelopeData, failureText, readApiError } from '@/lib/client/api-envelope'
import { Action, control, useProcedureWords } from './controls'

type Choice = { userId: string; name: string | null }

const DirectoryPage = z.object({
  members: z.array(z.object({ userId: z.string().min(1), name: z.string().nullable() })),
  total: z.number().int().nonnegative(),
})

const references = (value: string) => value.split(',').map((x) => x.trim()).filter(Boolean)

export function MemberAccount({
  name,
  label,
  organizationId,
  required = false,
  multiple = false,
}: {
  name: string
  label: string
  organizationId: string
  required?: boolean
  multiple?: boolean
}) {
  const t = useProcedureWords()
  const [value, setValue] = useState('')
  const [search, setSearch] = useState('')
  const [choices, setChoices] = useState<Choice[]>([])
  const [known, setKnown] = useState<Record<string, string | null>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [total, setTotal] = useState<number | null>(null)
  const list = `member-account-${name}`

  async function lookup() {
    if (busy) return
    setBusy(true)
    setError(null)
    setChoices([])
    setTotal(null)
    try {
      const response = await fetch(
        `/api/members?organizationId=${encodeURIComponent(organizationId)}&status=active&limit=50&search=${encodeURIComponent(search)}`,
        { credentials: 'same-origin', cache: 'no-store' },
      )
      if (!response.ok)
        throw new Error(
          await readApiError(
            response,
            t(
              'Directory access is unavailable. Enter an account reference from an authorized source.',
              'L’accès au répertoire est indisponible. Entrez une référence de compte provenant d’une source autorisée.',
            ),
          ),
        )
      const data = DirectoryPage.parse(envelopeData(await response.json()))
      setChoices(data.members)
      setKnown((prior) => ({ ...prior, ...Object.fromEntries(data.members.map((m) => [m.userId, m.name])) }))
      setTotal(data.total)
    } catch (problem) {
      setError(failureText(problem, t('Directory lookup failed.', 'La recherche dans le répertoire a échoué.')))
    } finally {
      setBusy(false)
    }
  }

  function choose(userId: string) {
    setValue((current) => (multiple ? [...new Set([...references(current), userId])].join(', ') : userId))
  }

  const chosen = references(value)
  return (
    <div className="space-y-2">
      <label className="block space-y-1 text-sm">
        <span>{label}</span>
        <input
          className={control}
          name={name}
          required={required}
          list={multiple ? undefined : list}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </label>
      {chosen.some((id) => known[id] !== undefined) && (
        <p className="text-sm" role="status">
          {chosen.map((id) => (known[id] === undefined ? id : (known[id] ?? t('Name not recorded', 'Nom non consigné')))).join(', ')}
        </p>
      )}
      <datalist id={list}>
        {choices.map((row) => (
          <option key={row.userId} value={row.userId}>
            {row.name ?? row.userId}
          </option>
        ))}
      </datalist>
      <details>
        <summary className="cursor-pointer text-sm">
          {t('Find an account in your permitted directory', 'Trouver un compte dans votre répertoire autorisé')}
        </summary>
        <label className="block text-sm">
          {t('Name or email to search', 'Nom ou courriel à rechercher')}
          <input className={control} value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
        <Action onClick={() => void lookup()} disabled={busy}>
          {t('Search permitted directory', 'Rechercher dans le répertoire autorisé')}
        </Action>
        {error && <p role="alert">{error}</p>}
        {total !== null && (
          <p role="status">
            {t('Matching accounts loaded', 'Comptes correspondants chargés')}: {choices.length}/{total}.{' '}
            {total > choices.length &&
              t('Refine your search to see more relevant matches.', 'Précisez votre recherche pour voir des résultats plus pertinents.')}
          </p>
        )}
        <ul className="space-y-1 text-sm">
          {choices.map((row) => (
            <li key={row.userId} className="flex flex-wrap items-center gap-2">
              <span>{row.name ?? t('Name not recorded', 'Nom non consigné')} · {row.userId}</span>
              <Action onClick={() => choose(row.userId)} disabled={chosen.includes(row.userId)}>
                {multiple ? t('Add', 'Ajouter') : t('Choose', 'Choisir')}
              </Action>
            </li>
          ))}
        </ul>
      </details>
    </div>
  )
}
