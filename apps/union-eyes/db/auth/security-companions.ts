import { compileCanonicalAuditFamilySql, CANONICAL_AUDIT_FAMILY_CATALOG_QUERY, canonicalAuditFamilyViolations } from './canonical-audit-head-authority'
import {compileHandoffPacketJsonSql,HANDOFF_PACKET_JSON_CATALOG_QUERY,handoffPacketJsonViolations} from './handoff-packet-json-source'
import {compileHandoffPacketReadSql,HANDOFF_PACKET_READ_CATALOG_QUERY,handoffPacketReadViolations,HANDOFF_PACKET_READ_SCOPE} from './handoff-packet-read-authority'
import {compileCaseDecisionJsonSql,CASE_DECISION_JSON_CATALOG_QUERY,caseDecisionJsonViolations} from './case-decision-json-source'
import {compileCatalogInstalledProfileSql,CATALOG_INSTALLED_PROFILE_CATALOG_QUERY,catalogInstalledProfileViolations,CATALOG_INSTALLED_PROFILE_SOURCE_PATH} from './catalog-installed-profile-source'
import {scopeCompleteCompanionSourceContext} from '../../../../tooling/scripts/lib/union-eyes-companion-source-context'
/** One reviewed registration binds installation, projection and catalogue verification.
 * Function identities come from each SQL producer, never a second name allowlist. */
import { compileMemberAccessProjectionSql, MEMBER_ACCESS_PROJECTION_CATALOG_QUERY, memberAccessProjectionViolations } from './member-access-projection'
import { compileCaseAssigneePredicateSql, CASE_ASSIGNEE_CATALOG_QUERY, caseAssigneePredicateViolations } from './case-assignee-predicate'
import { compileConversationAssigneePredicateSql, CONVERSATION_ASSIGNEE_CATALOG_QUERY, conversationAssigneePredicateViolations } from './conversation-assignee-predicate'
import { compileQueuedCaseMailSql, QUEUED_CASE_MAIL_FUNCTION_CATALOG_QUERY, queuedCaseMailFunctionViolations } from './queued-case-mail'
import { compileCaseDomainSupportSql, CASE_DOMAIN_SUPPORT_CATALOG_QUERY, caseDomainSupportViolations } from './case-primary-domain-guards'
import { compileDeadlineReminderAuthoritySql, DEADLINE_REMINDER_FUNCTION_CATALOG_QUERY, deadlineReminderFunctionViolations } from './deadline-reminder-authority'
import { compileTenantExitStorageSql, TENANT_EXIT_STORAGE_CATALOG_QUERY, tenantExitStorageViolations, TENANT_EXIT_STORAGE_SCOPE } from './tenant-exit-storage-contract'
import { compileNotificationProviderIdentitySql, NOTIFICATION_PROVIDER_CATALOG_QUERY, notificationProviderIdentityViolations } from './notification-provider-identity'
import { compileSurveyAnonymitySql, SURVEY_ANONYMITY_CATALOG_QUERY, surveyAnonymityViolations, SURVEY_ANONYMITY_POLICY_TABLES } from './survey-anonymity-authority'
import { compileInstitutionExitStorageSql, INSTITUTION_EXIT_STORAGE_CATALOG_QUERY, INSTITUTION_EXIT_STORAGE_SCOPE, institutionExitStorageViolations } from './institution-exit-storage-contract'
import { compileFormalPersonIdentitySql, FORMAL_PERSON_IDENTITY_CATALOG_QUERY, FORMAL_PERSON_SOURCE_CATALOG_QUERY, FORMAL_PERSON_READ_CATALOG_QUERY, formalPersonIdentityViolations, formalPersonSourceViolations, formalPersonReadViolations, FORMAL_PERSON_MIRROR_CATALOG_QUERY, formalPersonMirrorViolations } from './formal-person-identity'
import { compileCasePersonReviewAuthoritySql, CASE_PERSON_REVIEW_CONTEXT_CATALOG_QUERY, casePersonReviewContextViolations } from './case-person-review-authority'
import { compilePacketReceiptAuthoritySql, PACKET_RECEIPT_CATALOG_QUERY, packetReceiptAuthorityViolations } from './packet-lifecycle-authority'
import { compileSupportGrantCurrentSql } from './support-grant-current-programme'
import { SUPPORT_GRANT_AUTHORITY_CATALOG_QUERY, SUPPORT_GRANT_POLICY_TABLES, supportGrantAuthorityViolations } from './support-grant-authority'
import { compileHealthSafetyWorkflowCurrentInstallationSql } from './health-safety-workflow-programme'
import { healthSafetyWorkflowCatalogueQuery, healthSafetyWorkflowAuthorityViolations } from './health-safety-workflow-current-contract'
import { HS_WORKFLOW_POLICY_TABLES } from './health-safety-workflow-authority'
import {compileExternalPacketCurrentInstallationSql,externalPacketCatalogueQuery,externalPacketCompanionViolations,COMPLETE_EXTERNAL_PACKET_SCOPE} from './external-packet-companion'
import { compileExternalReadPrerequisiteGrantsSql } from '../../lib/external-resource-read/source'
import type { CompleteCompanionSourceContext } from '../../../../tooling/scripts/lib/union-eyes-companion-source-context'

import type { CurrentFunctionDescriptor, CurrentPolicyDescriptor } from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import type { PhysicalTriggerDescriptor } from './physical-guard-catalog'
import type { FunctionExecutionAttributes } from '../../../../tooling/scripts/lib/union-eyes-function-execution-attributes'
export interface SecurityCompanionInspectionContext {
  functions: readonly CurrentFunctionDescriptor[]
  executionAttributes?: readonly FunctionExecutionAttributes[]
  requiredPhysicalTriggers: readonly PhysicalTriggerDescriptor[]
  policies?: readonly CurrentPolicyDescriptor[]
  policyTables?: readonly string[]
  completeSource?: CompleteCompanionSourceContext
}

export interface SecurityCompanion {
  id: string
  source: string
  kind: 'FUNCTIONS' | 'POLICY_ONLY'
  compile: () => string
  catalogQuery: string
  inspect: (rows: Record<string, unknown>[], context?: SecurityCompanionInspectionContext) => string[] | Promise<string[]>
  requiredTables?: readonly string[]
  policyTables?: readonly string[]
}
const source = (name: string) => `apps/union-eyes/db/auth/${name}.ts`
export const SECURITY_COMPANIONS: readonly SecurityCompanion[] = [
  { id:'tenant-exit-storage',source:source('tenant-exit-storage-contract'),kind:'POLICY_ONLY',compile:compileTenantExitStorageSql,catalogQuery:TENANT_EXIT_STORAGE_CATALOG_QUERY,inspect:tenantExitStorageViolations,requiredTables:['ue_tenant_exit_requests','ue_tenant_exit_artifacts'],policyTables:TENANT_EXIT_STORAGE_SCOPE },
  { id:'institution-exit-storage',source:source('institution-exit-storage-contract'),kind:'POLICY_ONLY',compile:compileInstitutionExitStorageSql,catalogQuery:INSTITUTION_EXIT_STORAGE_CATALOG_QUERY,inspect:institutionExitStorageViolations,requiredTables:['ue_institution_exit_requests','ue_institution_exit_receipts'],policyTables:INSTITUTION_EXIT_STORAGE_SCOPE },
  { id:'member-access-projection',source:source('member-access-projection'),kind:'POLICY_ONLY',compile:compileMemberAccessProjectionSql,catalogQuery:MEMBER_ACCESS_PROJECTION_CATALOG_QUERY,inspect:memberAccessProjectionViolations },
  { id:'case-assignee',source:source('case-assignee-predicate'),kind:'FUNCTIONS',compile:compileCaseAssigneePredicateSql,catalogQuery:CASE_ASSIGNEE_CATALOG_QUERY,inspect:caseAssigneePredicateViolations },
  { id:'conversation-assignee',source:source('conversation-assignee-predicate'),kind:'FUNCTIONS',compile:compileConversationAssigneePredicateSql,catalogQuery:CONVERSATION_ASSIGNEE_CATALOG_QUERY,inspect:conversationAssigneePredicateViolations },
  { id:'queued-case-mail',source:source('queued-case-mail'),kind:'FUNCTIONS',compile:compileQueuedCaseMailSql,catalogQuery:QUEUED_CASE_MAIL_FUNCTION_CATALOG_QUERY,inspect:queuedCaseMailFunctionViolations },
  { id:'formal-person-identity',source:source('formal-person-identity'),kind:'FUNCTIONS',compile:compileFormalPersonIdentitySql,catalogQuery:[FORMAL_PERSON_IDENTITY_CATALOG_QUERY,FORMAL_PERSON_SOURCE_CATALOG_QUERY,FORMAL_PERSON_READ_CATALOG_QUERY,FORMAL_PERSON_MIRROR_CATALOG_QUERY].map((query,index)=>`SELECT ${index} AS source_facet,to_jsonb(source_row) AS source_row FROM (${query}) source_row`).join(' UNION ALL '),inspect:rows=>{if(rows.some(row=>![0,1,2,3].includes(row.source_facet as number)||!row.source_row||typeof row.source_row!=='object'||Array.isArray(row.source_row)))return ['Complete formal-person catalogue facet transport required'];const facet=(index:number)=>rows.filter(row=>row.source_facet===index).map(row=>row.source_row as Record<string,unknown>);return [...formalPersonIdentityViolations(facet(0)),...formalPersonSourceViolations(facet(1)),...formalPersonReadViolations(facet(2)),...formalPersonMirrorViolations(facet(3))]},requiredTables:['claims','grievances','organization_members','ue_authority_requests'],policyTables:['public.claims','public.grievances','public.organization_members','public.ue_authority_requests'] },
  {id:'case-decision-json',source:source('case-decision-json-source'),kind:'FUNCTIONS',compile:compileCaseDecisionJsonSql,catalogQuery:CASE_DECISION_JSON_CATALOG_QUERY,inspect:caseDecisionJsonViolations,requiredTables:['grievance_representation_records','arbitrations','grievances']},
  { id:'case-domain',source:source('case-primary-domain-guards'),kind:'FUNCTIONS',compile:()=>compileCaseDomainSupportSql()+'\n'+compileExternalReadPrerequisiteGrantsSql('case-domain'),catalogQuery:CASE_DOMAIN_SUPPORT_CATALOG_QUERY,inspect:caseDomainSupportViolations },
  { id:'case-person-review',source:source('case-person-review-authority'),kind:'FUNCTIONS',compile:compileCasePersonReviewAuthoritySql,catalogQuery:CASE_PERSON_REVIEW_CONTEXT_CATALOG_QUERY,inspect:casePersonReviewContextViolations,requiredTables:['ue_authority_requests'],policyTables:['public.ue_authority_requests'] },
  { id:'deadline-reminder',source:source('deadline-reminder-authority'),kind:'FUNCTIONS',compile:compileDeadlineReminderAuthoritySql,catalogQuery:DEADLINE_REMINDER_FUNCTION_CATALOG_QUERY,inspect:deadlineReminderFunctionViolations },
  { id:'notification-provider',source:source('notification-provider-identity'),kind:'FUNCTIONS',compile:compileNotificationProviderIdentitySql,catalogQuery:NOTIFICATION_PROVIDER_CATALOG_QUERY,inspect:notificationProviderIdentityViolations,requiredTables:['notification_delivery_log'] },
  { id:'survey-anonymity',source:source('survey-anonymity-authority'),kind:'FUNCTIONS',compile:compileSurveyAnonymitySql,catalogQuery:SURVEY_ANONYMITY_CATALOG_QUERY,inspect:surveyAnonymityViolations,requiredTables:['satisfaction_surveys','satisfaction_survey_responded'],policyTables:SURVEY_ANONYMITY_POLICY_TABLES },
  { id:'operational-support',source:source('support-grant-current-programme'),kind:'FUNCTIONS',compile:compileSupportGrantCurrentSql,catalogQuery:SUPPORT_GRANT_AUTHORITY_CATALOG_QUERY,inspect:(rows,context)=>supportGrantAuthorityViolations(rows,context?.policies?.filter(p=>SUPPORT_GRANT_POLICY_TABLES.includes(`${p.schema}.${p.table}` as typeof SUPPORT_GRANT_POLICY_TABLES[number])),context?.completeSource?.ownerTopology,context?.completeSource?.programmes),requiredTables:['ue_operational_incidents','ue_support_access_grants'],policyTables:SUPPORT_GRANT_POLICY_TABLES },
  { id:'packet-receipt',source:source('packet-lifecycle-authority'),kind:'FUNCTIONS',compile:()=>compilePacketReceiptAuthoritySql()+'\n'+compileHandoffPacketJsonSql()+'\n'+compileHandoffPacketReadSql(),
    catalogQuery:[PACKET_RECEIPT_CATALOG_QUERY,HANDOFF_PACKET_READ_CATALOG_QUERY,HANDOFF_PACKET_JSON_CATALOG_QUERY].map((query,index)=>`SELECT ${index} source_facet,to_jsonb(source_row) source_row FROM (${query}) source_row`).join(' UNION ALL '),
    inspect:async(rows,context)=>{if(rows.some(row=>(row.source_facet!==0&&row.source_facet!==1&&row.source_facet!==2)||!row.source_row||typeof row.source_row!=='object'||Array.isArray(row.source_row)))return ['Packet receipt source facet differs'];const facet=(index:number)=>rows.filter(row=>row.source_facet===index).map(row=>row.source_row as Record<string,unknown>);return [...packetReceiptAuthorityViolations(facet(0)),...await handoffPacketReadViolations(facet(1),await scopeCompleteCompanionSourceContext(context?.completeSource,HANDOFF_PACKET_READ_SCOPE)),...await handoffPacketJsonViolations(facet(2))]},
    requiredTables:['grievance_handoff_packets','grievance_representation_records'],policyTables:['public.grievance_handoff_packets','public.grievance_representation_records','public.audit_logs'] },
  { id:'health-safety-workflows',source:source('health-safety-workflow-programme'),kind:'FUNCTIONS',compile:compileHealthSafetyWorkflowCurrentInstallationSql,catalogQuery:healthSafetyWorkflowCatalogueQuery(),inspect:async(rows,context)=>healthSafetyWorkflowAuthorityViolations(rows,await scopeCompleteCompanionSourceContext(context?.completeSource,HS_WORKFLOW_POLICY_TABLES)),requiredTables:['ue_health_safety_incident_bindings','ue_hs_committee_case_contexts','ue_hs_intake_followups'],policyTables:HS_WORKFLOW_POLICY_TABLES },
  {id:'external-packet',source:source('external-packet-companion'),kind:'FUNCTIONS',compile:compileExternalPacketCurrentInstallationSql,catalogQuery:externalPacketCatalogueQuery(),inspect:async(rows,context)=>externalPacketCompanionViolations(rows,await scopeCompleteCompanionSourceContext(context?.completeSource,COMPLETE_EXTERNAL_PACKET_SCOPE)),requiredTables:['ue_external_packet_requests','ue_external_packet_events'],policyTables:COMPLETE_EXTERNAL_PACKET_SCOPE},
  {id:'catalog-installed-profile',source:CATALOG_INSTALLED_PROFILE_SOURCE_PATH,kind:'FUNCTIONS',compile:compileCatalogInstalledProfileSql,catalogQuery:CATALOG_INSTALLED_PROFILE_CATALOG_QUERY,inspect:catalogInstalledProfileViolations},
  {id:'canonical-audit-hash-head',source:source('canonical-audit-head-authority'),kind:'FUNCTIONS',compile:compileCanonicalAuditFamilySql,catalogQuery:CANONICAL_AUDIT_FAMILY_CATALOG_QUERY,inspect:canonicalAuditFamilyViolations,requiredTables:['audit_logs'],policyTables:['public.audit_logs']},
]
export function registeredSecurityCompanions(tables?: readonly { name: string }[]): readonly SecurityCompanion[] {
  return SECURITY_COMPANIONS.filter(companion => !tables || companion.requiredTables?.every(name => tables.some(table => table.name===name)) !== false)
}
