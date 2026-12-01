/** Exact-purpose external handoff rows. Runtime has no raw table access; source-owned RPCs enforce live standing and consent. */
import {check,foreignKey,index,jsonb,pgTable,text,timestamp,uniqueIndex,uuid} from 'drizzle-orm/pg-core'
import {sql} from 'drizzle-orm'
import {organizations} from '../schema-organizations'
import {grievances} from './domains/claims/grievances'
import {grievanceHandoffPackets,grievanceRepresentationRecords} from './representation-workflows-schema'
export const externalPacketRequests=pgTable('ue_external_packet_requests',{
  id:uuid('id').primaryKey(),organizationId:uuid('organization_id').notNull(),
  grievanceId:uuid('grievance_id').notNull(),packetId:uuid('packet_id').notNull(),attestationRecordId:uuid('attestation_record_id').notNull(),
  representativeOrganizationId:uuid('representative_organization_id').notNull(),representativeUserId:text('representative_user_id').notNull(),
  representedMemberUserId:text('represented_member_user_id').notNull(),issuerUserId:text('issuer_user_id').notNull(),operationId:uuid('operation_id').notNull(),
  binding:jsonb('binding').notNull(),bindingSha256:text('binding_sha256').notNull(),createdAt:timestamp('created_at',{withTimezone:true}).notNull(),
  expiresAt:timestamp('expires_at',{withTimezone:true}).notNull(),
},t=>[
  foreignKey({name:'ue_external_packet_requests_organization_id_fkey',columns:[t.organizationId],foreignColumns:[organizations.id]}),
  foreignKey({name:'ue_external_packet_requests_representative_organization_id_fkey',columns:[t.representativeOrganizationId],foreignColumns:[organizations.id]}),
  uniqueIndex('ue_external_packet_request_org_id').on(t.organizationId,t.id),
  uniqueIndex('ue_external_packet_request_operation').on(t.organizationId,t.issuerUserId,t.operationId),
  index('ue_external_packet_request_recipient').on(t.representativeOrganizationId,t.representativeUserId,t.createdAt),
  index('ue_external_packet_request_case').on(t.organizationId,t.grievanceId,t.createdAt),
  foreignKey({name:'ue_external_packet_request_case_fk',columns:[t.organizationId,t.grievanceId],foreignColumns:[grievances.organizationId,grievances.id]}),
  foreignKey({name:'ue_external_packet_request_source_fk',columns:[t.organizationId,t.packetId],foreignColumns:[grievanceHandoffPackets.organizationId,grievanceHandoffPackets.id]}),
  foreignKey({name:'ue_external_packet_request_attestation_fk',columns:[t.organizationId,t.attestationRecordId],foreignColumns:[grievanceRepresentationRecords.organizationId,grievanceRepresentationRecords.id]}),
  check('ue_external_packet_request_distinct_org',sql`organization_id<>representative_organization_id`),
  check('ue_external_packet_request_principals',sql`length(btrim(representative_user_id))>=1 AND length(btrim(representative_user_id))<=255 AND length(btrim(represented_member_user_id))>=1 AND length(btrim(represented_member_user_id))<=255 AND length(btrim(issuer_user_id))>=1 AND length(btrim(issuer_user_id))<=255 AND representative_user_id<>represented_member_user_id AND representative_user_id<>issuer_user_id AND issuer_user_id<>represented_member_user_id AND representative_user_id=btrim(representative_user_id) AND represented_member_user_id=btrim(represented_member_user_id) AND issuer_user_id=btrim(issuer_user_id)`),
  check('ue_external_packet_request_term',sql`isfinite(created_at) AND isfinite(expires_at) AND expires_at>created_at`),
  check('ue_external_packet_request_digest',sql`binding_sha256 ~ '^[a-f0-9]{64}$'`),
  check('ue_external_packet_request_binding',sql`coalesce((jsonb_typeof(binding)='object' AND octet_length(binding::text)<=65536 AND binding->>'version'='ue-external-packet-binding/1' AND binding->>'purpose'='national_lro_handoff' AND binding->>'requestId'=id::text AND binding->>'organizationId'=organization_id::text AND binding->>'caseKind'='grievance' AND binding->>'caseId'=grievance_id::text AND binding->>'packetId'=packet_id::text AND binding->>'attestationRecordId'=attestation_record_id::text AND binding->>'representativeOrganizationId'=representative_organization_id::text AND binding->>'representativeUserId'=representative_user_id AND binding->>'representedMemberUserId'=represented_member_user_id AND binding->>'issuerUserId'=issuer_user_id),false)`),
])
export const externalPacketEvents=pgTable('ue_external_packet_events',{
  id:uuid('id').primaryKey(),organizationId:uuid('organization_id').notNull(),requestId:uuid('request_id').notNull(),
  eventKind:text('event_kind').notNull(),operationId:uuid('operation_id').notNull(),recordedBy:text('recorded_by').notNull(),
  recordedAt:timestamp('recorded_at',{withTimezone:true}).notNull(),payload:jsonb('payload').notNull(),
},t=>[
  foreignKey({name:'ue_external_packet_events_organization_id_fkey',columns:[t.organizationId],foreignColumns:[organizations.id]}),
  foreignKey({name:'ue_external_packet_event_request_fk',columns:[t.organizationId,t.requestId],foreignColumns:[externalPacketRequests.organizationId,externalPacketRequests.id]}),
  uniqueIndex('ue_external_packet_event_operation').on(t.organizationId,t.recordedBy,t.operationId),
  uniqueIndex('ue_external_packet_event_once').on(t.organizationId,t.requestId,t.eventKind).where(sql`event_kind=ANY(ARRAY['member_consented'::text,'grant_issued'::text,'member_withdrew'::text,'grant_revoked'::text,'recipient_acknowledged'::text])`),
  index('ue_external_packet_event_request').on(t.organizationId,t.requestId,t.recordedAt),
  check('ue_external_packet_event_kind',sql`event_kind IN('member_consented','grant_issued','member_withdrew','grant_revoked','approval_cast','archive_released','recipient_acknowledged')`),
  check('ue_external_packet_event_actor',sql`length(btrim(recorded_by))>=1 AND length(btrim(recorded_by))<=255 AND isfinite(recorded_at)`),
  check('ue_external_packet_event_payload',sql`jsonb_typeof(payload)='object' AND octet_length(payload::text)<=16384`),
])
