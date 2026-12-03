/** Fail-closed composition of independently produced SOURCE/validation bindings. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
const ORIGINAL_FILES=JSON.parse(fs.readFileSync(new URL('./ue-historical-original-case-identities.json',import.meta.url))).files
export const NATIVE_HISTORICAL_BINDING_VERSION = 'UE_NATIVE_QUALIFIED_HISTORICAL_DISPATCH/1'
const digest = value => assert.match(value, /^[a-f0-9]{64}$/)
const bound = file => { assert(file && typeof file.path === 'string' && file.path.startsWith('/')); digest(file.sha256) }
export function assertHistoricalProvisioningCohort({ definition, originalCohort, originalBindings, additionalBindings, sourceIds, validationIds }) {
  assert.equal(originalCohort.originalCases, 54)
  assert.equal(originalCohort.files.length, 6)
  assert.deepEqual(originalBindings.map(row => row.file).sort(), [...originalCohort.files].sort(), 'Exact original six-file context required')
  assert.equal(new Set(originalBindings.map(row => row.file)).size, 6)
  assert.equal(sourceIds.length, 2); assert.equal(validationIds.length, 2)
  for (const id of [...sourceIds, ...validationIds]) digest(id)
  assert.equal(new Set([...sourceIds, ...validationIds]).size, 4, 'Each source/validation compiler must be independently owned')
  const profiles = [...new Set(definition.cases.map(row => row.profile))].sort()
  assert.deepEqual(additionalBindings.map(row => row.profileId).sort(), profiles, 'Every required additional profile must be present exactly once')
  const actualKeys = []
  for (const row of additionalBindings) {
    assert.equal(row.applicationReady, false)
    assert.equal(row.profileSha256, row.sourceProfile.sha256)
    assert(sourceIds.includes(row.sourceContainerId)); assert(validationIds.includes(row.validationContainerId))
    assert.notEqual(row.sourceContainerId, row.validationContainerId)
    const keys = definition.cases.filter(spec => spec.profile === row.profileId).map(spec => spec.caseKeySha256)
    assert.deepEqual([...row.caseKeys].sort(), keys.sort(), 'Exact original case multiset required')
    actualKeys.push(...row.caseKeys)
    for (const file of [row.sourceProfile, row.basePreimage, row.operatorCredential, row.sourcePublicationReceipt]) bound(file)
  }
  assert.equal(actualKeys.length, 12); assert.equal(new Set(actualKeys).size, 12)
  return { originalCases: 54, additionalCases: 12, additionalProfiles: profiles.length, applicationReady: false }
}
export function assertHistoricalNativeDispatch(config, file) {
  assert.equal(config.version, NATIVE_HISTORICAL_BINDING_VERSION)
  assert.equal(config.applicationReady, false)
  assert.equal(config.sourceValidationDistinct, true)
  assert.equal(config.originalCases, 54); assert.equal(config.additionalCases, 12)
  assert.equal(config.originalBindings.length, 6)
  assert.deepEqual(config.originalBindings.map(row => row.file).sort(), [...ORIGINAL_FILES].sort(), 'The fixed original six-file set cannot be changed')
  const matches = config.originalBindings.filter(row => row.file === file)
  assert(matches.length <= 1, 'Duplicate original context binding')
  if (!matches.length) return null
  const row = matches[0]
  bound(row.caseProfile); bound(row.operatorCredential)
  return row
}
export function assertHistoricalProtocolResults(results, originalCases, additionalCases) {
  const rows = (results.testResults ?? []).flatMap(suite => (suite.assertionResults ?? []).map(row => ({ file: suite.name.replaceAll('\\', '/').split('/').at(-1), ...row })))
  const identity = row => row.file + '\0' + row.fullName
  for (const group of [originalCases, additionalCases]) {
    const expected = group.map(identity).sort()
    assert.equal(new Set(expected).size, expected.length, 'Frozen protocol identities must be unique')
    for (const key of expected) {
      const actual = rows.filter(row => identity(row) === key)
      assert.equal(actual.length, 1, 'Every original protocol identity must execute once: ' + key)
      assert.equal(actual[0].status, 'passed', 'Protocol failure/skip cannot qualify: ' + key)
    }
  }
  assert.equal(originalCases.length, 54); assert.equal(additionalCases.length, 12)
  return { original54Passed: 54, additional12Passed: 12, applicationReady: false }
}

/** Separate sibling result scope; never grows either fixed historical cohort. */
export function assertLibrarySiblingResults(results,cohort){
 assert.equal(cohort.file,'enhanced-rbac.postgres.test.ts');assert.equal(cohort.cases.length,26);assert.equal(cohort.original54Changed,false);assert.equal(cohort.original953Changed,false);assert.equal(cohort.additional12Changed,false);
 const actual=(results.testResults??[]).filter(suite=>suite.name.replaceAll('\\','/').split('/').at(-1)===cohort.file).flatMap(suite=>suite.assertionResults??[]);
 assert.equal(actual.length,26);assert.equal(new Set(cohort.cases.map(row=>row.fullName)).size,26);
 for(const expected of cohort.cases){const matches=actual.filter(row=>row.fullName===expected.fullName);assert.equal(matches.length,1);assert.equal(matches[0].status,'passed')}
 return{library26Passed:26,original54Expanded:false,additional12Expanded:false};
}
