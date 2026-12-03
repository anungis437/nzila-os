import { withCanonicalApiContext } from '@/lib/auth/canonical-context'
import { NextResponse } from 'next/server'
import { getCaseActor } from '@/lib/cases/case-authorization'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { exitCandidateCursorSchema, tenantExitCandidatesIn } from '@/lib/tenant-exit/candidates'
import { EXIT_PRIVATE_HEADERS, tenantExitErrorResponse } from '@/lib/tenant-exit/http'
async function handleGET(request: Request) {
  try {
    const actor = await getCaseActor(),
      cursor = new URL(request.url).searchParams.get('cursor')
    if (cursor && cursor.length > 512) throw new SyntaxError('Cursor too long')
    const page = cursor
      ? exitCandidateCursorSchema.parse(
          JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')),
        )
      : undefined
    return NextResponse.json(
      await withRLSContext((tx) => tenantExitCandidatesIn(tx, actor, page)),
      { headers: EXIT_PRIVATE_HEADERS },
    )
  } catch (error) {
    return tenantExitErrorResponse(error)
  }
}

export async function GET(...args: Parameters<typeof handleGET>) {
  try {
    return await withCanonicalApiContext(() => handleGET(...args))
  } catch (error) {
    return tenantExitErrorResponse(error)
  }
}
