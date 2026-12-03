/** Native current-source metadata and retained evidence enforcement. No HTTP/provider qualification claim. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RETAINED_EVIDENCE_GUARDS } from '../auth/retained-evidence-guards'
import { inspectPhysicalGuards, planPhysicalGuards } from '../auth/physical-guard-catalog'
import { nativeActionUrl, withNativeCanonicalActor, installNativeBusinessContext } from '../../scripts/runtime/native-canonical-fixture'
import { seedDeclaredCanonicalActor } from './native-declared-actor'

describe('current retained evidence on canonical native PostgreSQL', () => {
  const ORG = randomUUID(), OTHER = randomUUID(), ACTOR = 'retention:' + randomUUID()
  const DOC = randomUUID(), AUDIT = randomUUID(), EMPLOYER = randomUUID(), MEMBER = randomUUID(), GRIEVANCE = randomUUID()
  let operator: pg.Client, runtime: pg.Pool, system: pg.Pool
  const causes = (error: unknown) => {
    const values: string[] = []
    for (let e = error as { message?: string; code?: string; cause?: unknown } | undefined, i = 0; e && i < 8; i++, e = e.cause as typeof e)
      values.push(String(e.message) + ':' + String(e.code))
    return values.join('\n')
  }
  const tenant = <T>(organization: string, work: (tx: ReturnType<typeof drizzle>) => Promise<T>) =>
    withNativeCanonicalActor(ACTOR, organization, async binding => {
      const connection = await runtime.connect()
      try {
        return await drizzle(connection).transaction(async tx => {
          await tx.execute(sql.raw('SET LOCAL ROLE union_eyes_runtime'))
          await installNativeBusinessContext(statement => tx.execute(statement), binding)
          return work(tx as unknown as ReturnType<typeof drizzle>)
        })
      } finally { connection.release() }
    })
  const systemQuery = async (text: string, parameters: unknown[] = []) => {
    const connection = await system.connect()
    try {
      await connection.query('BEGIN')
      await connection.query('SET LOCAL ROLE union_eyes_system')
      const result = await connection.query(text, parameters)
      await connection.query('COMMIT')
      return result
    } catch (error) { await connection.query('ROLLBACK'); throw error }
    finally { connection.release() }
  }

  beforeAll(async () => {
    assert.ok(process.env.UE_AUTHORITY_COMBINED_URL, 'Owned prepared native clone required; no skip or operator fallback')
    operator = new pg.Client({ connectionString: process.env.UE_AUTHORITY_COMBINED_URL })
    await operator.connect()
    for (const contract of RETAINED_EVIDENCE_GUARDS) {
      const snapshot = await inspectPhysicalGuards(contract, async statement => (await operator.query(statement)).rows)
      assert.equal(planPhysicalGuards(contract, snapshot).statements.length, 0, 'Current source guards must already be installed')
    }
    runtime = new pg.Pool({ connectionString: nativeActionUrl('union_eyes_runtime'), max: 2 })
    system = new pg.Pool({ connectionString: nativeActionUrl('union_eyes_system'), max: 2 })
    for (const organization of [ORG, OTHER]) {
      await operator.query(`INSERT INTO organizations(id,name,slug,organization_type,hierarchy_path,hierarchy_level,sectors,clc_affiliated,member_count,active_member_count,settings,features_enabled,status,created_at,updated_at,remittance_day)
        VALUES($1,'Retention fixture',$2,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`, [organization, 'retention-' + organization])
      await seedDeclaredCanonicalActor(operator, ACTOR, organization, 'admin')
    }
    await operator.query(`INSERT INTO signature_documents(id,organization_id,title,document_type,file_url,file_name,file_size_bytes,file_hash,provider,provider_envelope_id,status,sent_by,require_authentication,sequential_signing,allow_decline,allow_reassign,created_at,updated_at)
      VALUES($1,$2,'Synthetic retained signature','agreement','https://example.test/retained.pdf','retained.pdf',10,$3,'docusign','synthetic-envelope','sent',$4,false,false,true,false,now(),now())`, [DOC, ORG, 'a'.repeat(64), ACTOR])
    await operator.query(`INSERT INTO rbac_audit_log(id,actor_id,action,resource_type,organization_id,granted,record_hash,requires_review)
      VALUES($1,$2,'synthetic-read','case',$3,true,$4,true)`, [AUDIT, ACTOR, ORG, randomUUID()])
    await operator.query(`INSERT INTO employers(id,organization_id,name,employer_type,status,created_at,updated_at)
      VALUES($1,$2,'Synthetic retained employer','private','active',now(),now())`, [EMPLOYER, ORG])
    await operator.query(`INSERT INTO organization_members(id,user_id,organization_id,name,email,role,status,is_primary,exempt_from_per_capita,created_at,updated_at)
      VALUES($1,$2,$3,'Synthetic retained member',$4,'member','active',false,false,now(),now())`, [MEMBER, ACTOR, ORG, 'retention-' + MEMBER + '@example.test'])
    await operator.query(`INSERT INTO grievances(id,organization_id,grievance_number,type,title,description,status,priority,has_legal_implications,is_arbitration_eligible,is_confidential,is_group_grievance,created_at,updated_at)
      VALUES($1,$2,$3,'individual','Synthetic retained grievance','Retention fixture','filed','medium',false,false,false,false,now(),now())`, [GRIEVANCE, ORG, 'RET-' + GRIEVANCE])
  }, 120_000)
  afterAll(async () => { await runtime?.end(); await system?.end(); await operator?.end() })

  it('uses genuinely restricted LOGIN connections', async () => {
    for (const pool of [runtime, system]) {
      const rows = (await pool.query(`SELECT session_user,current_user,r.rolsuper,r.rolbypassrls,r.rolcreaterole,r.rolcreatedb
        FROM pg_roles r WHERE r.rolname=session_user`)).rows
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false })
      expect(rows[0].session_user).toBe(rows[0].current_user)
    }
  })
  it('permits the actual system review once and refuses altered audit evidence', async () => {
    await expect(systemQuery('UPDATE rbac_audit_log SET action=$2 WHERE id=$1', [AUDIT, 'forged'])).rejects.toThrow('only the review columns')
    expect((await systemQuery(`UPDATE rbac_audit_log SET reviewed_at=now(),reviewed_by=$2,review_notes='reviewed' WHERE id=$1 RETURNING id`, [AUDIT, ACTOR])).rowCount).toBe(1)
    await expect(systemQuery('UPDATE rbac_audit_log SET review_notes=$2 WHERE id=$1', [AUDIT, 'replaced'])).rejects.toThrow('never changed')
    expect((await operator.query('SELECT action,review_notes FROM rbac_audit_log WHERE id=$1', [AUDIT])).rows).toEqual([{ action: 'synthetic-read', review_notes: 'reviewed' }])
  })
  it('preserves audit rows against even owner deletion and truncation', async () => {
    await expect(operator.query('DELETE FROM rbac_audit_log WHERE id=$1', [AUDIT])).rejects.toThrow('append-only')
    await expect(operator.query('TRUNCATE rbac_audit_log')).rejects.toThrow('append-only')
    expect((await operator.query('SELECT id FROM rbac_audit_log WHERE id=$1', [AUDIT])).rowCount).toBe(1)
  })
  it('preserves exact provider event microseconds while allowing observation updates', async () => {
    await tenant(ORG, tx => tx.execute(sql`UPDATE signature_documents SET provider_acknowledged_at='2026-11-29T10:00:00.123456Z' WHERE id=${DOC}::uuid`))
    for (const value of [null, '2026-11-29T10:00:00.123457Z']) {
      const error = await tenant(ORG, tx => tx.execute(sql`UPDATE signature_documents SET provider_acknowledged_at=${value}::timestamptz WHERE id=${DOC}::uuid`)).then(() => null, error => error)
      expect(causes(error)).toContain('immutable')
    }
    await tenant(ORG, tx => tx.execute(sql`UPDATE signature_documents SET provider_status_observed_at=now() WHERE id=${DOC}::uuid`))
    expect((await operator.query(`SELECT to_char(provider_acknowledged_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS event FROM signature_documents WHERE id=$1`, [DOC])).rows[0].event).toBe('2026-11-29T10:00:00.123456Z')
  })
  it('keeps the retained document and audit evidence invisible to the other tenant', async () => {
    for (const table of ['signature_documents', 'rbac_audit_log']) {
      const result = await tenant(OTHER, tx => tx.execute(sql.raw(`SELECT id FROM ${table} WHERE id='${table === 'signature_documents' ? DOC : AUDIT}'::uuid`)))
      expect(result.rows).toEqual([])
    }
  })
  it('refuses acknowledgment without an external provider and envelope', async () => {
    for (const statement of [sql`UPDATE signature_documents SET provider='internal' WHERE id=${DOC}::uuid`,
      sql`UPDATE signature_documents SET provider_envelope_id=NULL WHERE id=${DOC}::uuid`]) {
      const error = await tenant(ORG, tx => tx.execute(statement)).then(() => null, error => error)
      expect(causes(error)).toContain('signature_documents_provider_ack_ck')
    }
  })
  for (const [table, id] of [['grievances', GRIEVANCE], ['employers', EMPLOYER], ['organization_members', MEMBER]] as const) {
    it(`refuses demo provenance reassignment on ${table}`, async () => {
      const error = await tenant(ORG, tx => tx.execute(sql.raw(`UPDATE ${table} SET demo_seed_id='${randomUUID()}'::uuid WHERE id='${id}'::uuid`))).then(() => null, error => error)
      expect(causes(error)).toContain('demo seed provenance is immutable')
      expect((await operator.query(`SELECT demo_seed_id FROM ${table} WHERE id=$1`, [id])).rows[0].demo_seed_id).toBeNull()
    })
  }
})
