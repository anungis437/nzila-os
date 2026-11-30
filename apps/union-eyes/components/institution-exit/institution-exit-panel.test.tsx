// @vitest-environment jsdom
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { InstitutionExitPanel } from './institution-exit-panel'
import { INSTITUTION_EXIT_BLOCKERS } from '@/lib/institution-exit/contract'
const state = vi.hoisted(() => ({ org: '11111111-1111-4111-8111-111111111111' }))
vi.mock('@/contexts/organization-context', () => ({ useOrganizationId: () => state.org }))
const identity = { organizationId: state.org, userId: 'canonical-account' },
  at = '2026-11-30T10:00:00.123456Z',
  id = '22222222-2222-4222-8222-222222222222'
beforeEach(() => {
  state.org = identity.organizationId
  sessionStorage.clear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
it('keeps an unavailable listing unknown instead of claiming there are no requests', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('', { status: 503 })),
  )
  render(<InstitutionExitPanel identity={identity} locale="en" platformMetadata={false} />)
  await screen.findByRole('alert')
  expect(screen.queryByText('No requests in this page.')).toBeNull()
  expect(screen.getByRole('button', { name: 'Reload request page' })).toBeTruthy()
})
it('keeps a lost acknowledgement as the exact saved operation and retries it once in the same account', async () => {
  const bodies: Record<string, unknown>[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: unknown, options?: RequestInit) => {
      if (!options?.method) return Response.json({ items: [], nextCursor: null })
      const body = JSON.parse(options.body as string)
      bodies.push(body)
      if (bodies.length === 1) throw Error('lost acknowledgement')
      return Response.json({
        id,
        ...identity,
        targetOrganizationId: identity.organizationId,
        operationId: body.operationId,
        reason: body.reason,
        declaredObjects: body.declaredObjects,
        phase: 'open',
        status: 'blocked',
        scopeBasis: 'requester_declared_unverified',
        coverage: 'unknown',
        organizationComplete: false,
        controllerAuthority: 'not_adopted',
        retention: 'not_adopted',
        holds: 'not_verified',
        liveDeletion: 'disabled',
        externalTransferVerified: false,
        blockers: [...INSTITUTION_EXIT_BLOCKERS],
        receipts: [],
        receiptHistory: 'verified',
        createdAt: at,
        updatedAt: at,
      })
    }),
  )
  render(<InstitutionExitPanel identity={identity} locale="en" platformMetadata={false} />)
  await screen.findByText('No requests in this page.')
  fireEvent.change(screen.getByLabelText('Reason for the request'), {
    target: { value: 'Owned metadata request' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Record request' }))
  await screen.findByRole('button', { name: 'Retry the saved operation' })
  expect(bodies).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'Retry the saved operation' }))
  await screen.findByText(
    'The request or receipt was recorded. Institutional exit remains blocked.',
  )
  expect(bodies).toHaveLength(2)
  expect(bodies[1]).toEqual(bodies[0])
  expect(screen.queryByRole('button', { name: /delete|erase/i })).toBeNull()
})
it('shows the French blocked scope and prevents work after the active organization changes', async () => {
  const fetcher = vi.fn(async () => Response.json({ items: [], nextCursor: null }))
  vi.stubGlobal('fetch', fetcher)
  const page = render(
    <InstitutionExitPanel identity={identity} locale="fr" platformMetadata={false} />,
  )
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce())
  expect(screen.getByText(/La sortie demeure bloquée/)).toBeTruthy()
  expect(screen.queryByLabelText(/organisation visée/)).toBeNull()
  state.org = id
  page.rerender(<InstitutionExitPanel identity={identity} locale="fr" platformMetadata={false} />)
  await screen.findByText('L’organisation active a changé. Rechargez la page pour continuer.')
  expect(screen.queryByRole('button', { name: 'Enregistrer la demande' })).toBeNull()
  expect(fetcher).toHaveBeenCalledOnce()
})
