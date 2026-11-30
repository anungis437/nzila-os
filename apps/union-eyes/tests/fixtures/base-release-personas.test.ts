import { describe, expect, it } from 'vitest'
import { TENANT_LOCAL_ROLES } from '../../lib/auth/roles'
import { CASE_HANDLER_ROLES, caseSurfaceForRoles } from '../../lib/cases/case-role-access'
import { BASE_RELEASE_CUSTOMER_TITLE_DENIALS, BASE_RELEASE_LOCAL_PERSONAS } from './base-release-personas'
import { UE_TEST_USERS } from './test-users'
import { UE_TEST_ORGS } from './test-orgs'

describe('base-release local persona cohort completeness', () => {
  it('covers all eleven canonical local roles once, through real active seed identities', () => {
    expect(BASE_RELEASE_LOCAL_PERSONAS.map(p => p.role).sort()).toEqual([...TENANT_LOCAL_ROLES].sort())
    const users = Object.values(UE_TEST_USERS)
    for (const person of BASE_RELEASE_LOCAL_PERSONAS) {
      expect(users).toContain(person)
      expect(person.status).toBe('active')
      expect(person.orgId).toBe(UE_TEST_ORGS.primary.id)
      expect(caseSurfaceForRoles([person.role])).not.toBeNull()
    }
    expect(new Set(users.map(p => p.userId)).size).toBe(users.length)
    expect(new Set(users.map(p => p.email)).size).toBe(users.length)
  })

  it('keeps all eight handler titles distinct from member-only local case eligibility', () => {
    const handlers = BASE_RELEASE_LOCAL_PERSONAS.filter(p => caseSurfaceForRoles([p.role]) === 'staff')
    expect(handlers.map(p => p.role).sort()).toEqual([...CASE_HANDLER_ROLES].sort())
    expect(BASE_RELEASE_LOCAL_PERSONAS.filter(p => caseSurfaceForRoles([p.role]) === 'member').map(p => p.role).sort()).toEqual(['admin', 'clerk', 'member'])
  })

  it('retains customer platform-title refusals outside positive persona coverage', () => {
    for (const person of BASE_RELEASE_CUSTOMER_TITLE_DENIALS) {
      expect(BASE_RELEASE_LOCAL_PERSONAS.some(p => p.userId === String(person.userId))).toBe(false)
      expect(caseSurfaceForRoles([person.role])).toBeNull()
      expect(person.orgId).toBe(UE_TEST_ORGS.primary.id)
    }
  })
})
