/** Shared physical guard regression only; governed callers and tenant RLS have separate native proofs. */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import { parseSql } from '../lib/sql-census/parse'
import { root } from './source'

it('updates both actual parent shapes in one session without planning nonexistent NEW fields, retaining parent/evidence guards', async () => {
  const parsed = await parseSql(readFileSync(path.join(root, 'apps/union-eyes/db/migrations-platform/0104_case_procedure_sources.sql'), 'utf8'))
  if (!parsed.ok) throw new Error(parsed.message)
  const definitions = parsed.statements.flatMap((node, index) => node.CreateFunctionStmt?.funcname.at(-1)?.String.sval === 'procedure_deadline_guard_v2' ? [parsed.texts[index]] : [])
  expect(definitions).toHaveLength(1)
  const db = new PGlite()
  try {
    const shared = `id uuid PRIMARY KEY,due_date timestamptz,confirmation_status varchar(32),calculated_due_date timestamptz,
      calculation_provenance jsonb,confirmed_at timestamptz,confirmed_by text,override_due_date timestamptz,
      override_reason text,override_at timestamptz,override_by text,superseded_at timestamptz,superseded_by text`
    await db.exec(`CREATE TABLE claim_deadlines(${shared},claim_id uuid,organization_id uuid);
      CREATE TABLE grievance_deadlines(${shared},grievance_id uuid);
      ${definitions[0]};
      CREATE TRIGGER source_guard BEFORE INSERT OR UPDATE OR DELETE ON claim_deadlines FOR EACH ROW EXECUTE FUNCTION procedure_deadline_guard_v2();
      CREATE TRIGGER source_guard BEFORE INSERT OR UPDATE OR DELETE ON grievance_deadlines FOR EACH ROW EXECUTE FUNCTION procedure_deadline_guard_v2();`)
    const id = '71000000-0000-4000-8000-000000000001', parent = '72000000-0000-4000-8000-000000000001'
    for (const table of ['claim_deadlines', 'grievance_deadlines']) {
      await db.query(`INSERT INTO ${table}(id,${table === 'claim_deadlines' ? 'claim_id' : 'grievance_id'},due_date,confirmation_status,confirmed_at,confirmed_by,calculation_provenance)
        VALUES($1,$2,'2026-12-20T12:00:00Z','HUMAN_CONFIRMED','2026-11-29T12:00:00Z','physical-fixture','{}')`, [id, parent])
    }
    // Alternate parents to exercise the same compiled trigger across separate row shapes.
    for (const table of ['claim_deadlines', 'grievance_deadlines', 'claim_deadlines', 'grievance_deadlines']) {
      const updated = await db.query(`UPDATE ${table} SET due_date=due_date+interval '1 day',confirmation_status='OVERRIDDEN',
        override_due_date=due_date+interval '1 day',override_at=clock_timestamp(),override_by='physical-fixture',
        override_reason='Controlled fixture only',confirmed_at=clock_timestamp(),confirmed_by='physical-fixture' WHERE id=$1 RETURNING id`, [id])
      expect(updated.rows).toHaveLength(1)
    }
    for (const [table, column] of [['claim_deadlines', 'claim_id'], ['claim_deadlines', 'organization_id'], ['grievance_deadlines', 'grievance_id']]) {
      await expect(db.query(`UPDATE ${table} SET ${column}=$2 WHERE id=$1`, [id, '73000000-0000-4000-8000-000000000001']))
        .rejects.toMatchObject({ code: '23514', message: 'CASE_DEADLINE_PARENT_IMMUTABLE' })
    }
    for (const table of ['claim_deadlines', 'grievance_deadlines']) {
      await expect(db.query(`UPDATE ${table} SET confirmation_status='HUMAN_CONFIRMED',confirmed_at=NULL,confirmed_by=NULL WHERE id=$1`, [id]))
        .rejects.toMatchObject({ code: '23514', message: 'CASE_DEADLINE_CONFIRMATION_EVIDENCE_REQUIRED' })
      await expect(db.query(`DELETE FROM ${table} WHERE id=$1`, [id]))
        .rejects.toMatchObject({ code: '23514', message: 'CASE_DEADLINE_EVIDENCE_RETAINED' })
    }
  } finally { await db.close() }
}, 20_000)
