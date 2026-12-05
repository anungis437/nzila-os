import { withApi, ApiError, zUUID } from '@/lib/api/framework'
import {
  AttachAgreementSourceSchema,
  attachAgreementSource,
  changeAgreementSourceDiscrepancy,
  readAgreementSource,
  SourceDiscrepancyActionSchema,
} from '@/lib/services/cba-source-document'

export const dynamic = 'force-dynamic'
export const GET = withApi(
  {
    auth: { required: true, minRole: 'member' },
    entitlement: 'grievance_case_suite',
    openapi: { tags: ['CBAs'], summary: 'Read the recorded source document of an agreement' },
  },
  async ({ organizationId, userId, params }) => {
    if (!organizationId || !userId) throw ApiError.forbidden('Organization context required')
    if (!zUUID.safeParse(params.id).success) throw ApiError.notFound('Agreement')
    return { data: await readAgreementSource({ organizationId, userId }, params.id) }
  },
)
export const POST = withApi(
  {
    auth: { required: true, minRole: 'steward' },
    entitlement: 'grievance_case_suite',
    rlsOrgContext: false,
    body: AttachAgreementSourceSchema,
    openapi: {
      tags: ['CBAs'],
      summary: 'Attach a scanned accepted document version as an agreement source',
    },
  },
  async ({ organizationId, userId, params, body }) => {
    if (!organizationId || !userId) throw ApiError.forbidden('Organization context required')
    if (!zUUID.safeParse(params.id).success) throw ApiError.notFound('Agreement')
    return { data: await attachAgreementSource({ organizationId, userId }, params.id, body) }
  },
)
export const PATCH = withApi(
  {
    auth: { required: true, minRole: 'steward' },
    entitlement: 'grievance_case_suite',
    rlsOrgContext: false,
    body: SourceDiscrepancyActionSchema,
    openapi: {
      tags: ['CBAs'],
      summary: 'Record or resolve an extraction-versus-rendering discrepancy of an agreement source; open, it blocks rule encoding',
    },
  },
  async ({ organizationId, userId, params, body }) => {
    if (!organizationId || !userId) throw ApiError.forbidden('Organization context required')
    if (!zUUID.safeParse(params.id).success) throw ApiError.notFound('Agreement')
    return { data: await changeAgreementSourceDiscrepancy({ organizationId, userId }, params.id, body) }
  },
)
