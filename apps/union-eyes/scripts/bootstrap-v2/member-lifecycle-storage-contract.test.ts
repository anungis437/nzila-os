/** Controlled auth ports isolate generated SQL policy/physical-FK behavior. This is not canonical auth, native or serving qualification. */
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { getTableConfig } from 'drizzle-orm/pg-core'
import { beforeAll, afterAll, describe, it, expect } from 'vitest'
import {
  memberLifecycleEvents,
  memberTransferEvents,
  memberIdentityReviewEvents,
} from '../../db/schema/member-lifecycle-schema'
import { organizationsMembershipEntries } from '../../db/rls-storage-authority/organizations-membership'
import { MEMBER_LIFECYCLE_GUARDS } from '../../db/auth/member-lifecycle-guards'
import { currentEnterpriseWorkflowGuards } from '../../db/auth/enterprise-workflow-guards'
import { sourcePhysicalTriggers } from '../../db/auth/physical-guard-catalog'
import { compileSecurity } from './security'
import type { SourceTable, V2Plan } from './source'
import {
  MEMBER_LIFECYCLE_MODEL_SOURCE,
  memberLifecyclePolicy,
} from './member-lifecycle-storage-contract'
const source = readFileSync(
  new URL('../../db/migrations-platform/0108_member_lifecycle_facts.sql', import.meta.url),
  'utf8',
)
const A = '11111111-1111-4111-8111-111111111111',
  B = '22222222-2222-4222-8222-222222222222',
  C = '33333333-3333-4333-8333-333333333333'
function plan(): V2Plan {
  const tables: SourceTable[] = [
    memberLifecycleEvents,
    memberTransferEvents,
    memberIdentityReviewEvents,
  ].map((table) => {
    const c = getTableConfig(table)
    return {
      name: c.name,
      source: MEMBER_LIFECYCLE_MODEL_SOURCE,
      sourceDigest: 'controlled-source-shape',
      columns: c.columns.map((x) => ({ name: x.name, type: x.getSQLType(), notNull: x.notNull })),
      foreignKeys: c.foreignKeys.map((f) => {
        const r = f.reference()
        return {
          column: r.columns[0].name,
          table: 'organizations',
          referencedColumn: r.foreignColumns[0].name,
        }
      }),
      authority: organizationsMembershipEntries.find((a) => a.table === c.name)!,
    }
  })
  tables.push({
    name: 'organizations',
    source: 'apps/union-eyes/backend/auth_core/models.py',
    sourceDigest: 'controlled-parent',
    columns: [{ name: 'id', type: 'uuid', notNull: true }],
    foreignKeys: [],
    authority: {
      table: 'organizations',
      classification: 'TENANT_RLS_REQUIRED',
      reason: 'controlled visible-parent geometry',
      supportingCapability: [],
      requiredRuntimePrivileges: ['SELECT'],
      requiredSystemPrivileges: [],
      invocationAuthority: 'TENANT_USER',
      dbExecutionPrincipal: 'TENANT_RUNTIME',
      reviewPriority: 'NONE',
    },
  })
  return {
    tables,
    securityBlockers: [],
    authExecution: {},
    frameworkExecution: undefined,
  } as unknown as V2Plan
}
const compiled = () => compileSecurity(plan())
describe('exact documentary member source/policy admission', () => {
  it('preserves the exact reviewed import role set across runtime, historical closure and generated policy', () => {
    const runtime = readFileSync(
      new URL('../../lib/membership/lifecycle/import-authority.ts', import.meta.url),
      'utf8',
    )
    const closure = readFileSync(
      new URL('../../db/migrations-cache/0079_member_lifecycle_rls_closure.sql', import.meta.url),
      'utf8',
    )
    const declared = runtime.match(/MEMBERSHIP_IMPORT_SOURCE_ROLES\s*=\s*\[([^\]]+)\]/)!
    expect(declared).not.toBeNull()
    const roles = [...declared[1].matchAll(/'([^']+)'/g)].map((m) => m[1])
    expect(roles).toHaveLength(10)
    const arrays = (text: string) =>
      [...text.matchAll(/ARRAY\[('[^\]]+)\]::text\[\]/g)]
        .map((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]))
        .filter((r) => r.includes('steward'))
    expect(arrays(closure)).not.toHaveLength(0)
    expect(arrays(compiled().statements.join('\n'))).not.toHaveLength(0)
    for (const actual of [...arrays(closure), ...arrays(compiled().statements.join('\n'))])
      expect(actual).toEqual(roles)
  })
  it('retains every declared physical index and foreign-key identity, order and default action', () => {
    const configs = [memberLifecycleEvents, memberTransferEvents, memberIdentityReviewEvents].map(
      getTableConfig,
    )
    const declaredIndexes = [...source.matchAll(
      /CREATE (UNIQUE )?INDEX (\w+) ON public\.(\w+)\(([^)]+)\);/g,
    )].map((m) => ({
      table: m[3], name: m[2], unique: !!m[1], method: 'btree',
      columns: m[4].split(',').map((c) => c.trim()),
    }))
    const indexes = configs.flatMap((c) => c.indexes.map(({ config: i }) => {
      expect(i.where).toBeUndefined()
      expect(i.concurrently).toBeFalsy()
      return {
        table: c.name, name: i.name, unique: i.unique, method: i.method,
        columns: i.columns.map((column) => {
          expect(column).toHaveProperty('name')
          const indexed = column as { name: string; indexConfig?: { order?: string } }
          expect(indexed.indexConfig?.order ?? 'asc').toBe('asc')
          return indexed.name
        }),
      }
    }))
    expect(indexes).toEqual(declaredIndexes)
    expect(indexes).toHaveLength(9)
    const declaredFks = [...source.matchAll(
      /(\w+) uuid NOT NULL CONSTRAINT (\w+) REFERENCES public\.(\w+)\((\w+)\)/g,
    )].map((m) => ({ name: m[2], columns: [m[1]], target: m[3], targetColumns: [m[4]] }))
    const fks = configs.flatMap((c) => c.foreignKeys.map((f) => {
      const r = f.reference()
      expect(f.onDelete ?? 'no action').toBe('no action')
      expect(f.onUpdate ?? 'no action').toBe('no action')
      return {
        name: f.getName(), columns: r.columns.map((x) => x.name),
        target: getTableConfig(r.foreignTable).name,
        targetColumns: r.foreignColumns.map((x) => x.name),
      }
    }))
    expect(fks).toEqual(declaredFks)
    expect(fks).toHaveLength(4)
  })
  it('admits only the complete exact current three-store family and source-owned privileges', () => {
    const result = compiled()
    expect(result.blockers).toEqual([])
    expect(result.rules.filter((r) => r.table.startsWith('ue_member_'))).toHaveLength(3)
    for (const rule of result.rules.filter((r) => r.table.startsWith('ue_member_'))) {
      expect(rule.runtimePrivileges).toEqual(['SELECT', 'INSERT'])
      expect(rule.systemPrivileges).toEqual([])
      expect(rule.status).toBe('COMPLETE')
    }
    expect(
      result.statements.filter((s) => /^GRANT .* ON TABLE public\."ue_member_/s.test(s)),
    ).toHaveLength(6)
    expect(
      result.statements.some((s) => /GRANT (UPDATE|DELETE|TRUNCATE).*ue_member_/s.test(s)),
    ).toBe(false)
  })
  it.each([
    'source',
    'column',
    'fk',
    'runtime',
    'system',
    'partial',
    'canonical',
    'parent',
  ] as const)('refuses changed %s ownership rather than inferring a broader policy', (change) => {
    const p = plan()
    const t = p.tables[0]
    if (change === 'source') t.source = 'unowned/new-model.py'
    if (change === 'column') t.columns[0].notNull = false
    if (change === 'fk')
      t.foreignKeys.push({
        column: 'organization_id',
        table: 'private_parent',
        referencedColumn: 'id',
      })
    if (change === 'runtime')
      t.authority = { ...t.authority!, requiredRuntimePrivileges: ['SELECT', 'INSERT', 'UPDATE'] }
    if (change === 'system') t.authority = { ...t.authority!, requiredSystemPrivileges: ['SELECT'] }
    if (change === 'partial')
      p.tables = p.tables.filter((t) => t.name !== 'ue_member_transfer_events')
    if (change === 'canonical') p.authExecution = undefined
    if (change === 'parent')
      p.tables.find((t) => t.name === 'organizations')!.authority = {
        ...p.tables.find((t) => t.name === 'organizations')!.authority!,
        classification: 'CONTAINED_NO_AUTHORITY',
      }
    expect(() => compileSecurity(p)).toThrow(/UE_V2_MEMBER_LIFECYCLE_/)
  })
  it('does not generalize the multi-party INSERT or hidden-parent exception', () => {
    const p = plan()
    const original = p.tables.find((t) => t.name === 'ue_member_transfer_events')!
    const other = {
      ...structuredClone(original),
      name: 'other_two_party_events',
      source: 'unrelated/source.ts',
      authority: { ...original.authority!, table: 'other_two_party_events' },
    }
    p.tables.push(other)
    expect(memberLifecyclePolicy(other, p.tables, true)).toBeNull()
    const result = compileSecurity(p)
    expect(result.blockers.some((b) => b.table === other.name)).toBe(true)
    expect(
      result.statements.some((s) => s.startsWith('GRANT INSERT') && s.includes(other.name)),
    ).toBe(false)
    const fake = plan()
    fake.tables[1].foreignKeys[0].constraintColumns = [
      { column: 'source_organization_id', referencedColumn: 'id' },
      { column: 'destination_organization_id', referencedColumn: 'id' },
    ]
    expect(() => compileSecurity(fake)).toThrow('SCALAR_FK_REQUIRED')
  })
  it('retains exact four physical FKs,23 checks,nine indexes and immutable4function/6trigger programme', () => {
    expect(
      plan()
        .tables.slice(0, 3)
        .reduce((n, t) => n + t.foreignKeys.length, 0),
    ).toBe(4)
    const configs = [memberLifecycleEvents, memberTransferEvents, memberIdentityReviewEvents].map(
      getTableConfig,
    )
    expect(configs.reduce((n, c) => n + c.checks.length, 0)).toBe(23)
    expect(configs.reduce((n, c) => n + c.indexes.length, 0)).toBe(9)
    expect(MEMBER_LIFECYCLE_GUARDS.references).toEqual([
      {
        path: 'apps/union-eyes/db/migrations-platform/0108_member_lifecycle_facts.sql',
        sha256: createHash('sha256').update(source).digest('hex'),
      },
    ])
    const functions = [
      ...source.matchAll(
        /CREATE FUNCTION public\.(\w+)\(\) RETURNS trigger[\s\S]*? AS \$(\w+)\$([\s\S]*?)\$\2\$/g,
      ),
    ]
    expect(functions).toHaveLength(4)
    expect(MEMBER_LIFECYCLE_GUARDS.functions.map((f) => [f.name, f.body])).toEqual(
      functions.map((m) => [m[1], m[3]]),
    )
    expect(
      MEMBER_LIFECYCLE_GUARDS.functions.every((f) => !f.callable && f.path === 'pg_catalog,public'),
    ).toBe(true)
    const triggers = sourcePhysicalTriggers([MEMBER_LIFECYCLE_GUARDS])
    expect(triggers).toHaveLength(6)
    expect(
      triggers.filter(
        (t) => t.is_constraint && t.tgdeferrable && t.tginitdeferred && t.tgtype === 5,
      ),
    ).toHaveLength(3)
    expect(triggers.filter((t) => !t.is_constraint && t.tgtype === 31)).toHaveLength(3)
    expect(currentEnterpriseWorkflowGuards(plan().tables)).toContain(MEMBER_LIFECYCLE_GUARDS)
    expect(() =>
      currentEnterpriseWorkflowGuards(
        plan().tables.filter((t) => t.name !== 'ue_member_transfer_events'),
      ),
    ).toThrow(/RELATIONS_MISSING/)
  })
})

describe('generated lifecycle SQL policies with controlled canonical ports and real physical FKs', () => {
  let db: PGlite
  beforeAll(async () => {
    db = new PGlite()
    await db.exec(`CREATE ROLE ue_v2_owner NOLOGIN;CREATE ROLE union_eyes_runtime NOLOGIN;CREATE ROLE union_eyes_system NOLOGIN;
   CREATE SCHEMA user_management;CREATE TABLE source_test_members(org uuid,user_id text,role text,member_active boolean,user_active boolean,lifecycle_state text);
   INSERT INTO source_test_members VALUES('${A}','admin-a','admin',true,true,'active'),('${B}','admin-b','admin',true,true,'active'),('${A}','member','member',true,true,'active'),('${A}','other-member','member',true,true,'active'),('${A}','steward','steward',true,true,'active'),('${A}','inactive-steward','steward',false,true,'active'),('${A}','title-only','platform_admin',true,true,'active');
   CREATE FUNCTION user_management.auth_business_org_authorized(row_org uuid,required_roles text[] DEFAULT NULL) RETURNS boolean LANGUAGE sql SECURITY DEFINER AS $$SELECT row_org::text=current_setting('app.current_org_id',true) AND EXISTS(SELECT FROM public.source_test_members m WHERE m.org=row_org AND m.user_id=current_setting('app.current_user_id',true) AND m.member_active AND m.user_active AND m.lifecycle_state='active' AND (required_roles IS NULL OR m.role=ANY(required_roles)))$$;
   CREATE FUNCTION user_management.ue_authority_membership_rows(row_org uuid,people text[]) RETURNS TABLE(user_id text,organization_id uuid,role text,member_active boolean,user_active boolean,lifecycle_state text) LANGUAGE sql SECURITY DEFINER AS $$SELECT m.user_id,m.org,m.role,m.member_active,m.user_active,m.lifecycle_state FROM public.source_test_members m WHERE m.org=row_org AND m.user_id=ANY(people) AND user_management.auth_business_org_authorized(row_org,NULL)$$;
   GRANT USAGE ON SCHEMA user_management TO union_eyes_runtime;
   CREATE TABLE organizations(id uuid PRIMARY KEY);INSERT INTO organizations VALUES('${A}'),('${B}'),('${C}');`)
    const definitions = [...source.matchAll(/CREATE TABLE public\.\w+\s*\([\s\S]*?\n\);/g)]
    expect(definitions).toHaveLength(3)
    for (const [definition] of definitions) await db.exec(definition)
    // Canonical source owns public; physical-FK internal queries must have its
    // real namespace ownership rather than an otherwise unprivileged test owner.
    await db.exec('ALTER SCHEMA public OWNER TO ue_v2_owner')
    await db.exec(compiled().statements.join('\n'))
    await db.exec(
      `ALTER TABLE organizations OWNER TO ue_v2_owner;ALTER TABLE ue_member_lifecycle_events OWNER TO ue_v2_owner;ALTER TABLE ue_member_transfer_events OWNER TO ue_v2_owner;ALTER TABLE ue_member_identity_review_events OWNER TO ue_v2_owner`,
    )
  }, 30000)
  afterAll(async () => {
    await db?.close()
  })
  async function as<T>(user: string, org: string, fn: () => Promise<T>) {
    await db.exec(`SET ROLE union_eyes_runtime`)
    await db.query(
      "SELECT set_config('app.current_user_id',$1,false),set_config('app.current_org_id',$2,false)",
      [user, org],
    )
    try {
      return await fn()
    } finally {
      await db.exec('RESET ROLE')
    }
  }
  const fact = (member: string) =>
    db.query(
      `INSERT INTO ue_member_lifecycle_events(id,organization_id,member_user_id,facet,value,revision,effective_from,review_state,evidence_ref,recorded_by,operation_id)VALUES(gen_random_uuid(),$1,$2,'standing','unknown',1,now(),'requires_review','controlled source','admin-a',gen_random_uuid())`,
      [A, member],
    )
  const transfer = (org: string, action: string, destination = B) =>
    db.query(
      `INSERT INTO ue_member_transfer_events(id,transfer_id,source_organization_id,destination_organization_id,member_user_id,revision,action,effective_from,evidence_ref,consent_evidence_ref,recorded_by,operation_id)VALUES(gen_random_uuid(),gen_random_uuid(),$1,$2,'member',1,$3,now(),'controlled decision','controlled consent',current_setting('app.current_user_id'),gen_random_uuid())`,
      [org, destination, action],
    )
  const review = (origin: string, author: string, revision = 1) =>
    db.query(
      `INSERT INTO ue_member_identity_review_events(id,review_id,organization_id,revision,status,origin,source_system,external_member_id,review_digest,candidate_member_ids,evidence_ref,recorded_by,operation_id)VALUES(gen_random_uuid(),gen_random_uuid(),$1,$2,'opened',$3,'controlled','000123',$4,'{}','controlled source',$5,gen_random_uuid())`,
      [A, revision, origin, 'a'.repeat(64), author],
    )
  it('keeps fact read own/admin, administrative append and canonical inactive/foreign denials', async () => {
    await as('admin-a', A, () => fact('member'))
    expect(
      (
        await as('member', A, () =>
          db.query('SELECT member_user_id FROM ue_member_lifecycle_events'),
        )
      ).rows,
    ).toEqual([{ member_user_id: 'member' }])
    for (const [user, org] of [
      ['other-member', A],
      ['inactive-steward', A],
      ['admin-b', B],
    ])
      expect(
        (await as(user, org, () => db.query('SELECT id FROM ue_member_lifecycle_events'))).rows,
      ).toEqual([])
    await expect(as('member', A, () => fact('member'))).rejects.toMatchObject({ code: '42501' })
  })
  it('permits a source decision about hidden destination without granting parent visibility; real FK still refuses nonexistent destination', async () => {
    expect(
      (await as('admin-a', A, () => db.query('SELECT id FROM organizations WHERE id=$1', [B])))
        .rows,
    ).toEqual([])
    await as('admin-a', A, () => transfer(A, 'requested'))
    await expect(
      as('admin-a', A, () => transfer(A, 'destination_confirmed')),
    ).rejects.toMatchObject({ code: '42501' })
    await expect(as('admin-b', B, () => transfer(A, 'source_reviewed'))).rejects.toMatchObject({
      code: '42501',
    })
    await as('admin-b', B, () => transfer(A, 'destination_confirmed'))
    await as('member', A, () => transfer(A, 'disputed'))
    await expect(as('member', A, () => transfer(A, 'completed'))).rejects.toMatchObject({
      code: '42501',
    })
    await expect(
      as('admin-a', A, () => transfer(A, 'requested', '44444444-4444-4444-8444-444444444444')),
    ).rejects.toMatchObject({ code: '23503' })
  })
  it('confines imported review opening/receipts to same real local staff purpose and leaves resolution administrative', async () => {
    await as('steward', A, () => review('import', 'steward'))
    await as('admin-a', A, () => review('manual', 'admin-a'))
    expect(
      (
        await as('steward', A, () =>
          db.query('SELECT origin,recorded_by FROM ue_member_identity_review_events'),
        )
      ).rows,
    ).toEqual([{ origin: 'import', recorded_by: 'steward' }])
    for (const [user, origin, author, revision] of [
      ['steward', 'manual', 'steward', 1],
      ['steward', 'import', 'admin-a', 1],
      ['steward', 'import', 'steward', 2],
      ['member', 'import', 'member', 1],
      ['title-only', 'import', 'title-only', 1],
      ['inactive-steward', 'import', 'inactive-steward', 1],
    ] as const)
      await expect(as(user, A, () => review(origin, author, revision))).rejects.toMatchObject({
        code: '42501',
      })
  })
  it('retains hidden-parent checks for unrelated runtime rows and denies SYSTEM access', async () => {
    await db.exec(
      `CREATE TABLE ordinary_org_child(id uuid PRIMARY KEY,organization_id uuid NOT NULL,related_org uuid NOT NULL REFERENCES organizations(id));ALTER TABLE ordinary_org_child OWNER TO ue_v2_owner`,
    )
    const p = plan()
    p.tables.push({
      name: 'ordinary_org_child',
      source: 'controlled-unrelated',
      sourceDigest: 'controlled',
      columns: [
        { name: 'id', type: 'uuid', notNull: true },
        { name: 'organization_id', type: 'uuid', notNull: true },
        { name: 'related_org', type: 'uuid', notNull: true },
      ],
      foreignKeys: [{ column: 'related_org', table: 'organizations', referencedColumn: 'id' }],
      authority: {
        table: 'ordinary_org_child',
        classification: 'TENANT_RLS_REQUIRED',
        reason: 'controlled ordinary FK boundary',
        supportingCapability: [],
        requiredRuntimePrivileges: ['SELECT', 'INSERT'],
        requiredSystemPrivileges: [],
        invocationAuthority: 'TENANT_USER',
        dbExecutionPrincipal: 'TENANT_RUNTIME',
        reviewPriority: 'NONE',
      },
    })
    const statements = compileSecurity(p).statements.filter((s) => s.includes('ordinary_org_child'))
    await db.exec(statements.join('\n'))
    await expect(
      as('admin-a', A, () =>
        db.query('INSERT INTO ordinary_org_child VALUES(gen_random_uuid(),$1,$2)', [A, B]),
      ),
    ).rejects.toMatchObject({ code: '42501' })
    await as('admin-a', A, () =>
      db.query('INSERT INTO ordinary_org_child VALUES(gen_random_uuid(),$1,$2)', [A, A]),
    )
    await db.exec('SET ROLE union_eyes_system')
    try {
      await expect(db.query('SELECT id FROM ue_member_transfer_events')).rejects.toMatchObject({
        code: '42501',
      })
    } finally {
      await db.exec('RESET ROLE')
    }
  })
})
