/** Classification of this repository's legacy drill records. Migration SQL replay is never a data restore. */
export function classifyDrillEvidence(raw: {
  mode: string
  timing?: { restoreDurationMs?: unknown; migrationRehearsalDurationMs?: unknown }
}) {
  const rehearsal = raw.mode === 'execute' || raw.mode === 'migration-rehearsal'
  const duration = raw.timing?.migrationRehearsalDurationMs ?? raw.timing?.restoreDurationMs
  return {
    evidenceClass: rehearsal
      ? 'MIGRATION_REHEARSAL'
      : raw.mode === 'evidence'
        ? 'DOCUMENTATION_ONLY'
        : 'SOURCE_PREFLIGHT',
    restoreExecuted: false,
    rtoActual: null,
    rpoActual: null,
    readinessState: 'restore-unmeasured',
    migrationRehearsalDurationMs:
      rehearsal && typeof duration === 'number' && Number.isFinite(duration) && duration >= 0
        ? duration
        : null,
  } as const
}
