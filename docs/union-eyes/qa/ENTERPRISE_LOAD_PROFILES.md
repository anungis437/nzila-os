# Enterprise load profiles (SEC-08)

Status: **profiles and SLO thresholds defined; no measured load stage exists.** Owned runs on 2026-12-03 authenticated every principal
and then stopped in the per-actor preflight, before any measured stage (section 5). The thresholds are proposals awaiting approval. They
were written down before any run, and nothing here relaxes them.

Definitions: [`apps/union-eyes/scripts/bootstrap-v2/enterprise-load-profiles.ts`](../../../apps/union-eyes/scripts/bootstrap-v2/enterprise-load-profiles.ts),
next to the existing harness ([`authenticated-casework-load.ts`](../../../apps/union-eyes/scripts/bootstrap-v2/authenticated-casework-load.ts),
one case-read operation at concurrency 1 and 5). The profiles reuse that harness's owned-origin guard and percentile.

Dataset: the synthetic `national` profile ([SYNTHETIC_NATIONAL_PROVISIONING.md](SYNTHETIC_NATIONAL_PROVISIONING.md)): 22 branches,
12,500 members, 5,000 cases, 5 bargaining groups, 3 governance terms, EN/FR, plus an unrelated tenant.

## 1. Profiles

| Profile | Concurrent users | Ramp | Steady state | Think time | Max error rate | Min scheduled throughput | Boundary violations | Where it may run |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `enterprise-100` | 100 | 60 s | 600 s | 1–5 s | 0.1% | 95% | 0 | owned workstation (loopback) |
| `enterprise-500` | 500 | 180 s | 900 s | 1–5 s | 0.5% | 95% | 0 | sized disposable environment only |
| `enterprise-1000` | 1,000 | 300 s | 900 s | 1–5 s | 1.0% | 90% | 0 | sized disposable environment only |

## 2. Workload mix and latency objectives

Weights are percent of requests and sum to exactly 100.

| Group | Operation | Route | Persona | Kind | Weight | p95 | p99 |
|---|---|---|---|---|---:|---:|---:|
| Member read | Own case | `GET /api/cases/[caseId]` | member | read | 18 | 500 ms | 1,500 ms |
| Member read | Dashboard stats | `GET /api/dashboard/stats` | member | read | 12 | 600 ms | 1,500 ms |
| Member intake | New case intake | `POST /api/cases/intake` | member | write | 3 | 1,200 ms | 3,000 ms |
| Steward case list | Case list | `GET /api/cases` | steward | read | 18 | 800 ms | 2,000 ms |
| Steward case detail | Case detail | `GET /api/cases/[caseId]` | steward | read | 14 | 500 ms | 1,500 ms |
| Steward case detail | Upcoming deadlines | `GET /api/deadlines/upcoming` | steward | read | 6 | 700 ms | 2,000 ms |
| Steward case update | Case note | `POST /api/cases/[caseId]/notes` | steward | write | 6 | 1,000 ms | 2,500 ms |
| Steward case update | Case update | `PATCH /api/cases/[caseId]` | steward | write | 4 | 1,000 ms | 2,500 ms |
| Admin | Branch member roster | `GET /api/members` | branch admin | read | 6 | 900 ms | 2,500 ms |
| Admin | Admin overview | `GET /api/admin/stats/overview` | national staff | read | 2 | 1,200 ms | 3,000 ms |
| Admin | Branch roll-up | `GET /api/organizations/[id]/children` | national staff | read | 3 | 1,200 ms | 3,000 ms |
| Search | Universal search | `GET /api/search/universal` | steward | read | 8 | 1,000 ms | 2,500 ms |

## 3. Pass criteria

A stage passes only if all of the following hold (`assessEnterpriseStage`):

- every operation has samples, and each meets its p95 and its p99;
- the overall error rate is at or below the profile's limit;
- the scheduled-throughput ratio is at or above the profile's minimum;
- there are **zero** boundary violations. A response that names another tenant's, branch's or member's resource fails the stage at any rate.

An empty run is a failure, never a pass.

## 4. Targets

- Every profile runs only against an owned loopback HTTP origin (`assertProfileTarget`), backed by a database provisioned into a disposable
  `ue_native_*` clone by [`scripts/provisioning/synthetic-national.ts`](../../../apps/union-eyes/scripts/provisioning/synthetic-national.ts).
- Admission is decided by observed capacity, not by a declared environment label. Before the stage, after the preflight and every 5 s
  during it, the runner measures the host, the owned Next process and the database
  ([`enterprise-load-observations.ts`](../../../apps/union-eyes/scripts/bootstrap-v2/enterprise-load-observations.ts)). It refuses when:
  - available host memory is below 1 GiB (`LESS_THAN_ONE_GIB_HOST_RESERVE`);
  - the database has fewer than 5 spare connections (`DATABASE_CONNECTION_RESERVE_EXHAUSTED`);
  - the observation is stale or incomplete.

  A failed observation during the stage terminates it as a failure. On macOS, available memory is free plus inactive plus speculative
  pages from `vm_stat`; elsewhere it is `os.freemem()`. The reserve is the same for all three profiles. It does not scale with
  concurrency, so a host that admits `enterprise-100` also admits `enterprise-500` and `enterprise-1000`.
- Load is never pointed at staging, production or any shared environment.

## 5. Results

**No measured stage exists for any profile. No latency, error-rate or throughput number has been produced.** Every attempt below stopped in
the per-actor preflight, before the ramp.

Environment (2026-12-03): an owned Apple-silicon workstation with 8 CPUs and 16 GiB.

- **Server:** a production Next.js build served on `127.0.0.1`, built from a clean checkout of the candidate commit.
- **Database and cache:** PostgreSQL 16 and Redis in owned loopback containers.
- **Data:** each profile ran on its own fresh `ue_native_*` clone, provisioned by `synthetic-national.ts` with the `national` profile:
  - 25 organizations;
  - 12,750 members;
  - 5,100 cases;
  - plus the 5,100 primary claims written by `prepare`.
- **Load-harness differences from the candidate:** two changes were uncommitted, and only load-harness files differed from the commit:
  - the roster check binds members through their provisioning metadata;
  - the workload tenant's organizations receive the `grievance_case_suite` module entitlement as fixture data.

  The unrelated tenant stays unentitled, and an existing revoked entitlement is never reactivated.
- **Known follow-up:** the schema source plan pins these harness files, so the canonical runtime refuses a tree that contains these changes
  (`UE_V2_SOURCE_COMMITMENT_DRIFT`). The plan commitments must be regenerated before they are committed.

| Profile | Capacity admission (available memory) | Principals authenticated (password + TOTP + organization) | Outcome |
|---|---|---|---|
| `enterprise-100` | admitted (2.65 GiB) | 100 workload + 88 governance; 0 refused | preflight stopped at `steward.deadlines.read` (HTTP 403); 33 member intakes accepted before it |
| `enterprise-500` | admitted (2.64 GiB) | 500 + 88; one 429 on organization selection, retried | same stop; 165 member intakes accepted before it |
| `enterprise-1000` | admitted (2.95 GiB) | 1,000 + 88; three 429s on organization selection, retried | same stop; 330 member intakes accepted before it |

- In every run, authority preparation completed before the preflight stopped:
  - issuance rules adopted;
  - one supervisory mandate per branch issued and accepted;
  - case assignments made through the lifecycle.
- Every foreign-tenant read reached during the preflight was denied.
- `GET /api/deadlines/upcoming` answers 403 to the steward principal. The route serves `claim_deadlines`, which the generic CRUD
  governance classes as own-rows-read, but the table has no owner column, so the read is refused.
- A diagnostic replay of each persona's preflight on the same server showed the steward's other five operations and every member,
  branch-administrator and national-staff operation answering 2xx with the boundary checks passing. The national branch roll-up
  returned an empty list.
- Until the deadline read is resolved, or the mix is changed by an approved decision, no profile can reach a measured stage.

An earlier attempt the same day refused all three profiles at admission (`LESS_THAN_ONE_GIB_HOST_RESERVE`). At that time macOS
memory was observed as fully free pages only, 0.08–0.37 GiB, while the system reported about 35% of memory available. The darwin
observation above replaced that.

Recovery drill (same owned PostgreSQL 16 server, on the `enterprise-100` clone after its run):

- **Backup:** `pg_dump -Fc` took 0.63 s and produced 8.9 MiB.
- **Restore:** into a new database on the same server, 2.24 s wall clock (create database plus `pg_restore`). On the earlier,
  more heavily loaded run: 3.6 s backup, 11.3 s restore, 8.5 MiB.
- **Verification:**
  - all 827 tables matched row for row, including 30 organizations, 12,809 organization members, 5,137 claims, 5,100 grievances,
    1,092 audit log rows and 566 authentication audit rows;
  - the bootstrap receipt matched.
- **RPO:** a row committed 0.007 s after the dump snapshot began was absent from the restore. A logical backup recovers exactly the
  state at its snapshot.
- **Scope:** these are local engineering measurements. They are not a recovery objective for any deployed environment.

Provisioning the `national` dataset into a fresh clone took 28–105 s on this workstation, depending on concurrent host load. An earlier
measurement on 2026-11-29 took 3.3 s. A non-loopback template is refused before any connection.

## 6. What is still needed

1. **Resolve the upcoming-deadlines read for a steward** (product or authority decision). The alternative is an approved change to the
   workload mix. Thresholds and weights must not be changed to get a run through.
2. **Regenerate the source-plan commitments** for the changed load-harness files, then commit them with the harness changes.
3. **Execution** once the preflight passes: `enterprise-100` on an owned workstation, then `enterprise-500` and `enterprise-1000` where
   observed capacity admits them. All three profiles authenticate from a single loopback address, so the per-address API and
   organization-switch limits apply to the whole population. A run from one address is a statement about one address.
4. **Approval of the thresholds above.**
