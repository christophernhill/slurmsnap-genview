<!-- hand-written part of docs/STORE_CONTENTS.md; the assembled file is generated -->
## 9. `raw`: what it holds and when to touch it

`raw` holds every value of every body as Slurm printed it. With `meta`, it can rebuild each file
byte for byte; that is what the `rebuild` command does. A tool reads `raw` for two reasons only:
to audit a typed value against the text it came from, and to reach a field that `core` does not
map yet. A tool never parses `raw` to get a value that a `core` column already holds.

**Records sources** (squeue, sprio, sshare, sacct): one table per source, `raw.squeue`,
`raw.sprio`, `raw.sshare`, `raw.sacct`. Each has `file_id`, `record_no`, and one `VARCHAR` column
per field of the command's header row, named exactly as Slurm names the field and so quoted in
SQL: `"JobArrayId"`, `"cpus-per-task"`, `"CPUsPerTask"`. DuckDB compares identifiers without
case, so sprio's format specifiers, which differ only by case, carry a suffix: `%A` is the column
`"%A_upper"` and `%a` is `"%a_lower"`. `meta.source_field` has each file's field names in their
printed order, with sprio's titles. In these tables NULL means the field was not in that file's
header row, and the empty string means Slurm printed nothing. A field that first appears in a
later file adds a column; nothing is ever renamed or dropped.

**Text sources** (scontrol node, partition, reservation, config): `raw.text_line` has every
body line exactly (`file_id`, `line_no`, `line`), and `raw.text_kv` the parsed `Key=Value` pairs
(`object_no`, `object_kind`, `object_name`, `key`, `value`, and for config the `section`).

**JSON sources** (scontrol job, sacctmgr assoc and qos): `raw.json_doc` has the document without
its collection, as `JSON`; `raw.json_item` has every item of the collection, whole, with its
`item_no`. DuckDB's JSON functions read them: `item->>'$.job_id'`.

**`raw.unsplittable_record`** holds the stretches of a records body that could not be split into
whole records, as text, with the record numbers they would have taken. A healthy file has none.
