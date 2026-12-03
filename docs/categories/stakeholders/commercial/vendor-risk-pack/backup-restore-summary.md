# Backup and Restore Summary

Current state:

- Backups are configured (managed PostgreSQL point-in-time recovery; configuration observed 2026-05-20).
- No restore of a current backup has been measured end to end with data reconciliation. RTO and RPO are not measured.
- There is no contractual RTO or RPO.

Details and drill history:

- [Restore readiness summary](../../public/restore-readiness-summary.md)
- apps/union-eyes/maturity.json (`maturity_gaps.backup_restore`)
