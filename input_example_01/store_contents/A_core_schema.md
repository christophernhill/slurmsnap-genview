<!-- hand-written part of docs/STORE_CONTENTS.md; the assembled file is generated -->
## Appendix A. The `core` tables and views

Every `core` table, with its columns. The same facts are in `meta.table_catalog` and
`meta.column_catalog` at run time. "Source" is the Slurm field the column was read from, exactly
as Slurm names it; `provenance`, `position` and `derived` columns have no source field. A
"raw-only" field is one the store keeps in `raw` on purpose, because a column already carries the
same fact.

<!-- generated: core_schema -->
