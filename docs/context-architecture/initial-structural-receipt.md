# Candidate structural receipt — 2026-12-06

Scope: isolated local reproduction of two exact Git blobs from the convergence branch, not a full NzilaOS checkout.

- Candidate at test selection: 53d87fef082b33061af2caecd89045cadd6d4554.
- Inventory implementation blob: cdb4d490b0d54d9fb249ed7e5abf913107141ddc.
- Test blob: 9642b248c5ccf41dc27ca4c5d0af5fc478537ba2.
- Node v22.16.0.
- git hash-object verified both copies match committed blobs.
- node --test context-inventory.test.mjs: 5 passed, 0 failed.
- Separate synthetic Git fixture b5316bea62c076b699f540833948b152ea28f95e: 5 tracked files, 1 declared edge, 1 unresolved dependency; unmatched product reported; repeat output byte-identical.
- Dirty route file did not change pinned-commit report.
- Malformed committed route JSON rejected (nonzero exit).

No real repository census, full existing CI, host discovery test, independent semantic walk, production test or authorization change was executed. This is partial structural evidence for ICM-02 and ICM-07; every qualification row remains OPEN until its full evidence is supplied.

## Regression suite expansion

At candidate 84ca8623d4ff4f3a44f2e46b4e5ae99efda0d886, the implementation blob remained cdb4d490b0d54d9fb249ed7e5abf913107141ddc and the expanded test blob was 5b0b4e4e7c87af5415d3647e6153c9037e37ff54. Both locally reproduced files matched Git blob hashes. Node v22.16.0: 7 tests passed, zero failed, including committed synthetic Git fixture, duplicate route and unauthorized authority rejection. CI wiring is added in 387e1d0b9fda4a10481a512b97ec94d0ca9265aa; live CI and full census results are not asserted in this receipt.

## Workspace and portfolio expansion — 2026-12-06

- Actual baseline workspace configuration blob: 9e5a2c43bc8a3dddbd4537bb099a8aca02e6a1dd. It contains apps, nested application services, packages, services, tooling and two exclusions. Previous direct-app/package scan was incomplete.
- Tested candidate d687720bbf2eb9a27ab635d52a3d1060989ff440: inventory blob 084b8c6f61a5cf5bb1baca19d0fc3974b5f4ec1b; test blob 7e734babe9a641f96fd9ba00c127ef25d6f0952f. Both reproduced local files matched Git blob hashes. Node 22.16.0: 10 tests passed, zero failed.
- Tests now cover actual workspace pattern types, exclusions, transitive consumer traversal including cycles, explicit route precedence, unbound products, invalid identifiers and unresolved engine consumers. Catalog membership observed at the pinned baseline: 28 products, four engines; no assertion that all product bindings or runtime relationships are verified.
- Prior hosted runs 47651069251 and 47651082449 failed; logs for jobs 146087001929 and 146087044030 both returned BlobNotFound. Root cause remains UNKNOWN. Workspace coverage defect independently corrected; do not claim it caused either failure. Full-tree execution and independent walk still OPEN.
- Workflow scope now includes pnpm-workspace.yaml and nested app/service/tooling manifests. No runtime or production changes.

## Institutional knowledge and process planning — 2026-12-06

- Candidate c8193541237aabc85592220a41caf1ceadfdc528: 16 explicit discovery routes; process catalog contains engineering delivery (6 stages), proposed IEBOK corpus qualification (14 states) and tool harness generation (5 positive stages). The maps are not operational decisions or executable workflows.
- Four local files verified against fetched Git blob hashes: context-plan.mjs 110893b312122f9380f442ea4e15d42dcffa677a; context-plan.test.mjs daca37f6170e1df8f0e61247782f1093e230da3c; context-inventory.mjs 084b8c6f61a5cf5bb1baca19d0fc3974b5f4ec1b; context-inventory.test.mjs 7e734babe9a641f96fd9ba00c127ef25d6f0952f. Node v22.16.0: 15 passed, zero failed, including real synthetic Git metadata-only plan and invalid process rejection, policy ordering, host-specific policy, advisory budget and dirty checkout isolation.
- No real repository context plan or entire tree inventory executed locally. Route sources were curated from retrieved repository content; independent semantic walks and all-route hosted validation remain OPEN. The 12-file/64-KiB default is advisory and not a measured efficiency target.
- Run 47651886396, job 146089586937: failure, logs again returned BlobNotFound. Do not infer a root cause or CI success from standalone tests.
- Existing IEBOK corpus status, Nzila doctrine authority, product/runtime gates and Tool Fabric broker boundary preserved; no corpus adoption, external publication or production action.

## Context drift and continuity — 2026-12-06

- Tested candidate 688b60e108bcf2d0e9a5d385f75dbffa41b54c3a. Locally executed files matched Git blob hashes: context-drift.mjs 43b1cd2a8c33e6a96b9055c68874865ec0e678a5; context-drift.test.mjs 33f983d8ff4bb4dbdce5915302c6a1519bd0105e; imported context-plan.mjs 110893b312122f9380f442ea4e15d42dcffa677a and context-inventory.mjs 084b8c6f61a5cf5bb1baca19d0fc3974b5f4ec1b. Node v22.16.0, Git 2.47.3. Command: node --test context-drift.test.mjs. Five passed, zero failed.
- Two tests use real synthetic Git repositories, including the integrated CLI, actual plan regeneration, newly scoped Claude policy, modified register/catalog, dirty checkout isolation, missing/symlink/escaping path rejection, mismatched blob, and exit codes 0/1/2. Unit tests cover reordered sources and changed file mode. No independent coding agent takeover or real repository census was executed.
- Run 47652363640, job 146091096637: failure; logs again returned BlobNotFound on this inspection. No retry of the failed run was requested. Root cause remains UNKNOWN. Existing hosted workflow now includes the drift regression suite; no hosted PASS asserted.
- Context equality does not prove evidence freshness, runtime health, authority or authorization. A changed candidate requires revalidation even if the source plan is identical. All qualification rows remain OPEN.

## Product contracts and root policy parity — 2026-12-06

- Exact source/test blobs at candidate 18b8c48ae6f9b80582a2725ae316274cc9f5e0a6: context-contracts.mjs 5d94a2b4b593cb5f02035b33361eddff25cba691; context-contracts.test.mjs 11348e7ef753929f820ddde67b13e75fbe211e7d. Isolated Node v22.16.0 execution: node --test context-contracts.test.mjs, 4 passed, 0 failed. Both local Git blob hashes match the committed versions. These are unit tests of product object derivation and parity; the integrated CLI against the full repository and combined regression suite were not executed locally in this increment.
- Actual root AGENTS.md and CLAUDE.md blob equality observed at prior candidate 8ea526581c6fde4a15d5b6430a9cab1f493e120a: fe6aa01670ab8c645727b8d98fb65badd9765eb1. Root parity now has an executable comparison; host discovery and complete instruction parity remain unqualified.
- Registry reconciliation: 28 catalog IDs, 28 registry declarations, 28 declared package identities matching baseline manifest receipt. No source drift in those binding files detected by GitHub compare. See registry-reconciliation-receipt.json. Declared owner strings are not authenticated authority, and static extraction is not registry schema execution. No current product readiness claims.
- Explicit Union Eyes Demo context route added using the observed demo README and manifest; operational and demo artifacts retain independent discovery. CIVIC source order now includes the portfolio interpretation README before the catalog.
- Prior hosted run 47654421883/job 146097466345 still failed and returned BlobNotFound when requesting logs. No root cause established, no retry requested. Workflow includes new product contract tests and parity check; no hosted PASS asserted.
- All qualification rows remain OPEN. Full repository inventory, actual product-plan walks, host parity and dynamic-product drift integration remain outstanding.

## Consolidated assurance and full-tree observation — 2026-12-06

- Exact previous candidate 84c966cd7fafda43dc2db06ea71ff2755f0f9425: all eight previously tested source/test blobs were verified by git hash-object; combined Node 22.16.0 execution: 24 passed, zero failed.
- New consolidated suite: 26 passed, zero failed (including dynamic-product drift and full structural assurance on synthetic Git fixtures). Tested local new blobs: context-drift.mjs 0e50368d902690ab9db46cd6727b254a2672195e; context-assurance.mjs d9ffdbbcbbe5a34806b6910754c7dc6c6e954521; context-assurance.test.mjs 066b78358f9c494f8c21939245a1a28ca6f6fce9. Commit blob verification required after publication.
- [Tree census receipt](tree-census-receipt.json) records the non-truncated full tree, 23,329 tracked files, 261 matching workspace manifests, 17 resolving explicit routes, and 90 computed metadata read plans (64 over budget, including every generated product/host plan). These are direct remote tree observations, not an execution of the full manifest graph or actual agent sessions. No silent budget waiver.
- Hosted run 47654848232: raw Jobs API returns a failed job with no steps or runner name and two seconds elapsed. Cause UNKNOWN; no additional failed-run retry requested. Consolidated workflow retains existing skill validation and combined regressions and replaces redundant tree scans with one structural assurance command. No hosted PASS asserted.
- All gates remain OPEN; unclassified disposition, full dependency graph, scoped retrieval efficiency, independent hosts and institutional semantic proof remain pending.

## Batch 01 — scoped retrieval

Seven new local tests passed, including real Git retrieval, consolidated assurance and whole-blob drift integration. Tested blobs: context-retrieve.mjs 5032faaf1f35096d92e8f3dc25e2e1bb979c0663; context-retrieve.test.mjs 75b97354ea6f286646f13984e4bdef37947fca2e; context-assurance.mjs 389db34124ef8ae1445cb1309dccb799ae53339c. Exact committed hashes must match before publication.

Same-tree comparison at ab137a993b50bfc1e555f570d32004563f32f0d4: 90 plans, 64 baseline over budget, 8 orientation content over budget, 8 over budget including compact envelope. 114 scoped source deliveries, 45 identical root aliases, 0 projection fallbacks. See batch01-retrieval-receipt.json for per-plan metrics and exception reasons. No budget increase, policy truncation or changed canonical sources. Prior run 47655213135 concluded failure. No hosted PASS or actual host efficiency claim; all gates remain OPEN.

Batch 01 follow-up evidence: exact published candidate 93855e5c8c05009cff970462bad3147817bc2aca, all twelve local source/test hashes matched committed blobs; combined six-suite run 33 passed, zero failed. Candidate-specific projection recalculation: 82/90 within budget including compact envelope, 54/56 product plans within budget, zero fallbacks, 28/28 unchanged application manifest hashes and registry package matches. Eight exceptions documented, not waived. Hosted run 47656011499 failed; root cause remains UNKNOWN. Batch 01 engineering complete; actual independent host and hosted acceptance remain OPEN. See batch01-retrieval-receipt.json for exact hashes and counts.

## Batch 02 — structural convergence

Observed candidate 05d42b67a70f61a10892417db4b523280bcecec0, tree 167929ff24b9e7e408e907ddacd6934b1404a0da: all 23,336 tracked files classified using explicit taxonomy (zero unknown, prior 464). Individually read all 261 selected manifests and root, checked manifest blobs against complete tree, parsed all 262 lockfile importers; 813 internal edges plus 11 root edges and 824 resolved lock links. No declared workspace reference failures or cycles. 277 specifier differences matched root overrides; peer shapes explained separately. Static architecture review: zero explicit deny edges, 31 outside positive allowlist, five unmapped edges/three service workspaces. Reconciled registry/engine and surface declarations; see batch02-structure-receipt.json and structural-contract.md for full findings. No source relocation, application or governance changes.

Node 22.16.0 / Git 2.47.3 combined local exact-file regression run: 44 passed, zero failed, including eleven new structural tests. New/changed tested blobs: context-structure-core.mjs ec7ed2500d0886825161c2b1747184783ed6e78f; context-structure.mjs edd68b0199a194702e25e66a488327a64a1017e8; context-structure.test.mjs 17bb5c43430a09d7ccf6389a349be18d24c05dae; context-inventory.mjs e5fedc23c6049424cd427c4ecec5463634b22584. Full repository calculations executed from pinned GitHub source data using the authored pure analysis functions; not a full checkout, frozen install, actual runtime or independent host walk. All qualification rows remain OPEN.
