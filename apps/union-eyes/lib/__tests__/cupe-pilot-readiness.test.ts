import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

function readWorkspaceFile(...segments: string[]): string {
  return fs.readFileSync(path.resolve(__dirname, '..', '..', ...segments), 'utf8');
}

describe('CUPE pilot readiness source audit', () => {
  it('routes the member new-claim page through the hardened case intake API', () => {
    const source = readWorkspaceFile('components', 'claims', 'new-claim-form.tsx');

    expect(source).toContain('fetch("/api/cases/intake"');
    expect(source).not.toContain('fetch("/api/claims"');
    expect(source).toContain('memberId:');
  });

  it('routes member attachments through the dedicated case evidence API', () => {
    const source = readWorkspaceFile('components', 'claims', 'new-claim-form.tsx');
    const uploaderSource = readWorkspaceFile('components', 'file-upload.tsx');

    const client = readWorkspaceFile('lib', 'documents', 'case-submission-client.ts');
    for (const caller of [source, uploaderSource]) {
      expect(caller).toContain("import { uploadCaseSubmission } from '@/lib/documents/case-submission-client'");
      expect(caller).toMatch(/await uploadCaseSubmission\(file, claimId(?:,|\))/);
      expect(caller).not.toContain('/api/upload');
    }
    // Staging and acceptance share the selected case and the server-issued intake; callers cannot invent evidence metadata.
    expect(client).toContain("form.append('caseId', caseId)");
    expect(client).toContain("fetchImpl('/api/documents/intakes', { method: 'POST'");
    expect(client).toContain("fetchImpl(`/api/cases/${caseId}/evidence`, { method: 'POST'");
    expect(client).toContain('JSON.stringify({ intakeId: intake.data.data.intakeId })');
    expect(client).toContain('CaseSubmissionIntakeAnswer.safeParse(stagedBody)');
    expect(client).toContain('CaseSubmissionAnswer.safeParse(acceptedBody)');
    expect(uploaderSource).toContain('`/api/cases/${claimId}/evidence?fileUrl=${encodeURIComponent(attachment.url)}`');
    expect(uploaderSource).toContain('method: \'DELETE\'');
    expect(uploaderSource).not.toContain('/api/upload');
  });

  it('implements case evidence GET, POST, and DELETE in the dedicated route', () => {
    const source = readWorkspaceFile('app', 'api', 'cases', '[caseId]', 'evidence', 'route.ts');

    expect(source).toContain('export const GET = withApi');
    expect(source).toContain('export const POST = withApi');
    expect(source).toContain('export const DELETE = withApi');
    expect(source).toContain("action: 'case.attachment_uploaded'");
    expect(source).toContain("action: 'case.attachment_deleted'");
  });

  it('documents that the hardened intake route exists separately and resolves org scope via getOrganizationIdForUser', () => {
    const source = readWorkspaceFile('app', 'api', 'cases', 'intake', 'route.ts');

    expect(source).toContain('getOrganizationIdForUser(userId)');
    expect(source).toContain("requireEntitlement(orgId, 'grievance_case_suite')");
  });

  it('requires real organization access instead of allowing any existing organization', () => {
    const source = readWorkspaceFile('lib', 'organization-middleware.ts');

    expect(source).toContain('userHasOrganizationAccess');
    expect(source).toContain('getUserRoleInOrganization');
    expect(source).not.toContain('allow access if organization exists');
  });

  it('resolves org-scoped API auth from getOrganizationIdForUser instead of auth().orgId', () => {
    const source = readWorkspaceFile('lib', 'api-auth-guard.ts');

    expect(source).toContain('const { userId } = await auth()');
    expect(source).toContain('await getOrganizationIdForUser(userId)');
    expect(source).not.toContain('organizationId: options.orgScoped ? (orgId || null) : null');
  });

  it('removes password-bearing PostgreSQL outputs from the deployment template', () => {
    const source = readWorkspaceFile('infra', 'main.bicep');

    expect(source).toContain('@secure()');
    expect(source).toContain('administratorLoginPassword: postgresAdminPassword');
    expect(source).not.toContain('output postgresConnectionString string');
    expect(source).toContain('output postgresServerFqdn string');
  });
});