<!-- hand-written part of docs/STORE_CONTENTS.md; the assembled file is generated -->
## 2. Opening the store

Open the store **read-only**. Three ways work:

- the DuckDB command-line client: `duckdb -readonly example.duckdb`;
- any DuckDB binding, for example Python: `duckdb.connect("example.duckdb", read_only=True)`;
- the Python package `slurmsnap-common`, when it was shipped with the store:
  `from slurmsnap_common.store import open_store; con = open_store("example.duckdb")`. It opens
  read-only, waits a short time if an ingest holds the write lock, and refuses a store whose
  major version differs from the one it knows.

Why read-only: the tool that writes a store holds its write lock while it works, and a second
writer would corrupt the file. A reader needs no lock.

**Check the version first.** `meta.schema_version` has one row per migration applied to the
store; the greatest (`major`, `minor`) pair is the store's version. The major number is the
contract: a table or column is never renamed, removed or retyped within one major version. A
greater minor number only adds tables, columns or views. So a tool written for `1.x` reads any
`1.y` store, and must refuse a `2.x` store.

<!-- generated: store_contract -->

**Where the meanings are.** `meta.table_catalog` and `meta.column_catalog` describe every `core`
table, view and column: grain, key, source field, unit, what NULL means, the paired column. The
`meta` and `raw` tables carry their meanings as DuckDB comments:
`SELECT column_name, comment FROM duckdb_columns() WHERE schema_name = 'meta' AND table_name = 'source_file'`.
Section 8 says more; Appendices A and C list it all.
