// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import english from '@/messages/en.json'
import french from '@/messages/fr.json'
import { InboundIntegrationConsole } from '../inbound-integration-console'
const state = vi.hoisted(() => ({ locale: 'en' }))
function translate(key: string, values: Record<string, unknown> = {}) {
  const dictionary =
    state.locale === 'fr' ? french.inboundIntegrationAdmin : english.inboundIntegrationAdmin
  const value = key
    .split('.')
    .reduce<unknown>(
      (entry, part) =>
        entry && typeof entry === 'object' ? (entry as Record<string, unknown>)[part] : undefined,
      dictionary,
    )
  return typeof value === 'string'
    ? value.replace(/\{(\w+)\}/g, (_match, token: string) => String(values[token] ?? ''))
    : key
}
vi.mock('next-intl', () => ({ useTranslations: () => translate }))
const SOURCE = '11111111-1111-4111-8111-111111111111',
  RECEIPT = '22222222-2222-4222-8222-222222222222',
  CASE = '33333333-3333-4333-8333-333333333333'
const original = {
  id: 'case-1',
  title: 'Synthetic title',
  description: 'Synthetic description',
  type: 'contract',
  priority: 'high',
  filed_date: '2026-01-01',
}
function install() {
  const mappings = [
    {
      version: 1,
      sourceSchemaVersion: 'v1',
      ruleDigest: 'a'.repeat(64),
      adoptedAt: null as string | null,
      fields: [] as unknown[],
    },
  ]
  const receipts: unknown[] = []
  let publicationStatus = 200
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input),
      method = init?.method ?? 'GET'
    let data: unknown
    if (url.includes('/overview'))
      data = {
        source: { id: SOURCE, sourceKey: 'synthetic', status: 'active' },
        limit: 20,
        mappings,
        receipts,
        deliveries: [],
        events: [],
        summary: {
          receipts: receipts.length,
          completed: 0,
          rejected: 0,
          quarantined: receipts.length,
          failed: 0,
          claimed: 0,
          pendingDeliveries: 0,
          pendingEvents: 0,
        },
      }
    else if (method === 'GET')
      data = {
        sources: [{ id: SOURCE, sourceKey: 'synthetic', status: 'active' }],
        nextAfter: null,
        hasMore: false,
      }
    else if (url.endsWith('/sources')) data = { sourceId: SOURCE }
    else if (url.endsWith('/mappings')) {
      mappings.unshift({ ...mappings[0], version: 2, ruleDigest: 'b'.repeat(64) })
      data = { version: 2, ruleDigest: 'b'.repeat(64) }
    } else if (url.endsWith('/preview'))
      data = { mappingVersion: 2, ruleDigest: 'b'.repeat(64), valid: true, issues: [] }
    else if (url.endsWith('/adopt')) {
      mappings[0].adoptedAt = '2026-11-29T20:00:00Z'
      data = { adopted: true }
    } else if (url.endsWith('/deliveries')) {
      receipts.push({
        id: RECEIPT,
        mappingVersion: 2,
        status: 'quarantined',
        attempts: 1,
        reasonCode: 'UNLINKED_ENTITY_EXISTS',
        retryable: false,
        decision: null,
      })
      data = {
        kind: 'receipt',
        receiptId: RECEIPT,
        mappingVersion: 2,
        persisted: true,
        status: 'quarantined',
      }
    } else if (url.endsWith('/candidate'))
      data = { candidate: { id: CASE, title: 'Authorized matching case' } }
    else if (url.endsWith('/resolve')) data = { resolved: true, decision: 'approved' }
    else if (url.endsWith('/publish')) {
      if (publicationStatus !== 200)
        return new Response(JSON.stringify({ code: 'NOT_IMPLEMENTED' }), {
          status: publicationStatus,
        })
      data = { published: 0, failed: 1, uncertain: 1 }
    } else throw new Error('Unexpected request ' + url)
    return new Response(JSON.stringify({ success: true, data }), { status: 200 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return {
    fetchMock,
    publicationUnavailable: () => {
      publicationStatus = 501
    },
  }
}
async function selectSource() {
  await screen.findByRole('option', { name: /synthetic/ })
  await userEvent.selectOptions(screen.getByLabelText(translate('selectSource')), 'synthetic')
  await screen.findByText(translate('observedState'))
}
async function loadRecord() {
  const file = new File([JSON.stringify(original)], 'synthetic.json', { type: 'application/json' })
  Object.defineProperty(file, 'text', { value: async () => JSON.stringify(original) })
  await userEvent.upload(screen.getByLabelText(translate('sourceRecord')), file)
  await screen.findByText('synthetic.json')
}
beforeEach(() => {
  state.locale = 'en'
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('uses actual source/mapping/adoption/receipt endpoints and preserves a quarantined outcome instead of claiming case success', async () => {
  const { fetchMock } = install()
  render(<InboundIntegrationConsole />)
  await selectSource()
  await userEvent.click(screen.getByText(translate('newMapping')))
  await userEvent.type(screen.getByLabelText(translate('mappingName')), 'Synthetic mapping')
  await userEvent.click(screen.getByRole('button', { name: translate('recordMapping') }))
  await waitFor(() => expect(screen.getByLabelText(translate('mappingVersion'))).toHaveValue('2'))
  await loadRecord()
  await userEvent.click(screen.getByRole('button', { name: translate('preview') }))
  await screen.findByText(translate('previewValid'))
  await userEvent.click(screen.getByLabelText(translate('reviewConfirmation')))
  await userEvent.click(screen.getByRole('button', { name: translate('adopt') }))
  await userEvent.type(screen.getByLabelText(translate('eventReference')), 'source-event-1')
  await waitFor(() =>
    expect(screen.getByRole('button', { name: translate('submitRecord') })).toBeEnabled(),
  )
  await userEvent.click(screen.getByRole('button', { name: translate('submitRecord') }))
  await screen.findByText(
    translate('receiptRecorded', { status: translate('status.quarantined'), version: '2' }),
  )
  const send = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/deliveries'))!
  expect(JSON.parse(String(send[1]?.body))).toEqual({
    idempotency_key: 'source-event-1',
    source_schema_version: 'v1',
    expected_mapping_version: 2,
    payload: original,
  })
  await userEvent.click(await screen.findByRole('button', { name: translate('reviewQuarantine') }))
  const review = screen.getByRole('group', { name: translate('reviewQuarantine') })
  await userEvent.click(within(review).getByRole('button', { name: translate('findCandidate') }))
  await within(review).findByText('Authorized matching case')
  await userEvent.type(
    within(review).getByLabelText(translate('reason')),
    'Reviewed original record',
  )
  await userEvent.click(within(review).getByRole('button', { name: translate('approve') }))
  await screen.findByText(translate('decisionRecorded'))
  const decision = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/resolve'))!
  expect(JSON.parse(String(decision[1]?.body))).toMatchObject({
    target_case_id: CASE,
    source_record: original,
    decision: 'approved',
  })
})

it('reports publication uncertainty and an unavailable destination honestly without taking any URL or secret from the operator', async () => {
  const model = install()
  render(<InboundIntegrationConsole />)
  await selectSource()
  await userEvent.click(screen.getByRole('button', { name: translate('publishEvents') }))
  await screen.findByText(
    translate('publicationObserved', { published: 0, failed: 1, uncertain: 1 }),
  )
  const publish = model.fetchMock.mock.calls.find(([url]) => String(url).endsWith('/publish'))!
  expect(JSON.parse(String(publish[1]?.body))).toEqual({ limit: 20 })
  model.publicationUnavailable()
  await waitFor(() =>
    expect(screen.getByRole('button', { name: translate('publishEvents') })).toBeEnabled(),
  )
  await userEvent.click(screen.getByRole('button', { name: translate('publishEvents') }))
  expect(await screen.findByRole('alert')).toHaveTextContent(translate('destinationUnavailable'))
})

it('renders French operator actions and refuses a failed source read rather than displaying an empty source register', async () => {
  state.locale = 'fr'
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ code: 'DATABASE_ERROR' }), { status: 500 })),
  )
  render(<InboundIntegrationConsole />)
  expect(await screen.findByRole('alert')).toHaveTextContent(translate('requestFailed'))
  expect(screen.getByRole('button', { name: 'Autoriser la source' })).toBeInTheDocument()
  expect(screen.queryByText(translate('noSources'))).not.toBeInTheDocument()
})
