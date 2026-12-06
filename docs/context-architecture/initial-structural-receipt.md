# Candidate structural receipt — 2026-12-06

Scope: isolated local reproduction of two exact Git blobs from the convergence branch, not a full NzilaOS checkout.

- Candidate at test selection: 53d87fef082b33061af2caecd89045cadd6d4554.
- Inventory implementation blob: cdb4d490b0d54d9fb249ed7e5abf913107141ddc.
- Test blob: 9642b248c5ccf41dc27ca4c5d0af5fc478537ba2.
- Node v22.16.0.
- git hash-object verified both copies match committed blobs.
- node --test context-inventory.test.mjs: 5 passed, 0 failed.
- Separate synthetic Git fixture b5316bea62c076b699f540833948b152ea28f95e: 5 tracked files, 1 declared edge, 1 unresolved dependency; unmatched product reported; repeat output byte-identical.
- Dirty route file did not change pinned-commit report.
- Malformed committed route JSON rejected (nonzero exit).

No real repository census, full existing CI, host discovery test, independent semantic walk, production test or authorization change was executed. This is partial structural evidence for ICM-02 and ICM-07; every qualification row remains OPEN until its full evidence is supplied.
