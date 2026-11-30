// @vitest-environment jsdom
/** Controlled HTTP responses; actual browser context/byte validation and scope cancellation. */
import { createHash, webcrypto } from 'node:crypto'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
const m = vi.hoisted(() => ({ actor: 'actual-recipient', providerSubject: 'actual-recipient', locale: 'en', fetch: vi.fn(), created: vi.fn(), revoked: vi.fn() }))
vi.mock('@nzila/platform-auth/entra/client', () => ({ useAuth: () => ({ userId: m.providerSubject }) }))
vi.mock('@/lib/hooks/use-organization', () => ({ useOrganization: () => ({ userMemberships: [{
  organizationId: '11111111-1111-4111-8111-111111111111', userId: m.actor }] }) }))
vi.mock('next-intl', () => ({ useLocale: () => m.locale }))
import { HandoffArchiveDownload } from '../handoff-archive-download'
import { ReceivedHandoffArchives } from '../received-handoff-archives'
const props = { organizationId: '11111111-1111-4111-8111-111111111111', grievanceId: '22222222-2222-4222-8222-222222222222',
  packetId: '33333333-3333-4333-8333-333333333333', sourcePacketSha256: 'a'.repeat(64) }
const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4])
function response(overrides: Record<string, string> = {}) {
  return new Response(bytes, { headers: { 'Content-Type': 'application/zip', 'Content-Length': String(bytes.length),
    'X-Handoff-Organization': props.organizationId, 'X-Handoff-Case': props.grievanceId, 'X-Handoff-Packet': props.packetId,
    'X-Handoff-Actor': m.actor, 'X-Handoff-Source-Sha256': props.sourcePacketSha256, 'X-Handoff-Seal-Verified': 'true',
    'X-Handoff-Sha256': createHash('sha256').update(bytes).digest('hex'), ...overrides } })
}
beforeEach(() => {
  vi.clearAllMocks(); m.actor = 'actual-recipient'; m.providerSubject = 'actual-recipient'; m.locale = 'en'
  vi.stubGlobal('fetch', m.fetch); vi.stubGlobal('crypto', webcrypto)
  Object.assign(URL, { createObjectURL: m.created.mockReturnValue('blob:controlled-download'), revokeObjectURL: m.revoked })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
it.each(['en', 'fr'])('downloads only after context and digest checks with %s disclosures', async locale => {
  m.locale = locale; m.fetch.mockResolvedValue(response())
  render(<HandoffArchiveDownload {...props} />)
  fireEvent.click(screen.getByRole('button'))
  await screen.findByRole('status')
  expect(m.created).toHaveBeenCalledTimes(1)
  expect(m.fetch.mock.calls[0][0]).toBe(`/api/grievances/${props.grievanceId}/handoff-packets/${props.packetId}/download`)
  expect(m.fetch.mock.calls[0][1]).toMatchObject({ redirect: 'error', credentials: 'same-origin', cache: 'no-store',
    headers: { 'x-ue-expected-organization': props.organizationId } })
  expect(screen.getByText(locale === 'fr' ? /ne certifie ni la signature/ : /does not certify an executive signature/)).toBeInTheDocument()
})
it('does not offer bytes from another organization or an unverified response', async () => {
  m.fetch.mockResolvedValue(response({ 'X-Handoff-Organization': 'foreign' }))
  render(<HandoffArchiveDownload {...props} />); fireEvent.click(screen.getByRole('button'))
  await screen.findByRole('alert'); expect(m.created).not.toHaveBeenCalled()
})
it('uses the server-resolved canonical membership when an external provider subject differs', async () => {
  m.providerSubject = 'external-entra-subject'; m.fetch.mockResolvedValue(response())
  render(<HandoffArchiveDownload {...props} />); fireEvent.click(screen.getByRole('button'))
  await screen.findByRole('status'); expect(m.created).toHaveBeenCalledTimes(1)
})
it('cancels a delayed response when the scope or authenticated account changes', async () => {
  let settle: (value: Response) => void = () => undefined
  m.fetch.mockImplementation(() => new Promise(resolve => { settle = resolve }))
  const view = render(<HandoffArchiveDownload {...props} />)
  fireEvent.click(screen.getByRole('button'))
  const oldResponse = response(); m.providerSubject = 'different-provider-account'
  view.rerender(<HandoffArchiveDownload {...props} />)
  await act(async () => { settle(oldResponse) })
  expect(m.fetch.mock.calls[0][1].signal.aborted).toBe(true)
  expect(m.created).not.toHaveBeenCalled(); expect(screen.queryByRole('status')).not.toBeInTheDocument()
})
it('discovers only the verified recipient context and refuses a foreign readback', async () => {
  const data = { organizationId: props.organizationId, grievanceId: props.grievanceId, recipientUserId: m.actor,
    packets: [{ id: props.packetId, packet_sha256: props.sourcePacketSha256, assembled_at: '2026-11-30', content_mode: 'limited' }] }
  m.fetch.mockResolvedValue(new Response(JSON.stringify({ success: true, data: { data } }), { headers: { 'Content-Type': 'application/json' } }))
  const view = render(<ReceivedHandoffArchives organizationId={props.organizationId} grievanceId={props.grievanceId} />)
  await screen.findByText(/Limited snapshot/)
  m.fetch.mockResolvedValue(new Response(JSON.stringify({ success: true, data: { data: { ...data, organizationId: '44444444-4444-4444-8444-444444444444' } } }), { headers: { 'Content-Type': 'application/json' } }))
  m.actor = 'different-account'; view.rerender(<ReceivedHandoffArchives organizationId={props.organizationId} grievanceId={props.grievanceId} />)
  await screen.findByRole('alert')
  await waitFor(() => expect(screen.queryByText(/Limited snapshot/)).not.toBeInTheDocument())
  expect(m.created).not.toHaveBeenCalled()
})
