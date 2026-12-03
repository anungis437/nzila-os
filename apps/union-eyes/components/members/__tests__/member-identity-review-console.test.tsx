// @vitest-environment jsdom
/** Controlled transport/readback coverage; no authority/native qualification claim. */
import React from 'react'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
const state = vi.hoisted(() => ({ org: '11111111-1111-4111-8111-111111111111', locale: 'en-CA' }))
vi.mock('@/lib/hooks/use-organization', () => ({ useOrganizationId: () => state.org }))
vi.mock('next-intl', () => ({ useLocale: () => state.locale }))
import { MemberIdentityReviewConsole } from '../member-identity-review-console'
const ORG = state.org,
  ROW = randomUUID(),
  UNRESOLVED = randomUUID()
const initial = () => ({
  organizationId: ORG,
  events: [],
  hasMoreEvents: false,
  candidates: [
    {
      id: ROW,
      userId: 'existing-canonical',
      name: 'Synthetic verified member',
      source: null,
      externalId: null,
      canonicalIdentity: true,
    },
    {
      id: UNRESOLVED,
      userId: 'unresolved-old-row',
      name: 'Unresolved roster record',
      source: null,
      externalId: null,
      canonicalIdentity: false,
    },
  ],
  hasMoreCandidates: false,
  sourceCounts: [{ source: null, members: 2, bound: 0 }],
  page: 1,
  noIdentityMerge: true,
})
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ success: status < 400, data }), {
    status,
    headers: { 'content-type': 'application/json' },
  })
beforeEach(() => {
  state.org = ORG
  state.locale = 'en-CA'
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
describe('usable non-destructive identity reconciliation', () => {
  it.each(['en-CA', 'fr-CA'])(
    'renders %s source counts and actual candidates with unresolved identity disclosure',
    async (locale) => {
      state.locale = locale
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => json(initial())),
      )
      render(<MemberIdentityReviewConsole />)
      expect(
        await screen.findByText(
          locale.startsWith('fr')
            ? 'Décomptes sources actuels dans cette organisation'
            : 'Current source counts in this organization',
        ),
      ).toBeVisible()
      expect(await screen.findByText(/Synthetic verified member/)).toBeVisible()
      expect(
        screen.getByText(
          locale.startsWith('fr')
            ? /Identité non résolue; ne peut être choisie/
            : /Identity unresolved; cannot be selected/,
        ),
      ).toBeVisible()
      expect(screen.queryByRole('button', { name: /merge|fusionner/i })).toBeNull()
    },
  )
  it('keeps a source-keyed review receipt through a lost response and verifies the same operation rather than opening another review', async () => {
    let view = initial(),
      saved: Record<string, unknown> | undefined,
      posts = 0
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.method) return json(view)
      const body = JSON.parse(String(init.body))
      if (!saved) {
        saved = {
          id: randomUUID(),
          reviewId: randomUUID(),
          organizationId: ORG,
          revision: 1,
          status: 'opened',
          origin: 'manual',
          sourceSystem: body.sourceSystem,
          externalMemberId: body.externalMemberId,
          reviewDigest: 'a'.repeat(64),
          candidateMemberIds: body.candidateMemberIds,
          selectedMemberId: null,
          evidenceRef: body.evidenceRef,
          note: body.note,
          recordedBy: 'verified-admin',
          recordedAt: '2026-11-29T12:00:00.000000Z',
          operationId: body.operationId,
        }
        view = { ...view, events: [saved] } as typeof view
      }
      if (++posts === 1) throw Error('lost response')
      return json({ event: saved, replay: true })
    })
    vi.stubGlobal('fetch', fetch)
    render(<MemberIdentityReviewConsole />)
    await userEvent.type(await screen.findByLabelText('Source system'), 'source-a')
    await userEvent.type(screen.getByLabelText('Exact external member identifier'), '000123')
    await userEvent.click(screen.getByRole('checkbox', { name: /Synthetic verified member/ }))
    await userEvent.type(screen.getByLabelText('Source evidence reference'), 'Controlled source')
    await userEvent.click(screen.getByRole('button', { name: 'Open review' }))
    await screen.findByRole('button', { name: 'Retry verification' })
    expect(screen.getByRole('button', { name: 'Open review' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Retry verification' }))
    await screen.findByText('Review open')
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Retry verification' })).toBeNull(),
    )
    const creates = fetch.mock.calls.filter(([, init]) => init?.method === 'POST')
    expect(creates).toHaveLength(2)
    expect(creates[0][1]!.body).toBe(creates[1][1]!.body)
    expect(JSON.parse(String(creates[1][1]!.body))).toMatchObject({
      externalMemberId: '000123',
      candidateMemberIds: [ROW],
    })
    expect(view.events).toHaveLength(1)
  })
  it('does not expose the administration panel after actual API denial', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({}, 403)),
    )
    const result = render(<MemberIdentityReviewConsole />)
    await waitFor(() => expect(result.container).toBeEmptyDOMElement())
  })
})
