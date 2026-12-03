import { loginRuntimePage, runtimeRequestAs, runtimeRequestAfterSignIn } from '../helpers/runtime-auth'
/**
 * Runtime acceptance 01: the real Union Eyes application over HTTP, backed by native PostgreSQL.
 *
 * Nothing here is mocked: the Next.js server, the proxy, the API handlers, the authority kernel, the audit chain and the
 * databases are the real ones. Known synthetic identities sign in through the actual password and MFA endpoints, then
 * select their organization through the current private-membership binder. No predictable QA cookie is accepted.
 *
 * Each test records what the application actually does. Where a required capability is not yet reachable, the test asserts
 * the CURRENT behaviour and is named "KNOWN GAP" so the gap cannot pass as a feature.
 */
import { test, expect, request as pwRequest, type APIRequestContext } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  ageQaCase,
  countGrievances,
  createQaClaimClosureProbe,
  inspectCase,
  inspectCaseFormalizationHistory,
  inspectFiling,
  resetQaCase,
} from '../../scripts/runtime/db-inspect'
import { UE_TEST_USERS } from '../../tests/fixtures/test-users'
import { UE_TEST_ORGS } from '../../tests/fixtures/test-orgs'
import { UE_TEST_CASES } from '../../tests/fixtures/test-cases'
import { gotoDashboardAsRole, registerOptionalCookieRejection } from '../helpers/auth'
import {stakeholderNavigationCase} from '../helpers/selected-runtime-contract'
import { REQUIRED_VISIBLE_LABELS, STAKEHOLDER_ORDER } from '../helpers/role-fixtures'

const BASE = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3002'
const PRIMARY = UE_TEST_ORGS.primary.id
// Playwright empties its output directory on every run, so the hand-off to the restart check lives in the git-ignored runtime state directory.
const STATE_DIR = process.env.UE_RUNTIME_STATE_DIR ?? join(process.cwd(), '..', '..', '.ue-runtime')
const SECONDARY = UE_TEST_ORGS.secondary.id

async function as(userId: string, orgId: string): Promise<APIRequestContext> {
  return runtimeRequestAs(userId, orgId)
}

/** An invented, explicitly adopted policy for this owned case only; not a certified CBA or institutional rule. */
async function prepareOwnedIsolatedEscalationProcedure() {
  const organizationId = UE_TEST_ORGS.proceduralRefusal.id
  const caseId = UE_TEST_CASES.proceduralRefusal.claimId
  const steward = await as(UE_TEST_USERS.procedureHandler.userId, organizationId)
  const drafter = steward
  const adopter = await as(UE_TEST_USERS.procedureAdopter.userId, organizationId)
  const regime = `qa_formal_referral_${randomUUID()}`
  // The original runtime and restart phases replay this journey without erasing prior facts.
  const triggerEvent = `qa_filing_trigger_${regime.slice('qa_formal_referral_'.length).replaceAll('-', '')}`
  const day = new Date().toISOString().slice(0,10)
  const payload = async (response: Awaited<ReturnType<APIRequestContext['post']>>) => {
    expect(response.status(), await response.text()).toBeLessThan(300)
    const body = await response.json()
    return body.data?.data ?? body.data ?? body
  }
  const source = await payload(await drafter.post('/api/procedural-rules/sources', { data: {
    kind: 'policy', title: 'Invented QA formal referral policy', edition: 'owned-runtime-v1', language: 'en',
    reference: 'SYNTHETIC QA only: a recorded trigger is required before formal filing',
    effectiveFrom: day, effectiveTo: null, supersedesSourceId: null,
  } }))
  expect(typeof source.id).toBe('string')
  const rule = await payload(await drafter.post('/api/procedural-rules/rule-sets', { data: {
    ruleKey: regime, origin: 'human_authored', sourceId: source.id, effectiveFrom: day, effectiveTo: null,
    applicability: { regime, procedureRoute: 'individual', employerIds: '*', bargainingGroups: '*', classifications: '*' },
    definition: {
      stages: [{ key: 'qa_final', level: 1, label: 'Invented QA final stage', waivable: false, isFinal: true }],
      transitions: [], requiredDeterminations: [], distinctDecisionMakerPerLevel: false,
      clocks: [{ key: 'qa_filing', kind: 'referral_limit', stageKey: 'qa_final', triggerEvent, receiptMode: 'occurrence', days: 30,
        calendar: { mode: 'calendar_days', weekendDays: [0,6], holidays: 'not_applicable', rollForward: 'none' },
        holidayCalendarKey: null, pausable: false,
        extension: { permitted: false, mutualAgreementRequired: true, parentParticipationRequired: false, maxTotalCalendarDays: null },
        sourceClause: 'Invented QA recorded filing trigger; not an institutional deadline' }],
      workflow: { statusStages: { submitted: 'qa_final', under_review: 'qa_final', investigation: 'qa_final', draft: 'qa_final', filed: 'qa_final' },
        statusClocks: { submitted: [], under_review: [], investigation: [], draft: [], filed: ['qa_filing'] } },
    },
  } }))
  expect(typeof rule.id).toBe('string')
    for (const target of ['reviewed','adopted']) {
      const observed = await payload(await adopter.post(`/api/procedural-rules/rule-sets/${rule.id}/lifecycle`, {
        data: { target, reason: 'Explicit synthetic policy lifecycle for this owned runtime journey' },
      }))
      expect(observed.to).toBe(target)
    }
    await payload(await steward.put(`/api/cases/${caseId}/procedure`, { data: {
      agreementId: null, regime, procedureRoute: 'individual', employerRef: null, bargainingGroup: null,
      classification: null, matterCategory: 'qa_referral', referenceDay: day, determinations: {},
    } }))
    return { handler: steward, caseId, recordTrigger: async () => {
      const fact = await payload(await steward.post(`/api/cases/${caseId}/procedure/facts`, { data: {
        kind: 'trigger', payload: { event: triggerEvent, occurredAt: new Date().toISOString(), evidenceRef: 'SYNTHETIC QA recorded filing trigger' },
      } }))
      expect(typeof fact.factId).toBe('string')
    } }
}

const ids = (body: unknown): string[] => {
  const rows = ((body as { data?: unknown }).data ??
    (body as { cases?: unknown }).cases ??
    body) as unknown
  const list = Array.isArray(rows) ? rows : ((rows as { data?: unknown[] })?.data ?? [])
  return (list as Array<{ claimId?: string; id?: string }>).map((r) => r.claimId ?? r.id ?? '')
}

const apiOnly = (testInfo: { project: { name: string } }) => testInfo.project.name !== 'desktop'

test.describe('foundation: health, authentication, entitlement', () => {
  test('the stack is healthy: database, auth and catalog authority admission', async ({}, testInfo) => {
    test.skip(apiOnly(testInfo), 'API journey: runs once, at desktop')
    const anon = await pwRequest.newContext({ baseURL: BASE })
    const response = await anon.get('/api/health')
    const body = await response.json()
    expect(body.ok, JSON.stringify(body.checks)).toBe(true)
    expect(body.checks.database.status).toBe('ok')
    expect(body.checks.auth.status).toBe('ok')
    expect(body.checks.catalogAuthority.status).toBe('ok')
  })

  test('an anonymous caller is refused by the API and sent to sign in by the app', async ({
    page,
  }, testInfo) => {
    test.skip(apiOnly(testInfo), 'API journey: runs once, at desktop')
    const anon = await pwRequest.newContext({ baseURL: BASE })
    for (const path of ['/api/claims', '/api/cases'])
      expect((await anon.get(path)).status(), path).toBe(401)
    await page.goto('/en-CA/dashboard')
    await expect(page).toHaveURL(/sign-in|login|auth/i)
  })

  test('a suspended member is refused', async ({}, testInfo) => {
    test.skip(apiOnly(testInfo), 'API journey: runs once, at desktop')
    const ctx = await as(UE_TEST_USERS.suspendedMember.userId, PRIMARY)
    const status = (await ctx.get('/api/cases')).status()
    expect([401, 403], `suspended member got ${status}`).toContain(status)
  })

  test('an organization without the module is refused with 403, not a server fault', async ({}, testInfo) => {
    test.skip(apiOnly(testInfo), 'API journey: runs once, at desktop')
    const tester = UE_TEST_USERS.restrictedUxTester
    const ctx = await as(tester.userId, tester.orgId)
    const response = await ctx.post('/api/cases/intake', {
      data: {
        memberId: tester.userId,
        caseType: 'other',
        priority: 'low',
        title: 'No module here',
        description: 'Entitlement refusal check.',
        incidentDate: '2026-10-01',
        location: 'Anywhere',
      },
    })
    expect(response.status()).toBe(403)
    expect((await response.json()).error).toBe('ENTITLEMENT_REQUIRED')
  })
})

test.describe('landing and navigation by stakeholder, at desktop, tablet and mobile', () => {
  for (const role of STAKEHOLDER_ORDER) {
    const journey=stakeholderNavigationCase(role,process.env.UE_CANONICAL_BOOTSTRAP_V2==='1')
    test(journey.title, async ({
      page,
    }, testInfo) => {
      if(journey.refusal){
        // These exact fixtures have deliberately invalid customer/platform title combinations.
        // Genuine owner and accepted platform-staff positives are separate source probes.
        await registerOptionalCookieRejection(page)
        await loginRuntimePage(page,journey.fixture.userId,journey.fixture.orgId)
        const before=await page.request.get('/api/auth/me')
        expect(before.status()).toBe(200)
        expect((await before.json()).user).toMatchObject({id:journey.fixture.userId,organizationId:null})
        const selection=await page.request.post('/api/organizations/switch',{data:{organizationId:journey.fixture.orgId}})
        expect(selection.status(),'the actual customer selection must remain refused').toBe(403)
        expect((await page.request.get('/api/cases')).status(),'no selected business context').toBe(403)
        const landing=await page.goto(`/${journey.fixture.locale}/dashboard`,{waitUntil:'domcontentloaded'})
        expect(landing?.status(),'membership refusal must reach a real clean access-request page, not a 500').toBe(200)
        await expect(page).toHaveURL(/\/(?:en-CA\/|fr-CA\/)?pilot-request(?:$|[?#])/)
        await expect(page.locator('main.dashboard-content')).toHaveCount(0)
        await expect(page.locator('[data-nav-role="legacy-side"]')).toHaveCount(0)
        const after=await page.request.get('/api/auth/me')
        expect(after.status()).toBe(200)
        expect((await after.json()).user).toMatchObject({id:journey.fixture.userId,organizationId:null})
        expect((await page.request.get('/api/cases')).status()).toBe(403)
        expect(await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth)).toBeLessThanOrEqual(1)
        return
      }
      const landing = await gotoDashboardAsRole(page, role)
      expect(page.url()).toContain(landing)
      // Below the desktop breakpoint the navigation lives behind a trigger; opening it is part of the journey.
      const visibleNavSelector = 'nav:visible, [role="navigation"]:visible'
      const nav = page.locator(visibleNavSelector).first()
      const trigger = page.getByRole('button', { name: /open navigation/i }).first()
      // Wait for the page to settle on one of the two layouts, then act: wide layouts show the navigation, narrow ones a trigger.
      // A breadcrumb is also a <nav>, so the primary navigation is judged by the drawer when a trigger exists.
      await expect(nav.or(trigger).first()).toBeVisible()
      if (await trigger.isVisible()) {
        await trigger.click()
        await expect(page.locator('#ue-mobile-drawer')).toBeVisible()
      } else {
        await expect(nav).toBeVisible()
      }
      // The organization selector and the page body must finish loading: a permanent "Loading…" is a defect, not a state.
      await expect(
        page.getByText(/^Loading(\.\.\.|…)$/).first(),
        `${role}: a loading placeholder never resolved`,
      ).toHaveCount(0, { timeout: 30_000 })
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      )
      expect(
        overflow,
        `${role} on ${testInfo.project.name}: horizontal overflow`,
      ).toBeLessThanOrEqual(1)
      await page.screenshot({
        path: testInfo.outputPath(`${role}-${testInfo.project.name}.png`),
        fullPage: false,
      })
      // Support Agent is an operational role, not a canonical case handler.
      if (role === 'staff') {
        await expect(
          page.locator(
            'a[href$="/dashboard/workbench"], a[href$="/dashboard/grievances"], a[href$="/dashboard/correspondence"]',
          ),
        ).toHaveCount(0)
      }
      // Navigation labels the information-architecture contract requires are present somewhere on the page.
      if (testInfo.project.name === 'desktop') {
        const roleNavigation = page.getByRole('navigation', { name: 'Role execution destinations' })
        await expect(roleNavigation).toBeVisible()
        for (const label of REQUIRED_VISIBLE_LABELS[role]) {
          await expect(
            roleNavigation.getByRole('link', { name: label, exact: false }).first(),
            `${role}: "${label}"`,
          ).toBeVisible()
        }
      }
    })
  }
})

test.describe('journey A: member files, authority decides who can see it', () => {
  // Only these steps depend on the filing made by the first step. Persona navigation is independent.
  test.describe.configure({ mode: 'serial' })
  const title = `Runtime acceptance ${Date.now()}`
  let caseId = ''
  let claimNumber = ''

  test('the member files an intake through the real route and it persists with a sealed audit proof', async ({}, testInfo) => {
    test.skip(apiOnly(testInfo), 'API journey: runs once, at desktop')
    const member = await as(UE_TEST_USERS.memberPrimary.userId, PRIMARY)
    const response = await member.post('/api/cases/intake', {
      data: {
        memberId: UE_TEST_USERS.memberPrimary.userId,
        caseType: 'discipline',
        priority: 'medium',
        title,
        description: 'Filed by the runtime acceptance journey.',
        incidentDate: '2026-10-01',
        location: 'Plant 2',
      },
    })
    expect(response.status(), await response.text()).toBe(201)
    const body = await response.json()
    caseId = body.claimId
    claimNumber = body.claimNumber
    // The restart check must never depend on an optional artifact flag to receive a real filing.
    // This ignored local QA state contains identifiers only; it is not a release qualification artifact.
    expect(caseId).toMatch(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i)
    expect(claimNumber).toMatch(/\S/)
    await mkdir(STATE_DIR, { recursive: true })
    await writeFile(
      join(STATE_DIR, 'journey-a-state.json'),
      JSON.stringify({ caseId, claimNumber, title }),
      { mode: 0o600 },
    )
    expect(body.status).toBe('submitted')
    expect(body.decision.proof, 'the intake decision carries a sealed proof').toBeTruthy()
  })

  test('the filing is in the database and in the platform audit chain (the sandbox store is honest about not being immutable)', async ({}, testInfo) => {
    test.skip(apiOnly(testInfo), 'API journey: runs once, at desktop')
    test.skip(
      !process.env.DATABASE_URL || !process.env.PLATFORM_DATABASE_URL,
      'needs DATABASE_URL and PLATFORM_DATABASE_URL to inspect persistence',
    )
    const { claim, audit, canonicalProofs } = await inspectFiling(caseId, PRIMARY)
    expect(claim).toMatchObject({
      status: 'submitted',
      member_id: UE_TEST_USERS.memberPrimary.userId,
      organization_id: PRIMARY,
    })
    if (process.env.UE_CANONICAL_BOOTSTRAP_V2 === '1') {
      // V2 seals the decision proof in the canonical tenant audit chain, in the filing's own transaction; no WORM claim is made.
      expect(canonicalProofs.length).toBeGreaterThan(0)
      for (const proof of canonicalProofs) {
        expect(proof.proof_storage).toBe('canonical_append_only_audit_log')
        expect(proof.seal_hash).toMatch(/^[a-f0-9]{64}$/)
        expect(proof.signature).toBeTruthy()
      }
    } else {
      expect(audit.length).toBeGreaterThan(0)
      for (const record of audit)
        expect(record).toMatchObject({ storage_type: 'local_sandbox', immutable: false })
    }
  })

  test('the member sees the case in the queue and can open it; a member of another organization cannot', async ({}, testInfo) => {
    test.skip(apiOnly(testInfo), 'API journey: runs once, at desktop')
    const member = await as(UE_TEST_USERS.memberPrimary.userId, PRIMARY)
    expect(ids(await (await member.get('/api/cases')).json())).toContain(caseId)
    expect((await member.get(`/api/cases/${caseId}`)).status()).toBe(200)

    const outsider = await as(UE_TEST_USERS.memberSecondary.userId, SECONDARY)
    expect(ids(await (await outsider.get('/api/cases')).json())).not.toContain(caseId)
    expect((await outsider.get(`/api/cases/${caseId}`)).status()).toBe(404)
  })

  test('a spoofed organization cookie does not widen what a member can read', async ({}, testInfo) => {
    test.skip(apiOnly(testInfo), 'API journey: runs once, at desktop')
    const spoof = await as(UE_TEST_USERS.memberPrimary.userId, SECONDARY)
    const response = await spoof.get('/api/cases')
    if (response.ok()) {
      const seen = ids(await response.json())
      expect(seen).not.toContain('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1')
    } else {
      expect([401, 403, 404]).toContain(response.status())
    }
  })

  test('the steward holds only the cases the authority kernel assigned, not the new filing', async ({}, testInfo) => {
    test.skip(apiOnly(testInfo), 'API journey: runs once, at desktop')
    const steward = await as(UE_TEST_USERS.stewardPrimary.userId, PRIMARY)
    const seen = ids(await (await steward.get('/api/cases')).json())
    expect(seen).toContain('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1')
    expect(seen).not.toContain(caseId)
    expect((await steward.get(`/api/cases/${caseId}`)).status()).toBe(404)
  })

  test('an organization administrator cannot assign the case: the title confers no case authority (default deny)', async ({}, testInfo) => {
    test.skip(apiOnly(testInfo), 'API journey: runs once, at desktop')
    const admin = await as(UE_TEST_USERS.adminPrimary.userId, PRIMARY)
    const response = await admin.post(`/api/cases/${caseId}/assign`, {
      data: { assigneeId: UE_TEST_USERS.stewardPrimary.userId, reason: 'runtime acceptance' },
    })
    expect([403, 404], await response.text()).toContain(response.status())
  })

  test('the case coordinator holding an exact-case supervisory mandate hands a case to the steward; the steward works it; the member never sees internal notes', async ({}, testInfo) => {
    test.skip(apiOnly(testInfo), 'API journey: runs once, at desktop')
    const seeded = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
    if (process.env.DATABASE_URL) await resetQaCase(seeded)
    const coordinator = await as(UE_TEST_USERS.chiefStewardPrimary.userId, PRIMARY)
    const assigned = await coordinator.post(`/api/cases/${seeded}/assign`, {
      data: { assigneeId: UE_TEST_USERS.stewardPrimary.userId, reason: 'runtime acceptance' },
    })
    expect(assigned.status(), await assigned.text()).toBe(200)
    expect((await assigned.json()).assignedTo).toBe(UE_TEST_USERS.stewardPrimary.userId)

    const steward = await as(UE_TEST_USERS.stewardPrimary.userId, PRIMARY)
    expect(ids(await (await steward.get('/api/cases')).json())).toContain(seeded)
    const secret = `internal steward note ${Date.now()}`
    const note = await steward.post(`/api/cases/${seeded}/notes`, {
      data: { text: secret, isInternal: true },
    })
    expect(note.status(), await note.text()).toBeLessThan(300)

    const member = await as(UE_TEST_USERS.memberPrimary.userId, PRIMARY)
    const memberView = await member.get(`/api/cases/${seeded}/notes`)
    expect(memberView.status()).toBeLessThan(500)
    expect(await memberView.text()).not.toContain(secret)
    const stewardView = await steward.get(`/api/cases/${seeded}/notes`)
    expect(await stewardView.text()).toContain(secret)
  })

  test('reassignment revokes the first steward at once, the new steward gains access, and the state survives a fresh sign-in', async ({}, testInfo) => {
    test.skip(apiOnly(testInfo), 'API journey: runs once, at desktop')
    const seeded = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2'
    const first = UE_TEST_USERS.stewardPrimary.userId
    const second = UE_TEST_USERS.stewardPrimaryTwo.userId
    const coordinator = await as(UE_TEST_USERS.chiefStewardPrimary.userId, PRIMARY)
    // Start from the seeded holder so the test is repeatable.
    expect(
      (
        await coordinator.post(`/api/cases/${seeded}/assign`, {
          data: { assigneeId: first, reason: 'runtime acceptance baseline' },
        })
      ).status(),
    ).toBe(200)
    // Self-assignment by the coordinator is refused by the kernel: a person cannot route a matter to themselves.
    const self = await coordinator.post(`/api/cases/${seeded}/assign`, {
      data: { assigneeId: UE_TEST_USERS.chiefStewardPrimary.userId, reason: 'runtime acceptance' },
    })
    expect([403, 404]).toContain(self.status())

    const moved = await coordinator.post(`/api/cases/${seeded}/assign`, {
      data: { assigneeId: second, reason: 'runtime acceptance reassignment' },
    })
    expect(moved.status(), await moved.text()).toBe(200)
    expect((await moved.json()).previousAssignee).toBe(first)

    try {
      expect(
        (await (await as(first, PRIMARY)).get(`/api/cases/${seeded}`)).status(),
        'revoked steward',
      ).toBe(404)
      expect(
        (await (await as(first, PRIMARY)).get(`/api/cases/${seeded}/notes`)).status(),
        'revoked steward notes',
      ).toBe(404)
      expect(ids(await (await (await as(first, PRIMARY)).get('/api/cases')).json())).not.toContain(
        seeded,
      )
      const fresh = await runtimeRequestAfterSignIn(second, PRIMARY)
      try {
        expect((await fresh.get(`/api/cases/${seeded}`)).status()).toBe(200)
        expect(ids(await (await fresh.get('/api/cases')).json())).toContain(seeded)
      } finally {
        await fresh.dispose()
      }
    } finally {
      const restored = await coordinator.post(`/api/cases/${seeded}/assign`, {
        data: { assigneeId: first, reason: 'runtime acceptance restore' },
      })
      expect(restored.status(), await restored.text()).toBe(200)
    }
    expect((await (await as(first, PRIMARY)).get(`/api/cases/${seeded}`)).status()).toBe(200)
    expect((await (await as(second, PRIMARY)).get(`/api/cases/${seeded}`)).status()).toBe(404)
  })

  test('the steward moves the case through its lifecycle, a refused escalation writes nothing, and a permitted escalation commits atomically', async ({}, testInfo) => {
    test.skip(apiOnly(testInfo), 'API journey: runs once, at desktop')
    test.skip(!process.env.DATABASE_URL, 'needs DATABASE_URL to inspect persistence')
    test.setTimeout(240_000)
    const seeded = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
    await resetQaCase(seeded)
    const before = await countGrievances(PRIMARY)

    const coordinator = await as(UE_TEST_USERS.chiefStewardPrimary.userId, PRIMARY)
    const steward = await as(UE_TEST_USERS.stewardPrimary.userId, PRIMARY)
    const member = await as(UE_TEST_USERS.memberPrimary.userId, PRIMARY)
    const move = (status: string) =>
      steward.patch(`/api/cases/${seeded}/transition`, {
        data: { targetStatus: status, reason: 'runtime acceptance' },
      })

    expect(
      (
        await coordinator.post(`/api/cases/${seeded}/assign`, {
          data: { assigneeId: UE_TEST_USERS.stewardPrimary.userId, reason: 'runtime acceptance' },
        })
      ).status(),
    ).toBe(200)
    expect((await inspectCase(seeded)).assignedTo).toBe(UE_TEST_USERS.stewardPrimary.userId)

    // The workbench sends claim-status names; the route must accept them and still refuse an unknown status.
    expect((await move('not_a_status')).status()).toBe(403)
    const nextActions = await (await steward.get(`/api/cases/${seeded}/next-actions`)).json()
    expect(nextActions.allowedTransitions.length, JSON.stringify(nextActions)).toBeGreaterThan(0)

    const beforeFormalHistory = await inspectCaseFormalizationHistory(seeded, UE_TEST_USERS.stewardPrimary.userId)
    // The real adopted policy lives in a separate owned organization, so it cannot change the
    // original primary case's later lifecycle or require applicability on unrelated fixture cases.
    const originalBeforeRefusal = await inspectCase(seeded)
    const isolated = await prepareOwnedIsolatedEscalationProcedure()
    const isolatedBeforeRefusal = await inspectCase(isolated.caseId)
    const isolatedHistory = await inspectCaseFormalizationHistory(isolated.caseId, UE_TEST_USERS.procedureHandler.userId)
    const isolatedGrievances = await countGrievances(UE_TEST_ORGS.proceduralRefusal.id)
    const early = await isolated.handler.post(`/api/cases/${isolated.caseId}/escalate`, {
      data: { priority: 'high', notes: 'too early: the adopted filing trigger has not been recorded' },
    })
    expect(early.status(), await early.text()).toBe(422)
    expect(await countGrievances(UE_TEST_ORGS.proceduralRefusal.id)).toBe(isolatedGrievances)
    expect(await inspectCase(isolated.caseId)).toEqual(isolatedBeforeRefusal)
    expect(await inspectCaseFormalizationHistory(isolated.caseId, UE_TEST_USERS.procedureHandler.userId)).toEqual(isolatedHistory)
    expect(await inspectCase(seeded)).toEqual(originalBeforeRefusal)
    expect(await countGrievances(PRIMARY)).toBe(before)
    expect(await inspectCaseFormalizationHistory(seeded, UE_TEST_USERS.stewardPrimary.userId)).toEqual(beforeFormalHistory)
    // Preserve a valid adopted binding and real trigger history for later operations; no retirement or erasure.
    await isolated.recordTrigger()
    const continued = await isolated.handler.get(`/api/cases/${isolated.caseId}/procedure`)
    expect(continued.status(), await continued.text()).toBe(200)

    // Walk the lifecycle with time-in-status simulated by backdating the status instant (a disclosed test technique).
    for (const status of ['under_review', 'investigation']) {
      await ageQaCase(seeded, 72)
      const moved = await move(status)
      expect(moved.status(), `${status}: ${await moved.text()}`).toBe(200)
      expect((await inspectCase(seeded)).status).toBe(status)
    }

    await ageQaCase(seeded, 72)
    const escalated = await steward.post(`/api/cases/${seeded}/escalate`, {
      data: { priority: 'high', notes: 'runtime acceptance escalation' },
    })
    expect(escalated.status(), await escalated.text()).toBeLessThan(300)
    const persisted = await inspectCase(seeded)
    expect(persisted).toMatchObject({
      status: 'resolved',
      resolutionOutcome: 'escalated_to_grievance',
      grievances: 1,
      grievanceEvents: 2,
    })
    expect(beforeFormalHistory).toEqual({ totalEvents: 0, createdEvents: 0, filedEvents: 0,
      expectedEventActors: true, escalationAudits: 0, filingAudits: 0, expectedAuditActors: true })
    expect(await inspectCaseFormalizationHistory(seeded, UE_TEST_USERS.stewardPrimary.userId)).toEqual({
      totalEvents: 2, createdEvents: 1, filedEvents: 1, expectedEventActors: true,
      escalationAudits: 1, filingAudits: 1, expectedAuditActors: true,
    })

    const timeline = await (await steward.get(`/api/cases/${seeded}/timeline`)).text()
    expect(timeline).toContain('under_review')
    expect((await member.get(`/api/cases/${seeded}/timeline`)).status()).toBeLessThan(500)
  })

  test('a primary handler resolves and closes a matured claim atomically; early closure, nonprimary callers and failed audit write nothing', async ({}, testInfo) => {
    test.skip(apiOnly(testInfo), 'API journey: runs once, at desktop')
    test.skip(
      !process.env.DATABASE_URL,
      'needs the owned disposable database to inspect persistence',
    )
    test.setTimeout(240_000)
    // Both guards refuse a deployed environment before any HTTP or operator write.
    expect(new URL(BASE).hostname).toMatch(/^(127\.0\.0\.1|localhost)$/)
    expect(PRIMARY).toBe('11111111-1111-4111-8111-111111111111')
    const contexts: APIRequestContext[] = []
    const session = async (userId: string, organizationId: string) => {
      const context = await as(userId, organizationId)
      contexts.push(context)
      return context
    }
    const seeded = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2'
    const reason = 'Synthetic completed investigation and documented closure; no real member facts.'
    const probe = await createQaClaimClosureProbe(seeded)
    try {
      const snapshot = () => probe.snapshot()
      const committedTransition = async (
        before: Awaited<ReturnType<typeof snapshot>>,
        from: string,
        to: string,
      ) => {
        const after = await snapshot()
        expect(after.claim.status).toBe(to)
        const delta = <T extends { id: string }>(rows: T[], previous: T[]) =>
          rows.filter((row) => !previous.some((old) => old.id === row.id))
        const journal = delta(after.transitions, before.transitions)
        const history = delta(after.history, before.history)
        const audit = delta(after.audit, before.audit)
        expect(journal).toHaveLength(1)
        expect(history).toHaveLength(1)
        expect(audit).toHaveLength(1)
        expect(journal[0]).toMatchObject({
          from_status: from,
          to_status: to,
          changed_by: UE_TEST_USERS.stewardPrimary.userId,
        })
        expect(history[0]).toMatchObject({
          transition_id: journal[0].id,
          created_by: UE_TEST_USERS.stewardPrimary.userId,
          message: `Status changed from '${from}' to '${to}'`,
          metadata: { previousStatus: from, newStatus: to },
          is_internal: false,
          visibility_scope: 'member',
        })
        expect(audit[0]).toMatchObject({
          user_id: UE_TEST_USERS.stewardPrimary.userId,
          details: { event: 'CASE_TRANSITIONED', from, to, reason },
        })
        expect(audit[0].content_hash).toMatch(/^[a-f0-9]{64}$/)
        // PostgreSQL readback proves these were one committed transaction, not
        // independent successful writes observed after the HTTP response.
        for (const row of [journal[0], history[0], audit[0]])
          expect(row.write_xid).toBe(after.claim.write_xid)
        expect(BigInt(journal[0].transaction_id) % 2n ** 32n).toBe(BigInt(after.claim.write_xid))
        return after
      }

      await resetQaCase(seeded)
      const coordinator = await session(UE_TEST_USERS.chiefStewardPrimary.userId, PRIMARY)
      const assigned = await coordinator.post(`/api/cases/${seeded}/assign`, {
        data: { assigneeId: UE_TEST_USERS.stewardPrimary.userId, reason },
      })
      expect(assigned.status(), await assigned.text()).toBe(200)
      const primary = await session(UE_TEST_USERS.stewardPrimary.userId, PRIMARY)
      const move = (targetStatus: string) =>
        primary.patch(`/api/cases/${seeded}/transition`, { data: { targetStatus, reason } })
      expect((await move('under_review')).status()).toBe(200)
      // The existing helper discloses privileged historical-clock preparation
      // and refuses every database except its private loopback /ue_runtime.
      await ageQaCase(seeded, 72)
      expect((await move('investigation')).status()).toBe(200)
      const immature = await snapshot()
      expect((await move('resolved')).status()).toBe(403)
      expect(await snapshot()).toEqual(immature)
      await ageQaCase(seeded, 72)
      const investigation = await snapshot()
      const resolved = await move('resolved')
      expect(resolved.status(), await resolved.text()).toBe(200)
      const resolution = await committedTransition(investigation, 'investigation', 'resolved')
      expect(resolution.claim.resolved_at).not.toBeNull()

      expect((await move('closed')).status()).toBe(403)
      expect(await snapshot()).toEqual(resolution)
      await ageQaCase(seeded, 7 * 24)
      const mature = await snapshot()
      for (const [user, organization] of [
        [UE_TEST_USERS.stewardPrimaryTwo.userId, PRIMARY],
        [UE_TEST_USERS.adminPrimary.userId, PRIMARY],
        [UE_TEST_USERS.memberPrimary.userId, PRIMARY],
        [UE_TEST_USERS.wrongOrgSteward.userId, SECONDARY],
      ] as const) {
        const refused = await (
          await session(user, organization)
        ).patch(`/api/cases/${seeded}/transition`, { data: { targetStatus: 'closed', reason } })
        expect([403, 404], `${user}: ${refused.status()}`).toContain(refused.status())
        expect(await snapshot()).toEqual(mature)
      }

      try {
        await probe.installAuditFailure()
        expect((await move('closed')).status()).toBe(500)
        expect(await snapshot()).toEqual(mature)
      } finally {
        await probe.removeAuditFailure()
      }
      const closed = await move('closed')
      expect(closed.status(), await closed.text()).toBe(200)
      const closure = await committedTransition(mature, 'resolved', 'closed')
      expect(closure.claim.closed_at).not.toBeNull()
      expect(await probe.failureObjects()).toEqual({ triggers: 0, functions: 0 })
    } finally {
      try {
        await probe.close()
      } finally {
        await Promise.all(contexts.map((context) => context.dispose()))
      }
    }
  })
})
