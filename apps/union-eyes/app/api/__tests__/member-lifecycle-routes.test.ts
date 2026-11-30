/** Route adapter/validation tests with controlled service ports; canonical policy is proved by the native suite. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { caller, resetCaller } from './support/with-api-stub'
import { MemberLifecycleError } from '@/lib/membership/lifecycle/errors'
const m = vi.hoisted(() => ({
  read: vi.fn(),
  record: vi.fn(),
  transfers: vi.fn(),
  request: vi.fn(),
  advance: vi.fn(),
  reviews: vi.fn(),
  open: vi.fn(),
  decide: vi.fn(),
  transaction: vi.fn(),
}))
vi.mock('@/lib/api/framework', async () => ({
  ...(await import('@/lib/api/errors')),
  withApi: (await import('./support/with-api-stub')).withApiStub,
}))
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: m.transaction }))
vi.mock('@/lib/membership/lifecycle/service', async () => ({
  MemberLifecycleError: (await import('@/lib/membership/lifecycle/errors')).MemberLifecycleError,
  readMemberLifecycleIn: m.read,
  recordMemberFactIn: m.record,
}))
vi.mock('@/lib/membership/lifecycle/transfers', () => ({
  readMemberTransfersIn: m.transfers,
  requestMemberTransferIn: m.request,
  advanceMemberTransferIn: m.advance,
}))
vi.mock('@/lib/membership/lifecycle/identity-reviews', () => ({
  readMemberIdentityReviewsIn: m.reviews,
  openMemberIdentityReviewIn: m.open,
  decideMemberIdentityReviewIn: m.decide,
}))
import { GET as lifecycleGET, POST as factPOST } from '../members/[id]/lifecycle/route'
import { GET as transferGET, POST as transferPOST } from '../membership-transfers/route'
import { POST as transferAction } from '../membership-transfers/[id]/route'
import { GET as reviewGET, POST as reviewPOST } from '../member-identity-reviews/route'
import { POST as reviewAction } from '../member-identity-reviews/[id]/route'
const ORG = randomUUID(),
  ID = randomUUID(),
  tx = { native: false, marker: 'same-owned-adapter-transaction' }
const request = (body?: unknown, query = '') =>
  new NextRequest(
    'http://localhost/api/controlled' + query,
    body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
  )
const fact = () => ({
  operationId: randomUUID(),
  facet: 'standing',
  value: 'unknown',
  expectedRevision: 0,
  effectiveFrom: '2026-11-01T00:00:00Z',
  effectiveUntil: null,
  reviewState: 'requires_review',
  evidenceRef: 'Controlled source',
  note: null,
})
beforeEach(() => {
  vi.clearAllMocks()
  resetCaller()
  caller.organizationId = ORG
  caller.userId = 'resolved-real-caller'
  caller.params = { id: ID }
  caller.role = 'member'
  m.transaction.mockImplementation(
    async (_scope: unknown, fn: (value: typeof tx) => Promise<unknown>) => fn(tx),
  )
  for (const port of [
    m.read,
    m.record,
    m.transfers,
    m.request,
    m.advance,
    m.reviews,
    m.open,
    m.decide,
  ])
    port.mockResolvedValue({ event: { id: ID } })
})
describe('member lifecycle route bindings', () => {
  it('uses resolved actor and organization with the exact roster ID; neither query parameters nor body can select another actor', async () => {
    expect(
      await lifecycleGET(
        request(undefined, '?organizationId=' + randomUUID() + '&actorUserId=forged'),
      ),
    ).toEqual({ event: { id: ID } })
    expect(m.read).toHaveBeenCalledWith(
      tx,
      { organizationId: ORG, actorUserId: 'resolved-real-caller' },
      ID,
      1,
    )
    expect((await factPOST(request({ ...fact(), actorUserId: 'forged' }))).status).toBe(400)
    expect(m.record).not.toHaveBeenCalled()
    const body = fact()
    expect(await factPOST(request(body))).toEqual({ event: { id: ID } })
    expect(m.record).toHaveBeenCalledWith(
      tx,
      { organizationId: ORG, actorUserId: 'resolved-real-caller' },
      ID,
      body,
    )
  })
  it('refuses absent organization and invalid pagination before any service read', async () => {
    expect((await lifecycleGET(request(undefined, '?page=2.2'))).status).toBe(400)
    expect((await transferGET(request(undefined, '?page=-1'))).status).toBe(400)
    expect((await reviewGET(request(undefined, '?page=bad'))).status).toBe(400)
    caller.organizationId = null
    expect((await lifecycleGET(request())).status).toBe(403)
    expect(m.read).not.toHaveBeenCalled()
    expect(m.transfers).not.toHaveBeenCalled()
    expect(m.reviews).not.toHaveBeenCalled()
  })
  it('passes transfer intent and source receipt IDs without account/role grants', async () => {
    const body = {
      operationId: randomUUID(),
      memberId: ID,
      destinationOrganizationId: randomUUID(),
      effectiveFrom: '2026-11-01T00:00:00Z',
      evidenceRef: 'Synthetic allocation',
      consentEvidenceRef: 'Actual documented consent',
      note: null,
    }
    expect((await transferPOST(request({ ...body, activateDestination: true }))).status).toBe(400)
    expect(await transferPOST(request(body))).toEqual({ event: { id: ID } })
    expect(m.request).toHaveBeenCalledWith(
      tx,
      { organizationId: ORG, actorUserId: 'resolved-real-caller' },
      body,
    )
    const action = {
      operationId: randomUUID(),
      expectedRevision: 1,
      action: 'disputed',
      evidenceRef: 'Member dispute record',
      note: null,
    }
    expect(await transferAction(request(action))).toEqual({ event: { id: ID } })
    expect(m.advance).toHaveBeenCalledWith(
      tx,
      { organizationId: ORG, actorUserId: 'resolved-real-caller' },
      ID,
      action,
    )
  })
  it('strictly validates review plans and forwards only actual typed receipt decisions', async () => {
    const body = {
      operationId: randomUUID(),
      sourceSystem: 'controlled',
      externalMemberId: '000123',
      candidateMemberIds: [ID],
      evidenceRef: 'Real source reference',
      note: null,
    }
    expect((await reviewPOST(request({ ...body, sourceRowDigest: 'a'.repeat(64) }))).status).toBe(
      400,
    )
    expect(await reviewPOST(request(body))).toEqual({ event: { id: ID } })
    expect(m.open).toHaveBeenCalledWith(
      tx,
      { organizationId: ORG, actorUserId: 'resolved-real-caller' },
      body,
    )
    const action = {
      operationId: randomUUID(),
      expectedRevision: 1,
      decision: 'resolve',
      selectedMemberId: ID,
      evidenceRef: 'Current reviewed candidate',
      note: null,
    }
    expect(await reviewAction(request(action))).toEqual({ event: { id: ID } })
    expect(m.decide).toHaveBeenCalledWith(
      tx,
      { organizationId: ORG, actorUserId: 'resolved-real-caller' },
      ID,
      action,
    )
    caller.params = { id: 'invalid' }
    expect((await reviewAction(request(action))).status).toBe(400)
  })
  it('keeps real source denials distinct from infrastructure faults', async () => {
    m.record.mockRejectedValueOnce(new MemberLifecycleError(409, 'The stream changed'))
    expect((await factPOST(request(fact()))).status).toBe(409)
    m.record.mockRejectedValueOnce(
      Object.assign(new Error('Missing bounded reader ACL'), { code: '42501' }),
    )
    expect((await factPOST(request(fact()))).status).toBe(500)
    m.advance.mockRejectedValueOnce(new Error('MEMBER_TRANSFER_DESTINATION_ONBOARDING_REQUIRED'))
    expect(
      (
        await transferAction(
          request({
            operationId: randomUUID(),
            expectedRevision: 1,
            action: 'destination_confirmed',
            evidenceRef: 'Source',
            note: null,
          }),
        )
      ).status,
    ).toBe(409)
  })
})
