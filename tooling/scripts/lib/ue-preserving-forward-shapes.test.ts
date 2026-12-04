import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {preservingShapeSource,sourceAddedColumnStatement,sourceExistingColumnStatements} from './ue-preserving-forward-shapes'
import source from './ue-preserving-forward-shape-source.json'
import {assertStoredShapePreserved,planCanonicalForwardUpgrade,type UpgradeObject} from './ue-v2-forward-upgrade'
const column=(id:string,delta:Record<string,unknown>={}):UpgradeObject=>({kind:'column',id,definition:{type:'text',notnull:false,identity:'',generated:'',collation:'"default"',default:null,...delta}})
const relation=(id:string):UpgradeObject=>({kind:'relation',id,definition:{kind:'r'}})
const roles:UpgradeObject[]=[{kind:'role',id:'ue_v2_owner',definition:{}},{kind:'role',id:'union_eyes_runtime',definition:{}}]
test('bundled transition sources are byte-identical to existing immutable migrations',()=>{
  for(const entry of source){
    const bytes=readFileSync(new URL('../../../'+entry.path,import.meta.url))
    assert.equal(bytes.toString(),entry.sql)
    assert.equal(createHash('sha256').update(bytes).digest('hex'),entry.sha256)
  }
})
test('the ordinary public stored-shape guard still refuses casts, nullability changes and backfills',()=>{
  assert.throws(()=>assertStoredShapePreserved([column('public.member_history_events.user_id',{type:'uuid',collation:null})],[column('public.member_history_events.user_id')]),/STORED_SHAPE_CHANGED/)
  assert.throws(()=>assertStoredShapePreserved([column('public.deadline_reassignment_convergence.grievance_id',{notnull:true})],[column('public.deadline_reassignment_convergence.grievance_id')]),/STORED_SHAPE_CHANGED/)
  assert.throws(()=>assertStoredShapePreserved([relation('public.claim_deadlines')],[relation('public.claim_deadlines'),column('public.claim_deadlines.confirmation_status',{notnull:true})]),/COLUMN_BACKFILL_REFUSED/)
})
test('declared initialization preserves unresolved and legacy states and retires temporary defaults',async()=>{
  const source=await preservingShapeSource()
  for(const [id,type,initial]of [
    ['public.member_history_events.identity_state','text',"'legacy_unresolved'"],
    ['public.claim_deadlines.confirmation_status','character varying(32)',"'LEGACY_RECORDED'"],
    ['public.claim_deadlines.calculation_provenance','jsonb',"'{}'::jsonb"],
  ]){
    const statements=await sourceAddedColumnStatement(source,column(id,{type,notnull:true}))
    assert.equal(statements?.length,2)
    assert(statements![0].sql.endsWith('NOT NULL DEFAULT '+initial))
    assert(statements![1].sql.endsWith(' DROP DEFAULT'))
    assert(!statements!.some(s=>/UPDATE|DELETE|INSERT|CASCADE|SYSTEM_CALCULATED|'canonical'/.test(s.sql)))
  }
  const reminder=await sourceAddedColumnStatement(source,column('public.claim_deadlines.reminder_days',{type:'integer[]',collation:null}))
  assert(reminder?.[0].sql.endsWith('DEFAULT ARRAY[7,3,1]'))
  const cases=await sourceAddedColumnStatement(source,column('public.deadline_reassignment_convergence.case_kind',{notnull:true,default:"'grievance'::text"}))
  assert.equal(cases?.length,1)
  // A retained ongoing default is stored exactly as the canonical target spells it (length typmod included).
  const status=await sourceAddedColumnStatement(source,column('public.claim_deadlines.confirmation_status',{type:'character varying(32)',notnull:true,default:"'LEGACY_RECORDED'::character varying(32)"}))
  assert.deepEqual(status?.map(s=>s.phase),['source-initialized-column','source-initialization-default-spelling'])
  assert(status![1].sql.endsWith(`SET DEFAULT 'LEGACY_RECORDED'::character varying(32)`))
})
test('source initialization rejects substituted type, nullability, default, identity and generated values',async()=>{
  const source=await preservingShapeSource(),id='public.member_history_events.identity_state'
  for(const delta of [{type:'uuid'},{notnull:false},{default:"'canonical'::text"},{identity:'a'},{generated:'s'},{type:'text DEFAULT malicious()'},{type:'text -- discard constraints'},{type:'text/*discard constraints*/'}])
    await assert.rejects(sourceAddedColumnStatement(source,column(id,{notnull:true,...delta})),/UE_UPGRADE_/)
  assert.equal(await sourceAddedColumnStatement(source,column('public.unreviewed.identity_state',{notnull:true})),undefined)
  await assert.rejects(sourceAddedColumnStatement({version:'UE_PRESERVING_FORWARD_SHAPE_SOURCE/1'},column(id,{notnull:true})),/GENUINE_SHAPE_SOURCE_REQUIRED/)
})
test('only declared case-pointer relaxations and UUID spelling transitions are emitted',async()=>{
  const source=await preservingShapeSource()
  const before=[column('public.member_history_events.user_id',{type:'uuid',collation:null}),column('public.deadline_reassignment_convergence.grievance_id',{type:'uuid',collation:null,notnull:true})]
  const after=[column('public.member_history_events.user_id'),column('public.deadline_reassignment_convergence.grievance_id',{type:'uuid',collation:null})]
  const statements=sourceExistingColumnStatements(source,before,after)
  assert.equal(statements.length,2)
  assert(statements[0].sql.endsWith('TYPE text USING "user_id"::text'))
  assert(statements[1].sql.endsWith('"grievance_id" DROP NOT NULL'))
  for(const id of ['public.claims.member_id','public.other.user_id'])
    assert.deepEqual(sourceExistingColumnStatements(source,[column(id,{type:'uuid',collation:null})],[column(id)]),[])
})
test('the actual planner consumes fixed source declarations and continues refusing unrelated stored changes',async()=>{
  const before=[...roles,relation('public.member_history_events'),column('public.member_history_events.user_id',{type:'uuid',collation:null,notnull:true})]
  const after=[...roles,relation('public.member_history_events'),column('public.member_history_events.user_id',{notnull:true}),column('public.member_history_events.identity_state',{notnull:true})]
  const plan=await planCanonicalForwardUpgrade({before,after,dump:'-- Name: public; Type: SCHEMA; Schema: -; Owner: ue_v2_owner\n--\nCREATE SCHEMA public;\n'})
  assert(plan.some(s=>s.phase==='source-lossless-identity-spelling'))
  assert(plan.some(s=>s.phase==='source-initialized-column'))
  assert(plan.some(s=>s.phase==='source-initialization-default-retired'))
  for(const delta of [{type:'integer'},{notnull:false},{default:"'new'::text"},{collation:'"C"'}])
    await assert.rejects(planCanonicalForwardUpgrade({before,after:after.map(o=>o.id==='public.member_history_events.user_id'?{...o,definition:{...o.definition,...delta}}:o),dump:'-- Name: public; Type: SCHEMA; Schema: -; Owner: ue_v2_owner\n--\nCREATE SCHEMA public;\n'}),/STORED_SHAPE_CHANGED/)
})
test('an existing column gains only the constant default its own target CREATE TABLE declares, as metadata',async()=>{
  const before=[...roles,relation('public.sample_rows'),column('public.sample_rows.state',{notnull:true})]
  const after=[...roles,relation('public.sample_rows'),column('public.sample_rows.state',{notnull:true,default:"'draft'::text"})]
  const table=(clause:string)=>'--\n-- Name: sample_rows; Type: TABLE; Schema: public; Owner: ue_v2_owner\n--\n\nCREATE TABLE public.sample_rows (\n    state text '+clause+'NOT NULL\n);\n'
  const plan=await planCanonicalForwardUpgrade({before,after,dump:table("DEFAULT 'draft'::text ")})
  assert.deepEqual(plan.filter(s=>s.phase==='constant-default-addition').map(s=>s.sql),['ALTER TABLE "public"."sample_rows" ALTER COLUMN "state" SET DEFAULT \'draft\'::text'])
  // The catalogue alone is not a declaration, a different declared value is not this default, and a computed default is never added.
  await assert.rejects(planCanonicalForwardUpgrade({before,after,dump:table('')}),/STORED_SHAPE_CHANGED/)
  await assert.rejects(planCanonicalForwardUpgrade({before,after,dump:table("DEFAULT 'other'::text ")}),/STORED_SHAPE_CHANGED/)
  const computed=after.map(o=>o.id==='public.sample_rows.state'?{...o,definition:{...o.definition,default:'gen_random_uuid()'}}:o)
  await assert.rejects(planCanonicalForwardUpgrade({before,after:computed,dump:table('DEFAULT gen_random_uuid() ')}),/STORED_SHAPE_CHANGED/)
})
test('a governed decision column loses a retained default that implied the decision; no other default is dropped',async()=>{
  const dump='--\n-- Name: public; Type: SCHEMA; Schema: -; Owner: ue_v2_owner\n--\nCREATE SCHEMA public;\n'
  const before=[...roles,relation('public.voter_eligibility'),column('public.voter_eligibility.is_eligible',{type:'boolean',default:'true'}),relation('public.sample_rows'),column('public.sample_rows.state',{default:"'draft'::text"})]
  const after=[...roles,relation('public.voter_eligibility'),column('public.voter_eligibility.is_eligible',{type:'boolean'}),relation('public.sample_rows'),column('public.sample_rows.state',{default:"'draft'::text"})]
  const plan=await planCanonicalForwardUpgrade({before,after,dump})
  assert.deepEqual(plan.filter(s=>s.phase==='decision-default-retirement').map(s=>s.sql),['ALTER TABLE "public"."voter_eligibility" ALTER COLUMN "is_eligible" DROP DEFAULT'])
  const dropped=after.map(o=>o.id==='public.sample_rows.state'?{...o,definition:{...o.definition,default:null}}:o)
  await assert.rejects(planCanonicalForwardUpgrade({before,after:dropped,dump}),/STORED_SHAPE_CHANGED:public.sample_rows.state:default/)
})
test('the post-upgrade reference does not retain a decision default the plan retires, and still retains any other predecessor-only object',async()=>{
  const {forwardTargetReference}=await import('./ue-v2-forward-upgrade-runtime')
  const object=(kind:string,id:string)=>({kind,id,definition:{}}) as never
  const before=[object('column_default','public.voter_eligibility.is_eligible'),object('column_default','public.legacy_rows.state')]
  const statements=[{phase:'decision-default-retirement',object:'public.voter_eligibility.is_eligible',sql:'ALTER TABLE "public"."voter_eligibility" ALTER COLUMN "is_eligible" DROP DEFAULT'}]
  const {retained}=forwardTargetReference({before,target:[],statements} as never)
  assert.deepEqual(retained.map((o:{kind:string;id:string})=>`${o.kind}|${o.id}`),['column_default|public.legacy_rows.state'])
})
test('an added constant default uses the target catalogue expression, length typmod included',async()=>{
  const before=[...roles,relation('public.sample_rows'),column('public.sample_rows.state',{type:'character varying(32)',notnull:true})]
  const after=[...roles,relation('public.sample_rows'),column('public.sample_rows.state',{type:'character varying(32)',notnull:true,default:"'draft'::character varying"}),
    {kind:'column_default',id:'public.sample_rows.state',definition:{expression:"'draft'::character varying(32)",generated:''}} as UpgradeObject]
  const dump='--\n-- Name: sample_rows; Type: TABLE; Schema: public; Owner: ue_v2_owner\n--\n\nCREATE TABLE public.sample_rows (\n    state character varying(32) DEFAULT \'draft\'::character varying NOT NULL\n);\n'
  const plan=await planCanonicalForwardUpgrade({before,after,dump})
  assert.deepEqual(plan.filter(s=>s.phase==='constant-default-addition').map(s=>s.sql),['ALTER TABLE "public"."sample_rows" ALTER COLUMN "state" SET DEFAULT \'draft\'::character varying(32)'])
})
