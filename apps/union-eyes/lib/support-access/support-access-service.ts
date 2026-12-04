/**
 * Support (break-glass) access to one organization (OPS-02).
 *
 * Lifecycle, one row per grant in ue_support_access_grants (platform 0100, FORCE RLS scoped 0073), a two-person rule inside
 * the organization; every write is in the organization's own tenant context:
 *   1. request  — an administrator of the organization asks for read access for a named platform staff member (the
 *                 grantee), with a reason and a duration of 1–240 minutes.
 *   2. decide   — a second administrator, neither the requester nor the grantee, approves or denies it. Approval sets
 *                 expires_at = now() + duration on the database clock.
 *   3. expiry   — a grant is live only while status = 'approved', revoked_at IS NULL and expires_at > now(). Nothing has to
 *                 run for it to end.
 *   4. revoke   — an administrator of the organization may end a live grant early.
 * Every step writes its audit record in the same transaction as the row change; a step whose audit cannot be written does
 * not happen. Rows are never deleted.
 *
 * A grant itself serves no case content. The diagnostic product route requires purpose=operational_diagnostics
 * and invokes the canonical, platform-session-bound purpose reader for a live target grant on every read.
 * Legacy read grants remain unscoped and cannot enter that route.
 */
import { ApiError } from '@/lib/api/errors';
import { requireSupportGrantProgramme } from './support-grant-programme';
import { requireOperationalAdministrator } from '@/lib/operations/control-authority';
import { and, desc, eq, sql } from 'drizzle-orm';
import { withRLSContext, withSystemContext } from '@/lib/db/with-rls-context';
import { persistAtomicAudit } from '@/lib/audit/atomic-audit';
import { ueSupportAccessGrants, type UeSupportAccessGrant } from '@/db/schema/domains/infrastructure/support-access';

export const MAX_SUPPORT_ACCESS_MINUTES = 240;
const RESOURCE_TYPE = 'ue_support_access_grants';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SupportAccessErrorCode = 'invalid_request' | 'not_found' | 'self_approval' | 'not_pending' | 'not_live';

export class SupportAccessError extends Error {
  constructor(readonly code: SupportAccessErrorCode, message: string) {
    super(message);
    this.name = 'SupportAccessError';
  }
}

export interface SupportAccessRequestInput {
  organizationId: string;
  /** The organization administrator making the request. */
  requestedBy: string;
  /** The platform staff member who would hold the grant. */
  granteeUserId: string;
  reason: string;
  durationMinutes: number;
  purpose?: 'operational_diagnostics';
}

export async function requestSupportAccess(input: SupportAccessRequestInput): Promise<UeSupportAccessGrant> {
  const reason = input.reason.trim();
  if (!UUID.test(input.organizationId)) throw new SupportAccessError('invalid_request', 'The organization must be named by its id');
  if (!input.requestedBy || !input.granteeUserId?.trim()) throw new SupportAccessError('invalid_request', 'The requester and the grantee are required');
  if (input.granteeUserId === input.requestedBy) throw new SupportAccessError('self_approval', 'A support access request cannot name its own requester as grantee');
  if (!reason) throw new SupportAccessError('invalid_request', 'A reason is required');
  if (!Number.isInteger(input.durationMinutes) || input.durationMinutes < 1 || input.durationMinutes > MAX_SUPPORT_ACCESS_MINUTES) {
    throw new SupportAccessError('invalid_request', `The duration must be 1 to ${MAX_SUPPORT_ACCESS_MINUTES} minutes`);
  }
  return withRLSContext({ organizationId: input.organizationId, userId: input.requestedBy }, async (tx) => {
    await requireSupportGrantProgramme(tx);
    await requireOperationalAdministrator(tx, {organizationId: input.organizationId,userId: input.requestedBy});
    const [row] = await tx
      .insert(ueSupportAccessGrants)
      .values({ organizationId: input.organizationId, granteeUserId: input.granteeUserId, requestedBy: input.requestedBy, reason, durationMinutes: input.durationMinutes, scope: 'read', purpose: input.purpose ?? 'legacy_unspecified',status:'requested' })
      .returning();
    await persistAtomicAudit(tx, {
      organizationId: input.organizationId,
      userId: input.requestedBy,
      action: 'support_access.requested',
      resourceType: RESOURCE_TYPE,
      resourceId: row.id,
      details: { granteeUserId: input.granteeUserId, scope: 'read', purpose: input.purpose ?? 'legacy_unspecified', durationMinutes: input.durationMinutes },
    });
    return row;
  });
}

export interface SupportAccessDecisionInput {
  organizationId: string;
  grantId: string;
  decidedBy: string;
  decision: 'approve' | 'deny';
  note?: string;
}

/** Approve or deny a pending request, in the organization's own context, exactly once, never by the requester or the grantee. */
export async function decideSupportAccess(input: SupportAccessDecisionInput): Promise<UeSupportAccessGrant> {
  if (!UUID.test(input.grantId)) throw new SupportAccessError('not_found', 'No such support access request');
  if(input.decision!=='approve'&&input.decision!=='deny')throw new SupportAccessError('invalid_request','A support decision must approve or deny');
  return withRLSContext({ organizationId: input.organizationId, userId: input.decidedBy }, async (tx) => {
    await requireSupportGrantProgramme(tx);
    await requireOperationalAdministrator(tx, {organizationId: input.organizationId,userId: input.decidedBy});
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ue.support.grant:${input.grantId}`},0))`);
    const [current] = await tx
      .select()
      .from(ueSupportAccessGrants)
      .where(and(eq(ueSupportAccessGrants.id, input.grantId), eq(ueSupportAccessGrants.organizationId, input.organizationId)))
      .limit(1)
      .for('update');
    if (!current) throw new SupportAccessError('not_found', 'No such support access request');
    if (current.requestedBy === input.decidedBy || current.granteeUserId === input.decidedBy) {
      throw new SupportAccessError('self_approval', 'A support access request must be decided by someone other than its requester and its grantee');
    }
    if (input.decision==='approve' && current.authorityProtocolVersion!==1)throw ApiError.capabilityUnavailable('This retained request has no verified consent provenance. Create a new request; the historical row remains available for review and denial.');
    if (current.status !== 'requested') throw new SupportAccessError('not_pending', 'This request has already been decided');

    const approve = input.decision === 'approve';
    const [row] = await tx
      .update(ueSupportAccessGrants)
      .set({
        status: approve ? 'approved' : 'denied',
        decidedBy: input.decidedBy,
        decidedAt: sql`now()`,
        decisionNote: input.note?.trim() || null,
        expiresAt: approve ? sql`now() + make_interval(mins => ${ueSupportAccessGrants.durationMinutes})` : null,
        updatedAt: sql`now()`,
      })
      .where(and(eq(ueSupportAccessGrants.id, input.grantId), eq(ueSupportAccessGrants.organizationId, input.organizationId), eq(ueSupportAccessGrants.status, 'requested')))
      .returning();
    if (!row) throw new SupportAccessError('not_pending', 'This request has already been decided');
    await persistAtomicAudit(tx, {
      organizationId: input.organizationId,
      userId: input.decidedBy,
      action: approve ? 'support_access.approved' : 'support_access.denied',
      resourceType: RESOURCE_TYPE,
      resourceId: row.id,
      details: { granteeUserId: row.granteeUserId, requestedBy: row.requestedBy, durationMinutes: row.durationMinutes, expiresAt: row.expiresAt?.toISOString() ?? null },
    });
    return row;
  });
}

/** End any approved grant, including retained expired/nonfinite/unverified approvals. No old provenance is rewritten. */
export async function revokeSupportAccess(input: { organizationId: string; grantId: string; revokedBy: string }): Promise<UeSupportAccessGrant> {
  if (!UUID.test(input.grantId)) throw new SupportAccessError('not_found', 'No such support access grant');
  return withRLSContext({ organizationId: input.organizationId, userId: input.revokedBy }, async (tx) => {
    await requireSupportGrantProgramme(tx);
    await requireOperationalAdministrator(tx, {organizationId: input.organizationId,userId: input.revokedBy});
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ue.support.grant:${input.grantId}`},0))`);
    const [row] = await tx
      .update(ueSupportAccessGrants)
      .set({ status: 'revoked', revokedBy: input.revokedBy, revokedAt: sql`now()`, updatedAt: sql`now()` })
      .where(
        and(
          eq(ueSupportAccessGrants.id, input.grantId),
          eq(ueSupportAccessGrants.organizationId, input.organizationId),
          eq(ueSupportAccessGrants.status, 'approved'),
          sql`${ueSupportAccessGrants.revokedAt} IS NULL`,
        ),
      )
      .returning();
    if (!row) {
      const [exists] = await tx
        .select({ id: ueSupportAccessGrants.id })
        .from(ueSupportAccessGrants)
        .where(and(eq(ueSupportAccessGrants.id, input.grantId), eq(ueSupportAccessGrants.organizationId, input.organizationId)))
        .limit(1);
      throw exists
        ? new SupportAccessError('not_live', 'This grant is not approved or was already revoked')
        : new SupportAccessError('not_found', 'No such support access grant');
    }
    await persistAtomicAudit(tx, {
      organizationId: input.organizationId,
      userId: input.revokedBy,
      action: 'support_access.revoked',
      resourceType: RESOURCE_TYPE,
      resourceId: row.id,
      details: { granteeUserId: row.granteeUserId, requestedBy: row.requestedBy },
    });
    return row;
  });
}

/** The organization's support access requests and grants, newest first, read in its own context. */
export async function listSupportAccess(organizationId: string, readerId: string): Promise<UeSupportAccessGrant[]> {
  return withRLSContext({ organizationId, userId: readerId }, async (tx) => {
    await requireSupportGrantProgramme(tx);
    await requireOperationalAdministrator(tx, {organizationId,userId:readerId});
    return tx.select().from(ueSupportAccessGrants).where(eq(ueSupportAccessGrants.organizationId, organizationId)).orderBy(desc(ueSupportAccessGrants.createdAt)).limit(200);
  });
}

/**
 * The grantee's live grant to the organization, or null. Read-only, under the system role, because the grantee is not a member
 * of the organization. Decided on the database clock on every call: an expired or revoked
 * grant is never live, whatever a caller remembers.
 */
export async function liveSupportGrant(organizationId: string, granteeUserId: string) {
  if (!UUID.test(organizationId) || !granteeUserId) return null;
  return withSystemContext(async(tx)=>{
    await requireSupportGrantProgramme(tx);
    const [row]=await tx.select({id:ueSupportAccessGrants.id,organizationId:ueSupportAccessGrants.organizationId,scope:ueSupportAccessGrants.scope,purpose:ueSupportAccessGrants.purpose,expiresAt:ueSupportAccessGrants.expiresAt})
      .from(ueSupportAccessGrants).where(and(
        eq(ueSupportAccessGrants.organizationId,organizationId),eq(ueSupportAccessGrants.granteeUserId,granteeUserId),eq(ueSupportAccessGrants.authorityProtocolVersion,1),
        eq(ueSupportAccessGrants.status,'approved'),sql`${ueSupportAccessGrants.revokedAt} IS NULL`,
        sql`isfinite(${ueSupportAccessGrants.createdAt}) AND isfinite(${ueSupportAccessGrants.decidedAt}) AND isfinite(${ueSupportAccessGrants.expiresAt})`,
        sql`${ueSupportAccessGrants.decidedAt}>=${ueSupportAccessGrants.createdAt} AND ${ueSupportAccessGrants.expiresAt}>${ueSupportAccessGrants.decidedAt}`,
        sql`${ueSupportAccessGrants.expiresAt}<=${ueSupportAccessGrants.decidedAt}+make_interval(mins=>${ueSupportAccessGrants.durationMinutes})`,
        sql`${ueSupportAccessGrants.expiresAt}>clock_timestamp()`,
      )).orderBy(desc(ueSupportAccessGrants.expiresAt)).limit(1);
    return row??null;
  });
}
