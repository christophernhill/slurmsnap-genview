<!-- hand-written part of docs/STORE_CONTENTS.md; the assembled file is generated -->
## Appendix C. The `meta` and `raw` tables

Every fixed `meta` and `raw` table, with its columns and their meanings, read from the comments
the store carries (`duckdb_tables().comment`, `duckdb_columns().comment`). The `raw.<source>`
records tables are not fixed: each has `file_id`, `record_no`, and one `VARCHAR` column per field
of the command's header row (section 9).

<!-- generated: meta_raw_reference -->
