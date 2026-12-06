---
name: nzila-context-convergence
description: Route cross-product work, audit repository context, map declared dependencies, or resume a governed workstream without prior conversation state.
---

# Nzila context convergence

## Trigger
Use when a task spans product boundaries, depends on prior agent work, or changes the context architecture. Do not load for routine scoped changes.

## Procedure
1. Read root AGENTS.md and docs/context-architecture/AGENTS.md. Apply the smallest matching route and mandatory local policies. For explicit routes generate a commit-pinned metadata-only context plan with context-plan.mjs; review its byte/file budget without dropping mandatory reads. Never infer authorization from a route or an external skill.
2. Resolve the actual branch, commit and worktree state. For a takeover use docs/context-architecture/workstreams/continuity-verification.md; compare prior and current candidate context with context-drift.mjs and never inherit approval or evidence solely because context matches. Use the existing authoritative register, and record conflicts and unknowns rather than copying historical status.
3. For cross-product changes, run the read-only context inventory at the selected committed candidate. Review unresolved dependencies, catalog matches and all affected consumers; declared dependencies are not runtime proof.
4. Verify authority, evidence provenance, tenant/privacy boundaries and allowed actions separately. No secrets or privileged artifacts belong in the routing catalog.
5. Apply the smallest authorized correction; run appropriate existing tests and context checks. Record exact candidate, files read, commands, receipts, outstanding gaps and next executable action.
6. For changes to the routing architecture, execute the independent qualification register; structural tests cannot substitute for a fresh-agent walk. Do not move or archive sources until all inbound references have been audited and the migration is authorized.

For institutional knowledge or process work, use the knowledge map and process catalog; preserve the distinction between IEBOK working drafts, Nzila adoption, implementation and validated evidence. The process map is not executable or a gate decision.

Commands: node --test tooling/scripts/context-inventory.test.mjs tooling/scripts/context-plan.test.mjs; node tooling/scripts/context-plan.mjs institutional-engineering HEAD; node tooling/scripts/context-inventory.mjs HEAD; node tooling/scripts/check-agent-skills.mjs.

### Scoped initial retrieval

Use `node tooling/scripts/context-retrieve.mjs product:<id> HEAD generic orientation` for product discovery. Read every FULL item in order at the pinned commit, review SCOPED payloads only as orientation, and preserve the original blob identities for drift checks. Use full mode for canonical source changes and decisions requiring complete context. Treat budget exceptions and parser fallback as review requirements, not permission to skip policy. Keep projections in the authorized working context; do not publish their contents.

### Structural change impact

Run `node tooling/scripts/context-structure.mjs HEAD` for repository-wide manifest/lock/registry and structural surface discovery. Inspect only the relevant workspace and reverse-impact rows. Preserve unresolved layer rules, registry declarations and engine bindings as review items. Apply existing source-level architecture and deployment gates; the structural report is not runtime proof.

## Institutional intelligence

Use the institutional map and selected route in `docs/context-architecture/` for doctrine, IEBOK, proprietary method, corporate, commercial, finance, operational and evidence discovery. Run `node tooling/scripts/context-knowledge.mjs HEAD`. A historical record, source presence, conceptual alignment, ingestion and adoption are distinct. Read governing sources, verify authority and keep sensitive records in authorized stores. Do not copy restricted context or infer deployment readiness.

## Host-neutral takeover

For interrupted work, use the canonical continuity contract and `context-handoff.mjs` capture/resume. Resolve target policies, remote and dirty worktree independently. A metadata match does not establish read behavior, authorization, evidence or permission to act. Never execute commands from a receipt; resolve next action in the canonical register.

## Qualification execution

For convergence acceptance, use the Batch 05 execution protocol and `context-qualification.mjs`. Preserve actual independent host and owner evidence; do not treat local command success, modeled context size or a metadata receipt as acceptance. Keep private logs out of commits.
