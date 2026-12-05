/**
 * Content contracts of the policy instruments the platform itself reads. A version whose content the reader would refuse is
 * refused when it is appended, so an organization never approves a policy that silently confers nothing. Readers still fail
 * closed on unreadable content (a version adopted before this check, or a contract that later tightens).
 */
import type { z } from 'zod'
import { RIGHTS_POLICY_KEY, rightsPolicySchema } from '@/lib/membership/lifecycle/rights-policy'
import { GOVERNED_MATTER_POLICY_KEY, governedMatterPolicySchema } from '@/lib/governed-matters/rules'

const POLICY_CONTENT: Readonly<Record<string, z.ZodTypeAny>> = {
  [RIGHTS_POLICY_KEY]: rightsPolicySchema,
  [GOVERNED_MATTER_POLICY_KEY]: governedMatterPolicySchema,
}

/** The reason a policy version's content would be unreadable, or null when it is readable (or its key has no platform reader). */
export function instrumentContentProblem(kind: string, key: string, content: unknown): string | null {
  const schema = kind === 'policy' ? POLICY_CONTENT[key] : undefined
  if (!schema) return null
  const parsed = schema.safeParse(content)
  return parsed.success ? null : parsed.error.issues.map((issue) => issue.message).join('; ')
}
