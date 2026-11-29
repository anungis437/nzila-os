# Union Eyes — Restore Readiness Summary

> **Classification:** Public (buyer-safe)  
> **Last Updated:** 2026-11-29  
> **Maintained by:** Platform Engineering / SRE

---

## Overview

This document summarises what has and has not been shown about Union Eyes backup
and restore, for procurement reviewers, IT governance committees and business
continuity assessors. It replaces an earlier version (2026-04-27) that was built
on the 2026-04-24 drill report and described restore readiness more favourably
than the evidence supports.

**Short version:** backups are configured. No restore of a current backup has yet
been measured end to end with the restored data checked against the source.
Recovery time (RTO) and recovery point (RPO) have not been measured. There is no
contractual RTO or RPO.

---

## Recovery Objectives (targets only)

| Objective | Internal target | Status |
|-----------|-----------------|--------|
| **RTO** (Recovery Time Objective) | 4 hours | Target only. Not measured. Not contractual. |
| **RPO** (Recovery Point Objective) | Pending confirmation (documents state 1 hour and 24 hours) | Target only. Not measured. Not contractual. |

---

## Backup Configuration

| System | Configured method | Verification status |
|--------|-------------------|---------------------|
| Primary database (PostgreSQL) | Managed point-in-time recovery, geo-redundant backup | Configuration observed 2026-05-20 (backup retention 30 days). Restored data not yet verified. |
| Document and evidence storage | Geo-redundant object storage | Configuration as designed; no restore of stored documents has been tested. |
| Application configuration | Infrastructure-as-Code (Git) | Version-controlled. |

---

## Drills to Date

| Drill | Date | What it showed | What it did not show |
|-------|------|----------------|----------------------|
| Evidence audit (procedure and configuration review) | 2026-04-24 | Recorded result: **fail**. | No restore was executed; RTO not measured. |
| Local script run in "execute" mode | 2026-05-01 | Database migrations applied to an empty local database. | Not a staging or production restore. The 41 s duration is not an RTO. |
| Managed point-in-time restore | 2026-05-20 | A restored database server could be provisioned from backup. | The restored data was not connected to, counted or reconciled. RPO not measured. |

---

## Open Items

| Action | Status |
|--------|--------|
| Restore a current backup to a disposable target and reconcile row counts and checksums against the source | Not done. Requires founder authorization. |
| Measure RTO and RPO from that drill | Not done. |
| Publish the measured result here | Not done. |
| Test restore of stored documents | Not done. |

We will not state an RTO or RPO we have not measured. This page will be updated
only from a completed drill with data reconciliation.

---

## Questions for Procurement / IT Review

On request, and under NDA for enterprise reviews, we can share the internal
drill records listed above, the runbook set (`docs/union-eyes/dr/`) and the
current maturity record (`apps/union-eyes/maturity.json`).
