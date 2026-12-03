import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const AUTH_GUARD_PATH = resolve(process.cwd(), 'apps/union-eyes/lib/api-auth-guard.ts');
const ORG_UTILS_PATH = resolve(process.cwd(), 'apps/union-eyes/lib/organization-utils.ts');
const DOWNLOAD_ROUTE_PATH = resolve(process.cwd(), 'apps/union-eyes/app/api/documents/[id]/download/route.ts');
const DOWNLOAD_CORE_PATH = resolve(process.cwd(), 'apps/union-eyes/lib/documents/download-issuance.ts');

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

describe('UnionEyes offboarding auth boundary contract', () => {
  it('revalidates PG-session and selected-org membership as active and not deleted', () => {
    const source = read(AUTH_GUARD_PATH);

    expect(source).toContain("eq(organizationMembers.status, 'active')");
    expect(source).toContain('isNull(organizationMembers.deletedAt)');
    expect(source).toContain('const { getAuthUser } = await import');
    expect(source).toContain("cookieStore.get('selected_organization_id')");
  });

  it('resolves organizations only through active non-deleted local memberships or active platform auth memberships', () => {
    const source = read(ORG_UTILS_PATH);

    expect(source).toContain("eq(organizationMembers.status, 'active')");
    expect(source).toContain('isNull(organizationMembers.deletedAt)');
    expect(source).toContain('eq(authOrganizationUsers.isActive, true)');
    expect(source).toContain('OrgContextRequiredError');
  });

  it('keeps direct document download behind organization auth and fresh document authorization', () => {
    // The route authenticates and delegates; every download path (single and bulk) shares one authorization core.
    // The wrapper enforces the organization, the member floor and the case-suite entitlement before the handler runs, and the handler runs the
    // authorization core inside the caller's own organization transaction.
    const route = read(DOWNLOAD_ROUTE_PATH);
    expect(route).toContain('withApi(');
    expect(route).toMatch(/auth:\s*\{\s*required:\s*true,\s*minRole:\s*'member'\s*\}/);
    expect(route).toContain("entitlement: 'grievance_case_suite'");
    expect(route).toContain('withRLSContext({ organizationId }');
    expect(route).toContain('issueDocumentDownload(');
    expect(route).not.toMatch(/generateSasUrl|fileUrl/);

    const source = read(DOWNLOAD_CORE_PATH);
    expect(source).toContain('await lockDocumentDownloadIn(tx, { organizationId, userId }, documentId)');
    // Every document is decided on all of its stored links through the one shared read scope: case documents by the kernel
    // on every linked case, everything else by the member-personal / organization-level rule.
    expect(source).toContain('const scope = await loadDocumentReadScopeIn(tx, { organizationId, userId }, [row.id]);');
    expect(source).toContain('decideDocumentRead(scope, row, { userId, isStaff, hasExplicitGrant: Boolean(explicitGrant) }).allowed');
    const readScope = read(resolve(process.cwd(), 'apps/union-eyes/lib/documents/document-read-scope.ts'));
    expect(readScope).toContain('const caseReads = await caseDocumentReadDecisionsIn(tx, actor, [...caseBound])');
    expect(readScope).toContain("const allowed = scope.caseReads.get(document.id)?.effect === 'allow'");
    expect(readScope).toContain('isNonCaseDocumentVisible({');
    const canonicalRead = read(resolve(process.cwd(), 'apps/union-eyes/lib/documents/case-document-read.ts'));
    expect(canonicalRead).toContain('await lockAuthorityReadSet(exec, { principalUserId: actor.userId, organizationId: actor.organizationId,');
    expect(canonicalRead).toContain('await enforceDocumentRead(exec, { memberships: activeMembershipSource },');
    expect(canonicalRead).toContain('principalUserId: actor.userId, organizationId: actor.organizationId, documentId, authenticated: true');
    expect(canonicalRead).toContain(".get(documentId)?.effect === 'allow'");
    expect(source).toContain("eq(documentAccessGrants.status, 'active')");
    expect(source).toContain('revokedAt} IS NULL');
    expect(source).toContain('expiresAt} IS NULL OR');
  });
});
