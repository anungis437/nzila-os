import { beforeEach, expect, it, vi } from 'vitest'
import {
  discoverDeadlineReminderRecipients,
  issueDeadlineReminderCapability,
  readDeadlineReminderContext,
} from '../recipient-authority'
const { query, audit } = vi.hoisted(() => ({ query: vi.fn(), audit: vi.fn() }))
vi.mock('@/lib/authority/store/route-adapter', () => ({ drizzleExecutor: () => ({ query }) }))
vi.mock('@/lib/audit/canonical-audit-chain', () => ({ appendCanonicalAuditLog: audit }))
const org = '11111111-1111-4111-8111-111111111111',
  caseId = '22222222-2222-4222-8222-222222222222',
  reminderId = '33333333-3333-4333-8333-333333333333'
const context = () => ({
  organizationId: org,
  caseId,
  userId: 'member',
  membershipRole: 'member',
  representedMemberUserId: 'member',
  caseCreatedAt: '2026-01-01T00:00:00Z',
  checkedAt: '2026-11-29T00:00:00Z',
  dueDate: '2026-12-15T00:00:00Z',
  relationships: [],
  sourceTable: 'claim_deadlines',
  sourceHash: 'a'.repeat(64),
  sourceDeadlineId: reminderId,
  recipientEmail: 'synthetic@example.test',
  recipientLocale: 'fr-CA',
  resource: {
    kind: 'case',
    id: caseId,
    organizationId: org,
    unitId: null,
    territoryId: null,
    classification: 'standard',
    confidential: false,
    counselControlled: false,
    adverseUserIds: [],
  },
})
beforeEach(() => {
  query.mockReset()
  audit.mockReset()
})

it('returns exact bounded live recipient/source facts and audits issuance in the same executor', async () => {
  query.mockResolvedValueOnce({
    rows: [
      {
        issued: {
          capability: 'b'.repeat(64),
          context: context(),
          auditReceipt: { eventIds: [reminderId], txid: '123' },
        },
      },
    ],
  })
  query.mockResolvedValueOnce({ rows: [{ actor: null }] })
  expect(await issueDeadlineReminderCapability({} as never, { reminderId })).toBe('b'.repeat(64))
  expect(audit).toHaveBeenCalledWith(
    expect.any(Object),
    expect.objectContaining({
      organizationId: org,
      action: 'authority.machine_intent.issue',
      resourceId: reminderId,
    }),
  )
  query.mockResolvedValueOnce({
    rows: [{ context: context(), auditReceipt: { eventIds: [reminderId], txid: '123' } }],
  })
  expect(
    await readDeadlineReminderContext({} as never, { reminderId, capability: 'b'.repeat(64) }),
  ).toEqual({
    allowed: true,
    recipientEmail: 'synthetic@example.test',
    recipientLocale: 'fr',
    caseId,
    dueAt: '2026-12-15T00:00:00.000Z',
    sourceTable: 'claim_deadlines',
  })
})

it('denies forged/absent capability and changed address without revealing contacts, while outages remain retryable', async () => {
  expect(
    await readDeadlineReminderContext({} as never, { reminderId, capability: 'forged' }),
  ).toMatchObject({ allowed: false, recipientEmail: null })
  expect(query).not.toHaveBeenCalled()
  query.mockResolvedValueOnce({ rows: [{ context: { deniedReason: 'RECIPIENT_CHANGED' } }] })
  expect(
    await readDeadlineReminderContext({} as never, { reminderId, capability: 'b'.repeat(64) }),
  ).toEqual({ allowed: false, recipientEmail: null, reason: 'RECIPIENT_CHANGED' })
  query.mockRejectedValueOnce(new Error('unavailable'))
  await expect(
    readDeadlineReminderContext({} as never, { reminderId, capability: 'b'.repeat(64) }),
  ).rejects.toMatchObject({ code: 'PRECONDITION' })
})

it('applies the real kernel to adverse, privileged, malformed and stale handler standing without granting a recipient session', async () => {
  for (const value of [
    { ...context(), resource: { ...context().resource, adverseUserIds: ['member'] } },
    { ...context(), resource: { ...context().resource, classification: 'privileged' } },
    { ...context(), representedMemberUserId: 'someone-else' },
    { ...context(), caseCreatedAt: 'invalid' },
    { ...context(), resource: { ...context().resource, organizationId: 'foreign' } },
  ]) {
    query.mockResolvedValueOnce({ rows: [{ context: value }] })
    expect(
      await readDeadlineReminderContext({} as never, { reminderId, capability: 'b'.repeat(64) }),
    ).toMatchObject({ allowed: false, recipientEmail: null })
  }
})

it('does not return an issued token when the mandatory audit fails', async () => {
  query.mockResolvedValueOnce({
    rows: [
      {
        issued: {
          capability: 'b'.repeat(64),
          context: context(),
          auditReceipt: { eventIds: [reminderId], txid: '123' },
        },
      },
    ],
  })
  query.mockResolvedValueOnce({ rows: [{ actor: null }] })
  audit.mockRejectedValueOnce(new Error('audit fault'))
  await expect(issueDeadlineReminderCapability({} as never, { reminderId })).rejects.toThrow(
    'audit fault',
  )
})

it('discovers only exact source-bound kernel-eligible contacts and deduplicates their delivery address', async () => {
  query.mockResolvedValueOnce({
    rows: [
      {
        candidates: {
          organizationId: org,
          recipients: [
            { role: 'grievor', context: context() },
            {
              role: 'assigned_officer',
              context: {
                ...context(),
                resource: { ...context().resource, organizationId: 'foreign' },
              },
            },
          ],
          skipped: [{ role: 'assigned_officer', reason: 'NO_SINGLE_LIVE_OWNER' }],
        },
      },
    ],
  })
  expect(
    await discoverDeadlineReminderRecipients({} as never, {
      organizationId: org,
      sourceTable: 'claim_deadlines',
      sourceDeadlineId: reminderId,
    }),
  ).toEqual({
    organizationId: org,
    recipients: [
      { userId: 'member', role: 'grievor', email: 'synthetic@example.test', locale: 'fr' },
    ],
    skipped: [
      { role: 'recipient', reason: 'AUTHORITY_NOT_LIVE' },
      { role: 'assigned_officer', reason: 'NO_SINGLE_LIVE_OWNER' },
    ],
  })
  expect(query).toHaveBeenCalledWith(
    'SELECT public.ue_deadline_recipient_candidates($1::uuid,$2::text,$3::uuid) AS candidates',
    [org, 'claim_deadlines', reminderId],
  )
  expect(audit).not.toHaveBeenCalled()
})
it('denies held procedural sources, wrong-tenant projections, unreviewed sources and missing issuance audit receipts', async () => {
  query.mockResolvedValueOnce({
    rows: [{ context: { deniedReason: 'PROCEDURAL_REVIEW_REQUIRED' } }],
  })
  expect(
    await readDeadlineReminderContext({} as never, { reminderId, capability: 'b'.repeat(64) }),
  ).toEqual({ allowed: false, recipientEmail: null, reason: 'PROCEDURAL_REVIEW_REQUIRED' })
  query.mockResolvedValueOnce({
    rows: [{ candidates: { organizationId: 'foreign', recipients: [], skipped: [] } }],
  })
  await expect(
    discoverDeadlineReminderRecipients({} as never, {
      organizationId: org,
      sourceTable: 'claim_deadlines',
      sourceDeadlineId: reminderId,
    }),
  ).rejects.toMatchObject({ code: 'PRECONDITION' })
  query.mockResolvedValueOnce({ rows: [{ candidates: null }] })
  expect(
    await discoverDeadlineReminderRecipients({} as never, {
      organizationId: org,
      sourceTable: 'claim_deadlines',
      sourceDeadlineId: reminderId,
    }),
  ).toMatchObject({ recipients: [], skipped: [{ reason: 'SOURCE_NOT_ELIGIBLE' }] })
  query.mockResolvedValueOnce({
    rows: [{ issued: { capability: 'b'.repeat(64), context: context() } }],
  })
  await expect(issueDeadlineReminderCapability({} as never, { reminderId })).rejects.toMatchObject({
    code: 'PRECONDITION',
  })
  expect(audit).not.toHaveBeenCalled()
})

it('reports non-aborting mint refusal as DENIED while preserving unexpected database permission failure for recovery', async () => {
  query.mockResolvedValueOnce({ rows: [{ issued: null }] })
  await expect(issueDeadlineReminderCapability({} as never, { reminderId })).rejects.toMatchObject({
    code: 'DENIED',
  })
  expect(audit).not.toHaveBeenCalled()
  const databaseFailure = Object.assign(
    new Error('permission denied for actual prerequisite table'),
    { code: '42501' },
  )
  query.mockRejectedValueOnce(databaseFailure)
  await expect(issueDeadlineReminderCapability({} as never, { reminderId })).rejects.toBe(
    databaseFailure,
  )
  expect(audit).not.toHaveBeenCalled()
})

it('requires rollback for a non-null minted projection that the kernel rejects rather than treating written ledger state as no-write denial', async () => {
  query.mockResolvedValueOnce({
    rows: [
      {
        issued: {
          capability: 'b'.repeat(64),
          context: {
            ...context(),
            resource: { ...context().resource, adverseUserIds: ['member'] },
          },
          auditReceipt: { eventIds: [reminderId], txid: '123' },
        },
      },
    ],
  })
  await expect(issueDeadlineReminderCapability({} as never, { reminderId })).rejects.toMatchObject({
    code: 'PRECONDITION',
  })
  expect(audit).not.toHaveBeenCalled()
})
