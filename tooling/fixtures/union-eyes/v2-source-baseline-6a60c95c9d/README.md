# Immutable Union Eyes V2 source input

`source-inputs.zip` contains five data entries from the previously published source archive for application `6a60c95c9de17e9343e0414bb51766afbc190054`, prepared by source `8b2583405b5265f78d5b627fafa79fe508f33b02`.

This is a schema and catalogue fixture. It contains no executable archive modules, database credentials, founder keys, decrypted migration metadata, live business rows or private host paths. The historical export report describes its original producer; it does not qualify the current candidate or staging environment.

The original full archive SHA-256 was `26a30568b36035f57d91e07e8b260e2c1e84f263886002cfd7ec67d8432376ad`. This five-entry subset has its own SHA-256: `66a3e5838541e3eb71a0fff796d6e34ff20c2faaf5c4fc026467463b53b6a422`. All retained entry bytes remain exact:

| Entry | SHA-256 |
|---|---|
| `assets/catalog-queries.json` | `e3f889c6a5a109e59dec8550a7d45df286781a1e47143a1638f1cb5b98b0fe06` |
| `assets/expected-catalog.json` | `eea17405f39d8e2ff7ff617b27bbfbd6a9b0ead2df64949a6dde45274a1c1bbb` |
| `assets/export-qualification.json` | `d4c4d1555689b060341cbf02fefe42c8c96a2def4aea92e2e1375ca347ffc1ae` |
| `assets/manifest.json` | `8dcd1dffa64e31cba2171fd16d7e4b28388efb837e927059b0131250ab66bc6a` |
| `assets/schema.sql` | `7984ac144efe58fe14cf5e114ab9853748d4005828ec0991b10e066928d98db2` |

The ZIP uses lexicographic entry order, a fixed 1980-01-01 timestamp, Unix regular-file mode 0644, empty extra/comment fields and DEFLATE level 9. The checked-in bytes are the CI input; the preparation helper verifies their exact digest and independently validates every retained file against the existing source manifest/provenance.

The current managed qualification still requires the separately encrypted, exact original baseline manifest, migration metadata and role source. It executes the actual source-authorized upgrade, rollback, preservation and default-pool checks. This fixture supplies no execution witness or release approval.
