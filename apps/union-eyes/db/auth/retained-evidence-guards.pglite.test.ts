/** SQL behavior regression; canonical native roles and installation are separate gates. */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { describe, expect, it } from 'vitest'
import { RETAINED_EVIDENCE_GUARDS } from './retained-evidence-guards'
import { compileGuardFunction } from './physical-guard-catalog'

const root = path.resolve(__dirname, '../../../..')

describe('retained evidence protections', () => {
  it('binds unchanged released function bodies and migration bytes', () => {
    for (const contract of RETAINED_EVIDENCE_GUARDS) {
      const source = readFileSync(path.join(root, contract.references[0].path), 'utf8')
      expect(createHash('sha256').update(source).digest('hex')).toBe(contract.references[0].sha256)
      for (const fn of contract.functions) expect(source).toContain(fn.body)
      for (const trigger of contract.triggers)
        expect(source.replace(/\s+/g, ' ')).toContain(trigger.definition.replace(/\s+/g, ' '))
    }
  })

  for (const contract of RETAINED_EVIDENCE_GUARDS) {
    it(`enforces ${contract.functions[0].name} from current source without migration replay`, async () => {
      const db = new PGlite()
      try {
        await db.exec('CREATE ROLE union_eyes_runtime; CREATE ROLE union_eyes_system;')
        if (contract.tables[0] === 'rbac_audit_log') {
          await db.exec(`CREATE TABLE rbac_audit_log(id integer PRIMARY KEY, evidence text,
            reviewed_at timestamptz, reviewed_by text, review_notes text);
            INSERT INTO rbac_audit_log VALUES(1,'retained',NULL,NULL,NULL);`)
        } else if (contract.tables[0] === 'signature_documents') {
          await db.exec(`CREATE TABLE signature_documents(id integer PRIMARY KEY,
            provider_acknowledged_at timestamptz, provider_status_observed_at timestamptz,
            provider text NOT NULL,provider_envelope_id text);
            INSERT INTO signature_documents VALUES(1,NULL,NULL,'docusign','synthetic-envelope');`)
        } else {
          for (const table of contract.tables) await db.exec(`CREATE TABLE ${table}
            (id integer PRIMARY KEY, demo_seed_id uuid, description text);
            INSERT INTO ${table} VALUES(1,NULL,'original');`)
        }
        for (const fn of contract.functions) for (const statement of compileGuardFunction(fn)) await db.exec(statement)
        for (const constraint of contract.constraints)
          await db.exec(`ALTER TABLE ${constraint.table_name} ADD CONSTRAINT ${constraint.name} ${constraint.definition}`)
        for (const trigger of contract.triggers) await db.exec(trigger.definition)

        if (contract.tables[0] === 'rbac_audit_log') {
          for (const statement of ["UPDATE rbac_audit_log SET evidence='changed'", 'DELETE FROM rbac_audit_log', 'TRUNCATE rbac_audit_log']) {
            await expect(db.exec(statement)).rejects.toThrow('append-only')
          }
          await db.exec(`UPDATE rbac_audit_log SET reviewed_at='2026-11-29T10:00Z',reviewed_by='reviewer',review_notes='reviewed'`)
          await expect(db.exec("UPDATE rbac_audit_log SET review_notes='replaced'")).rejects.toThrow('never changed')
          expect((await db.query('SELECT evidence,review_notes FROM rbac_audit_log')).rows).toEqual([{ evidence: 'retained', review_notes: 'reviewed' }])
        } else if (contract.tables[0] === 'signature_documents') {
          await db.exec(`UPDATE signature_documents SET provider_acknowledged_at='2026-11-29T10:00:00.123456Z'`)
          for (const value of ['NULL', "'2026-11-29T10:00:00.123457Z'"]) {
            await expect(db.exec(`UPDATE signature_documents SET provider_acknowledged_at=${value}`)).rejects.toThrow('immutable')
          }
          await db.exec(`UPDATE signature_documents SET provider_status_observed_at='2026-11-29T11:00Z'`)
          await expect(db.exec("UPDATE signature_documents SET provider='internal'")).rejects.toThrow('signature_documents_provider_ack_ck')
          await expect(db.exec('UPDATE signature_documents SET provider_envelope_id=NULL')).rejects.toThrow('signature_documents_provider_ack_ck')
          expect((await db.query('SELECT count(*)::int AS n FROM signature_documents')).rows).toEqual([{ n: 1 }])
        } else {
          for (const table of contract.tables) {
            await db.exec(`UPDATE ${table} SET description='permitted descriptive update'`)
            await expect(db.exec(`UPDATE ${table} SET demo_seed_id='00000000-0000-4000-8000-000000000001'`)).rejects.toThrow('provenance is immutable')
            await db.exec(`INSERT INTO ${table} VALUES(2,'00000000-0000-4000-8000-000000000001','seeded')`)
            await expect(db.exec(`UPDATE ${table} SET demo_seed_id=NULL WHERE id=2`)).rejects.toThrow('provenance is immutable')
            expect((await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows).toEqual([{ n: 2 }])
          }
        }
      } finally { await db.close() }
    }, 30_000)
  }
})
