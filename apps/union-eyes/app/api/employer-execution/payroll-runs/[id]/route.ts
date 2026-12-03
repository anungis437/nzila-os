import { withApi, ApiError, z } from "@/lib/api/framework";
import { withRLSContext } from "@/lib/db/with-rls-context";
import { FINANCIAL_MEMBER_DATA_ROLES } from "@/lib/finance/financial-authority";
import { requireLiveFinancialMandate } from "@/lib/finance/require-live-financial-mandate";
import { PLATFORM_MODULES, requireEntitlement } from "@/services/platform-economics/entitlement-guard";
import { employerPayrollRuns, employerPayrollRunItems, employerExecutionArtifacts } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import { verifyEvidenceChainFromLinks, verifyEvidenceSeals } from "../../_lib";
import { approveRun, executeRun } from "@/lib/employer-execution/payroll-run-transitions";

const LEGACY_TARGET_ID_COLUMN = "entityId" as const;

const transitionSchema = z.object({
  action: z.enum(["approve", "seal"]),
  acknowledgedEventIds: z.array(z.guid()).max(500).default([]),
});

// A run id that is not a uuid is a client error, never a value the database refuses.
function payrollRunIdOf(params: Record<string, string> | undefined): string {
  const id = z.guid().safeParse(params?.id);
  if (!id.success) throw ApiError.badRequest("Payroll run id must be a valid identifier");
  return id.data;
}

export const GET = withApi(
  {
    auth: { roles: FINANCIAL_MEMBER_DATA_ROLES },
    entitlement: "employer_payroll_preview",
    openapi: { tags: ["Employer Execution"], summary: "Get payroll run detail" },
  },
  async ({ organizationId, userId, params }) => {
    if (!organizationId || !userId) throw ApiError.badRequest("Organization context required");
    const id = payrollRunIdOf(params);

    const loaded = await withRLSContext({ organizationId, userId }, async (tx) => {
      await requireLiveFinancialMandate(tx, { organizationId, userId, action: "finance:view", resourceId: id });
      const [run] = await tx
        .select()
        .from(employerPayrollRuns)
        .where(and(eq(employerPayrollRuns.organizationId, organizationId), eq(employerPayrollRuns.id, id)))
        .limit(1);
      if (!run) throw ApiError.notFound("Payroll run not found");
      const items = await tx
        .select()
        .from(employerPayrollRunItems)
        .where(and(eq(employerPayrollRunItems.organizationId, organizationId), eq(employerPayrollRunItems.payrollRunId, id)));
      const artifacts = await tx
        .select()
        .from(employerExecutionArtifacts)
      .where(
        and(
          eq(employerExecutionArtifacts.organizationId, organizationId),
          eq(employerExecutionArtifacts.payrollRunId, id),
          eq(employerExecutionArtifacts.artifactType, "evidence_manifest"),
        ),
      );

      return { run, items, artifacts };
    });
    const { run, items, artifacts } = loaded;

    // Each sealed manifest is stored with its chain link; the manifest itself (everything but the link) is what the seal covers.
    const sealed = artifacts
      .map((artifact) => {
        const stored = (artifact.manifestJson ?? null) as Record<string, unknown> | null;
        const value = (stored?.chainLink ?? null) as Record<string, unknown> | null;
        if (!stored || !value) return null;
        const { chainLink: _link, ...manifest } = stored;
        return { value, manifest };
      })
      .filter((entry): entry is { value: Record<string, unknown>; manifest: Record<string, unknown> } => entry !== null);
    const chainLinks = sealed
      .map(({ value }) => ({
        linkId: String(value.linkId ?? ""),
        organizationId: String(value.organizationId ?? organizationId),
        entityType: (value.entityType ?? "payroll_run") as
          | "payroll_run"
          | "remittance_run"
          | "replay"
          | "approval"
          | "adjustment_run",
        targetEntityId: String(value.targetEntityId ?? value[LEGACY_TARGET_ID_COLUMN] ?? id),
        parentLinkId: value.parentLinkId ? String(value.parentLinkId) : null,
        parentSealHash: value.parentSealHash ? String(value.parentSealHash) : null,
        manifestHash: String(value.manifestHash ?? ""),
        sealHash: String(value.sealHash ?? ""),
        chainDepth: Number(value.chainDepth ?? 0),
        createdAt: String(value.createdAt ?? new Date().toISOString()),
      }));

    // The structural walk alone compares stored values a writer of the rows can keep consistent; the chain is reported valid only when
    // every manifest hash, link id and keyed seal also recomputes (DEF-0B6-EMP-EVIDENCE-SEAL-UNKEYED-HASH).
    const structure = verifyEvidenceChainFromLinks(chainLinks);
    const seals = verifyEvidenceSeals(chainLinks.map((link, index) => ({ link, manifest: sealed[index].manifest })));
    const chainVerification = {
      ...structure,
      valid: structure.valid && seals.verified,
      structureValid: structure.valid,
      sealsVerified: seals.verified,
      checkedSeals: seals.checkedSeals,
      issues: [...structure.issues, ...seals.issues],
    };

    return { data: { run, items, chainLinks, chainVerification } };
  },
);

export const PATCH = withApi(
  {
    auth: { roles: FINANCIAL_MEMBER_DATA_ROLES },
    entitlement: "employer_payroll_official",
    body: transitionSchema,
    openapi: { tags: ["Employer Execution"], summary: "Transition official payroll run lifecycle" },
  },
  async ({ organizationId, params, body, userId }) => {
    if (!organizationId || !userId) throw ApiError.badRequest("Organization context required");
    const id = payrollRunIdOf(params);

    await requireEntitlement(organizationId, PLATFORM_MODULES.EMPLOYER_PAYROLL_OFFICIAL, userId);

    // The run is read under a row lock so two concurrent transitions are serialised; the status predicate on each
    // UPDATE below is the second line of defence. The change, its evidence and its audit record commit together.
    return withRLSContext({ organizationId, userId }, async (tx) => {
      await requireLiveFinancialMandate(tx, {
        organizationId,
        userId,
        action: body.action === "approve" ? "finance:approve" : "finance:execute",
        resourceId: id,
      });
      const [run] = await tx
        .select()
        .from(employerPayrollRuns)
        .where(and(eq(employerPayrollRuns.organizationId, organizationId), eq(employerPayrollRuns.id, id)))
        .limit(1)
        .for("update");

      if (!run) throw ApiError.notFound("Payroll run not found");
      if (run.runType !== "official") throw ApiError.badRequest("Lifecycle transitions are only allowed for official runs");

      if (body.action === "approve") {
        return approveRun(tx, { organizationId, userId, run, acknowledgedEventIds: body.acknowledgedEventIds });
      }
      if (body.action === "seal") {
        return executeRun(tx, { organizationId, userId, run });
      }
      throw ApiError.badRequest("Unsupported transition action");
    });
  },
);
