import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { sourceIndexSemantics, currentUniqueConstraintIndexes,
  classifySupplementalIndex, omitRedundantCurrentNonuniqueStatements } from './current-index-semantics'
import { collectCurrentUniqueCallerClosure, implicitCurrentUniqueBaseline,
  type CurrentUniqueCallerClosure } from './current-unique-caller-contract'

const one = async (sql: string) => (await sourceIndexSemantics([sql]))[0]
const temporaryRoots: string[] = []
afterEach(() => { for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true }) })
const closure = (text = 'export const currentCaller = true', filename = 'caller.ts'): CurrentUniqueCallerClosure => {
  const root = mkdtempSync(path.join(tmpdir(), 'ue-source-unique-control-')); temporaryRoots.push(root)
  mkdirSync(path.join(root, 'apps/union-eyes/lib'), { recursive: true }); mkdirSync(path.join(root, 'packages'))
  writeFileSync(path.join(root, 'apps/union-eyes/lib', filename), text)
  return collectCurrentUniqueCallerClosure(root)
}
const model = { table: 'example', source: 'apps/union-eyes/backend/example/models.py',
  sourceDigest: 'a'.repeat(64), columns: [{ name: 'slug', unique: true }] }
const declaration = { name: 'example_slug_unique', columns: ['slug'] }

describe('complete prospective source index semantics', () => {
  it('compares different names and quoted/public qualification using the PostgreSQL grammar', async () => {
    const canonical = await sourceIndexSemantics(['CREATE INDEX a ON example(slug)'])
    expect(classifySupplementalIndex(canonical, await one('CREATE INDEX "b" ON public."example" ("slug")')).disposition)
      .toBe('REDUNDANT_NONUNIQUE_SUPPLEMENTAL')
  })
  it('settles the actual Django/Drizzle provider-event predicate without changing its partial unique contract', async () => {
    const canonical = await sourceIndexSemantics(['CREATE UNIQUE INDEX notification_delivery_log_provider_event_uidx ON public.notification_delivery_log(external_event_id,event) WHERE external_event_id IS NOT NULL'])
    const caller = await one('CREATE UNIQUE INDEX notification_delivery_log_provider_event_uidx ON public.notification_delivery_log(external_event_id,event) WHERE notification_delivery_log.external_event_id IS NOT NULL')
    expect(classifySupplementalIndex(canonical, caller).disposition).toBe('SAME_IDENTITY_EQUIVALENT')
    expect(caller.unique).toBe(true)
  })
  it('normalizes exact local table/schema column qualification inside nested expressions and predicates', async () => {
    const canonical = await sourceIndexSemantics(['CREATE INDEX a ON public.example(lower(slug)) WHERE slug IS NOT NULL'])
    for (const qualifier of ['example', 'public.example'])
      expect(classifySupplementalIndex(canonical, await one(`CREATE INDEX b ON public.example(lower(${qualifier}.slug)) WHERE ${qualifier}.slug IS NOT NULL`)).disposition)
        .toBe('REDUNDANT_NONUNIQUE_SUPPLEMENTAL')
  })
  it('keeps different schema/table and composite-field references fail closed for the same identity', async () => {
    const canonical = await sourceIndexSemantics(['CREATE INDEX a ON public.example(slug) WHERE slug IS NOT NULL'])
    for (const reference of ['other.slug', 'other.example.slug', 'public.other.slug', 'payload.slug', 'public.example.payload.slug']) {
      const caller = await one(`CREATE INDEX a ON public.example(slug) WHERE ${reference} IS NOT NULL`)
      expect(() => classifySupplementalIndex(canonical, caller)).toThrow('UE_V2_INDEX_SAME_IDENTITY_SEMANTIC_CONFLICT')
    }
  })
  it('preserves a changed partial predicate, local column, NULL test and expression even when qualified', async () => {
    const canonical = await sourceIndexSemantics(['CREATE UNIQUE INDEX a ON public.example(slug) WHERE slug IS NOT NULL'])
    for (const predicate of ['example.id IS NOT NULL', 'example.slug IS NULL', "lower(example.slug) = 'active'", 'example.slug IS NOT NULL AND example.id IS NOT NULL']) {
      const caller = await one(`CREATE UNIQUE INDEX a ON public.example(slug) WHERE ${predicate}`)
      expect(() => classifySupplementalIndex(canonical, caller)).toThrow('UE_V2_INDEX_SAME_IDENTITY_SEMANTIC_CONFLICT')
    }
  })
  it('preserves quoted identifier case and qualification in operator class, collation and index storage semantics', async () => {
    const canonical = await sourceIndexSemantics(['CREATE INDEX a ON public."Example"(slug) WHERE slug IS NOT NULL'])
    expect(classifySupplementalIndex(canonical, await one('CREATE INDEX b ON public."Example"(slug) WHERE "Example".slug IS NOT NULL')).disposition)
      .toBe('REDUNDANT_NONUNIQUE_SUPPLEMENTAL')
    for (const sql of ['CREATE INDEX a ON public."Example"(slug) WHERE example.slug IS NOT NULL',
      'CREATE INDEX a ON public."Example"(slug text_pattern_ops) WHERE "Example".slug IS NOT NULL',
      'CREATE INDEX a ON public."Example"(slug COLLATE "C") WHERE "Example".slug IS NOT NULL',
      'CREATE INDEX a ON public."Example"(slug) WITH(fillfactor=80) WHERE "Example".slug IS NOT NULL']) {
      const caller = await one(sql)
      expect(() => classifySupplementalIndex(canonical, caller)).toThrow('UE_V2_INDEX_SAME_IDENTITY_SEMANTIC_CONFLICT')
    }
  })
  it('retains unique, namespace, predicate, expression, INCLUDE, key order, operator class, collation, ordering and NULL placement differences', async () => {
    const canonical = await sourceIndexSemantics(['CREATE INDEX a ON example(slug,id)'])
    const variants = ['CREATE UNIQUE INDEX b ON example(slug,id)',
      'CREATE INDEX b ON other.example(slug,id)',
      'CREATE INDEX b ON example(slug,id) WHERE id IS NOT NULL',
      'CREATE INDEX b ON example(lower(slug),id)',
      'CREATE INDEX b ON example(slug,id) INCLUDE(extra)',
      'CREATE INDEX b ON example(id,slug)',
      'CREATE INDEX b ON example(slug text_pattern_ops,id)',
      'CREATE INDEX b ON example(slug COLLATE "C",id)',
      'CREATE INDEX b ON example(slug DESC,id)',
      'CREATE INDEX b ON example(slug NULLS FIRST,id)',
      'CREATE INDEX b ON example USING hash(slug,id)',
      'CREATE INDEX b ON example(slug,id) WITH(fillfactor=80)',
      'CREATE INDEX b ON example(slug,id) TABLESPACE other_space']
    for (const variant of variants)
      expect(classifySupplementalIndex(canonical, await one(variant)).disposition, variant).toBe('RETAIN_SUPPLEMENTAL')
  })
  it('fails a same physical identity whose structural meaning changed', async () => {
    const canonical = await sourceIndexSemantics(['CREATE INDEX a ON example(slug)'])
    expect(() => classifySupplementalIndex(canonical, { ...canonical[0], semantics: { changed: true } }))
      .toThrow('UE_V2_INDEX_SAME_IDENTITY_SEMANTIC_CONFLICT')
    await expect(sourceIndexSemantics(['CREATE INDEX a ON example(slug)', 'CREATE INDEX a ON example(id)']))
      .rejects.toThrow('UE_V2_INDEX_SOURCE_DUPLICATE_IDENTITY')
  })
  it('keeps differently named standalone unique index contracts', async () => {
    const canonical = await sourceIndexSemantics(['CREATE UNIQUE INDEX a ON example(slug)'])
    expect(classifySupplementalIndex(canonical, await one('CREATE UNIQUE INDEX b ON example(slug)')).disposition)
      .toBe('RETAIN_SUPPLEMENTAL')
  })
  it('recognizes retained current source immediate UNIQUE arbiters while preserving NULL semantics', async () => {
    const canonical = await currentUniqueConstraintIndexes(['CREATE TABLE public.example(slug text UNIQUE)'])
    expect(canonical.map(index => index.identity)).toEqual(['public.example_slug_key'])
    expect(classifySupplementalIndex(canonical, await one('CREATE UNIQUE INDEX b ON example(slug)')).disposition)
      .toBe('REDUNDANT_UNIQUE_SUPPLEMENTAL')
    expect(classifySupplementalIndex(canonical, await one('CREATE UNIQUE INDEX b ON example(slug) NULLS NOT DISTINCT')).disposition)
      .toBe('RETAIN_SUPPLEMENTAL')
  })
  it('does not infer immediate arbiters from deferred, named-index, INCLUDE or extended constraint semantics', async () => {
    expect(await currentUniqueConstraintIndexes(['CREATE TABLE example(slug text, CONSTRAINT deferred UNIQUE(slug) DEFERRABLE INITIALLY DEFERRED)']))
      .toEqual([])
    expect(await currentUniqueConstraintIndexes(['CREATE TABLE example(slug text, extra text, UNIQUE(slug) INCLUDE(extra))']))
      .toEqual([])
  })
  it('omits only later nonunique source aliases and preserves all other source units and dependency order', async () => {
    const statements = [
      { canonicalId: 'table', sql: 'CREATE TABLE example(slug text UNIQUE)' },
      { canonicalId: 'first', sql: 'CREATE INDEX first ON example(slug)' },
      { canonicalId: 'alias', sql: 'CREATE INDEX alias ON example(slug)' },
      { canonicalId: 'unique', sql: 'CREATE UNIQUE INDEX other ON example(slug)' },
      { canonicalId: 'alter', sql: 'ALTER TABLE example ADD CONSTRAINT ordinary UNIQUE(slug)' },
    ]
    const result = await omitRedundantCurrentNonuniqueStatements(statements)
    expect(result.statements.map(statement => statement.canonicalId)).toEqual(['table', 'first', 'unique', 'alter'])
    expect(result.omitted.map(omission => [omission.omitted.canonicalId, omission.retained.canonicalId]))
      .toEqual([['alias', 'first']])
    await expect(omitRedundantCurrentNonuniqueStatements([{ canonicalId: 'ambiguous', sql: 'SELECT 1; SELECT 2' }]))
      .rejects.toThrow('UE_V2_INDEX_SINGLE_SOURCE_STATEMENT_REQUIRED')
  })
})

describe('source-owned implicit UNIQUE baseline and named caller contracts', () => {
  it('keeps the Django implicit arbiter and omits an ordinary redundant declaration only with a bound caller census', async () => {
    const canonical = await currentUniqueConstraintIndexes(['CREATE TABLE example(slug text UNIQUE)'])
    expect(await implicitCurrentUniqueBaseline(model, declaration, canonical, closure())).toMatchObject({
      disposition: 'OMIT_REDUNDANT_IMPLICIT_UNIQUE', owner: 'public.example_slug_key' })
    for (const [text, filename] of [
      ["import { unique } from 'drizzle-orm/pg-core'; const definition = unique('example_slug_unique').on(table.slug)", 'schema.ts'],
      ['CREATE TABLE example(slug text, CONSTRAINT example_slug_unique UNIQUE(slug))', 'snapshot.sql'],
      ['/* Disabled historical declaration: CREATE TABLE example(slug text, CONSTRAINT example_slug_unique UNIQUE(slug)); */', 'disabled.sql'],
    ]) {
      const result = await implicitCurrentUniqueBaseline(model, declaration, canonical, closure(text, filename))
      expect(result.disposition).toBe('OMIT_REDUNDANT_IMPLICIT_UNIQUE')
      expect(result.nonConsumerReferences).toHaveLength(1)
    }
    for (const text of [
      "const unique = (name: string) => ({on: () => name}); unique('example_slug_unique').on()",
      "import { unique } from 'drizzle-orm/pg-core'; function f(unique: any) { return unique('example_slug_unique').on() }",
    ]) expect((await implicitCurrentUniqueBaseline(model, declaration, canonical, closure(text))).disposition).toBe('RETAIN_DECLARATION')
  })
  it('retains a named declaration used by a current raw SQL or introspection caller', async () => {
    const canonical = await currentUniqueConstraintIndexes(['CREATE TABLE example(slug text UNIQUE)'])
    for (const text of ['INSERT INTO example VALUES($1) ON CONFLICT ON CONSTRAINT example_slug_unique DO NOTHING',
      'const expectedConstraint = "example_slug_unique"'])
      expect((await implicitCurrentUniqueBaseline(model, declaration, canonical, closure(text))).disposition).toBe('RETAIN_DECLARATION')
    expect((await implicitCurrentUniqueBaseline(model, declaration, canonical, closure(
      'CREATE TABLE example(slug text,CONSTRAINT example_slug_unique UNIQUE(slug)); ALTER TABLE example DROP CONSTRAINT example_slug_unique', 'mixed.sql'))).disposition)
      .toBe('RETAIN_DECLARATION')
  })
  it('refuses partial, empty or stale caller census evidence', async () => {
    const canonical = await currentUniqueConstraintIndexes(['CREATE TABLE example(slug text UNIQUE)'])
    for (const changed of [{ ...closure(), roots: [] }, { ...closure(), sources: [] },
      { ...closure(), sources: [{ ...closure().sources[0], text: 'changed' }] }])
      await expect(implicitCurrentUniqueBaseline(model, declaration, canonical, changed as CurrentUniqueCallerClosure))
        .rejects.toThrow('UE_V2_UNIQUE_COMPLETE_CALLER_CLOSURE_REQUIRED')
  })
  it('keeps unproved named SQL, nonunique fields, compound keys and changed null contracts unresolved', async () => {
    const canonical = await currentUniqueConstraintIndexes(['CREATE TABLE example(slug text UNIQUE)'])
    expect((await implicitCurrentUniqueBaseline(model, declaration, canonical,
      closure('ON CONFLICT ON CONSTRAINT ${dynamicName} DO NOTHING'))).disposition).toBe('RETAIN_DECLARATION')
    expect((await implicitCurrentUniqueBaseline({ ...model, columns: [{ name: 'slug', unique: false }] }, declaration, canonical, closure())).disposition)
      .toBe('RETAIN_DECLARATION')
    const spoofedOwner = await currentUniqueConstraintIndexes(['CREATE TABLE example(slug text, id text, CONSTRAINT example_slug_key UNIQUE(id))'])
    expect((await implicitCurrentUniqueBaseline(model, declaration, spoofedOwner, closure())).disposition).toBe('RETAIN_DECLARATION')
    for (const changed of [{ ...declaration, columns: ['slug', 'id'] }, { ...declaration, nullsNotDistinct: true }])
      expect((await implicitCurrentUniqueBaseline(model, changed, canonical, closure())).disposition).toBe('RETAIN_DECLARATION')
  })
})

import { currentUniqueOwnerPromotions } from './current-unique-owner-promotion'
const promotionFixture = () => ({
  contract: { source: 'apps/union-eyes/db/auth/existing-scope-contract.ts', constraints: [
    { table_name: 'claims', name: 'claims_scope_org_key_uniq', type: 'u', definition: 'UNIQUE(organization_id,claim_id)' },
    { table_name: 'grievances', name: 'grievances_scope_org_key_uniq', type: 'u', definition: 'UNIQUE(organization_id,id)' },
  ] }, sourceDigest: 'a'.repeat(64), selectedTables: ['claims', 'grievances'],
  models: ['claims', 'grievances'].map(table => ({ table, source: `backend/${table}/models.py`, sourceDigest: 'b'.repeat(64),
    columns: ['id', 'organization_id', ...(table === 'claims' ? ['claim_id'] : [])].map(name => ({ name, type: 'uuid', notNull: true })) })),
  baseProgrammes: ['CREATE TABLE claims(id uuid NOT NULL,organization_id uuid NOT NULL,claim_id uuid NOT NULL)',
    'CREATE TABLE grievances(id uuid NOT NULL,organization_id uuid NOT NULL)'],
})
describe('unchanged companion UNIQUE owners before current callers', () => {
  it('promotes the exact two named owners after source columns and converges idempotently before caller indexes/FKs', async () => {
    const fixture = promotionFixture(), promotions = await currentUniqueOwnerPromotions(fixture)
    expect(promotions.map(owner => owner.canonicalId)).toEqual([
      'CURRENT_PHYSICAL_UNIQUE_OWNER:claims:claims_scope_org_key_uniq',
      'CURRENT_PHYSICAL_UNIQUE_OWNER:grievances:grievances_scope_org_key_uniq',
    ])
    const canonical = await currentUniqueConstraintIndexes([...fixture.baseProgrammes, ...promotions.map(owner => owner.sql)])
    expect(classifySupplementalIndex(canonical, await one('CREATE UNIQUE INDEX caller ON claims(organization_id,claim_id)')).disposition)
      .toBe('REDUNDANT_UNIQUE_SUPPLEMENTAL')
    expect(await currentUniqueOwnerPromotions({ ...fixture, baseProgrammes: [...fixture.baseProgrammes, ...promotions.map(owner => owner.sql)] }))
      .toEqual([])
  })
  it('refuses missing or changed source columns, deferred owners, competing named arbiters and unbound descriptor input', async () => {
    const missing = promotionFixture(); missing.baseProgrammes[0] = 'CREATE TABLE claims(id uuid NOT NULL,claim_id uuid NOT NULL)'
    await expect(currentUniqueOwnerPromotions(missing)).rejects.toThrow('UE_V2_UNIQUE_OWNER_PHYSICAL_SOURCE_COLUMN_REQUIRED')
    const changed = promotionFixture(); changed.models[0].columns[1].type = 'text'
    await expect(currentUniqueOwnerPromotions(changed)).rejects.toThrow('UE_V2_UNIQUE_OWNER_PHYSICAL_SOURCE_COLUMN_REQUIRED')
    const deferred = promotionFixture(); deferred.contract.constraints[0].definition += ' DEFERRABLE INITIALLY DEFERRED'
    await expect(currentUniqueOwnerPromotions(deferred)).rejects.toThrow('UE_V2_UNIQUE_OWNER_IMMEDIATE_CONSTRAINT_REQUIRED')
    const competing = promotionFixture(); competing.baseProgrammes.push('ALTER TABLE claims ADD CONSTRAINT earlier UNIQUE(organization_id,claim_id)')
    await expect(currentUniqueOwnerPromotions(competing)).rejects.toThrow('UE_V2_UNIQUE_OWNER_EXISTING_ARBITER_CONTRACT')
    await expect(currentUniqueOwnerPromotions({ ...promotionFixture(), sourceDigest: '' })).rejects.toThrow('UE_V2_UNIQUE_OWNER_SOURCE_CONTRACT_REQUIRED')
  })
})
