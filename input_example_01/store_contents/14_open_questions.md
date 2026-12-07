<!-- hand-written part of docs/STORE_CONTENTS.md; the assembled file is generated -->
## 14. Known gaps and open questions

These are the places where the store's reading of Slurm's output is not yet confirmed, or where
Slurm's behaviour changes how the data should be read. A tool should know them.

- **A requeued job has a new `Submit` time.** Confirmed on a test cluster: after `scontrol
  requeue`, sacct's `Submit` is the time of the requeue. The dedup views key on `submit_at`, so a
  job requeued between two sacct windows of one bundle appears twice in `sacct_job_dedup`, once
  per submission. Whether the key should drop `submit_at` is an open decision.
- **`batch_flag` is a counter, not a boolean.** squeue prints 0 for a job without a script, 1
  for a batch job, and 2 to 5 on some requeued jobs. `is_batch` is `batch_flag > 0`. One
  `scontrol requeue` of a running job did not increase it on the test cluster; which path does is
  not known. The JSON of scontrol-job has a boolean `is_batch` and a `restart_count` instead.
- **Heterogeneous jobs are untested on real data.** The parsers read `N+M`, and the test cluster
  showed squeue printing `49+0`, `49+1` and sacct the same with `JobIDRaw` plain. No real bundle
  has held one; `het_job_id` and `het_job_offset` are NULL in the example store.
- **sacct's bare sizes are bytes** (`max_rss_bytes` and the others). This rests on one equality
  in the example: every step's `MaxRSS` equals the `mem` item of its `TRESUsageInMax`. No step
  with a known allocation has confirmed the absolute scale.
- **`sshare_share_tres` rows from `GrpTRESRaw` carry `unit` `tres_minutes`,** as the other two
  lists do. That unit is from Slurm's documentation, not from a measurement.
- **`scontrol_config` types a few keys only.** `PriorityWeightTRES` prints `(null)` on the
  example cluster and so has `value_int` NULL; a cluster that sets it prints a list such as
  `CPU=1000,Mem=...`, which stays in `value_printed`. Keys that print `UNLIMITED` have no typed
  column.
- **`tmp_disk_bytes`** of a node is read as bare MiB, as Slurm documents `TmpDisk`; every example
  node prints 0.
- **The CPU frequency fields of sacct steps** stay as printed (`req_cpu_freq_min_printed` and
  the others). The test cluster showed kHz with a decimal suffix, `1G` for 1,000,000 kHz, or the
  words `Low`, `Medium`, `High`, `Unknown`, and a governor word.
- **Placeholders that became NULL.** scontrol-job's `thread_spec` is 32766 on every job where
  no thread specialization is set, and `core_spec` is 0 then; squeue's `NumTasks` can print
  4294967294. All three are NULL with the meaning `placeholder`.
- **Partition QOS `N/A`** means no partition QOS and is NULL; a QOS named `N/A` could not be told
  apart. No such QOS exists on the example cluster.
