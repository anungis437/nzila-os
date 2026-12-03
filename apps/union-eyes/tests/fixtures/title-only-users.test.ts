import { describe, expect, it } from 'vitest'
import { UserRole, TENANT_LOCAL_ROLES } from '../../lib/auth/roles'
import { NON_CUSTOMER_AUTHORITY_ROLES, capacitiesForRole } from '../../lib/authority/capacity'
import { canonicalMembershipRole } from '../../lib/auth/canonical-membership-role'
import { caseSurfaceForRoles } from '../../lib/cases/case-role-access'
import { BASE_RELEASE_LOCAL_PERSONAS } from './base-release-personas'
import { CUSTOMER_TITLE_COUNTEREXAMPLES } from './title-only-users'
import { UE_TEST_USERS } from './test-users'
import { UE_TEST_ORGS } from './test-orgs'

describe('customer title counterexamples across the complete role catalogue', () => {
  it('covers every supported non-customer title and every deprecated value exactly once', () => {
    const legacy = [UserRole.GUEST, UserRole.CONGRESS_STAFF, UserRole.FEDERATION_STAFF, UserRole.UNION_REP, UserRole.STAFF_REP]
    expect(CUSTOMER_TITLE_COUNTEREXAMPLES.map(person => person.role).sort())
      .toEqual([...NON_CUSTOMER_AUTHORITY_ROLES, ...legacy].sort())
    expect(new Set(CUSTOMER_TITLE_COUNTEREXAMPLES.map(person => person.role)).size).toBe(28)
    expect([...BASE_RELEASE_LOCAL_PERSONAS, ...CUSTOMER_TITLE_COUNTEREXAMPLES].map(person => person.role).sort())
      .toEqual(Object.values(UserRole).sort())
    expect(TENANT_LOCAL_ROLES).toHaveLength(11)
  })

  it('seeds real unique identities without assigning customer case capacities or a case surface', () => {
    const users = Object.values(UE_TEST_USERS)
    expect(new Set(users.map(person => person.userId)).size).toBe(users.length)
    expect(new Set(users.map(person => person.email)).size).toBe(users.length)
    for (const person of CUSTOMER_TITLE_COUNTEREXAMPLES) {
      expect(users).toContain(person)
      expect(person.orgId).toBe(UE_TEST_ORGS.primary.id)
      expect(person.status).toBe('active')
      expect(capacitiesForRole(person.role), person.role).toEqual([])
      expect(caseSurfaceForRoles([person.role]), person.role).toBeNull()
    }
  })

  it('pins actual selection refusals separately from post-selection case-authority refusals', () => {
    expect(CUSTOMER_TITLE_COUNTEREXAMPLES.filter(person => person.customerSelection === 'refused')).toHaveLength(14)
    for (const person of CUSTOMER_TITLE_COUNTEREXAMPLES) {
      const select = () => canonicalMembershipRole(person.role, false)
      if (person.customerSelection === 'refused') expect(select, person.role).toThrow()
      else expect(select(), person.role).toBe(person.role)
    }
  })
})
