import { withApi, ApiError } from '@/lib/api/framework'
import { requirePlatformStaffAuthority } from '@/lib/platform/platform-staff'
import { withSystemContext } from '@/lib/db/with-rls-context'
import { buildProvisioningPlan, provisioningRequest } from '@/lib/organizations/provisioning-plan'
import { executeProvisioningPlan } from '@/lib/organizations/provisioning'

export const dynamic = 'force-dynamic'

/** Inactive tenancy metadata only. This operation grants no membership, mandate or tenant content access. */
export const POST = withApi({
  auth: { required: true, minRole: 'platform_lead' },
  body: provisioningRequest,
}, async ctx => {
  const actor = await requirePlatformStaffAuthority(ctx, 'platform.organization.manage')
  let plan
  try { plan = buildProvisioningPlan(ctx.body.organizations) }
  catch (error) { throw ApiError.badRequest(error instanceof Error ? error.message : 'Invalid organization hierarchy') }
  if (ctx.body.mode === 'apply' && ctx.body.expectedDigest !== plan.digest) {
    throw ApiError.conflict('Preview the unchanged plan before applying it')
  }
  return withSystemContext(tx => executeProvisioningPlan(tx, plan, actor, ctx.body.mode))
})

export const GET = withApi({ auth: { required: true, minRole: 'platform_lead' } }, async ctx => {
  await requirePlatformStaffAuthority(ctx, 'platform.organization.manage')
  return { maxOrganizations: 100, parentScope: 'within_plan', initialStatus: 'inactive', modes: ['preview', 'apply'] }
})
