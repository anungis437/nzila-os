/** HTTP adapter for governed matters: the caller's tenant transaction, typed bodies, and refusals that never read as success. */
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { withRLSContext, type RLSTx } from '@/lib/db/with-rls-context'
import { authorityErrorResponse, type AuthorityActor } from '@/lib/governance/authority-route-support'
import { MATTER_TYPE_KEYS } from './definitions'
import { GovernedMatterError } from './store'

export const GOVERNED_MATTER_AUTH = { required: true, minRole: 'member' } as const

export const openMatterBody = z.object({
  operationId: z.string().uuid(),
  matterType: z.enum(MATTER_TYPE_KEYS as [string, ...string[]]),
  title: z.string().trim().min(3).max(200),
  subjectMemberUserId: z.string().trim().min(1).max(255).nullable(),
  opening: z.record(z.string(), z.unknown()),
}).strict()

export const recordActBody = z.object({
  operationId: z.string().uuid(),
  expectedRevision: z.number().int().min(1),
  act: z.string().regex(/^[a-z][a-z0-9_]{2,62}$/),
  payload: z.record(z.string(), z.unknown()),
  evidenceRef: z.string().trim().min(1).max(200).nullable(),
  decisionMandateId: z.string().uuid().nullable(),
}).strict()

export const listMattersQuery = z.object({ matterType: z.enum(MATTER_TYPE_KEYS as [string, ...string[]]).optional() }).strict()

export async function runMatter<T>(actor: AuthorityActor, work: (tx: RLSTx) => Promise<T>, status = 200): Promise<NextResponse> {
  try {
    const data = await withRLSContext({ organizationId: actor.organizationId, userId: actor.userId }, (tx) => work(tx))
    return NextResponse.json({ success: true, data }, { status })
  } catch (error) {
    if (error instanceof GovernedMatterError)
      return NextResponse.json({ success: false, error: error.code, code: error.code, message: error.message }, { status: error.status })
    return authorityErrorResponse(error)
  }
}
