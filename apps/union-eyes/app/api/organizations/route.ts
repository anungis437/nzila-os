import { z } from 'zod';
import { organizationCaseMatterRows } from '@/lib/cases/case-matter-rollup'
import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/api-auth-guard';
import { getOrganizationIdForUser } from '@/lib/organization-utils';
import { requirePlatformStaffAuthority } from '@/lib/platform/platform-staff';
import { organizations } from '@/db/schema';
import { eq, and, sql, inArray, asc, type SQL } from 'drizzle-orm';
import { withRLSContext, withSystemContext } from '@/lib/db/with-rls-context';
import { persistAtomicAudit } from '@/lib/audit/atomic-audit';
import type { RLSTx } from '@/lib/db/with-rls-context';
import { MAX_HIERARCHY_DEPTH } from '@/lib/utils/hierarchy-validation';
import {
  affiliationOrganizationIds,
  canAdministerOrganization,
  canReadOrganization,
  directoryProjection,
  resolveOrganizationAccess,
  UUID_PATTERN,
} from '@/lib/organizations/read-authority';
import { ORGANIZATION_TYPES, isOrganizationType } from '@/types/organization';

export const dynamic = 'force-dynamic';

/** A raw query answers an array on the production driver and { rows } on others; both are rows. */
const rowsOf = <T,>(result: unknown): T[] =>
  Array.isArray(result) ? (result as T[]) : ((result as { rows?: T[] } | null)?.rows ?? Array.from((result ?? []) as Iterable<T>));

/** Active grievance statuses (not closed/settled/withdrawn/denied) */
const _ACTIVE_CLAIM_STATUSES = [
  'draft', 'filed', 'acknowledged', 'investigating',
  'response_due', 'response_received', 'escalated', 'mediation', 'arbitration',
];

/** Most organizations one list call returns. */
const MAX_LISTED_ORGANIZATIONS = 1000;
const STATUS_FILTER_PATTERN = /^[a-z_]{1,32}$/;

// Selected Organizations.status is varchar(20). PostgreSQL counts Unicode
// characters rather than JavaScript UTF-16 units; preserve the supplied value.
const organizationCreateStatusSchema = z.string().refine(
  value => Array.from(value).length <= 20,
  { message: 'status must be at most 20 characters' },
).nullish();

/**
 * GET /api/organizations — the organizations the caller is affiliated with.
 *
 * Being signed in is not enough, and neither is a platform title. The list is the caller's own active memberships and the organizations
 * below one they administer, read as the system role after that is decided here rather than left to the connection's database role.
 * The hierarchy is an affiliation graph, not an access grant: an organization the caller is not a direct member of is listed as its
 * directory entry only. Contact details, member counts, billing contact, subscription tier, settings and provenance are returned only for
 * organizations the caller administers through their own membership; for other memberships the entry is the profile. Grievance counts
 * (include_stats) are likewise for the organization's own administrators and are read under that membership (tenant row-level security).
 */
export async function GET(req: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { searchParams } = req.nextUrl;
  const parentId = searchParams.get('parent');
  const statusFilter = searchParams.get('status');
  const purpose = searchParams.get('purpose');
  const includeStats = searchParams.get('include_stats') === 'true';

  if (parentId && !UUID_PATTERN.test(parentId)) return NextResponse.json({ error: 'Invalid parent organization id' }, { status: 400 });
  if (statusFilter && !STATUS_FILTER_PATTERN.test(statusFilter)) return NextResponse.json({ error: 'Invalid status' }, { status: 400 });
  if (purpose !== null && purpose !== 'parent') return NextResponse.json({ error: 'Invalid purpose' }, { status: 400 });

  // The organizations a caller may see are not the organizations they may choose as a parent. Attaching or changing a parent needs an
  // approved institutional workflow that is not built here, so no caller is offered candidates; an empty picker says that instead of
  // offering rows the server would refuse. A platform title does not open the whole directory.
  if (purpose === 'parent') return NextResponse.json({ data: [], purpose, assignable: false });

  const access = await resolveOrganizationAccess(userId);
  const visible = affiliationOrganizationIds(access);
  if (visible.length === 0) return NextResponse.json({ data: [] });

  const conditions: SQL[] = [inArray(organizations.id, visible)];
  if (parentId) conditions.push(eq(organizations.parentId, parentId));
  if (statusFilter) conditions.push(eq(organizations.status, statusFilter));

  const { rows, childrenByOrg } = await withSystemContext(async (tx) => {
    const rows = await tx.select().from(organizations).where(and(...conditions)).orderBy(asc(organizations.hierarchyLevel), asc(organizations.name)).limit(MAX_LISTED_ORGANIZATIONS);

    // How many organizations sit directly below each listed one: placement in the hierarchy, part of the directory.
    const childrenByOrg: Record<string, number> = {};
    if (includeStats && rows.length > 0) {
      const childCounts = await tx.execute(
        sql`SELECT parent_id::text as parent, count(*)::int as cnt
            FROM organizations
            WHERE parent_id::text IN (${sql.join(rows.map(r => sql`${r.id}`), sql`,`)})
            GROUP BY parent_id`
      );
      for (const row of rowsOf<{ parent: string; cnt: number }>(childCounts)) {
        childrenByOrg[row.parent] = Number(row.cnt);
      }
    }
    return { rows, childrenByOrg };
  });

  // Active grievances, only for the organizations the caller administers directly, each read under the caller's own membership there.
  const claimsByOrg: Record<string, number> = {};
  if (includeStats) {
    const administered = rows.map((r) => r.id).filter((id) => canAdministerOrganization(access, id));
    await Promise.all(administered.map(async (organizationId) => {
      const counted = await withRLSContext({ organizationId }, async (tx) => rowsOf<{ cnt: number }>(await tx.execute(
        sql`SELECT count(*)::int as cnt
            FROM ${organizationCaseMatterRows(organizationId)}
            WHERE phase='active'`
      )));
      claimsByOrg[organizationId] = Number(counted[0]?.cnt ?? 0);
    }));
  }

  // Build parent name lookup from fetched rows
  const nameById = new Map(rows.map(r => [r.id, r.name]));

  // Map camelCase DB fields to snake_case expected by frontend
  const mapped = rows.map(row => {
    const parentName = row.parentId ? nameById.get(row.parentId) ?? null : null;
    const stats = includeStats ? { childCount: childrenByOrg[row.id] ?? 0 } : {};
    if (!canReadOrganization(access, row.id)) return { ...directoryProjection(row), parentName, ...stats };
    const administrative = canAdministerOrganization(access, row.id);
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      display_name: row.displayName,
      short_name: row.shortName,
      organization_type: row.organizationType,
      parent_id: row.parentId,
      parentName,
      hierarchy_path: row.hierarchyPath,
      hierarchy_level: row.hierarchyLevel,
      province_territory: row.provinceTerritory,
      sectors: row.sectors,
      website: row.website,
      clc_affiliated: row.clcAffiliated,
      affiliation_date: row.affiliationDate,
      features_enabled: row.featuresEnabled ?? [],
      status: row.status,
      created_at: row.createdAt,
      updated_at: row.updatedAt,
      ...(administrative ? {
        member_count: row.memberCount,
        memberCount: row.memberCount ?? 0,
        active_member_count: row.activeMemberCount,
        last_member_count_update: row.lastMemberCountUpdate,
        email: row.email,
        phone: row.phone,
        address: row.address,
        charter_number: row.charterNumber,
        subscription_tier: row.subscriptionTier,
        billing_contact_id: row.billingContactId,
        settings: row.settings ?? {},
        created_by: row.createdBy,
        legacy_org_id: row.legacyOrgId,
      } : {}),
      ...stats,
      ...(includeStats && administrative ? { activeClaims: claimsByOrg[row.id] ?? 0 } : {}),
    };
  });

  return NextResponse.json({ data: mapped });
}

/** POST /api/organizations — create organization in DB */
/** POST /api/organizations — create a new organization (system-admin only) */
export async function POST(req: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  // Organization/tenant creation fails closed to platform/system administration.
  // Delegated tenant-admin child-org provisioning is a separate, not-yet-proven
  // permission model and is intentionally not implemented here.
  //
  // AUTHORIZATION HAPPENS HERE, BEFORE any DB access — requireSystemAdmin() is
  // the authorization decision, not withSystemContext() below. withSystemContext
  // is only the execution mechanism (PR #752 round 7 correction): 0108's
  // organizations RLS policy is `id = current_org_id` for SELECT/INSERT/UPDATE/
  // DELETE on union_eyes_runtime, so a NEW organization row (whose id is freshly
  // generated and therefore can never equal the caller's own current_org_id)
  // can never satisfy that INSERT ... WITH CHECK under the ordinary tenant
  // connection — this previously ran the parent lookup and INSERT through
  // withRLSContext() (tenant runtime), which would fail (or, if no org context
  // was set for a system-admin session, throw "Organization context required")
  // for any genuinely new organization.
  try {
    const actingOrganizationId = await getOrganizationIdForUser(userId);
    await requirePlatformStaffAuthority({ userId, organizationId: actingOrganizationId }, 'platform.organization.manage');
  } catch {
    return NextResponse.json({ error: 'Forbidden: system administrator privileges required' }, { status: 403 });
  }

  // Malformed JSON, null and arrays are client errors, never an unhandled 500 or a partial create.
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 });
  }

  const parsedStatus = organizationCreateStatusSchema.safeParse(body.status);
  if (!parsedStatus.success) {
    return NextResponse.json({ error: 'status must be text of at most 20 characters' }, { status: 400 });
  }

  // Known callers post the organization type under three different field names
  // (type, organization_type, organizationType) — normalize rather than pick one
  // and silently drop the others (see #713-class DTO mismatch: this previously
  // always fell through to 'union' because the New Organization page posts `type`
  // while this handler only read `organization_type`).
  const requestedType = body.type ?? body.organization_type ?? body.organizationType;
  if (!isOrganizationType(requestedType)) {
    return NextResponse.json(
      { error: `Invalid organization type: ${String(requestedType)}. Must be one of: ${ORGANIZATION_TYPES.join(', ')}` },
      { status: 400 },
    );
  }
  // The platform organization is the single seat of platform-wide authority (PLATFORM_ORGANIZATION_ID); no request creates another.
  if (requestedType === 'platform') {
    return NextResponse.json({ error: 'A platform organization cannot be created through this route' }, { status: 400 });
  }

  const parentId: string | null = body.parent_id ?? body.parentId ?? body.parentOrganizationId ?? null;

  // The record fields the creation form carries. Each is stored when supplied; a value of the wrong shape is refused rather
  // than dropped, so a caller is never told the organization was created with a charter it does not have.
  const optionalText = (...keys: string[]): string | null | 'invalid' => {
    for (const key of keys) {
      const value = body[key];
      if (value === undefined || value === null || value === '') continue;
      return typeof value === 'string' && value.length <= 2000 ? value.trim() : 'invalid';
    }
    return null;
  };
  const description = optionalText('description');
  const provinceTerritory = optionalText('province_territory', 'provinceTerritory');
  const charterNumber = optionalText('charter_number', 'charterNumber');
  const affiliationDate = optionalText('affiliation_date', 'affiliationDate');
  if ([description, provinceTerritory, charterNumber, affiliationDate].includes('invalid')) {
    return NextResponse.json({ error: 'description, province_territory, charter_number and affiliation_date must be text' }, { status: 400 });
  }
  // Date.parse normalizes impossible days (e.g. 2020-02-31) instead of rejecting them.
  // Round-trip the UTC calendar date so a claimed affiliation date is never silently changed.
  const affiliationInstant = affiliationDate ? new Date(`${affiliationDate}T00:00:00.000Z`) : null;
  if (affiliationDate && (!/^\d{4}-\d{2}-\d{2}$/.test(affiliationDate as string)
    || !Number.isFinite(affiliationInstant!.getTime())
    || affiliationInstant!.toISOString().slice(0, 10) !== affiliationDate)) {
    return NextResponse.json({ error: 'affiliation_date must be a calendar date (YYYY-MM-DD)' }, { status: 400 });
  }

  // PR #752 round 8: parent lookup + hierarchy derivation + INSERT now run
  // inside ONE withSystemContext transaction (previously two independent
  // transactions) — closes a TOCTOU window where a concurrent write to the
  // parent's hierarchyPath/hierarchyLevel between the lookup and the
  // insert could produce an inconsistent child hierarchyPath.
  class OrganizationCreateValidationError extends Error {
    constructor(readonly status: number, readonly payload: Record<string, unknown>) {
      super('organization creation validation failed');
    }
  }

  let created: Record<string, unknown>;
  try {
    created = await withSystemContext(async (tx) => {
      let hierarchyPath: string[] = [];
      let hierarchyLevel = 0;
      if (parentId) {
        const parentRows = await tx
          .select({ hierarchyPath: organizations.hierarchyPath, hierarchyLevel: organizations.hierarchyLevel })
          .from(organizations)
          .where(eq(organizations.id, parentId));
        const [parent] = parentRows as Array<{ hierarchyPath: string[] | null; hierarchyLevel: number | null }>;
        if (!parent) {
          throw new OrganizationCreateValidationError(400, { error: `Parent organization not found: ${parentId}` });
        }
        hierarchyPath = [...(parent.hierarchyPath ?? []), parentId];
        hierarchyLevel = (parent.hierarchyLevel ?? 0) + 1;
        if (hierarchyPath.length > MAX_HIERARCHY_DEPTH) {
          throw new OrganizationCreateValidationError(400, {
            error: `Hierarchy depth ${hierarchyPath.length} would exceed maximum ${MAX_HIERARCHY_DEPTH}`,
          });
        }
      }

      const [row] = await tx
        .insert(organizations)
        .values({
          name: body.name,
          slug: body.slug,
          displayName: body.display_name,
          description: description as string | null,
          provinceTerritory: provinceTerritory as string | null,
          charterNumber: charterNumber as string | null,
          affiliationDate: affiliationDate as string | null,
          organizationType: requestedType,
          parentId,
          hierarchyPath,
          hierarchyLevel,
          sectors: body.sectors ?? [],
          email: body.email,
          phone: body.phone,
          website: body.website,
          status: parsedStatus.data ?? 'active',
          clcAffiliated: body.clc_affiliated ?? false,
          memberCount: body.member_count ?? 0,
          activeMemberCount: body.active_member_count ?? 0,
          settings: body.settings ?? {},
          featuresEnabled: body.features_enabled ?? [],
        })
        .returning();
      await persistAtomicAudit(tx as RLSTx, {
        organizationId: row.id,
        userId,
        action: 'organization.create',
        resourceType: 'organizations',
        resourceId: row.id,
        details: { organizationType: requestedType, parentId },
      });
      return row;
    });
  } catch (err) {
    if (err instanceof OrganizationCreateValidationError) {
      return NextResponse.json(err.payload, { status: err.status });
    }
    throw err;
  }

  return NextResponse.json({ data: created }, { status: 201 });
}
