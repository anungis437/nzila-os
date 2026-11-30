// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { NextIntlClientProvider } from 'next-intl'
import { OperationalControls } from './operational-controls'
const state = vi.hoisted(() => ({
  organizationId: '11111111-1111-4111-8111-111111111111' as string | null,
}))
vi.mock('@/contexts/organization-context', () => ({
  useOrganizationId: () => state.organizationId,
}))
const answer = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ success: status < 400, data }), {
    status,
    headers: { 'content-type': 'application/json' },
  })
const view = (locale = 'en-CA') => (
  <NextIntlClientProvider locale={locale} messages={{}}>
    <OperationalControls />
  </NextIntlClientProvider>
)
beforeEach(() => {
  state.organizationId = '11111111-1111-4111-8111-111111111111'
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
describe('bilingual scoped operational controls', () => {
  it('shows failed reads without claiming an empty incident register or healthy service', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('unavailable', { status: 503 })))
    render(view())
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be verified')
    expect(screen.queryByText('No recorded incidents.')).not.toBeInTheDocument()
    expect(screen.queryByText('Loading operational records…')).not.toBeInTheDocument()
  })
  it('submits a real controlled in-app test with tenant binding and preserves uncertainty/retry identity', async () => {
    const bodies: Record<string, unknown>[] = []
    const fetcher = vi.fn().mockImplementation(async (_path, options) => {
      if (options.method === 'POST') {
        bodies.push(JSON.parse(options.body))
        throw new TypeError('Network outcome unknown')
      }
      return answer([])
    })
    vi.stubGlobal('fetch', fetcher)
    render(view())
    await screen.findByText('No recorded incidents.')
    fireEvent.click(screen.getByRole('button', { name: 'Submit test signal' }))
    await screen.findByRole('alert')
    fireEvent.click(screen.getByRole('button', { name: 'Submit test signal' }))
    await waitFor(() => expect(bodies).toHaveLength(2))
    expect(bodies[1]).toEqual(bodies[0])
    expect(bodies[0]).toMatchObject({ channel: 'in_app' })
    expect(
      fetcher.mock.calls.every(
        ([, options]) => options.headers['x-ue-expected-organization'] === state.organizationId,
      ),
    ).toBe(true)
    expect(screen.queryByLabelText('Execution receipt')).not.toBeInTheDocument()
  })
  it('shows a persisted receipt without inferring reading, monitoring or provider delivery', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementation(async (_path, options) =>
          options.method === 'POST'
            ? answer({
                id: '22222222-2222-4222-8222-222222222222',
                outcome: 'in_app_persisted',
                persisted: 1,
                read: 0,
                providerDelivery: 'not_attempted',
                serviceHealth: 'not_assessed',
              })
            : answer([]),
        ),
    )
    render(view())
    await screen.findByText('No recorded incidents.')
    fireEvent.click(screen.getByRole('button', { name: 'Submit test signal' }))
    expect(await screen.findByLabelText('Execution receipt')).toHaveTextContent('not_assessed')
    expect(screen.getByLabelText('Execution receipt')).toHaveTextContent('"read": 0')
  })
  it('has French controls and discards previous organization data on selection change', async () => {
    let release!: (response: Response) => void
    const old = new Promise<Response>((resolve) => {
      release = resolve
    })
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementation(async (_path, options) =>
          options.headers['x-ue-expected-organization'].startsWith('1111') ? old : answer([]),
        ),
    )
    const rendered = render(view('fr-CA'))
    expect(screen.getByRole('heading', { name: 'Contrôles opérationnels' })).toBeInTheDocument()
    state.organizationId = '22222222-2222-4222-8222-222222222222'
    rendered.rerender(view('fr-CA'))
    await screen.findByText('Aucun incident consigné.')
    release(
      answer([
        {
          id: '33333333-3333-4333-8333-333333333333',
          kind: 'privacy',
          summary: 'Old tenant operational record',
          severity: 'high',
          owner_user_id: 'old-admin',
          status: 'open',
          version: 1,
          privacy_review: null,
        },
      ]),
    )
    await waitFor(() =>
      expect(screen.queryByText('Old tenant operational record')).not.toBeInTheDocument(),
    )
    state.organizationId = null
    rendered.rerender(view('fr-CA'))
    expect(
      screen.queryByRole('heading', { name: 'Contrôles opérationnels' }),
    ).not.toBeInTheDocument()
  })
})
