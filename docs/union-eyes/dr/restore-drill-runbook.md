# Union Eyes recovery verification

`pnpm db:restore-drill` checks source prerequisites. It does not restore a backup or measure service recovery. Its old `--execute` mode is refused because that path replayed migration SQL and incorrectly reported the duration as RTO.

An optional migration rehearsal creates a new local disposable database and removes only the database it created:

```sh
UE_DISPOSABLE_DATABASE=1 pnpm db:restore-drill --rehearse-migrations
```

This produces `MIGRATION_REHEARSAL` evidence. It does not verify backup usability, recover application data, measure RTO/RPO, or close recovery maturity. Existing migration history is not the canonical installation path.

For actual backup recovery, use the existing qualified snapshot restore interface (`tooling/scripts/restore-union-eyes-snapshot.mjs`) only on an authorized disposable target. Preserve the serving database. Reconcile the restored schema, current security contract, and exact expected data before admitting runtime access. `apps/union-eyes/scripts/dr/restore-verify.ts` compares a nonempty manifest with the exact declared schema table set; an incomplete manifest cannot attest full recovery.

OPS-04 remains open until an actual current backup archive is restored, application and canonical auth data reconcile, and recovery timestamps come from the executed operation. The current checksum/TEMPLATE native test and timestamp arithmetic do not provide that proof. OPS-06 reuses the existing preimage/forward-upgrade/transactional rollback engine with exact candidate and versioned-data evidence; container revision rollback alone is insufficient.

Keep restore artifacts and receipts private and bind them to their source candidate and archive content digest. The restore-process receipt binds the SHA-256 and size of the private archive copy actually used; signed locators are redacted. That receipt does not attest restored application usability or recovery time. Shared-snapshot manifest consistency and actual canonical application/auth data restoration remain unverified.

For an archive restore, pass the trusted artifact SHA-256 and byte size as `UE_DB_RESTORE_EXPECTED_SHA256` and `UE_DB_RESTORE_EXPECTED_BYTES`; mismatched bytes are refused before pre-clean. The owned local qualification mode (`UE_DB_RESTORE_PRESERVE_AUTHORITY=1`) additionally requires an empty owned target and verifies its exact native-clone owner, four restricted credentials and catalog memberships before preserving archive ownership/ACLs. Its private target proof is bound to the process-staged archive bytes. It cannot enable this mode against a remote database. The default managed flow still strips ownership/ACLs for subsequent source-owned reconciliation.

For a shared backup snapshot, keep the PostgreSQL exporting transaction open, pass its server-issued id to capture with `--snapshot-id`, and pass that same id to `pg_dump --snapshot`. Capture/verify run in repeatable-read read-only transactions with UTC rendering. A standalone capture without a shared exported id does not claim to be the backup's snapshot.
