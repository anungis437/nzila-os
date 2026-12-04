import { it, expect, vi } from 'vitest'
import { INSTITUTION_EXIT_BLOCKERS } from '../contract'
import {
  loadPendingInstitutionExit,
  savePendingInstitutionExit,
  submitInstitutionExit,
  readInstitutionExitView,
  type PendingInstitutionExit,
} from '../client'
const id = '11111111-1111-4111-8111-111111111111',
  org = '22222222-2222-4222-8222-222222222222',
  op = '33333333-3333-4333-8333-333333333333'
const identity = { organizationId: org, userId: 'canonical-account' },
  at = '2026-11-30T10:00:00.123456Z'
const pending: Extract<PendingInstitutionExit, { action: 'open' }> = {
  action: 'open',
  body: {
    operationId: op,
    targetOrganizationId: org,
    reason: 'Own metadata request',
    declaredObjects: [],
  },
}
function storage() {
  const data = new Map<string, string>()
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value)
    },
    removeItem: (key: string) => {
      data.delete(key)
    },
  }
}
function view() {
  return {
    id,
    ...identity,
    targetOrganizationId: org,
    operationId: op,
    reason: pending.body.reason,
    declaredObjects: [],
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
  }
}
it('writes and reads back the exact account-scoped operation before sending; accepts only bound acknowledgement', async () => {
  const s = storage(),
    fetcher = vi.fn(async () => {
      expect(loadPendingInstitutionExit(s, identity)).toEqual(pending)
      return Response.json(view())
    })
  await submitInstitutionExit(s, identity, pending, new AbortController().signal, fetcher)
  expect(fetcher).toHaveBeenCalledOnce()
  expect(loadPendingInstitutionExit(s, identity)).toBeNull()
})
it('keeps the same operation after lost acknowledgement and retries it without minting another identity', async () => {
  const s = storage()
  await expect(
    submitInstitutionExit(
      s,
      identity,
      pending,
      new AbortController().signal,
      vi.fn(async () => {
        throw Error('lost response')
      }),
    ),
  ).rejects.toThrow()
  expect(loadPendingInstitutionExit(s, identity)).toEqual(pending)
  const fetcher = vi.fn(async (_url: unknown, options?: RequestInit) => {
    expect(JSON.parse(options?.body as string).operationId).toBe(op)
    return Response.json(view())
  })
  await submitInstitutionExit(
    s,
    identity,
    loadPendingInstitutionExit(s, identity)!,
    new AbortController().signal,
    fetcher,
  )
  expect(loadPendingInstitutionExit(s, identity)).toBeNull()
})
it('storage refusal sends nothing and a saved operation cannot be replaced', async () => {
  const s = storage()
  savePendingInstitutionExit(s, identity, pending)
  const fetcher = vi.fn()
  await expect(
    submitInstitutionExit(
      s,
      identity,
      { ...pending, body: { ...pending.body, reason: 'different' } },
      new AbortController().signal,
      fetcher,
    ),
  ).rejects.toThrow('PENDING_OPERATION_EXISTS')
  expect(fetcher).not.toHaveBeenCalled()
  const broken = {
    ...s,
    setItem: () => {
      throw Error('storage refused')
    },
  }
  await expect(
    submitInstitutionExit(broken, identity, pending, new AbortController().signal, fetcher),
  ).rejects.toThrow()
  expect(fetcher).not.toHaveBeenCalled()
})
it.each([
  'user',
  'org',
  'operation',
  'reason',
  'scope',
  'coverage',
  'blockers',
  'history',
] as const)('refuses %s response drift and retains the operation', async (dimension) => {
  const s = storage(),
    row = view()
  switch (dimension) {
    case 'user':
      row.userId = 'entra-subject'
      break
    case 'org':
      row.organizationId = id
      break
    case 'operation':
      row.operationId = id
      break
    case 'reason':
      row.reason = 'other'
      break
    case 'scope':
      row.declaredObjects = [{ kind: 'document', id }] as never
      break
    case 'coverage':
      row.coverage = 'complete'
      break
    case 'blockers':
      row.blockers = []
      break
    case 'history':
      row.receiptHistory = 'not_loaded'
      break
  }
  await expect(
    submitInstitutionExit(
      s,
      identity,
      pending,
      new AbortController().signal,
      vi.fn(async () => Response.json(row)),
    ),
  ).rejects.toThrow()
  expect(loadPendingInstitutionExit(s, identity)).toEqual(pending)
})
it('requires the exact receipt operation and prior selected-case request, never status alone', async () => {
  const s = storage(),
    action: PendingInstitutionExit = {
      action: 'selected-receipt',
      id,
      body: { operationId: op, selectedCaseRequestId: id },
    }
  const row = {
    ...view(),
    receipts: [
      {
        id,
        operationId: op,
        sequence: 1,
        recordedAt: at,
        observation: {
          kind: 'prior_selected_case_self_receipt',
          sourceRequestId: org,
          artifactId: id,
          sha256: 'a'.repeat(64),
          bytes: 10,
          acknowledgedAt: at,
          organizationComplete: false,
          externalTransferVerified: false,
          currentContentAuthority: 'not_conferred',
        },
      },
    ],
  }
  await expect(
    submitInstitutionExit(
      s,
      identity,
      action,
      new AbortController().signal,
      vi.fn(async () => Response.json(row)),
    ),
  ).rejects.toThrow('ACKNOWLEDGEMENT_REFUSED')
  expect(loadPendingInstitutionExit(s, identity)).toEqual(action)
})
it('requires the exact typed case receipt and rejects a positive observation missing its sealed source/version', async () => {
  const action: PendingInstitutionExit = {
      action: 'observe-case',
      id,
      body: { operationId: op, kind: 'primary_case', id },
    },
    s = storage()
  const observation = {
    kind: 'case_authority_observation',
    caseKind: 'primary_case',
    caseId: id,
    authority: 'present_at_checked_instant',
    checkedAt: at,
    sourceBindingSha256: null,
    sourceVersionSha256: null,
    decisionSha256: null,
    contentExported: false,
    attachmentCoverage: 'not_evaluated',
    currentContentAuthority: 'must_recheck',
    organizationComplete: false,
  }
  const receipt = { id, operationId: op, sequence: 1, recordedAt: at, observation }
  await expect(
    submitInstitutionExit(
      s,
      identity,
      action,
      new AbortController().signal,
      vi.fn(async () => Response.json({ ...view(), receipts: [receipt] })),
    ),
  ).rejects.toThrow()
  const accepted = {
    ...observation,
    sourceBindingSha256: 'a'.repeat(64),
    sourceVersionSha256: 'b'.repeat(64),
    decisionSha256: 'c'.repeat(64),
  }
  await submitInstitutionExit(
    s,
    identity,
    action,
    new AbortController().signal,
    vi.fn(async () =>
      Response.json({ ...view(), receipts: [{ ...receipt, observation: accepted }] }),
    ),
  )
  expect(loadPendingInstitutionExit(s, identity)).toBeNull()
})
it('rejects noncontiguous/duplicate verified history and does not invent empty verified listing history', () => {
  const row = view()
  expect(() => readInstitutionExitView({ ...row, receipts: null }, identity)).toThrow()
  expect(() =>
    readInstitutionExitView({ ...row, receiptHistory: 'not_loaded' }, identity),
  ).toThrow()
  expect(
    readInstitutionExitView({ ...row, receipts: null, receiptHistory: 'not_loaded' }, identity)
      .receipts,
  ).toBeNull()
})
it('bounds response bytes and retains pending operation on malformed or oversized JSON', async () => {
  for (const response of [
    new Response('{', { headers: { 'content-type': 'application/json' } }),
    new Response('x'.repeat(4194305), { headers: { 'content-type': 'application/json' } }),
  ]) {
    const s = storage()
    await expect(
      submitInstitutionExit(
        s,
        identity,
        pending,
        new AbortController().signal,
        vi.fn(async () => response),
      ),
    ).rejects.toThrow()
    expect(loadPendingInstitutionExit(s, identity)).toEqual(pending)
  }
})
