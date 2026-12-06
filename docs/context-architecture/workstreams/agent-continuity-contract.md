# Universal agent continuity — Batch 04

This is a candidate metadata protocol, not an orchestration service, authorization broker, signed assertion, new workstream register or executable action queue. Maintain the canonical register and existing agent operating model. Never copy secrets, tenant records, privileged evidence, command text or actual private receipts into a commit or third-party agent.

## Host support boundary

| Profile | Plan mode | Repository candidate discovery |
| --- | --- | --- |
| Codex | generic | AGENTS, overrides, tracked .codex candidates |
| Claude | claude | AGENTS and CLAUDE, tracked .claude candidates |
| Cursor | generic | .cursor rules and tracked legacy candidates |
| Augment | generic | .augment candidates |
| Kilo | generic | .kilo candidates |
| Copilot | generic | tracked .github instruction candidates |
| ChatGPT | generic | explicit canonical reads; no assumed auto-discovery |
| Generic | generic | explicit canonical reads |

All profiles also enumerate tracked ancestor AGENTS, AGENTS.override and CLAUDE files for declared edit targets (including new files). Host-specific candidates are conservative discovery, not a model of precedence, matching rules or effective settings. Untracked/user/global rules, managed policy, host limits, and tool credentials must be reviewed independently. No profile is independently qualified merely by appearing here. Canonical skills remain in .agents/skills; no copies are installed.

## Capture and recovery

1. Independently resolve actual local and remote state; preserve concurrent work. Use the existing workstream record and a metadata-only intent (see handoff-intent.example.json). The nextActionId is a reference to an existing register item, not an instruction to execute.
2. Capture in an authorized checkout: `node tooling/scripts/context-handoff.mjs capture /tmp/intent.json HEAD > /tmp/receipt.json`. Use a private, approved path; do not place a receipt inside the working tree. This resolves source blobs at a pinned candidate, reuses the explicit/product planner and drift snapshot, and adds target policies and institutional/Tool Fabric/operating-model control blobs.
3. The receiving agent independently resolves remote and local state and runs `node tooling/scripts/context-handoff.mjs resume /tmp/receipt.json claude HEAD <observed-remote-sha>`. Omitting the remote observation holds the result for review; a supplied remote SHA is not authenticated by this utility. It regenerates the source candidate receipt and rejects mismatches, then compares current candidate, policy, source order, product context, register, controls, host and dirty worktree. No git fetch, checkout, reset, install, mutation or action execution occurs.
4. Exit 0 = metadata match only; exit 2 = review/revalidate; exit 1 = invalid/missing source or forged/mismatched receipt. Every result remains NOT_PROVEN and executionAllowed=false. Review all reasons and current canonical sources; independently authenticate authority and validate evidence before any action. If source history is unavailable, recover through the approved store, not a fabricated receipt.
5. Record the actual cold-start walkthrough and evidence in the existing register. Do not treat metadata comparison as independent agent qualification.

## Tool Fabric boundary

The handoff cannot carry commands, claimed grants, tool approval or provider credentials. The existing AGENT_TOOL_FABRIC governance decision verifier, authenticated subject and authority resolver remain authoritative. The broker remains HOLD; no external provider installed or executed. Existing security/governance stage and human approval requirements remain binding. The validator does not authenticate the actor, remote server, actual read behavior, or tool capabilities.

## Acceptance

Run unit and integrated synthetic Git tests, then full candidate CI and two independent host takeovers. Challenge new local rules, dirty worktrees, stale remote, changed candidate, changed register, injected command, revoked authority, missing history and unsupported host. Verify actual read logs, no false approvals, and no loss of current register scope. See batch04-agent-receipt.json and qualification.md. The initial isolated checks are not a Node CLI or full checkout run.

The capture also includes ancestors of the route sources and register, workspace configuration, canonical catalog/registry, and handoff implementation blobs. The synthetic Git test constructs a disposable repository and challenges actual capture/resume without modifying the source checkout. Protocol evolution can invalidate a previously generated receipt; regenerate from verified source history rather than editing the receipt to match.
