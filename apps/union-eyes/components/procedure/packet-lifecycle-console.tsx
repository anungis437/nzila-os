'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { useAuth } from '@nzila/platform-auth/entra/client'
import { useOrganization } from '@/lib/hooks/use-organization'
import { envelopeRows } from '@/lib/client/api-envelope'
import { renderTypedSignature } from '@/lib/correspondence/typed-signature'
import { canonicalHandoffActorId } from '@/lib/representation-workflows/client/handoff-archive'
import { loadPacketLifecycle, retryPacketLifecycle, type PacketLifecyclePending } from '@/lib/representation-workflows/client/packet-lifecycle'
import type { PacketLifecycleView } from '@/lib/representation-workflows/packet-lifecycle-contract'
import { useProcedureWords } from './controls'

type Props = { organizationId: string; grievanceId: string; packetId: string; packetSha256: string }
const Profiles = z.array(z.object({ id: z.string().uuid(), displayName: z.string(), displayTitle: z.string().nullable().optional(),
  imageHash: z.string().regex(/^[0-9a-f]{64}$/), isActive: z.boolean() }).passthrough())
type PendingProfile = { displayName: string; source: 'typed'; imageUrl: string; imageHash: string }
export function PacketLifecycleConsole(props: Props) {
  const { userId: providerSubject } = useAuth(), { userMemberships } = useOrganization()
  const actorId = providerSubject ? canonicalHandoffActorId(userMemberships, props.organizationId) : null
  return <Panel key={`${props.organizationId}:${props.grievanceId}:${props.packetId}:${props.packetSha256}:${providerSubject}:${actorId}`}
    {...props} actorId={actorId} />
}
function Panel({ organizationId, grievanceId: caseId, packetId, packetSha256, actorId }: Props & { actorId: string | null }) {
  const t = useProcedureWords(), [view, setView] = useState<PacketLifecycleView | null>(null)
  const [profiles, setProfiles] = useState<z.infer<typeof Profiles>>([]), [chosen, setChosen] = useState('')
  const [typedName, setTypedName] = useState(''), [approved, setApproved] = useState(false)
  const [profilePending, setProfilePending] = useState<PendingProfile | null>(null)
  const [pending, setPending] = useState<PacketLifecyclePending | null>(null)
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState<'confirmed' | 'uncertain' | 'unavailable' | 'rejected' | null>(null)
  const active = useRef<AbortController | null>(null), inFlight = useRef(false)
  const load = useCallback(async (signal: AbortSignal) => {
    if (!actorId) throw new Error('No canonical actor')
    const next = await loadPacketLifecycle({ organizationId, caseId, packetId }, fetch, signal)
    if (next.packetSha256 !== packetSha256) throw new Error('Packet source changed')
    return next
  }, [actorId, organizationId, caseId, packetId, packetSha256])
  useEffect(() => {
    const controller = new AbortController(); active.current = controller
    void load(controller.signal).then(next => { if (!controller.signal.aborted) setView(next) }).catch(() => {
      if (!controller.signal.aborted) setNotice('unavailable')
    })
    return () => { controller.abort(); active.current?.abort() }
  }, [load])
  useEffect(() => {
    if (!view?.permissions.canSign) return
    const controller = new AbortController()
    void fetch('/api/correspondence/signatures', { cache: 'no-store', signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error('Signature profiles unavailable')
      const rows = Profiles.parse(envelopeRows(await response.json())).filter(row => row.isActive)
      if (!controller.signal.aborted) setProfiles(rows)
    }).catch(() => { if (!controller.signal.aborted) setNotice('unavailable') })
    return () => controller.abort()
  }, [view?.permissions.canSign])
  async function perform(command: PacketLifecyclePending) {
    if (!actorId || inFlight.current) return
    inFlight.current = true; setBusy(true); setPending(command); setNotice(null)
    const controller = new AbortController(); active.current = controller
    try {
      const result = await retryPacketLifecycle(command, fetch, controller.signal)
      if (controller.signal.aborted) return
      if (result.confirmed) { setView(result.view); setPending(null); setApproved(false); setNotice('confirmed') }
      else if ('rejected' in result) { setView(result.view); setPending(null); setApproved(false); setNotice('rejected') }
      else { if (result.view) setView(result.view); setNotice('uncertain') }
    } finally { if (!controller.signal.aborted) { setBusy(false); inFlight.current = false } }
  }
  async function refresh() {
    if (inFlight.current) return
    const controller = new AbortController(); active.current = controller; inFlight.current = true; setBusy(true)
    try {
      const next = await load(controller.signal)
      if (!controller.signal.aborted) { setView(next); setNotice(pending ? 'uncertain' : null) }
    } catch { if (!controller.signal.aborted) setNotice('unavailable') }
    finally { if (!controller.signal.aborted) { inFlight.current = false; setBusy(false) } }
  }
  async function saveSignature() {
    if (inFlight.current || pending || (!profilePending && !typedName.trim())) return
    const controller = new AbortController(); active.current = controller; inFlight.current = true; setBusy(true)
    try {
      const rendered = profilePending ? null : await renderTypedSignature(typedName)
      if (controller.signal.aborted) return
      const issued = profilePending ?? { displayName: typedName.trim(), source: 'typed' as const, imageUrl: rendered!.imageUrl, imageHash: rendered!.imageHash }
      setProfilePending(issued)
      const matches = (rows: z.infer<typeof Profiles>) => rows.find(row => row.imageHash === issued.imageHash && row.displayName === issued.displayName)
      if (profilePending) {
        const before = await fetch('/api/correspondence/signatures', { cache: 'no-store', signal: controller.signal })
        if (!before.ok) throw new Error('Signature profile recovery read unavailable')
        const rows = Profiles.parse(envelopeRows(await before.json())).filter(row => row.isActive), saved = matches(rows)
        if (saved) {
          if (!controller.signal.aborted) { setProfiles(rows); setChosen(saved.id); setTypedName(''); setProfilePending(null); setNotice(null) }
          return
        }
      }
      try {
        await fetch('/api/correspondence/signatures', { method: 'POST', signal: controller.signal,
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(issued) })
      } catch { if (controller.signal.aborted) return }
      // Only own independent profile readback settles the staged image; it never approves the packet.
      const read = await fetch('/api/correspondence/signatures', { cache: 'no-store', signal: controller.signal })
      if (!read.ok) throw new Error('Signature profile readback failed')
      const rows = Profiles.parse(envelopeRows(await read.json())).filter(row => row.isActive), saved = matches(rows)
      if (!saved) throw new Error('Signature profile not confirmed')
      if (!controller.signal.aborted) { setProfiles(rows); setChosen(saved.id); setTypedName(''); setProfilePending(null); setNotice(null) }
    } catch { if (!controller.signal.aborted) setNotice('unavailable') }
    finally { if (!controller.signal.aborted) { setBusy(false); inFlight.current = false } }
  }
  const attestation = view?.records.find(row => row.kind === 'packet_executive_attestation')
  const receipt = view?.records.find(row => row.kind === 'packet_recipient_receipt')
  const scope = { organizationId, caseId, packetId, actorId: actorId ?? '' }
  return <section aria-label={t('Exact packet approval and receipt', 'Approbation et réception du dossier précis')} className="space-y-3 border-t py-3">
    <h4>{t('Executive sign-off for this packet', 'Signature du dirigeant pour ce dossier précis')}</h4>
    <p>{t('The signature approves this exact packet and digest. It grants no access and does not prove email delivery or a certificate signature.',
      'La signature approuve ce dossier et son empreinte précis. Elle n’accorde aucun accès et ne prouve ni la livraison d’un courriel ni une signature par certificat.')}</p>
    <dl><dt>{t('Packet being reviewed', 'Dossier à examiner')}</dt><dd>{packetId}</dd>
      <dt>{t('Digest being approved', 'Empreinte à approuver')}</dt><dd className="break-all">{packetSha256}</dd></dl>
    <p>{t('This approval remains evidence for the recorded snapshot. Later case changes require a new packet and a new review.',
      'Cette approbation demeure une preuve pour l’instantané consigné. Toute modification ultérieure du dossier exige un nouveau dossier de transmission et un nouvel examen.')}</p>
    {attestation?.kind === 'packet_executive_attestation' && <dl>
      <dt>{t('Signed by', 'Signé par')}</dt><dd>{attestation.value.displayName} · {attestation.value.signedBy} · {attestation.value.executiveOffice}</dd>
      <dt>{t('Recorded signature time', 'Heure consignée de signature')}</dt><dd>{attestation.value.signedAt}</dd>
      <dt>{t('Approved packet digest', 'Empreinte du dossier approuvé')}</dt><dd className="break-all">{attestation.value.packetSha256}</dd>
      <dt>{t('Attestation reference', 'Référence de l’attestation')}</dt><dd>{attestation.recordId}</dd>
    </dl>}
    {view?.permissions.canSign && !attestation && !pending && <form onSubmit={event => {
      event.preventDefault(); if (!actorId || !chosen || !approved) return
      void perform({ ...scope, kind: 'attestation', command: { operationId: crypto.randomUUID(), packetSha256,
        signatureId: chosen, approveExactPacket: true } })
    }} className="space-y-2">
      <label>{t('Your active saved signature', 'Votre signature enregistrée active')}<select aria-label={t('Your active saved signature', 'Votre signature enregistrée active')}
        value={chosen} onChange={event => setChosen(event.target.value)} disabled={busy || !!profilePending} required className="min-h-11 border p-2">
        <option value="">{t('Choose your signature', 'Choisissez votre signature')}</option>
        {profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.displayName}{profile.displayTitle ? ` · ${profile.displayTitle}` : ''}</option>)}
      </select></label>
      <label className="block"><input type="checkbox" checked={approved} disabled={busy || !!profilePending} onChange={event => setApproved(event.target.checked)} />{' '}
        {t('I approve this exact handoff packet and the digest shown above.', 'J’approuve ce dossier de transmission précis et l’empreinte affichée ci-dessus.')}</label>
      <button className="min-h-11 border px-3" disabled={busy || !!profilePending || !approved || !chosen} type="submit">{t('Sign this exact packet', 'Signer ce dossier précis')}</button>
    </form>}
    {view?.permissions.canSign && !attestation && !pending && <details><summary>{t('Create a typed signature profile', 'Créer une signature typographique')}</summary>
      <label>{t('Name on your signature', 'Nom de votre signature')}<input className="min-h-11 border p-2" value={typedName} maxLength={255}
        onChange={event => setTypedName(event.target.value)} disabled={busy || !!profilePending} /></label>
      <button type="button" className="min-h-11 border px-3" disabled={busy || (!profilePending && !typedName.trim())} onClick={() => void saveSignature()}>{profilePending
        ? t('Verify or retry my saved signature', 'Vérifier ou réessayer ma signature enregistrée') : t('Save my signature profile', 'Enregistrer ma signature')}</button>
      <p>{t('Saving a signature profile does not approve this packet.', 'L’enregistrement d’une signature n’approuve pas ce dossier.')}</p>
    </details>}
    <h4>{t('Named recipient acknowledgement', 'Accusé de réception du destinataire nommé')}</h4>
    <p>{t('The named recipient must download this packet after executive approval, then reload its status and acknowledge it through their own account.',
      'Le destinataire nommé doit télécharger ce dossier après la signature du dirigeant, puis actualiser son état et en accuser réception avec son propre compte.')}</p>
    {receipt?.kind === 'packet_recipient_receipt' && <p>{t('Acknowledged by', 'Réception confirmée par')}: {receipt.value.receivedBy} · {receipt.value.receivedAt} · {receipt.recordId}</p>}
    {view?.permissions.canAcknowledge && attestation && !receipt && !pending && <button type="button" disabled={busy}
      className="min-h-11 border px-3" onClick={() => void perform({ ...scope, kind: 'receipt', command: { operationId: crypto.randomUUID(),
        attestationRecordId: attestation.recordId, packetSha256, acknowledgeExactPacket: true } })}>
      {t('I acknowledge this exact downloaded packet', 'J’accuse réception de ce dossier précis téléchargé')}</button>}
    {pending && <button type="button" className="min-h-11 border px-3" disabled={busy} onClick={() => void perform(pending)}>
      {t('Verify or retry the same request', 'Vérifier ou réessayer la même demande')}</button>}
    <button type="button" className="min-h-11 border px-3" disabled={busy || !actorId} onClick={() => void refresh()}>{t('Reload packet approval status', 'Actualiser l’état de signature du dossier')}</button>
    {notice === 'confirmed' && <p role="status">{t('The exact request was confirmed by independent readback.', 'La demande précise a été confirmée par une lecture indépendante.')}</p>}
    {notice === 'uncertain' && <p role="alert">{t('The result is not confirmed. Keep this request and verify or retry it; do not create another signature or receipt.',
      'Le résultat n’est pas confirmé. Conservez cette demande et vérifiez-la ou réessayez-la; ne créez pas une autre signature ou réception.')}</p>}
    {notice === 'unavailable' && <p role="alert">{t('Packet approval status is unavailable. Reload and check your current access.', 'L’état de signature est indisponible. Actualisez et vérifiez votre accès actuel.')}</p>}
    {notice === 'rejected' && <p role="alert">{t('The request was refused, and independent readback found no matching record. Review the current packet and permissions before continuing.',
      'La demande a été refusée et une lecture indépendante n’a trouvé aucun enregistrement correspondant. Vérifiez le dossier actuel et les autorisations avant de continuer.')}</p>}
  </section>
}
