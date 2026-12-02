import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { historicalQualificationOptions, validateHistoricalOwnedContainer, HISTORICAL_PREFIX_ID } from './ue-historical-qualification.mjs'

const env = () => ({ UE_HISTORICAL_QUALIFICATION_PREFIX: HISTORICAL_PREFIX_ID, QA_TEST_ENV: 'true', UE_ENVIRONMENT: 'local', NODE_ENV: 'development', UE_CANONICAL_BOOTSTRAP_V2: '0', UE_RUNTIME_STATE_DIR: '/owned/.ue-runtime/runs/hist-proof' })
const fixtureUrl = new URL('postgres://127.0.0.1:55488/ue_runtime')
fixtureUrl.username = 'uev2admin'
fixtureUrl.password = randomUUID()
const url = fixtureUrl.toString()
const owner = 'a'.repeat(32)
const image = 'pgvector/pgvector:fixture@sha256:' + 'b'.repeat(64)
const context = () => historicalQualificationOptions(env(), url)
const actual = () => ({ Name: '/ue-runtime-pg-hist-proof', State: { Running: true }, Config: { Image: image, Labels: { 'nzila.mission': 'UE_DISPOSABLE_LOCAL_RUNTIME', 'nzila.qualification-owner': owner } }, NetworkSettings: { Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '55488' }] } } })

test('ordinary bootstrap does not parse historical-only configuration', () => {
  assert.equal(historicalQualificationOptions({}, 'not-a-database-url'), null)
})
test('requires exact named local QA db-only historical context', () => {
  assert.equal(context().container, 'ue-runtime-pg-hist-proof')
  for (const change of [
    { UE_HISTORICAL_QUALIFICATION_PREFIX: 'unknown' }, { QA_TEST_ENV: 'false' },
    { UE_ENVIRONMENT: 'staging' }, { NODE_ENV: 'production' }, { UE_CANONICAL_BOOTSTRAP_V2: '1' },
    { UE_LINEAGE_REPLAY_OVERRIDE: '1' }, { UE_DB_RESTORE_SNAPSHOT_URL: 'synthetic-locator' },
    { UE_RUNTIME_STATE_DIR: '/owned/.ue-runtime/runs/current-app' },
  ]) assert.throws(() => historicalQualificationOptions({ ...env(), ...change }, url))
})
test('refuses remote, alternate-database, alternate-user and decorated URLs', () => {
  for (const change of [
    value => { value.hostname = 'staging.example.invalid' }, value => { value.pathname = '/customer_data' },
    value => { value.username = 'application_user' }, value => { value.search = '?options=unsafe' },
    value => { value.hash = 'unsafe' },
  ]) { const altered = new URL(url); change(altered); assert.throws(() => historicalQualificationOptions(env(), altered.toString())) }
})
test('requires actual exact owned pinned running loopback container metadata', () => {
  validateHistoricalOwnedContainer(actual(), context(), owner, image)
  for (const change of [
    value => { value.Name = '/other' }, value => { value.State.Running = false },
    value => { value.Config.Labels['nzila.qualification-owner'] = 'c'.repeat(32) },
    value => { value.Config.Image = 'postgres:16' },
    value => { value.NetworkSettings.Ports['5432/tcp'][0].HostIp = '0.0.0.0' },
    value => { value.NetworkSettings.Ports['5432/tcp'][0].HostPort = '5432' },
  ]) { const altered = actual(); change(altered); assert.throws(() => validateHistoricalOwnedContainer(altered, context(), owner, image)) }
})
