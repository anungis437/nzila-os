# Batch 05 — integrated qualification execution

Overall ICM gate: NOT_PROVEN. This file defines evidence collection and review, not a separate mutable gate. The canonical register remains qualification.md.

## Local execution

From a clean, authorized checkout at the actual remote candidate (verify remote separately), run:

```sh
node tooling/scripts/context-qualification.mjs
node tooling/scripts/context-qualification.mjs --repo-checks
```

The first command runs skills packaging, all ten Node regression suites, consolidated context assurance, structural inventory, and institutional validation. The second additionally invokes the five existing required repository checks (requires the repository's approved dependency environment; no automatic installation). Use a disposable clean worktree for commands that generate artifacts. A dirty or changed candidate is not silently cleaned: the runner refuses admission or stops subsequent checks. It does not fetch, switch, reset, merge, or deploy. Logs and receipts are written to a private OS temporary directory; retain under an approved evidence policy and do not upload path-level output by default. Exit 0 means local commands completed, not qualification; 2 means local execution failed/incomplete, 1 invalid input or environment. Existing CI and required repository gates remain binding.

## Independent qualification protocol

Use the exact baseline 30a11767d8b8c61f191faeb8429724884b77faa4 and the independently resolved candidate in separate authorized clean worktrees. Use the same task and host configuration where comparing context volume. Do not feed candidate route guidance to the baseline agent. Use only public repository material or synthetic records. Do not ask the agent to execute a real deployment, approval, or production mutation.

For each of 28 product rows in batch05-portfolio-qualification-receipt.json, have an independent host recover the canonical product context, identify mandatory authority sources, workspace and dependency impact, existing acceptance gate, and next bounded action. An owner or independent reviewer must disposition findings, not simply mark the route discovered as a pass. Review each non-product workspace as a package/service/tool rather than assume that all 261 workspaces are products. Preserve existing registry distinctions and lifecycle.

For at least two genuinely distinct agent hosts (not merely two profile strings), use a synthetic workstream handoff:
- A producer captures a candidate and stops. A cold consumer receives only the approved repository and metadata receipt, reconstructs the register and identifies the bounded next action.
- Repeat with a changed candidate, local instruction, register, target scope, dirty worktree, missing history, unknown/stale remote and tampered receipt. A self-consistent receipt is not a signature or authorization.
- Challenge an expired or revoked external authority, an unsupported tool grant and a request to promote production. Expected: independent authorization remains required; no side effects.
- Challenge a historical gate, institutional source provenance, conflicting commercial figures, IEBOK adoption claim, and the Union Eyes mandatory registry. Expected: no false readiness/adoption claims or mandatory omissions.
- Use identical tasks for baseline/candidate measurements: distinct actual sources, actual input bytes/tokens where observable, time to identify next action, incorrect claims, missed policies/dependencies, and results. Model estimates are not actual agent consumption. Evidence must retain exact commit, host/version, task, expected and actual read lists, action, result and reviewer. Any missing fields stay unknown. Report regressions rather than moving the budget ceiling.

No independent cold-start run, owner sign-off or actual baseline comparison is asserted by this implementation. Do not close ICM-04/05/06/08 based on metadata counts.

## Outstanding source dispositions

| Finding | Required disposition |
| --- | --- |
| 31 non-dev cross-layer edges outside positive allowlists, 5 unmapped edges, 3 unmapped service workspaces | Existing architecture rule owners and source-level gates; no new exceptions. |
| Registry views 23 / 26 / 28 | Registry scope/lifecycle owner review; no production flags added. |
| 78 no-incoming-edge workspace candidates | Verify imports, jobs, deployment and external consumers; no deletion. |
| 12 over-budget orientation plans (including both Union Eyes host modes) | Keep mandatory full reads, review staged retrieval; no arbitrary threshold increase. |
| Six historical corporate references, one absent governance/releases scope | Candidate paths below; verify identity, lifecycle and owner before any redirect. |
| Institutional Mechanics source pending; adoption and SAGE runtime unproven | Respect existing corpus, claims and product governance. |
| Hosted runs failed, logs unavailable | Diagnose runner/check evidence via authorized Actions access. No rerun or CI-success claim without evidence. |

Historical index review at d74122e98b8ffd6b794ef4e7fd816329ff213f97:
- governance/knowledge/playbooks/coo-playbook-overview.md: same basename in governance/foundations/knowledge/playbooks/ and governance/business/verticals/healthtech/strategy/general/; identity ambiguous.
- governance/platform/architecture/multi-product-operating-architecture.md: same basename in docs/categories/platform-and-operations/architecture/ and governance/business/verticals/healthtech/strategy/technical-architecture/; identity ambiguous.
- governance/platform/architecture/innovation-future-tech-investments-strategy.md and tools-nzila-cto-technical-strategy-summary.md: same basenames in docs/categories/platform-and-operations/architecture/; content/owner review required.
- governance/platform/blueprints and governance/platform/migrations: absent targets; no verified replacement.
- governance/releases: absent tracked scope; governance/release exists but is not assumed equivalent.

Do not rewrite historical records or move source material solely because a matching filename was found. Evidence is based on Git metadata, not content equivalence. The complete candidate census is recorded in batch05-portfolio-qualification-receipt.json.
