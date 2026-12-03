'use client'
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useLocale } from 'next-intl'
import { z } from 'zod'
import { useOrganizationId } from '@/contexts/organization-context'
import { operationsCopy } from './operations-copy'
import { apiErrorMessage } from '@/lib/client/api-envelope'
const incidentSchema = z.object({
  id: z.guid(),
  kind: z.enum(['operational', 'privacy']),
  summary: z.string(),
  severity: z.string(),
  owner_user_id: z.string(),
  status: z.enum(['open', 'contained', 'remediated', 'closed']),
  version: z.number().int().positive(),
  privacy_review: z.unknown().nullable(),
})
const grantSchema = z.object({
  id: z.guid(),
  granteeUserId: z.string(),
  status: z.string(),
  purpose: z.string().optional(),
  expiresAt: z.string().nullable(),
})
type Incident = z.infer<typeof incidentSchema>
type Grant = z.infer<typeof grantSchema>
type Copy = typeof operationsCopy.en | typeof operationsCopy.fr
const inputClass = 'w-full min-w-0 rounded border p-2'
const buttonClass = 'min-h-11 rounded border px-3 py-2 disabled:opacity-50'
async function requestApi(path: string, body: unknown, organizationId: string) {
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: {
      'x-ue-expected-organization': organizationId,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  })
  const parsed: unknown = await response.json()
  if (!response.ok) throw new Error(apiErrorMessage(parsed, 'Operation failed'))
  return z.object({ success: z.literal(true), data: z.unknown() }).parse(parsed).data
}
export function OperationalControls() {
  const organizationId = useOrganizationId(),
    locale = useLocale()
  if (!organizationId) return null
  return (
    <Workspace
      key={organizationId}
      organizationId={organizationId}
      copy={locale.startsWith('fr') ? operationsCopy.fr : operationsCopy.en}
    />
  )
}
function Workspace({ copy, organizationId }: { copy: Copy; organizationId: string }) {
  const api = useCallback(
    (path: string, body?: unknown) => requestApi(path, body, organizationId),
    [organizationId],
  )
  const id = useId(),
    [incidents, setIncidents] = useState<Incident[]>([]),
    [grants, setGrants] = useState<Grant[]>([])
  const [busy, setBusy] = useState(false),
    [loaded, setLoaded] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('')
  const [receipt, setReceipt] = useState<Record<string, unknown> | null>(null),
    [diagnostics, setDiagnostics] = useState<unknown>(null)
  const pending = useRef(false),
    nonces = useRef(new Map<string, string>())
  const nonce = (key: string) => {
    let value = nonces.current.get(key)
    if (!value) {
      value = crypto.randomUUID()
      nonces.current.set(key, value)
    }
    return value
  }
  const load = useCallback(async () => {
    const [items, access] = await Promise.all([
      api('/api/admin/operations/incidents'),
      api('/api/admin/support-access'),
    ])
    setIncidents(z.array(incidentSchema).parse(items))
    setGrants(z.array(grantSchema).parse(access))
    setLoaded(true)
  }, [api])
  useEffect(() => {
    let active = true
    void Promise.all([api('/api/admin/operations/incidents'), api('/api/admin/support-access')])
      .then(([items, access]) => {
        if (active) {
          setIncidents(z.array(incidentSchema).parse(items))
          setGrants(z.array(grantSchema).parse(access))
          setLoaded(true)
        }
      })
      .catch(() => {
        if (active) setError(copy.failed)
      })
    return () => {
      active = false
    }
  }, [api, copy.failed])
  async function perform(work: () => Promise<void>) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await work()
      setNotice(copy.saved)
    } catch {
      setError(copy.failed)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  function formData(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    return Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>
  }
  async function create(event: FormEvent<HTMLFormElement>) {
    const fields = formData(event),
      form = event.currentTarget
    await perform(async () => {
      await api('/api/admin/operations/incidents', {
        ...fields,
        clientRequestId: nonce(`incident:${JSON.stringify(fields)}`),
      })
      await load()
      nonces.current.delete(`incident:${JSON.stringify(fields)}`)
      form.reset()
    })
  }
  async function support(event: FormEvent<HTMLFormElement>) {
    const fields = formData(event)
    await perform(async () => {
      await api('/api/admin/support-access', {
        ...fields,
        purpose: 'operational_diagnostics',
        durationMinutes: Number(fields.durationMinutes),
      })
      await load()
    })
  }
  async function change(event: FormEvent<HTMLFormElement>, incident: Incident) {
    const fields = formData(event)
    const body: Record<string, unknown> = {
      action: fields.action,
      expectedVersion: incident.version,
    }
    if (fields.action === 'assign') body.ownerUserId = fields.ownerUserId
    else {
      body.evidence = fields.evidence
      if (fields.action === 'review_privacy') {
        body.applicableLaw = fields.applicableLaw
        body.decision = fields.decision
      }
    }
    await perform(async () => {
      await api(`/api/admin/operations/incidents/${incident.id}`, body)
      await load()
    })
  }
  const text = (label: string, name: string, required = true, maxLength = 2000) => (
    <label className="block space-y-1">
      {label}
      <input className={inputClass} name={name} required={required} maxLength={maxLength} />
    </label>
  )
  return (
    <main className="mx-auto w-full max-w-5xl space-y-6 p-4">
      <h1 className="text-2xl font-bold">{copy.title}</h1>
      <p>{copy.notice}</p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <button className={buttonClass} disabled={busy} onClick={() => void perform(load)}>
        {copy.refresh}
      </button>
      {!loaded && !error && <p role="status">{copy.loading}</p>}
      <form className="space-y-3 rounded border p-4" onSubmit={create}>
        <label className="block">
          {copy.kind}
          <select className={inputClass} name="kind">
            <option value="operational">{copy.operational}</option>
            <option value="privacy">{copy.privacy}</option>
          </select>
        </label>
        {text(copy.summary, 'summary', true, 500)}
        <label className="block">
          {copy.severity}
          <select className={inputClass} name="severity">
            {(['low', 'medium', 'high', 'critical'] as const).map((value) => (
              <option key={value} value={value}>
                {copy[value]}
              </option>
            ))}
          </select>
        </label>
        <button className={buttonClass} disabled={busy}>
          {copy.create}
        </button>
      </form>
      {loaded && !incidents.length && <p>{copy.empty}</p>}
      <ol className="space-y-4">
        {incidents.map((incident) => (
          <li className="space-y-3 rounded border p-4" key={incident.id}>
            <h2 className="break-words font-semibold">{incident.summary}</h2>
            <p>
              {copy.status}: {copy.state[incident.status]} · {copy.version}: {incident.version}
            </p>
            <p className="break-all">
              {copy.owner}: {incident.owner_user_id}
            </p>
            {incident.privacy_review !== null && (
              <pre className="overflow-auto whitespace-pre-wrap break-words text-sm">
                {JSON.stringify(incident.privacy_review, null, 2)}
              </pre>
            )}
            {incident.status !== 'closed' && (
              <form
                className="space-y-3"
                aria-label={`${copy.incident} ${incident.id}`}
                onSubmit={(event) => void change(event, incident)}
              >
                <label className="block">
                  {copy.action}
                  <select required className={inputClass} name="action" defaultValue="">
                    <option value="" disabled>
                      {copy.pending}
                    </option>
                    <option value="assign">{copy.assign}</option>
                    <option value="contain">{copy.contain}</option>
                    <option value="remediate">{copy.remediate}</option>
                    <option value="close">{copy.close}</option>
                    {incident.kind === 'privacy' && (
                      <option value="review_privacy">{copy.review}</option>
                    )}
                  </select>
                </label>
                {text(copy.owner, 'ownerUserId', false, 200)}
                {text(copy.evidence, 'evidence', false)}
                {incident.kind === 'privacy' && (
                  <>
                    {text(copy.law, 'applicableLaw', false, 500)}
                    <label className="block">
                      {copy.decision}
                      <select className={inputClass} name="decision">
                        <option value="undetermined">{copy.undetermined}</option>
                        <option value="notification_required">{copy.required}</option>
                        <option value="notification_not_required">{copy.notRequired}</option>
                      </select>
                    </label>
                  </>
                )}
                <button className={buttonClass} disabled={busy}>
                  {copy.action}
                </button>
              </form>
            )}
          </li>
        ))}
      </ol>
      <section className="space-y-3 rounded border p-4" aria-labelledby={`${id}-alerts`}>
        <h2 className="text-lg font-semibold" id={`${id}-alerts`}>
          {copy.alert}
        </h2>
        <p>{copy.testNote}</p>
        <button
          className={buttonClass}
          disabled={busy}
          onClick={() =>
            void perform(async () => {
              const result = await api('/api/admin/alerts/executions/test', {
                clientRequestId: nonce('alert-test'),
                channel: 'in_app',
              })
              setReceipt(z.record(z.string(), z.unknown()).parse(result))
              nonces.current.delete('alert-test')
            })
          }
        >
          {copy.test}
        </button>
        {receipt && (
          <>
            <pre
              aria-label={copy.receipt}
              className="overflow-auto whitespace-pre-wrap break-words text-sm"
            >
              {JSON.stringify(receipt, null, 2)}
            </pre>
            <button
              className={buttonClass}
              disabled={busy}
              onClick={() =>
                void perform(async () =>
                  setReceipt(
                    z
                      .record(z.string(), z.unknown())
                      .parse(
                        await api(
                          `/api/admin/alerts/executions/test?executionId=${encodeURIComponent(String(receipt.id))}`,
                        ),
                      ),
                  ),
                )
              }
            >
              {copy.readReceipt}
            </button>
          </>
        )}
      </section>
      <section className="space-y-3 rounded border p-4">
        <h2 className="text-lg font-semibold">{copy.support}</h2>
        <form className="space-y-3" onSubmit={support}>
          {text(copy.grantee, 'granteeUserId', true, 200)}
          {text(copy.reason, 'reason', true, 1000)}
          <label className="block">
            {copy.minutes}
            <input
              className={inputClass}
              type="number"
              name="durationMinutes"
              min={1}
              max={240}
              defaultValue={30}
              required
            />
          </label>
          <button className={buttonClass} disabled={busy}>
            {copy.request}
          </button>
        </form>
        <h3>{copy.grants}</h3>
        <ul className="space-y-3">
          {grants.map((grant) => (
            <li className="space-y-2 break-all" key={grant.id}>
              <p>
                {grant.id} · {grant.granteeUserId} · {grant.status} · {grant.purpose} ·{' '}
                {grant.expiresAt}
              </p>
              {(grant.status === 'requested'
                ? ['approve', 'deny']
                : grant.status === 'approved'
                  ? ['revoke']
                  : []
              ).map((action) => (
                <button
                  className={buttonClass}
                  key={action}
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      await api(`/api/admin/support-access/${grant.id}`, { action })
                      await load()
                    })
                  }
                >
                  {copy[action as 'approve' | 'deny' | 'revoke']}
                </button>
              ))}
            </li>
          ))}
        </ul>
      </section>
      <section className="space-y-3 rounded border p-4">
        <h2 className="text-lg font-semibold">{copy.diagnostics}</h2>
        <p>{copy.diagnosticNote}</p>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            const fields = formData(event)
            void perform(async () =>
              setDiagnostics(
                await api(
                  `/api/platform/support-access/diagnostics?organizationId=${encodeURIComponent(fields.organizationId)}&grantId=${encodeURIComponent(fields.grantId)}`,
                ),
              ),
            )
          }}
        >
          {text(copy.target, 'organizationId', true, 36)}
          {text(copy.grant, 'grantId', true, 36)}
          <button className={buttonClass} disabled={busy}>
            {copy.observe}
          </button>
        </form>
        {diagnostics !== null && (
          <pre className="overflow-auto whitespace-pre-wrap break-words text-sm">
            {JSON.stringify(diagnostics, null, 2)}
          </pre>
        )}
      </section>
    </main>
  )
}
