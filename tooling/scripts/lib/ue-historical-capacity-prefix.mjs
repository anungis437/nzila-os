/** Native protocol programme compiler. It reads only pinned independent publication and released SQL.
 * Restoring observed metadata is not historical prefix execution; executing these
 * managed deltas qualifies only the two 0113 constructor/replay protocol cases. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import * as baselineModule from './ue-observed-forward-baseline.ts';
import{publishedDependencyExports}from'./ue-historical-module-namespace.mjs';
const{loadObservedForwardBaseline}=publishedDependencyExports(baselineModule,['loadObservedForwardBaseline']);
const hash=value=>createHash('sha256').update(value).digest('hex');
export const CAPACITY_BASELINE_SHA='702a07dabdb2a04b8efffa6b7aef0daa6e5b55b850a24c601bf078967d44ecdc';
export const CAPACITY_APPLICATION_SOURCE='6a60c95c9de17e9343e0414bb51766afbc190054';
const released=Object.freeze([
 ['0094_procedural_rules.sql','42d6117ab33f06664610d4c1201fadd83e0928faf93eb6d2392516e2922be495'],
 ['0095_representation_workflows.sql','40ae6b8d382098aaeafe7cc14e50398670b1eb01a9961f5312476391dfc68446'],
 ['0097_grievance_handoff_packets.sql','bccd668a5920eed621672a4b21152388fe9f27e5792044a1179f234601637b61'],
 ['0104_case_procedure_sources.sql','0c062fdce555e45c612660ad4e643e5efcfdedac89426d3aa4c767fff862c0d2'],
 ['0110_authority_platform_kind_parity.sql','33d1cdfcb0a74d5640ecf78aabf68ca2af6eebd5efeaacd90840979ccf78eeb6'],
]);
const finalFile=['0113_local_member_capacity_convergence.sql','b604f348a787130952167fc630306a39356cba174ed5a87c8d5b35a37d5b0696'];
export const CAPACITY_DESCRIPTOR_QUERY=`WITH expected AS(SELECT unnest($1::text[]) signature) SELECT expected.signature,
 jsonb_build_object('schema',n.nspname,'name',p.proname,'signature',expected.signature,'owner',pg_get_userbyid(p.proowner),'bodyDigest',encode(sha256(convert_to(p.prosrc,'UTF8')),'hex'),'language',l.lanname,'volatility',p.provolatile::text,'definer',p.prosecdef,'strict',p.proisstrict,'leakproof',p.proleakproof,'returns',p.prorettype::regtype::text,'returnsSet',p.proretset,'argumentNames',to_jsonb(p.proargnames),'argumentModes',to_jsonb(p.proargmodes::text[]),'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(x.type_oid,NULL) FROM unnest(COALESCE(p.proallargtypes,p.proargtypes::oid[]))x(type_oid))),'defaultCount',p.pronargdefaults,'defaults',pg_get_expr(p.proargdefaults,0),'config',to_jsonb(p.proconfig),'parallel',p.proparallel::text,'kind',p.prokind::text,'variadic',p.provariadic::regtype::text,'cost',p.procost,'rows',p.prorows,'support',p.prosupport::regproc::text,'executeAcl',(SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable) ORDER BY a.grantee),'[]'::jsonb)FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner)))a WHERE a.privilege_type='EXECUTE')) descriptor FROM expected JOIN pg_proc p ON p.oid=to_regprocedure(expected.signature) JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang ORDER BY expected.signature`;
const owned=new WeakMap();
function readBound(reference){assert.ok(path.isAbsolute(reference.path));assert.match(reference.sha256,/^[a-f0-9]{64}$/);assert.ok(fs.lstatSync(reference.path).isFile());const bytes=fs.readFileSync(reference.path);assert.equal(hash(bytes),reference.sha256,'CAPACITY_SOURCE_BYTES_CHANGED: '+reference.path);return bytes}
const bodyOf=definition=>{const m=definition.match(/\bAS (\$[^$]*\$)([\s\S]*?)\1/);assert.ok(m,'Published complete function definition required');return m[2]};
const sqlJson=(sql,name)=>{const matches=[...sql.matchAll(new RegExp('\\b'+name+" jsonb:='((?:''|[^'])*)'::jsonb;",'g'))];assert.equal(matches.length,1);return JSON.parse(matches[0][1].replaceAll("''","'"))};
/** Exact delimiter convention is the released platform executor convention;
 * no SQL is changed, and every statement byte sequence is bound individually. */
export function compileCapacityManagedPrefix({repoRoot,baselineManifestPath,baselineLayout}){
 const baseline=loadObservedForwardBaseline(baselineManifestPath,CAPACITY_BASELINE_SHA,baselineLayout),manifest=baseline.manifest;
 assert.equal(manifest.applicationSourceSha,CAPACITY_APPLICATION_SOURCE);
 assert.equal(manifest.version,'UE_OBSERVED_CANONICAL_FORWARD_BASELINE/1');
 const catalogue=baseline.catalog;assert.equal(catalogue.length,24885);
 const byKind=kind=>new Map(catalogue.filter(row=>row.kind===kind).map(row=>[row.id,row]));
 const functions=byKind('function'),relations=byKind('relation'),columns=byKind('column'),indexes=byKind('index');
 const expectedBaselineBodies={
  'ue_case_scope_amendment_authorized(uuid,uuid,uuid)':'73ee7ef77bf48e8f3719d33fcc8a8cb2c4e3dfa7cc69b90b2038577a7b4fa8e6',
  'ue_authority_guard_issuer()':'df8448f85419ea7908c87e28805e77e73b6b4eeaed82dedcaf7ecfe3a98a02bc',
  'ue_case_domain_authorized(uuid,uuid,text)':'3fc130d47c93249672ea9c73ba41546088d4bceee5776ebb15d12a8fded938d0',
  'ue_lock_queued_mail_authority()':'17175d510d2b7630b7b98fca30fc38ec27304c194b66917448e0749d5e5198a6',
 };
 const baselineFunctions=Object.entries(expectedBaselineBodies).map(([signature,bodyDigest])=>{const row=functions.get(signature);assert.ok(row,signature);assert.equal(hash(bodyOf(row.definition.definition)),bodyDigest,signature);return {signature,bodyDigest,owner:row.definition.owner,acl:row.definition.acl,config:row.definition.config}});
 assert.ok(!functions.has('ue_load_deadline_reminder(uuid,jsonb,boolean)'),'Published reminder must genuinely be absent before0104');
 const sqlByPhase=new Map();const phases=[];const knownRelations=new Set(relations.keys());
 for(const [name,sha256]of [...released,finalFile]){
  const relative='apps/union-eyes/db/migrations-platform/'+name,sql=readBound({path:path.join(repoRoot,relative),sha256}).toString();
  const statements=sql.split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean);assert.ok(statements.length);
  const created=[...sql.matchAll(/CREATE TABLE(?: IF NOT EXISTS)?\s+(?:public\.)?([a-z_]+)/gi)].map(m=>'public.'+m[1]);
  for(const name of created){assert.ok(!knownRelations.has(name),'Existing relation must never be replaced: '+name);knownRelations.add(name)}
  for(const m of sql.matchAll(/REFERENCES\s+(?:public\.)?([a-z_]+)/gi))assert.ok(knownRelations.has('public.'+m[1]),'Unresolved released parent: '+m[1]);
  if(name==='0104_case_procedure_sources.sql'){
   for(const m of sql.matchAll(/ALTER TABLE public\.([a-z_]+)(.*?);/gs))for(const c of m[2].matchAll(/ADD COLUMN\s+([a-z_]+)/g))assert.ok(!columns.has('public.'+m[1]+'.'+c[1]),'Released addition collides with baseline column');
   for(const m of sql.matchAll(/CREATE UNIQUE INDEX ([a-z_]+)/g))assert.ok(![...indexes.keys()].some(k=>k==='public.'+m[1]||k.endsWith('.'+m[1])),'Released index collides');
   const reminder=sql.match(/CREATE FUNCTION public\.ue_load_deadline_reminder\([^]*?AS (\$ue_deadline\$)([^]*?)\1/);assert.ok(reminder);assert.equal(hash(reminder[2]),'d44ad871484ff3dfa578b3bd2af42cfa8f34ef322ef9c9699064e30a4bbcc22b');
  }
  phases.push({id:name.slice(0,4),path:relative,sha256,statementCount:statements.length,statements:statements.map((text,index)=>({ordinal:index+1,sha256:hash(text)})),createdRelations:created});sqlByPhase.set(name.slice(0,4),sql);
 }
 const final=sqlByPhase.get('0113'),finalMatches=[...final.matchAll(/\n  profiles:='((?:''|[^'])*)'::jsonb;/g)];assert.equal(finalMatches.length,1);/* the final reassignment, not the declared predecessor iteration list, is the post-0113 state */const after=JSON.parse(finalMatches[0][1].replaceAll("''","'")),accepted=sqlJson(final,'accepted_profiles');assert.equal(after.length,3);assert.equal(accepted.length,6);
 for(const descriptor of after)assert.ok(accepted.some(d=>JSON.stringify(d)===JSON.stringify(descriptor)));
 const programme=Object.freeze({version:'UE_SOURCE_QUALIFIED_CAPACITY_MANAGED_PREFIX/1',baselineManifest:{path:baselineManifestPath,sha256:CAPACITY_BASELINE_SHA},applicationSource:CAPACITY_APPLICATION_SOURCE,baselineObjectCount:24885,baselineFunctions,absentReminder:'public.ue_load_deadline_reminder(uuid,jsonb,boolean)',phases,afterDescriptors:after,acceptedDescriptors:accepted,scope:'TWO_0113_CONSTRUCTOR_REPLAY_PROTOCOL_CASES_ONLY',historicalPrefixExecutionProven:false,currentApplicationQualified:false,stagingAcceptance:false,bodyUpgradeClaim:false});
 owned.set(programme,sqlByPhase);return programme;
}
/** The guarded parent controller must first independently restore/qualify702a
 * using the shipped observed-baseline restore. This executes exact immutable
 * managed deltas under the real protected owner, retaining failure evidence. */
export async function applyCapacityManagedPhase(programme,client,phase,purpose='SOURCE'){
 assert.ok(['SOURCE','VALIDATION'].includes(purpose));
 const sqlByPhase=owned.get(programme);assert.ok(sqlByPhase,'Source-compiled capacity programme required');assert.ok(sqlByPhase.has(phase));
 const p=client.connectionParameters;assert.equal(p.host,'127.0.0.1');assert.match(p.database,purpose==='SOURCE'?/^ue_native_capacity_src_[a-f0-9]{16}$/:/^ue_native_capacity_val_[a-f0-9]{16}$/);assert.equal(p.user,'ue_v2_fixture_installer');
 const identity=(await client.query('SELECT current_database() AS database,session_user AS operator,pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname=current_database()')).rows[0];assert.equal(identity.database,p.database);assert.equal(identity.operator,'ue_v2_fixture_installer');assert.equal(identity.owner,'ue_v2_owner');
 await client.query('BEGIN;SET LOCAL ROLE ue_v2_owner;SET LOCAL search_path=public,pg_catalog,pg_temp');
 try{await client.query(sqlByPhase.get(phase));await client.query('COMMIT');return {phase,sha256:programme.phases.find(p=>p.id===phase).sha256,sourceOnly:purpose==='SOURCE',protocolCasesExecuted:false}}
 catch(error){await client.query('ROLLBACK');throw error}
}
