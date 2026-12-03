import { canPerformAction, type CUPEAction, type CUPERole, type ActionContext } from '@/lib/action-enforcer'
import { CASE_HANDLER_ROLES } from './case-role-access'

/** Case policy aliases; unknown organizational roles never acquire a member fallback. */
const aliases: Record<string, CUPERole> = {
  member: 'member', clerk: 'member', steward: 'steward', chief_steward: 'chief_steward',
  health_safety_rep: 'steward', bargaining_committee: 'steward',
  business_agent: 'business_agent', officer: 'officer', admin: 'admin',
  president: 'officer', vice_president: 'officer', secretary_treasurer: 'officer',
  national_officer: 'officer', union_rep: 'steward', staff_rep: 'steward',
  executive: 'officer', ceo: 'officer', governance: 'officer',
  union_steward: 'steward', union_staff: 'steward', union_officer: 'officer', union_admin: 'admin',
}

export function casePolicyRole(role: string): CUPERole | null {
  return Object.hasOwn(aliases, role) ? aliases[role]! : null
}

export function caseActionAllowed(action: CUPEAction, role: CUPERole, context?: ActionContext): boolean {
  return canPerformAction(action, role, context).allowed
}

/** Canonical membership names only: no public-role metadata or platform-admin flag promotion. */
export const CASE_ASSIGNEE_MEMBERSHIP_ROLES = CASE_HANDLER_ROLES
