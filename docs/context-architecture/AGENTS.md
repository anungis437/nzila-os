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
