/**
 * Governed identity for imported people (MIG-06; platform 0098).
 *
 * An imported case links a member (the represented grievant) and a representative only through governed identity:
 *   - a directory user id the source gives (grievant_user_id, representative_user_id), confirmed as an active member of the
 *     organization by the verified membership source (lib/authority/store/active-membership-source, the reader-owned
 *     path under canonical V2); or
 *   - a source person id (grievant_external_id, representative_external_id) that an administrator declared in the
 *     crosswalk, which must name exactly one directory user, itself an active member.
 * A representative must also hold a representative capacity (steward, chief steward or officer) in that membership.
 * Names, e-mail addresses and a raw assigned_to are never used to find anyone. A person who does not resolve to exactly
 * one active member is not guessed: the record is quarantined with the reason. A raw assigned_to without a governed
 * representative identity is quarantined too (REPRESENTATIVE_UNGOVERNED). A record that names no member identity at all
 * is imported with no linked member (its grievant name stays display text only).
 */
import { sql } from 'drizzle-orm';
import { db } from '@/db/db';
import type { RLSTx } from '@/lib/db/with-rls-context';
import { persistAtomicAudit } from '@/lib/audit/atomic-audit';
import { activeMembershipSource } from '@/lib/authority/store/active-membership-source';
import { drizzleExecutor } from '@/lib/authority/store/route-adapter';
import type { IngestionGrievanceRecord } from './validation-pipeline';

export type PersonRole = 'member' | 'representative';
export type PersonQuarantineReason = 'PERSON_UNRESOLVED' | 'PERSON_AMBIGUOUS' | 'PERSON_CONFLICT' | 'NOT_A_REPRESENTATIVE' | 'REPRESENTATIVE_UNGOVERNED';

export type PersonResolution =
  | { status: 'resolved'; role: PersonRole; userId: string; method: 'directory' | 'crosswalk' }
  | { status: 'absent'; role: PersonRole }
  | { status: 'quarantined'; role: PersonRole; reason: PersonQuarantineReason };

const REPRESENTATIVE_CAPACITIES = new Set(['steward', 'chief_steward', 'officer']);

async function activeCapacities(organizationId: string, userId: string): Promise<readonly string[] | null> {
  const memberships = await activeMembershipSource(drizzleExecutor(db as unknown as RLSTx), organizationId, [userId]);
  const live = memberships.filter((m) => m.userId === userId && m.organizationId === organizationId && m.status === 'active');
  return live.length === 1 ? live[0].capacities : null;
}

async function crosswalk(organizationId: string, sourceSystem: string, externalId: string): Promise<string[]> {
  const rows = (await db.execute(sql`
    SELECT DISTINCT user_id FROM ue_ingestion_person_crosswalk
    WHERE organization_id = ${organizationId}::uuid AND source_system = ${sourceSystem} AND external_person_id = ${externalId}
  `)) as unknown as Array<{ user_id: string }>;
  return rows.map((row) => row.user_id);
}

async function resolveOne(
  organizationId: string,
  sourceSystem: string,
  role: PersonRole,
  userId: string | undefined,
  externalId: string | undefined,
): Promise<PersonResolution> {
  const direct = userId?.trim() || undefined;
  const external = externalId?.trim() || undefined;
  if (!direct && !external) return { status: 'absent', role };
  let candidate = direct;
  let method: 'directory' | 'crosswalk' = 'directory';
  if (external) {
    const declared = await crosswalk(organizationId, sourceSystem, external);
    if (declared.length === 0) return { status: 'quarantined', role, reason: 'PERSON_UNRESOLVED' };
    if (declared.length > 1) return { status: 'quarantined', role, reason: 'PERSON_AMBIGUOUS' };
    // The source's own directory id and its declared crosswalk must agree; a disagreement is never settled by choosing one.
    if (direct && declared[0] !== direct) return { status: 'quarantined', role, reason: 'PERSON_CONFLICT' };
    candidate = declared[0];
    method = direct ? 'directory' : 'crosswalk';
  }
  const capacities = await activeCapacities(organizationId, candidate!);
  if (!capacities) return { status: 'quarantined', role, reason: 'PERSON_UNRESOLVED' };
  if (role === 'representative' && !capacities.some((c) => REPRESENTATIVE_CAPACITIES.has(c))) {
    return { status: 'quarantined', role, reason: 'NOT_A_REPRESENTATIVE' };
  }
  return { status: 'resolved', role, userId: candidate!, method };
}

/** Resolves a record's member and representative; never writes. */
export async function resolveRecordPeople(
  organizationId: string,
  sourceSystem: string,
  record: IngestionGrievanceRecord,
): Promise<{ member: PersonResolution; representative: PersonResolution }> {
  const member = await resolveOne(organizationId, sourceSystem, 'member', record.grievant_user_id, record.grievant_external_id);
  let representative = await resolveOne(organizationId, sourceSystem, 'representative', record.representative_user_id, record.representative_external_id);
  if (representative.status === 'absent' && record.assigned_to?.trim()) {
    representative = { status: 'quarantined', role: 'representative', reason: 'REPRESENTATIVE_UNGOVERNED' };
  }
  return { member, representative };
}

/** An administrator's declaration that a source person id is a directory user. Audited in the same transaction. */
export async function declarePersonCrosswalk(input: {
  organizationId: string;
  sourceSystem: string;
  externalPersonId: string;
  userId: string;
  declaredBy: string;
}): Promise<{ declared: boolean }> {
  if (!input.sourceSystem.trim() || !input.externalPersonId.trim() || !input.userId.trim()) throw new Error('PERSON_CROSSWALK_FIELDS_REQUIRED');
  const rows = (await db.execute(sql`
    INSERT INTO ue_ingestion_person_crosswalk (organization_id, source_system, external_person_id, user_id, declared_by)
    VALUES (${input.organizationId}::uuid, ${input.sourceSystem}, ${input.externalPersonId.trim()}, ${input.userId.trim()}, ${input.declaredBy})
    ON CONFLICT (organization_id, source_system, external_person_id, user_id) DO NOTHING
    RETURNING id::text
  `)) as unknown as Array<{ id: string }>;
  if (!rows[0]) return { declared: false };
  await persistAtomicAudit(db, {
    organizationId: input.organizationId, action: 'ingestion.person_crosswalk.declared', resourceType: 'ingestion_person_crosswalk',
    resourceId: rows[0].id, userId: input.declaredBy, details: { sourceSystem: input.sourceSystem },
  });
  return { declared: true };
}
