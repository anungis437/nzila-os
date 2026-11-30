// @vitest-environment jsdom
/** Controlled HTTP transport and real browser schemas only. No native authority, source, provider or staging proof. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { FACT_PAYLOAD_SCHEMAS, type FactKind } from '@/lib/procedural-rules/definition-schema'
import { envelope } from './admin-fixtures'
import {
  ORG,
  CASE_ID,
  BINDING,
  FACT,
  EXCEPTION,
  DEADLINE,
  caseRecord,
  libraryRule,
} from './case-fixtures'
const m = vi.hoisted(() => ({
  locale: 'en-CA',
  org: '11111111-1111-4111-8111-111111111111',
  fetch: vi.fn(),
}))
vi.mock('next-intl', () => ({ useLocale: () => m.locale }))
vi.mock('@/lib/hooks/use-organization', () => ({ useOrganizationId: () => m.org, useOrganization:()=>({userMemberships:[{organizationId:m.org,userId:'staff-test'}]}) }))
vi.mock('@nzila/platform-auth/entra/client',()=>({useAuth:()=>({userId:'controlled-provider-subject'})}))
import { CaseProcedureConsole } from '../case-procedure-console'
let current: ReturnType<typeof caseRecord>,
  unknownWrite = false,
  readStatus = 200,
  libraryStatus = 200,
  computed = false,
  serial = 1
beforeEach(() => {
  vi.clearAllMocks()
  m.locale = 'en-CA'
  m.org = ORG
  current = caseRecord()
  unknownWrite = false
  readStatus = 200
  libraryStatus = 200
  computed = false
  serial = 1
  m.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === '/api/procedural-rules/rule-sets')
      return libraryStatus === 200
        ? envelope([libraryRule()])
        : new Response(JSON.stringify({ message: 'Rule library denied' }), {
            status: libraryStatus,
          })
    if (!init?.method) {
      if (readStatus !== 200)
        return new Response(JSON.stringify({ message: 'Private record unavailable' }), {
          status: readStatus,
        })
      return envelope(current)
    }
    const body = JSON.parse(String(init.body))
    if (init.method === 'PUT') {
      current.binding = {
        ...current.binding,
        id: 'bbbbbbbb-0000-4000-8000-000000000002',
        agreement_id: body.agreementId,
        regime: body.regime,
        procedure_route: body.procedureRoute,
        employer_ref: body.employerRef,
        bargaining_group: body.bargainingGroup,
        classification: body.classification,
        matter_category: body.matterCategory,
        reference_day: body.referenceDay,
        determinations: body.determinations,
      }
      return envelope({ bindingId: current.binding.id, supersededBindingId: BINDING })
    }
    if (url.endsWith('/facts')) {
      const kind = body.kind as FactKind
      FACT_PAYLOAD_SCHEMAS[kind].parse(body.payload)
      const id = `dddddddd-0000-4000-8000-${String(++serial).padStart(12, '0')}`
      current.facts.push({
        id,
        fact_kind: kind,
        payload: body.payload,
        recorded_by: 'staff-test',
        recorded_at: '2027-03-15T15:00:00Z',
        voided_at: null,
        voided_by: null,
        void_reason: null,
      })
      if (unknownWrite) throw new TypeError('response lost')
      return envelope({
        factId: id,
        decisionMakerCheck: kind === 'level_hearing' ? 'unavailable' : 'not_required',
        ...(kind === 'level_hearing' ? { unavailableReason: 'missing_reference_day' } : {}),
      })
    }
    if (url.endsWith('/void')) {
      const id = url.split('/').at(-2)!
      const fact = current.facts.find((row) => row.id === id)!
      fact.voided_at = '2027-03-15T16:00:00Z'
      fact.voided_by = 'staff-test'
      fact.void_reason = body.reason
      return envelope({ factId: id, voided: true })
    }
    if (url.endsWith('/calculate')) {
      const evidence = { evidenceDigest: 'a'.repeat(64), inputs: { timeZone: 'America/Toronto' } }
      if (computed) {
        current.deadlines = [
          {
            id: DEADLINE,
            deadline_type: 'procedural:' + body.clockKey,
            due_date: '2027-03-31T03:59:59.999Z',
            calculated_due_date: '2027-03-26T03:59:59.999Z',
            confirmation_status: 'OVERRIDDEN',
            status: 'pending',
            evidence_digest: 'a'.repeat(64),
          },
        ]
        return envelope({
          status: 'computed',
          deadlineId: DEADLINE,
          dueDay: '2027-03-25',
          dueAt: '2027-03-26T03:59:59.999Z',
          written: 'unchanged',
          evidence,
        })
      }
      current.exceptions.push({
        id: EXCEPTION,
        clock_key: body.clockKey,
        codes: ['missing_trigger'],
        evidence_digest: 'a'.repeat(64),
        status: 'open',
        raised_at: '2027-03-15T15:00:00Z',
        resolved_by: null,
        resolved_at: null,
        resolution: null,
      })
      return envelope({
        status: 'exception',
        exceptionId: EXCEPTION,
        exceptions: [{ code: 'missing_trigger', message: 'The recorded trigger needs review.' }],
        evidence,
      })
    }
    if (url.includes('/exceptions/')) {
      const issue = current.exceptions.find((row) => row.id === EXCEPTION)!
      issue.status = 'resolved'
      issue.resolution = body.resolution
      issue.resolved_by = 'actual-reviewer'
      issue.resolved_at = '2027-03-15T16:00:00Z'
      return envelope({ exceptionId: EXCEPTION, status: 'resolved' })
    }
    throw Error('Unrecognized URL ' + url)
  })
  vi.stubGlobal('fetch', m.fetch)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
const mount = (kind: 'claim' | 'grievance' = 'claim', probe = false) =>
  render(
    <CaseProcedureConsole
      caseId={CASE_ID}
      caseKind={kind}
      organizationId={ORG}
      initialAccessProbe={probe}
    />,
  )
const field = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } })
const submit = (name: string) =>
  fireEvent.submit(screen.getByRole('button', { name }).closest('form')!)
const writes = () => m.fetch.mock.calls.filter(([, init]) => !!init?.method)
const pause = async () => {
  field('Fact to record', 'pause')
  field('Pause start calendar day', '2027-03-16')
  field('Pause end calendar day (blank if not ended)', '2027-03-17')
  field('Reason for pause', 'Recorded pause agreement')
  field('Recorded authority for pause', 'letter-1')
  submit('Record procedural fact')
  await screen.findByText('Saved and read back from the server.')
}
describe('dual-parent case procedure forms', () => {
  it.each(['claim', 'grievance'] as const)(
    'writes and independently reads applicability on explicit %s namespace',
    async (kind) => {
      mount(kind)
      await screen.findByText(/recorded-employer/)
      field('Regime reference', 'revised-regime')
      field('Reference calendar day for rule applicability', '2027-03-02')
      field(
        'Additional established determinations: exact references, one per line',
        'Extra.Decision',
      )
      submit('Record applicability binding')
      await screen.findByText('Saved and read back from the server.')
      const call = writes()[0]
      expect(call[0]).toBe(`/api/${kind === 'claim' ? 'cases' : 'grievances'}/${CASE_ID}/procedure`)
      expect(JSON.parse(call[1].body)).toMatchObject({
        regime: 'revised-regime',
        referenceDay: '2027-03-02',
        determinations: { 'Decision.A': true, 'Extra.Decision': true },
      })
      expect(JSON.parse(call[1].body)).not.toHaveProperty('organizationId')
      expect(JSON.parse(call[1].body)).not.toHaveProperty('userId')
      expect(
        m.fetch.mock.calls.filter(([url, init]) => url === call[0] && !init?.method).length,
      ).toBeGreaterThanOrEqual(2)
    },
  )
  it('records all five fact schemas with explicit source values and voids a fact as retained history', async () => {
    mount()
    await screen.findByText(/recorded-employer/)
    field('Trigger event reference from the rule', 'Notice/Received')
    field('Receipt: date and time', '2027-03-15T10:15')
    field('Receipt: recorded UTC offset (for example -05:00 or Z)', '-04:00')
    submit('Record procedural fact')
    await screen.findByText('Saved and read back from the server.')
    expect(JSON.parse(writes()[0][1].body).payload.receivedAt).toBe('2027-03-15T10:15:00-04:00')
    await pause()
    field('Fact to record', 'extension')
    field('Clock covered by the extension', 'Filing.V1')
    field('Agreement calendar day', '2027-03-15')
    field('Union party reference (if recorded)', 'union-signature')
    field('Employer party reference (if recorded)', 'employer-signature')
    field('Recorded form of agreement', 'signed letter')
    field('Agreed new due calendar day', '2027-03-30')
    submit('Record procedural fact')
    await screen.findByText('Saved and read back from the server.')
    field('Fact to record', 'level_hearing')
    field('Hearing stage', 'L1')
    field('Actual employer decision-maker reference', 'employer-decision-maker-A')
    submit('Record procedural fact')
    await screen.findByText(/decision-maker consistency could not be checked/)
    field('Fact to record', 'level_waiver')
    field('From stage', 'L1')
    field('To stage', 'L3')
    field('Recorded union party reference', 'union-signature')
    field('Recorded employer party reference', 'employer-signature')
    field('Waiver agreement calendar day', '2027-03-15')
    submit('Record procedural fact')
    await screen.findByText('Saved and read back from the server.')
    expect(writes().map(([, init]) => JSON.parse(init.body).kind)).toEqual([
      'trigger',
      'pause',
      'extension',
      'level_hearing',
      'level_waiver',
    ])
    const first = screen.getAllByRole('button', { name: 'Void recorded fact' })[0]
    const form = first.closest('form')!
    fireEvent.change(within(form).getByLabelText('Reason to void this fact'), {
      target: { value: 'Corrected source timestamp' },
    })
    fireEvent.submit(form)
    await screen.findByText(/Voided, retained as history/)
    expect(writes().at(-1)![0]).toBe(`/api/cases/${CASE_ID}/procedure/facts/${FACT}/void`)
  })
  it('requires the source UTC offset and never silently uses the browser zone', async () => {
    mount()
    await screen.findByText(/recorded-employer/)
    field('Trigger event reference from the rule', 'Notice/Received')
    field('Receipt: date and time', '2027-03-15T10:15')
    submit('Record procedural fact')
    await screen.findByRole('alert')
    expect(writes()).toHaveLength(0)
  })
  it('records a review exception as an exception and resolves reasoning without creating a date', async () => {
    mount('grievance')
    await screen.findByText(/recorded-employer/)
    field('Clock reference from the governing source', 'Filing.V1')
    submit('Calculate recorded clock')
    await screen.findByText(/This is not a calculated or confirmed deadline/)
    expect(current.deadlines).toHaveLength(0)
    field(
      'Review resolution (at least 10 characters)',
      'Source reviewed; awaiting a corrected trigger record.',
    )
    submit('Record review resolution')
    await screen.findByText(/actual-reviewer/)
    expect(writes().at(-1)![0]).toBe(`/api/grievances/${CASE_ID}/procedure/exceptions/${EXCEPTION}`)
    expect(current.deadlines).toHaveLength(0)
  })
  it('shows a server calculation separately from the preserved human override and confirmation state', async () => {
    computed = true
    mount()
    await screen.findByText(/recorded-employer/)
    field('Clock reference from the governing source', 'Filing.V1')
    submit('Calculate recorded clock')
    await screen.findByText(/human confirmation is still a separate decision/)
    expect(screen.getByText(/2027-03-31T03:59:59.999Z/)).toBeInTheDocument()
    expect(screen.getByText(/Human override/)).toBeInTheDocument()
    expect(screen.getByText(/America\/Toronto/)).toBeInTheDocument()
  })
  it('blocks replay after a possibly committed write until full independent reload', async () => {
    unknownWrite = true
    mount()
    await screen.findByText(/recorded-employer/)
    field('Fact to record', 'pause')
    field('Pause start calendar day', '2027-03-16')
    field('Reason for pause', 'Recorded agreement')
    field('Recorded authority for pause', 'letter-1')
    submit('Record procedural fact')
    await screen.findByRole('alert')
    expect(screen.getByRole('button', { name: 'Record procedural fact' })).toBeDisabled()
    expect(writes()).toHaveLength(1)
    unknownWrite = false
    fireEvent.click(screen.getByRole('button', { name: 'Reload case procedure' }))
    await screen.findByText('Records reloaded from the server. Review them before continuing.')
    expect(writes()).toHaveLength(1)
    expect(current.facts).toHaveLength(2)
  })
  it.each(['read-only', 'archived'] as const)(
    'does not fetch a global library or expose writes for %s cases',
    async (state) => {
      current.permissions.canManage = false
      current.permissions.primaryArchived = state === 'archived'
      mount()
      await screen.findByText(/recorded-employer/)
      expect(m.fetch.mock.calls.some(([url]) => url === '/api/procedural-rules/rule-sets')).toBe(
        false,
      )
      expect(
        screen.queryByRole('button', { name: 'Record procedural fact' }),
      ).not.toBeInTheDocument()
      if (state === 'archived')
        expect(screen.getByText(/primary phase is archived/)).toBeInTheDocument()
    },
  )
  it('uses global choices only when the server grants the separate library permission', async () => {
    current.permissions.canReadRuleLibrary = false
    mount()
    await screen.findByText(/does not include the global rule library/)
    expect(m.fetch.mock.calls.some(([url]) => url === '/api/procedural-rules/rule-sets')).toBe(
      false,
    )
    expect(screen.getByRole('button', { name: 'Record procedural fact' })).toBeInTheDocument()
  })
  it('shows library failures without treating them as a successful empty rule list', async () => {
    libraryStatus = 403
    mount()
    expect(await screen.findByRole('alert')).toHaveTextContent('Rule library denied')
    expect(screen.queryByText(/server returned no adopted rule versions/)).not.toBeInTheDocument()
  })
  it.each([403, 404])(
    'hides an unavailable initial primary private probe (%i), without a fake empty record',
    async (status) => {
      readStatus = status
      mount('claim', true)
      await waitFor(() => expect(m.fetch).toHaveBeenCalledTimes(1))
      await waitFor(() =>
        expect(
          screen.queryByRole('region', { name: 'Case procedural work' }),
        ).not.toBeInTheDocument(),
      )
      expect(screen.queryByText('No procedural facts are recorded.')).not.toBeInTheDocument()
    },
  )
  it('keeps later access/read failures visible after an authorized initial probe', async () => {
    mount('claim', true)
    await screen.findByText(/recorded-employer/)
    readStatus = 403
    fireEvent.click(screen.getByRole('button', { name: 'Reload case procedure' }))
    expect(
      await screen.findByText(/private procedure record could not be read/),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Record procedural fact' })).not.toBeInTheDocument()
    expect(screen.queryByText('No procedural facts are recorded.')).not.toBeInTheDocument()
  })
  it('aborts an in-flight case read on organization change without displaying another context’s record', async () => {
    let signal: AbortSignal | undefined
    m.fetch.mockImplementation((_url: string, init: RequestInit) => {
      signal = init.signal as AbortSignal
      return new Promise(() => {})
    })
    const view = mount()
    await waitFor(() => expect(signal).toBeDefined())
    m.org = 'another-org'
    view.rerender(<CaseProcedureConsole caseId={CASE_ID} caseKind="claim" organizationId={ORG} />)
    expect(screen.getByRole('alert')).toHaveTextContent('organization changed')
    expect(signal?.aborted).toBe(true)
    expect(screen.queryByRole('button', { name: 'Record procedural fact' })).not.toBeInTheDocument()
  })
  it('does not turn malformed private data into an empty successful record', async () => {
    m.fetch.mockResolvedValue(envelope({ facts: [], permissions: { canManage: 'yes' } }))
    mount()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'private procedure record could not be read',
    )
    expect(screen.queryByText('No procedural facts are recorded.')).not.toBeInTheDocument()
  })
  it.each(['en-CA', 'fr-CA'])(
    'offers named source/date fields and all fact kinds in %s',
    async (locale) => {
      m.locale = locale
      mount()
      await screen.findByText(/recorded-employer/)
      const choice = screen.getByRole('combobox', {
        name: locale.startsWith('fr') ? 'Fait à consigner' : 'Fact to record',
      })
      expect(
        within(choice)
          .getAllByRole('option')
          .map((o) => (o as HTMLOptionElement).value),
      ).toEqual(
        expect.arrayContaining(['trigger', 'pause', 'extension', 'level_hearing', 'level_waiver']),
      )
      expect(
        screen.getByLabelText(
          locale.startsWith('fr') ? 'Réception: date et heure' : 'Receipt: date and time',
        ),
      ).toBeInTheDocument()
    },
  )
})
