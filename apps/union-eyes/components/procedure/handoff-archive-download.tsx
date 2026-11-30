'use client'
import { useEffect, useRef, useState } from 'react'
import { useAuth } from '@nzila/platform-auth/entra/client'
import { useOrganization } from '@/lib/hooks/use-organization'
import { useProcedureWords } from './controls'
import { canonicalHandoffActorId, readHandoffArchive } from '@/lib/representation-workflows/client/handoff-archive'

type Props = { organizationId: string; grievanceId: string; packetId: string; sourcePacketSha256: string }
export function HandoffArchiveDownload(props: Props) {
  // A provider subject is a scope-change signal, never the canonical business principal.
  const { userId: providerSubject } = useAuth(), { userMemberships } = useOrganization()
  const actorId = providerSubject ? canonicalHandoffActorId(userMemberships, props.organizationId) : null
  return <Download key={`${props.organizationId}:${props.grievanceId}:${props.packetId}:${props.sourcePacketSha256}:${providerSubject}:${actorId}`}
    {...props} actorId={actorId} />
}
function Download({ organizationId, grievanceId, packetId, sourcePacketSha256, actorId: userId }: Props & { actorId: string | null }) {
  const t = useProcedureWords()
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState<'download' | 'failed' | null>(null)
  const active = useRef<AbortController | null>(null), inFlight = useRef(false), objectUrl = useRef<string | null>(null)
  useEffect(() => () => { active.current?.abort(); if (objectUrl.current) URL.revokeObjectURL(objectUrl.current); objectUrl.current = null }, [])
  async function download() {
    if (!userId || inFlight.current) return
    const controller = new AbortController()
    active.current = controller; inFlight.current = true; setBusy(true); setNotice(null)
    try {
      const response = await fetch(`/api/grievances/${encodeURIComponent(grievanceId)}/handoff-packets/${encodeURIComponent(packetId)}/download`, {
        cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: controller.signal,
        headers: { 'x-ue-expected-organization': organizationId },
      })
      const bytes = await readHandoffArchive(response, { organizationId, grievanceId, packetId, actorId: userId, sourcePacketSha256 }, controller.signal)
      if (controller.signal.aborted) return
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current)
      objectUrl.current = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }))
      const link = document.createElement('a')
      link.href = objectUrl.current; link.download = `handoff-${packetId}.zip`; link.hidden = true
      document.body.appendChild(link)
      try { link.click() } finally { link.remove() }
      setNotice('download')
      const issued = objectUrl.current
      window.setTimeout(() => { URL.revokeObjectURL(issued); if (objectUrl.current === issued) objectUrl.current = null }, 1000)
    } catch {
      if (!controller.signal.aborted) setNotice('failed')
    } finally {
      if (!controller.signal.aborted) { setBusy(false); inFlight.current = false }
    }
  }
  return <div className="space-y-2">
    <button type="button" className="min-h-11 rounded border px-3 py-2 text-sm disabled:opacity-50" disabled={busy || !userId}
      onClick={() => void download()}>{busy ? t('Preparing archive…', 'Préparation de l’archive…')
        : t('Download verified document archive', 'Télécharger l’archive documentaire vérifiée')}</button>
    <p className="text-sm">{t('The server integrity seal does not certify an executive signature or recipient delivery.',
      'Le sceau d’intégrité du serveur ne certifie ni la signature d’un dirigeant ni la livraison au destinataire.')}</p>
    {notice === 'download' && <p role="status">{t('The archive passed the file checks. Check your browser downloads.',
      'L’archive a passé les contrôles du fichier. Consultez les téléchargements de votre navigateur.')}</p>}
    {notice === 'failed' && <p role="alert">{t('The archive could not be verified. Reload the case and check your access before trying again.',
      'L’archive n’a pas pu être vérifiée. Rechargez le dossier et vérifiez votre accès avant de réessayer.')}</p>}
  </div>
}
