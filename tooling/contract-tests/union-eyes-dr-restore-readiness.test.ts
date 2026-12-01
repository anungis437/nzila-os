import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');

function read(relativePath: string): string {
  return readFileSync(resolve(ROOT, relativePath), 'utf8');
}

describe('Union Eyes DR restore readiness contract', () => {
  it('keeps required DR drill scripts wired in workspace package scripts', () => {
    const packageJson = read('package.json');

    expect(packageJson).toContain('"db:restore-drill"');
    expect(packageJson).not.toContain('"db:restore-drill:execute"');
    expect(packageJson).toContain('"dr:drill:checklist"');
    expect(packageJson).toContain('"dr:drill:report"');
  });

  it('refuses migration replay as a backup restore or measured RTO', () => {
    const source = read('scripts/db/restore-drill.ts');

    expect(source).toContain("if (hasFlag('--execute'))");
    expect(source).toContain('it cannot execute or attest a backup restore');
    expect(source).toContain('process.exit(2)');
    expect(source).toContain('const rtoActual = null');
    expect(source).toContain('MIGRATION_REHEARSAL');
    expect(source).toContain('db-doctor');
    expect(source).toContain('migration-safety');
    expect(source).toContain('DR_DB_HOST');
    expect(source).toContain('DR_READY_URL');
  });

  it('keeps DR runbook aligned with live drill execution workflow', () => {
    const runbook = read('docs/union-eyes/dr/restore-drill-runbook.md');

    expect(runbook).toContain('tooling/scripts/restore-union-eyes-snapshot.mjs');
    expect(runbook).toContain('apps/union-eyes/scripts/dr/restore-verify.ts');
    expect(runbook).toContain('UE_DB_RESTORE_EXPECTED_SHA256');
    expect(runbook).toContain('UE_DB_RESTORE_EXPECTED_BYTES');
    expect(runbook).toContain('UE_DB_RESTORE_PRESERVE_AUTHORITY=1');
    expect(runbook).toContain('OPS-04 remains open until an actual current backup archive is restored');
    expect(runbook).toContain('Keep restore artifacts and receipts private');
    expect(runbook).not.toContain('pnpm db:restore-drill -- --execute');
  });

  it('keeps public readiness summary transparent about measured RTO status', () => {
    const summary = read('docs/public/restore-readiness-summary.md');

    expect(summary).toContain('Live RTO measurement');
    expect(summary).toContain('We will not claim an RTO we have not measured.');
  });
});
