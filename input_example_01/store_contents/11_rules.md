<!-- hand-written part of docs/STORE_CONTENTS.md; the assembled file is generated -->
## 11. What a tool that reads the store must and must not do

**Do**

- Depend on `core` and `meta` only: the table, column and view names, their types, and the
  catalogs. Read the catalogs for units and NULL meanings instead of hard-coding them.
- Check the major schema version when you open a store, and refuse a different one.
- Open the store read-only.
- Filter on `cluster` and on `captured_at` or `file_id`. Start from the `latest_` views unless
  you want history within the bundle.
- Join sources on the shared columns of section 5, and add `cluster` to every cross-source join.
- Read NULL as the catalog's `null_means` says. Check the `_unlimited` partner before you
  compare a limit.
- Treat `TIMESTAMP` values as UTC.

**Do not**

- Do not parse `raw`, a `_printed` column or a `command` to get a value that a typed column
  already holds. If a value you need is only in `raw`, that is a gap to report, not a reason to
  write a parser.
- Do not merge the sources into one job table or one node table. They were captured at different
  moments and at different grains; keep them apart and join them.
- Do not read NULL as zero, as "unlimited" or as "unknown"; it is whichever the catalog says.
- Do not compare `job_id` across squeue and scontrol-job for array tasks; use `job_ref`, or
  `array_job_id` to the collapsed record.
- Do not convert a `TIMESTAMP` as local time, and do not add a zone to it.
- Do not write to the store. The ingest tool owns it.
- Do not ship the example store, or any store built from a real cluster, outside the project:
  it holds real user names, paths and command lines.
