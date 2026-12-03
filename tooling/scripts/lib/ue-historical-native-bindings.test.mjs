/** Pure refusal controls only; these do not replace actual SOURCE/PG16 issuance. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import {createHash} from 'node:crypto'
import { assertHistoricalProvisioningCohort, assertHistoricalNativeDispatch, assertHistoricalProtocolResults, NATIVE_HISTORICAL_BINDING_VERSION } from './ue-historical-native-bindings.mjs'
const original = JSON.parse(fs.readFileSync(new URL('./ue-historical-original-case-identities.json', import.meta.url)))
const definition = JSON.parse(fs.readFileSync(new URL('./ue-additional-historical-definition-v1.json', import.meta.url)))
const reference = name => ({ path: '/owned-private/' + name, sha256: 'a'.repeat(64) })
function input() {
  const sourceIds = ['1'.repeat(64), '2'.repeat(64)], validationIds = ['3'.repeat(64), '4'.repeat(64)]
  return { definition, originalCohort: original, sourceIds, validationIds, originalBindings: original.files.map(file => ({ file, caseProfile: reference(file), operatorCredential: reference(file + '.credential') })), additionalBindings: Object.keys(definition.profiles).map(profileId => ({ profileId, applicationReady: false, profileSha256: 'a'.repeat(64), sourceProfile: reference(profileId), basePreimage: reference('base'), operatorCredential: reference('credential'), sourcePublicationReceipt: reference('source-publication'), sourceContainerId: profileId.startsWith('CANONICAL_') ? sourceIds[1] : sourceIds[0], validationContainerId: profileId.startsWith('CANONICAL_') ? validationIds[1] : validationIds[0], caseKeys: definition.cases.filter(row => row.profile === profileId).map(row => row.caseKeySha256) })) }
}
test('exact54/12 composition retains five additional profiles and independent parents without application acceptance', () => {
  assert.deepEqual(assertHistoricalProvisioningCohort(input()), { originalCases: 54, additionalCases: 12, additionalProfiles: 5, applicationReady: false })
})
for (const [name, mutate] of [
  ['partial original cohort', value => { value.originalBindings.pop() }],
  ['duplicate original file', value => { value.originalBindings[0] = value.originalBindings[1] }],
  ['unrecognized original file', value => { value.originalBindings[0].file = 'enhanced-rbac.postgres.test.ts' }],
  ['partial additional profiles', value => { value.additionalBindings.pop() }],
  ['duplicate additional profile', value => { value.additionalBindings[0] = value.additionalBindings[1] }],
  ['missing original additional identity', value => { value.additionalBindings[0].caseKeys.pop() }],
  ['copied source and validation parent', value => { value.validationIds[0] = value.sourceIds[0] }],
  ['unqualified source parent substitution', value => { value.additionalBindings[0].sourceContainerId = 'f'.repeat(64) }],
  ['wrong profile bytes', value => { value.additionalBindings[0].profileSha256 = 'b'.repeat(64) }],
  ['application-ready boolean', value => { value.additionalBindings[0].applicationReady = true }],
  ['missing source publication', value => { delete value.additionalBindings[0].sourcePublicationReceipt }],
]) test(name + ' refuses before any connection or creation', () => { const value = input(); mutate(value); assert.throws(() => assertHistoricalProvisioningCohort(value)) })
function dispatch() { return { version: NATIVE_HISTORICAL_BINDING_VERSION, applicationReady: false, sourceValidationDistinct: true, originalCases: 54, additionalCases: 12, originalBindings: input().originalBindings } }
test('current mixed files are not redirected to historical mode', () => {
  assert.equal(assertHistoricalNativeDispatch(dispatch(), 'schema-convergence.postgres.test.ts'), null)
  assert.equal(assertHistoricalNativeDispatch(dispatch(), 'case-procedure-sources.postgres.test.ts'), null)
})
test('only a fixed original54 file receives its explicit private binding', () => {
  const value = dispatch(), row = assertHistoricalNativeDispatch(value, original.files[0])
  assert.equal(row.file, original.files[0])
})
test('same-length unknown cohort cannot launder a nonhistorical file into mode0', () => {
  const value = dispatch(); value.originalBindings[0].file = 'case-procedure-sources.postgres.test.ts'
  assert.throws(() => assertHistoricalNativeDispatch(value, 'case-procedure-sources.postgres.test.ts'))
})
function results() {
  const suites = new Map()
  for (const row of [...original.cases, ...definition.cases]) {
    if (!suites.has(row.file)) suites.set(row.file, { name: '/workspace/' + row.file, assertionResults: [] })
    suites.get(row.file).assertionResults.push({ fullName: row.fullName, status: 'passed' })
  }
  return { testResults: [...suites.values()] }
}
test('all66 exact identities must pass once while remaining separate cohorts', () => {
  assert.deepEqual(assertHistoricalProtocolResults(results(), original.cases, definition.cases), { original54Passed: 54, additional12Passed: 12, applicationReady: false })
})
for (const status of ['failed', 'pending', 'skipped', 'todo']) test('protocol ' + status + ' cannot become a pass', () => {
  const value = results(); value.testResults[0].assertionResults[0].status = status
  assert.throws(() => assertHistoricalProtocolResults(value, original.cases, definition.cases))
})
test('a duplicate title execution cannot substitute for a missing identity', () => {
  const value = results(); value.testResults[0].assertionResults.push(value.testResults[0].assertionResults[0])
  assert.throws(() => assertHistoricalProtocolResults(value, original.cases, definition.cases))
})

test('the actual closed-loader preflight refuses missing, extra, changed or current-application measurement inputs',()=>{
 const text=fs.readFileSync(new URL('./ue-historical-profile-programmes/register-published-source-graph.mjs',import.meta.url),'utf8');
 const begin=text.indexOf('const configPath='),end=text.indexOf('const emit=');assert(begin>=0&&end>begin);const body=text.slice(begin,end);
 const W='/owned-checkout',configPath='/private/config.json',digest=bytes=>createHash('sha256').update(bytes).digest('hex');
 const names=['tooling/scripts/lib/ue-historical-profile-programmes/register-published-source-graph.mjs','tooling/scripts/lib/ue-historical-profile-programmes/measure-published-declarations.mjs','tooling/scripts/lib/ue-historical-profile-programmes/assess-published-declared-relations.mjs','tooling/scripts/lib/ue-historical-module-namespace.mjs'];
 function execute(change=()=>{}){
  const buffers=new Map(names.map(name=>[W+'/'+name,Buffer.from('exact-owned-wrapper:'+name)]));
  const config={role:'INDEPENDENT_SOURCE_MEASUREMENT',applicationReady:false,trustedMeasurementInputs:names.map(name=>({path:W+'/'+name,sha256:digest(buffers.get(W+'/'+name))}))};change(config,buffers);
  buffers.set(configPath,Buffer.from(JSON.stringify(config)));const sandbox={assert,path,digest,W,process:{argv:['node','worker',configPath,digest(buffers.get(configPath))]},fs:{readFileSync:name=>{assert(buffers.has(name),'Unprovided source access is forbidden');return buffers.get(name)}}};
  return vm.runInNewContext(body+'trustedMeasurement.size',sandbox,{timeout:1000});
 }
 assert.equal(execute(),4);
 for(const mutate of[
  config=>config.trustedMeasurementInputs.pop(),
  config=>config.trustedMeasurementInputs.push(config.trustedMeasurementInputs[0]),
  config=>{config.trustedMeasurementInputs[0]=config.trustedMeasurementInputs[1]},
  config=>{config.trustedMeasurementInputs[0].path=W+'/apps/union-eyes/lib/unreviewed.ts'},
  (config,buffers)=>buffers.set(config.trustedMeasurementInputs[0].path,Buffer.from('changed-source')),
  config=>{config.role='VALIDATION_TARGET_AUTHORING_EXPECTED_STATE'},
  config=>{config.applicationReady=true},
 ])assert.throws(()=>execute(mutate));
});
