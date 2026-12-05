/**
 * GET  /api/governance/instruments/[kind]/[key]/versions — the version history of one organization policy or authorized
 *      interpretation: every version, the CURRENT one (the highest approved) and the versions awaiting approval.
 * POST /api/governance/instruments/[kind]/[key]/versions — append the next version, unapproved.
 *
 * Appending never overwrites: the approved version stays in force until a newer one is approved. Appending opens a
 * governance approval request bound to the exact version; it is decided through the kernel's `governance:approve`
 * (POST /api/governance/authority/approvals/[id]/decisions) and then applied with .../versions/[versionId]/approve.
 * Organization-scoped only: the platform policy lifecycle (/api/governance/lifecycle/**) is a separate, unavailable API.
 */
import { NextResponse } from 'next/server'
import { withApi } from '@/lib/api/framework'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { appendInstrumentVersion, readInstrumentHistory } from '@/lib/authority/store/governance-instruments'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { GOVERNANCE_AUTHORITY_AUTH, parseBody, requireActor, runAuthority } from '@/lib/governance/authority-route-support'
import { appendInstrumentBody, instrumentParams } from '@/lib/governance/authority-route-schemas'
import { instrumentContentProblem } from '@/lib/governance/instrument-content'

export const dynamic = 'force-dynamic'

const badInstrument = () => NextResponse.json({ success: false, error: 'VALIDATION_ERROR', message: 'Unknown instrument kind or key.' }, { status: 400 })

export const GET = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Read the version history of a governance instrument' } },
  async ({ params, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const instrument = instrumentParams.safeParse(params)
    if (!instrument.success) return badInstrument()
    return runAuthority(actor, (exec) => readInstrumentHistory(exec, { organizationId: actor.organizationId, ...instrument.data }))
  },
)

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Append a new version of a governance instrument' } },
  async ({ body, params, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const instrument = instrumentParams.safeParse(params)
    if (!instrument.success) return badInstrument()
    const parsed = parseBody(body, appendInstrumentBody)
    if (!parsed.ok) return parsed.response
    const problem = instrumentContentProblem(instrument.data.kind, instrument.data.key, parsed.data.content)
    if (problem) return NextResponse.json({ success: false, error: 'VALIDATION_ERROR', code: 'INSTRUMENT_CONTENT_INVALID', message: problem }, { status: 400 })
    return runAuthority(actor, (exec, tx) =>
      appendInstrumentVersion(exec, kernelDeps, {
        organizationId: actor.organizationId, authorUserId: actor.userId, ...instrument.data,
        content: parsed.data.content, sourceInstrument: parsed.data.sourceInstrument ?? null, approval: 'kernel',
        namedApproverIds: parsed.data.namedApproverIds,
      }, (entry) => persistAtomicAudit(tx, entry)), 201)
  },
)
