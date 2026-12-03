/** Deterministic read-only preview: no receipt, identity, case, audit success or provider delivery is invented. */
import { sql } from 'drizzle-orm'
import { withApi, z, ApiError } from '@/lib/api/framework'
import { db } from '@/db/db'
import { rowsOf } from '@/lib/integrations/inbound/durable-inbound-executor'
import {
  applyInboundMapping,
  type MappingRuleDefinition,
} from '@/lib/integrations/inbound/inbound-mapping'
import { validateInboundCase } from '@/lib/integrations/inbound/inbound-case-contract'

export const POST = withApi(
  {
    rlsOrgContext: true,
    auth: { minRole: 'admin' },
    body: z.object({ source_record: z.record(z.string(), z.unknown()) }).strict(),
  },
  async ({ organizationId, params, body }) => {
    if (!organizationId) throw ApiError.badRequest('Organization context required')
    const version = Number(params.version)
    if (!Number.isInteger(version) || version < 1)
      throw ApiError.badRequest('version must be a positive integer')
    const [mapping] = rowsOf<{ version: number; rule_digest: string; rule: MappingRuleDefinition }>(
      await db.execute(sql`
    SELECT m.version, m.rule_digest, m.rule FROM ue_integration_mapping_versions m
    JOIN ue_integration_sources s ON s.organization_id=m.organization_id AND s.id=m.source_id
    WHERE m.organization_id=${organizationId}::uuid AND s.source_key=${String(params.sourceKey ?? '')}
      AND s.status='active' AND m.version=${version}`),
    )
    if (!mapping) throw ApiError.notFound('Mapping on an active source')
    const result = applyInboundMapping(body.source_record, mapping.rule)
    const validation =
      result.success && result.data ? validateInboundCase(result.data, new Date()) : null
    const issues = result.success
      ? validation && !validation.ok
        ? validation.issues
        : []
      : result.errors
    return {
      mappingVersion: mapping.version,
      ruleDigest: mapping.rule_digest,
      valid: result.success && validation?.ok === true,
      issues: issues.map((issue) => ({
        field: /^[A-Za-z_][A-Za-z0-9_.-]{0,99}$/.test(issue.field) ? issue.field : '[redacted]',
        code: issue.code,
      })),
    }
  },
)
