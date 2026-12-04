/**
 * The fresh current witness on an owned native clone: the complete source catalogue plus only the declared fixture
 * logins (the owned runtime's and this clone's own), each with its exact attributes and single SET-only edge.
 * Any other edge onto a canonical role, or a declared login whose attributes drift, refuses the witness.
 */
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { qualifyCurrentCensusContext } from './fixtures/current-census-context'

const URL = process.env.UE_AUTHORITY_COMBINED_URL

describe.skipIf(!URL)('the fresh current witness on an owned native clone', () => {
  let admin: pg.Client
  let database = ''
  beforeAll(async () => {
    admin = new pg.Client({ connectionString: URL })
    await admin.connect()
    database = (await admin.query('SELECT current_database() AS d')).rows[0].d
  })
  afterAll(async () => { await admin?.end() })

  it('admits the source catalogue with exactly the declared fixture logins', async () => {
    const context = await qualifyCurrentCensusContext(admin, URL!)
    expect(context?.mode).toBe('CANONICAL_FRESH_CURRENT')
  })

  it('refuses an undeclared login holding a canonical role', async () => {
    const intruder = `${database}_intruder`
    await admin.query(`CREATE ROLE "${intruder}" LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${randomBytes(24).toString('hex')}'`)
    try {
      await admin.query(`GRANT union_eyes_system TO "${intruder}" WITH ADMIN FALSE, INHERIT FALSE, SET TRUE`)
      await expect(qualifyCurrentCensusContext(admin, URL!)).rejects.toThrow('UE_FRESH_CURRENT_COMPLETE_CATALOGUE_DRIFT')
    } finally {
      await admin.query(`DROP ROLE "${intruder}"`)
    }
    expect((await qualifyCurrentCensusContext(admin, URL!))?.mode).toBe('CANONICAL_FRESH_CURRENT')
  })

  it('refuses a declared login whose attributes or edges drift', async () => {
    const login = `${database}_runtime`
    await admin.query(`ALTER ROLE "${login}" INHERIT`)
    try {
      await expect(qualifyCurrentCensusContext(admin, URL!)).rejects.toThrow('UE_FRESH_CURRENT_OWNED_NATIVE_QA_LOGIN_TOPOLOGY_DRIFT')
    } finally {
      await admin.query(`ALTER ROLE "${login}" NOINHERIT`)
    }
    await admin.query(`GRANT union_eyes_system TO "${login}" WITH ADMIN FALSE, INHERIT FALSE, SET TRUE`)
    try {
      await expect(qualifyCurrentCensusContext(admin, URL!)).rejects.toThrow('UE_FRESH_CURRENT_OWNED_NATIVE_QA_LOGIN_TOPOLOGY_DRIFT')
    } finally {
      await admin.query(`REVOKE union_eyes_system FROM "${login}"`)
    }
    expect((await qualifyCurrentCensusContext(admin, URL!))?.mode).toBe('CANONICAL_FRESH_CURRENT')
  })
})
