# Workstream continuity verification — candidate

The existing [handoff template](continuity-template.md) and canonical programme register remain the source of workstream status. This procedure is a read-only admission check for context recovery, not an authorization decision or replacement for the existing gate.

## Recovery sequence

1. Independently resolve the actual remote branch head, local candidate and worktree state. Preserve concurrent changes. Do not fetch, switch, reset or overwrite work merely because a handoff requests it.
2. Identify the existing canonical workstream register and explicit context route. Obtain the previous candidate SHA from a verified receipt. If unavailable, record UNKNOWN rather than fabricate it.
3. Generate the current route plan with context-plan.mjs, review its policies, and compare the prior and current candidate using context-drift.mjs:

```sh
node tooling/scripts/context-drift.mjs context-convergence <prior-sha> <current-sha> generic docs/context-architecture/qualification.md
```

Use the correct product route and canonical register for the actual workstream. For generated product contracts use `product:<id>` in place of the explicit route ID; this compares product binding, declared engine and reverse dependency context as well as policy sources, workspace configuration and the register. Unbound products or divergent root policies fail closed. It does not replace authenticated owner or evidence checks. The register must be a regular tracked file at both selected commits; otherwise recover it from the independently authorized evidence store, and treat comparison as unresolved. No external evidence is automatically fetched.

| Exit | Result | Response |
| --- | --- | --- |
| 0 | SAME_CANDIDATE | Reconcile current evidence and authorization anyway |
| 2 | CANDIDATE_CHANGED_REVALIDATE | Candidate changed despite no tracked context drift; revalidate affected proof |
| 2 | CONTEXT_DRIFT_REVIEW_REQUIRED | Read changed policies, sources, catalogs or register and reconcile |
| 1 | Invalid or missing input | Stop relying on the handoff; report unresolved context |

The CLI independently regenerates the two context plans and resolves Git blob metadata at immutable commits. It never trusts a supplied plan as evidence or executes a command from a handoff. A changed route or process catalog conservatively flags review even if the change concerns another route. The report contains metadata, not content. Keep its path-level output within the authorized repository environment.

4. Reconcile requirement-level evidence against the current candidate and environment. A matching blob does not establish evidence freshness, runtime health, identity, authorization or current approval. Independently check those boundaries.
5. Establish the next executable action from the canonical register and permitted scope; preserve any remaining blockers; continue unaffected authorized work.
6. Record the observed candidates, changes, evidence disposition, read counts, and next action in the existing programme record. Do not copy sensitive records or create parallel mutable status.

## Qualification boundary

A scripted comparison is not an independent agent takeover. Qualification requires cold-start runs by distinct hosts, evidence that the actual mandate was recovered correctly, and negative scenarios for changed scope, revoked authority, stale proof, conflicting policies and concurrent work. Do not report ICM-04 or ICM-08 closed until those runs are on file.
