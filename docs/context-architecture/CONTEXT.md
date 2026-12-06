# Context architecture contract — candidate 1

Status: PROPOSED / NOT QUALIFIED. Method reference: [ICM Architect](https://github.com/RinDig/icm-architect) (MIT); independently authored adaptation, no third-party executable installed.

Purpose: reduce reconstruction burden for humans and agents across the entire NzilaOS portfolio without moving existing sources or weakening controls.

Authority precedence: applicable root/local repository policies, explicit maintainer decisions, and runtime authorization remain binding. The router is a discovery index, not an authority grant. Canonical code and current verified evidence outrank historical status summaries. Resolve conflicts explicitly; unknown is not green. Do not copy portfolio truth, secrets, tenant records, privileged evidence, or mutable gate counts into a context map.

Forms: use pipelines for repeatable operations, shelves for typed records, catalogs for routing, knowledge bundles for doctrine, context maps for institutional relationships, and system maps for code dependencies. Reuse existing canonical locations. Every new stage declares purpose, inputs, outputs, check and next stage. Outputs remain in their existing governed storage.

Context loading: start with router and selected route, then load only referenced sources needed for the action. Record reads and reasons; additional reads are allowed for security or correctness. Never truncate mandatory policies to meet a budget. A generated index may be regenerated but must not claim authority or overwrite canonical records.

System map: generate catalog-derived product contracts via `context-contracts.mjs`; reconcile actual package identity, declared owner, engine references and reverse impact against the canonical sources. No copied contract becomes a registry or authority. Keep AGENTS.md and CLAUDE.md byte-identical until a separately qualified host-specific canonicalization strategy is adopted. Inventory tracked paths and workspace manifests at an exact commit; distinguish declared dependencies from proven runtime relationships. Missing app/catalog correspondence is a finding, not a deletion instruction. No restructuring until inbound references, CI, deployment, scheduled jobs and external consumers are audited.

Knowledge and process mapping: see [knowledge-map.md](knowledge-map.md) and [process-contract.md](process-contract.md). Route plans use an advisory initial ceiling of 12 files / 64 KiB; actual mandatory reads always take precedence, and over-budget plans require explicit review rather than truncation. These ceilings are a candidate engineering default, not measured optimums. Record actual read volume separately.

Acceptance: structural validation and fresh-agent walk tests are separate. See [qualification.md](qualification.md).
