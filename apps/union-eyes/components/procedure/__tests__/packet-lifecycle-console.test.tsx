// @vitest-environment jsdom
/** Controlled wire/UI contracts only; no canonical actor, signing authority or actual delivery qualification. */
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { packetScope, packetHash, packetSignatureId, packetLifecycleView, recordPacketAttestation, recordPacketReceipt, packetEnvelope } from '@/lib/representation-workflows/__tests__/packet-lifecycle-fixtures'
const state = vi.hoisted(() => ({ locale: 'en', org: '11111111-1111-4111-8111-111111111111', actor: 'executive' }))
vi.mock('next-intl', () => ({ useLocale: () => state.locale }))
vi.mock('@nzila/platform-auth/entra/client', () => ({ useAuth: () => ({ userId: 'provider-subject' }) }))
vi.mock('@/lib/hooks/use-organization', () => ({ useOrganization: () => ({ userMemberships: [{ organizationId: state.org, userId: state.actor }] }) }))
vi.mock('@/lib/correspondence/typed-signature', () => ({ renderTypedSignature: async () => ({ imageUrl: 'data:image/png;base64,AA==', imageHash: 'c'.repeat(64) }) }))
import { PacketLifecycleConsole } from '../packet-lifecycle-console'
const props = { organizationId: packetScope.organizationId, grievanceId: packetScope.caseId, packetId: packetScope.packetId, packetSha256: packetHash }
let view: ReturnType<typeof packetLifecycleView>, transport: ReturnType<typeof vi.fn>, lostReadback: boolean, committed: boolean
let profiles: Array<{ id: string; displayName: string; imageHash: string; isActive: boolean }>
beforeEach(() => {
  state.locale = 'en'; state.org = packetScope.organizationId; state.actor = 'executive'
  view = packetLifecycleView(); lostReadback = false; committed = false
  profiles = [{ id: packetSignatureId, displayName: 'Synthetic Executive', imageHash: 'c'.repeat(64), isActive: true }]
  transport = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/correspondence/signatures') {
      if (init?.method === 'POST') {
        const input = JSON.parse(String(init.body)); profiles.push({ id: packetSignatureId, displayName: input.displayName,
          imageHash: input.imageHash, isActive: true }); throw new Error('Lost signature-profile acknowledgement')
      }
      return packetEnvelope(profiles)
    }
    if (init?.method === 'POST') {
      const input = JSON.parse(String(init.body)); committed = true
      if (url.endsWith('/attestation')) recordPacketAttestation(view, input.operationId)
      else recordPacketReceipt(view, input.operationId)
      throw new Error('Lost packet command acknowledgement')
    }
    if (committed && lostReadback) throw new Error('Independent readback unavailable')
    return packetEnvelope(view)
  })
  vi.stubGlobal('fetch', transport)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks() })
async function sign() {
  const signature = await screen.findByLabelText('Your active saved signature')
  await screen.findByRole('option', { name: 'Synthetic Executive' })
  fireEvent.change(signature, { target: { value: packetSignatureId } })
  fireEvent.click(screen.getByRole('checkbox', { name: /I approve this exact/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Sign this exact packet' }))
}
it.each(['en', 'fr'])('renders accessible %s source-bound actions only after actual permission projection', async locale => {
  state.locale = locale; render(<PacketLifecycleConsole {...props} />)
  const choose = locale === 'fr' ? 'Votre signature enregistrée active' : 'Your active saved signature'
  expect(await screen.findByLabelText(choose)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: locale === 'fr' ? 'Signer ce dossier précis' : 'Sign this exact packet' })).toBeDisabled()
  expect(screen.getByRole('checkbox')).not.toBeChecked()
  expect(transport.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
})
it('requires explicit approval and confirms the actual immutable command through independent readback after lost acknowledgement', async () => {
  render(<PacketLifecycleConsole {...props} />); await sign()
  expect(await screen.findByRole('status')).toHaveTextContent('confirmed by independent readback')
  expect(screen.getByText(/Synthetic Executive · executive · president/)).toBeInTheDocument()
  const writes = transport.mock.calls.filter(([url, init]) => String(url).endsWith('/attestation') && init?.method === 'POST')
  expect(writes).toHaveLength(1)
  expect(JSON.parse(String(writes[0][1].body))).toEqual({ operationId: expect.any(String), packetSha256: packetHash,
    signatureId: packetSignatureId, approveExactPacket: true })
})
it('retains the pending operation across lost response/readback and settles retry without a second command', async () => {
  lostReadback = true; render(<PacketLifecycleConsole {...props} />); await sign()
  expect(await screen.findByRole('alert')).toHaveTextContent('result is not confirmed')
  expect(screen.queryByRole('button', { name: 'Sign this exact packet' })).not.toBeInTheDocument()
  lostReadback = false
  fireEvent.click(screen.getByRole('button', { name: 'Verify or retry the same request' }))
  expect(await screen.findByRole('status')).toHaveTextContent('confirmed by independent readback')
  expect(transport.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
})
it('gives the named recipient their own exact-packet receipt command, without executive controls', async () => {
  state.actor = 'recipient'; view.permissions = { canSign: false, canAcknowledge: true }; const signed = recordPacketAttestation(view)
  render(<PacketLifecycleConsole {...props} />)
  const receipt = await screen.findByRole('button', { name: 'I acknowledge this exact downloaded packet' })
  expect(screen.queryByRole('button', { name: 'Sign this exact packet' })).not.toBeInTheDocument()
  fireEvent.click(receipt)
  expect(await screen.findByRole('status')).toHaveTextContent('confirmed by independent readback')
  const write = transport.mock.calls.find(([url, init]) => String(url).endsWith('/receipt') && init?.method === 'POST')!
  expect(JSON.parse(String(write[1].body))).toEqual({ operationId: expect.any(String), attestationRecordId: signed.recordId,
    packetSha256: packetHash, acknowledgeExactPacket: true })
  expect(screen.getByText(/Acknowledged by: recipient/)).toBeInTheDocument()
})
it('never offers unrelated staff signing/receipt controls or converts denied reads to empty success', async () => {
  view.permissions = { canSign: false, canAcknowledge: false }
  render(<PacketLifecycleConsole {...props} />)
  await screen.findByRole('button', { name: 'Reload packet approval status' })
  expect(screen.queryByRole('button', { name: 'Sign this exact packet' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'I acknowledge this exact downloaded packet' })).not.toBeInTheDocument()
  expect(transport.mock.calls.some(([url]) => url === '/api/correspondence/signatures')).toBe(false)
  transport.mockImplementation(async () => new Response('{}', { status: 403 }))
  fireEvent.click(screen.getByRole('button', { name: 'Reload packet approval status' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('status is unavailable')
})
it('preserves and verifies the exact typed profile image after lost profile acknowledgement, without approving a packet', async () => {
  profiles = []; render(<PacketLifecycleConsole {...props} />)
  await screen.findByLabelText('Your active saved signature')
  fireEvent.change(screen.getByLabelText('Name on your signature'), { target: { value: 'Synthetic Typed Executive' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save my signature profile' }))
  await waitFor(() => expect(screen.getByLabelText('Your active saved signature')).toHaveValue(packetSignatureId))
  expect(screen.getByRole('checkbox')).not.toBeChecked()
  expect(transport.mock.calls.filter(([url, init]) => String(url).includes('/handoff-packets/') && init?.method === 'POST')).toHaveLength(0)
  expect(transport.mock.calls.filter(([url, init]) => url === '/api/correspondence/signatures' && init?.method === 'POST')).toHaveLength(1)
})
it('aborts stale completion when canonical actor/context changes, preserving the new actor’s panel', async () => {
  let release!: (response: Response) => void
  transport.mockImplementationOnce(() => new Promise<Response>(resolve => { release = resolve }))
  const page = render(<PacketLifecycleConsole {...props} />)
  await waitFor(() => expect(transport).toHaveBeenCalled())
  state.actor = 'new-actor'; view.permissions = { canSign: false, canAcknowledge: false }
  page.rerender(<PacketLifecycleConsole {...props} />)
  await screen.findByRole('button', { name: 'Reload packet approval status' })
  const stale = packetLifecycleView(); recordPacketAttestation(stale)
  release(packetEnvelope(stale))
  await waitFor(() => expect(screen.queryByText(/Synthetic Executive · executive · president/)).not.toBeInTheDocument())
  expect(transport.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
})
