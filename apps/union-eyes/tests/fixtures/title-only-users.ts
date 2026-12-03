import { UserRole } from '../../lib/auth/roles'
import { UE_TEST_ORGS } from './test-orgs'

function titleOnly<R extends UserRole>(role: R, customerSelection: 'allowed' | 'refused') {
  return {
    userId: `ue-qa-title-only-${role}`,
    email: `ue.qa.title.only.${role.replaceAll('_', '.')}@nzila.test`,
    firstName: 'Synthetic',
    lastName: `TitleOnly-${role}`,
    orgId: UE_TEST_ORGS.primary.id,
    role,
    status: 'active' as const,
    customerSelection,
  }
}

/** Deliberately invalid customer-authority counterexamples. The owned fixture
 * operator may create these rows; the tenant invitation workflow must not.
 * Successful organization selection, where supported for compatibility, grants
 * no case authority. These are never positive platform/appointment journeys. */
export const TITLE_ONLY_TEST_USERS = {
  titleOnlyAppOwner: titleOnly(UserRole.APP_OWNER, 'refused'),
  titleOnlyCoo: titleOnly(UserRole.COO, 'refused'),
  titleOnlyCto: titleOnly(UserRole.CTO, 'refused'),
  titleOnlyPlatformLead: titleOnly(UserRole.PLATFORM_LEAD, 'refused'),
  titleOnlyCustomerSuccess: titleOnly(UserRole.CUSTOMER_SUCCESS_DIRECTOR, 'refused'),
  titleOnlySupportManager: titleOnly(UserRole.SUPPORT_MANAGER, 'refused'),
  titleOnlyDataAnalyticsManager: titleOnly(UserRole.DATA_ANALYTICS_MANAGER, 'refused'),
  titleOnlyBillingManager: titleOnly(UserRole.BILLING_MANAGER, 'refused'),
  titleOnlyIntegrationManager: titleOnly(UserRole.INTEGRATION_MANAGER, 'refused'),
  titleOnlyComplianceManager: titleOnly(UserRole.COMPLIANCE_MANAGER, 'refused'),
  titleOnlySecurityManager: titleOnly(UserRole.SECURITY_MANAGER, 'refused'),
  titleOnlySupportAgent: titleOnly(UserRole.SUPPORT_AGENT, 'allowed'),
  titleOnlyDataAnalyst: titleOnly(UserRole.DATA_ANALYST, 'allowed'),
  titleOnlyBillingSpecialist: titleOnly(UserRole.BILLING_SPECIALIST, 'allowed'),
  titleOnlyIntegrationSpecialist: titleOnly(UserRole.INTEGRATION_SPECIALIST, 'allowed'),
  titleOnlyContentManager: titleOnly(UserRole.CONTENT_MANAGER, 'refused'),
  titleOnlyTrainingCoordinator: titleOnly(UserRole.TRAINING_COORDINATOR, 'refused'),
  titleOnlySystemAdmin: titleOnly(UserRole.SYSTEM_ADMIN, 'refused'),
  titleOnlyClcExecutive: titleOnly(UserRole.CLC_EXECUTIVE, 'allowed'),
  titleOnlyClcStaff: titleOnly(UserRole.CLC_STAFF, 'allowed'),
  titleOnlyFederationExecutive: titleOnly(UserRole.FED_EXECUTIVE, 'allowed'),
  titleOnlyFederationStaff: titleOnly(UserRole.FED_STAFF, 'allowed'),
  titleOnlyNationalOfficer: titleOnly(UserRole.NATIONAL_OFFICER, 'allowed'),
  titleOnlyGuest: titleOnly(UserRole.GUEST, 'allowed'),
  titleOnlyLegacyCongress: titleOnly(UserRole.CONGRESS_STAFF, 'allowed'),
  titleOnlyLegacyFederation: titleOnly(UserRole.FEDERATION_STAFF, 'allowed'),
  titleOnlyLegacyUnionRep: titleOnly(UserRole.UNION_REP, 'allowed'),
  titleOnlyLegacyStaffRep: titleOnly(UserRole.STAFF_REP, 'allowed'),
} as const

export const CUSTOMER_TITLE_COUNTEREXAMPLES = Object.values(TITLE_ONLY_TEST_USERS)
