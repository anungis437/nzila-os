import assert from 'node:assert/strict'

/** Qualifier-only wrapper for an already opened, credential/role-checked client.
 * No grant, role, search_path or business write is introduced. The existing
 * snapshot pipeline owns source selection and live identity verification. */
export async function qualifyManagedReadAdmission(client, evaluateSnapshot) {
  assert.equal(typeof client?.query, 'function', 'UE_MANAGED_ADMISSION_CLIENT_REQUIRED')
  assert.equal(typeof evaluateSnapshot, 'function', 'UE_MANAGED_ADMISSION_SNAPSHOT_REQUIRED')
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const report = await evaluateSnapshot(async statement => (await client.query(statement)).rows)
    assert.equal(report.ok, true, 'PACKAGED_CATALOG_ADMISSION:' + JSON.stringify(report.violations))
    assert.deepEqual(report.violations, [], 'UE_MANAGED_ADMISSION_VIOLATIONS_REQUIRED_EMPTY')
    await client.query('COMMIT')
    return report
  } catch (primary) {
    // Also attempt rollback after an uncertain BEGIN/COMMIT acknowledgement.
    // Never turn a refusal or cleanup failure into a positive qualification.
    try { await client.query('ROLLBACK') }
    catch (cleanup) {
      throw new AggregateError([primary, cleanup], 'UE_MANAGED_ADMISSION_AND_ROLLBACK_FAILED', {cause: primary})
    }
    throw primary
  }
}
