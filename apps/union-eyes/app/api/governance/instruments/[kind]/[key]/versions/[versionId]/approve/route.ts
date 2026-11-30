/**
 * POST /api/governance/instruments/[kind]/[key]/versions/[versionId]/approve — put an approved version in force.
 *
 * Only when the governance approval request bound to this exact version is satisfied (kernel `governance:approve`) by an
 * approver who is still an active member and is not the author. A version older than one already approved is refused,
 * so the current version never moves backwards. Approval and its audit record commit together.
 */
import { NextResponse } from 'next/server'
import { withApi } from '@/lib/api/framework'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { approveInstrumentVersion } from '@/lib/authority/store/governance-instruments'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { GOVERNANCE_AUTHORITY_AUTH, requireActor, requireRouteId, runAuthority } from '@/lib/governance/authority-route-support'
import { instrumentParams } from '@/lib/governance/authority-route-schemas'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Approve a governance instrument version' } },
  async ({ params, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const instrument = instrumentParams.safeParse(params)
    if (!instrument.success) return NextResponse.json({ success: false, error: 'VALIDATION_ERROR' }, { status: 400 })
    const versionId = requireRouteId(params, 'versionId')
    return runAuthority(actor, (exec, tx) =>
      approveInstrumentVersion(exec, kernelDeps, {
        organizationId: actor.organizationId, actorUserId: actor.userId, ...instrument.data, versionId, approval: 'kernel',
      }, (entry) => persistAtomicAudit(tx, entry)))
  },
)
