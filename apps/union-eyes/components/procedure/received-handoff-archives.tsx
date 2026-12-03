'use client'
import { useEffect, useState } from 'react'
import { useAuth } from '@nzila/platform-auth/entra/client'
import { useOrganization } from '@/lib/hooks/use-organization'
import { z } from 'zod'
import { procedureRequest } from '@/lib/procedural-rules/client/model'
import { HandoffArchiveDownload } from './handoff-archive-download'
import { canonicalHandoffActorId } from '@/lib/representation-workflows/client/handoff-archive'
import { useProcedureWords } from './controls'
const answer = z.object({ organizationId: z.string().uuid(), grievanceId: z.string().uuid(), recipientUserId: z.string(),
  packets: z.array(z.object({ id: z.string().uuid(), packet_sha256: z.string().regex(/^[a-f0-9]{64}$/),
    assembled_at: z.string(), content_mode: z.enum(['internal', 'limited']) })).max(100) })
export function ReceivedHandoffArchives({ organizationId, grievanceId }: { organizationId: string; grievanceId: string }) {
  const t = useProcedureWords(), { userId: providerSubject } = useAuth(), { userMemberships } = useOrganization()
  const userId = providerSubject ? canonicalHandoffActorId(userMemberships, organizationId) : null
  const scope = `${organizationId}:${grievanceId}:${providerSubject}:${userId}`
  const [result, setResult] = useState<{ scope: string; packets: z.infer<typeof answer>['packets']; failed: boolean } | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    if (userId) void procedureRequest(`/api/grievances/${encodeURIComponent(grievanceId)}/handoff-packets/received`, answer, controller.signal)
      .then(value => {
        if (controller.signal.aborted) return
        if (value.organizationId !== organizationId || value.grievanceId !== grievanceId || value.recipientUserId !== userId)
          throw new Error('Handoff recipient context changed')
        setResult({ scope, packets: value.packets, failed: false })
      }).catch(() => { if (!controller.signal.aborted) setResult({ scope, packets: [], failed: true }) })
    return () => controller.abort()
  }, [organizationId, grievanceId, userId, scope])
  const packets = result?.scope === scope ? result.packets : [], failed = result?.scope === scope && result.failed
  if (!failed && !packets.length) return null
  return <section className="space-y-3 rounded border p-4" aria-label={t('Handoff archives addressed to you', 'Archives de transmission qui vous sont adressées')}>
    <h3 className="font-semibold">{t('Handoff archives addressed to you', 'Archives de transmission qui vous sont adressées')}</h3>
    {failed && <p role="alert">{t('Your handoff archives could not be loaded. Reload the case before continuing.',
      'Vos archives de transmission n’ont pas pu être chargées. Rechargez le dossier avant de continuer.')}</p>}
    {packets.map(packet => <div key={packet.id} className="space-y-2">
      <p>{packet.assembled_at} · {packet.content_mode === 'limited' ? t('Limited snapshot', 'Instantané limité') : t('Internal snapshot', 'Instantané interne')}</p>
      <HandoffArchiveDownload organizationId={organizationId} grievanceId={grievanceId} packetId={packet.id} sourcePacketSha256={packet.packet_sha256} />
    </div>)}
  </section>
}
