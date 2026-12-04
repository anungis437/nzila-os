import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import {
  forwardDataCompatibilityProbes, runForwardDataCompatibilityProbes, assertForwardDataCompatible, countForwardDataViolations,
} from '../../../../tooling/scripts/lib/ue-v2-forward-data-preflight'

// The restored platform 0048/0050/0058 rules, in the form pg_dump emits them for the forward bundle.
const statements = [
  { phase: 'inline-check', object: 'public.sso_providers.sso_providers_provider_type_check', sql: `ALTER TABLE "public"."sso_providers" ADD CONSTRAINT "sso_providers_provider_type_check" CHECK (((provider_type)::text = ANY ((ARRAY['saml'::character varying, 'oidc'::character varying])::text[])))` },
  { phase: 'inline-check', object: 'public.scim_configurations.scim_configurations_token_hash_check', sql: `ALTER TABLE "public"."scim_configurations" ADD CONSTRAINT "scim_configurations_token_hash_check" CHECK (((token_hash IS NULL) OR ((token_hash)::text ~ '^[0-9a-f]{64}$'::text)))` },
  { phase: 'index', object: 'public.scim_configurations_token_hash_uq', sql: 'CREATE UNIQUE INDEX scim_configurations_token_hash_uq ON public.scim_configurations USING btree (token_hash) WHERE (token_hash IS NOT NULL);' },
  { phase: 'index', object: 'public.scim_configurations_organization_uq', sql: 'CREATE UNIQUE INDEX scim_configurations_organization_uq ON public.scim_configurations USING btree (organization_id);' },
  { phase: 'inline-check', object: 'public.satisfaction_surveys.satisfaction_surveys_anonymous_unlinked_check', sql: `ALTER TABLE "public"."satisfaction_surveys" ADD CONSTRAINT "satisfaction_surveys_anonymous_unlinked_check" CHECK (((NOT ((is_anonymous IS TRUE) AND (status = 'completed'::text))) OR ((member_id IS NULL) AND (claim_id IS NULL))))` },
  { phase: 'fk constraint', object: 'public.pilot_fixture_rows.pilot_fixture_rows_organization_id_organizations_id_fk', sql: 'ALTER TABLE ONLY public.pilot_fixture_rows\n    ADD CONSTRAINT pilot_fixture_rows_organization_id_organizations_id_fk FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;' },
  { phase: 'inline-check', object: 'public.pilot_fixture_rows.pilot_fixture_rows_type_check', sql: `ALTER TABLE "public"."pilot_fixture_rows" ADD CONSTRAINT "pilot_fixture_rows_type_check" CHECK (((resource_type)::text = ANY ((ARRAY['organization'::character varying, 'organization_member'::character varying, 'grievance'::character varying])::text[])))` },
  { phase: 'index', object: 'public.pilot_fixture_rows_org_source_idx', sql: 'CREATE INDEX pilot_fixture_rows_org_source_idx ON public.pilot_fixture_rows USING btree (organization_id, fixture_source);' },
  { phase: 'constraint', object: 'public.brand_new.brand_new_pkey', sql: 'ALTER TABLE ONLY public.brand_new\n    ADD CONSTRAINT brand_new_pkey PRIMARY KEY (id);' },
  { phase: 'constraint', object: 'public.pilot_fixture_rows.pilot_fixture_rows_marker_check', sql: `ALTER TABLE ONLY public.pilot_fixture_rows ADD CONSTRAINT pilot_fixture_rows_marker_check CHECK (((resource_type)::text <> 'organization'::text)) NOT VALID;` },
]
const existing = ['organizations', 'sso_providers', 'scim_configurations', 'satisfaction_surveys', 'pilot_fixture_rows']
const bundle = { before: existing.map(t => ({ kind: 'relation', id: `public.${t}` })), statements }
const hash = (c: string) => c.repeat(64)

let pg: PGlite
const client = { query: async (sql: string) => ({ rows: (await pg.query<Record<string, unknown>>(sql)).rows }) }
// The executor counts inside its own locked transaction, which is always refused or committed by its caller.
const assess = async () => {
  await pg.exec('BEGIN')
  try { return await runForwardDataCompatibilityProbes(client, await forwardDataCompatibilityProbes(bundle)) }
  finally { await pg.exec('ROLLBACK') }
}
const forced = async () => (await pg.query<{ force: boolean }>(`SELECT relforcerowsecurity AS force FROM pg_class WHERE relname='scim_configurations'`)).rows[0].force

beforeAll(async () => {
  pg = new PGlite()
  await pg.exec(`
    CREATE TABLE organizations(id uuid PRIMARY KEY);
    CREATE TABLE sso_providers(id serial PRIMARY KEY, provider_type varchar(20));
    CREATE TABLE scim_configurations(id serial PRIMARY KEY, organization_id uuid NOT NULL, token_hash varchar(128));
    CREATE TABLE satisfaction_surveys(id serial PRIMARY KEY, is_anonymous boolean, status text, member_id text, claim_id uuid);
    CREATE TABLE pilot_fixture_rows(id serial PRIMARY KEY, organization_id uuid NOT NULL, resource_type varchar(40) NOT NULL, resource_id uuid NOT NULL, fixture_source text);
    -- A forced policy that hides every row from its own non-superuser owner must not hide a violation.
    CREATE ROLE ue_v2_owner NOLOGIN;
    ALTER TABLE scim_configurations OWNER TO ue_v2_owner;
    ALTER TABLE scim_configurations ENABLE ROW LEVEL SECURITY;
    ALTER TABLE scim_configurations FORCE ROW LEVEL SECURITY;
    CREATE POLICY hide_all ON scim_configurations USING (false);
    -- A rule whose two tables have owners that cannot read each other.
    CREATE ROLE ue_retained_owner NOLOGIN;
    CREATE TABLE retained_parents(id uuid PRIMARY KEY);
    ALTER TABLE retained_parents OWNER TO ue_retained_owner;
    CREATE TABLE owner_children(id serial PRIMARY KEY, parent_id uuid);
    ALTER TABLE owner_children OWNER TO ue_v2_owner;
    INSERT INTO organizations VALUES ('11111111-1111-4111-8111-111111111111'),('22222222-2222-4222-8222-222222222222');
  `)
})
afterAll(async () => { await pg?.close() })

describe('forward upgrade data compatibility preflight', () => {
  it('probes only validating rules added to tables that already exist, skipping NOT VALID and plain indexes', async () => {
    const probes = await forwardDataCompatibilityProbes(bundle)
    expect(probes.map(p => [p.object, p.rule])).toEqual([
      ['public.sso_providers.sso_providers_provider_type_check', 'check'],
      ['public.scim_configurations.scim_configurations_token_hash_check', 'check'],
      ['public.scim_configurations_token_hash_uq', 'unique-index'],
      ['public.scim_configurations_organization_uq', 'unique-index'],
      ['public.satisfaction_surveys.satisfaction_surveys_anonymous_unlinked_check', 'check'],
      ['public.pilot_fixture_rows.pilot_fixture_rows_organization_id_organizations_id_fk', 'foreign-key'],
      ['public.pilot_fixture_rows.pilot_fixture_rows_type_check', 'check'],
    ])
  })

  it('admits compatible retained data with every count zero', async () => {
    await pg.exec(`
      INSERT INTO sso_providers(provider_type) VALUES ('saml'),('oidc'),(NULL);
      INSERT INTO scim_configurations(organization_id,token_hash) VALUES ('11111111-1111-4111-8111-111111111111','${hash('a')}'),('22222222-2222-4222-8222-222222222222',NULL);
      INSERT INTO satisfaction_surveys(is_anonymous,status,member_id,claim_id) VALUES (true,'completed',NULL,NULL),(false,'completed','m1',gen_random_uuid()),(true,'pending','m2',NULL);
      INSERT INTO pilot_fixture_rows(organization_id,resource_type,resource_id) VALUES ('11111111-1111-4111-8111-111111111111','organization','11111111-1111-4111-8111-111111111111');
    `)
    const findings = await assess()
    expect(findings.every(f => f.violatingRows === 0)).toBe(true)
    expect(() => assertForwardDataCompatible(findings)).not.toThrow()
    expect(await forced()).toBe(true)
  })

  it('counts each incompatible family without revealing a value and refuses the upgrade', async () => {
    await pg.exec(`
      INSERT INTO sso_providers(provider_type) VALUES ('ldap');
      INSERT INTO scim_configurations(organization_id,token_hash) VALUES ('11111111-1111-4111-8111-111111111111','${hash('a')}'),('22222222-2222-4222-8222-222222222222','plain-secret-token');
      INSERT INTO satisfaction_surveys(is_anonymous,status,member_id,claim_id) VALUES (true,'completed','m3',NULL);
      INSERT INTO pilot_fixture_rows(organization_id,resource_type,resource_id) VALUES ('33333333-3333-4333-8333-333333333333','grievance',gen_random_uuid()),('11111111-1111-4111-8111-111111111111','invoice',gen_random_uuid());
    `)
    const findings = await assess()
    const counts = Object.fromEntries(findings.map(f => [f.object, f.violatingRows]))
    expect(counts).toEqual({
      'public.sso_providers.sso_providers_provider_type_check': 1,
      'public.scim_configurations.scim_configurations_token_hash_check': 1,
      'public.scim_configurations_token_hash_uq': 1,
      'public.scim_configurations_organization_uq': 2,
      'public.satisfaction_surveys.satisfaction_surveys_anonymous_unlinked_check': 1,
      'public.pilot_fixture_rows.pilot_fixture_rows_organization_id_organizations_id_fk': 1,
      'public.pilot_fixture_rows.pilot_fixture_rows_type_check': 1,
    })
    let message = ''
    try { assertForwardDataCompatible(findings) } catch (error) { message = (error as Error).message }
    expect(message).toMatch(/^UE_UPGRADE_DATA_INCOMPATIBLE:/)
    expect(message).not.toMatch(/plain-secret-token|ldap|invoice|m3|33333333/)
    expect(JSON.parse(message.slice('UE_UPGRADE_DATA_INCOMPATIBLE:'.length))).toHaveLength(7)
    expect(await forced()).toBe(true)
  })

  it('agrees with PostgreSQL: each counted rule really fails, and a rule counted clean really applies', async () => {
    for (const statement of statements.slice(0, 7)) {
      await pg.exec('BEGIN')
      const outcome = await pg.exec(statement.sql).then(() => 'applied', () => 'refused')
      await pg.exec('ROLLBACK')
      expect([statement.object, outcome]).toEqual([statement.object, 'refused'])
    }
    await pg.exec(`DELETE FROM sso_providers WHERE provider_type='ldap'`)
    const findings = await assess()
    expect(findings.find(f => f.object.endsWith('provider_type_check'))?.violatingRows).toBe(0)
    await pg.exec('BEGIN')
    await expect(pg.exec(statements[0].sql)).resolves.toBeDefined()
    await pg.exec('ROLLBACK')
  })

  it('hands a rule no single owner can read back to PostgreSQL validation, and refuses unfaithful key shapes', async () => {
    const [probe] = await forwardDataCompatibilityProbes({
      before: [{ kind: 'relation', id: 'public.owner_children' }, { kind: 'relation', id: 'public.retained_parents' }],
      statements: [{ phase: 'fk constraint', object: 'public.owner_children.owner_children_parent_fk', sql: 'ALTER TABLE ONLY public.owner_children\n    ADD CONSTRAINT owner_children_parent_fk FOREIGN KEY (parent_id) REFERENCES public.retained_parents(id);' }],
    })
    expect(probe.relations).toEqual(['public.owner_children', 'public.retained_parents'])
    await pg.exec('BEGIN')
    try {
      expect(await countForwardDataViolations(client, probe)).toBe('UNCOUNTABLE')
      // The savepoint kept the transaction usable.
      expect((await pg.query<{ n: number }>('SELECT 1 AS n')).rows).toEqual([{ n: 1 }])
    } finally { await pg.exec('ROLLBACK') }
    await expect(forwardDataCompatibilityProbes({ before: bundle.before, statements: [
      { phase: 'index', object: 'public.x', sql: 'CREATE UNIQUE INDEX x ON public.scim_configurations USING btree (token_hash text_pattern_ops);' },
    ] })).rejects.toThrow('UE_UPGRADE_DATA_PREFLIGHT_INDEX_KEY_REFUSED')
  })
})
