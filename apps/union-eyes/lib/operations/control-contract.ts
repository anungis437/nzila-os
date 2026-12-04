import { z } from 'zod'

export const incidentInput = z
  .object({
    clientRequestId: z.guid(),
    kind: z.enum(['operational', 'privacy']),
    summary: z.string().trim().min(10).max(500),
    severity: z.enum(['low', 'medium', 'high', 'critical']),
  })
  .strict()
export const incidentAction = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('assign'),
      expectedVersion: z.number().int().positive(),
      ownerUserId: z.string().trim().min(1).max(200),
    })
    .strict(),
  z
    .object({
      action: z.literal('contain'),
      expectedVersion: z.number().int().positive(),
      evidence: z.string().trim().min(10).max(2000),
    })
    .strict(),
  z
    .object({
      action: z.literal('remediate'),
      expectedVersion: z.number().int().positive(),
      evidence: z.string().trim().min(10).max(2000),
    })
    .strict(),
  z
    .object({
      action: z.literal('review_privacy'),
      expectedVersion: z.number().int().positive(),
      applicableLaw: z.string().trim().min(3).max(500),
      decision: z.enum(['notification_required', 'notification_not_required', 'undetermined']),
      evidence: z.string().trim().min(10).max(2000),
    })
    .strict(),
  z
    .object({
      action: z.literal('close'),
      expectedVersion: z.number().int().positive(),
      evidence: z.string().trim().min(10).max(2000),
    })
    .strict(),
])
export const alertTestInput = z
  .object({ clientRequestId: z.guid(), channel: z.literal('in_app') })
  .strict()
export const alertTestQuery = z.object({ executionId: z.guid() }).strict()
export type OperationalActor = { organizationId: string; userId: string }
export type IncidentAction = z.infer<typeof incidentAction>
export class OperationalControlError extends Error {
  constructor(
    readonly code:
      | 'forbidden'
      | 'not_found'
      | 'conflict'
      | 'invalid_transition'
      | 'owner_unavailable'
      | 'privacy_review_required',
  ) {
    super(`Operational control refused: ${code}`)
  }
}
