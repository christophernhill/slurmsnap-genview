<!-- hand-written part of docs/STORE_CONTENTS.md; the assembled file is generated -->
## 7. The views and the usable-file rule

A view selects rows of exactly one `core` table. It adds no column and computes nothing. You can
always get the same rows from the table; the views save you the one sub-query every tool writes.

**Usable and newest.** A file is *usable* when its `meta.source_file` row has `ingest_status`
`ok` or `partial` and `exit_status` 0. A file whose Slurm command exited non-zero, or whose
transaction failed, is skipped. A file with a `# warning:` line is usable. The *newest* file is
the one with the greatest `captured_at`, then the greatest `file_id` when two carry the same
stamp.

**`core.latest_<table>`**, one per `core` table. It holds every row of each cluster's newest
usable file of that table's source. `latest_squeue_job` is the queue as of the last good squeue
snapshot; `latest_scontrol_node` the nodes as of the last good node snapshot. A child's view picks
the same file as its parent's view, so `latest_squeue_job` and `latest_squeue_job_tres` join
exactly on `file_id` and `job_ref`. Two `latest_` views of *different* sources can show files
captured minutes apart; their `file_id` and `captured_at` say which. In a store built from one
bundle, every `latest_` view equals its table.

**`core.sacct_job_dedup` and `core.sacct_step_dedup`.** sacct windows overlap, so a job appears
in several files. These views keep, for each (`cluster`, `job_ref`, `submit_at`) or (`cluster`,
`job_ref`, `step_name`, `submit_at`), the row from the newest usable file that holds it. A job
that has left the window stays in the view with its last row; `latest_sacct_job` would show
only the jobs in the one newest file. To reach a dedup row's children, join on its `file_id`:
`sacct_job_tres` and the others have no `_dedup` view of their own, and the row's `file_id`
picks the right file. One thing to know: a requeued job gets a new `Submit` time, so it appears
twice in the dedup view, once per submission (section 14).

<!-- generated: views -->
