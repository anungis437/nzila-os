/** Genuine installer identity in an already-owned disposable native clone. */
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { assertMinimumInstaller } from '../../scripts/bootstrap-v2/minimum-installer'
import { nativeActionUrl } from '../../scripts/runtime/native-canonical-fixture'

export async function openRestrictedNativeInstaller(operatorUrl: string) {
  const target = new URL(operatorUrl)
  assert.equal(process.env.UE_NATIVE_OPERATOR_URL, operatorUrl)
  assert.ok(['127.0.0.1', 'localhost'].includes(target.hostname))
  const database = decodeURIComponent(target.pathname.slice(1))
  assert.match(database, /^ue_native_[A-Za-z0-9_]+$/)
  const runtime = new URL(nativeActionUrl('union_eyes_runtime', operatorUrl))
  assert.equal(runtime.host, target.host)
  assert.equal(runtime.pathname, target.pathname)
  assert.notEqual(runtime.username, target.username)
  assert.ok(decodeURIComponent(runtime.username).startsWith(database + '_'))

  const operator = new pg.Client({ connectionString: operatorUrl })
  let installer: pg.Client | undefined
  let originalOwner: string | undefined
  let roleCreated = false
  let ownerChanged = false
  const dispose = async () => {
    try {
      if (installer) {
        await installer.query('ROLLBACK').catch(() => undefined)
        await installer.end()
        installer = undefined
      }
      if (roleCreated) {
        await operator.query(`REVOKE CONNECT ON DATABASE "${database}" FROM ue_v2_fixture_installer`)
        await operator.query('DROP ROLE ue_v2_fixture_installer')
        roleCreated = false
      }
      if (ownerChanged) {
        assert.ok(originalOwner)
        await operator.query(`ALTER DATABASE "${database}" OWNER TO "${originalOwner.replaceAll('"', '""')}"`)
        ownerChanged = false
      }
    } finally {
      await operator.end()
    }
  }
  try {
    await operator.connect()
    const row = (await operator.query<{ owner: string; operator: string }>(
      'SELECT pg_get_userbyid(datdba) AS owner,session_user AS operator FROM pg_database WHERE datname=current_database()',
    )).rows[0]
    assert.ok(row && [row.operator, 'ue_v2_owner'].includes(row.owner))
    originalOwner = row.owner
    if (originalOwner !== 'ue_v2_owner') {
      await operator.query(`ALTER DATABASE "${database}" OWNER TO ue_v2_owner`)
      ownerChanged = true
    }
    assert.equal((await operator.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM pg_roles WHERE rolname='ue_v2_fixture_installer'",
    )).rows[0].count, 0, 'An existing installer identity is never reused or rotated')
    const password = randomBytes(24).toString('hex')
    await operator.query(`CREATE ROLE ue_v2_fixture_installer LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${password}'`)
    roleCreated = true
    await operator.query('GRANT ue_v2_owner TO ue_v2_fixture_installer WITH ADMIN FALSE, INHERIT FALSE, SET TRUE')
    await operator.query(`GRANT CONNECT ON DATABASE "${database}" TO ue_v2_fixture_installer`)
    const url = new URL(operatorUrl)
    url.username = 'ue_v2_fixture_installer'
    url.password = password
    installer = new pg.Client({ connectionString: url.toString() })
    await installer.connect()
    const asOwner = async <T>(work: (client: pg.Client) => Promise<T>, rollback = false) => {
      assert.ok(installer)
      await installer.query('BEGIN;SET LOCAL ROLE ue_v2_owner;SET LOCAL search_path=public,pg_catalog,pg_temp')
      try {
        const result = await work(installer)
        await installer.query(rollback ? 'ROLLBACK' : 'COMMIT')
        return result
      } catch (error) {
        await installer.query('ROLLBACK')
        throw error
      }
    }
    await asOwner(client => assertMinimumInstaller(client, { vectorRequired: false }))
    return { operator, asOwner, dispose }
  } catch (error) {
    try { await dispose() } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'Restricted native installer setup and cleanup failed')
    }
    throw error
  }
}
