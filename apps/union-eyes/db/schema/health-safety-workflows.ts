/** New source-reviewed committee filters and operational receipt follow-through.
 * Neither store grants access to health information. No historical report is backfilled. */
import {sql} from 'drizzle-orm'
import {check,foreignKey,index,integer,pgTable,text,timestamp,uniqueIndex,uuid} from 'drizzle-orm/pg-core'
import {organizations} from '../schema-organizations'
import {claims} from './claims-schema'
import {grievances} from './domains/claims/grievances'
import {jointHsCommittees} from './domains/health-safety/cnesst-schema'
import {workplaceIncidents} from './domains/health-safety/health-safety-schema'

export const healthSafetyCommitteeCaseContexts=pgTable('ue_hs_committee_case_contexts',{
 id:uuid('id').primaryKey().defaultRandom(),
 organizationId:uuid('organization_id').notNull(),committeeId:uuid('committee_id').notNull(),
 claimId:uuid('claim_id'),grievanceId:uuid('grievance_id'),
 sourceInstrument:text('source_instrument').notNull(),status:text('status').notNull().default('proposed'),
 proposedBy:text('proposed_by').notNull(),proposedAt:timestamp('proposed_at',{withTimezone:true}).notNull().default(sql`clock_timestamp()`),
 reviewedBy:text('reviewed_by'),reviewedAt:timestamp('reviewed_at',{withTimezone:true}),
 revokedBy:text('revoked_by'),revokedAt:timestamp('revoked_at',{withTimezone:true}),
 version:integer('version').notNull().default(1),updatedAt:timestamp('updated_at',{withTimezone:true}).notNull().default(sql`clock_timestamp()`),
},table=>({
 organization:foreignKey({name:'ue_hs_context_organization_fk',columns:[table.organizationId],foreignColumns:[organizations.id]}),
 committee:foreignKey({name:'ue_hs_context_committee_fk',columns:[table.committeeId],foreignColumns:[jointHsCommittees.id]}),
 claim:foreignKey({name:'ue_hs_context_claim_fk',columns:[table.claimId],foreignColumns:[claims.claimId]}),
 grievance:foreignKey({name:'ue_hs_context_grievance_fk',columns:[table.grievanceId],foreignColumns:[grievances.id]}),
 exactlyOneCase:check('ue_hs_context_one_case',sql`num_nonnulls(${table.claimId},${table.grievanceId})=1`),
 source:check('ue_hs_context_source',sql`length(btrim(${table.sourceInstrument})) BETWEEN 1 AND 2000 AND ${table.sourceInstrument}=btrim(${table.sourceInstrument}) AND ${table.sourceInstrument}<>'PENDING_INSTITUTIONAL_SOURCE' AND ${table.sourceInstrument}!~ '[[:cntrl:]]'`),
 state:check('ue_hs_context_state',sql`${table.status} IN ('proposed','reviewed','revoked') AND ${table.version}>0`),
 clocks:check('ue_hs_context_clocks',sql`isfinite(${table.proposedAt}) AND isfinite(${table.updatedAt}) AND (${table.reviewedAt} IS NULL OR isfinite(${table.reviewedAt})) AND (${table.revokedAt} IS NULL OR isfinite(${table.revokedAt}))`),
 provenance:check('ue_hs_context_provenance',sql`(${table.status}<>'proposed' OR (${table.reviewedBy} IS NULL AND ${table.reviewedAt} IS NULL AND ${table.revokedBy} IS NULL AND ${table.revokedAt} IS NULL)) AND (${table.status}<>'reviewed' OR (${table.reviewedBy} IS NOT NULL AND ${table.reviewedAt} IS NOT NULL AND ${table.revokedBy} IS NULL AND ${table.revokedAt} IS NULL)) AND (${table.status}<>'revoked' OR (${table.revokedBy} IS NOT NULL AND ${table.revokedAt} IS NOT NULL)) AND (${table.reviewedBy} IS NULL)=(${table.reviewedAt} IS NULL)`),
 organizationIndex:index('ue_hs_context_organization_idx').on(table.organizationId,table.status),
 liveClaim:uniqueIndex('ue_hs_context_live_claim_uq').on(table.organizationId,table.committeeId,table.claimId).where(sql`${table.claimId} IS NOT NULL AND ${table.status}<>'revoked'`),
 liveGrievance:uniqueIndex('ue_hs_context_live_grievance_uq').on(table.organizationId,table.committeeId,table.grievanceId).where(sql`${table.grievanceId} IS NOT NULL AND ${table.status}<>'revoked'`),
}))

export const healthSafetyIntakeFollowups=pgTable('ue_hs_intake_followups',{
 id:uuid('id').primaryKey().defaultRandom(),organizationId:uuid('organization_id').notNull(),incidentId:uuid('incident_id').notNull(),
 incidentNumber:text('incident_number').notNull(),authorityState:text('authority_state').notNull().default('authority_pending'),
 ownerUserId:text('owner_user_id'),claimedAt:timestamp('claimed_at',{withTimezone:true}),
 acknowledgedBy:text('acknowledged_by'),acknowledgedAt:timestamp('acknowledged_at',{withTimezone:true}),
 protocolVersion:integer('protocol_version').notNull().default(1),version:integer('version').notNull().default(1),
 createdAt:timestamp('created_at',{withTimezone:true}).notNull().default(sql`clock_timestamp()`),updatedAt:timestamp('updated_at',{withTimezone:true}).notNull().default(sql`clock_timestamp()`),
},table=>({
 organization:foreignKey({name:'ue_hs_followup_organization_fk',columns:[table.organizationId],foreignColumns:[organizations.id]}),
 incident:foreignKey({name:'ue_hs_followup_incident_fk',columns:[table.incidentId],foreignColumns:[workplaceIncidents.id]}),
 onePerIncident:uniqueIndex('ue_hs_followup_incident_uq').on(table.incidentId),
 organizationIndex:index('ue_hs_followup_organization_idx').on(table.organizationId,table.createdAt),
 pending:check('ue_hs_followup_pending',sql`${table.authorityState}='authority_pending' AND ${table.protocolVersion}=1 AND ${table.version}>0`),
 receipt:check('ue_hs_followup_receipt',sql`length(btrim(${table.incidentNumber})) BETWEEN 1 AND 50 AND ${table.incidentNumber}=btrim(${table.incidentNumber})`),
 clocks:check('ue_hs_followup_clocks',sql`isfinite(${table.createdAt}) AND isfinite(${table.updatedAt}) AND (${table.claimedAt} IS NULL OR isfinite(${table.claimedAt})) AND (${table.acknowledgedAt} IS NULL OR isfinite(${table.acknowledgedAt}))`),
 ownership:check('ue_hs_followup_ownership',sql`(${table.ownerUserId} IS NULL)=(${table.claimedAt} IS NULL) AND (${table.acknowledgedBy} IS NULL)=(${table.acknowledgedAt} IS NULL) AND (${table.acknowledgedBy} IS NULL OR (${table.ownerUserId} IS NOT NULL AND ${table.acknowledgedBy}=${table.ownerUserId}))`),
}))
