<!-- hand-written part of docs/STORE_CONTENTS.md; the assembled file is generated -->
## 8. `meta`: provenance, trust and the catalogs

`meta` says where every row came from and how far to trust it. Appendix C lists its tables and
columns with their meanings; this section says how to use them.

**The bundle and its files.** `meta.bundle` has the one bundle of the store: its name, where it
was read from, and the first and last `captured_at` of its files. `meta.bundle_file` links it to
its files. `meta.source_file` has one row per file: `source`, `captured_at`, `cluster`, the Slurm
version, the `command` that produced the body (text, never run), `format`, `exit_status`, the
`# warning:` line if any, `item_count` (records, objects or items the body held) and
`ingest_status`. `meta.header_line` keeps every header line of every file exactly, including the
source-specific ones: sacct's `# window:`, sprio's `# names:` and `# blanked:`.

**Trust.** Read `ingest_status`, `exit_status` and `warning` before you trust a file. `ok` means
the whole file loaded. `partial` means it loaded with at least one error-severity issue: a record
that could not be split, a row with no key. `failed` means the transaction was rolled back and
the file has no `core` rows. `unsupported` means the body format was unknown. `meta.parse_issue`
has one row for every oddity the ingest met, with a `code`, a `severity`, the file and position,
what was seen (`detail`) and what the tool did (`action`). Section 10 lists the codes. A store
with no issue is the normal case for a healthy capture.

**The cluster.** `meta.source_file.cluster` is the file's `# cluster:` line, or, when that line
was empty, the name the ingest found in the body or the JSON. Every `core` row copies it. Rows of
a file with no cluster at all have NULL there and form their own group in the views.

**The catalogs.** `meta.table_catalog` has one row per `core` table and view: `grain`,
`key_columns`, `parent_table` (a child's parent, or a view's base table), `shape`, `source`,
`is_view`. `meta.column_catalog` has one row per `core` column: `data_type`, `is_nullable`,
`source_kind` and `source_field` (the Slurm field the column was read from, exactly as Slurm
names it), `unit`, `null_means`, `paired_with`, `enum_values` (the fixed set of values for `kind`
and the like), `is_optional` (Slurm prints the field only when it applies) and `description`. A
tool can read the catalogs instead of hard-coding the schema, and should: a new minor version adds
columns the tool has not seen. For the `meta` and `raw` tables themselves, the same facts are
DuckDB comments: `duckdb_tables().comment` and `duckdb_columns().comment`.

**Runs.** `meta.ingest_run` records every run that wrote the store: when, which tool version, the
arguments, and the outcome. A `rebuild` run drops and rewrites `core` from `raw` and `meta`; the
`meta.parse_issue` rows that the parsers raised then belong to that run.
