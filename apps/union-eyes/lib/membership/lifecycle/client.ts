import { z } from 'zod'
import { envelopeData, readApiError } from '@/lib/client/api-envelope'
import {
  factKinds,
  type LifecycleView,
  type TransferEvent,
  type IdentityReviewEvent,
} from './contract'
const text = z.string(),
  uuid = z.uuid(),
  date = z.string().datetime({ offset: true }),
  nullable = text.nullable()
export const factEventShape = z.object({
  id: uuid,
  organizationId: uuid,
  memberUserId: text,
  facet: z.enum(factKinds as [(typeof factKinds)[number], ...(typeof factKinds)[number][]]),
  value: text,
  revision: z.number().int().positive(),
  effectiveFrom: date,
  effectiveUntil: date.nullable(),
  reviewState: z.enum(['documented', 'requires_review']),
  evidenceRef: text,
  note: nullable,
  recordedBy: text,
  recordedAt: date,
  operationId: uuid,
})
const transferShape = z.object({
  id: uuid,
  transferId: uuid,
  sourceOrganizationId: uuid,
  destinationOrganizationId: uuid,
  memberUserId: text,
  revision: z.number().int().positive(),
  action: z.enum([
    'requested',
    'destination_confirmed',
    'source_reviewed',
    'completed',
    'disputed',
    'appealed',
    'resolved',
    'cancelled',
  ]),
  effectiveFrom: date,
  evidenceRef: text,
  consentEvidenceRef: text,
  note: nullable,
  recordedBy: text,
  recordedAt: date,
  operationId: uuid,
})
const reviewShape = z.object({
  id: uuid,
  reviewId: uuid,
  organizationId: uuid,
  revision: z.number().int().positive(),
  status: z.enum(['opened', 'resolved', 'rejected']),
  origin: z.enum(['manual', 'import']),
  sourceSystem: text,
  externalMemberId: text,
  reviewDigest: z.string().regex(/^[a-f0-9]{64}$/),
  candidateMemberIds: z.array(uuid),
  selectedMemberId: uuid.nullable(),
  evidenceRef: text,
  note: nullable,
  recordedBy: text,
  recordedAt: date,
  operationId: uuid,
})
const lifecycleShape = z.object({
  organizationId: uuid,
  memberId: uuid,
  memberUserId: text,
  canManage: z.boolean(),
  accountAccess: z.literal('separate'),
  headRevisions: z.record(z.string(), z.number().int().nonnegative()),
  current: z.array(factEventShape),
  scheduled: z.array(factEventShape),
  history: z.array(factEventShape),
  hasMore: z.boolean(),
})
export class MembershipClientError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly commandRejected = false,
  ) {
    super(message)
  }
}
export async function membershipRead(url: string, signal: AbortSignal) {
  const r = await fetch(url, { signal, cache: 'no-store' })
  if (!r.ok)
    throw new MembershipClientError(
      r.status,
      await readApiError(r, 'The membership record could not be read'),
    )
  return envelopeData(await r.json())
}
export async function readLifecycle(
  url: string,
  signal: AbortSignal,
  organizationId: string,
): Promise<LifecycleView> {
  const result = lifecycleShape.parse(await membershipRead(url, signal))
  if (result.organizationId !== organizationId)
    throw new MembershipClientError(409, 'Organization context changed')
  return result
}
export interface TransferView {
  organizationId: string
  events: TransferEvent[]
  hasMore: boolean
  canManage: boolean
  actorUserId: string
  accountAccessChanged: false
  historyRemainsInOrigin: true
}
const transferViewShape = z.object({
  organizationId: uuid,
  events: z.array(transferShape),
  hasMore: z.boolean(),
  canManage: z.boolean(),
  actorUserId: text,
  accountAccessChanged: z.literal(false),
  historyRemainsInOrigin: z.literal(true),
})
export async function readTransfers(
  organizationId: string,
  signal: AbortSignal,
  page = 1,
): Promise<TransferView> {
  const result = transferViewShape.parse(
    await membershipRead('/api/membership-transfers?page=' + page, signal),
  )
  if (result.organizationId !== organizationId)
    throw new MembershipClientError(409, 'Organization context changed')
  return result
}
export const identityViewShape = z.object({
  organizationId: uuid,
  events: z.array(reviewShape),
  hasMoreEvents: z.boolean(),
  candidates: z.array(
    z.object({
      id: uuid,
      userId: text,
      name: text,
      source: nullable,
      externalId: nullable,
      canonicalIdentity: z.boolean(),
    }),
  ),
  hasMoreCandidates: z.boolean(),
  sourceCounts: z.array(
    z.object({
      source: nullable,
      members: z.number().int().nonnegative(),
      bound: z.number().int().nonnegative(),
    }),
  ),
  page: z.number().int().positive(),
  noIdentityMerge: z.literal(true),
})
export type IdentityView = z.infer<typeof identityViewShape>
export async function readIdentityReviews(
  organizationId: string,
  signal: AbortSignal,
  page = 1,
): Promise<IdentityView> {
  const result = identityViewShape.parse(
    await membershipRead('/api/member-identity-reviews?page=' + page, signal),
  )
  if (result.organizationId !== organizationId)
    throw new MembershipClientError(409, 'Organization context changed')
  return result
}
export interface PendingMembershipCommand {
  url: string
  body: Record<string, unknown>
  acceptedId?: string
}
/** The owner retains this command before I/O. Known acknowledgement retries only independent readback. */
export async function verifyMembershipCommand(
  pending: PendingMembershipCommand,
  signal: AbortSignal,
  readback: () => Promise<Array<{ id: string; operationId: string }>>,
  onAccepted: (id: string) => void,
) {
  let id = pending.acceptedId
  if (!id) {
    const r = await fetch(pending.url, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(pending.body),
    })
    if (!r.ok)
      throw new MembershipClientError(
        r.status,
        await readApiError(r, 'The command was not confirmed'),
        [400, 401, 403, 404, 409, 422].includes(r.status),
      )
    const parsed = z
      .object({ event: z.object({ id: uuid, operationId: uuid }) })
      .parse(envelopeData(await r.json()))
    if (parsed.event.operationId !== pending.body.operationId)
      throw new MembershipClientError(502, 'A different operation was returned')
    id = parsed.event.id
    onAccepted(id)
  }
  const rows = await readback()
  if (!rows.some((row) => row.id === id && row.operationId === pending.body.operationId))
    throw new MembershipClientError(502, 'The saved record could not be independently verified')
  return id
}
export type { IdentityReviewEvent }
