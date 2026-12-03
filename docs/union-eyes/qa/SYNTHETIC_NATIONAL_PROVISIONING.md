# Synthetic national provisioning

Status: **code, unit tests and a native PostgreSQL test only. No load profile is defined or run by this change.**

This page covers OPS-01 (institution-neutral provisioning) and the synthetic dataset that SEC-08 (scale) will run against. It does not
change any gate. `UE_SAAS_OPERATIONAL_READINESS` still reads `NO_GO` (see
[`../reality-remediation/25_UE_SAAS_OPERATIONAL_READINESS_RERUN.md`](../reality-remediation/25_UE_SAAS_OPERATIONAL_READINESS_RERUN.md)).

## 1. What it provisions

[`apps/union-eyes/scripts/provisioning/synthetic-dataset.ts`](../../../apps/union-eyes/scripts/provisioning/synthetic-dataset.ts) builds a
deterministic dataset from a seed and a profile. Nothing in it names or describes a real institution.

| Population | `national` profile | `ci` profile | Where it is written |
|---|---:|---:|---|
| National component | 1 | 1 | `organizations` (type `region`, child of the affiliated parent) |
| Affiliated parent | 1 | 1 | `organizations` (type `union`, root) |
| Branches | 22 | 22 | `organizations` (type `local`, children of the national component) |
| Unrelated tenant | 1 | 1 | `organizations` (type `union`, root, shares nothing) |
| Members (national) | 12,500 | 440 | `organization_members`, held by the branches |
| Cases (national) | 5,000 | 176 | `grievances`, held by the branches |
| Bargaining groups (national) | 5 | 5 | `bargaining_units` (+ one synthetic `employers` row each), held by the national component |
| Governance terms (national) | 3 | 3 | `committees` (type `executive`), held by the national component; offices in `custom_fields.offices` |
| Unrelated tenant members / cases / groups / terms | 250 / 100 / 1 / 1 | 20 / 8 / 1 / 1 | the same tables, in the unrelated tenant |
| Languages | EN/FR | EN/FR | `metadata.preferredLanguage` on members; title and description language on cases |

- **Exact allocation.** Members and cases are split over branches, and members over bargaining groups, by the largest-remainder method;
  the parts always sum to the targets, and every branch has at least one member.
- **Branch codes.** Each branch has a distinct five-character code with leading zeros (for example `00417`). It is stored as text in
  `organizations.charter_number` and in `settings.externalBranchCode`, and ends the branch slug. A branch whose stored code no longer
  matches the plan (for example `417`) is refused as drift.
- **Synthetic identities.** User ids start with `synthetic:`; every e-mail is on `synthetic.example` (RFC 2606 reserved). Members are
  roster rows; none of them is a login user.
- **External member ids.** Each member also carries a synthetic external-registry id with leading zeros. The writer does not persist it
  yet: the `organization_members` external-identifier columns belong to another change and are not on `main`.
- **Offices.** Each term defines its offices (president, vice-presidents, secretary-treasurer, recording secretary, trustees) as vacant.
  Appointing or electing a holder is a governance act, and provisioning never does it.

## 2. How it is written

[`provision-synthetic-institution.ts`](../../../apps/union-eyes/scripts/provisioning/provision-synthetic-institution.ts) writes the plan in
two phases, through injected contexts:

1. **Platform phase, as `union_eyes_system`.** Each tenant's organizations are created in one transaction, with `parent_id`,
   `hierarchy_path` and `hierarchy_level`. Each is marked in the origin ledger (`pilot_fixture_rows`, `fixture_source`
   `provisioning/synthetic-institution/v1`) and audited. The system role cannot write any tenant row.
2. **Tenant phase, as `union_eyes_runtime`.** Each organization's employers, bargaining groups, terms, members and cases are written in
   one transaction, inside the operator's verified business session in that organization and under row-level security. Every member and
   case is recorded in the ledger, and the seed is audited.

It is **idempotent**: every id comes from the seed, inserts skip existing ids, and a re-run inserts nothing. It **fails closed**, writing
nothing and auditing the refusal, when:

- an organization at a planned slug was not created by this provisioning;
- a provisioned organization's parent, type, level or code has drifted from the plan;
- a planned row is not visible in its organization after the insert, for example because its case number is held by another tenant.

It does not depend on the pilot fixture bootstrap. It reuses only the ledger table that bootstrap introduced.

Bulk organization import (`/api/admin/organizations/bulk-import`) is **not** implemented by this change and still answers 501.

## 3. Disposable databases only

[`scripts/provisioning/synthetic-national.ts`](../../../apps/union-eyes/scripts/provisioning/synthetic-national.ts):

```text
pnpm exec tsx scripts/provisioning/synthetic-national.ts plan  --seed <seed> --profile national
pnpm exec tsx scripts/provisioning/synthetic-national.ts apply --seed <seed> --profile national --template-url <loopback template> [--keep]
```

`apply` never writes to the database it is given:

- it refuses a template that is not loopback PostgreSQL, or a production or staging runtime mode
  ([`national-runner-guard.ts`](../../../apps/union-eyes/scripts/provisioning/national-runner-guard.ts));
- it creates a fresh owned clone (`ue_native_*`) of the template, with restricted logins of its own;
- it checks that clone with [`disposable-target.ts`](../../../apps/union-eyes/scripts/provisioning/disposable-target.ts) before any write;
- it drops the clone afterwards unless `--keep` is given.

There is no override.

## 4. Native proof

[`db/__tests__/synthetic-institution-provisioning.postgres.test.ts`](../../../apps/union-eyes/db/__tests__/synthetic-institution-provisioning.postgres.test.ts)
runs the `ci` profile in the `ue-native-postgres` workflow. It proves:

- the canonical hierarchy and the exact counts;
- leading-zero codes stored as text;
- the system role is denied every tenant write;
- tenant isolation under row-level security, for reads and for writes;
- an idempotent re-run;
- the three refusals in §2.

## 5. Residuals

- **Persisting external member ids** depends on the `organization_members` external-identifier columns reaching `main`.
- **Office holders and term lifecycle** belong to governance and the authority lifecycle. There is no canonical, granted term/office table:
  `role_tenure_history` is not reachable and has no grants, and the runtime role can only read `committee_memberships`.
- **SEC-08 load profiles** are defined in [ENTERPRISE_LOAD_PROFILES.md](ENTERPRISE_LOAD_PROFILES.md); none has been run.
