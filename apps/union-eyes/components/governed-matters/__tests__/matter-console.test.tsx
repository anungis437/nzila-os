// @vitest-environment jsdom
/** Governed matters console over controlled HTTP. This does not prove native authority or a served browser run. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

vi.mock('next-intl', () => ({ useLocale: () => 'en-CA' }))
import { GovernedMatterConsole } from '../matter-console'

const ORG = '11111111-1111-4111-8111-111111111111'
const MATTER = '22222222-2222-4222-8222-222222222222'
const ok = (data: unknown, status = 200) => new Response(JSON.stringify({ success: true, data }), { status })

let acts: Array<Record<string, unknown>>
let posts: Array<{ url: string; body: Record<string, unknown> }>
let storeDifferentAct = false
const matter = () => ({
  id: MATTER, matterType: 'human_rights_notice', title: 'Notice to the commission', subjectMemberUserId: null, openedBy: 'officer-a',
  openedAt: '2026-05-01T00:00:00.000Z', lastAct: String(acts.at(-1)!.act), revision: acts.length, closed: false, myRole: 'handler',
  acts, roster: [{ principalUserId: 'officer-a', role: 'handler' }],
})

beforeEach(() => {
  posts = []
  storeDifferentAct = false
  acts = [{ revision: 1, act: 'opened', payload: { recipientRef: 'Commission', statuteRef: 's. 40', relatedMatterRef: null, openedBy: 'officer-a', openerRole: 'handler' },
    evidenceRef: null, decisionMandateId: null, recordedBy: 'officer-a', recordedAt: '2026-05-01T00:00:00.000Z' }]
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      posts.push({ url, body })
      acts = [...acts, { revision: acts.length + 1, act: storeDifferentAct ? 'note_recorded' : body.act, payload: body.payload, evidenceRef: body.evidenceRef,
        decisionMandateId: null, recordedBy: 'officer-a', recordedAt: '2026-05-02T00:00:00.000Z' }]
      return ok(matter(), 201)
    }
    if (url === '/api/governed-matters') return ok([matter()])
    if (url === `/api/governed-matters/${MATTER}`) return ok(matter())
    if (url === '/api/governance/authority/mandates') return ok([])
    throw new Error('Unexpected ' + url)
  }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const openMatter = async () => {
  render(<GovernedMatterConsole organizationId={ORG} userId="officer-a" />)
  const list = within((await screen.findByRole('heading', { name: 'My governed matters' })).closest('section')!)
  fireEvent.click(await list.findByRole('button', { name: 'Open' }))
  return within((await screen.findByRole('heading', { name: /Statutory human-rights notice/ })).closest('section')!)
}

describe('governed matters console', () => {
  it('offers only the acts the procedure allows next, with typed fields, and reads the recorded act back', async () => {
    const detail = await openMatter()
    const next = detail.getByLabelText('Next act') as HTMLSelectElement
    const offered = [...next.options].map((o) => o.value).filter(Boolean)
    expect(offered).toContain('notice_served')
    expect(offered).not.toContain('notice_filed')
    fireEvent.change(next, { target: { value: 'notice_served' } })
    expect(detail.getByLabelText('servedDay')).toHaveAttribute('type', 'date')
    fireEvent.change(detail.getByLabelText('servedDay'), { target: { value: '2026-05-01' } })
    fireEvent.change(detail.getByLabelText('method'), { target: { value: 'Registered mail' } })
    fireEvent.change(detail.getByLabelText('Evidence reference'), { target: { value: 'receipt-1' } })
    fireEvent.click(detail.getByRole('button', { name: 'Record' }))
    expect(await screen.findByText('Recorded and read back from the server.')).toBeInTheDocument()
    expect(posts[0]).toMatchObject({ url: `/api/governed-matters/${MATTER}/acts`, body: {
      act: 'notice_served', expectedRevision: 1, payload: { servedDay: '2026-05-01', method: 'Registered mail' }, evidenceRef: 'receipt-1', decisionMandateId: null } })
  })

  it('does not claim success when the server holds a different act at that revision', async () => {
    storeDifferentAct = true
    const detail = await openMatter()
    fireEvent.change(detail.getByLabelText('Next act'), { target: { value: 'notice_served' } })
    fireEvent.change(detail.getByLabelText('servedDay'), { target: { value: '2026-05-01' } })
    fireEvent.change(detail.getByLabelText('method'), { target: { value: 'Registered mail' } })
    fireEvent.change(detail.getByLabelText('Evidence reference'), { target: { value: 'receipt-1' } })
    fireEvent.click(detail.getByRole('button', { name: 'Record' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('not read back')
    expect(screen.queryByText('Recorded and read back from the server.')).not.toBeInTheDocument()
  })
})
