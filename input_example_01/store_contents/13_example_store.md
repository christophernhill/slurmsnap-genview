<!-- hand-written part of docs/STORE_CONTENTS.md; the assembled file is generated -->
## 13. The example store

The store that travels with this document was built from one real bundle, captured on a
production cluster. It holds **real user names, uids, home paths, job names, comments and command
lines.** It is for development inside the project. Do not publish it, do not put it in version
control, and do not send its contents to an external service. A table of counts, as below, is
fine; a row of `squeue_job` is not.

What it holds, as the ingest tool's `describe` command reported it:

<!-- generated: example_store -->

The bundle's eleven files were captured within twenty seconds of each other, one per source, and
every one loaded with no issue. So every `latest_` view equals its table, and the dedup views
equal `sacct_job` and `sacct_step`. A store built from a directory that collected files over time
would differ: several files per source, and the views would matter.

How it was made, for the record:

```bash
uv run slurmsnap-ingest ingest --store example.duckdb <bundle>.tgz
uv run slurmsnap-ingest describe --store example.duckdb --json
```
