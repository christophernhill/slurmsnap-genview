<!-- hand-written part of docs/STORE_CONTENTS.md; the assembled file is generated -->
## 6. The sources

One subsection per source: what the command captured, what one row is, and what you must know to
read it. Appendix A has every column.

**`squeue`** (`squeue_job` and children). Every job and array task in every state, one row each,
with the pending tasks of an array expanded. The key is `job_ref`. `state` is one upper-case word
(`PENDING`, `RUNNING`, …); squeue prints no flags. `reason` is the pending reason code
(`Priority`, `Resources`, `Dependency`, …) and `reason_detail` the text after it. `batch_flag` is
Slurm's counter as printed (0, 1, or more after some requeues) and `is_batch` is `batch_flag > 0`.
`time_limit_s` is NULL with `time_limit_unlimited` true for an unlimited job. Children: `_tres`
(kinds `alloc`, `per_job`, `per_socket`, `per_task`, `cpus_per_tres`, `mem_per_tres`, see the
catalog), `_node` (kinds `alloc`, `req`, `exc`, `sched`), `_partition`, `_dependency`.

**`scontrol-job`** (`scontrol_job` and children). The controller's JSON record of every job,
pending array tasks collapsed (section 5). The key is `job_id`. `state` and `state_flags` come
from the JSON state list. Times that Slurm prints as placeholders for an estimate it does not
have (a pending job's start a year ahead, an end in 2163) are NULL with the meaning `no estimate`.
`time_limit_s` and `time_min_s` were minutes in the JSON and are seconds here; `memory_per_node_bytes`
and `memory_per_cpu_bytes` were MiB and are bytes. `thread_spec` is NULL where the JSON held the
placeholder 32766. Children: `_tres`, `_node`, `_partition`, `_dependency`,
`_priority_by_partition` (one row per partition a pending job listed, with that partition's
priority) and `_allocation` (one row per allocated node with its CPUs and memory).

**`sprio`** (`sprio_priority`). One row per eligible pending job per partition; a job that is
held, waiting on a dependency or a begin time, or not pending, has no row. The key is (`job_id`,
`partition`). Each priority factor has two columns: `<factor>_weighted`, the integer added into
`priority`, and `<factor>_normalized`, the same factor as a fraction in [0, 1]: `age`, `assoc`,
`fair_share`, `job_size`, `partition`, `qos`, plus `site_weighted` and `nice`. `priority` is the
same number squeue and scontrol-job print. The weights the scheduler applied are not in sprio;
read the `PriorityWeight*` rows of `scontrol_config`.

**`sshare`** (`sshare_share`, `sshare_share_tres`). The fair-share tree, one row per account at
some depth or per user under an account, in Slurm's tree order. The key is `record_no`, the row's
position, because the position is the tree order. `depth` counts the levels (0 is `root`), and
`parent_account` names the account one level up for an account row; a user row has NULL there,
because its parent is its own `account`. `user_name` is NULL on an account row. `fair_share` is the
factor sprio shows; under Fair Tree it is NULL on account rows. `level_fair_share` is NULL with
`level_fair_share_unlimited` true where Slurm printed `inf` (no usage). `usage_raw` is in the
units Slurm keeps, not a duration. The TRES child holds `GrpTRESMins`, `GrpTRESRaw` and
`TRESRunMins` as rows with `unit` `tres_minutes`.

**`sacct`** (`sacct_job`, `sacct_step` and children). Jobs, array tasks and steps that were active
in a time window (`# window:` in the file's header, see `meta.header_line`). Job rows and step
rows are split into two tables by the shape of the printed `JobID`. Successive sacct files have
overlapping windows, so the same job appears in several files as it runs and finishes; the views
`sacct_job_dedup` and `sacct_step_dedup` (section 7) keep one row per job or step. Usage columns
(`max_rss_bytes`, `total_cpu_s`, …) are on step rows only; the `TRESUsage*` lists are the child
`sacct_step_tres_usage`, one row per (`direction`, `stat`, TRES). sacct ran with `--noconvert`, so
its bare memory numbers were bytes. `state` can be `CANCELLED` with `cancelled_by_uid` set.
`time_limit_s` is NULL where sacct printed `Partition_Limit`, which means the partition's limit
applied. Children of the job: `_tres` (`req`, `alloc`), `_node`, `_partition`; of the step:
`_tres`, `_node`, `_tres_usage`.

**`scontrol-node`** (`scontrol_node` and children). One row per node. The key is `node_name`.
`state` is the base word and `state_flags` the `+` parts (`DRAIN`, `PLANNED`, `RESERVED`,
`NOT_RESPONDING`, …). A drained or down node has `reason`, `reason_user` and `reason_at` split
from Slurm's `Reason` text, and `reason_printed` whole. Memory columns were bare MiB and are bytes.
`cpu_effective_count` is the CPUs available to jobs. Children: `_tres` (kinds `cfg` and `alloc`,
from `CfgTRES` and `AllocTRES`), `_gres` (kinds `cfg`, `used`, `drain`, from the `Gres` lines;
`printed` keeps the socket part such as `(S:0-1)`), `_feature` (kinds `available`, `active`),
`_partition`.

**`scontrol-partition`** (`scontrol_partition` and children). One row per partition, including
hidden ones. The key is `partition`. Limits that Slurm prints as `UNLIMITED` are NULL with their
`_unlimited` partner true: `max_time_s`, `max_nodes`, `max_cpus_per_node`, the `*_mem_per_*`
columns. Slurm prints one of each pair `DefMemPerNode`/`DefMemPerCPU` and
`MaxMemPerNode`/`MaxMemPerCPU`, so one of each pair is NULL. The access lists `AllowAccounts`,
`AllowGroups`, `AllowQos`, `DenyAccounts`, `DenyQos` and `AllocNodes` are the child `_access` by
`kind`, and a list printed as `ALL` sets `is_<kind>_all`. Children: `_node` (the `Nodes`
hostlist), `_tres` (kinds `tres` and `billing_weight`), `_access`.

**`scontrol-reservation`** (`scontrol_reservation` and children). One row per reservation. The
key is `reservation`. `start_at`, `end_at` and `duration_s` describe the window; `flags` is a
list. Children: `_node`, `_tres`, `_access` (kinds `user`, `account`, `group`, with `negated` for a
`-name` entry).

**`scontrol-config`** (`scontrol_config`). The controller's configuration in long form: one row
per setting, keyed on (`section`, `key`). `section` is `main`, a plugin heading such as
`Cgroup Support Configuration`, or `status` for the `as_of` row and the controller status lines.
`value_printed` is the value as printed, with `(null)`, `none` and `UNLIMITED` kept as words. For a
few keys one typed column is filled: `value_int`, `value_s`, `value_bool`, `value_bytes` or
`value_at`; `meta.column_catalog` says which. Every other key has `value_printed` only.

**`sacctmgr-assoc`** (`sacctmgr_assoc` and children). One row per association of this cluster's
accounting tree. The key is `assoc_id`. An account association has `user_name` NULL and
`parent_account` set (NULL on the root); a user association has `user_name` set and
`parent_account` NULL. Scalar limits (`grp_jobs`, `max_submit_jobs`, `max_wall_s`, …) are columns
with `_unlimited` partners; `priority` and `min_priority_threshold` are "unlimited" when Slurm has
none set. Children: `_qos` (the allowed QOS, one per row) and `_tres_limit` (the TRES limits, with
Slurm's `limit_name` such as `GrpTRES` or `MaxTRESMinsPerJob` and the `json_path` they came from).

**`sacctmgr-qos`** (`sacctmgr_qos` and children). One row per QOS known to the accounting
database; they are not per cluster. The key is `qos_id`, and `qos` is unique too. Note that a QOS
may be named `unlimited`: no word is a sentinel in a name column. Scalar limits are columns with
`_unlimited` partners; `preempt_mode` and `flags` are lists; `grace_time_s` and
`preempt_exempt_time_s` are seconds. Children: `_preempt` (the QOS this one may preempt) and
`_tres_limit`, with the same `limit_name` vocabulary as the association limits.

The tables of each source, with their grain, key, shape and `kind` values:

<!-- generated: tables_by_source -->
