import { describe, expect, it } from 'vitest'
import { TENANT_LOCAL_ROLES, UserRole, Permission, hasPermission } from '../../auth/roles'
import { isCorrespondenceStaffRole } from '../../correspondence/roles'
import { capacitiesForRole, conversationAssigneeEligible, ROLE_CAPACITIES } from '../capacity'
import { decide } from '../kernel'
import { mapMembershipRows } from '../store/identity'
import { CASE_ID, NOW, ORG, ORG_B, U, caseFacts, facts, ref, relationship, request } from './fixtures'

const clerk = U.other
const memberships = (overrides = {}) => mapMembershipRows([{
  user_id: clerk, organization_id: ORG, role: UserRole.CLERK,
  member_active: true, user_active: true, lifecycle_state: 'active', ...overrides,
}])
const represented = () => relationship({ principalUserId: clerk, relation: 'represented_member' })
const context = (overrides = {}) => facts(clerk, [], {
  memberships: memberships(), relationships: [represented()], ...overrides,
})

describe('local role eligibility and Clerk membership', () => {
  it('classifies every local role in the kernel without adding a platform title', () => {
    expect(Object.keys(ROLE_CAPACITIES).sort()).toEqual([...TENANT_LOCAL_ROLES].sort())
  })

  it('preserves Clerk membership without representation, executive, or financial capacity', () => {
    expect(capacitiesForRole(UserRole.CLERK)).toEqual(['member'])
    expect(memberships()[0].capacities).toEqual(['member'])
    expect(conversationAssigneeEligible(UserRole.CLERK)).toBe(false)
  })

  it('allows the actual represented Clerk to read their member-visible case only', () => {
    const decision = decide(request(clerk, 'case:read', ref('case', CASE_ID)), context(), caseFacts(), NOW)
    expect(decision.effect).toBe('allow')
    expect(decision.scope.visibility).toBe('member_visible')
    expect(decision.obligations).toContain('redact_internal_notes')
    expect(decide(request(clerk, 'case:read_internal', ref('case', CASE_ID)), context(), caseFacts(), NOW).effect).toBe('deny')
  })

  it.each(['case:write_notes', 'case:transition', 'case:assign'] as const)(
    'does not turn a forged assignee relationship into %s authority', action => {
      const own = context({ relationships: [relationship({ principalUserId: clerk })] })
      expect(decide(request(clerk, action, ref('case', CASE_ID)), own, caseFacts(), NOW).effect).toBe('deny')
    },
  )

  it('denies unrelated, foreign, suspended and deprovisioned reads', () => {
    const read = request(clerk, 'case:read', ref('case', CASE_ID))
    expect(decide(read, context({ relationships: [] }), caseFacts(), NOW).effect).toBe('deny')
    expect(decide(read, context(), caseFacts({ organizationId: ORG_B }), NOW).effect).toBe('deny')
    for (const lifecycle_state of ['suspended', 'deprovisioned']) {
      expect(decide(read, context({ memberships: memberships({ lifecycle_state }) }), caseFacts(), NOW).effect).toBe('deny')
    }
  })

  it('retains explicit letter preparation and dispatch eligibility without signing rights', () => {
    expect(isCorrespondenceStaffRole(UserRole.CLERK)).toBe(true)
    expect(hasPermission(UserRole.CLERK, Permission.DRAFT_CORRESPONDENCE)).toBe(true)
    expect(hasPermission(UserRole.CLERK, Permission.DISPATCH_CORRESPONDENCE)).toBe(true)
    expect(hasPermission(UserRole.CLERK, Permission.SIGN_CORRESPONDENCE)).toBe(false)
  })
})
