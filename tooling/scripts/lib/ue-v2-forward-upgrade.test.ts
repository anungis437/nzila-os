import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  assertStoredShapePreserved,
  retainedForwardProfile,
  type UpgradeStatement,
  planCanonicalForwardUpgrade,
  splitUpgradeDump,
  canonicalFunctionOwnerHandoff,
  canonicalFunctionReplacementRole,
  type UpgradeObject,
} from './ue-v2-forward-upgrade'
import {
  assertForwardOperator,
  assertCanonicalFunctionOwnerStatement,
  assertCanonicalFunctionReplacementStatement,
  assertCanonicalFunctionReplacementMembership,
  executeForwardUpgrade,
  normalizeForwardCatalog,
  forwardUpgradeFailure,
  type ForwardOperatorProfile,
  type ForwardUpgradeBundle,
} from './ue-v2-forward-upgrade-runtime'
import type pg from 'pg'

const operator: ForwardOperatorProfile = {
  actor: 'uev2admin',
  session: 'uev2admin',
  database: 'ue_v2_staging',
  version: 160012,
  rolsuper: false,
  rolbypassrls: false,
  rolcanlogin: true,
  rolcreatedb: true,
  rolcreaterole: true,
  rolreplication: false,
  rolinherit: true,
}

test('the existing managed administrator supports both recorded BYPASSRLS profiles without changing either', () => {
  for (const rolbypassrls of [false, true]) {
    const profile = { ...operator, rolbypassrls }
    assert.strictEqual(assertForwardOperator(profile), profile)
    assert.equal(profile.rolbypassrls, rolbypassrls)
  }
})

test('wrong operator identity, database, version and superuser fail before any DDL or privilege bridge', async () => {
  const bundle: ForwardUpgradeBundle = {
    version: 1,
    applicationSourceSha: '0'.repeat(40),
    catalogSourceSha: '0'.repeat(40),
    sourcePlanDigest: '0'.repeat(64),
    catalogQueries: [],
    before: [],
    target: [],
    statements: [],
  }
  for (const delta of [
    { actor: 'union_eyes_runtime' },
    { session: 'ue_staging_runtime' },
    { database: 'production' },
    { version: 150012 },
    { version: 170000 },
    { rolsuper: true },
    { rolbypassrls: undefined },
  ]) {
    const queries: string[] = []
    const client = {
      query: async (sql: string) => {
        queries.push(sql)
        return { rows: [{ ...operator, ...delta }] }
      },
    } as unknown as pg.Client
    await assert.rejects(
      executeForwardUpgrade(client, bundle),
      /UE_UPGRADE_OPERATOR_/,
    )
    assert.equal(queries.length, 1)
    assert.match(queries[0], /^SELECT current_user/)
  }
})

const object = (
  kind: string,
  id: string,
  definition: Record<string, unknown> = {},
): UpgradeObject => ({ kind, id, definition })
const roles = [object('role', 'ue_v2_owner'), object('role', 'union_eyes_runtime')]
const section = (type: string, name: string, sql: string) =>
  `-- Name: ${name}; Type: ${type}; Schema: public; Owner: ue_v2_owner\n--\n${sql}\n`

test('only the exact default owner-only sequence ACL equals NULL permission storage', () => {
  const sequence = (acl: string | null) =>
    object('relation', 'public.original_sequence', {
      kind: 'S',
      owner: 'ue_v2_owner',
      acl,
    })
  const implicit = normalizeForwardCatalog([sequence(null)])
  assert.deepEqual(normalizeForwardCatalog([sequence('{ue_v2_owner=rwU/ue_v2_owner}')]), implicit)
  for (const acl of [
    '{ue_v2_owner=r/ue_v2_owner}',
    '{ue_v2_owner=rwU/uev2admin}',
    '{ue_v2_owner=rwU/ue_v2_owner,=U/ue_v2_owner}',
    '{ue_v2_owner=rwU/ue_v2_owner,union_eyes_runtime=U/ue_v2_owner}',
  ])
    assert.notDeepEqual(normalizeForwardCatalog([sequence(acl)]), implicit)
  assert.notDeepEqual(
    normalizeForwardCatalog([
      object('function', 'guard()', { owner: 'ue_v2_owner', acl: '{ue_v2_owner=X/ue_v2_owner}' }),
    ]),
    normalizeForwardCatalog([object('function', 'guard()', { owner: 'ue_v2_owner', acl: null })]),
  )
})

test('managed-catalog failure receipts retain the reason and omit assertion data and unclassified errors', () => {
  const reason = 'MANAGED_CATALOG_DEFINITION_DRIFT:relation:public.original_sequence'
  assert.equal(forwardUpgradeFailure(new Error(reason + '\nprivate assertion diff')), reason)
  assert.equal(
    forwardUpgradeFailure(new Error('database connection password=private')),
    'UE_UPGRADE_EXECUTION_REFUSED',
  )
  assert.equal(
    forwardUpgradeFailure(new Error('UE_UPGRADE_ORIGINAL_ROWS_CHANGED\nprivate row data')),
    'UE_UPGRADE_ORIGINAL_ROWS_CHANGED',
  )
  assert.equal(forwardUpgradeFailure(null), 'UE_UPGRADE_UNKNOWN_FAILURE')
})

test('historical administrator ownership is handed off before source function replacement', async () => {
  const before = [...roles, object('function', 'guard()', { owner: 'uev2admin' })]
  const after = [...roles, object('function', 'guard()', { owner: 'ue_v2_owner' })]
  const plan = await planCanonicalForwardUpgrade({
    before,
    after,
    dump: section(
      'FUNCTION',
      'guard()',
      'CREATE FUNCTION public.guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$; ALTER FUNCTION public.guard() OWNER TO ue_v2_owner;',
    ),
  })
  const index = plan.findIndex((s) => s.phase === 'canonical-function-owner')
  assert(index >= 0)
  assert.deepEqual(plan[index], {
    phase: 'canonical-function-owner',
    object: 'guard()',
    sql: 'ALTER FUNCTION public.guard() OWNER TO ue_v2_owner',
    role: 'uev2admin',
  })
  assert.match(plan[index + 1].sql, /(?:^|\n)CREATE OR REPLACE FUNCTION/)
  assert.equal(plan[index + 1].role, undefined)
  assert(!plan.some((s) => /DROP FUNCTION|DROP TRIGGER/.test(s.sql)))
})

test('existing isolated functions are replaced and kept owned by their declared private owner',async()=>{
  for(const owner of ['ue_external_read_reader','nzila_auth_org_authority_reader']){
    // The planner admits only a declared, non-privileged isolated owner (no superuser, bypassrls, login, createrole, createdb or inherit).
    const isolated=object('role',owner,{superuser:false,bypassrls:false,login:false,createrole:false,createdb:false,inherit:false})
    const before=[...roles,isolated,object('function','guard()',{owner,definition:'old'})]
    const after=[...roles,isolated,object('function','guard()',{owner,definition:'new'})]
    const dump=section('FUNCTION','guard()',`CREATE FUNCTION public.guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$; ALTER FUNCTION public.guard() OWNER TO ${owner};`)
    const plan=await planCanonicalForwardUpgrade({before,after,dump})
    const mutations=plan.filter(s=>s.phase==='function'&&s.object==='guard()')
    assert.equal(mutations.length,2)
    assert(mutations.every(s=>s.role===owner))
    assert.match(mutations[0].sql,/CREATE OR REPLACE FUNCTION/)
    assert(!plan.some(s=>s.phase==='canonical-function-owner'||/GRANT .* TO union_eyes_runtime/.test(s.sql)))
  }
})
test('an isolated function mutation cannot invent an undeclared owner or transfer to a different private owner',async()=>{
  const dump=section('FUNCTION','guard()','CREATE FUNCTION public.guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$; ALTER FUNCTION public.guard() OWNER TO ue_external_read_reader;')
  await assert.rejects(planCanonicalForwardUpgrade({before:[...roles,object('function','guard()',{owner:'ue_external_read_reader',definition:'old'})],after:[...roles,object('function','guard()',{owner:'ue_external_read_reader',definition:'new'})],dump}),/FUNCTION_REPLACEMENT_ROLE_UNDECLARED|EXISTING_FUNCTION_OWNER_ROLE_REQUIRED/)
  await assert.rejects(planCanonicalForwardUpgrade({before:[...roles,object('role','ue_external_read_reader'),object('role','nzila_auth_org_authority_reader'),object('function','guard()',{owner:'nzila_auth_org_authority_reader'})],after:[...roles,object('role','ue_external_read_reader'),object('role','nzila_auth_org_authority_reader'),object('function','guard()',{owner:'ue_external_read_reader'})],dump}),/FUNCTION_OWNER_TRANSITION_REFUSED/)
})

test('a function handoff cannot admit a provider owner, change schema or widen canonical ownership', () => {
  for (const [id, from, to] of [
    ['guard()', 'azuresu', 'ue_v2_owner'],
    ['guard()', 'uev2admin', 'union_eyes_runtime'],
    ['unreviewed.guard()', 'uev2admin', 'ue_v2_owner'],
    ['guard(text)', 'uev2admin', 'ue_v2_owner'],
    ['guard();DROP TABLE claims', 'uev2admin', 'ue_v2_owner'],
  ])
    assert.throws(
      () =>
        canonicalFunctionOwnerHandoff(
          object('function', id, { owner: from }),
          object('function', id, { owner: to }),
        ),
      /UE_UPGRADE_FUNCTION_OWNER_/,
    )
  assert.throws(
    () =>
      canonicalFunctionOwnerHandoff(
        object('function', 'original()', { owner: 'uev2admin' }),
        object('function', 'other()', { owner: 'ue_v2_owner' }),
      ),
    /IDENTITY_REFUSED/,
  )
})

test('executor ownership capability refuses injected SQL, wrong actor, wrong phase and missing preimage', () => {
  const before = [object('function', 'guard()', { owner: 'uev2admin' })]
  const target = [object('function', 'guard()', { owner: 'ue_v2_owner' })]
  const statement = canonicalFunctionOwnerHandoff(before[0], target[0])!
  assert.doesNotThrow(() => assertCanonicalFunctionOwnerStatement(statement, { before, target }))
  for (const delta of [
    { sql: statement.sql + '; DROP TABLE public.claims' },
    { role: 'ue_v2_owner' },
    { phase: 'function' },
    { object: 'unrelated()' },
  ])
    assert.throws(
      () => assertCanonicalFunctionOwnerStatement({ ...statement, ...delta }, { before, target }),
      /UE_UPGRADE_FUNCTION_OWNER_/,
    )
  assert.throws(
    () => assertCanonicalFunctionOwnerStatement(statement, { before: [], target }),
    /PREIMAGE_REQUIRED/,
  )
})

test('a removal or conversion of an existing stored column cannot become an upgrade', () => {
  const before = [
    object('relation', 'public.cases', { kind: 'r' }),
    object('column', 'public.cases.id', { type: 'uuid', notnull: true }),
  ]
  assert.throws(
    () => assertStoredShapePreserved(before, before.slice(0, 1)),
    /COLUMN_REMOVAL_REFUSED/,
  )
  assert.throws(
    () =>
      assertStoredShapePreserved(before, [
        before[0],
        object('column', 'public.cases.id', { type: 'text', notnull: true }),
      ]),
    /STORED_SHAPE_CHANGED/,
  )
  assert.throws(
    () => assertStoredShapePreserved(before.slice(0, 1), before),
    /COLUMN_BACKFILL_REFUSED/,
  )
})

test('historical relations outside the new snapshot remain retained', () => {
  const before = [
    object('relation', 'public.old_receipt', { kind: 'r' }),
    object('column', 'public.old_receipt.digest', { type: 'text' }),
  ]
  assert.doesNotThrow(() => assertStoredShapePreserved(before, []))
})

test('a sequence restart, changed enum or changed default requires a separately qualified migration', () => {
  for (const [kind, id, field, a, b] of [
    ['sequence', 'public.counter', 'start', 1, 2],
    ['enum', 'public.state', 'labels', ['open'], ['open', 'closed']],
    ['column', 'public.cases.id', 'default', 'gen_random_uuid()', 'other()'],
  ] as const) {
    assert.throws(
      () =>
        assertStoredShapePreserved(
          [object(kind, id, { [field]: a })],
          [object(kind, id, { [field]: b })],
        ),
      /STORED_SHAPE_CHANGED/,
    )
  }
})

test('a TOC-looking comment inside a function body cannot select a different section', () => {
  const dump = section(
    'FUNCTION',
    'guard()',
    `CREATE FUNCTION public.guard() RETURNS void LANGUAGE plpgsql AS $body$\nBEGIN\n-- Name: secret; Type: TABLE; Schema: public; Owner: ue_v2_owner\nNULL; END $body$;`,
  )
  const result = splitUpgradeDump(dump)
  assert.equal(result.length, 1)
  assert.equal(result[0].type, 'FUNCTION')
  assert.match(result[0].sql, /Name: secret/)
})

test('ambiguous escaped literals and unclosed quoted atoms fail closed', () => {
  assert.throws(
    () =>
      splitUpgradeDump(
        section(
          'TABLE',
          'x',
          "SELECT E'\\\'\n-- Name: injected; Type: TABLE; Schema: public; Owner: ue_v2_owner",
        ),
      ),
    /ESCAPE_LITERAL_REFUSED/,
  )
  assert.throws(
    () => splitUpgradeDump(section('FUNCTION', 'x()', 'CREATE FUNCTION x() RETURNS void AS $x$')),
    /UNTERMINATED_ATOM/,
  )
})

test('transaction control, DML and destructive table operations are not admitted by a selected section', async () => {
  for (const sql of [
    'DELETE FROM public.cases',
    'TRUNCATE public.cases',
    'DROP TABLE public.cases',
    'COMMIT',
    'ALTER TABLE public.cases DROP COLUMN id',
    'ALTER TABLE public.cases DISABLE ROW LEVEL SECURITY',
  ]) {
    await assert.rejects(
      planCanonicalForwardUpgrade({
        before: roles,
        after: [...roles, object('relation', 'public.cases', { kind: 'r' })],
        dump: section('TABLE', 'cases', sql),
      }),
      /DDL_KIND_REFUSED|ALTER_TABLE_REFUSED/,
    )
  }
})

test('only check constraints may replace an existing constraint', async () => {
  await assert.rejects(
    planCanonicalForwardUpgrade({
      before: [
        ...roles,
        object('constraint', 'cases.key', { type: 'p', definition: 'PRIMARY KEY (id)' }),
      ],
      after: [
        ...roles,
        object('constraint', 'cases.key', { type: 'p', definition: 'PRIMARY KEY (other)' }),
      ],
      dump: section(
        'CONSTRAINT',
        'cases key',
        'ALTER TABLE ONLY public.cases ADD CONSTRAINT key PRIMARY KEY (other);',
      ),
    }),
    /ONLY_CHECK_REPLACEMENT_ALLOWED/,
  )
})

test('a retained table is never recreated; its formerly broad grant is explicitly removed', async () => {
  const table = object('relation', 'public.cases', { kind: 'r' })
  const plan = await planCanonicalForwardUpgrade({
    before: [...roles, table],
    after: [...roles, table],
    dump: section(
      'TABLE',
      'cases',
      'CREATE TABLE public.cases (id uuid); ALTER TABLE public.cases OWNER TO ue_v2_owner;',
    ),
  })
  assert(!plan.some((s) => /CREATE TABLE/.test(s.sql)))
  assert(
    plan.some(
      (s) =>
        s.phase === 'reset-table-acl' &&
        s.sql.includes('"public"."cases"') &&
        s.sql.includes('"union_eyes_runtime"'),
    ),
  )
})

test('an undeclared obsolete function cannot be dropped as cleanup', async () => {
  await assert.rejects(
    planCanonicalForwardUpgrade({
      before: [...roles, object('function', 'arbitrary()')],
      after: roles,
      dump: section('ACL', 'SCHEMA public', 'GRANT USAGE ON SCHEMA public TO union_eyes_runtime;'),
    }),
    /OBSOLETE_FUNCTION_REFUSED/,
  )
})

// Frozen source object retention: existing CI-selected test programme.
const retentionObject=(kind:string,id:string,definition:Record<string,unknown>):UpgradeObject=>({kind,id,definition})
const retentionTable=()=>retentionObject('relation','public.sample',{kind:'r',owner:'ue_v2_owner',rls:true,force:true,acl:null})
const retentionIndex=(name='sample_alias',column='id')=>retentionObject('index','public.'+name,{definition:`CREATE UNIQUE INDEX ${name} ON public.sample USING btree (${column})`,valid:true,ready:true,live:true,unique:true,nulls_not_distinct:false})
const retentionConstraint=()=>retentionObject('constraint','sample.sample_alias_unique',{type:'u',definition:'UNIQUE (id)',validated:true,deferrable:false,deferred:false})
const retentionOrder=(rows:UpgradeObject[])=>rows.slice().sort((a,b)=>`${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`))
const retentionFixture=()=>{const before=retentionOrder([retentionTable(),retentionIndex(),retentionConstraint()]);return{before,fresh:[retentionTable()],origin:structuredClone(before)}}
const runRetention=(f:ReturnType<typeof retentionFixture>,statements:UpgradeStatement[]=[])=>retainedForwardProfile(f.before,f.fresh,'',{sourceCatalogue:f.origin,statements})

test('retains exact independently sourced index and constraint metadata without mutating inputs',async()=>{
 const f=retentionFixture(),original=structuredClone(f),p=await runRetention(f)
 assert.deepEqual(p.target,retentionOrder(f.before));assert.deepEqual(f,original);assert.deepEqual(p.prefix,[]);assert.deepEqual(p.suffix,[])
 p.target.find(o=>o.kind==='index')!.definition.live=false;assert.equal(f.before.find(o=>o.kind==='index')!.definition.live,true)
 const raced=retentionFixture(),bound=structuredClone(raced.before),pending=runRetention(raced);raced.before.find(o=>o.kind==='index')!.definition.live=false;raced.origin.find(o=>o.kind==='index')!.definition.live=false;raced.fresh[0].definition.kind='v';assert.deepEqual((await pending).target,retentionOrder(bound))
})
test('missing frozen origin fails closed instead of blessing observed before metadata',async()=>{const f=retentionFixture();await assert.rejects(retainedForwardProfile(f.before,f.fresh,''),/INDEPENDENT_SOURCE_REQUIRED/)})
test('tampered before fields and source fields are rejected with complete metadata equality',async()=>{
 for(const side of ['before','origin']as const){const f=retentionFixture();f[side].find(o=>o.kind==='index')!.definition.nulls_not_distinct=true;await assert.rejects(runRetention(f),/SOURCE_OBJECT_DIFFERS/)}
})
test('each missing source index or constraint is rejected',async()=>{for(const kind of ['index','constraint']){const f=retentionFixture();f.origin=f.origin.filter(o=>o.kind!==kind);await assert.rejects(runRetention(f),/SOURCE_OBJECT_DIFFERS/)}})
test('source, before and target each require the supported existing parent table',async()=>{
 for(const side of ['origin','before','fresh']as const){const f=retentionFixture();if(side==='fresh')f.fresh[0].definition.kind='v';else f[side]=f[side].filter(o=>o.kind!=='relation');await assert.rejects(runRetention(f),/PARENT_(SOURCE|BEFORE|TARGET)_REQUIRED/)}
})
test('foreign namespaces, quoted names, case changes and overlength identities are unsupported',async()=>{
 for(const bad of [retentionIndex('Sample_alias'),retentionIndex('x'.repeat(64)),{...retentionIndex(),id:'other.sample_alias'},retentionIndex('"quoted"')]){
  const f=retentionFixture();f.before=f.before.filter(o=>o.kind!=='index');f.origin=f.origin.filter(o=>o.kind!=='index');f.before.push(bad);f.origin.push(structuredClone(bad));await assert.rejects(runRetention(f),/INDEX_SCOPE/)
 }
})
test('malformed, mismatched-parent, mismatched-name and multistatement index definitions are rejected',async()=>{
 for(const sql of ['SELECT 1','CREATE UNIQUE INDEX other ON public.sample(id)','CREATE UNIQUE INDEX sample_alias ON other.sample(id)','CREATE UNIQUE INDEX sample_alias ON public.sample(id); SELECT 1']){
  const f=retentionFixture();for(const side of ['before','origin']as const)f[side].find(o=>o.kind==='index')!.definition.definition=sql;await assert.rejects(runRetention(f),/INDEX_AST_OR_STATE/)
 }
})
test('index uniqueness, NULL semantics and unhealthy flags cannot be hidden by retention',async()=>{
 for(const fields of [{unique:false},{nulls_not_distinct:true},{valid:false},{ready:false},{live:false}]){const f=retentionFixture();for(const side of ['before','origin']as const)Object.assign(f[side].find(o=>o.kind==='index')!.definition,fields);await assert.rejects(runRetention(f),/INDEX_AST_OR_STATE/)}
})
test('constraint identity, type, validity and deferral fields must agree with the parsed source',async()=>{
 for(const fields of [{type:'unknown'},{validated:false},{deferrable:true},{deferred:true},{definition:'CHECK (id IS NOT NULL)'},{definition:'UNIQUE(id);SELECT 1'}]){const f=retentionFixture();for(const side of ['before','origin']as const)Object.assign(f[side].find(o=>o.kind==='constraint')!.definition,fields);await assert.rejects(runRetention(f),/CONSTRAINT_(SCOPE_OR_STATE|AST)/)}
})
test('duplicate identities in before, current target or independent source are refused',async()=>{
 for(const side of ['before','fresh','origin']as const){const f=retentionFixture();f[side].push(structuredClone(f[side][0]));await assert.rejects(runRetention(f),/DUPLICATE_(BEFORE|TARGET|SOURCE)/)}
})
test('fresh same-identity changed definitions remain fresh and hit existing planner refusal',async()=>{
 const f=retentionFixture(),replacement=retentionIndex('sample_alias','other');f.fresh=retentionOrder([retentionTable(),replacement]);const p=await runRetention(f)
 assert.deepEqual(p.target.find(o=>o.id===replacement.id),replacement)
 const roles=[retentionObject('role','ue_v2_owner',{}),retentionObject('role','union_eyes_runtime',{})]
 await assert.rejects(planCanonicalForwardUpgrade({before:retentionOrder([...f.before,...roles]),after:retentionOrder([...p.target,...roles]),dump:'-- Name: sample_alias; Type: INDEX; Schema: public; Owner: ue_v2_owner\nCREATE UNIQUE INDEX sample_alias ON public.sample USING btree (other);'}),/INDEX_REPLACEMENT_REFUSED/)
})
test('exact declared index retirement changes only projection and emits no supplied SQL',async()=>{
 const f=retentionFixture(),p=await runRetention(f,[{phase:'retire-index',object:'public.sample_alias',sql:'DROP INDEX public.sample_alias'}])
 assert.deepEqual(p.target,retentionOrder(f.before.filter(o=>o.kind!=='index')));assert.deepEqual(p.prefix,[]);assert.deepEqual(p.suffix,[])
 const units=[{phase:'retire-index',object:'public.sample_alias',sql:'DROP INDEX public.sample_alias'}],pending=runRetention(retentionFixture(),units);units[0].sql='DROP INDEX public.other CASCADE';units.push({phase:'retire-index',object:'public.other',sql:'DROP INDEX public.other'});assert.deepEqual((await pending).target,retentionOrder(f.before.filter(o=>o.kind!=='index')))
})
test('exact declared constraint retirement changes only projection and emits no supplied SQL',async()=>{
 const f=retentionFixture(),p=await runRetention(f,[{phase:'retire-constraint',object:'sample.sample_alias_unique',sql:'ALTER TABLE public.sample DROP CONSTRAINT sample_alias_unique'}])
 assert.deepEqual(p.target,retentionOrder(f.before.filter(o=>o.kind!=='constraint')));assert.deepEqual(p.prefix,[]);assert.deepEqual(p.suffix,[])
})
test('wrong, duplicate or still-current retirement identities are refused',async()=>{
 const f=retentionFixture(),retire={phase:'retire-index',object:'public.sample_alias',sql:'DROP INDEX public.sample_alias'}
 await assert.rejects(runRetention(f,[{...retire,object:'public.other'}]),/RETIREMENT_IDENTITY/)
 await assert.rejects(runRetention(f,[retire,retire]),/RETIREMENT_IDENTITY/)
 const current=retentionFixture();current.fresh=retentionOrder([retentionTable(),retentionIndex()]);await assert.rejects(runRetention(current,[retire]),/RETIREMENT_IDENTITY/)
})
test('CASCADE, wrong object, concurrent and multi-DDL retirement statements are refused',async()=>{
 for(const sql of ['DROP INDEX public.sample_alias CASCADE','DROP INDEX public.other','DROP INDEX CONCURRENTLY public.sample_alias','DROP INDEX public.sample_alias;SELECT 1'])await assert.rejects(runRetention(retentionFixture(),[{phase:'retire-index',object:'public.sample_alias',sql}]),/RETIREMENT_INDEX_AST/)
 for(const sql of ['ALTER TABLE public.sample DROP CONSTRAINT sample_alias_unique CASCADE','ALTER TABLE other.sample DROP CONSTRAINT sample_alias_unique','ALTER TABLE public.sample DROP CONSTRAINT other','ALTER TABLE public.sample DROP CONSTRAINT sample_alias_unique;SELECT 1'])await assert.rejects(runRetention(retentionFixture(),[{phase:'retire-constraint',object:'sample.sample_alias_unique',sql}]),/RETIREMENT_CONSTRAINT_AST/)
})
test('existing unrelated policy retirement units are not turned into index deletion or execution',async()=>{
 const f=retentionFixture(),p=await runRetention(f,[{phase:'retire-policy',object:'public.sample.old_policy',sql:'DROP POLICY old_policy ON public.sample'}]);assert.deepEqual(p.target,retentionOrder(f.before));assert.deepEqual(p.prefix,[]);assert.deepEqual(p.suffix,[])
 await assert.rejects(runRetention(f,[{phase:'retire-unknown',object:'public.sample_alias',sql:'SELECT 1'}]),/UNSUPPORTED_RETIREMENT_PHASE/)
})
test('retention keeps native source ordering and refuses unsorted source prefixes',async()=>{
 const f=retentionFixture();f.fresh=retentionOrder([retentionTable(),retentionObject('column','public.sample.id',{type:'uuid'})]);const p=await runRetention(f);assert.deepEqual(p.target,retentionOrder([...f.before,...f.fresh.filter(o=>o.kind==='column')]))
 f.fresh.reverse();await assert.rejects(runRetention(f),/SOURCE_ORDER_REQUIRED/)
})
test('a current source with no omissions needs no origin and remains byte-exact',async()=>{
 const f=retentionFixture();f.fresh=structuredClone(f.before);const p=await retainedForwardProfile(f.before,f.fresh,'');assert.deepEqual(p.target,f.fresh);assert.deepEqual(p.prefix,[]);assert.deepEqual(p.suffix,[])
})

// Existing pending-reminder source evolution: retain the other historical
// objects, but never carry this narrower uniqueness arbiter across case kinds.
import {
  OBSOLETE_PENDING_REMINDER_INDEX,
  closedPendingReminderRetirement,
  assertClosedPendingReminderRetirement,
  assertClosedPendingReminderGeometryRetirement,
  prepareClosedPendingReminderRetirements,
  pendingReminderGeometrySourceStatements,
} from './ue-deadline-pending-index-retirement'

function pendingReminderRetirementFixture() {
  const oldName = OBSOLETE_PENDING_REMINDER_INDEX.slice(7), name = 'source_generated_opaque_pending_arbiter'
  const columns = ['source_deadline_id', 'recipient_email_hash', 'offset_days', 'reminder_kind']
  const sql = (index: string, keys: string[]) => `CREATE UNIQUE INDEX ${index} ON public.deadline_reminders USING btree (${keys.join(', ')}) WHERE (status = 'pending'::text)`
  const index = (id: string, keys: string[]): UpgradeObject => ({ kind: 'index', id: 'public.' + id,
    definition: { live: true, ready: true, valid: true, unique: true, definition: sql(id, keys), nulls_not_distinct: false } })
  const parent: UpgradeObject = { kind: 'relation', id: 'public.deadline_reminders', definition: { kind: 'r', owner: 'ue_v2_owner' } }
  const before = [index(oldName, columns), structuredClone(parent)]
  const fresh = [index(name, ['organization_id', 'source_table', ...columns]), structuredClone(parent)]
  const dump = `-- Name: ${name}; Type: INDEX; Schema: public; Owner: ue_v2_owner\n--\n\n${fresh[0].definition.definition}`
  const create: UpgradeStatement = { phase: 'index', object: fresh[0].id, sql: '--\n\n' + fresh[0].definition.definition }
  const unit: UpgradeStatement = { phase: 'retire-index', object: OBSOLETE_PENDING_REMINDER_INDEX, sql: `DROP INDEX "public"."${oldName}"` }
  return { before, fresh, dump, create, unit, origin: { sourceCatalogue: structuredClone(before) } }
}

test('pending reminder source emits exactly one closed owner-default retirement after replacement creation', async () => {
  const f = pendingReminderRetirementFixture(), entry = structuredClone(f)
  const profile = await retainedForwardProfile(f.before, f.fresh, f.dump, f.origin)
  assert.deepEqual(profile.target, f.fresh)
  assert.deepEqual(profile.suffix, [f.unit])
  assert.deepEqual(f, entry)
  assertClosedPendingReminderRetirement(profile.suffix[0], f.before, profile.target, [f.create])
})

test('pending reminder current replacement compiler name remains opaque', () => {
  const f = pendingReminderRetirementFixture(), renamed = structuredClone(f.fresh)
  renamed[0].definition.definition = String(renamed[0].definition.definition).replace('source_generated_opaque_pending_arbiter', 'another_compiler_selected_alias')
  renamed[0].id = 'public.another_compiler_selected_alias'
  assert.equal(closedPendingReminderRetirement(f.before, renamed)?.replacement.id, renamed[0].id)
})

test('pending reminder retirement requires the exact independently supplied old index and parent', async () => {
  const f = pendingReminderRetirementFixture()
  await assert.rejects(retainedForwardProfile(f.before, f.fresh, f.dump), /INDEPENDENT_SOURCE_REQUIRED/)
  for (const field of ['live', 'ready', 'valid', 'unique']) {
    const bad = structuredClone(f.before); bad[0].definition[field] = false
    assert.throws(() => closedPendingReminderRetirement(bad, f.fresh), /OLD_NATIVE_PREIMAGE/)
  }
  const tampered = structuredClone(f.origin); tampered.sourceCatalogue[0].definition.extra = true
  await assert.rejects(retainedForwardProfile(f.before, f.fresh, f.dump, tampered), /INDEPENDENT_SOURCE_REQUIRED/)
  const parent = structuredClone(f.origin); parent.sourceCatalogue[1].definition.owner = 'uev2admin'
  await assert.rejects(retainedForwardProfile(f.before, f.fresh, f.dump, parent), /INDEPENDENT_PARENT_REQUIRED/)
})

test('pending reminder retirement refuses either noncanonical parent owner and constraint ownership', () => {
  const f = pendingReminderRetirementFixture()
  for (const which of ['before', 'fresh'] as const) {
    const copy = structuredClone(f); copy[which][1].definition.owner = 'uev2admin'
    assert.throws(() => closedPendingReminderRetirement(copy.before, copy.fresh), /CANONICAL_OWNER/)
  }
  const before = [...f.before, { kind: 'constraint', id: 'deadline_reminders.some_unique', definition: { type: 'u', definition: 'UNIQUE (source_deadline_id, recipient_email_hash, offset_days, reminder_kind)' } }]
  assert.throws(() => closedPendingReminderRetirement(before, f.fresh), /CONSTRAINT_OWNERSHIP/)
})

test('pending reminder retirement refuses replacement key, predicate, health and extended-option changes', () => {
  const f = pendingReminderRetirementFixture()
  for (const [field, value] of [['unique', false], ['valid', false], ['ready', false], ['live', false], ['nulls_not_distinct', true], ['extra', true]] as const) {
    const fresh = structuredClone(f.fresh); fresh[0].definition[field] = value
    assert.throws(() => closedPendingReminderRetirement(f.before, fresh), /EXACT_SOURCE_REPLACEMENT/)
  }
  for (const change of ["WHERE (status = 'pending'::text)", 'organization_id, ', 'source_table, ']) {
    const fresh = structuredClone(f.fresh); fresh[0].definition.definition = String(fresh[0].definition.definition).replace(change, '')
    assert.throws(() => closedPendingReminderRetirement(f.before, fresh), /EXACT_SOURCE_REPLACEMENT/)
  }
  assert.throws(() => closedPendingReminderRetirement(f.before, [...f.fresh, f.fresh[0]]), /EXACT_SOURCE_REPLACEMENT/)
})

test('pending reminder source requires the exact single replacement dump statement', async () => {
  const f = pendingReminderRetirementFixture()
  await assert.rejects(retainedForwardProfile(f.before, f.fresh, '-- Name: absent; Type: INDEX; Schema: public; Owner: ue_v2_owner\nSELECT 1', f.origin), /SOURCE_DUMP_REQUIRED/)
  await assert.rejects(retainedForwardProfile(f.before, f.fresh, f.dump + '; DROP TABLE public.deadline_reminders;', f.origin), /SINGLE_SOURCE_INDEX_REQUIRED/)
  await assert.rejects(retainedForwardProfile(f.before, f.fresh, f.dump.replace('organization_id, ', ''), f.origin), /SOURCE_DUMP_DIFFERS/)
})

test('pending reminder caller retirement statements remain projection only and cannot inject units', async () => {
  const f = pendingReminderRetirementFixture()
  await assert.rejects(retainedForwardProfile(f.before, f.fresh, f.dump, { ...f.origin, statements: [{ ...f.unit, sql: f.unit.sql + ' CASCADE' }] }), /RETIREMENT_INDEX_AST/)
  await assert.rejects(retainedForwardProfile(f.before, f.fresh, f.dump, { ...f.origin, statements: [f.unit] }), /RETIREMENT_IDENTITY/)
})

test('pending reminder execution refuses forged SQL, schema, role, identity and extra properties', () => {
  const f = pendingReminderRetirementFixture()
  for (const patch of [{ sql: f.unit.sql + ' CASCADE' }, { sql: f.unit.sql + '; DROP TABLE public.deadline_reminders' }, { sql: f.unit.sql.replace('DROP INDEX', 'DROP INDEX CONCURRENTLY') }, { role: 'uev2admin' }, { object: 'public.other' }, { sql: f.unit.sql.replace('"public"', '"other"') }]) {
    assert.throws(() => assertClosedPendingReminderRetirement({ ...f.unit, ...patch }, f.before, f.fresh, [f.create]), /UNIT_NOT_CLOSED_SOURCE/)
  }
})

test('pending reminder retirement cannot precede a missing, altered, privileged or duplicate replacement creation', () => {
  const f = pendingReminderRetirementFixture()
  for (const preceding of [[], [{ ...f.create, sql: f.create.sql + '; DROP TABLE public.deadline_reminders' }], [{ ...f.create, role: 'uev2admin' }], [f.create, f.create]]) {
    assert.throws(() => assertClosedPendingReminderRetirement(f.unit, f.before, f.fresh, preceding), /REPLACEMENT_NOT_CREATED_FIRST/)
  }
  assertClosedPendingReminderRetirement(f.unit, [...f.before, f.fresh[0]], f.fresh, [])
})

test('pending reminder retirement leaves absent old and still-selected same-ID source contracts alone', () => {
  const f = pendingReminderRetirementFixture()
  assert.equal(closedPendingReminderRetirement([f.before[1]], f.fresh), undefined)
  assert.equal(closedPendingReminderRetirement(f.before, [...f.fresh, f.before[0]]), undefined)
  assert.throws(() => assertClosedPendingReminderRetirement(f.unit, f.before, [...f.fresh, f.before[0]], [f.create]), /UNIT_NOT_CLOSED_SOURCE/)
})

function pendingReminderGeometryFixture() {
  const f = pendingReminderRetirementFixture()
  const collation = { name: 'pg_catalog.default', ctype: null, collate: null, version: null, encoding: -1, provider: 'd', icuLocale: null, deterministic: true }
  const descriptor = (name: string, columns: string[]) => ({ name, method: 'btree', unique: true, live: true, ready: true, valid: true,
    primary: false, exclusion: false, immediate: true, predicate: "(status = 'pending'::text)", options: [], tablespace: null, replicaIdentity: false, nullsNotDistinct: false,
    keys: columns.map((column, index) => ({ column, position: index + 1, include: false, expression: null, descending: false, nullsFirst: false,
      opclass: column === 'offset_days' ? 'pg_catalog.int4_ops' : ['source_deadline_id', 'organization_id'].includes(column) ? 'pg_catalog.uuid_ops' : 'pg_catalog.text_ops',
      collation: ['source_table', 'recipient_email_hash', 'reminder_kind'].includes(column) ? structuredClone(collation) : null })) })
  const columns = ['source_deadline_id', 'recipient_email_hash', 'offset_days', 'reminder_kind']
  const prior = { schema: 'public', table: 'deadline_reminders', kind: 'r', constraints: [] as Record<string, unknown>[], indexes: [descriptor(OBSOLETE_PENDING_REMINDER_INDEX, columns)] }
  const fresh = { ...structuredClone(prior), indexes: [descriptor(f.fresh[0].id, ['organization_id', 'source_table', ...columns])] }
  return { ...f, priorGeometry: prior, freshGeometry: fresh }
}

test('pending reminder geometry removes only the closed old descriptor after its exact source replacement', () => {
  const f = pendingReminderGeometryFixture(), before = structuredClone(f)
  assertClosedPendingReminderGeometryRetirement(f.unit, f.priorGeometry, f.freshGeometry, f.before, [f.create])
  assert.deepEqual(f, before)
})

test('pending reminder geometry refuses unknown retirement, SQL hash, authority and ordering', () => {
  const f = pendingReminderGeometryFixture()
  for (const unit of [{ ...f.unit, object: 'public.other' }, { ...f.unit, sql: f.unit.sql + ' CASCADE' }, { ...f.unit, sqlSha256: '0'.repeat(64) }, { ...f.unit, role: 'uev2admin' }]) {
    assert.throws(() => assertClosedPendingReminderGeometryRetirement(unit, f.priorGeometry, f.freshGeometry, f.before, [f.create]), /GEOMETRY_UNIT_NOT_CLOSED_SOURCE/)
  }
  assert.throws(() => assertClosedPendingReminderGeometryRetirement(f.unit, f.priorGeometry, f.freshGeometry, f.before, []), /GEOMETRY_REPLACEMENT_NOT_CREATED_FIRST/)
  assert.throws(() => assertClosedPendingReminderGeometryRetirement(f.unit, f.priorGeometry, f.freshGeometry, [], [f.create]), /GEOMETRY_BEFORE_REQUIRED/)
})

test('pending reminder geometry refuses incomplete or changed old and new structural descriptors', () => {
  const f = pendingReminderGeometryFixture()
  for (const field of ['unique', 'live', 'ready', 'valid', 'immediate'] as const) {
    const prior = structuredClone(f.priorGeometry); prior.indexes[0][field] = false
    assert.throws(() => assertClosedPendingReminderGeometryRetirement(f.unit, prior, f.freshGeometry, f.before, [f.create]), /GEOMETRY_OLD_PREIMAGE/)
    const fresh = structuredClone(f.freshGeometry); fresh.indexes[0][field] = false
    assert.throws(() => assertClosedPendingReminderGeometryRetirement(f.unit, f.priorGeometry, fresh, f.before, [f.create]), /GEOMETRY_EXACT_REPLACEMENT/)
  }
  const fresh = structuredClone(f.freshGeometry); fresh.indexes[0].keys[0].opclass = 'public.custom_ops'
  assert.throws(() => assertClosedPendingReminderGeometryRetirement(f.unit, f.priorGeometry, fresh, f.before, [f.create]), /GEOMETRY_EXACT_REPLACEMENT/)
  const owned = structuredClone(f.priorGeometry); owned.constraints.push({ kind: 'u', columns: ['source_deadline_id', 'recipient_email_hash', 'offset_days', 'reminder_kind'] })
  assert.throws(() => assertClosedPendingReminderGeometryRetirement(f.unit, owned, f.freshGeometry, f.before, [f.create]), /GEOMETRY_CONSTRAINT_OWNERSHIP/)
})


test('closed pending retirements reject duplicates and forged units before any executor query', async () => {
  const f = pendingReminderRetirementFixture()
  for (const statements of [[f.create, f.unit, f.unit], [f.create, { ...f.unit, object: 'public.other' }], [f.create, { ...f.unit, sql: f.unit.sql + ' CASCADE' }], [f.create, { ...f.unit, role: 'uev2admin' }]]) {
    const queries: string[] = []
    const client = { query: async (sql: string) => { queries.push(sql); throw Error('UNEXPECTED_QUERY') } } as unknown as pg.Client
    const bundle: ForwardUpgradeBundle = { version: 1, applicationSourceSha: '0'.repeat(40), catalogSourceSha: '0'.repeat(40), sourcePlanDigest: '0'.repeat(64), catalogQueries: [], before: f.before, target: f.fresh, statements }
    await assert.rejects(executeForwardUpgrade(client, bundle), /DUPLICATE_UNIT|UNIT_NOT_CLOSED_SOURCE/)
    assert.deepEqual(queries, [])
  }
})

test('closed pending retirement canonical execution SQL survives asynchronous caller mutation', async () => {
  const f = pendingReminderRetirementFixture(), original = f.unit.sql
  const prepared = prepareClosedPendingReminderRetirements(f.before, f.fresh, [f.create, f.unit])
  await Promise.resolve()
  f.unit.sql = 'DROP TABLE public.deadline_reminders CASCADE'; f.create.sql = 'SELECT 1'; f.before[0].definition.valid = false
  assert.equal(prepared.get(1)?.sql, original)
  assert(Object.isFrozen(prepared.get(1)))
  // Reflect.set reports the refused write whether or not this module runs in strict mode.
  assert.equal(Reflect.set(prepared.get(1)! as UpgradeStatement, 'sql', 'SELECT 1'), false)
  assert.equal(prepared.get(1)?.sql, original)
})

test('managed pending geometry uses actual emitted SQL and hashes without prescribing constructor comments', () => {
  const f = pendingReminderGeometryFixture(), create = { ...f.create, sql: f.create.sql.replace('--\n\n', '-- actual source constructor comment\n\n') }
  const programme = [create, f.unit], rows = pendingReminderGeometrySourceStatements(f.before, f.fresh, programme)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].sql, create.sql); assert.equal(rows[1].sql, f.unit.sql)
  assertClosedPendingReminderGeometryRetirement(rows[1], f.priorGeometry, f.freshGeometry, f.before, rows.slice(0, 1))
  const other: UpgradeStatement = { phase: 'retire-policy', object: 'public.example.old', sql: 'DROP POLICY old ON public.example' }
  assert.equal(pendingReminderGeometrySourceStatements(f.before, f.fresh, [other])[0].sql, undefined)
  assert.throws(() => assertClosedPendingReminderGeometryRetirement({ ...rows[1], sql: undefined }, f.priorGeometry, f.freshGeometry, f.before, rows.slice(0, 1)), /GEOMETRY_UNIT_NOT_CLOSED_SOURCE/)
  assert.throws(() => assertClosedPendingReminderGeometryRetirement(rows[1], f.priorGeometry, f.freshGeometry, f.before, [{ ...rows[0], sql: undefined }]), /GEOMETRY_REPLACEMENT_NOT_CREATED_FIRST/)
})


test('pending retirement compares complete source parent ACLs in the existing canonical format', async () => {
  const f = pendingReminderRetirementFixture()
  f.before[1].definition.acl = ['ue_v2_owner=arwdDxt/ue_v2_owner', 'union_eyes_runtime=arwd/ue_v2_owner']
  f.origin.sourceCatalogue[1].definition.acl = '{ue_v2_owner=arwdDxt/ue_v2_owner,union_eyes_runtime=arwd/ue_v2_owner}'
  const profile = await retainedForwardProfile(f.before, f.fresh, f.dump, f.origin)
  assert.deepEqual(profile.suffix, [f.unit])
  f.origin.sourceCatalogue[1].definition.acl = '{ue_v2_owner=arwdDxt/ue_v2_owner,union_eyes_runtime=arwdD/ue_v2_owner}'
  await assert.rejects(retainedForwardProfile(f.before, f.fresh, f.dump, f.origin), /INDEPENDENT_PARENT_REQUIRED/)
})

const readerRole = object('role', 'ue_external_read_reader', {
  superuser: false,
  bypassrls: false,
  login: false,
  createrole: false,
  createdb: false,
  inherit: false,
})
const readerFunction = (body: string, owner = 'ue_external_read_reader') =>
  object('function', 'protected(jsonb)', {
    owner,
    definer: true,
    config: ['search_path=pg_catalog'],
    acl: '{ue_external_read_reader=X/ue_external_read_reader}',
    definition: `CREATE OR REPLACE FUNCTION public.protected(p jsonb) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog AS $function$ BEGIN RETURN ${body}; END; $function$;`,
  })
const readerDump = (sql: string) =>
  section('FUNCTION', 'protected(jsonb)', sql).replace(
    'Owner: ue_v2_owner',
    'Owner: ue_external_read_reader',
  )

test('an existing isolated-reader function is replaced as its unchanged canonical owner through SET authority', async () => {
  const before = [...roles, readerRole, readerFunction('false')]
  const after = [...roles, readerRole, readerFunction('true')]
  const plan = await planCanonicalForwardUpgrade({
    before,
    after,
    dump: readerDump(
      'CREATE FUNCTION public.protected(p jsonb) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog AS $$ BEGIN RETURN true; END; $$; ALTER FUNCTION public.protected(p jsonb) OWNER TO ue_external_read_reader;',
    ),
  })
  const statements = plan.filter((statement) => statement.phase === 'function')
  assert.equal(statements.length, 2)
  assert(statements.every((statement) => statement.role === 'ue_external_read_reader'))
  assert(!plan.some((statement) => statement.phase === 'canonical-function-owner'))
  for (const statement of statements)
    await assertCanonicalFunctionReplacementStatement(statement, { before, target: after })
})

test('new isolated-reader functions retain owner-first creation and deferred owner handoff', async () => {
  const before = [...roles, readerRole]
  const after = [...before, readerFunction('true')]
  const plan = await planCanonicalForwardUpgrade({
    before,
    after,
    dump: readerDump(
      'CREATE FUNCTION public.protected(p jsonb) RETURNS boolean LANGUAGE plpgsql AS $$ BEGIN RETURN true; END; $$; ALTER FUNCTION public.protected(p jsonb) OWNER TO ue_external_read_reader;',
    ),
  })
  assert(plan.find((statement) => statement.phase === 'function')?.role === undefined)
  assert.equal(plan.filter((statement) => statement.phase === 'isolated-owner-handoff').length, 1)
})

test('replacement owner cannot be unknown, changed, undeclared or privileged', () => {
  for (const owner of ['azuresu', 'arbitrary_reader', 'union_eyes_runtime'])
    assert.throws(
      () =>
        canonicalFunctionReplacementRole(
          readerFunction('false', owner),
          readerFunction('true', owner),
          [...roles, readerRole, object('role', owner)],
        ),
      /OWNER_REFUSED/,
    )
  assert.throws(
    () =>
      canonicalFunctionReplacementRole(
        readerFunction('false'),
        readerFunction('true', 'ue_v2_owner'),
        [...roles, readerRole],
      ),
    /OWNER_CHANGED/,
  )
  assert.throws(
    () =>
      canonicalFunctionReplacementRole(
        readerFunction('false'),
        { ...readerFunction('true'), id: 'another(jsonb)' },
        [...roles, readerRole],
      ),
    /IDENTITY_REFUSED/,
  )
  assert.throws(
    () => canonicalFunctionReplacementRole(readerFunction('false'), readerFunction('true'), roles),
    /ROLE_UNDECLARED/,
  )
  for (const attribute of ['superuser', 'bypassrls', 'login', 'createrole', 'createdb', 'inherit'])
    assert.throws(
      () =>
        canonicalFunctionReplacementRole(readerFunction('false'), readerFunction('true'), [
          ...roles,
          { ...readerRole, definition: { ...readerRole.definition, [attribute]: true } },
        ]),
      /ROLE_PRIVILEGED/,
    )
})

test('private-owner statement capability refuses another function, body, attributes, extra SQL or actor', async () => {
  const before = [...roles, readerRole, readerFunction('false')],
    target = [...roles, readerRole, readerFunction('true')]
  const statement = {
    phase: 'function',
    object: 'protected(jsonb)',
    role: 'ue_external_read_reader',
    sql: String(readerFunction('true').definition.definition),
  }
  await assertCanonicalFunctionReplacementStatement(statement, { before, target })
  for (const delta of [
    { sql: statement.sql.replace('public.protected', 'public.other') },
    { sql: statement.sql.replace('RETURN true', 'RETURN false') },
    { sql: statement.sql.replace('SECURITY DEFINER', 'SECURITY INVOKER') },
    { sql: statement.sql.replace('TO pg_catalog', 'TO public') },
    { sql: statement.sql + ' SELECT true;' },
    { role: 'ue_v2_owner' },
    { object: 'other(jsonb)' },
    { phase: 'target-acl' },
    { sql: 'ALTER FUNCTION public.protected(jsonb) OWNER TO ue_v2_owner' },
  ])
    await assert.rejects(
      assertCanonicalFunctionReplacementStatement({ ...statement, ...delta }, { before, target }),
      /UE_UPGRADE_FUNCTION_REPLACEMENT_/,
    )
})

test('a catalog identity cannot authorize a target definition for a different function or overload', async () => {
  const before = [...roles, readerRole, readerFunction('false')]
  for (const definition of [
    String(readerFunction('true').definition.definition).replace(
      'public.protected',
      'public.other',
    ),
    String(readerFunction('true').definition.definition).replace('p jsonb', 'p text'),
  ]) {
    const target = [
      ...roles,
      readerRole,
      {
        ...readerFunction('true'),
        definition: { ...readerFunction('true').definition, definition },
      },
    ]
    await assert.rejects(
      assertCanonicalFunctionReplacementStatement(
        {
          phase: 'function',
          object: 'protected(jsonb)',
          role: 'ue_external_read_reader',
          sql: definition,
        },
        { before, target },
      ),
      /DEFINITION_IDENTITY_REFUSED/,
    )
  }
})

test('private-owner SET membership must already exist; it is never manufactured on refusal', async () => {
  for (const allowed of [false, null, undefined]) {
    const calls: unknown[][] = []
    const client = {
      query: async (...args: unknown[]) => {
        calls.push(args)
        return { rows: [{ allowed, isolated: true }] }
      },
    } as unknown as Pick<pg.Client, 'query'>
    await assert.rejects(
      assertCanonicalFunctionReplacementMembership(client, 'ue_external_read_reader'),
      /MEMBERSHIP_REQUIRED/,
    )
    assert.equal(calls.length, 1)
    assert.match(String(calls[0][0]), /^SELECT pg_has_role/)
  }
  for (const isolated of [false, null, undefined]) {
    const calls: unknown[][] = []
    const client = {
      query: async (...args: unknown[]) => {
        calls.push(args)
        return { rows: [{ allowed: true, isolated }] }
      },
    } as unknown as Pick<pg.Client, 'query'>
    await assert.rejects(
      assertCanonicalFunctionReplacementMembership(client, 'ue_external_read_reader'),
      /ROLE_PRIVILEGED/,
    )
    assert.equal(calls.length, 1)
    assert.match(String(calls[0][0]), /rolreplication OR rolinherit/)
  }
  const client = {
    query: async () => ({ rows: [{ allowed: true, isolated: true }] }),
  } as unknown as Pick<pg.Client, 'query'>
  await assertCanonicalFunctionReplacementMembership(client, 'ue_external_read_reader')
})
