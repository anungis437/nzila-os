"use client"

import { useEffect, useState } from 'react'
import { useLocale } from 'next-intl'
import Papa from 'papaparse'
import { v5 as uuidv5 } from 'uuid'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { readApiError, isRecord } from '@/lib/client/api-envelope'

type Row = { id: string; name: string; slug: string; organizationType: string; parentId: string | null; externalCode: string; provinceTerritory: string }
type Preview = { digest: string; organizations: Row[]; toCreate: string[]; alreadyPresent: string[] }

/** The same institutional code file always names the same records; a retry cannot mint replacement identities. */
export function organizationFileRows(text: string): Row[] {
  const parsed = Papa.parse<Record<string, string>>(text, { header: true, skipEmptyLines: 'greedy', transformHeader: value => value.trim() })
  if (parsed.errors.length) throw new Error(parsed.errors[0].message)
  const columns = ['code', 'parentCode', 'name', 'slug', 'type', 'region']
  if (parsed.meta.fields?.length !== columns.length || columns.some(key => !parsed.meta.fields?.includes(key))) throw new Error('Required columns: code,parentCode,name,slug,type,region')
  if (!parsed.data.length || parsed.data.length > 100) throw new Error('A file must contain 1–100 organizations')
  const rows = parsed.data.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value.trim()])))
  const roots = rows.filter(row => !row.parentCode)
  if (roots.length !== 1 || !roots[0].code) throw new Error('The file must identify one parent organization')
  const rootCode = roots[0].code
  const id = (code: string) => uuidv5(JSON.stringify({ version: 1, rootCode, externalCode: code }), uuidv5.DNS)
  return rows.map(row => ({ id: id(row.code), name: row.name, slug: row.slug, organizationType: row.type, parentId: row.parentCode ? id(row.parentCode) : null, externalCode: row.code, provinceTerritory: row.region }))
}

export function ProvisioningImport({ onSuccess }: { onSuccess: () => void }) {
  const fr = useLocale().startsWith('fr')
  const [allowed, setAllowed] = useState(false)
  const [rows, setRows] = useState<Row[]>([])
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const endpoint = '/api/admin/organizations/bulk-import'
  useEffect(() => {
    let cancelled = false
    void fetch(endpoint).then(async response => {
      if (response.status === 401 || response.status === 403) return
      if (!response.ok) throw new Error(await readApiError(response, fr ? 'Autorisation indisponible' : 'Authorization unavailable'))
      const body: unknown = await response.json()
      if (!isRecord(body) || !isRecord(body.data) || body.data.initialStatus !== 'inactive') throw new Error(fr ? 'Réponse inattendue' : 'Unexpected response')
      if (!cancelled) setAllowed(true)
    }).catch(failure => { if (!cancelled) setError(String(failure instanceof Error ? failure.message : failure)) })
    return () => { cancelled = true }
  }, [fr])
  async function submit(mode: 'preview' | 'apply') {
    setBusy(true); setError(''); setMessage('')
    try {
      const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode, organizations: rows, ...(mode === 'apply' ? { expectedDigest: preview?.digest } : {}) }) })
      if (!response.ok) throw new Error(await readApiError(response, fr ? 'La demande a échoué' : 'The request failed'))
      const body: unknown = await response.json()
      if (!isRecord(body) || !isRecord(body.data) || typeof body.data.digest !== 'string' || !Array.isArray(body.data.organizations) || !Array.isArray(body.data.toCreate) || !Array.isArray(body.data.alreadyPresent)) throw new Error(fr ? 'Réponse inattendue' : 'Unexpected response')
      const result = body.data as unknown as Preview
      if (mode === 'preview') setPreview(result)
      else {
        setMessage(fr ? `${result.toCreate.length} organisation(s) créée(s), ${result.alreadyPresent.length} déjà présente(s). Statut : inactive.` : `${result.toCreate.length} organization(s) created, ${result.alreadyPresent.length} already present. Status: inactive.`)
        setPreview(null); onSuccess()
      }
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
    finally { setBusy(false) }
  }
  if (!allowed) return error ? <p role="alert">{error}</p> : null
  return <section aria-labelledby="organization-provisioning-title" className="space-y-3 rounded-md border p-4">
    <h2 id="organization-provisioning-title" className="font-semibold">{fr ? 'Importer une nouvelle structure' : 'Import a new organization structure'}</h2>
    <p>{fr ? 'Examinez les noms, codes et liens de rattachement avant de créer les organisations. Elles restent inactives; aucun accès membre ou pouvoir n’est accordé.' : 'Review names, codes and parent relationships before creating organizations. They remain inactive; no membership or authority is granted.'}</p>
    <label htmlFor="organization-plan-file">{fr ? 'Fichier CSV (code,parentCode,name,slug,type,region)' : 'CSV file (code,parentCode,name,slug,type,region)'}</label>
    <Input id="organization-plan-file" type="file" accept=".csv,text/csv" disabled={busy} onChange={async event => {
      const file = event.currentTarget.files?.[0]
      setRows([]); setPreview(null); setError(''); setMessage('')
      if (!file) return
      try {
        if (file.size > 100_000) throw new Error(fr ? 'Le fichier dépasse 100 Ko' : 'The file exceeds 100 KB')
        setRows(organizationFileRows(await file.text()))
      } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
    }} />
    <Button disabled={!rows.length || busy} onClick={() => void submit('preview')}>{fr ? 'Examiner la structure' : 'Review structure'}</Button>
    {preview && <>
      <ul>{preview.organizations.map(row => <li key={row.id}>{row.name} — {row.externalCode} — {row.organizationType}{row.parentId ? ` → ${preview.organizations.find(parent => parent.id === row.parentId)?.name ?? ''}` : ''}</li>)}</ul>
      <p>{fr ? `${preview.toCreate.length} à créer; ${preview.alreadyPresent.length} déjà présente(s).` : `${preview.toCreate.length} to create; ${preview.alreadyPresent.length} already present.`}</p>
      <Button disabled={busy} onClick={() => void submit('apply')}>{fr ? 'Créer les organisations inactives' : 'Create inactive organizations'}</Button>
    </>}
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
  </section>
}
