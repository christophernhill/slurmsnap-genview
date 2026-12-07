<!-- hand-written part of docs/STORE_CONTENTS.md; the assembled file is generated -->
## 5. One entity, several sources

The same job appears in squeue, scontrol-job, sprio and sacct, each at its own grain. The same
node appears in scontrol-node and in the node lists of partitions, reservations and jobs. The
sources are never merged into one table. Instead, every table uses the same identity columns,
parsed the same way, so that you join them yourself. Always join on `cluster` as well, and on
`file_id` when both sides come from the same source.

**Jobs.** The key column is `job_ref`: the job's printed identity without a step. It is `N` for a
plain job, `N_k` for an array task, `N+M` for a heterogeneous component. It is the same string in
squeue, sacct and scontrol-job, so it joins them. `job_id` is the numeric id of the record Slurm
holds, and it is *not* unique in squeue: the pending tasks of an array that have not started yet
share their array's id. Four rules follow:

- squeue prints one row per job or array task, expanded (`N_k`); its key is `job_ref`.
- scontrol-job prints one record per job, and keeps the pending tasks of an array in **one**
  collapsed record whose `job_ref` is the array's id `N`, with the task expression in
  `array_task_range` (such as `0-29`) and `array_task_throttle` (the `%2` part). To find the record
  that describes a pending task, join the task's `array_job_id` to `scontrol_job.job_id`.
- sprio prints one row per eligible pending job **per partition**, keyed on (`job_id`,
  `partition`). It has no array task index, so join it on `job_id`.
- sacct prints one row per job, array task and step. Job rows are in `sacct_job` (key
  `job_ref`); step rows are in `sacct_step` (key `job_ref`, `step_name`). `step_name` is the text
  after the dot (`batch`, `extern`, `interactive`, `0`); `step_id` is set for numbered steps only.

`array_job_id` is NULL for a job outside an array, even though squeue prints the job's own id
there. `het_job_id` and `het_job_offset` are NULL for a plain job; no heterogeneous job has been
seen in a real bundle yet, so treat those columns as untested.

**Nodes.** `node_name` everywhere: `scontrol_node.node_name`, and the node lists
`scontrol_partition_node`, `scontrol_reservation_node`, `squeue_job_node`, `scontrol_job_node`,
`sacct_job_node`, `sacct_step_node`, `scontrol_job_allocation`.

**Partitions.** `partition` holds one name. When a job or a node lists several partitions,
`partition` is NULL, `partition_printed` has the list as printed, and the `<parent>_partition`
child has one row per name. A join on `partition` is therefore never wrong, only incomplete; use
the child when a job may list several.

**Accounts, users and associations.** `account` and `user_name` are names; `user_id` and
`group_id` are the numeric ids. `assoc_id` is the association id, the join between
`sacctmgr_assoc`, `sshare_share`, `squeue_job` and `sacct_job`. In sshare, `account` is the name
without the indentation that shows its depth in the tree.

**QOS.** `qos` is a name and `qos_id` the id. Jobs, partitions and associations name a QOS; join
`sacctmgr_qos` on `qos`. QOS are not per cluster in Slurm, so `sacctmgr_qos.cluster` is only the
provenance of the file.

**Reservations.** `reservation` everywhere: `scontrol_reservation`, `scontrol_node`,
`squeue_job`, `sacct_job`, `scontrol_job`.

The shared columns, with their types and the number of tables that have each:

<!-- generated: shared_columns -->

The parent tables and their keys within a file (with `file_id`, each key is the primary key):

<!-- generated: parent_keys -->
