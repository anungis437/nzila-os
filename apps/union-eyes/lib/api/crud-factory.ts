/**
 * CRUD Route Factory
 *
 * Generates standard withApi-wrapped handlers for common CRUD operations
 * on a Drizzle pgTable. Replaces hundreds of Django proxy routes with
 * real database queries.
 *
 * @example
 * // Collection route (route.ts)
 * import { crudRoutes } from '@/lib/api/crud-factory';
 * import { analyticsMetrics } from '@/db/schema';
 * const { GET, POST } = crudRoutes({
 *   table: analyticsMetrics,
 *   pk: 'id',
 *   tags: ['Analytics'],
 *   orgScoped: true,
 * });
 * export { GET, POST };
 *
 * // Item route ([id]/route.ts)
 * const { GET, PATCH, DELETE } = crudRoutes({
 *   table: analyticsMetrics,
 *   pk: 'id',
 *   tags: ['Analytics'],
 *   orgScoped: true,
 *   itemRoute: true,
 *   paramName: 'id',
 * });
 * export { GET, PATCH, DELETE };
 */
import { withApi } from './with-api';
import { ApiError } from './errors';
import { parseCrudPagination } from './pagination';
import { db } from '@/db/db';
import { withRLSContext, type RLSTx } from '@/lib/db/with-rls-context';
import { persistAtomicAudit } from '@/lib/audit/atomic-audit';
import { eq, and, or, ilike, asc, desc, count, sql, inArray, getTableName as drizzleTableName, type SQL } from 'drizzle-orm';
import type { PgTable, PgColumn } from 'drizzle-orm/pg-core';
import type { NextRequest } from 'next/server';
import { ROLE_HIERARCHY, type UserRole } from '@/lib/api-auth-guard';
import { isBelowStaff, lowRoleModeFor, ownRowsScope, resolveLowRoleScope } from './crud-low-role-guard';
import { assertCrudRead, assertCrudWrite, crudGovernanceFor, supportsGenericArchive } from './crud-governance';
import { normalizeWriteValues, propertyOfColumn } from './crud-write-values';
import { mapClientDatabaseError, type WriteAction } from './db-client-errors';

// crud-factory's readRole/writeRole accept the full canonical role hierarchy
// (same set withApi's auth.minRole already enforces via ROLE_HIERARCHY), not
// just the 4 legacy shorthand values — so specialized roles like
// 'health_safety_rep' can be expressed without bypassing the type system.
type MinRole = UserRole;
type RouteHandler = (request: NextRequest, nextContext?: { params?: Record<string, string> | Promise<Record<string, string>> }) => Promise<Response>;

interface CollectionHandlers { GET: RouteHandler; POST: RouteHandler; }
interface ItemHandlers { GET: RouteHandler; PATCH: RouteHandler; DELETE: RouteHandler; }

export interface CrudOptions {
  /** The Drizzle pgTable reference */
  table: PgTable;
  /** Primary key column name (e.g. 'id', 'claimId', 'auditId'). Auto-detected if omitted or wrong. */
  pk?: string;
  /** OpenAPI tags */
  tags: string[];
  /** Whether the table has an organization_id column for scoping */
  orgScoped?: boolean;
  /**
   * A tenant table with no organization column is scoped through a parent row its organization owns: every read, update and
   * delete is limited to rows whose `column` points at a parent in the caller's organization, a create must name such a
   * parent, and the column cannot be changed afterwards.
   */
  parentScope?: { column: string; parent: PgTable; parentKey?: string; parentOrgColumn?: string };
  /**
   * Required, with a reason, when an org-scoped route is mounted over a table that has no organization column and no
   * `parentScope` (shared reference data, or a table the governance class already refuses). Without it the factory refuses
   * to build the route rather than serve every tenant's rows.
   */
  unscopedByDesign?: string;
  /**
   * The body fields a client may set on create and update. Any other field is refused with 400 rather than copied into the
   * row, so status, counters, approval flags and similar server-owned columns cannot be written by mass assignment.
   * The primary key, organization and creator are always server-owned and ignored if sent.
   * Fail closed: a route that omits this list accepts no body field on create or update (403), so every route that exports a
   * POST or PATCH from this factory must declare the minimal list its screens and API callers actually send.
   */
  writableFields?: readonly string[];
  /** Columns removed from every row the route returns (credentials, internal security flags). */
  omitFromResponse?: string[];
  /** Response fields visible only to authenticated steward-or-higher members of this organization. Fail closed if the role lookup fails. */
  staffOnlyResponseFields?: string[];
  /**
   * With an ownerColumn: a caller at or above the steward floor reads every row of the organization on GET, while a member
   * still reads only their own. Writes keep the owner scope, so staff reading a member's record never edits it as the member.
   */
  staffReadsAll?: boolean;
  /**
   * With an ownerColumn: a caller at or above the steward floor may name the owner of a new row in the body (a steward filing on behalf of a member). The
   * owner is otherwise server-owned and a body that sets it is refused. The value is checked like any other (a uuid column takes a uuid); updates are unchanged.
   */
  staffMayNameOwner?: boolean;
  /**
   * A regulatory or evidentiary record that is never deleted through the generic route: DELETE answers 409 before any write, so the
   * row (and what cascades from it) survives, and the record is changed only through its governed correction or withdrawal process.
   */
  retainOnDelete?: boolean;
  /**
   * Name of a boolean column that marks a row inactive. DELETE sets it to false (an archive: the row, its history and what cascades from it
   * stay) instead of removing the row. The route lists active rows only, through its own readCondition.
   */
  archiveColumn?: string;
  /** A condition added to every GET, whatever the caller's role (for example, a restricted row of shared reference data is never listed). */
  readCondition?: SQL;
  /** Like readCondition, but decided per caller (for example: public, or written by the caller). Applies to every GET. */
  readConditionFor?: (caller: { userId: string | null | undefined; organizationId: string | null | undefined }) => SQL | undefined;
  /**
   * Per-row read authority decided after the tenant, role and owner scope (for example, the case authority kernel's verdict on the
   * grievance a row belongs to). A row the hook refuses is never returned: the item GET answers 404, as for a row that does not exist,
   * and the list leaves it out. With this hook the list authorises every scoped row before paging (at most ROW_AUTHORITY_SCAN_LIMIT; a
   * larger set is refused with a 400 asking for narrower filters), so its page and total describe only rows the caller may read.
   * A hook that throws fails the request; it never discloses.
   */
  rowReadAuthority?: (
    row: Record<string, unknown>,
    caller: { userId: string; organizationId: string | null | undefined },
  ) => Promise<boolean>;
  /** A condition added to GET only for a caller below the steward floor (for example, hiding unpublished rows from members). */
  belowStaffReadCondition?: SQL;
  /** With an ownerColumn: the owner may delete their own row at the write floor (the row scope already limits it to theirs). */
  ownerMayDelete?: boolean;
  /** Column name to auto-filter by authenticated userId (e.g. 'memberId'). Restricts reads to the current user's own rows. */
  ownerColumn?: string;
  /** Whether this is an item route ([id]/route.ts) vs collection */
  itemRoute?: boolean;
  /** URL param name for the item ID (default: 'id') */
  paramName?: string;
  /** Bind a nested collection POST's foreign-key to the parent identifier in its URL. */
  createPathBinding?: { paramName: string; field: string };
  /** Column to order by (default: 'createdAt') */
  orderBy?: string;
  /** Direction of the ordering (default: 'desc', newest first). */
  orderDirection?: 'asc' | 'desc';
  /** Minimum role for read operations (default: 'member') */
  readRole?: MinRole;
  /** Minimum role for write operations (default: 'steward') */
  writeRole?: MinRole;
  /** Default page size limit (default: 50) */
  defaultLimit?: number;
  /** Resource name for error messages (auto-derived from table name) */
  resourceName?: string;
  /** Platform module key for entitlement check (from PLATFORM_MODULES) */
  entitlement?: string;
  /**
   * Fields that cannot be mutated via PATCH (in addition to pk and organizationId).
   * Use for FSM-governed fields like `status` that must only change via explicit workflow APIs.
   */
  blockedPatchFields?: string[];
  /**
   * Optional transform applied to the insert payload before create, after
   * organizationId/createdBy are auto-set. Use this to normalize client field
   * names to schema column names, derive required unique identifiers (e.g.
   * report numbers), or fill in server-computed defaults.
   *
   * Security note: the factory re-asserts organizationId/createdBy from the
   * pre-transform values AFTER this hook runs, so this hook cannot remove or
   * override tenant/audit scoping even if it tries to (whether by accident or
   * by a bug in a future hook) — those two fields are always taken from the
   * authenticated request context, never from this hook's return value.
   */
  /**
   * Optional legacy-client input normalization BEFORE schema-column validation.
   * Use only for explicitly documented aliases. The normalized result still
   * passes assertGenericWritePayload and writableFields, so no identity,
   * tenancy, lifecycle or unknown column can be mass-assigned.
   */
  preprocessCreateBody?: (body: unknown) => unknown;
  /** Runs inside the actual audited INSERT transaction; failures roll back both the business write and audit. */
  lockedCreateCheck?: (
    values: Readonly<Record<string, unknown>>,
    ctx: { organizationId?: string | null; userId?: string | null },
    tx: RLSTx,
  ) => Promise<void>;
  beforeCreate?: (
    values: Record<string, unknown>,
    ctx: { organizationId?: string | null; userId?: string | null },
  ) => Record<string, unknown> | Promise<Record<string, unknown>>;
  /**
   * Declares that a create is anonymous: the row's createdBy and the audit entry's actor are recorded as
   * ANONYMOUS_ACTOR instead of the session user. Receives the values returned by beforeCreate.
   */
  anonymousCreate?: (values: Record<string, unknown>) => boolean;
  /**
   * Translates a database refusal raised by the insert itself (a trigger or unique index that settles a race the hook
   * could only check) into the error the caller should see. Return null to let the original error propagate.
   */
  mapCreateError?: (error: unknown) => Error | null;
  /**
   * Columns whose values the audit record keeps when DELETE removes the row for good (a table with no status or archive column).
   * Without it the record of a hard delete names no field, so nothing survives of what was removed. Choose identifying, non-sensitive
   * columns (a name, a category, an owner id), never free text or personal data.
   */
  hardDeleteAuditColumns?: string[];
  /**
   * Query-string filters the list GET honours, so a screen's filter controls act on the server instead of being ignored.
   * `equals` maps a query parameter to a column name; an enum column refuses a value outside its members with a 400 rather than
   * reaching the database. `search` lists text columns matched case-insensitively by the `search` parameter (at most 100
   * characters, wildcards escaped). Filters only narrow the caller's already-scoped rows.
   */
  listFilters?: { equals?: Record<string, string>; search?: string[] };
  /**
   * Optional transform applied to the PATCH payload, after
   * `blockedPatchFields` have been stripped, before `.set(...)`. Receives
   * the row's CURRENT (pre-update) values via one extra SELECT — only
   * fetched when this hook is configured, so it costs nothing for the
   * ~300+ other crudRoutes() call sites that don't use it.
   *
   * Use this to protect a nested/JSON subfield that a flat
   * `blockedPatchFields` list can't reach — e.g. preserving one key inside
   * a JSONB column while still allowing the rest of that column to be
   * edited via ordinary PATCH.
   */
  beforeUpdate?: (
    updates: Record<string, unknown>,
    ctx: { id: string; organizationId?: string | null; userId?: string | null; existing: Record<string, unknown>; tx: RLSTx },
  ) => Record<string, unknown> | Promise<Record<string, unknown>>;
  /**
   * JSONB column names whose PATCH value should be MERGED into the
   * existing value (`col || value`, via a locked read-then-write
   * transaction) rather than replacing the whole column.
   *
   * Use for a JSONB column that mixes server-owned and client-editable
   * keys: a plain `.set({col: mergedObject})` requires reading the row,
   * copying server-owned keys' current values into the merged object, then
   * writing the WHOLE column back — a lost-update race if anything else
   * changes a server-owned key between the read and the write (the PATCH
   * would overwrite it with the value it read earlier). A JSONB merge
   * never mentions server-owned keys at all (the caller is expected to
   * have already stripped them from the PATCH value, e.g. via a
   * `beforeUpdate` hook), so a concurrent write to one can never be
   * reverted — no lock across business logic required, only around the
   * read+write itself, which this option adds automatically.
   */
  mergeJsonColumns?: string[];
  /**
   * Re-authorizes the caller against the row loaded UNDER the PATCH's own
   * `SELECT ... FOR UPDATE` lock, immediately after it is acquired and
   * before `beforeUpdate`/the write (PR #752 round 25).
   *
   * A caller that enforces ownership/tenancy via a SEPARATE, unlocked
   * pre-check before ever invoking this factory (e.g. `withPilotOwnership`
   * wrapping the pilot item route) closes only part of the race: the row
   * can still change between that pre-check and this PATCH's own lock
   * being acquired (a concurrent platform rebind, for example) — the
   * pre-check's decision and the actual mutation are not atomic. This hook
   * lets the SAME ownership rule be re-evaluated against the row this
   * transaction is about to write, so the check and the mutation are
   * atomic with respect to that rule, regardless of what any earlier,
   * unlocked pre-check decided. Only invoked when `beforeUpdate` or
   * `mergeJsonColumns` is also configured (the transactional PATCH path);
   * a caller relying solely on this option with neither configured would
   * get no lock to re-authorize under.
   */
  lockedAuthCheck?: (
    existing: Record<string, unknown>,
    ctx: { id: string; organizationId?: string | null; userId?: string | null },
  ) => Promise<{ ok: true } | { ok: false; status: 401 | 403 }>;
}

function getColumn(table: PgTable, name: string): PgColumn | undefined {
  return (table as unknown as Record<string, PgColumn>)[name];
}

/** Builds the optional list filters; see the `listFilters` option. An unknown enum member or an over-long term is a 400. */
export function listFilterConditions(
  filters: { equals?: Record<string, string>; search?: string[] } | undefined,
  table: PgTable,
  params: URLSearchParams,
): SQL[] {
  if (!filters) return [];
  const conditions: SQL[] = [];
  for (const [param, columnName] of Object.entries(filters.equals ?? {})) {
    const value = params.get(param);
    if (value === null || value === '' || value === 'all') continue;
    const column = getColumn(table, columnName);
    if (!column) throw ApiError.internal(`List filter ${param} names a column the table does not have`);
    const members = (column as unknown as { enumValues?: readonly string[] }).enumValues;
    if (members ? !members.includes(value) : value.length > 100) throw ApiError.badRequest(`Invalid ${param} filter`);
    conditions.push(eq(column, value));
  }
  const term = params.get('search')?.trim();
  if (term && filters.search?.length) {
    if (term.length > 100) throw ApiError.badRequest('search must be at most 100 characters');
    const pattern = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const columns = filters.search.map((name) => {
      const column = getColumn(table, name);
      if (!column) throw ApiError.internal(`List search names a column the table does not have: ${name}`);
      return ilike(column, pattern);
    });
    conditions.push(or(...columns) as SQL);
  }
  return conditions;
}

/** Auto-detect the primary key column on a Drizzle pgTable */
function findPrimaryKeyColumn(table: PgTable): { name: string; col: PgColumn } | undefined {
  for (const [name, col] of Object.entries(table as unknown as Record<string, unknown>)) {
    if (col && typeof col === 'object' && (col as { primary?: boolean }).primary === true) {
      return { name, col: col as PgColumn };
    }
    // Drizzle stores primaryKey flag in config
    if (col && typeof col === 'object' && (col as { config?: { primaryKey?: boolean } }).config?.primaryKey === true) {
      return { name, col: col as PgColumn };
    }
  }
  return undefined;
}

function getTableName(table: PgTable): string {
  const sym = Object.getOwnPropertySymbols(table).find(s => s.toString().includes('Name'));
  if (sym) return String((table as unknown as Record<symbol, unknown>)[sym]);
  return 'resource';
}

/**
 * Re-asserts factory-owned tenant/audit scoping on a `beforeCreate` result.
 * A hostile or buggy `beforeCreate` hook must never be able to remove or
 * replace `organizationId`/`createdBy` — those two fields always come from
 * the authenticated request context, never from a hook's return value.
 * Exported for direct unit testing of this invariant in isolation.
 */
/** Recorded as the creator and audit actor of a record filed anonymously. */
export const ANONYMOUS_ACTOR = 'anonymous';

/** Enforce the URL parent for a nested collection create before any domain hook. */
export function bindCreatePathIdentifier(
  values: Record<string, unknown>,
  params: Record<string, string>,
  binding: { paramName: string; field: string },
): string {
  const pathId = params[binding.paramName];
  if (typeof pathId !== 'string' || !pathId.trim()) {
    throw ApiError.badRequest('Missing parent identifier in URL');
  }
  const supplied = values[binding.field];
  if (supplied !== undefined && supplied !== pathId) {
    throw ApiError.badRequest('Body parent identifier does not match URL');
  }
  values[binding.field] = pathId;
  return pathId;
}

export function enforceCreateSecurityInvariants(
  transformed: Record<string, unknown>,
  guard: {
    organizationId?: string | null;
    userId?: string | null;
    hasOrgColumn: boolean;
    hasCreatedByColumn: boolean;
  },
): Record<string, unknown> {
  const finalValues: Record<string, unknown> = { ...transformed };
  if (guard.hasOrgColumn && guard.organizationId) {
    finalValues.organizationId = guard.organizationId;
  }
  if (guard.hasCreatedByColumn && guard.userId) {
    finalValues.createdBy = guard.userId;
  }
  return finalValues;
}

/**
 * Strips PK, org-scope, and `blockedPatchFields` keys from a raw PATCH body
 * before it reaches `.set(...)`. Exported for direct unit testing of this
 * invariant in isolation (PR #752 round 21) — a route that forgets to list
 * a server-controlled column in `blockedPatchFields` is a silent bypass of
 * whatever platform-only flow was supposed to be the only writer of that
 * column (e.g. `verifiedOrganizationId`, FSM-governed `status`).
 */
/** Restrict generic writes to real schema columns and prevent client assignment of
 * framework-owned identity, tenancy, attribution and lifecycle metadata. */
const FACTORY_MANAGED_FIELDS = new Set([
  'organizationId', 'createdBy', 'updatedBy', 'deletedBy',
  'createdAt', 'updatedAt', 'deletedAt', 'archivedAt',
  'verifiedAt', 'verifiedBy', 'approvedAt', 'approvedBy',
  'submittedAt', 'reviewedAt', 'reviewedBy', 'publishedAt', 'publishedBy',
  // Attribution and approval written under another spelling: the person and time of an act are the server's record, not a field the caller supplies.
  'createdById', 'updatedById', 'approvedById', 'reviewedById', 'publishedById', 'verifiedById', 'verifiedByName', 'verifiedDate',
  'approvedByName', 'approvedDate', 'closedBy', 'closedById', 'resolvedBy', 'resolvedById', 'signedBy', 'signedById', 'enteredBy',
]);

/** The most scoped rows a list with a per-row read authority will authorise in one request. */
export const ROW_AUTHORITY_SCAN_LIMIT = 2000;

/** Keeps the rows the per-row read authority admits, in order; any refusal or a hook that throws keeps nothing it did not admit. */
export async function authorisedRows(
  rows: Array<Record<string, unknown>>,
  authority: NonNullable<CrudOptions['rowReadAuthority']>,
  caller: { userId: string; organizationId: string | null | undefined },
): Promise<Array<Record<string, unknown>>> {
  const kept: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    if ((await authority(row, caller)) === true) kept.push(row);
  }
  return kept;
}

/** Strict, bounded pagination for every collection backed by the CRUD factory. */
export { parseCrudPagination };

export function assertGenericWritePayload(
  body: unknown,
  table: PgTable,
  options: { primaryKey: string; ownerColumn?: string; parentColumn?: string; blockedFields?: string[] },
): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw ApiError.badRequest('A JSON object is required');
  }
  const payload = body as Record<string, unknown>;
  const forbidden = new Set([
    ...FACTORY_MANAGED_FIELDS, options.primaryKey,
    ...(options.ownerColumn ? [options.ownerColumn] : []),
    ...(options.parentColumn ? [options.parentColumn] : []),
    ...(options.blockedFields ?? []),
  ]);
  for (const key of Object.keys(payload)) {
    if (!getColumn(table, key) || forbidden.has(key)) {
      throw ApiError.badRequest(`Field ${key} cannot be assigned through generic CRUD`);
    }
  }
  return { ...payload };
}

/**
 * The route's explicit allow-list, failing closed. With no list declared nothing is writable (403): the generic route was
 * never told which fields its screens may set, so it sets none. With a list, any other field is a 400 naming it.
 * Exported for direct unit testing.
 */
export function assertClientWritableFields(fields: Record<string, unknown>, writableFields: readonly string[] | undefined): void {
  if (!writableFields) {
    throw ApiError.forbidden('This resource declares no client-writable fields; it cannot be written through the generic interface.');
  }
  const unexpected = Object.keys(fields).filter((key) => !writableFields.includes(key));
  if (unexpected.length > 0) throw ApiError.badRequest(`Fields not allowed on this resource: ${unexpected.join(', ')}`);
}

export function stripBlockedPatchFields(
  body: unknown,
  guard: { pk: string; orgScoped: boolean; blockedPatchFields: string[] },
): Record<string, unknown> {
  const updates: Record<string, unknown> =
    body && typeof body === 'object' && !Array.isArray(body)
      ? { ...(body as Record<string, unknown>) }
      : {};

  delete updates[guard.pk];
  if (guard.orgScoped) delete updates.organizationId;
  for (const f of guard.blockedPatchFields) {
    delete updates[f];
  }
  return updates;
}

/**
 * Converts each column listed in `mergeJsonColumns` from a plain
 * replacement value into a JSONB merge SQL fragment
 * (`COALESCE(col, '{}'::jsonb) || value::jsonb`), when its PATCH value is a
 * plain object. Exported for direct unit testing of the merge-fragment
 * construction, independent of the transaction/lock wiring around it (PR
 * #752 round 24) — see `mergeJsonColumns`'s doc comment on `CrudOptions`
 * for why a merge (vs. a full-column replace) closes a lost-update race.
 */
export function buildMergeSetValues(
  updates: Record<string, unknown>,
  table: PgTable,
  mergeJsonColumns: string[],
): Record<string, unknown> {
  const setValues: Record<string, unknown> = { ...updates };
  for (const col of mergeJsonColumns) {
    if (!(col in setValues)) continue;
    const value = setValues[col];
    const colRef = getColumn(table, col);
    if (colRef && value && typeof value === 'object' && !Array.isArray(value)) {
      setValues[col] = sql`COALESCE(${colRef}, '{}'::jsonb) || ${JSON.stringify(value)}::jsonb`;
    }
  }
  return setValues;
}

/**
 * Rejects any `mergeJsonColumns` value that is present but NOT a plain JSON
 * object (PR #752 round 25). `buildMergeSetValues()` only converts a
 * merge column's value into a JSONB merge fragment when the value is a
 * plain object — an array, `null`, or a scalar falls through UNCHANGED and
 * reaches `.set()` as a literal, full-column REPLACEMENT. Since the whole
 * point of `mergeJsonColumns` is to make server-owned keys structurally
 * unreachable by a PATCH fragment, silently falling back to replacement
 * semantics for a non-object value is a direct bypass: a same-org steward
 * submitting `{"responses":[]}` would wipe `commercialState`, transition
 * history, scoring evidence, artifact/reference versions, monetization
 * state, and the ownership claim in one call, since `stripReservedResponsesKeysForPatch`-style
 * `beforeUpdate` hooks also only strip when the value is a non-array
 * object and otherwise leave it untouched. Called BEFORE any
 * `beforeUpdate` hook runs (fail closed at the door, not after a hook has
 * had a chance to "fix" the shape) — exported for direct unit testing.
 */
export function validateMergeJsonColumnValues(
  updates: Record<string, unknown>,
  mergeJsonColumns: string[],
): void {
  for (const col of mergeJsonColumns) {
    if (!(col in updates)) continue;
    const value = updates[col];
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw ApiError.badRequest(`${col} must be a JSON object`);
    }
  }
}

/**
 * Mandatory response projection for generic CRUD reads. analytics_metrics.metadata
 * may contain historical claim IDs, source references or other case-level
 * provenance. A member may read aggregate values but never this internal JSON.
 * Apply centrally rather than trusting every alias to set omitFromResponse.
 */
export function shapeCrudResponseRow<T extends Record<string, unknown> | undefined>(
  row: T,
  tableName: string,
  omitFromResponse: readonly string[] = [],
  staffOnlyResponseFields: readonly string[] = [],
  belowStaff = true,
): T {
  if (!row) return row;
  const omitted = new Set(omitFromResponse);
  if (belowStaff) for (const field of staffOnlyResponseFields) omitted.add(field);
  if (tableName === 'analytics_metrics') omitted.add('metadata');
  if (omitted.size === 0) return row;
  return Object.fromEntries(Object.entries(row).filter(([key]) => !omitted.has(key))) as T;
}

export function crudRoutes(opts: CrudOptions & { itemRoute: true }): ItemHandlers;
export function crudRoutes(opts: CrudOptions & { itemRoute?: false | undefined }): CollectionHandlers;
export function crudRoutes(opts: CrudOptions): CollectionHandlers | ItemHandlers {
  const {
    table,
    pk = 'id',
    tags,
    orgScoped = true,
    itemRoute = false,
    paramName = 'id',
    orderBy = 'createdAt',
    readRole = 'member',
    writeRole = 'steward',
    defaultLimit = 50,
    blockedPatchFields = [],
    mergeJsonColumns = [],
  } = opts;

  const resourceName = opts.resourceName ?? getTableName(table);

  // Resolve PK: try specified name first, then auto-detect from schema
  let pkCol = getColumn(table, pk);
  let resolvedPk = pk;
  if (!pkCol) {
    const detected = findPrimaryKeyColumn(table);
    if (detected) {
      pkCol = detected.col;
      resolvedPk = detected.name;
    }
  }

  const orgCol = orgScoped ? getColumn(table, 'organizationId') : undefined;
  const ownerCol = opts.ownerColumn ? getColumn(table, opts.ownerColumn) : undefined;
  // A scope that silently resolves to nothing would expose every tenant's rows (or every owner's), so a route that asks
  // for one and names a column the table does not have is refused when it is built, not served unscoped.
  const parentColumn = opts.parentScope ? getColumn(table, opts.parentScope.column) : undefined;
  const parentKeyColumn = opts.parentScope ? getColumn(opts.parentScope.parent, opts.parentScope.parentKey ?? 'id') : undefined;
  const parentOrgColumn = opts.parentScope ? getColumn(opts.parentScope.parent, opts.parentScope.parentOrgColumn ?? 'organizationId') : undefined;
  if (opts.parentScope && !(parentColumn && parentKeyColumn && parentOrgColumn)) {
    throw new Error(`crud-factory: "${resourceName}" parentScope names a column that does not exist`);
  }
  if (orgScoped && !orgCol && !parentColumn && !opts.unscopedByDesign) {
    throw new Error(`crud-factory: "${resourceName}" is org-scoped but has no organizationId column; declare a parentScope, or unscopedByDesign with the reason`);
  }

  /**
   * Tenant and subject scope are mandatory, not optional filters.  The generic API wrapper
   * normally supplies both, but an absent membership/organization may never silently
   * turn a SELECT into an unscoped query (nor invoke a beforeCreate hook).
   */
  function assertRequiredScope(organizationId: string | null | undefined, userId: string | null | undefined): void {
    if (orgScoped && !organizationId) throw ApiError.forbidden();
    if (ownerCol && !userId) throw ApiError.forbidden();
  }

  async function staffMayReadAll(userId: string, organizationId: string | null | undefined): Promise<boolean> {
    if (!opts.staffReadsAll) return false;
    return !(await isBelowStaff(userId, organizationId));
  }

  /** Apply the same confidentiality projection to collection, item and write responses. An absent/failed tenant role lookup hides staff-only fields. */
  async function shapeForCaller<T extends Record<string, unknown> | undefined>(
    row: T,
    userId: string | null | undefined,
    organizationId: string | null | undefined,
  ): Promise<T> {
    const belowStaff = !opts.staffOnlyResponseFields?.length || await isBelowStaff(userId, organizationId);
    return shapeCrudResponseRow(row, drizzleTableName(table), opts.omitFromResponse, opts.staffOnlyResponseFields, belowStaff);
  }

  /**
   * Refuses any body field outside the route's allow-list. Factory-managed fields are already refused by assertGenericWritePayload.
   * Fails closed: a route that declares no writableFields accepts no body field at all, so a write route cannot fall back to
   * "any real column" and let a caller set status, cost, outcome or certification columns by mass assignment.
   */
  function assertWritable(fields: Record<string, unknown>): void {
    assertClientWritableFields(fields, opts.writableFields);
  }

  /** Limits a query to rows whose parent belongs to the caller's organization. */
  function parentCondition(organizationId: string | null | undefined): SQL | undefined {
    if (!parentColumn || !parentKeyColumn || !parentOrgColumn) return undefined;
    if (!organizationId) throw ApiError.forbidden();
    // The subquery is part of the caller's own statement and runs on its handle, so it is written as SQL rather than built on a handle of its own.
    return inArray(parentColumn, sql`(select ${parentKeyColumn} from ${opts.parentScope!.parent} where ${eq(parentOrgColumn, organizationId)})`);
  }
  if (opts.ownerColumn && !ownerCol) throw new Error(`crud-factory: "${resourceName}" declares ownerColumn "${opts.ownerColumn}" which the table does not have`);
  const orderCol = getColumn(table, orderBy);
  const lowRoleMode = lowRoleModeFor(table, Boolean(opts.ownerColumn));
  const governance = { ...crudGovernanceFor(table), hasOwnerColumn: Boolean(opts.ownerColumn) };
  const ownRowsMode = lowRoleModeFor(table, false);

  /**
   * Answers what the client caused in the statement a generic write issues as the client error it is (see db-client-errors). A route's own
   * mapCreateError is consulted first for a create, so a route that translates a database refusal itself (a full session, a taken seat) keeps its answer.
   */
  function clientFault(action: WriteAction, error: unknown): Error | null {
    const routeSpecific = action === 'create' ? opts.mapCreateError?.(error) : null;
    return routeSpecific ?? mapClientDatabaseError(error, action, (column) => propertyOfColumn(table, column));
  }

  /**
   * Runs a generic write and its durable audit record in one tenant transaction. The audit names the fields written,
   * never their values. A write without an organization and an acting user cannot be attributed, so it is refused.
   */
  async function audited<T extends Record<string, unknown>>(
    organizationId: string | null | undefined,
    userId: string | null | undefined,
    action: 'create' | 'update' | 'delete',
    fields: string[],
    operation: (tx: RLSTx) => Promise<T | undefined>,
    describe?: (row: T) => Record<string, unknown>,
  ): Promise<T | undefined> {
    if (!organizationId || !userId) throw ApiError.forbidden();
    return withRLSContext({ organizationId, userId: userId === ANONYMOUS_ACTOR ? undefined : userId }, async (tx) => {
      // Only the write's own statement is translated: a failure of the audit that commits with it is a server fault and stays one.
      let row: T | undefined;
      try {
        row = await operation(tx);
      } catch (error) {
        throw clientFault(action, error) ?? error;
      }
      if (row) {
        await persistAtomicAudit(tx, {
          organizationId,
          userId,
          action: `crud.${governance.name}.${action}`,
          resourceType: governance.name,
          resourceId: String(row[resolvedPk] ?? ''),
          details: { fields, route: 'generic-crud', ...(describe ? { removed: describe(row) } : {}) },
        });
      }
      return row;
    });
  }

  async function readScope(userId: string | null | undefined, organizationId: string | null | undefined) {
    assertCrudRead(governance);
    if (governance.class === 'OWN_ROWS_READ') return ownRowsScope(ownRowsMode, userId);
    return resolveLowRoleScope(lowRoleMode, userId, organizationId);
  }

  // Every generic route is authenticated and bound to the caller's organization, so every handler runs in the caller's tenant transaction
  // (`rlsOrgContext: true`), including a route over a table with no organization column of its own (`orgScoped: false`): the factory's reads go
  // through the ambient handle, which is only that transaction inside it, and a shared reference table's policy admits any organization.
  if (itemRoute) {
    return buildItemHandlers();
  }
  return buildCollectionHandlers();

  function buildCollectionHandlers() {
    const GET = withApi(
      {
        auth: { required: true, minRole: readRole },
        entitlement: opts.entitlement,
        rlsOrgContext: true,
        openapi: {
          tags,
          summary: `List ${resourceName}`,
          description: `Returns a paginated list of ${resourceName}.`,
        },
      },
      async ({ request, organizationId, userId }) => {
        assertRequiredScope(organizationId, userId);
        const url = new URL(request.url);
        const { page, limit, offset } = parseCrudPagination(url.searchParams, defaultLimit);

        const conditions: SQL[] = [];
        if (orgScoped && orgCol && organizationId) {
          conditions.push(eq(orgCol, organizationId));
        }
        const parentScoped = parentCondition(organizationId);
        if (parentScoped) conditions.push(parentScoped);
        if (ownerCol && userId && !(await staffMayReadAll(userId, organizationId))) {
          conditions.push(eq(ownerCol, userId));
        }
        if (opts.readCondition) conditions.push(opts.readCondition);
        const callerCondition = opts.readConditionFor?.({ userId, organizationId });
        if (callerCondition) conditions.push(callerCondition);
        if (opts.belowStaffReadCondition && (await isBelowStaff(userId, organizationId))) conditions.push(opts.belowStaffReadCondition);
        const lowRole = await readScope(userId, organizationId);
        if (lowRole.condition) conditions.push(lowRole.condition);
        conditions.push(...listFilterConditions(opts.listFilters, table, url.searchParams));

        const whereClause = conditions.length > 0
          ? and(...conditions)
          : undefined;

        const baseQuery = db.select().from(table);
        const countQuery = db.select({ total: count() }).from(table);

        const withWhere = whereClause
          ? [
              baseQuery.where(whereClause),
              countQuery.where(whereClause),
            ] as const
          : [baseQuery, countQuery] as const;

        const ordered = orderCol
          ? withWhere[0].orderBy(opts.orderDirection === 'asc' ? asc(orderCol) : desc(orderCol))
          : withWhere[0];

        let rows: unknown[];
        let total: number;
        if (opts.rowReadAuthority) {
          if (!userId) throw ApiError.forbidden();
          const scoped = (await ordered.limit(ROW_AUTHORITY_SCAN_LIMIT + 1)) as Array<Record<string, unknown>>;
          if (scoped.length > ROW_AUTHORITY_SCAN_LIMIT) {
            throw ApiError.badRequest(`Too many ${resourceName} rows to authorise in one request; narrow the list with its filters`);
          }
          const readable = await authorisedRows(scoped, opts.rowReadAuthority, { userId, organizationId });
          rows = readable.slice(offset, offset + limit);
          total = readable.length;
        } else {
          const [pageRows, totalResult] = await Promise.all([
            ordered.limit(limit).offset(offset),
            withWhere[1],
          ]);
          rows = pageRows;
          total = totalResult[0]?.total ?? 0;
        }

        // Resolve the tenant role once per page, not once per row. A failed role lookup redacts rather than discloses.
        const belowStaff = !opts.staffOnlyResponseFields?.length || await isBelowStaff(userId, organizationId);
        return {
          data: rows.map((row) => shapeCrudResponseRow(row as Record<string, unknown>, drizzleTableName(table), opts.omitFromResponse, opts.staffOnlyResponseFields, belowStaff)),
          pagination: {
            page,
            limit,
            total,
            totalPages: Math.ceil(total / limit),
          },
        };
      },
    );

    const POST = withApi(
      {
        auth: { required: true, minRole: writeRole },
        entitlement: opts.entitlement,
        rlsOrgContext: true,
        openapi: {
          tags,
          summary: `Create ${resourceName}`,
          description: `Creates a new ${resourceName} record.`,
        },
      },
      async ({ body, params, organizationId, userId }) => {
        assertRequiredScope(organizationId, userId);
        const normalizedBody = opts.preprocessCreateBody ? opts.preprocessCreateBody(body) : body;
        // Staff filing on behalf of a member may name the owner; for everyone else the owner column is server-owned.
        const staffNamesOwner = Boolean(opts.ownerColumn && opts.staffMayNameOwner) && !(await isBelowStaff(userId, organizationId));
        const values = assertGenericWritePayload(normalizedBody, table, {
          primaryKey: resolvedPk,
          ownerColumn: staffNamesOwner ? undefined : opts.ownerColumn,
          blockedFields: blockedPatchFields,
        });
        assertWritable(values);
        const boundParentId = opts.createPathBinding
          ? bindCreatePathIdentifier(values, params, opts.createPathBinding)
          : null;

        if (orgScoped && orgCol && organizationId) {
          values.organizationId = organizationId;
        }

        // Auto-set common audit fields
        const createdByCol = getColumn(table, 'createdBy');
        if (createdByCol && userId) {
          values.createdBy = userId;
        }

        assertCrudWrite(governance);
        const lowRole = await resolveLowRoleScope(lowRoleMode, userId, organizationId);

        const transformed = opts.beforeCreate
          ? await opts.beforeCreate(values, { organizationId, userId })
          : values;

        // Security invariant: beforeCreate may normalize/derive business
        // fields, but it must never be able to remove or override the
        // factory-established tenant/audit scoping. Re-assert both values
        // from the pre-transform object after the hook runs, no matter what
        // the hook returned.
        const finalValues = enforceCreateSecurityInvariants(transformed, {
          organizationId,
          userId,
          hasOrgColumn: Boolean(orgScoped && orgCol),
          hasCreatedByColumn: Boolean(createdByCol),
        });
        if (opts.createPathBinding && boundParentId !== null) {
          finalValues[opts.createPathBinding.field] = boundParentId;
        }

        // A record the reporter chose to file anonymously is not attributed to them: neither the row nor the audit entry
        // carries the session user. This is the one sanctioned override of the created-by invariant, and only the route
        // that declares it can use it.
        const anonymous = opts.anonymousCreate?.(transformed) === true;
        if (anonymous && createdByCol) finalValues.createdBy = ANONYMOUS_ACTOR;

        // A below-staff caller can only create rows about themselves.
        if (lowRole.forcedOwner) finalValues[lowRole.forcedOwner.name] = lowRole.forcedOwner.value;

        // Shaped for its column after every hook has run, so a hook sees the body as it arrived and a malformed field is a 400 before a transaction opens.
        const writeValues = normalizeWriteValues(finalValues, table);

        const createAudited = () => audited(organizationId, anonymous ? ANONYMOUS_ACTOR : userId, 'create', Object.keys(finalValues), async (tx) => {
          await opts.lockedCreateCheck?.(Object.freeze({ ...writeValues }), { organizationId, userId }, tx);
          if (parentColumn && parentKeyColumn && parentOrgColumn && opts.parentScope) {
            // An indirect reference is checked like a direct one: the named parent must belong to the caller's organization.
            const parentId = finalValues[opts.parentScope.column];
            const owned = typeof parentId === 'string' && organizationId
              ? await tx.select({ key: parentKeyColumn }).from(opts.parentScope.parent).where(and(eq(parentKeyColumn, parentId), eq(parentOrgColumn, organizationId))).limit(1)
              : [];
            if (owned.length === 0) throw ApiError.forbidden();
          }
          return (await tx.insert(table).values(writeValues).returning())[0] as Record<string, unknown> | undefined;
        });
        let row: Record<string, unknown> | undefined;
        try {
          row = await createAudited();
        } catch (error) {
          throw opts.mapCreateError?.(error) ?? error;
        }
        return { data: await shapeForCaller(row, userId, organizationId) };
      },
    );

    return { GET, POST };
  }

  function buildItemHandlers() {
    if (!pkCol) {
      throw new Error(`crud-factory: PK column "${resolvedPk}" not found on table "${resourceName}" (tried "${pk}" and auto-detect)`);
    }

    const GET = withApi(
      {
        auth: { required: true, minRole: readRole },
        entitlement: opts.entitlement,
        rlsOrgContext: true,
        openapi: {
          tags,
          summary: `Get ${resourceName} by ID`,
          description: `Returns a single ${resourceName} record.`,
        },
      },
      async ({ params, organizationId, userId }) => {
        assertRequiredScope(organizationId, userId);
        const id = params[paramName];
        const conditions: SQL[] = [eq(pkCol, id)];
        if (orgScoped && orgCol && organizationId) {
          conditions.push(eq(orgCol, organizationId));
        }
        const parentScoped = parentCondition(organizationId);
        if (parentScoped) conditions.push(parentScoped);
        if (ownerCol && userId && !(await staffMayReadAll(userId, organizationId))) {
          conditions.push(eq(ownerCol, userId));
        }
        if (opts.readCondition) conditions.push(opts.readCondition);
        const callerCondition = opts.readConditionFor?.({ userId, organizationId });
        if (callerCondition) conditions.push(callerCondition);
        if (opts.belowStaffReadCondition && (await isBelowStaff(userId, organizationId))) conditions.push(opts.belowStaffReadCondition);
        const lowRole = await readScope(userId, organizationId);
        if (lowRole.condition) conditions.push(lowRole.condition);

        const [row] = await db.select().from(table).where(and(...conditions));
        if (!row) throw ApiError.notFound(`${resourceName} not found`);
        // A row the per-row authority refuses is answered exactly like a row that does not exist.
        if (opts.rowReadAuthority && !(userId && (await opts.rowReadAuthority(row as Record<string, unknown>, { userId, organizationId })) === true)) {
          throw ApiError.notFound(`${resourceName} not found`);
        }
        return { data: await shapeForCaller(row, userId, organizationId) };
      },
    );

    const PATCH = withApi(
      {
        auth: { required: true, minRole: writeRole },
        entitlement: opts.entitlement,
        rlsOrgContext: true,
        openapi: {
          tags,
          summary: `Update ${resourceName}`,
          description: `Updates an existing ${resourceName} record.`,
        },
      },
      async ({ body, params, organizationId, userId }) => {
        assertRequiredScope(organizationId, userId);
        assertCrudWrite(governance);
        const id = params[paramName];
        // Resolve the *physical* primary key and protect all factory-managed ownership fields.
        // A caller-supplied pk may be wrong; findPrimaryKeyColumn then picks resolvedPk instead.
        const protectedFields = [
          ...blockedPatchFields,
          ...(opts.parentScope ? [opts.parentScope.column] : []),
          ...(opts.ownerColumn ? [opts.ownerColumn] : []),
          ...(getColumn(table, 'createdBy') ? ['createdBy'] : []),
        ];
        const checkedUpdates = assertGenericWritePayload(body, table, {
          primaryKey: resolvedPk,
          ownerColumn: opts.ownerColumn,
          parentColumn: opts.parentScope?.column,
          blockedFields: protectedFields,
        });
        let updates = stripBlockedPatchFields(checkedUpdates, { pk: resolvedPk, orgScoped, blockedPatchFields: protectedFields });
        assertWritable(updates);

        // Fail closed BEFORE opening a transaction or running any hook: a
        // merge column can only ever be safely converted into a JSONB
        // merge fragment when its value is a plain object (PR #752
        // round 25) — see validateMergeJsonColumnValues's doc comment.
        if (mergeJsonColumns.length > 0) {
          validateMergeJsonColumnValues(updates, mergeJsonColumns);
        }

        const conditions: SQL[] = [eq(pkCol, id)];
        if (orgScoped && orgCol && organizationId) {
          conditions.push(eq(orgCol, organizationId));
        }
        const parentScoped = parentCondition(organizationId);
        if (parentScoped) conditions.push(parentScoped);
        if (ownerCol && userId) {
          conditions.push(eq(ownerCol, userId));
        }
        const lowRole = await resolveLowRoleScope(lowRoleMode, userId, organizationId);
        if (lowRole.condition) conditions.push(lowRole.condition);

        if (opts.beforeUpdate || mergeJsonColumns.length > 0 || opts.lockedAuthCheck) {
          // Locked read-then-write: the row cannot change between the hook
          // seeing it and the final write, closing the lost-update race a
          // plain read-then-`.set()` (below) cannot. `mergeJsonColumns`
          // additionally turns each listed column's value into a JSONB
          // merge (`col || value`) rather than a full-column replace, so a
          // concurrent write to a key the merge fragment doesn't mention
          // can never be reverted by this PATCH.
          const row = await audited(organizationId, userId, 'update', Object.keys(updates), (outer) => outer.transaction(async (tx) => {
            const [existingRow] = await tx
              .select()
              .from(table)
              .where(and(...conditions))
              .limit(1)
              .for('update');
            if (!existingRow) throw ApiError.notFound(`${resourceName} not found`);

            if (opts.lockedAuthCheck) {
              // Re-evaluate ownership/tenancy against THIS locked, guaranteed-
              // fresh row — not whatever an earlier, unlocked pre-check saw
              // (PR #752 round 25 rebind-TOCTOU fix).
              const authResult = await opts.lockedAuthCheck(existingRow as Record<string, unknown>, {
                id,
                organizationId,
                userId,
              });
              if (!authResult.ok) {
                throw authResult.status === 401 ? ApiError.unauthorized() : ApiError.forbidden();
              }
            }

            if (opts.beforeUpdate) {
              updates = await opts.beforeUpdate(updates, {
                id,
                organizationId,
                userId,
                existing: existingRow as Record<string, unknown>,
                tx,
              });
              // A normalizer must not reintroduce a primary key, owner, parent or other
              // server-managed field after the first sanitization step.
              updates = stripBlockedPatchFields(updates, {
                pk: resolvedPk, orgScoped, blockedPatchFields: protectedFields,
              });
            }

            const updatedAtCol = getColumn(table, 'updatedAt');
            if (updatedAtCol) {
              updates.updatedAt = new Date();
            }

            const setValues = buildMergeSetValues(normalizeWriteValues(updates, table), table, mergeJsonColumns);

            return (await tx.update(table).set(setValues).where(and(...conditions)).returning())[0] as Record<string, unknown> | undefined;
          }));

          if (!row) throw ApiError.notFound(`${resourceName} not found`);
          return { data: await shapeForCaller(row, userId, organizationId) };
        }

        // Auto-set updatedAt if column exists
        const updatedAtCol = getColumn(table, 'updatedAt');
        if (updatedAtCol) {
          updates.updatedAt = new Date();
        }

        const setValues = normalizeWriteValues(updates, table);
        const row = await audited(organizationId, userId, 'update', Object.keys(updates), async (tx) => (await tx.update(table)
          .set(setValues)
          .where(and(...conditions))
          .returning())[0] as Record<string, unknown> | undefined);

        if (!row) throw ApiError.notFound(`${resourceName} not found`);
        return { data: await shapeForCaller(row, userId, organizationId) };
      },
    );

    // Deleting needs at least an administrator, and never LESS than the role that may write: a table whose writes are
    // reserved for an elevated role (shared reference or marketing content) must not be deletable by an organization
    // administrator, who could otherwise remove any organization's row by id.
    // An owner-scoped route can let the owner remove their own row at the write floor: the row scope already limits it to theirs.
    const deleteRole: MinRole = opts.ownerMayDelete && opts.ownerColumn
      ? writeRole
      : (ROLE_HIERARCHY[writeRole] ?? 0) > ROLE_HIERARCHY.admin ? writeRole : 'admin';

    const DELETE = withApi(
      {
        auth: { required: true, minRole: deleteRole },
        entitlement: opts.entitlement,
        rlsOrgContext: true,
        openapi: {
          tags,
          summary: `Delete ${resourceName}`,
          description: `Soft-deletes a ${resourceName} record (sets status to archived).`,
        },
      },
      async ({ params, organizationId, userId }) => {
        assertRequiredScope(organizationId, userId);
        assertCrudWrite(governance);
        if (opts.retainOnDelete) {
          throw ApiError.conflict(`${resourceName} records are retained and cannot be deleted; use the governed correction or withdrawal process.`);
        }
        const id = params[paramName];
        const conditions: SQL[] = [eq(pkCol, id)];
        if (orgScoped && orgCol && organizationId) {
          conditions.push(eq(orgCol, organizationId));
        }
        const parentScoped = parentCondition(organizationId);
        if (parentScoped) conditions.push(parentScoped);
        if (ownerCol && userId) {
          conditions.push(eq(ownerCol, userId));
        }

        if (opts.archiveColumn) {
          const flag = getColumn(table, opts.archiveColumn);
          if (!flag) throw ApiError.internal(`${resourceName} has no ${opts.archiveColumn} column to archive with`);
          const archived = await audited(organizationId, userId, 'delete', [opts.archiveColumn], async (tx) => (await tx.update(table)
            .set({ [opts.archiveColumn as string]: false, ...(getColumn(table, 'updatedAt') ? { updatedAt: new Date() } : {}) } as Record<string, unknown>)
            .where(and(...conditions))
            .returning())[0] as Record<string, unknown> | undefined);
          if (!archived) throw ApiError.notFound(`${resourceName} not found`);
          return { data: await shapeForCaller(archived, userId, organizationId) };
        }

        // Never write an invented 'archived' value to a domain-specific enum. In particular,
        // bargaining proposals use a governed lifecycle (withdrawn/superseded) and must not
        // be silently hard-deleted or answered with an accidental database HTTP 500.
        const statusCol = getColumn(table, 'status');
        if (statusCol && !supportsGenericArchive(statusCol)) {
          throw ApiError.forbidden(`Generic deletion is unavailable for ${resourceName}; use the governed lifecycle action.`);
        }

        // A route may declare lockedAuthCheck without beforeUpdate/mergeJsonColumns (e.g. personal calendars).
        // The callback must run against THIS row under SELECT ... FOR UPDATE inside the write/audit transaction.
        // Checking an earlier unlocked row, or ignoring the callback on DELETE, permits same-org IDOR.
        if (opts.lockedAuthCheck) {
          const row = await audited(organizationId, userId, 'delete', ['status'], (outer) => outer.transaction(async (tx) => {
            const [existingRow] = await tx.select().from(table).where(and(...conditions)).limit(1).for('update');
            if (!existingRow) throw ApiError.notFound(`${resourceName} not found`);
            const authResult = await opts.lockedAuthCheck!(existingRow as Record<string, unknown>, {
              id, organizationId, userId,
            });
            if (!authResult.ok) {
              throw authResult.status === 401 ? ApiError.unauthorized() : ApiError.forbidden();
            }
            return statusCol
              ? (await tx.update(table).set({ status: 'archived', updatedAt: new Date() } as Record<string, unknown>).where(and(...conditions)).returning())[0] as Record<string, unknown> | undefined
              : (await tx.delete(table).where(and(...conditions)).returning())[0] as Record<string, unknown> | undefined;
          }));
          if (!row) throw ApiError.notFound(`${resourceName} not found`);
          return { data: await shapeForCaller(row, userId, organizationId) };
        }

        // Try soft delete first (status → archived), fall back to hard delete
        if (statusCol) {
          const row = await audited(organizationId, userId, 'delete', ['status'], async (tx) => (await tx.update(table)
            .set({ status: 'archived', updatedAt: new Date() } as Record<string, unknown>)
            .where(and(...conditions))
            .returning())[0] as Record<string, unknown> | undefined);
          if (!row) throw ApiError.notFound(`${resourceName} not found`);
          return { data: await shapeForCaller(row, userId, organizationId) };
        }

        // Hard delete for tables without a status column
        const removedColumns = opts.hardDeleteAuditColumns ?? [];
        const deleted = await audited(organizationId, userId, 'delete', removedColumns, async (tx) => (await tx.delete(table)
          .where(and(...conditions))
          .returning())[0] as Record<string, unknown> | undefined,
        removedColumns.length > 0 ? (row) => Object.fromEntries(removedColumns.map((name) => [name, row[name] ?? null])) : undefined);
        if (!deleted) throw ApiError.notFound(`${resourceName} not found`);
        return { data: await shapeForCaller(deleted, userId, organizationId) };
      },
    );

    return { GET, PATCH, DELETE };
  }
}

/**
 * Exposes an item route's PATCH/DELETE on a collection route, reading the target id from an `?id=`
 * query parameter instead of a `[id]` path segment — for a screen that already submits PATCH/DELETE
 * that way against the collection URL, with no separate `[id]/route.ts` for the resource. Delegates
 * to handlers built with `itemRoute: true` (same options, so the same authorization, validation, and
 * audit trail as a conventional item route), so this adds no new authorization logic of its own: a
 * missing or unmatched id reaches the same `eq(pkCol, id)` lookup an absent row already 404s from.
 */
export function queryIdMutations(
  itemHandlers: Pick<ItemHandlers, 'PATCH' | 'DELETE'>,
  paramName = 'id',
): Pick<ItemHandlers, 'PATCH' | 'DELETE'> {
  const withQueryId = (handler: RouteHandler): RouteHandler => (request) =>
    handler(request, { params: { [paramName]: request.nextUrl.searchParams.get(paramName) ?? '' } });
  return { PATCH: withQueryId(itemHandlers.PATCH), DELETE: withQueryId(itemHandlers.DELETE) };
}
