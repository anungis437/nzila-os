// @vitest-environment jsdom
/** Controlled HTTP transport; not native or served-browser evidence. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

const m = vi.hoisted(() => ({ locale: 'en-CA' }))
vi.mock('next-intl', () => ({ useLocale: () => m.locale }))
import { MemberRightsPanel } from '../member-rights-panel'

const MEMBER = '11111111-1111-4111-8111-111111111111'
const answer = (data: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify({ success: true, data }), { status }))
const determinations = (outcome: string, reasons: string[] = []) =>
  ['representation', 'democratic_vote', 'office_candidacy', 'strike_ratification_vote'].map((right) => ({ right, outcome, reasons, policyVersion: outcome === 'no_adopted_policy' ? null : 2 }))

beforeEach(() => {
  m.locale = 'en-CA'
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('member rights panel', () => {
  it('says nothing is presumed when no policy is adopted', async () => {
    vi.stubGlobal('fetch', answer({ memberId: MEMBER, policy: null, determinations: determinations('no_adopted_policy', ['NO_ADOPTED_RIGHTS_POLICY']) }))
    render(<MemberRightsPanel memberId={MEMBER} />)
    expect(await screen.findByText('No rights policy has been adopted; nothing is presumed.')).toBeInTheDocument()
    expect(screen.getAllByText('No adopted rights policy')).toHaveLength(4)
  })

  it('shows each outcome and the reasons a person must review, in French', async () => {
    m.locale = 'fr-CA'
    const rows = determinations('eligible')
    rows[1] = { ...rows[1], outcome: 'requires_review', reasons: ['FACT_MISSING:standing'] }
    vi.stubGlobal('fetch', answer({ memberId: MEMBER, policy: { version: 2, versionId: MEMBER, sourceInstrument: 'Synthetic bylaw', approvedAt: null }, determinations: rows }))
    render(<MemberRightsPanel memberId={MEMBER} />)
    expect(await screen.findByText('Version de la politique 2 · Synthetic bylaw')).toBeInTheDocument()
    expect(screen.getByText('Exige l’examen d’une personne')).toBeInTheDocument()
    expect(screen.getByText('FACT_MISSING:standing')).toBeInTheDocument()
  })

  it('reports a refused read without inventing a determination', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 'FORBIDDEN', message: 'Current organization membership administration is required' }), { status: 403 })))
    render(<MemberRightsPanel memberId={MEMBER} />)
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText('Eligible under the adopted policy')).toBeNull()
  })
})
