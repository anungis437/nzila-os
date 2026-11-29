/**
 * Shared HTTP plumbing for the governance authority routes (/api/governance/authority/** and the steward appointment
 * routes under /api/stewards/**).
 *
 * Every route is a thin adapter over lib/authority/store: the authenticated session principal becomes the transaction's
 * actor, the organization comes from the authenticated membership (never the request body), and the authority kernel —
 * an active issuance rule, a live mandate or delegation, a kernel approval decision — decides. A role title is never
 * read as authority here. The store writes the mutation and its audit record in ONE transaction, so a refused or failed
 * step leaves neither.
 */
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { ApiError } from '@/lib/api/errors'
import { AuthorityStoreError, type SqlExecutor } from '@/lib/authority/store/executor'
import { drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { withRLSContext, type RLSTx } from '@/lib/db/with-rls-context'

export const GOVERNANCE_AUTHORITY_AUTH = { required: true, minRole: 'member' } as const

const CODE = /\b([A-Z][A-Z0-9_]{3,})\b/

const STORE_STATUS: Record<AuthorityStoreError['code'], number> = {
  DENIED: 403,
  NOT_FOUND: 404,
  PRECONDITION: 409,
  ALREADY_TERMINAL: 409,
  IDEMPOTENCY_CONFLICT: 409,
  INVALID_CONTEXT: 400,
}

/** SQLSTATEs the authority store's own guards raise for a deliberate refusal. Anything else is a fault (rethrown, a 500). */
const SQL_STATUS: Record<string, number> = {
  '42501': 403, // insufficient_privilege: kernel guard triggers (NO_ACTIVE_ISSUANCE_RULE, APPROVAL_NOT_SATISFIED, ONLY_THE_HOLDER, ...)
  '23505': 409, // unique_violation: an instrument accepted twice, a second live request
  '23514': 409, // check_violation: a structural rule the database enforces
  P0001: 409, // raise_exception without a declared state
}

function sqlState(error: unknown): { code: string; message: string } | null {
  for (let e: unknown = error, depth = 0; e && depth < 4; e = (e as { cause?: unknown }).cause, depth++) {
    const code = (e as { code?: unknown }).code
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return { code, message: String((e as { message?: unknown }).message ?? '') }
  }
  return null
}

/** Maps a deliberate refusal to an HTTP answer. Anything that is not a refusal is rethrown: a 500, never a guess. */
export function authorityErrorResponse(error: unknown): NextResponse {
  if (error instanceof ApiError) throw error
  if (error instanceof AuthorityStoreError && error.message.startsWith('STORE_UNAPPLIED')) {
    return NextResponse.json({ success: false, error: 'NOT_IMPLEMENTED', code: 'STORE_UNAPPLIED' }, { status: 501 })
  }
  if (error instanceof AuthorityStoreError) {
    const code = CODE.exec(error.message)?.[1] ?? error.code
    return NextResponse.json({ success: false, error: error.code, code, message: error.message }, { status: STORE_STATUS[error.code] })
  }
  const sql = sqlState(error)
  if (sql && SQL_STATUS[sql.code]) {
    const code = CODE.exec(sql.message)?.[1] ?? 'REFUSED_BY_DATABASE'
    return NextResponse.json({ success: false, error: 'REFUSED', code }, { status: SQL_STATUS[sql.code] })
  }
  throw error
}

export interface AuthorityActor {
  organizationId: string
  userId: string
}

export function requireActor(ctx: { organizationId?: string | null; userId?: string | null }): AuthorityActor {
  if (!ctx.organizationId || !ctx.userId) throw ApiError.badRequest('Organization context required')
  return { organizationId: ctx.organizationId, userId: ctx.userId }
}

export function parseBody<S extends z.ZodTypeAny>(body: unknown, schema: S): { ok: true; data: z.infer<S> } | { ok: false; response: NextResponse } {
  const parsed = schema.safeParse(body ?? {})
  if (parsed.success) return { ok: true, data: parsed.data }
  return {
    ok: false,
    response: NextResponse.json(
      { success: false, error: 'VALIDATION_ERROR', details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })) },
      { status: 400 },
    ),
  }
}

export function requireRouteId(params: Record<string, string> | undefined, name = 'id'): string {
  const id = params?.[name]
  if (!z.guid().safeParse(id).success) throw ApiError.badRequest(`${name} must be a valid identifier`)
  return id as string
}

/** Runs one store operation in the caller's tenant transaction and answers it; refusals become 4xx, never 2xx. */
export async function runAuthority<T>(
  actor: AuthorityActor,
  work: (exec: SqlExecutor, tx: RLSTx) => Promise<T>,
  status = 200,
): Promise<NextResponse> {
  try {
    const result = await withRLSContext({ organizationId: actor.organizationId, userId: actor.userId }, (tx) => work(drizzleExecutor(tx), tx))
    return NextResponse.json({ success: true, data: result }, { status })
  } catch (error) {
    return authorityErrorResponse(error)
  }
}

/** ISO-8601 instant with an explicit offset. Authority validity is always a finite instant. */
export const zInstant = z.string().datetime({ offset: true }).transform((value) => new Date(value))
export const zPrincipal = z.string().min(1).max(255).regex(/^[^\s\u0000-\u001f\u007f]+$/, 'must be a principal id')
