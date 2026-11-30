// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { webcrypto } from 'node:crypto'
import '@testing-library/jest-dom/vitest'
import { TenantExitPanel } from './tenant-exit-panel'
import { TENANT_EXIT_BOUNDARIES } from '@/lib/tenant-exit/contract'
const scope = vi.hoisted(() => ({ org: '11111111-1111-4111-8111-111111111111' }))
vi.mock('@/contexts/organization-context', () => ({ useOrganizationId: () => scope.org }))
const org = '11111111-1111-4111-8111-111111111111',
  otherOrg = '22222222-2222-4222-8222-222222222222',
  caseId = '33333333-3333-4333-8333-333333333333',
  id = '44444444-4444-4444-8444-444444444444',
  identity = { organizationId: org, userId: 'canonical-actor' }
const json = (value: unknown) =>
  new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
function view(operationId: string) {
  return {
    id,
    ...identity,
    operationId,
    reason: 'Controlled export',
    cases: [{ kind: 'claim', id: caseId }],
    status: 'requested',
    revision: 0,
    institutionDisposition: 'blocked_missing_adopted_controller_retention_holds',
    blockReason: null,
    artifactId: null,
    transfer: null,
    createdAt: '2026-11-30T00:00:00.000001Z',
    updatedAt: '2026-11-30T00:00:00.000001Z',
    boundaries: TENANT_EXIT_BOUNDARIES,
  }
}
function install(post?: (body: Record<string, unknown>) => Promise<Response>) {
  const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') return post ? post(JSON.parse(String(init.body))) : json({})
    return String(url).includes('/candidates')
      ? json({
          items: [{ id: caseId, claimNumber: 'CASE-1', claimType: 'other' }],
          nextCursor: null,
        })
      : json({ items: [], nextCursor: null })
  })
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}
async function fill() {
  await screen.findByRole('checkbox', { name: 'CASE-1' })
  const user = userEvent.setup()
  await user.click(screen.getByRole('checkbox', { name: 'CASE-1' }))
  await user.type(
    screen.getByRole('textbox', { name: 'Reason for this export' }),
    'Controlled export',
  )
  return user
}
beforeEach(() => {
  scope.org = org
  sessionStorage.clear()
  vi.stubGlobal('crypto', webcrypto)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
describe('requester-private selected-case export UI', () => {
  it('retains the exact operation/body after lost acknowledgement and resumes without a new request', async () => {
    const posts: Record<string, unknown>[] = [],
      fetcher = install(async (body) => {
        posts.push(body)
        if (posts.length === 1) throw Error('lost response after commit')
        return json(view(String(body.operationId)))
      })
    render(<TenantExitPanel identity={identity} locale="en" />)
    const user = await fill()
    await user.click(screen.getByRole('button', { name: 'Record request' }))
    await screen.findByRole('button', { name: 'Resume saved request' })
    expect(sessionStorage.length).toBe(1)
    await user.click(screen.getByRole('button', { name: 'Resume saved request' }))
    await screen.findByText('Requested')
    expect(posts).toHaveLength(2)
    expect(posts[1]).toEqual(posts[0])
    expect(sessionStorage.length).toBe(0)
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2)
  })
  it('does not send any request when the recovery receipt cannot be stored', async () => {
    const fetcher = install()
    render(<TenantExitPanel identity={identity} locale="en" />)
    const user = await fill()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw Error('blocked storage')
    })
    await user.click(screen.getByRole('button', { name: 'Record request' }))
    await screen.findByText('Session storage is unavailable. No request was sent.')
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0)
  })
  it('refuses a foreign response and keeps the pending operation', async () => {
    install(async (body) => json({ ...view(String(body.operationId)), organizationId: otherOrg }))
    render(<TenantExitPanel identity={identity} locale="en" />)
    const user = await fill()
    await user.click(screen.getByRole('button', { name: 'Record request' }))
    await screen.findByRole('button', { name: 'Resume saved request' })
    expect(sessionStorage.length).toBe(1)
    expect(screen.queryByText('Requested')).not.toBeInTheDocument()
  })
  it('clears stale data when the active organization switches and admits no new calls in that scope', async () => {
    const fetcher = install()
    const mounted = render(<TenantExitPanel identity={identity} locale="en" />)
    await screen.findByRole('checkbox', { name: 'CASE-1' })
    scope.org = otherOrg
    mounted.rerender(<TenantExitPanel identity={identity} locale="en" />)
    await screen.findByText('The active organization changed. Reload this page to continue.')
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    const calls = fetcher.mock.calls.length
    await waitFor(() => expect(fetcher.mock.calls.length).toBe(calls))
  })
  it('shows truthful partial and blocked boundaries in French', async () => {
    install()
    render(<TenantExitPanel identity={identity} locale="fr" />)
    expect(
      screen.getByRole('heading', { name: 'Exporter les dossiers sélectionnés' }),
    ).toBeVisible()
    expect(screen.getByRole('note')).toHaveTextContent('Aucun dossier ne sera supprimé')
    await screen.findByRole('checkbox', { name: 'CASE-1' })
    expect(screen.getByRole('button', { name: 'Enregistrer la demande' })).toBeDisabled()
  })
})
