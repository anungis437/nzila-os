# Enterprise load profiles (SEC-08)

Status: **profiles and SLO thresholds defined; no HTTP load run has been executed.** The thresholds are proposals awaiting approval. They
were written down before any run, and nothing in this change relaxes them.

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
- `enterprise-500` and `enterprise-1000` are refused unless the caller declares a sized disposable environment.
- Load is never pointed at staging, production or any shared environment.

## 5. Results

**No HTTP load run has been executed. No latency or error-rate number exists for any profile.**

The 100-user profile was **not** run. Two things it needs do not exist yet:

- a mix runner holding 100 or more authenticated canonical principals (synthetic members are roster rows, not login users, and each
  principal needs a password and MFA login, as the existing harness does for its six);
- an owned Next.js production build served on loopback.

Building both was more than this change could do within reason on the workstation. Reporting a database-only timing as a load result would
have been misleading. The 500 and 1,000 profiles need a sized disposable environment and were not attempted.

What was measured (2026-11-29, Apple-silicon workstation, PostgreSQL 16 in an owned local container): provisioning, not load.

- `synthetic-national.ts apply --profile national --seed qualification-2026` provisioned the full national dataset into a fresh
  `ue_native_*` clone in **3.3 s** (4.3 s wall clock including clone creation; peak memory 440 MB), as the real roles:
  - 25 organizations;
  - 12,750 members (12,500 national plus 250 unrelated);
  - 5,100 cases (5,000 plus 100).
- The clone was dropped afterwards.
- The same command with a non-loopback template was refused before any connection.

## 6. What is still needed

1. **A mix runner.** It executes this mix against the HTTP routes. It needs 100 or more authenticated canonical principals: synthetic
   members are roster rows, not login users. Each principal needs a password and MFA session, the way the existing harness logs in its six.
2. **An owned Next.js production server** on loopback, backed by a clone provisioned with the `national` profile.
3. **Execution:**
   - `enterprise-100` once on an owned workstation;
   - `enterprise-500` and `enterprise-1000` on a sized disposable environment.
4. **Approval of the thresholds above.**
