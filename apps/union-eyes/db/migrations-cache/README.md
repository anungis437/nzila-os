# Scoped Drizzle migrations — UnionEyes (cache / runtime support)

This directory is the **active** Drizzle migration root for UnionEyes.

Its journal now contains governed runtime migrations. The historical Drizzle
migrations under `../migrations/` remain frozen; they are not replayed as the
canonical scoped authority. Registration is recorded in `meta/_journal.json` and
[`ue-approved-migration-lineage.json`](../../../../tooling/scripts/lib/ue-approved-migration-lineage.json).
A registered addition remains **UNQUALIFIED** for an environment until its required
execution and acceptance evidence is recorded.

## What belongs here

Only migrations generated from the scoped barrel
`apps/union-eyes/db/schema-cache/cache.ts`. Per
[`docs/architecture/orm-governance/drizzle-scope-reconstruction.md`](../../../../docs/architecture/orm-governance/drizzle-scope-reconstruction.md),
that means:

- cache tables (`ue_cache.*` and similar non-authoritative projections)
- governance runtime tables
- continuity observability tables
- attestation/evidence support tables
- operational read-model projections

## What does NOT belong here

- Canonical business entities (Django-owned).
- Anything that already exists in `../migrations/` (the frozen lineage).
- Schema additions that have not been recorded in
  [`docs/architecture/orm-governance/canonical-schema-topology.md`](../../../../docs/architecture/orm-governance/canonical-schema-topology.md).

## How migrations are created

```
pnpm --filter @nzila/union-eyes db:generate   # drizzle-kit generate (scoped)
pnpm --filter @nzila/union-eyes db:bootstrap  # extensions + scoped migrate + restore pathway
```

`db:bootstrap` is the only legitimate entrypoint to materialize a Union
Eyes database from scratch. It refuses to replay the frozen lineage. See
[`docs/architecture/orm-governance/migration-execution-governance.md`](../../../../docs/architecture/orm-governance/migration-execution-governance.md).


## Current forward registrations

- `0077_member_history_integrity_rls_closure` preserves existing FORCE tenant RLS and separate ownership, and revokes destructive member-history privileges. It does not add a per-member database read policy.
- `0078_case_procedure_sources_rls_closure` verifies the existing primary/formal case, deadline and convergence boundaries without widening policy authority.

These are registration records, not evidence that either addition ran in staging or production.
