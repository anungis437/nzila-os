import { organizationMembers } from '@/db/schema';
import { withRLSContext, withSystemContext, type RLSTx } from '@/lib/db/with-rls-context';
import { persistAtomicAudit } from '@/lib/audit/atomic-audit';
import { eq, and, sql } from 'drizzle-orm';
import { logger } from '@/lib/logger';
import { authDb, withAuthContext } from '@nzila/platform-auth/auth-execution';

/** The canonical organization binding refuses a caller who is not a live member of the organization it is asked to bind. */
const isMembershipRequired = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'MEMBERSHIP_REQUIRED';

/** Callers retain their administrator guard; bind every auth write to the real actor. */
async function withMemberAuthMutation<T>(
  input: { authUserId: string; organizationId: string },
  operation: 'revoke-sessions' | 'membership-state',
  callback: () => Promise<T>,
): Promise<T> {
  const { auth } = await import('@nzila/platform-auth/entra/server');
  const actor = await auth();
  if (!actor.userId) throw new Error('Authenticated member administrator required');
  return withAuthContext({
    phase: 'system', operation, actorUserId: actor.userId,
    targetUserId: input.authUserId, organizationId: input.organizationId.toLowerCase(),
    reason: 'Administrator member access enforcement',
  }, callback);
}

export interface RevokeMemberAccessInput {
  /** organizationMembers.id — the membership row's own identity. */
  membershipId: string;
  /**
   * organizationMembers.userId — the REAL authenticated user principal.
   * Never pass membershipId here: sessions/case-access/auth-membership are
   * all keyed by this value, not the membership row id.
   */
  authUserId: string;
  organizationId: string;
  newLocalStatus: 'inactive' | 'deleted';
  /** The authenticated administrator performing the offboarding; recorded in the durable audit. */
  actorUserId: string;
}

export interface RevokeMemberAccessResult {
  success: boolean;
  sessionsRevoked: boolean;
  authMembershipDisabled: boolean;
  /** How many kernel case relationships were live when the membership was disabled; `null` when they could not be counted (see the step in revokeMemberAccess). */
  caseAccessRevokedCount: number | null;
  localStatusUpdated: boolean;
  /** False when the attempt could not be recorded before the revocation ran (the revocation still ran: denial is the safe direction). */
  intentRecorded: boolean;
  errors: string[];
}

export interface ReactivateMemberAccessInput {
  /** organizationMembers.id — the membership row's own identity. */
  membershipId: string;
  /** organizationMembers.userId — the REAL authenticated user principal. */
  authUserId: string;
  organizationId: string;
  /** The authenticated administrator performing the reactivation; recorded in the durable audit. */
  actorUserId: string;
}

export interface ReactivateMemberAccessResult {
  success: boolean;
  authMembershipReenabled: boolean;
  localStatusUpdated: boolean;
  errors: string[];
  /**
   * Live kernel instruments the member still holds from before (mandates, delegations held or issued, explicit case
   * assignments). Reinstatement never revives them: while any remain, reactivation is refused until each is revoked or
   * re-confirmed through governance. `null` when they could not be counted (refused as well).
   */
  dormantAuthority?: number | null;
}

/**
 * Counts the authority a membership end left dormant: the kernel denies it while the membership is inactive, so
 * reactivating the membership would silently put it back in force. Read in the organization's own tenant transaction.
 */
export async function dormantAuthorityCount(organizationId: string, authUserId: string): Promise<number> {
  return withRLSContext({ organizationId }, async (tx) => {
    const rows = await tx.execute(sql`
      SELECT ((SELECT count(*) FROM ue_authority_mandates
                WHERE organization_id = ${organizationId}::uuid AND principal_user_id = ${authUserId}
                  AND revoked_at IS NULL AND status IN ('active', 'suspended') AND expires_at > now())
            + (SELECT count(*) FROM ue_authority_delegations
                WHERE organization_id = ${organizationId}::uuid AND (delegate_user_id = ${authUserId} OR delegator_user_id = ${authUserId})
                  AND revoked_at IS NULL AND expires_at > now())
            + (SELECT count(*) FROM ue_authority_resource_relationships
                WHERE organization_id = ${organizationId}::uuid AND principal_user_id = ${authUserId}
                  AND origin = 'explicit' AND relation IN ('owner', 'assignee', 'collaborator')
                  AND status = 'active' AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())))::int AS n`);
    const list = (Array.isArray(rows) ? rows : (rows as { rows?: { n: number }[] }).rows ?? []) as { n: number }[];
    if (list.length !== 1 || !Number.isInteger(Number(list[0].n))) throw new Error('dormant authority count unreadable');
    return Number(list[0].n);
  });
}

/**
 * PR #752 round 12: the ONE idempotent security-enforcement primitive for
 * offboarding a member — replaces the previous "fire an event and hope a
 * listener is registered" model
 * (lib/events/pilot-event-listeners.ts's 'member.status_changed' handler),
 * which (a) received the wrong identifier (membershipId instead of
 * authUserId — sessions/case-access are keyed by the real auth user, not
 * the membership row's own UUID), (b) swallowed every revocation error,
 * and (c) depended on a side-effect import registering the listener in an
 * unrelated route bundle (app/api/cases/intake/route.ts).
 *
 * FAILS CLOSED: every step is attempted and its own failure recorded
 * independently (one failing step does not short-circuit the others —
 * maximizes access-denial coverage), but `success` is only true if EVERY
 * step succeeded. Callers MUST return non-2xx and must NOT claim
 * successful offboarding when `success` is false. Every step is safe to
 * retry (idempotent): re-revoking an already-revoked session/assignment,
 * or re-disabling an already-disabled auth membership, is a no-op, not an
 * error.
 *
 * Canonical auth deployments use the dedicated auth-system gateway rather than
 * either business database client. Each auth mutation binds the authenticated
 * administrator, target user, organization, operation and reason. The session
 * helper uses its native auth executor; no raw business-client override is used.
 */
export async function revokeMemberAccess(input: RevokeMemberAccessInput): Promise<RevokeMemberAccessResult> {
  const errors: string[] = [];
  let sessionsRevoked = false;
  let authMembershipDisabled = false;
  let caseAccessRevokedCount: number | null = null;
  let localStatusUpdated = false;

  // Revocation spans three stores (sessions, platform-auth membership, the local row) that cannot share one transaction, so the
  // attempt is made durable first: a process that stops part-way leaves an attempt with no outcome, which is visible and safe to
  // repeat. Unlike a grant, a revocation that cannot be recorded is still carried out, because denying access is the safe direction;
  // the final record then says the attempt was not recorded.
  let intentRecorded = true;
  try {
    await withSystemContext((tx) => persistAtomicAudit(tx as RLSTx, {
      organizationId: input.organizationId,
      userId: input.actorUserId,
      action: input.newLocalStatus === 'deleted' ? 'member.access.delete_attempt' : 'member.access.deactivate_attempt',
      resourceType: 'organization_members',
      resourceId: input.membershipId,
      details: { targetUserId: input.authUserId },
    }));
  } catch (err) {
    intentRecorded = false;
    logger.error('member_revocation_attempt_not_recorded', { membershipId: input.membershipId, error: err });
  }

  // 1. Revoke all active sessions for the REAL auth user id, via the
  // SYSTEM auth DB credential (cross-user operation).
  try {
    const { revokeAllUserSessions } = await import('@nzila/platform-auth/password');
    await withMemberAuthMutation(input, 'revoke-sessions', () => revokeAllUserSessions(input.authUserId));
    sessionsRevoked = true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    errors.push(`session_revocation_failed: ${message}`);
    logger.error('session_revocation_failed', { authUserId: input.authUserId, error: err });
  }

  // 2. Disable the durable platform-auth organization membership — the
  // canonical role resolver checks authOrganizationUsers BEFORE falling
  // back to organizationMembers, so leaving it active would let the user
  // re-establish authorized access even after sessions are revoked. Runs
  // via the SYSTEM auth DB credential (cross-user operation).
  try {
    const { authOrganizationUsers } = await import('@nzila/db/schema');
    await withMemberAuthMutation(input, 'membership-state', () => authDb
      .update(authOrganizationUsers)
      .set({ isActive: false, updatedAt: new Date() })
      .where(
        and(
          eq(authOrganizationUsers.userId, input.authUserId),
          eq(authOrganizationUsers.organizationId, input.organizationId),
        ),
      ));
    authMembershipDisabled = true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    errors.push(`auth_membership_disable_failed: ${message}`);
    logger.error('auth_membership_disable_failed', {
      authUserId: input.authUserId,
      organizationId: input.organizationId,
      error: err,
    });
  }

  // 3. Case access. Kernel case relationships are only ever effective for an ACTIVE membership: the kernel checks the
  // membership on every decision, so disabling it above ends every relationship at once, without rewriting any
  // governed record. This step only counts the relationships that were live, for the revocation report. The count reads the
  // authority kernel's store, which only the organization's own tenant transaction may read (the system role holds no grant on it),
  // so it runs there. A platform administrator acting on an organization they are not a member of cannot open that transaction
  // (the canonical binding requires live membership): the report then says the count was not measured, as null, never as zero.
  try {
    caseAccessRevokedCount = await withRLSContext({ organizationId: input.organizationId }, async (tx) => {
      const rows = await tx.execute(sql`
        SELECT count(*)::int AS n FROM ue_authority_resource_relationships
         WHERE organization_id = ${input.organizationId}::uuid AND principal_user_id = ${input.authUserId}
           AND resource_type = 'case' AND status = 'active' AND revoked_at IS NULL
           AND (expires_at IS NULL OR expires_at > now())`);
      const list = (Array.isArray(rows) ? rows : (rows as { rows?: { n: number }[] }).rows ?? []) as { n: number }[];
      return Number(list[0]?.n ?? 0);
    });
  } catch (err) {
    if (isMembershipRequired(err)) {
      logger.warn('case_relationship_count_not_measured', {
        authUserId: input.authUserId,
        organizationId: input.organizationId,
        reason: 'The administrator is not a member of the organization, so its tenant transaction cannot be opened.',
      });
    } else {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(`case_access_revocation_failed: ${message}`);
      logger.error('case_access_revocation_failed', {
        authUserId: input.authUserId,
        organizationId: input.organizationId,
        error: err,
      });
    }
  }

  // 4. Persist local membership state — done under SYSTEM_RUNTIME since a
  // platform-admin caller (see app/api/admin/users/[userId]/route.ts) has
  // no ordinary tenant RLS context for an arbitrary target organization.
  try {
    // The local state change and the revocation audit commit together; an outcome that records earlier-step
    // failures is audited as a failure, but the local denial is still applied.
    await withSystemContext(async (tx) => {
      if (input.newLocalStatus === 'deleted') {
        await tx
          .update(organizationMembers)
          .set({ deletedAt: new Date(), updatedAt: new Date() })
          .where(eq(organizationMembers.id, input.membershipId));
      } else {
        await tx
          .update(organizationMembers)
          .set({ status: 'inactive', updatedAt: new Date() })
          .where(eq(organizationMembers.id, input.membershipId));
      }
      await persistAtomicAudit(
        tx as RLSTx,
        {
          organizationId: input.organizationId,
          userId: input.actorUserId,
          action: input.newLocalStatus === 'deleted' ? 'member.access.delete' : 'member.access.deactivate',
          resourceType: 'organization_members',
          resourceId: input.membershipId,
          details: {
            targetUserId: input.authUserId,
            sessionsRevoked,
            authMembershipDisabled,
            liveCaseRelationships: caseAccessRevokedCount,
            attemptRecorded: intentRecorded,
            incompleteSteps: errors.length > 0 ? errors : undefined,
          },
        },
        errors.length > 0 ? 'failure' : 'success',
      );
    });
    localStatusUpdated = true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    errors.push(`local_status_update_failed: ${message}`);
    logger.error('local_status_update_failed', { membershipId: input.membershipId, error: err });
  }

  const success = errors.length === 0;
  if (!success) {
    logger.error('member_access_revocation_incomplete', {
      membershipId: input.membershipId,
      authUserId: input.authUserId,
      organizationId: input.organizationId,
      errors,
    });
  }

  return {
    success,
    sessionsRevoked,
    authMembershipDisabled,
    caseAccessRevokedCount,
    localStatusUpdated,
    intentRecorded,
    errors,
  };
}

/**
 * PR #752 round 13: reactivation counterpart to revokeMemberAccess().
 * Deactivation disables authOrganizationUsers, revokes sessions, and
 * revokes case access; reactivation must symmetrically re-enable the
 * durable auth membership — restoring only organizationMembers.status
 * left the platform-auth membership disabled, so a "successfully
 * reactivated" member could still fail the canonical role resolver.
 *
 * Deliberately does NOT:
 *   - mint or restore a session (the user authenticates normally after
 *     reactivation; no automatic re-login);
 *   - restore previously-revoked grievance case-access assignments
 *     (revoked access stays revoked by default — a case-access grant is a
 *     separate, explicit decision, not an automatic side effect of
 *     reactivating membership).
 *
 * PR #752 round 14: unlike revokeMemberAccess() (where partial success is
 * safe — a step that fails to revoke access only leaves MORE access
 * revoked, never less), reactivation's two writes each independently
 * grant authority: the canonical role resolver checks authOrganizationUsers
 * FIRST, then falls back to organizationMembers — so EITHER write
 * succeeding alone can already authorize the user, regardless of the
 * other. Two independent try/catch blocks (round 13's original shape)
 * could report success:false (502) while one store was already active.
 * Both writes run inside a SINGLE scoped auth-system transaction (one physical
 * connection, spanning both the user_management and public schemas on
 * the same database) with RETURNING-based affected-row assertions — a
 * missing row or any error rolls back BOTH writes, so authority is never
 * partially restored.
 */
export async function reactivateMemberAccess(
  input: ReactivateMemberAccessInput,
): Promise<ReactivateMemberAccessResult> {
  const errors: string[] = [];
  let authMembershipReenabled = false;
  let localStatusUpdated = false;

  const auditEntry = (action: string, details: Record<string, unknown> = {}) => ({
    organizationId: input.organizationId,
    userId: input.actorUserId,
    action,
    resourceType: 'organization_members',
    resourceId: input.membershipId,
    details: { targetUserId: input.authUserId, ...details },
  });

  // Reactivation grants authority in two stores that cannot share the audit transaction. The attempt is therefore
  // made durable first: if it cannot be recorded, nothing is granted.
  try {
    await withSystemContext((tx) => persistAtomicAudit(tx as RLSTx, auditEntry('member.access.reactivate_attempt')));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error('reactivation_attempt_audit_failed', { membershipId: input.membershipId, error: err });
    return { success: false, authMembershipReenabled, localStatusUpdated, errors: [`audit_unavailable: ${message}`] };
  }

  // Reinstatement re-evaluates: authority from before the membership ended is never revived by reactivation.
  let dormantAuthority: number | null = null;
  try {
    dormantAuthority = await dormantAuthorityCount(input.organizationId, input.authUserId);
    if (dormantAuthority > 0) errors.push(`dormant_authority_requires_disposition: ${dormantAuthority}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    errors.push(`dormant_authority_not_measured: ${message}`);
    logger.error('dormant_authority_not_measured', { membershipId: input.membershipId, error: err });
  }
  if (errors.length > 0) {
    try {
      await withSystemContext((tx) => persistAtomicAudit(
        tx as RLSTx,
        auditEntry('member.access.reactivate', { errors, dormantAuthority }),
        'failure',
      ));
    } catch (err) {
      logger.error('reactivation_outcome_audit_failed', { membershipId: input.membershipId, error: err });
    }
    return { success: false, authMembershipReenabled, localStatusUpdated, errors, dormantAuthority };
  }

  try {
    const { authOrganizationUsers } = await import('@nzila/db/schema');

    // The canonical UE membership projection grants only this actor/target/org's
    // status columns to the auth executor, preserving one physical transaction.
    await withMemberAuthMutation(input, 'membership-state', async () => {
      const [authRow] = await authDb
        .update(authOrganizationUsers)
        .set({ isActive: true, updatedAt: new Date() })
        .where(
          and(
            eq(authOrganizationUsers.userId, input.authUserId),
            eq(authOrganizationUsers.organizationId, input.organizationId),
          ),
        )
        .returning({ organizationUserId: authOrganizationUsers.organizationUserId });
      if (!authRow) {
        throw new Error('auth_membership_row_not_found');
      }

      const [localRow] = await authDb
        .update(organizationMembers)
        .set({ status: 'active', updatedAt: new Date() })
        .where(and(
          eq(organizationMembers.id, input.membershipId),
          eq(organizationMembers.userId, input.authUserId),
          eq(organizationMembers.organizationId, input.organizationId),
        ))
        .returning({ id: organizationMembers.id });
      if (!localRow) {
        throw new Error('local_membership_row_not_found');
      }
    });

    authMembershipReenabled = true;
    localStatusUpdated = true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    errors.push(`reactivation_transaction_failed: ${message}`);
    logger.error('reactivation_transaction_failed', {
      membershipId: input.membershipId,
      authUserId: input.authUserId,
      organizationId: input.organizationId,
      error: err,
    });
  }

  // The attempt record already exists, so a failure to record the outcome is logged rather than reversing a grant.
  try {
    await withSystemContext((tx) => persistAtomicAudit(
      tx as RLSTx,
      auditEntry('member.access.reactivate', { errors: errors.length > 0 ? errors : undefined }),
      errors.length > 0 ? 'failure' : 'success',
    ));
  } catch (err) {
    logger.error('reactivation_outcome_audit_failed', { membershipId: input.membershipId, error: err });
  }

  const success = errors.length === 0;
  if (!success) {
    logger.error('member_access_reactivation_incomplete', {
      membershipId: input.membershipId,
      authUserId: input.authUserId,
      organizationId: input.organizationId,
      errors,
    });
  }

  return {
    success,
    authMembershipReenabled,
    localStatusUpdated,
    errors,
    dormantAuthority,
  };
}
