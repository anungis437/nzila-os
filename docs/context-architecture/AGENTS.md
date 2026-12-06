# NzilaOS context router

Read the root [AGENTS.md](../../AGENTS.md) first; this router grants no authority.
Use [routes.json](routes.json) to select the smallest applicable context, then read the route's ordered sources. For ambiguous work, read [CONTEXT.md](CONTEXT.md). Do not preload every product or historical report. For an explicit route, run `node tooling/scripts/context-plan.mjs <route-id> HEAD` (append `claude` for Claude policy discovery). Review the ordered metadata-only read plan and budget. It does not enumerate every policy applicable to future edits; resolve those separately. Do not copy document bodies or sensitive path metadata into unapproved systems.

For products without an explicit route, run `node tooling/scripts/context-inventory.mjs HEAD` in the authorized checkout and inspect only the matching portfolio row. `DISCOVERY_CANDIDATE` requires validation against the canonical app registry and local policies; `UNBOUND` requires owner disposition. For impact analysis use the reverse-impact row for the changed workspace, then inspect non-manifest dependencies and existing architecture checks.

- Engineering changes: select the product and shared architecture routes; inspect affected consumers.
- Programme continuity: read [workstreams/README.md](workstreams/README.md) and the existing branch-specific authoritative register, not chat history.
- Portfolio and institutional knowledge: select the portfolio or doctrine routes.
- Context convergence: read [qualification.md](qualification.md); advance only with evidence.

Report exact commit, route, authority sources, gaps and next executable action. Do not equate navigation with authorization or a source snapshot with runtime proof.
