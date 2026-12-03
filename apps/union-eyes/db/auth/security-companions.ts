/** One reviewed registration binds installation, projection and catalogue verification.
 * Function identities come from each SQL producer, never a second name allowlist. */
import { compileMemberAccessProjectionSql, MEMBER_ACCESS_PROJECTION_CATALOG_QUERY, memberAccessProjectionViolations } from './member-access-projection'
import { compileCaseAssigneePredicateSql, CASE_ASSIGNEE_CATALOG_QUERY, caseAssigneePredicateViolations } from './case-assignee-predicate'
import { compileConversationAssigneePredicateSql, CONVERSATION_ASSIGNEE_CATALOG_QUERY, conversationAssigneePredicateViolations } from './conversation-assignee-predicate'
import { compileQueuedCaseMailSql, QUEUED_CASE_MAIL_FUNCTION_CATALOG_QUERY, queuedCaseMailFunctionViolations } from './queued-case-mail'
import { compileCaseDomainSupportSql, CASE_DOMAIN_SUPPORT_CATALOG_QUERY, caseDomainSupportViolations } from './case-primary-domain-guards'
import { compileDeadlineReminderAuthoritySql, DEADLINE_REMINDER_FUNCTION_CATALOG_QUERY, deadlineReminderFunctionViolations } from './deadline-reminder-authority'
import { compileNotificationProviderIdentitySql, NOTIFICATION_PROVIDER_CATALOG_QUERY, notificationProviderIdentityViolations } from './notification-provider-identity'

export interface SecurityCompanion {
  id: string
  source: string
  kind: 'FUNCTIONS' | 'POLICY_ONLY'
  compile: () => string
  catalogQuery: string
  inspect: (rows: Record<string, unknown>[]) => string[] | Promise<string[]>
  requiredTables?: readonly string[]
}
const source = (name: string) => `apps/union-eyes/db/auth/${name}.ts`
export const SECURITY_COMPANIONS: readonly SecurityCompanion[] = [
  { id:'member-access-projection',source:source('member-access-projection'),kind:'POLICY_ONLY',compile:compileMemberAccessProjectionSql,catalogQuery:MEMBER_ACCESS_PROJECTION_CATALOG_QUERY,inspect:memberAccessProjectionViolations },
  { id:'case-assignee',source:source('case-assignee-predicate'),kind:'FUNCTIONS',compile:compileCaseAssigneePredicateSql,catalogQuery:CASE_ASSIGNEE_CATALOG_QUERY,inspect:caseAssigneePredicateViolations },
  { id:'conversation-assignee',source:source('conversation-assignee-predicate'),kind:'FUNCTIONS',compile:compileConversationAssigneePredicateSql,catalogQuery:CONVERSATION_ASSIGNEE_CATALOG_QUERY,inspect:conversationAssigneePredicateViolations },
  { id:'queued-case-mail',source:source('queued-case-mail'),kind:'FUNCTIONS',compile:compileQueuedCaseMailSql,catalogQuery:QUEUED_CASE_MAIL_FUNCTION_CATALOG_QUERY,inspect:queuedCaseMailFunctionViolations },
  { id:'case-domain',source:source('case-primary-domain-guards'),kind:'FUNCTIONS',compile:compileCaseDomainSupportSql,catalogQuery:CASE_DOMAIN_SUPPORT_CATALOG_QUERY,inspect:caseDomainSupportViolations },
  { id:'deadline-reminder',source:source('deadline-reminder-authority'),kind:'FUNCTIONS',compile:compileDeadlineReminderAuthoritySql,catalogQuery:DEADLINE_REMINDER_FUNCTION_CATALOG_QUERY,inspect:deadlineReminderFunctionViolations },
  { id:'notification-provider',source:source('notification-provider-identity'),kind:'FUNCTIONS',compile:compileNotificationProviderIdentitySql,catalogQuery:NOTIFICATION_PROVIDER_CATALOG_QUERY,inspect:notificationProviderIdentityViolations,requiredTables:['notification_delivery_log'] },
]
export function registeredSecurityCompanions(tables?: readonly { name: string }[]): readonly SecurityCompanion[] {
  return SECURITY_COMPANIONS.filter(companion => !tables || companion.requiredTables?.every(name => tables.some(table => table.name===name)) !== false)
}
