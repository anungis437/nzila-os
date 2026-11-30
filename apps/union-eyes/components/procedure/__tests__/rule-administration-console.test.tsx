// @vitest-environment jsdom
/** Browser forms use controlled HTTP transport. This does not prove native authority, real source admission or staging. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { ORG, ID, CBA, source, rule, calendar, envelope } from './admin-fixtures'
const m = vi.hoisted(() => ({
  locale: 'en-CA',
  org: '11111111-1111-4111-8111-111111111111',
  actor:'reviewer',
  fetch: vi.fn(),
  source: vi.fn(),
}))
vi.mock('next-intl', () => ({ useLocale: () => m.locale }))
vi.mock('@/lib/hooks/use-organization', () => ({ useOrganizationId: () => m.org, useOrganization:()=>({userMemberships:[{organizationId:m.org,userId:m.actor}]}) }))
vi.mock('@nzila/platform-auth/entra/client',()=>({useAuth:()=>({userId:'controlled-provider-subject'})}))
vi.mock('@/lib/cba/source-client', () => ({ readAgreementSourceClient: m.source }))
import { RuleAdministrationConsole } from '../rule-administration-console'
import { AgreementPicker } from '../agreement-picker'
let current: ReturnType<typeof rule>
let uncertain = false,
  readbackFailure = false,
  written = false
beforeEach(() => {
  vi.clearAllMocks()
  m.locale = 'en-CA'
  m.org = ORG
  m.actor='reviewer'
  current = rule()
  uncertain = false
  readbackFailure = false
  written = false
  m.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/cbas?'))
      return new Response(
        JSON.stringify({
          cbas: [{ id: CBA, title: 'Synthetic agreement', cbaNumber: 'SYN', version: 2 }],
          total: 1,
        }),
      )
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      written = true
      if (url.endsWith('/lifecycle')) {
        const from = current.status
        current = {
          ...current,
          status: body.target,
          reviewedBy: body.target === 'reviewed' ? 'reviewer' : current.reviewedBy,
          adoptedBy: body.target === 'adopted' ? 'reviewer' : null,
        }
        if (uncertain) throw new TypeError('lost response')
        return envelope({ id: ID, from, to: body.target })
      }
      return envelope({ ...current, id: ID, origin: 'human_authored', status: 'draft' })
    }
    if (written && readbackFailure) throw new TypeError('readback unavailable')
    if (url.endsWith('/sources')) return envelope([source])
    if (url.endsWith('/rule-sets')) return envelope([current])
    if (url.endsWith('/holiday-calendars')) return envelope([calendar])
    throw new Error('Unexpected URL ' + url)
  })
  vi.stubGlobal('fetch', m.fetch)
  m.source.mockResolvedValue({
    agreementId: CBA,
    agreementVersion: 2,
    source: { contentHash: 'c'.repeat(64) },
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
const mount = (userId = 'reviewer', canDraft = true, canAdopt = true) =>{
  m.actor=userId
  return render(
    <RuleAdministrationConsole
      organizationId={ORG}
      userId={userId}
      canDraft={canDraft}
      canAdopt={canAdopt}
    />,
  )}
const ruleArticle = () =>
  screen.getByRole('heading', { name: /sample-a\/standard/ }).closest('article')!
function decide(target: string) {
  const article = within(ruleArticle())
  fireEvent.change(article.getByRole('combobox', { name: 'Lifecycle action' }), {
    target: { value: target },
  })
  fireEvent.change(article.getByLabelText('Reason for this decision'), {
    target: { value: 'Checked synthetic source' },
  })
  fireEvent.submit(article.getByRole('button', { name: 'Record decision' }).closest('form')!)
}
describe('procedure administration browser contract', () => {
  it.each(['en-CA', 'fr-CA'])(
    'reads actual origin/reviewer metadata and localized primary+formal mapping choices in %s',
    async (locale) => {
      m.locale = locale
      current.status = 'reviewed'
      current.reviewedBy = 'actual-reviewer'
      mount()
      await screen.findByText(/actual-reviewer/)
      expect(screen.getByText(/calendar-reviewer/)).toBeInTheDocument()
      const revise = screen.getByRole('button', {
        name: locale.startsWith('fr')
          ? 'Utiliser cette version pour une révision'
          : 'Use this version as a revised draft',
      })
      fireEvent.click(revise)
      const statuses = screen.getAllByRole('combobox', {
        name: locale.startsWith('fr') ? 'Statut du dossier' : 'Case status',
      })
      for (const status of [
        'submitted',
        'under_review',
        'assigned',
        'investigation',
        'pending_documentation',
        'resolved',
        'rejected',
        'filed',
        'arbitration',
      ])
        expect(
          within(statuses[0])
            .getAllByRole('option')
            .some((o) => (o as HTMLOptionElement).value === status),
        ).toBe(true)
    },
  )
  it('posts actual lifecycle contract with no actor/org assertion and independently reads resulting status', async () => {
    mount()
    await screen.findByText(/calendar-reviewer/)
    decide('reviewed')
    await screen.findByText('Saved and read back from the server.')
    const call = m.fetch.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(call?.[0]).toBe(`/api/procedural-rules/rule-sets/${ID}/lifecycle`)
    expect(JSON.parse(call?.[1].body)).toEqual({
      target: 'reviewed',
      reason: 'Checked synthetic source',
    })
    expect(within(ruleArticle()).getByRole('option', { name: 'Adopted' })).toBeInTheDocument()
  })
  it('honors actual drafter separation and read-only role props', async () => {
    mount('drafter')
    await screen.findByText(/calendar-reviewer/)
    expect(
      within(ruleArticle()).queryByRole('option', { name: 'Reviewed' }),
    ).not.toBeInTheDocument()
    cleanup()
    mount('viewer', false, false)
    await screen.findByText(/calendar-reviewer/)
    expect(screen.queryByRole('button', { name: 'Save rule draft' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Record decision' })).not.toBeInTheDocument()
  })
  it.each(['lost-write', 'readback'])(
    'locks writes after %s uncertainty and reconciles by GET without replaying POST',
    async (kind) => {
      uncertain = kind === 'lost-write'
      readbackFailure = kind === 'readback'
      mount()
      await screen.findByText(/calendar-reviewer/)
      decide('reviewed')
      await screen.findByRole('alert')
      expect(screen.getByRole('button', { name: 'Save rule draft' })).toBeDisabled()
      expect(m.fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
      uncertain = false
      readbackFailure = false
      fireEvent.click(screen.getByRole('button', { name: 'Reload procedural records' }))
      await screen.findByText('Records reloaded from the server. Review them before continuing.')
      expect(screen.getByRole('button', { name: 'Save rule draft' })).not.toBeDisabled()
      expect(m.fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
    },
  )
  it('refuses a missing source day count instead of silently submitting zero days', async () => {
    mount()
    await screen.findByText(/calendar-reviewer/)
    fireEvent.click(screen.getByRole('button', { name: 'Use this version as a revised draft' }))
    fireEvent.change(screen.getByLabelText('Number of counted days'), { target: { value: '' } })
    fireEvent.submit(screen.getByRole('button', { name: 'Save rule draft' }).closest('form')!)
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was submitted')
    expect(m.fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0)
  })
  it('preserves source identifiers and mixed-model mappings when copying a real version into a new draft', async () => {
    mount()
    await screen.findByText(/calendar-reviewer/)
    fireEvent.click(screen.getByRole('button', { name: 'Use this version as a revised draft' }))
    const save = screen.getByRole('button', { name: 'Save rule draft' })
    fireEvent.submit(save.closest('form')!)
    await waitFor(() =>
      expect(m.fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true),
    )
    const data = JSON.parse(m.fetch.mock.calls.find(([, init]) => init?.method === 'POST')![1].body)
    expect(data.ruleKey).toBe('sample-a/standard')
    expect(data.origin).toBe('human_authored')
    expect(data.definition.stages[0].key).toBe('L1')
    expect(data.definition.clocks[0]).toMatchObject({
      key: 'Filing.V1',
      triggerEvent: 'Notice/Received',
      stageKey: 'L1',
    })
    expect(data.definition.requiredDeterminations).toEqual(['Decision.A'])
    expect(data.definition.workflow.policyApprovalOffices).toEqual([
      'regional_steward',
      'arbitration_counsel',
    ])
    expect(data.definition.workflow.statusClocks).toEqual({
      submitted: ['Filing.V1'],
      filed: ['Filing.V1'],
      assigned: [],
    })
  })
  it('removes the workspace and aborts pending reads on organization switch', async () => {
    let signal: AbortSignal | undefined
    m.fetch.mockImplementation((_u: string, init: RequestInit) => {
      signal = init.signal as AbortSignal
      return new Promise(() => {})
    })
    const view = mount()
    await waitFor(() => expect(signal).toBeDefined())
    m.org = 'other'
    view.rerender(
      <RuleAdministrationConsole organizationId={ORG} userId="reviewer" canDraft canAdopt />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('organization changed')
    expect(signal?.aborted).toBe(true)
    expect(screen.queryByRole('button', { name: 'Save rule draft' })).not.toBeInTheDocument()
  })
  it('does not turn malformed list data into an empty successful screen', async () => {
    m.fetch.mockResolvedValue(envelope([{ origin: 'made_up' }]))
    mount()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save rule draft' })).not.toBeInTheDocument()
  })
})
describe('agreement edition freshness', () => {
  it('independently checks a copied pointer and requires explicit current-edition selection after drift', async () => {
    render(
      <form>
        <AgreementPicker
          organizationId={ORG}
          initial={{ agreementId: CBA, version: 1, documentHash: 'a'.repeat(64) }}
        />
      </form>,
    )
    expect((document.querySelector('[name="agreementId"]') as HTMLInputElement).value).toBe('')
    await screen.findByRole('alert')
    expect((document.querySelector('[name="agreementId"]') as HTMLInputElement).value).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'Use current verified edition' }))
    await waitFor(() =>
      expect((document.querySelector('[name="agreementVersion"]') as HTMLInputElement).value).toBe(
        '2',
      ),
    )
    expect(m.source).toHaveBeenCalledTimes(2)
  })
  it('refuses a missing admitted source without sending an asserted hash', async () => {
    m.source.mockResolvedValue({ agreementId: CBA, agreementVersion: 2, source: null })
    render(<AgreementPicker organizationId={ORG} />)
    await screen.findByRole('option', { name: 'SYN: Synthetic agreement' })
    fireEvent.change(screen.getByRole('combobox'), { target: { value: CBA } })
    await screen.findByRole('alert')
    expect((document.querySelector('[name="agreementHash"]') as HTMLInputElement).value).toBe('')
  })
})
