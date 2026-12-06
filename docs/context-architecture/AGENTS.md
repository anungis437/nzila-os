# NzilaOS context router

Read the root [AGENTS.md](../../AGENTS.md) first; this router grants no authority.
Use [routes.json](routes.json) to select the smallest applicable context, then read the route's ordered sources. For ambiguous work, read [CONTEXT.md](CONTEXT.md). Do not preload every product or historical report. For an explicit route, run `node tooling/scripts/context-plan.mjs <route-id> HEAD` (append `claude` for Claude policy discovery). Review the ordered metadata-only read plan and budget. It does not enumerate every policy applicable to future edits; resolve those separately. Do not copy document bodies or sensitive path metadata into unapproved systems.

For any catalog product, run `node tooling/scripts/context-contracts.mjs <product-id> HEAD` (append `claude` for Claude policy discovery). Review the binding, ordered sources, local policy, declared engine links and impact metadata. `MANIFEST_OBSERVED` is not proof of registry validation, readiness or authority; `UNBOUND` requires owner disposition. Root-policy parity must be `MATCH`; host-specific rules and policies for actual edit targets must still be inspected. For impact analysis use the reverse-impact row for the changed workspace, then inspect non-manifest dependencies and existing architecture checks.

- Engineering changes: select the product and shared architecture routes; inspect affected consumers.
- Programme continuity: read [workstreams/README.md](workstreams/README.md) and the existing branch-specific authoritative register, not chat history.
- Portfolio and institutional knowledge: select the portfolio or doctrine routes.
- Context convergence: read [qualification.md](qualification.md); advance only with evidence.

Report exact commit, route, authority sources, gaps and next executable action. Do not equate navigation with authorization or a source snapshot with runtime proof.

For consolidated structural assurance, run `node tooling/scripts/context-assurance.mjs HEAD`. It evaluates all explicit and generated product plans in both supported metadata modes, reports discovery debt, and never qualifies the programme. The observed full-tree plan budget is a blocker for efficiency qualification: use scoped source retrieval where available, not an inflated ceiling or omitted policy.

## Scoped orientation retrieval

Use `node tooling/scripts/context-retrieve.mjs product:<id> HEAD generic orientation` (or `claude`) for initial product discovery. The compact JSON provides selected canonical records with original path and blob metadata. Read every `FULL` source at the pinned commit, in order; an `IDENTICAL_ALIAS` retains the second root policy identity without loading identical bytes twice. `SCOPED` is for orientation only. Use `full` for registry/catalog edits, cross-product decisions, authorization, security, implementation or acceptance requiring complete canonical sources. Do not copy projections into committed catalogs, logs, or unapproved agent services. Budget exceptions require review; do not truncate mandatory content. See [retrieval contract](retrieval-contract.md).

## Repository structural impact

For workspace, migration, API, event, integration or deployment changes, run `node tooling/scripts/context-structure.mjs HEAD` in the authorized checkout. Use the affected workspace's reverse-impact rows, manifest/lock relationship evidence and nearest-workspace surface map; consult the existing architecture, dependency, migration, registry and environment controls. Review [structural-contract.md](structural-contract.md) for outstanding layer/registry/engine dispositions. Keep the path-level report private; no manifest relationship or source path proves a live call, deployment or authorization.

## Institutional intelligence

Use [institutional-map.json](institutional-map.json) to select the relevant bundle and route. Run `node tooling/scripts/context-knowledge.mjs HEAD` for aggregate validation. Read the actual canonical source and applicable local policies. No route grants access, disclosure, adoption or runtime authority. Keep path-level reports local to an authorized checkout.

## Cross-agent continuity

Use [agent continuity contract](workstreams/agent-continuity-contract.md) and the existing canonical register. Capture and resume metadata with `context-handoff.mjs` in an authorized checkout; review target policies and independently verify remote, authority and evidence. No receipt authorizes execution or replaces a register. Host profiles are unqualified until independently tested.

## Consolidated qualification

Use [Batch 05 execution protocol](batch05-qualification-execution.md) and `node tooling/scripts/context-qualification.mjs` in a clean authorized checkout. Use `--repo-checks` for the existing required repository checks with approved dependencies. The local private receipt records command outcomes only; consult the canonical qualification register and independent authority/evidence requirements before acceptance.
