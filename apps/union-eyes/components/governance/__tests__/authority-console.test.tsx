// @vitest-environment jsdom
/** Browser console over controlled HTTP transport. This does not prove native authority or a served browser run. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

const ORG = '11111111-1111-4111-8111-111111111111'
const MANDATE = '22222222-2222-4222-8222-222222222222'
const REQUEST = '33333333-3333-4333-8333-333333333333'
const RULE = '44444444-4444-4444-8444-444444444444'
const m = vi.hoisted(() => ({ locale: 'en-CA', org: '11111111-1111-4111-8111-111111111111', actor: 'officer-a', fetch: vi.fn() }))
vi.mock('next-intl', () => ({ useLocale: () => m.locale }))
vi.mock('@/lib/hooks/use-organization', () => ({
  useOrganizationId: () => m.org,
  useOrganization: () => ({ userMemberships: [{ organizationId: m.org, userId: m.actor }] }),
}))
vi.mock('@nzila/platform-auth/entra/client', () => ({ useAuth: () => ({ userId: 'controlled-provider-subject' }) }))
import { AuthorityConsole } from '../authority-console'

const ok = (data: unknown, status = 200) => new Response(JSON.stringify({ success: true, data }), { status })
const refused = (status: number, code: string, message: string) => new Response(JSON.stringify({ success: false, error: 'DENIED', code, message }), { status })

let mandate: Record<string, unknown>
let approval: Record<string, unknown>
let ignoreSuspend = false
let calls: Array<{ url: string; body: unknown }>
let issuedPowers: string[] | null
let dormant: Record<string, unknown>
const DORMANT_MANDATE = '66666666-6666-4666-8666-666666666666'
const ISSUED = '77777777-7777-4777-8777-777777777777'

beforeEach(() => {
  vi.clearAllMocks()
  m.locale = 'en-CA'
  m.org = ORG
  m.actor = 'officer-a'
  ignoreSuspend = false
  calls = []
  issuedPowers = null
  sessionStorage.clear()
  localStorage.clear()
  dormant = {
    principalUserId: 'former-officer', membershipActive: false, total: 2, withheld: 1,
    items: [{ id: DORMANT_MANDATE, instrumentType: 'mandate', role: 'holder', kind: 'executive_office', powers: ['approve'], caseId: null,
      status: 'active', expiresAt: '2026-12-01T00:00:00.000Z', disposition: 'revoke_mandate' }],
  }
  mandate = {
    id: MANDATE, instrumentType: 'mandate', role: 'issuer', kind: 'executive_office', powers: ['approve'],
    holderUserId: 'officer-b', issuerUserId: 'officer-a', status: 'active', effectiveAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2026-12-01T00:00:00.000Z', revokedAt: null, effective: true, reasons: [],
  }
  approval = {
    id: REQUEST, subjectType: 'rule_adoption', subjectId: RULE, proposedBy: 'officer-c', requiredApprovals: 2, approvals: 0,
    rejections: 0, riskClass: 'high', status: 'open', createdAt: '2026-01-02T00:00:00.000Z', relation: 'named_approver',
    myDecision: null, canDecide: true, denialReasons: [],
  }
  m.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      calls.push({ url, body })
      if (url.endsWith(`/approvals/${REQUEST}/decisions`)) {
        approval = { ...approval, myDecision: body.decision, approvals: 1 }
        return ok({ decisionId: '55555555-5555-4555-8555-555555555555' }, 201)
      }
      if (url === '/api/governance/authority/mandates') {
        // The server stores what the test says it stores, not necessarily what was submitted.
        issuedPowers = ['approve', 'sign']
        return ok({ mandateId: ISSUED }, 201)
      }
      if (url.endsWith(`/mandates/${DORMANT_MANDATE}/state`)) {
        dormant = { ...dormant, total: 1, items: [] }
        return ok({ mandateId: DORMANT_MANDATE, change: body.change })
      }
      if (url.endsWith(`/mandates/${MANDATE}/state`)) {
        if (body.change === 'revoke') return refused(403, 'NO_ACTIVE_ISSUANCE_RULE', 'executive_office/revoke denied: NO_ACTIVE_ISSUANCE_RULE')
        if (!ignoreSuspend) mandate = { ...mandate, status: 'suspended', effective: false, reasons: ['MANDATE_SUSPENDED'] }
        return ok({ mandateId: MANDATE, change: body.change })
      }
      throw new Error('Unexpected write ' + url)
    }
    if (url === '/api/governance/authority/mandates') return ok(issuedPowers
      ? [mandate, { ...mandate, id: ISSUED, holderUserId: 'officer-d', powers: issuedPowers }]
      : [mandate])
    if (url.startsWith('/api/governance/authority/dormant?')) return ok(dormant)
    if (url === '/api/governance/authority/approvals') return ok([approval])
    if (url === '/api/governance/authority/rules') return ok([{
      id: RULE, domain: 'executive_office', operation: 'issue', version: 1, status: 'draft', issuerCapacities: ['executive'],
      issuerMandateKind: null, issuerMandatePower: null, allowedPowers: ['approve'], maxTermDays: 365, requiresAcceptance: true,
      requiredIndependentApprovals: 1, sourceInstrument: 'Synthetic constitution art. 9', draftedBy: 'officer-c', approvedBy: [],
      createdAt: '2026-01-01T00:00:00.000Z', activatedAt: null, retiredAt: null, adoptionRequestId: REQUEST, adoptionStatus: 'open',
    }])
    if (url === '/api/governance/authority/recusals') return ok([])
    if (url === '/api/governance/trusteeships') return ok([])
    if (url.startsWith('/api/stewards')) return new Response(JSON.stringify({ success: true, data: { data: [], view: 'officer', page: 1, limit: 100 } }))
    throw new Error('Unexpected URL ' + url)
  })
  vi.stubGlobal('fetch', m.fetch)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const mount = () => render(<AuthorityConsole organizationId={ORG} userId="officer-a" />)
const section = async (name: RegExp) => within((await screen.findByRole('heading', { name })).closest('section')!)

describe('governance authority console', () => {
  it('shows the register and records an approval decision that is read back', async () => {
    mount()
    const instruments = await section(/My mandates and delegations/)
    expect(instruments.getByText('executive office')).toBeInTheDocument()
    expect(instruments.getByText('In force')).toBeInTheDocument()
    const rules = await section(/Issuance rules/)
    expect(rules.getByText(/adoption open/)).toBeInTheDocument()
    const queue = await section(/Approval queue/)
    fireEvent.change(queue.getByLabelText('Decision'), { target: { value: 'approved' } })
    fireEvent.click(queue.getByRole('button', { name: 'Record decision' }))
    await screen.findByText('Saved and read back from the server.')
    expect(calls).toEqual([{ url: `/api/governance/authority/approvals/${REQUEST}/decisions`, body: { decision: 'approved' } }])
    expect((await section(/Approval queue/)).getByText(/Your decision/)).toHaveTextContent('approved')
  })

  it('shows the kernel refusal and its code, and claims nothing', async () => {
    mount()
    fireEvent.click((await section(/My mandates and delegations/)).getByRole('button', { name: 'Revoke' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('NO_ACTIVE_ISSUANCE_RULE')
    expect(screen.queryByText('Saved and read back from the server.')).not.toBeInTheDocument()
    expect((await section(/My mandates and delegations/)).getByRole('button', { name: 'Suspend' })).toBeEnabled()
  })

  it('a write the register does not read back blocks further writes until reload', async () => {
    ignoreSuspend = true
    mount()
    fireEvent.click((await section(/My mandates and delegations/)).getByRole('button', { name: 'Suspend' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be fully confirmed')
    await waitFor(() => expect((within(screen.getByRole('heading', { name: /My mandates/ }).closest('section')!)).getByRole('button', { name: 'Suspend' })).toBeDisabled())
    ignoreSuspend = false
    fireEvent.click(screen.getByRole('button', { name: 'Reload register' }))
    await screen.findByText('Records reloaded from the server.')
    expect((await section(/My mandates and delegations/)).getByRole('button', { name: 'Suspend' })).toBeEnabled()
  })

  it('suspending an issued mandate is read back as suspended', async () => {
    mount()
    fireEvent.click((await section(/My mandates and delegations/)).getByRole('button', { name: 'Suspend' }))
    await screen.findByText('Saved and read back from the server.')
    const instruments = await section(/My mandates and delegations/)
    expect(instruments.getByText(/MANDATE_SUSPENDED/)).toBeInTheDocument()
    expect(instruments.getByRole('button', { name: 'Resume' })).toBeInTheDocument()
  })

  it('a mandate stored with other powers than submitted is not confirmed', async () => {
    mount()
    const issue = await section(/Issue a mandate/)
    fireEvent.change(issue.getByLabelText('Holder'), { target: { value: 'officer-d' } })
    fireEvent.change(issue.getByLabelText('Kind'), { target: { value: 'executive_office' } })
    fireEvent.change(issue.getByLabelText('Powers (comma separated)'), { target: { value: 'approve' } })
    fireEvent.change(issue.getByLabelText('Effective from'), { target: { value: '2026-02-01T09:00' } })
    fireEvent.change(issue.getByLabelText('Expires at'), { target: { value: '2026-11-01T09:00' } })
    fireEvent.click(issue.getByRole('button', { name: 'Submit' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be fully confirmed')
    expect(calls).toEqual([expect.objectContaining({ url: '/api/governance/authority/mandates', body: expect.objectContaining({ holderUserId: 'officer-d', powers: ['approve'] }) })])
  })

  it('keeps prepared mandates in session storage only and clears other tenants and legacy copies', async () => {
    localStorage.setItem(`ue.governance.prepared-mandates.${ORG}.officer-a`, '[]')
    sessionStorage.setItem('ue.governance.prepared-mandates.99999999-9999-4999-8999-999999999999.officer-a', '[]')
    sessionStorage.setItem(`ue.governance.prepared-mandates.${ORG}.officer-z`, '[]')
    mount()
    await section(/Issue a mandate/)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it('lists dormant authority and reads back each governed ending', async () => {
    mount()
    const panel = await section(/Dormant authority before reinstatement/)
    fireEvent.change(panel.getByLabelText('Member'), { target: { value: 'former-officer' } })
    fireEvent.click(panel.getByRole('button', { name: 'Show dormant authority' }))
    expect(await panel.findByText(/Dormant instruments: 2 · not yours to end: 1/)).toBeInTheDocument()
    fireEvent.click(panel.getByRole('button', { name: 'Revoke mandate' }))
    await screen.findByText('Saved and read back from the server.')
    expect(calls).toContainEqual({ url: `/api/governance/authority/mandates/${DORMANT_MANDATE}/state`, body: { change: 'revoke' } })
    expect(panel.getByText(/Dormant instruments: 1/)).toBeInTheDocument()
    expect(panel.queryByRole('button', { name: 'Revoke mandate' })).not.toBeInTheDocument()
  })

  it('reads in French', async () => {
    m.locale = 'fr-CA'
    mount()
    expect(await screen.findByRole('heading', { name: 'Mes mandats et délégations' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'File des approbations' })).toBeInTheDocument()
  })

  it('refuses to work in an organization other than the bound one', async () => {
    m.org = '99999999-9999-4999-8999-999999999999'
    mount()
    expect(await screen.findByRole('alert')).toHaveTextContent('The organization changed')
    expect(m.fetch).not.toHaveBeenCalled()
  })
})
