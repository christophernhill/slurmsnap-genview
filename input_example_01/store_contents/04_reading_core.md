<!-- hand-written part of docs/STORE_CONTENTS.md; the assembled file is generated -->
## 4. How to read `core`

**Names.** A table is `<source>_<entity>`: `squeue_job`, `scontrol_node`, `sacctmgr_qos`. A child
table is `<parent>_<child>`: `squeue_job_tres`, `scontrol_node_partition`. Column names are
snake_case, and the same thing has the same name in every table (section 5). Two short names
appear in every child table: `kind`, which says which source field a row came from, and `ord`,
the row's 0-based position in the printed list.

**Provenance columns.** Every row starts with `file_id` (the file, see `meta.source_file`),
`captured_at` (that file's capture time, UTC), `cluster` (that file's cluster), and a position
column that places the row in the file's body: `record_no` for a records source (squeue, sprio,
sshare, sacct), `object_no` for a text source (the `scontrol show` commands), `item_no` for a JSON
source (scontrol job, sacctmgr). The position traces a row back to `raw`. A child row repeats its
parent's position column and key columns, then `kind` where it has one, then `ord`.

**Suffixes say the unit.** A column's suffix fixes its type and meaning:

<!-- generated: suffixes -->

Times are `TIMESTAMP` values that hold UTC with no zone attached. Read them as UTC; do not let a
client convert them as local time. Durations are seconds. Memory and disk are bytes, 1024-based:
Slurm's `4G` is 4294967296. Counts are `BIGINT`, fractions `DOUBLE`. `_id` columns are usually
numbers, but a few ids are strings Slurm prints, such as a container id.

**Units in the catalog.** `meta.column_catalog.unit` names each numeric column's unit. These are
in use:

<!-- generated: units -->

**NULL has one of these meanings, and never another.** The catalog's `null_means` says which
apply to a column:

<!-- generated: null_phrases -->

NULL is never zero and never "unlimited". A value Slurm printed as `UNLIMITED` or `INFINITE` is
NULL with its paired `<column>_unlimited` set to true. A value Slurm did not set is NULL with the
paired column false. The paired column is itself NULL only when the field was not in the file.
No column holds a magic number such as 4294967294 to mean "no value"; such placeholders became
NULL.

**Paired columns.** `<column>_unlimited` belongs to `<column>`, as above. `<column>_printed`
holds the value exactly as Slurm printed it, next to the parsed form, wherever parsing loses
something: states, reasons, hostlists, TRES lists, time limits with words in them. When a parsed
column puzzles you, read its `_printed` partner.

**Lists.** A small enumeration that nothing joins on is a `VARCHAR[]`: `state_flags`, `flags`,
`preempt_mode`. Use DuckDB's list functions, such as `list_contains(state_flags, 'DRAIN')` or
`unnest(flags)`. Anything that a query joins or filters on is a child table instead: TRES items,
nodes of a hostlist, partitions of a list, features, access lists, QOS lists, dependencies,
limits. An empty JSON list is stored as `[]`, not NULL.

**Child-table shapes.** Five child layouts recur. Each child starts with its parent's provenance
and key columns, then:

- *TRES table* (`<parent>_tres`, `_gres`, `_tres_limit`): `kind`, `ord`, `tres_type` (`cpu`,
  `mem`, `node`, `billing`, `gres`, `license`, …), `tres_name` (`gpu`, `gpu:a100`; NULL when
  the type has no name), `tres_id` (JSON sources only), `value` (a `DOUBLE`), `unit`, `printed`.
  Memory is converted to bytes; everything else is a count unless `unit` says otherwise. The
  `_tres_limit` form (sacctmgr) has `limit_name` and `json_path` instead of `kind`.
- *node list* (`<parent>_node`): `kind` where the parent has several hostlists, `ord`,
  `node_name`. A hostlist such as `node[1634,2433-2434]` is expanded one node per row, zero
  padding kept.
- *name list* (`_access`, `_feature`, `_qos`, `_preempt`): `kind`, `ord`, the name column, and
  `negated` (true for a `-name` entry in a reservation's access list). A list printed as `ALL`
  gives no rows and sets the parent's `is_<kind>_all` to true.
- *partition list* (`<parent>_partition`): `ord`, `partition`. The parent's `partition` column
  is NULL when the row listed several partitions; the child has them all.
- *dependency list* (`<parent>_dependency`): `ord`, `dep_type`, the target job, `dep_state`,
  `printed`.

<!-- generated: shapes -->
