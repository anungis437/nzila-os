/** Component SQL/transaction/crypto proof. Canonical bearer/platform authority is an explicit fixture here. */
import { beforeAll, afterAll, it, expect, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { sql } from 'drizzle-orm'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { RLSTx } from '@/lib/db/with-rls-context'
const control = vi.hoisted(() => ({
  failAudit: false,
  caseCalls: 0,
  caseEffect: 'deny' as 'allow' | 'deny' | 'outage',
  denyAfter: Infinity,
  parentMissing: false,
}))
vi.mock('@/lib/authority/store/route-adapter', async (original) => {
  const actual = await original<typeof import('@/lib/authority/store/route-adapter')>()
  return {
    ...actual,
    decideCase: async (
      _tx: unknown,
      input: { action: string; caseId: string },
      deps: { now: () => Date },
    ) => {
      control.caseCalls++
      if (control.caseEffect === 'outage') throw Error('case authority source outage')
      return {
        effect:
          control.caseEffect === 'allow' && control.caseCalls <= control.denyAfter
            ? 'allow'
            : 'deny',
        action: input.action,
        evaluatedAt: deps.now().toISOString(),
        policyVersion: 'explicit component authority port',
        reasons: [],
        resource: { id: input.caseId },
      }
    },
  }
})
vi.mock('@/lib/procedural-rules/case-source', async () => {
  const { ApiError } = await import('@/lib/api/errors')
  return {
    loadProcedureParentIn: async (
      _tx: unknown,
      organizationId: string,
      id: string,
      kind: string,
    ) => {
      if (control.parentMissing) throw ApiError.notFound('Case')
      return { kind, id, internalId: id, organizationId, governedFormalMirror: false }
    },
  }
})
vi.mock('@/lib/authority/store/read-lock', () => ({ lockAuthorityReadSet: async () => ({}) }))
vi.mock('@/lib/audit/atomic-audit', async () => {
  const { sql } = await import('drizzle-orm')
  const { randomUUID } = await import('node:crypto')
  return {
    persistAtomicAudit: async (
      tx: RLSTx,
      entry: {
        organizationId: string
        userId: string
        action: string
        resourceType: string
        resourceId: string
        details: unknown
      },
    ) => {
      if (control.failAudit) throw Error('injected institution metadata audit outage')
      await tx.execute(
        sql`INSERT INTO audit_logs(id,organization_id,user_id,action,resource_type,resource_id,details,created_at)VALUES(${randomUUID()}::uuid,${entry.organizationId}::uuid,${entry.userId},${entry.action},${entry.resourceType},${entry.resourceId},${JSON.stringify(entry.details)}::jsonb,now())`,
      )
    },
  }
})
import {
  openInstitutionExitIn,
  readInstitutionExitIn,
  assessInstitutionExitIn,
  checkpointInstitutionExitIn,
  cancelInstitutionExitIn,
  recordOwnedDeletionObservationIn,
  observeInstitutionExitCaseIn,
} from '../service'
import {
  createOwnedSyntheticExitTarget,
  verifyOwnedSyntheticDeletion,
} from '../owned-deletion-protocol'
const org: string = randomUUID(),
  foreign = randomUUID(),
  platform = '00000000-0000-0000-0000-000000000000',
  pg = new PGlite(),
  db = drizzle(pg)
const customer = { userId: 'canonical-member', organizationId: org, role: 'member' },
  other = { ...customer, userId: 'other' },
  executive = { userId: 'actual-platform-executive', organizationId: platform, role: 'executive' },
  title = { userId: 'title-only', organizationId: org, role: 'platform_lead' },
  staff = { userId: 'platform-officer', organizationId: platform, role: 'officer' }
async function run<T>(
  who: { userId: string; organizationId: string; role: string },
  fn: (tx: RLSTx) => Promise<T>,
) {
  return db
    .transaction(async (base) => {
      await base.execute(sql.raw('SET LOCAL ROLE union_eyes_runtime'))
      await base.execute(
        sql`SELECT set_config('app.current_user_id',${who.userId},true),set_config('app.current_org_id',${who.organizationId},true),set_config('fixture.canonical_role',${who.role},true),set_config('fixture.verified','true',true)`,
      )
      const tx = new Proxy(base, {
        get(target, key) {
          if (key === 'execute')
            return async (value: Parameters<typeof base.execute>[0]) => {
              const result = await target.execute(value)
              return Array.isArray(result) ? result : result.rows
            }
          const value = Reflect.get(target, key)
          return typeof value === 'function' ? value.bind(target) : value
        },
      }) as unknown as RLSTx
      return fn(tx)
    })
    .catch((error) => {
      throw new Error(causes(error), { cause: error })
    })
}
const input = (target = org) => ({
  operationId: randomUUID(),
  targetOrganizationId: target,
  reason: 'Synthetic metadata protocol',
  declaredObjects: [{ kind: 'primary_case' as const, id: randomUUID() }],
})
const open = (who = customer, target = org) =>
  run(who, (tx) => openInstitutionExitIn(tx, who, input(target)))
const causes = (value: unknown) => {
  let row = value as { message?: string; cause?: unknown } | null,
    text = ''
  for (let n = 0; row && n < 10; n++, row = row.cause as typeof row) text += ' ' + row.message
  return text
}
async function refuse(work: Promise<unknown>, pattern: RegExp) {
  const result = await work.then(
    () => null,
    (e) => e,
  )
  expect(result).not.toBeNull()
  expect(causes(result)).toMatch(pattern)
}
beforeAll(async () => {
  vi.stubEnv('EVIDENCE_SEAL_KEY', 'a'.repeat(64))
  await pg.exec(`CREATE ROLE union_eyes_runtime;CREATE ROLE union_eyes_system;CREATE SCHEMA user_management;GRANT USAGE ON SCHEMA public,user_management TO union_eyes_runtime;
 CREATE TABLE organizations(id uuid PRIMARY KEY);INSERT INTO organizations VALUES('${org}'),('${foreign}'),('${platform}');GRANT SELECT ON organizations TO union_eyes_runtime;
 CREATE TABLE audit_logs(id uuid PRIMARY KEY,organization_id uuid,user_id text,action text,resource_type text,resource_id text,details jsonb,created_at timestamptz);GRANT SELECT,INSERT ON audit_logs TO union_eyes_runtime;
 CREATE TABLE ue_authority_mandates(id uuid PRIMARY KEY,organization_id uuid,principal_user_id text,kind text,status text,revoked_at timestamptz,effective_at timestamptz,expires_at timestamptz,powers text[],requires_acceptance boolean);
 CREATE TABLE ue_authority_acceptances(organization_id uuid,instrument_type text,instrument_id uuid,accepted_by text,accepted_at timestamptz);GRANT SELECT ON ue_authority_mandates,ue_authority_acceptances TO union_eyes_runtime;
 CREATE TABLE claims(id uuid PRIMARY KEY,claim_id uuid,organization_id uuid);
 CREATE TABLE ue_authority_delegations(organization_id uuid,delegate_user_id text,delegator_user_id text,status text,revoked_at timestamptz);GRANT SELECT ON claims,ue_authority_delegations TO union_eyes_runtime;
 CREATE FUNCTION user_management.auth_business_org_authorized(target uuid,roles text[]) RETURNS boolean LANGUAGE sql AS $$SELECT current_setting('fixture.verified',true)='true' AND target=NULLIF(current_setting('app.current_org_id',true),'')::uuid AND (roles IS NULL OR current_setting('fixture.canonical_role',true)=ANY(roles))$$;
 CREATE FUNCTION public.ue_case_domain_row_current(value xid) RETURNS boolean LANGUAGE sql AS $$SELECT value::text::bigint=(txid_current()%4294967296)$$;`)
  await pg.exec(
    readFileSync(
      new URL(
        '../../../db/migrations-platform/0119_institution_exit_metadata_protocol.sql',
        import.meta.url,
      ),
      'utf8',
    ),
  )
  await pg.exec(
    readFileSync(
      new URL(
        '../../../db/migrations-cache/0085_institution_exit_metadata_rls_closure.sql',
        import.meta.url,
      ),
      'utf8',
    ),
  )
}, 30000)
afterAll(async () => {
  await pg.close()
  vi.unstubAllEnvs()
})
it('records own declared scope but never certifies inventory completeness, adopted policy, transfer or deletion', async () => {
  const r = await open()
  expect(r.status).toBe('blocked')
  expect(r.coverage).toBe('unknown')
  expect(r.organizationComplete).toBe(false)
  const result = await run(customer, (tx) =>
    assessInstitutionExitIn(tx, customer, r.id, { operationId: randomUUID() }),
  )
  expect(result.receipts).toHaveLength(1)
  expect(result.blockers).toHaveLength(6)
  expect(result.liveDeletion).toBe('disabled')
  await refuse(
    run(other, (tx) => readInstitutionExitIn(tx, other, r.id)),
    /not_found/,
  )
})
it('seals only typed declared-case authority observations and returns exact retries without a new authority token', async () => {
  const caseId = randomUUID()
  await pg.exec(`INSERT INTO claims VALUES('${caseId}','${caseId}','${org}')`)
  const body = { ...input(), declaredObjects: [{ kind: 'primary_case', id: caseId }] },
    row = await run(customer, (tx) => openInstitutionExitIn(tx, customer, body)),
    operation = { operationId: randomUUID(), kind: 'primary_case', id: caseId }
  control.caseEffect = 'allow'
  control.caseCalls = 0
  control.denyAfter = Infinity
  try {
    const result = await run(customer, (tx) =>
      observeInstitutionExitCaseIn(tx, customer, row.id, operation),
    )
    expect(result.receipts[0].observation).toMatchObject({
      kind: 'case_authority_observation',
      authority: 'present_at_checked_instant',
      contentExported: false,
      currentContentAuthority: 'must_recheck',
      sourceVersionSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    const calls = control.caseCalls
    expect(
      (await run(customer, (tx) => observeInstitutionExitCaseIn(tx, customer, row.id, operation)))
        .receipts,
    ).toHaveLength(1)
    expect(control.caseCalls).toBe(calls)
  } finally {
    control.caseEffect = 'deny'
  }
  await refuse(
    run(customer, (tx) =>
      observeInstitutionExitCaseIn(tx, customer, row.id, { ...operation, id: randomUUID() }),
    ),
    /scope_denied/,
  )
})
it('collapses denied and unavailable sources, and rolls receipt+audit back on authority drift or source outage', async () => {
  const caseId = randomUUID()
  await pg.exec(`INSERT INTO claims VALUES('${caseId}','${caseId}','${org}')`)
  const row = await run(customer, (tx) =>
      openInstitutionExitIn(tx, customer, {
        ...input(),
        declaredObjects: [{ kind: 'primary_case', id: caseId }],
      }),
    ),
    call = () =>
      run(customer, (tx) =>
        observeInstitutionExitCaseIn(tx, customer, row.id, {
          operationId: randomUUID(),
          kind: 'primary_case',
          id: caseId,
        }),
      )
  control.caseEffect = 'deny'
  expect((await call()).receipts[0].observation).toMatchObject({
    authority: 'not_available',
    sourceBindingSha256: null,
    sourceVersionSha256: null,
    decisionSha256: null,
  })
  control.caseEffect = 'allow'
  control.caseCalls = 0
  control.denyAfter = 3
  try {
    await refuse(call(), /conflict/)
    expect(
      (await run(customer, (tx) => readInstitutionExitIn(tx, customer, row.id))).receipts,
    ).toHaveLength(1)
  } finally {
    control.denyAfter = Infinity
    control.caseEffect = 'outage'
  }
  try {
    await refuse(call(), /case authority source outage/)
    expect(
      (await run(customer, (tx) => readInstitutionExitIn(tx, customer, row.id))).receipts,
    ).toHaveLength(1)
  } finally {
    control.caseEffect = 'deny'
  }
})
it('requires real platform-scoped executive/accepted action mandate, never a customer title or an unaccepted mandate', async () => {
  await refuse(open(title, foreign), /scope_denied/)
  await refuse(open(staff, foreign), /scope_denied/)
  expect((await open(executive, foreign)).targetOrganizationId).toBe(foreign)
  const mandate = randomUUID()
  await pg.exec(
    `INSERT INTO ue_authority_mandates VALUES('${mandate}','${platform}','${staff.userId}','platform_staff','active',NULL,now()-interval '1 minute',now()+interval '1 hour',ARRAY['platform.organization.manage'],true)`,
  )
  await refuse(open(staff, foreign), /scope_denied/)
  await pg.exec(
    `INSERT INTO ue_authority_acceptances VALUES('${platform}','mandate','${mandate}','${staff.userId}',now())`,
  )
  expect((await open(staff, foreign)).status).toBe('blocked')
  await pg.exec(`UPDATE ue_authority_mandates SET revoked_at=now() WHERE id='${mandate}'`)
  await refuse(open(staff, foreign), /scope_denied/)
})
it('resumes exact operation checkpoints and rejects same nonce with another scope', async () => {
  const body = input(),
    a = await run(customer, (tx) => openInstitutionExitIn(tx, customer, body)),
    b = await run(customer, (tx) => openInstitutionExitIn(tx, customer, body))
  expect(a.id).toBe(b.id)
  await refuse(
    run(customer, (tx) =>
      openInstitutionExitIn(tx, customer, { ...body, reason: 'Another request' }),
    ),
    /conflict/,
  )
  const operationId = randomUUID()
  await run(customer, (tx) => checkpointInstitutionExitIn(tx, customer, a.id, { operationId }))
  const again = await run(customer, (tx) =>
    checkpointInstitutionExitIn(tx, customer, a.id, { operationId }),
  )
  expect(again.receipts).toHaveLength(1)
  expect((await run(customer, (tx) => cancelInstitutionExitIn(tx, customer, a.id))).status).toBe(
    'cancelled',
  )
  await refuse(
    run(customer, (tx) =>
      assessInstitutionExitIn(tx, customer, a.id, { operationId: randomUUID() }),
    ),
    /conflict/,
  )
})
it('rolls metadata and receipts back when mandatory audit cannot commit', async () => {
  const body = input()
  control.failAudit = true
  try {
    await refuse(
      run(customer, (tx) => openInstitutionExitIn(tx, customer, body)),
      /injected institution metadata audit outage/,
    )
  } finally {
    control.failAudit = false
  }
  expect(
    (
      await pg.query<{ count: number }>(
        `SELECT count(*)::int count FROM ue_institution_exit_requests WHERE operation_id='${body.operationId}'`,
      )
    ).rows[0].count,
  ).toBe(0)
  const r = await open()
  control.failAudit = true
  try {
    await refuse(
      run(customer, (tx) =>
        assessInstitutionExitIn(tx, customer, r.id, { operationId: randomUUID() }),
      ),
      /injected institution metadata audit outage/,
    )
  } finally {
    control.failAudit = false
  }
  expect(
    (await run(customer, (tx) => readInstitutionExitIn(tx, customer, r.id))).receipts,
  ).toHaveLength(0)
})
it('couples raw genesis to actual same-transaction audit and retains protocol/audit rows', async () => {
  const id = randomUUID()
  await refuse(
    run(customer, (tx) =>
      tx.execute(
        sql`INSERT INTO ue_institution_exit_requests(id,organization_id,user_id,target_organization_id,operation_id,purpose,reason,declared_objects,phase,created_at,updated_at) VALUES(${id}::uuid,${org}::uuid,${customer.userId},${org}::uuid,${randomUUID()}::uuid,'ue_institution_exit_metadata_v1','No audit','[]'::jsonb,'open',now(),now())`,
      ),
    ),
    /INSTITUTION_EXIT_MANDATORY_ATOMIC_AUDIT_REQUIRED/,
  )
  const r = await open()
  await run(customer, (tx) =>
    assessInstitutionExitIn(tx, customer, r.id, { operationId: randomUUID() }),
  )
  await refuse(
    run(customer, (tx) =>
      tx.execute(sql`DELETE FROM ue_institution_exit_receipts WHERE request_id=${r.id}::uuid`),
    ),
    /permission denied|INSTITUTION_EXIT_RECORD_RETAINED/,
  )
  await refuse(
    run(customer, (tx) =>
      tx.execute(
        sql`UPDATE ue_institution_exit_receipts SET proof=${'f'.repeat(64)} WHERE request_id=${r.id}::uuid`,
      ),
    ),
    /permission denied|INSTITUTION_EXIT_RECORD_RETAINED/,
  )
})
it('durably records owned conditional deletion uncertainty and exact retry without promoting tenant erasure', async () => {
  const r = await open(),
    fixture = await createOwnedSyntheticExitTarget({ ...customer, requestId: r.id })
  try {
    const object = await fixture.createObject(Buffer.from('Owned synthetic object only')),
      plan = {
        objectId: object.objectId,
        expectedETag: object.etag,
        deletionOperationId: randomUUID(),
        attempt: 1,
      }
    fixture.loseNextDeleteAcknowledgement()
    const record = async (observation: Parameters<typeof recordOwnedDeletionObservationIn>[3]) =>
      run(customer, (tx) => recordOwnedDeletionObservationIn(tx, customer, r.id, observation))
    expect(await verifyOwnedSyntheticDeletion(fixture.target, plan, record)).toBe('uncertain')
    let view = await run(customer, (tx) => readInstitutionExitIn(tx, customer, r.id))
    expect(view.receipts).toHaveLength(2)
    expect(
      await verifyOwnedSyntheticDeletion(fixture.target, { ...plan, attempt: 2 }, record),
    ).toBe('verified_absent')
    view = await run(customer, (tx) => readInstitutionExitIn(tx, customer, r.id))
    expect(view.receipts).toHaveLength(4)
    expect(view.status).toBe('blocked')
    expect(view.organizationComplete).toBe(false)
    expect(view.liveDeletion).toBe('disabled')
    await refuse(
      run(customer, (tx) =>
        recordOwnedDeletionObservationIn(
          tx,
          customer,
          r.id,
          {} as Parameters<typeof recordOwnedDeletionObservationIn>[3],
        ),
      ),
      /OWNED_SYNTHETIC_OBSERVATION_REQUIRED/,
    )
  } finally {
    await fixture.dispose()
  }
})
