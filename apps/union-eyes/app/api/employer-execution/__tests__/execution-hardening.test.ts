import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildReplayDiff,
  calculatePayroll,
  createEvidenceChainLink,
  createEvidencePack,
  evidenceManifestHash,
  evidenceSealKey,
  sha256,
  verifyEvidenceSeals,
  enforcePayrollLifecycleTransition,
  resolvePayrollRules,
  verifyEvidenceChainFromLinks,
} from "../_lib";

const sampleEntries = [
  {
    rowNumber: 1,
    employeeExternalId: "EMP-001",
    shiftDate: "2026-04-01",
    regularHours: 8,
    overtimeHours: 2,
    doubletimeHours: 1,
    travelHours: 1,
    premiumCode: "NIGHT",
    validationErrors: [],
  },
  {
    rowNumber: 2,
    employeeExternalId: "EMP-002",
    shiftDate: "2026-04-01",
    regularHours: 8,
    overtimeHours: 0,
    doubletimeHours: 0,
    travelHours: 0,
    validationErrors: [],
  },
];

describe("Employer Execution hardening helpers", () => {
  it("is deterministic for the same input and rule set", () => {
    const resolvedRules = resolvePayrollRules({
      ruleVersionId: "v1",
      ruleVersionCode: "2026-04A",
      sourceHash: "hash-v1",
      rulesJson: {
        base_rate: 52,
        overtime: 1.5,
        double_time: 2,
        shift_premium: 0.1,
        travel: 0.5,
        dues: 0.02,
        benefits: 0.03,
        pension: 0.04,
      },
      ruleItems: [],
      workDate: "2026-04-01",
    });

    const first = calculatePayroll(sampleEntries, resolvedRules, {
      engineVersion: "engine-v1",
      periodStart: "2026-04-01",
      periodEnd: "2026-04-15",
    });

    const second = calculatePayroll(sampleEntries, resolvedRules, {
      engineVersion: "engine-v1",
      periodStart: "2026-04-01",
      periodEnd: "2026-04-15",
    });

    expect(first.totals).toEqual(second.totals);
    expect(first.calcTraceHash).toBe(second.calcTraceHash);
    expect(first.snapshotHash).toBe(second.snapshotHash);
    expect(first.items).toEqual(second.items);
  });

  it("changes output when executable rule strategy inputs change", () => {
    const baseRules = resolvePayrollRules({
      ruleVersionId: "v1",
      ruleVersionCode: "2026-04A",
      sourceHash: "hash-v1",
      rulesJson: {
        base_rate: 52,
        overtime: 1.5,
        double_time: 2,
        shift_premium: 0.1,
        travel: 0.25,
        dues: 0.02,
        benefits: 0.03,
        pension: 0.04,
        statutory_holiday: 1,
        regional_override: 1,
        classification_override: 1,
      },
      ruleItems: [
        {
          itemType: "travel",
          ruleCode: "travel.hourly",
          precedence: 10,
          actionJson: { strategy: "hourly", amount: 0.25 },
        },
      ],
    });

    const overriddenRules = resolvePayrollRules({
      ruleVersionId: "v2",
      ruleVersionCode: "2026-04B",
      sourceHash: "hash-v2",
      rulesJson: {
        base_rate: 52,
        overtime: 1.5,
        double_time: 2,
        shift_premium: 0.1,
        travel: 0.25,
        dues: 0.02,
        benefits: 0.03,
        pension: 0.04,
        statutory_holiday: 1,
        regional_override: 1,
        classification_override: 1,
      },
      ruleItems: [
        {
          itemType: "travel",
          ruleCode: "travel.flat",
          precedence: 10,
          actionJson: { strategy: "flat", amount: 75 },
        },
      ],
    });

    const original = calculatePayroll(sampleEntries, baseRules, {
      engineVersion: "engine-v1",
      periodStart: "2026-04-01",
      periodEnd: "2026-04-15",
    });
    const replay = calculatePayroll(sampleEntries, overriddenRules, {
      engineVersion: "engine-v1",
      periodStart: "2026-04-01",
      periodEnd: "2026-04-15",
    });

    expect(replay.totals.gross).not.toBe(original.totals.gross);
    expect(replay.items[0]?.trace).toMatchObject({
      calc_trace: {
        applied_rules: expect.arrayContaining([
          expect.objectContaining({ kind: "travel", strategy: "flat" }),
        ]),
      },
    });
  });

  it("fails closed when required executable rules are missing", () => {
    const resolvedRules = resolvePayrollRules({
      ruleVersionId: "v1",
      ruleVersionCode: "2026-04A",
      sourceHash: "hash-v1",
      rulesJson: {
        base_rate: 52,
      },
      ruleItems: [],
    });

    const invalidRules = {
      ...resolvedRules,
      executableRules: resolvedRules.executableRules.filter((rule) => rule.kind !== "base_rate"),
    };

    expect(() =>
      calculatePayroll(sampleEntries, invalidRules, {
        engineVersion: "engine-v1",
        periodStart: "2026-04-01",
        periodEnd: "2026-04-15",
      }),
    ).toThrow("Missing required executable rule: base_rate");
  });

  it("enforces lifecycle FSM transitions", () => {
    expect(() =>
      enforcePayrollLifecycleTransition({
        status: "draft",
        action: "approve",
        immutableSnapshotLocked: false,
        criticalOpenCount: 0,
        errorOpenCount: 0,
        acknowledgedErrorCount: 0,
      }),
    ).toThrow("Official run can only be approved from calculated status");

    expect(() =>
      enforcePayrollLifecycleTransition({
        status: "calculated",
        action: "seal",
        immutableSnapshotLocked: false,
        criticalOpenCount: 0,
        errorOpenCount: 0,
        acknowledgedErrorCount: 0,
      }),
    ).toThrow("Only approved payroll runs can be sealed");
  });

  it("builds replay diffs with cause attribution and rule paths", () => {
    const noDiff = buildReplayDiff({ totalDues: 100 }, { totalDues: 100 }, "input change: exact replay mismatch", {
      scope: "run",
      subjectId: "run-1",
    });
    expect(noDiff.changed).toBe(false);
    expect(noDiff.differences).toHaveLength(0);
    expect(noDiff.graphDifferences).toHaveLength(0);

    const withDiff = buildReplayDiff(
      { dues_amount: 120.5 },
      { dues_amount: 125.75 },
      "rule change: dues rate override",
      {
        scope: "employee_item",
        subjectId: "EMP-001",
        originalRulePath: ["rules", "dues", "v1"],
        replayRulePath: ["rules", "dues", "v2"],
      },
    );

    expect(withDiff.changed).toBe(true);
    expect(withDiff.differences[0]).toEqual({
      scope: "employee_item",
      subjectId: "EMP-001",
      field: "dues_amount",
      originalValue: 120.5,
      replayValue: 125.75,
      causeType: "rule_change",
      causeDetail: "rule change: dues rate override",
      originalRulePath: ["rules", "dues", "v1"],
      replayRulePath: ["rules", "dues", "v2"],
    });
    expect(withDiff.graphDifferences).toEqual([]);
  });

  it("captures graph-level replay divergence when condition flips", () => {
    const original = {
      trace: {
        calc_trace: {
          evaluation_graph: {
            nodes: [
              {
                nodeId: "n1",
                payrollRunId: "run-1",
                employeeExternalId: "EMP-001",
                ruleKind: "travel",
                ruleCode: "travel.regional",
                sourceRuleId: "rule-a",
                strategy: "hourly",
                precedence: 10,
                conditionResult: "true",
                decision: "applied",
                decisionReason: "Applied",
                compositionMode: "replace",
                path: ["ruleItems", "10", "travel.regional"],
                evaluationOrder: 1,
                inputSnapshotHash: "hash-1",
                createdAt: "2026-04-01T00:00:00.000Z",
              },
            ],
            appliedPath: ["n1"],
          },
        },
      },
    };

    const replayed = {
      trace: {
        calc_trace: {
          evaluation_graph: {
            nodes: [
              {
                nodeId: "n1",
                payrollRunId: "run-1",
                employeeExternalId: "EMP-001",
                ruleKind: "travel",
                ruleCode: "travel.regional",
                sourceRuleId: "rule-a",
                strategy: "hourly",
                precedence: 10,
                conditionResult: "false",
                decision: "skipped",
                decisionReason: "Condition evaluated to false",
                compositionMode: "replace",
                path: ["ruleItems", "10", "travel.regional"],
                evaluationOrder: 1,
                inputSnapshotHash: "hash-2",
                createdAt: "2026-04-01T00:00:00.000Z",
              },
            ],
            appliedPath: [],
          },
        },
      },
    };

    const diff = buildReplayDiff(original, replayed, "rule change: travel condition flip", {
      scope: "employee_item",
      subjectId: "EMP-001",
    });

    expect(diff.graphDifferences.some((entry) => entry.changeType === "condition_changed")).toBe(true);
    expect(diff.graphDifferences.some((entry) => entry.changeType === "applied_path_changed")).toBe(true);
  });

  it("supports replace/augment/stack/suppress composition deterministically", () => {
    const composedRules = resolvePayrollRules({
      ruleVersionId: "v-compose",
      rulesJson: {
        base_rate: 50,
        overtime: 1.5,
        double_time: 2,
        shift_premium: 0.1,
        travel: 0.2,
        dues: 0,
        benefits: 0,
        pension: 0,
        statutory_holiday: 1,
        regional_override: 1,
        classification_override: 1,
      },
      ruleItems: [
        {
          itemType: "base_rate",
          ruleCode: "base.replace",
          precedence: 10,
          actionJson: { amount: 55, compositionMode: "replace" },
        },
        {
          itemType: "premium",
          ruleCode: "premium.stack",
          precedence: 20,
          actionJson: { amount: 2, compositionMode: "stack", strategy: "flat_per_hour" },
        },
        {
          itemType: "travel",
          ruleCode: "travel.suppress",
          precedence: 30,
          actionJson: { amount: 10, compositionMode: "suppress", strategy: "hourly" },
        },
        {
          itemType: "dues",
          ruleCode: "dues.augment",
          precedence: 40,
          actionJson: { amount: 0.02, compositionMode: "augment", strategy: "percent_gross" },
        },
      ],
    });

    const result = calculatePayroll(sampleEntries, composedRules, {
      engineVersion: "engine-v1",
      periodStart: "2026-04-01",
      periodEnd: "2026-04-15",
    });

    expect(result.totals.gross).toBeGreaterThan(0);
    const firstTrace = result.items[0]?.trace as {
      calc_trace?: {
        applied_rules?: Array<{ compositionMode?: string }>;
        evaluation_graph?: { nodes?: Array<{ decision?: string; compositionMode?: string }> };
      };
    };
    expect(firstTrace.calc_trace?.applied_rules?.some((rule) => rule.compositionMode === "stack")).toBe(true);
    expect(firstTrace.calc_trace?.applied_rules?.some((rule) => rule.compositionMode === "augment")).toBe(true);
    expect(firstTrace.calc_trace?.evaluation_graph?.nodes?.some((node) => node.decision === "superseded")).toBe(true);
  });

  it("validates evidence chain continuity and detects tampering", () => {
    const payrollLink = createEvidenceChainLink({
      organizationId: "org-1",
      entityType: "payroll_run",
      targetEntityId: "run-1",
      manifestHash: "manifest-1",
      sealHash: "seal-1",
      parent: null,
    });
    const remittanceLink = createEvidenceChainLink({
      organizationId: "org-1",
      entityType: "remittance_run",
      targetEntityId: "remit-1",
      manifestHash: "manifest-2",
      sealHash: "seal-2",
      parent: {
        linkId: payrollLink.linkId,
        sealHash: payrollLink.sealHash,
        chainDepth: payrollLink.chainDepth,
      },
    });

    const valid = verifyEvidenceChainFromLinks([payrollLink, remittanceLink]);
    expect(valid.valid).toBe(true);

    const broken = verifyEvidenceChainFromLinks([
      payrollLink,
      {
        ...remittanceLink,
        parentSealHash: "tampered-seal",
      },
    ]);
    expect(broken.valid).toBe(false);
    expect(broken.issues.some((issue) => issue.includes("Parent seal mismatch"))).toBe(true);
  });

  it("blocks approval when compliance gates are not satisfied", () => {
    expect(() =>
      enforcePayrollLifecycleTransition({
        status: "calculated",
        action: "approve",
        immutableSnapshotLocked: false,
        criticalOpenCount: 1,
        errorOpenCount: 0,
        acknowledgedErrorCount: 0,
      }),
    ).toThrow("Cannot approve official payroll run while critical compliance events are unresolved");

    expect(() =>
      enforcePayrollLifecycleTransition({
        status: "calculated",
        action: "approve",
        immutableSnapshotLocked: false,
        criticalOpenCount: 0,
        errorOpenCount: 2,
        acknowledgedErrorCount: 1,
      }),
    ).toThrow("All error-severity compliance events must be acknowledged before approval");

    expect(() =>
      enforcePayrollLifecycleTransition({
        status: "calculated",
        action: "approve",
        immutableSnapshotLocked: false,
        criticalOpenCount: 0,
        errorOpenCount: 2,
        acknowledgedErrorCount: 2,
      }),
    ).not.toThrow();
  });
});

// DEF-0B6-EMP-EVIDENCE-SEAL-UNKEYED-HASH: the seal is an HMAC under the managed key, and verification recomputes the manifest hash, the
// link id and the seal from the stored manifest, so rewriting a manifest and its stored hashes without the key does not verify.
describe("keyed evidence seal", () => {
  const KEY = "test-evidence-seal-key-0123456789abcdef";
  afterEach(() => vi.unstubAllEnvs());

  const pack = () =>
    createEvidencePack({
      entityType: "payroll_run",
      runRefId: "run-1",
      organizationId: "org-1",
      metadata: { runCode: "pr-1", approvers: [{ userId: "a", at: "2026-01-01T00:00:00.000Z" }], parentLink: null },
      artifacts: [{ artifactType: "summary", artifactName: "s.json", payload: { gross: "100.00" } }],
    });

  it("refuses to seal without a usable key, whatever the placeholder", () => {
    for (const value of ["", "short", "changeme", "   "]) {
      vi.stubEnv("EVIDENCE_SEAL_KEY", value);
      expect(evidenceSealKey()).toBeNull();
      expect(() => pack()).toThrow(expect.objectContaining({ code: "NOT_IMPLEMENTED" }));
    }
  });

  it("is not the unkeyed hash of public values, and depends on the key", () => {
    vi.stubEnv("EVIDENCE_SEAL_KEY", KEY);
    const sealed = pack();
    expect(sealed.sealAlgorithm).toBe("hmac-sha256-v1");
    expect(sealed.seal).not.toBe(sha256(`payroll_run:run-1:${sealed.manifestHash}`));
    vi.stubEnv("EVIDENCE_SEAL_KEY", `${KEY}-other`);
    expect(verifyEvidenceSeals([{ link: sealed.chainLink, manifest: sealed.manifest }]).verified).toBe(false);
  });

  it("verifies a stored manifest even after its keys are reordered (as jsonb does)", () => {
    vi.stubEnv("EVIDENCE_SEAL_KEY", KEY);
    const sealed = pack();
    const reordered = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(sealed.manifest).reverse())));
    const result = verifyEvidenceSeals([{ link: sealed.chainLink, manifest: reordered }]);
    expect(result).toEqual({ verified: true, checkedSeals: 1, issues: [] });
  });

  it("rejects a rewritten manifest whose stored hashes were recomputed without the key", () => {
    vi.stubEnv("EVIDENCE_SEAL_KEY", KEY);
    const sealed = pack();
    const forged = { ...sealed.manifest, metadata: { ...(sealed.manifest.metadata as object), runCode: "pr-forged" } };
    // a writer of the rows can recompute the unkeyed manifest hash and link id, but not the keyed seal
    expect(verifyEvidenceSeals([{ link: sealed.chainLink, manifest: forged }]).issues).toContain(`Manifest hash mismatch for ${sealed.chainLink.linkId}`);
    const forgedHash = evidenceManifestHash(forged);
    const rewritten = { ...sealed.chainLink, manifestHash: forgedHash, linkId: sha256(`payroll_run:run-1:${forgedHash}`), sealHash: sha256(`payroll_run:run-1:${forgedHash}`) };
    const result = verifyEvidenceSeals([{ link: rewritten, manifest: forged }]);
    expect(result.verified).toBe(false);
    expect(result.issues).toEqual([`Seal does not verify for ${rewritten.linkId}`]);
  });

  it("reports nothing verified when the key is absent", () => {
    vi.stubEnv("EVIDENCE_SEAL_KEY", KEY);
    const sealed = pack();
    vi.stubEnv("EVIDENCE_SEAL_KEY", "");
    expect(verifyEvidenceSeals([{ link: sealed.chainLink, manifest: sealed.manifest }])).toMatchObject({ verified: false, checkedSeals: 0 });
  });
});
