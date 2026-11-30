import { UE_TEST_USERS } from './test-users'

/** Every local stored role. Appointments, customer/platform context, external
 * grants and inactive/foreign identities need their own acceptance assertions. */
export const BASE_RELEASE_LOCAL_PERSONAS = [
  UE_TEST_USERS.memberPrimary,
  UE_TEST_USERS.stewardPrimary,
  UE_TEST_USERS.chiefStewardPrimary,
  UE_TEST_USERS.officerPrimary,
  UE_TEST_USERS.executivePrimary,
  UE_TEST_USERS.governanceApprover,
  // Case eligibility of secretary_treasurer only; no financial workflow here.
  UE_TEST_USERS.financePreparer,
  UE_TEST_USERS.adminPrimary,
  UE_TEST_USERS.clerkPrimary,
  UE_TEST_USERS.bargainingPrimary,
  UE_TEST_USERS.healthSafetyPrimary,
] as const

/** These deliberately invalid title/context combinations are refusal tests,
 * never positive platform or governance journeys counted through a skip. */
export const BASE_RELEASE_CUSTOMER_TITLE_DENIALS = [
  UE_TEST_USERS.platformOperator,
  UE_TEST_USERS.auditorReadOnly,
] as const
