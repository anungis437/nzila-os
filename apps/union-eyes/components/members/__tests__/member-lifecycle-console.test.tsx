// @vitest-environment jsdom
/** Controlled HTTP/DOM contract tests. Actual membership authority is exercised separately on canonical PostgreSQL. */
import React from 'react'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
const state = vi.hoisted(() => ({ org: '11111111-1111-4111-8111-111111111111', locale: 'en-CA' }))
vi.mock('@/lib/hooks/use-organization', () => ({ useOrganizationId: () => state.org }))
vi.mock('next-intl', () => ({ useLocale: () => state.locale }))
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))
import { MemberLifecycleConsole, MembershipTransferConsole } from '../member-lifecycle-console'
import type { LifecycleView, FactEvent, TransferEvent } from '@/lib/membership/lifecycle/contract'
const ORG = state.org,
  MEMBER = randomUUID(),
  OTHER = randomUUID(),
  ACTOR = 'actual-fixture-admin',
  USER = 'actual-fixture-member'
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ success: status < 400, data }), {
    status,
    headers: { 'content-type': 'application/json' },
  })
const initial = (canManage = true): LifecycleView => ({
  organizationId: ORG,
  memberId: MEMBER,
  memberUserId: USER,
  canManage,
  accountAccess: 'separate',
  headRevisions: {},
  current: [],
  scheduled: [],
  history: [],
  hasMore: false,
})
const event = (body: Record<string, unknown>): FactEvent => ({
  id: randomUUID(),
  organizationId: ORG,
  memberUserId: USER,
  facet: body.facet as FactEvent['facet'],
  value: String(body.value),
  revision: 1,
  effectiveFrom: String(body.effectiveFrom),
  effectiveUntil: body.effectiveUntil as string | null,
  reviewState: body.reviewState as FactEvent['reviewState'],
  evidenceRef: String(body.evidenceRef),
  note: body.note as string | null,
  recordedBy: ACTOR,
  recordedAt: '2026-11-29T12:00:00.000000Z',
  operationId: String(body.operationId),
})
const url = `/api/members/${MEMBER}/lifecycle`
async function fill() {
  await userEvent.selectOptions(await screen.findByLabelText('Fact'), 'membership_status')
  await userEvent.selectOptions(screen.getByLabelText('Recorded state'), 'retired')
  await userEvent.type(screen.getByLabelText('Effective from'), '2026-11-29T10:30')
  await userEvent.type(
    screen.getByLabelText('Source or evidence reference'),
    'Controlled retirement source',
  )
}
function transport(
  read: (url: string) => Response | Promise<Response>,
  post: (init: RequestInit) => Response | Promise<Response>,
) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    if (path.startsWith(url) && init?.method === 'POST') return post(init)
    if (path.startsWith(url)) return read(path)
    if (path === '/api/membership-transfers?page=1')
      return json({
        organizationId: ORG,
        events: [],
        hasMore: false,
        canManage: true,
        actorUserId: ACTOR,
        accountAccessChanged: false,
        historyRemainsInOrigin: true,
      })
    if (path === '/api/organizations')
      return new Response(JSON.stringify({ data: [{ id: OTHER, name: 'Controlled destination' }] }))
    throw Error('Unexpected ' + path)
  })
}
beforeEach(() => {
  state.org = ORG
  state.locale = 'en-CA'
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
describe('usable independent membership facts and safe command recovery', () => {
  it('retries the identical transfer receipt after a lost acknowledgement without silently granting destination access', async () => {
    let saved: TransferEvent | undefined,
      posts = 0
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/organizations')
        return json([{ id: OTHER, name: 'Controlled destination' }])
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body))
        saved ??= {
          id: randomUUID(),
          transferId: randomUUID(),
          sourceOrganizationId: ORG,
          destinationOrganizationId: OTHER,
          memberUserId: USER,
          revision: 1,
          action: 'requested',
          effectiveFrom: body.effectiveFrom,
          evidenceRef: body.evidenceRef,
          consentEvidenceRef: body.consentEvidenceRef,
          note: null,
          recordedBy: ACTOR,
          recordedAt: '2026-11-29T12:00:00Z',
          operationId: body.operationId,
        }
        if (++posts === 1) throw Error('lost response after commit')
        return json({ event: saved, replay: true })
      }
      return json({
        organizationId: ORG,
        events: saved ? [saved] : [],
        hasMore: false,
        canManage: true,
        actorUserId: ACTOR,
        accountAccessChanged: false,
        historyRemainsInOrigin: true,
      })
    })
    vi.stubGlobal('fetch', fetch)
    render(<MembershipTransferConsole memberId={MEMBER} memberUserId={USER} />)
    await userEvent.selectOptions(await screen.findByLabelText('Destination organization'), OTHER)
    await userEvent.type(
      screen.getByLabelText('Effective date and time (device time zone)'),
      '2026-11-29T10:30',
    )
    await userEvent.type(
      screen.getByLabelText('Allocation decision reference'),
      'Controlled decision',
    )
    await userEvent.type(
      screen.getByLabelText('Member consent evidence reference'),
      'Actual controlled consent record',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Request transfer' }))
    await screen.findByRole('button', { name: 'Retry verification' })
    expect(screen.getByRole('button', { name: 'Request transfer' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Retry verification' }))
    await screen.findByText(/Current recorded step/)
    const writes = fetch.mock.calls.filter(([, init]) => init?.method === 'POST')
    expect(writes).toHaveLength(2)
    expect(writes[0][1]!.body).toBe(writes[1][1]!.body)
    expect(JSON.parse(String(writes[0][1]!.body))).not.toHaveProperty('activateDestination')
    expect(screen.getByText(/This workflow does not change portal access/)).toBeVisible()
  })
  it('offers an actual member their own dispute and appeal without administrative controls or an invitation link', async () => {
    const transfer: TransferEvent = {
      id: randomUUID(),
      transferId: randomUUID(),
      sourceOrganizationId: ORG,
      destinationOrganizationId: OTHER,
      memberUserId: USER,
      revision: 1,
      action: 'requested',
      effectiveFrom: '2026-11-01T00:00:00Z',
      evidenceRef: 'Actual decision source',
      consentEvidenceRef: 'Actual consent source',
      note: null,
      recordedBy: ACTOR,
      recordedAt: '2026-11-29T12:00:00Z',
      operationId: randomUUID(),
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          organizationId: ORG,
          events: [transfer],
          hasMore: false,
          canManage: false,
          actorUserId: USER,
          accountAccessChanged: false,
          historyRemainsInOrigin: true,
        }),
      ),
    )
    render(<MembershipTransferConsole memberUserId={USER} />)
    const actions = await screen.findByLabelText('Next recorded action')
    expect(Array.from((actions as HTMLSelectElement).options).map((x) => x.value)).toEqual([
      'disputed',
      'appealed',
    ])
    expect(screen.queryByRole('button', { name: 'Request transfer' })).toBeNull()
    expect(screen.queryByRole('link', { name: /invitation workflow/ })).toBeNull()
  })
  it('keeps the same in-flight command across a locale change and translates its verified result', async () => {
    let release!: (response: Response) => void
    let view = initial()
    let saved!: FactEvent
    const fetch = transport(
      () => json(view),
      async (init) => {
        saved = event(JSON.parse(String(init.body)))
        return new Promise<Response>((resolve) => {
          release = resolve
        })
      },
    )
    vi.stubGlobal('fetch', fetch)
    const page = render(<MemberLifecycleConsole memberId={MEMBER} />)
    await fill()
    await userEvent.click(screen.getByRole('button', { name: 'Record fact' }))
    await waitFor(() => expect(release).toBeTypeOf('function'))
    const post = fetch.mock.calls.find(([, init]) => init?.method === 'POST')!
    const signal = post[1]!.signal!
    state.locale = 'fr-CA'
    page.rerender(<MemberLifecycleConsole memberId={MEMBER} />)
    expect(signal.aborted).toBe(false)
    view = { ...view, headRevisions: { membership_status: 1 }, history: [saved], current: [saved] }
    release(json({ event: saved }))
    await screen.findByText('Consigné et vérifié par une lecture indépendante.')
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
  })
  it.each(['en-CA', 'fr-CA'])(
    'renders named %s controls and keeps fact recording separate from account access',
    async (locale) => {
      state.locale = locale
      vi.stubGlobal(
        'fetch',
        transport(
          () => json(initial()),
          async () => {
            throw Error('No write requested')
          },
        ),
      )
      render(<MemberLifecycleConsole memberId={MEMBER} />)
      expect(
        await screen.findByRole('heading', {
          name: locale.startsWith('fr')
            ? 'Faits d’adhésion et continuité'
            : 'Membership facts and continuity',
        }),
      ).toBeVisible()
      expect(await screen.findByLabelText(locale.startsWith('fr') ? 'Fait' : 'Fact')).toBeVisible()
      expect(
        screen.getByText(
          locale.startsWith('fr')
            ? /L’adhésion, la représentation et l’accès au portail sont distincts/
            : /Membership, representation and portal access are separate/,
        ),
      ).toBeVisible()
    },
  )
  it('hides fact mutation controls when the actual read projection is read-only', async () => {
    vi.stubGlobal(
      'fetch',
      transport(
        () => json(initial(false)),
        async () => {
          throw Error('No write allowed')
        },
      ),
    )
    render(<MemberLifecycleConsole memberId={MEMBER} />)
    await screen.findAllByText('Unknown')
    expect(screen.queryByRole('button', { name: 'Record fact' })).toBeNull()
  })
  it('retains a potentially committed operation before the POST response, then retries the same command without another retirement record', async () => {
    let view = initial(),
      saved: ReturnType<typeof event> | undefined,
      posts = 0
    const fetch = transport(
      () => json(view),
      async (init) => {
        const body = JSON.parse(String(init.body))
        if (!saved) {
          saved = event(body)
          view = {
            ...view,
            headRevisions: { membership_status: 1 },
            current: [saved],
            history: [saved],
          } as typeof view
        }
        if (++posts === 1) throw Error('lost acknowledgement')
        return json({ event: saved, replay: true })
      },
    )
    vi.stubGlobal('fetch', fetch)
    render(<MemberLifecycleConsole memberId={MEMBER} />)
    await fill()
    await userEvent.click(screen.getByRole('button', { name: 'Record fact' }))
    await screen.findByRole('button', { name: 'Retry verification' })
    expect(screen.getByRole('button', { name: 'Record fact' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Retry verification' }))
    await screen.findByText('Recorded and independently verified.')
    const calls = fetch.mock.calls.filter(([, init]) => init?.method === 'POST')
    expect(calls).toHaveLength(2)
    expect(calls[0][1]!.body).toBe(calls[1][1]!.body)
    expect(view.history).toHaveLength(1)
  })
  it('keeps a known acceptance through withheld readback and retries readback only', async () => {
    let view = initial(),
      reads = 0
    const fetch = transport(
      () => {
        reads++
        return reads === 2 ? json({}, 503) : json(view)
      },
      async (init) => {
        const saved = event(JSON.parse(String(init.body)))
        view = {
          ...view,
          headRevisions: { membership_status: 1 },
          current: [saved],
          history: [saved],
        } as typeof view
        return json({ event: saved })
      },
    )
    vi.stubGlobal('fetch', fetch)
    render(<MemberLifecycleConsole memberId={MEMBER} />)
    await fill()
    await userEvent.click(screen.getByRole('button', { name: 'Record fact' }))
    await screen.findByRole('button', { name: 'Retry verification' })
    await userEvent.click(screen.getByRole('button', { name: 'Retry verification' }))
    await screen.findByText('Recorded and independently verified.')
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
  })
  it('refuses a mismatched organization readback instead of displaying or mutating old-context membership data', async () => {
    vi.stubGlobal(
      'fetch',
      transport(
        () => json({ ...initial(), organizationId: OTHER }),
        async () => {
          throw Error('Must not write')
        },
      ),
    )
    render(<MemberLifecycleConsole memberId={MEMBER} />)
    await screen.findByRole('alert')
    expect(screen.queryByRole('button', { name: 'Record fact' })).toBeNull()
  })
})
