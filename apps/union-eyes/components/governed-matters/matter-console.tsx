'use client'
/**
 * Governed matters console: the matters the caller is a party to, opening a matter, and recording its next act. Forms are
 * rendered from the same schemas the server enforces; people are chosen from the permitted directory; decisions name one
 * of the caller's own live mandates. Every write is confirmed by an independent read of the matter showing exactly that
 * act at the expected revision. The screen decides nothing: the server, its storage guards and the kernel do.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { failureText } from '@/lib/client/api-envelope'
import { authorityRequest, AuthorityRequestError, InstrumentView, post, type InstrumentDisplay } from '@/lib/governance/authority-client'
import { actDefinition, COMMON_ACTS, MATTER_TYPES, MATTER_TYPE_KEYS, type MatterTypeDefinition } from '@/lib/governed-matters/definitions'
import { isClosed } from '@/lib/governed-matters/rules'
import { Action, Area, Field, Form, Select, control, useProcedureWords } from '@/components/procedure/controls'
import { MemberAccount } from '@/components/procedure/member-account'

const ActView = z.object({
  revision: z.number().int(),
  act: z.string(),
  payload: z.record(z.string(), z.unknown()),
  evidenceRef: z.string().nullable(),
  decisionMandateId: z.string().nullable(),
  recordedBy: z.string(),
  recordedAt: z.string(),
})
const Summary = z.object({
  id: z.string().uuid(),
  matterType: z.string(),
  title: z.string(),
  subjectMemberUserId: z.string().nullable(),
  openedBy: z.string(),
  openedAt: z.string(),
  lastAct: z.string(),
  revision: z.number().int(),
  closed: z.boolean(),
  myRole: z.string().nullable(),
})
const Matter = Summary.extend({ acts: z.array(ActView), roster: z.array(z.object({ principalUserId: z.string(), role: z.string() })) })
type MatterDisplay = z.infer<typeof Matter>

const human = (value: string) => value.replaceAll('_', ' ')
const ROLES = ['handler', 'body_member', 'representative', 'observer'] as const

/** One input per field of an object schema; the submitted form is turned back into that object. */
type FieldKind = 'text' | 'day' | 'instant' | 'count' | 'enum' | 'list' | 'optional'
interface FieldSpec { name: string; kind: FieldKind; options?: readonly string[] }
export function fieldsOf(schema: z.ZodTypeAny): FieldSpec[] {
  const shape = (schema as unknown as { shape?: Record<string, z.ZodTypeAny> }).shape ?? {}
  return Object.entries(shape).map(([name, field]) => {
    const def = (field as unknown as { def: { type: string } }).def
    if (def.type === 'enum') return { name, kind: 'enum' as const, options: (field as unknown as { options: string[] }).options }
    if (def.type === 'array') return { name, kind: 'list' as const }
    if (def.type === 'nullable') return { name, kind: 'optional' as const }
    if (/At$/.test(name)) return { name, kind: 'instant' as const }
    if (name === 'present') return { name, kind: 'count' as const }
    return { name, kind: /Day$/.test(name) ? ('day' as const) : ('text' as const) }
  })
}
function valuesOf(specs: FieldSpec[], form: FormData, prefix: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const spec of specs) {
    const raw = String(form.get(`${prefix}${spec.name}`) ?? '').trim()
    if (spec.kind === 'list') out[spec.name] = raw.split('\n').map((v) => v.trim()).filter(Boolean)
    else if (spec.kind === 'optional') out[spec.name] = raw || null
    else if (spec.kind === 'instant') out[spec.name] = raw ? new Date(raw).toISOString() : ''
    else out[spec.name] = raw
  }
  return out
}
function SchemaFields({ schema, prefix }: { schema: z.ZodTypeAny; prefix: string }) {
  const t = useProcedureWords()
  return (
    <>
      {fieldsOf(schema).map((spec) =>
        spec.kind === 'enum' ? (
          <Select key={spec.name} label={human(spec.name)} name={`${prefix}${spec.name}`} required>
            {spec.options!.map((o) => <option key={o} value={o}>{human(o)}</option>)}
          </Select>
        ) : spec.kind === 'list' ? (
          <Area key={spec.name} label={`${human(spec.name)} — ${t('one per line', 'un par ligne')}`} name={`${prefix}${spec.name}`} required />
        ) : spec.kind === 'day' ? (
          <Field key={spec.name} label={human(spec.name)} name={`${prefix}${spec.name}`} type="date" required />
        ) : spec.kind === 'instant' ? (
          <Field key={spec.name} label={human(spec.name)} name={`${prefix}${spec.name}`} type="datetime-local" required />
        ) : spec.kind === 'count' ? (
          <Field key={spec.name} label={human(spec.name)} name={`${prefix}${spec.name}`} type="number" min={0} required />
        ) : spec.kind === 'optional' ? (
          <Field key={spec.name} label={`${human(spec.name)} ${t('(optional)', '(facultatif)')}`} name={`${prefix}${spec.name}`} />
        ) : (
          <Area key={spec.name} label={human(spec.name)} name={`${prefix}${spec.name}`} required />
        ),
      )}
    </>
  )
}

function nextActs(type: MatterTypeDefinition, matter: MatterDisplay): string[] {
  const closed = isClosed(matter.acts, type)
  return [...Object.keys(type.acts), ...Object.keys(COMMON_ACTS)].filter((name) => {
    if (name === 'reopened') return closed
    if (closed) return false
    const after = actDefinition(type, name)?.after
    return !after?.length || matter.acts.some((a) => after.includes(a.act))
  })
}

export function GovernedMatterConsole({ organizationId, userId }: { organizationId: string; userId: string }) {
  const t = useProcedureWords()
  const french = t('en', 'fr') === 'fr'
  const [matters, setMatters] = useState<z.infer<typeof Summary>[] | null>(null)
  const [selected, setSelected] = useState<MatterDisplay | null>(null)
  const [mandates, setMandates] = useState<InstrumentDisplay[]>([])
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [openType, setOpenType] = useState<string>(MATTER_TYPE_KEYS[0])
  const [nextAct, setNextAct] = useState<string>('')
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])

  const load = useCallback(async (signal: AbortSignal) => {
    const list = await authorityRequest('/api/governed-matters', z.array(Summary), signal)
    const own = await authorityRequest('/api/governance/authority/mandates', z.array(InstrumentView), signal).catch(() => [] as InstrumentDisplay[])
    if (signal.aborted) return
    setMatters(list)
    setMandates(own.filter((m) => m.instrumentType === 'mandate' && m.role === 'holder' && m.effective))
  }, [])

  async function run(task: (signal: AbortSignal) => Promise<string | void>) {
    if (busy) return
    controller.current?.abort()
    const c = new AbortController()
    controller.current = c
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const message = await task(c.signal)
      if (!c.signal.aborted && message) setNotice(message)
    } catch (problem) {
      if (c.signal.aborted) return
      const code = problem instanceof AuthorityRequestError && problem.code ? ` (${problem.code})` : ''
      setError(problem instanceof z.ZodError
        ? t('Check the required fields. Nothing was submitted.', 'Vérifiez les champs requis. Rien n’a été soumis.')
        : failureText(problem, t('The request was refused.', 'La demande a été refusée.')) + code)
    } finally {
      if (!c.signal.aborted) setBusy(false)
    }
  }

  useEffect(() => {
    const c = new AbortController()
    load(c.signal).catch((problem) => {
      if (!c.signal.aborted) setError(failureText(problem, t('The matters could not be read.', 'Impossible de lire les dossiers.')))
    })
    return () => c.abort()
  }, [load, t])

  const readMatter = (id: string, signal: AbortSignal) => authorityRequest(`/api/governed-matters/${id}`, Matter, signal)
  const select = (id: string) => void run(async (signal) => {
    setSelected(await readMatter(id, signal))
    setNextAct('')
  })
  const label = (type: MatterTypeDefinition) => (french ? type.label.fr : type.label.en)
  const openDefinition = MATTER_TYPES[openType]
  const selectedType = selected ? MATTER_TYPES[selected.matterType] : null

  return (
    <div className="space-y-6">
      <div aria-live="polite">
        {notice && <p role="status" className="text-sm">{notice}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </div>

      <section aria-labelledby="matters-list" className="space-y-3 rounded border p-4">
        <h2 id="matters-list" className="text-lg font-semibold">{t('My governed matters', 'Mes dossiers régis')}</h2>
        {matters === null ? (
          <p role="status">{t('Loading…', 'Chargement…')}</p>
        ) : matters.length === 0 ? (
          <p className="text-sm">{t('You are a party to no governed matter.', 'Vous n’êtes partie à aucun dossier régi.')}</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {matters.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-2">
                <span>{MATTER_TYPES[m.matterType] ? label(MATTER_TYPES[m.matterType]) : m.matterType} · {m.title} · {human(m.lastAct)}{m.closed ? ` · ${t('closed', 'fermé')}` : ''}{m.myRole ? ` · ${human(m.myRole)}` : ''}</span>
                <Action disabled={busy} onClick={() => select(m.id)}>{t('Open', 'Ouvrir')}</Action>
              </li>
            ))}
          </ul>
        )}
      </section>

      {selected && selectedType && (
        <section aria-labelledby="matter-detail" className="space-y-3 rounded border p-4">
          <h2 id="matter-detail" className="text-lg font-semibold">{label(selectedType)} · {selected.title}</h2>
          <p className="text-sm">{t('Parties', 'Parties')}: {selected.roster.map((r) => `${r.principalUserId} (${human(r.role)})`).join(', ')}</p>
          <ol className="space-y-2 text-sm">
            {selected.acts.map((a) => (
              <li key={a.revision} className="rounded border p-2">
                <p><strong>{a.revision}. {human(a.act)}</strong> · {a.recordedBy} · {new Date(a.recordedAt).toLocaleString()}{a.decisionMandateId ? ` · ${t('decided under a mandate', 'décidé en vertu d’un mandat')}` : ''}</p>
                <dl className="grid grid-cols-[auto,1fr] gap-x-3">
                  {Object.entries(a.payload).filter(([k]) => k !== 'openedBy' && k !== 'openerRole').map(([k, v]) => (
                    <div key={k} className="contents"><dt className="font-medium">{human(k)}</dt><dd>{Array.isArray(v) ? v.join(', ') : String(v ?? '—')}</dd></div>
                  ))}
                  {a.evidenceRef && <div className="contents"><dt className="font-medium">{t('Evidence', 'Preuve')}</dt><dd>{a.evidenceRef}</dd></div>}
                </dl>
              </li>
            ))}
          </ol>
          <label className="block space-y-1 text-sm">
            <span>{t('Next act', 'Acte suivant')}</span>
            <select className={control} value={nextAct} onChange={(e) => setNextAct(e.target.value)}>
              <option value="">{t('Choose…', 'Choisir…')}</option>
              {nextActs(selectedType, selected).map((name) => <option key={name} value={name}>{human(name)}</option>)}
            </select>
          </label>
          {nextAct && (() => {
            const definition = actDefinition(selectedType, nextAct)!
            const roster = nextAct === 'party_granted' || nextAct === 'party_revoked'
            return (
              <Form busy={busy} onSubmit={(form) => void run(async (signal) => {
                const payload: Record<string, unknown> = roster
                  ? { principalUserId: String(form.get('principalUserId') ?? ''), role: String(form.get('role') ?? '') }
                  : valuesOf(fieldsOf(definition.payload), form, 'p.')
                const expected = selected.revision
                await authorityRequest(`/api/governed-matters/${selected.id}/acts`, Matter, signal, post({
                  operationId: crypto.randomUUID(),
                  expectedRevision: expected,
                  act: nextAct,
                  payload,
                  evidenceRef: String(form.get('evidenceRef') ?? '').trim() || null,
                  decisionMandateId: String(form.get('decisionMandateId') ?? '') || null,
                }))
                // Independent read: the matter must show exactly this act, by this caller, at the next revision.
                const after = await readMatter(selected.id, signal)
                const recorded = after.acts.find((a) => a.revision === expected + 1)
                if (!recorded || recorded.act !== nextAct || recorded.recordedBy !== userId)
                  throw new Error(t('The act was not read back from the server.', 'L’acte n’a pas été relu depuis le serveur.'))
                setSelected(after)
                setNextAct('')
                await load(signal)
                return t('Recorded and read back from the server.', 'Enregistré et relu depuis le serveur.')
              })}>
                {roster ? (
                  <>
                    <MemberAccount label={t('Person', 'Personne')} name="principalUserId" organizationId={organizationId} required />
                    <Select label={t('Role on this matter', 'Rôle dans ce dossier')} name="role" required>
                      {ROLES.map((r) => <option key={r} value={r}>{human(r)}</option>)}
                    </Select>
                  </>
                ) : (
                  <SchemaFields schema={definition.payload} prefix="p." />
                )}
                {!roster && (
                  <Field label={definition.evidenceRequired ? t('Evidence reference', 'Référence de la preuve') : t('Evidence reference (optional)', 'Référence de la preuve (facultatif)')}
                    name="evidenceRef" required={definition.evidenceRequired} />
                )}
                {definition.decision && (
                  <Select label={t('Decided under my mandate', 'Décidé en vertu de mon mandat')} name="decisionMandateId" required>
                    {mandates.map((m) => <option key={m.id} value={m.id}>{human(m.kind)} · {m.powers.join(', ')}</option>)}
                  </Select>
                )}
                <Action type="submit" disabled={busy}>{t('Record', 'Enregistrer')}</Action>
              </Form>
            )
          })()}
        </section>
      )}

      <section aria-labelledby="matter-open" className="space-y-3 rounded border p-4">
        <h2 id="matter-open" className="text-lg font-semibold">{t('Open a matter', 'Ouvrir un dossier')}</h2>
        <label className="block space-y-1 text-sm">
          <span>{t('Type', 'Type')}</span>
          <select className={control} value={openType} onChange={(e) => setOpenType(e.target.value)}>
            {MATTER_TYPE_KEYS.map((k) => <option key={k} value={k}>{label(MATTER_TYPES[k])}</option>)}
          </select>
        </label>
        <Form busy={busy} onSubmit={(form) => void run(async (signal) => {
          const subject = openDefinition.openerRole === 'subject' ? userId : String(form.get('subjectMemberUserId') ?? '').trim() || null
          const created = await authorityRequest('/api/governed-matters', Matter, signal, post({
            operationId: crypto.randomUUID(),
            matterType: openDefinition.key,
            title: String(form.get('title') ?? '').trim(),
            subjectMemberUserId: subject,
            opening: valuesOf(fieldsOf(openDefinition.opening), form, 'o.'),
          }))
          const after = await readMatter(created.id, signal)
          if (after.acts[0]?.act !== 'opened' || after.openedBy !== userId) throw new Error(t('The matter was not read back.', 'Le dossier n’a pas été relu.'))
          setSelected(after)
          await load(signal)
          return t('Opened and read back from the server.', 'Ouvert et relu depuis le serveur.')
        })}>
          <Field label={t('Title', 'Titre')} name="title" required minLength={3} maxLength={200} />
          {openDefinition.openerRole === 'handler' && (
            <MemberAccount label={openDefinition.subjectRequired ? t('Member concerned', 'Membre concerné') : t('Member concerned (optional)', 'Membre concerné (facultatif)')}
              name="subjectMemberUserId" organizationId={organizationId} required={openDefinition.subjectRequired} />
          )}
          <SchemaFields key={openDefinition.key} schema={openDefinition.opening} prefix="o." />
          <Action type="submit" disabled={busy}>{t('Open matter', 'Ouvrir le dossier')}</Action>
        </Form>
      </section>
    </div>
  )
}
