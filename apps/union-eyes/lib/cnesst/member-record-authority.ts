/**
 * Authority over a CNESST record about a represented member: a filing (cnesst_filings), a preventive withdrawal (preventive_withdrawals)
 * or a right-of-refusal event (right_of_refusal_events).
 *
 * These records carry the member's injury narrative, compensation, physician, medical certificate, income replacement and reprisal
 * complaint. A steward role in the organization is the floor, not the authority (#1116): none of the three tables links to a grievance,
 * so there is no case the case authority kernel could decide on, and the authority is the relationship the row itself records, as the
 * kernel's is for a case: the person who recorded it (created_by) and, on a filing, the union representative it names (union_rep_id).
 * An administrative or platform title confers nothing; no cross-organization grant or break-glass exists. A row that names no holder
 * (written before created_by existed) is read and changed by nobody through the routes.
 *
 * The member a record concerns is named by their user id (the filing collection already compares member_id with the session user id).
 * It must be a live member of the caller's organization: an active, undeleted organization_members row.
 *
 * DEF-0B4-OHS-FILINGS-NO-CASE-AUTHORITY, DEF-0B5-OHS-WITHDRAWAL-REFUSAL-NO-CASE-AUTHORITY.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '@/db/db';
import { organizationMembers } from '@/db/schema';
import { ApiError } from '@/lib/api/errors';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The holders a row names: its author and, where the table has one, the representative it records. */
function holdersOf(row: Record<string, unknown>): string[] {
  return [row.createdBy, row.unionRepId].filter((value): value is string => typeof value === 'string' && value.length > 0);
}

/** True when the caller holds the record: they recorded it, or it names them as the member's union representative. */
export function holdsMemberRecord(row: Record<string, unknown>, userId: string | null | undefined): boolean {
  if (!userId) return false;
  return holdersOf(row).includes(userId);
}

/**
 * The generic route's per-row read hook. The holder reads the record; so does the member it concerns (a steward who is themselves the
 * subject sees their own record), and nobody else.
 */
export async function memberRecordReadable(
  row: Record<string, unknown>,
  caller: { userId: string; organizationId: string | null | undefined },
): Promise<boolean> {
  if (!caller.organizationId || row.organizationId !== caller.organizationId) return false;
  return holdsMemberRecord(row, caller.userId) || (typeof row.memberId === 'string' && row.memberId === caller.userId);
}

/**
 * The generic item route's locked write check: only the holder changes the record. A caller who does not hold it is answered as for a
 * record that does not exist, as the read is.
 */
export async function memberRecordWritable(
  existing: Record<string, unknown>,
  ctx: { userId?: string | null; organizationId?: string | null },
): Promise<{ ok: true }> {
  if (!ctx.organizationId || existing.organizationId !== ctx.organizationId || !holdsMemberRecord(existing, ctx.userId)) {
    throw ApiError.notFound('Record not found');
  }
  return { ok: true };
}

/**
 * The member a new record concerns must be a live member of the caller's organization. Returns the roster name, which the record
 * stores instead of a name taken from the body. A malformed id is a 400; an id that is not a live member here is a 404, so a body
 * cannot attach a record to another organization's member or to an invented one.
 */
export async function assertLiveMemberOfOrganization(memberId: unknown, organizationId: string | null | undefined): Promise<{ name: string }> {
  if (!organizationId) throw ApiError.forbidden('Organization context required');
  if (typeof memberId !== 'string' || !UUID.test(memberId)) throw ApiError.badRequest('memberId must be a valid member id');
  const [member] = await db
    .select({ name: organizationMembers.name })
    .from(organizationMembers)
    .where(and(
      eq(organizationMembers.organizationId, organizationId),
      eq(organizationMembers.userId, memberId),
      eq(organizationMembers.status, 'active'),
      isNull(organizationMembers.deletedAt),
    ))
    .limit(1);
  if (!member) throw ApiError.notFound('memberId');
  return { name: member.name };
}

/**
 * beforeCreate for a filing: a filing may concern no single member (a dangerous-conditions complaint), so member_id stays optional, but a
 * member it names is checked.
 */
export async function beforeFilingCreate(
  values: Record<string, unknown>,
  ctx: { organizationId?: string | null },
): Promise<Record<string, unknown>> {
  if (values.memberId !== undefined && values.memberId !== null) await assertLiveMemberOfOrganization(values.memberId, ctx.organizationId);
  return values;
}

/** beforeCreate for a withdrawal or a refusal: the named member is checked and the record carries their roster name. */
export async function beforeMemberRecordCreate(
  values: Record<string, unknown>,
  ctx: { organizationId?: string | null },
): Promise<Record<string, unknown>> {
  const { name } = await assertLiveMemberOfOrganization(values.memberId, ctx.organizationId);
  return { ...values, memberName: name };
}
