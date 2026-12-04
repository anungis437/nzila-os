/**
 * Union Eyes Deadline Engine — recipient resolver
 *
 * Resolves source-bound snapshots from a represented identity and one live canonical case owner.
 * Directory contacts are checked through narrow auth lookups before admission. The durable capability
 * rechecks current membership, contact and case/source standing at every actual dispatch.
 */
import {readFormalPersonIdentity} from '@/lib/authority/store/formal-person-source';
import {activeMembershipSource} from '@/lib/authority/store/active-membership-source';
import {drizzleExecutor} from '@/lib/authority/store/route-adapter';
import {getActiveSystemDb} from '@/db/system-context-storage';
import {discoverDeadlineReminderRecipients} from './recipient-authority';
import type {RLSTx} from '@/lib/db/with-rls-context';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { ACTIVE_RECUSAL_SQL } from '@/lib/authority/common';
import { db } from '@/db';
import { organizationMembers } from '@/db/schema-organizations';
import { authUsers } from '@nzila/db/schema';
import { authDb, withAuthContext } from '@nzila/platform-auth/auth-execution';
import { productionGrievanceCondition } from '@/lib/pilot/demo-provenance';
import type { RecipientSnapshot } from './types';

export interface ResolveRecipientsInput {
  sourceTable: 'grievance_deadlines' | 'claim_deadlines';
  sourceDeadlineId: string;
  grievanceId?: string | null;
  organizationId?: string;
  correlationId: string;
}

export interface ResolveRecipientsResult {
  organizationId: string;
  recipients: RecipientSnapshot[];
  skipped: Array<{ role: string; reason: string }>;
}

/**
 * Resolve the recipient snapshot for a grievance deadline reminder.
 * Throws if the caller's assumptions cannot be satisfied (unknown deadline,
 * missing grievance, etc.). Returns a stable snapshot the scheduler can
 * persist alongside the reminder row.
 */
export async function resolveGrievanceDeadlineRecipients(input: ResolveRecipientsInput, executor: Pick<typeof db, 'select' | 'execute'> = db): Promise<ResolveRecipientsResult> {
  if(getActiveSystemDb()){
    if(!input.organizationId)throw new Error('Machine deadline discovery requires an explicit source tenant');
    return discoverDeadlineReminderRecipients(executor as RLSTx,{organizationId:input.organizationId,sourceTable:input.sourceTable,sourceDeadlineId:input.sourceDeadlineId});
  }
  return resolveRuntimeDeadlineRecipients(input, executor);
}

function normaliseLocale(raw: string | null | undefined): string {
  if (!raw) return 'en';
  const trimmed = raw.trim();
  if (!trimmed) return 'en';
  // Reduce full BCP-47 tags (en-CA, fr-CA) to the primary language for the
  // reminder template. The template layer decides whether to honour the
  // regional variant.
  return trimmed.slice(0, 2).toLowerCase();
}

/** Primary case receipts use the same existing business directory -> narrowly selected canonical auth lookup.
 * Officer delivery requires one actual live kernel owner, never the claims.assigned_to roster projection. */
async function resolveRuntimeDeadlineRecipients(input: ResolveRecipientsInput, executor: Pick<typeof db, 'select' | 'execute'>): Promise<ResolveRecipientsResult> {
  if (!input.grievanceId || (input.sourceTable === 'claim_deadlines' && !input.organizationId)) throw new Error('Deadline requires its real parent and explicit primary tenant');
  const result = input.sourceTable === 'claim_deadlines'
    ? await executor.execute(sql`SELECT c.claim_id::text,c.organization_id::text,c.member_id FROM claims c
      JOIN claim_deadlines d ON d.claim_id=c.claim_id AND d.organization_id=c.organization_id
      WHERE c.claim_id=${input.grievanceId}::uuid AND c.organization_id=${input.organizationId}::uuid AND d.id=${input.sourceDeadlineId}::uuid AND d.confirmation_status IN('SYSTEM_CALCULATED','HUMAN_CONFIRMED','OVERRIDDEN')`)
    : await executor.execute(sql`SELECT grievances.id::text AS claim_id,grievances.organization_id::text,grievances.represented_member_user_id AS member_id
      FROM grievances JOIN grievance_deadlines d ON d.grievance_id=grievances.id
      WHERE grievances.id=${input.grievanceId}::uuid AND d.id=${input.sourceDeadlineId}::uuid AND ${productionGrievanceCondition()}
        ${input.organizationId ? sql`AND grievances.organization_id=${input.organizationId}::uuid` : sql``}`);
  const [claim] = result as unknown as Array<{ claim_id: string; organization_id: string; member_id: string | null }>;
  if (!claim) throw new Error('Deadline does not belong to the requested source, tenant and public case identity');
  // The exact typed source is already bound above. A business-person UUID is not a principal;
  // use the same current reviewed identity projection as case authorization.
  if(input.sourceTable==='grievance_deadlines'){
    const identity=await readFormalPersonIdentity(drizzleExecutor(executor as RLSTx),claim.organization_id,claim.claim_id);
    claim.member_id=identity.consistent?identity.principalUserId:null;
  }
  const ownerResult = await executor.execute(sql`SELECT DISTINCT principal_user_id::text FROM ue_authority_resource_relationships r
    WHERE organization_id=${claim.organization_id}::uuid AND resource_type='case' AND resource_id=${claim.claim_id}::uuid
      AND relation IN('owner','assignee') AND status='active' AND revoked_at IS NULL AND isfinite(effective_at) AND effective_at<=now() AND (expires_at IS NULL OR (isfinite(expires_at) AND expires_at>now()))
      AND NOT EXISTS(SELECT 1 FROM ue_authority_recusals z WHERE z.organization_id=r.organization_id AND z.principal_user_id=r.principal_user_id
        AND z.resource_type='case' AND z.resource_id=r.resource_id AND ${sql.raw(ACTIVE_RECUSAL_SQL)})`);
  const owners = ownerResult as unknown as Array<{ principal_user_id: string }>;
  const requested = [{ id: claim.member_id, role: 'grievor' as const }, ...(owners.length === 1 ? [{ id: owners[0].principal_user_id, role: 'assigned_officer' as const }] : [])];
  const recipients: RecipientSnapshot[] = []; const skipped: ResolveRecipientsResult['skipped'] = [];
  const standing=await activeMembershipSource(drizzleExecutor(executor as RLSTx),claim.organization_id,requested.flatMap(candidate=>candidate.id?[candidate.id]:[]));
  for (const candidate of requested) {
    if (!candidate.id) { skipped.push({ role: candidate.role, reason: 'No current recipient identity recorded' }); continue; }
    const memberships=standing.filter(member=>member.userId===candidate.id&&member.organizationId===claim.organization_id);
    if(memberships.length!==1||memberships[0].status!=='active'||(candidate.role==='assigned_officer'&&!memberships[0].capacities.some(capacity=>['steward','chief_steward','officer','executive'].includes(capacity)))){skipped.push({role:candidate.role,reason:'Current canonical membership or handler capacity is not active'});continue;}
    const [member] = await executor.select({ email: organizationMembers.email }).from(organizationMembers).where(and(eq(organizationMembers.organizationId, claim.organization_id), eq(organizationMembers.userId, candidate.id), eq(organizationMembers.status, 'active'), isNull(organizationMembers.deletedAt))).limit(1);
    const email = member?.email?.trim().toLowerCase();
    const profile = email ? await withAuthContext({ phase: 'lookup', selector: { kind: 'email', email } }, async () => {
      const [found] = await authDb.select({ userId: authUsers.userId, email: authUsers.email, locale: authUsers.locale }).from(authUsers)
        .where(and(eq(authUsers.userId, candidate.id!), eq(authUsers.isActive, true), eq(authUsers.lifecycleState, 'active'), isNull(authUsers.accountLockedUntil), isNotNull(authUsers.email))).limit(1); return found;
    }) : null;
    if (profile?.email) recipients.push({ userId: profile.userId, role: candidate.role, email: profile.email.trim().toLowerCase(), locale: normaliseLocale(profile.locale) });
    else skipped.push({ role: candidate.role, reason: 'Current active recipient contact could not be verified' });
  }
  if (owners.length !== 1) skipped.push({ role: 'assigned_officer', reason: 'No single live canonical case owner' });
  const seen = new Set<string>();
  return { organizationId: claim.organization_id, skipped, recipients: recipients.filter(r => { if (seen.has(r.email)) return false; seen.add(r.email); return true; }) };
}
