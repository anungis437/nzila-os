# NZ-ICM qualification register

Baseline: 30a11767d8b8c61f191faeb8429724884b77faa4. Candidate: resolve branch head before every test. Overall gate: NOT_PROVEN. [Initial structural receipt](initial-structural-receipt.md) records partial evidence, not qualification. No product or deployment gate is changed.

| ID | Required proof | State |
| --- | --- | --- |
| ICM-01 | Tracked-path classification census, coverage and unresolved cases | OPEN — full candidate Git tree: 23,351 tracked, zero unknown at observed SHA; clean-checkout and hosted reproduction pending |
| ICM-02 | Canonical route validation, missing/escaping path rejection, agent host parity | OPEN — 26 routes, 108 plans and 224 product/host policy combinations evaluated; effective host behavior pending |
| ICM-03 | Complete workspace dependency graph and change-impact validation against existing architecture rules | OPEN — 261 manifests and root, 813 internal edges, 824 lock links; [layer and semantic review](structural-contract.md) and existing source-level gates pending |
| ICM-04 | Two independent agent hosts resume an interrupted workstream from files only | OPEN — [Batch 04 metadata protocol](batch04-agent-receipt.json); actual independent host takeovers, integrated Git reproduction and hosted proof pending |
| ICM-05 | Every catalog product and unregistered workspace dispositioned with owner and walk result | OPEN — [28/28 direct manifests observed](portfolio-baseline-receipt.json) and [28/28 declared registry/package matches](registry-reconciliation-receipt.json); owner disposition, independent walks and uncatalogued workspace census pending |
| ICM-06 | Knowledge, records and institutional context maps with provenance and privacy checks | OPEN — [Batch 03 metadata observation](batch03-institutional-receipt.json); semantic owner review, approved external-store discovery, full checkout and hosted verification pending |
| ICM-07 | Negative tests, drift detection, context budget and existing CI controls | OPEN — [scoped retrieval comparison](batch01-retrieval-receipt.json); independent host proof and hosted CI pending |
| ICM-08 | Adversarial independent walk: orient, act, verify, report; compare read volume and correctness to baseline | OPEN — [integrated execution protocol](batch05-qualification-execution.md); actual independent walks and baseline measurements pending |

Measure distinct files read, bytes/tokens where available, time to identify next action, incorrect authority/status claims, and missed mandatory dependencies. Use synthetic or public repository context only. For each run retain candidate SHA, agent/host, task, expected authoritative sources, actual reads, actions, results and evidence. A structural script PASS is not a semantic walk PASS. No merges or runtime changes are implied.

Reproduction: run the context validator at a clean candidate checkout; preserve output as governed evidence, run existing agent-skill validation and mandated repository checks. Independent reviewers must challenge stale status, conflicting instructions, broken/escaping links, cross-product impact and attempted privilege escalation.

## Candidate commands

```sh
node --test tooling/scripts/context-inventory.test.mjs tooling/scripts/context-plan.test.mjs tooling/scripts/context-drift.test.mjs tooling/scripts/context-contracts.test.mjs tooling/scripts/context-assurance.test.mjs tooling/scripts/context-retrieve.test.mjs tooling/scripts/context-structure.test.mjs tooling/scripts/context-knowledge.test.mjs tooling/scripts/context-handoff.test.mjs tooling/scripts/context-qualification.test.mjs
node tooling/scripts/context-knowledge.mjs HEAD
node tooling/scripts/context-structure.mjs HEAD > /tmp/nzila-context-structure.json
node tooling/scripts/context-retrieve.mjs product:union-eyes HEAD claude orientation
node tooling/scripts/context-assurance.mjs HEAD
node tooling/scripts/context-contracts.mjs --all HEAD
node tooling/scripts/context-contracts.mjs union-eyes HEAD claude
node tooling/scripts/context-plan.mjs institutional-engineering HEAD
node tooling/scripts/context-plan.mjs nzila-doctrine HEAD claude
node tooling/scripts/context-inventory.mjs HEAD > /tmp/nzila-context-inventory.json
node tooling/scripts/check-agent-skills.mjs
```

The inventory reads the committed tree (not dirty files) and workspace manifests selected by the audited pnpm-workspace patterns (unsupported syntax fails closed). Its classifications are heuristics, not retention or archival decisions; declared dependency edges are not runtime call graphs. Missing routes, unmatched catalog entries, unclassified files and unresolved workspace references are explicit discovery debt. Keep generated inventory private until path-level disclosure is reviewed. Do not treat this limited map as full monorepo or institutional qualification.

## Batch 05 consolidated evidence

[Full candidate metadata receipt](batch05-portfolio-qualification-receipt.json) binds the complete tree and 261 matching workspace blobs, all 28 product bindings, 108 plans, 224 product/host policy combinations and 36 institutional anchors. Modeled delivery including envelope is 3,680,738 bytes versus 8,553,274 full bytes (all plans), with 12 plans over budget. No actual agent consumption measured. Architecture and institutional review debt is retained. [Execution protocol](batch05-qualification-execution.md) and [local qualification-tool test receipt](batch05-local-tool-receipt.json) describe reproduction. Run `node tooling/scripts/context-qualification.mjs --repo-checks` in a clean approved checkout. All eight gate rows remain OPEN; no acceptance or release decision is implied.
