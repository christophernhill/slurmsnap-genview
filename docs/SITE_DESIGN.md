# Design concept: a stand-alone web site for analysing Slurm scheduling from a slurmsnap store

This document is written for the agent that will build the site. It says what the site is for,
what it reads, how it is built, what every page shows, how the non-obvious numbers are computed
(with SQL that runs against the example store), and how the result is verified. Where it quotes a
number, that number was measured on `input_example_01/cnh_store.duckdb` and is illustrative of
one snapshot, not a constant.

> **Amendment record.** The site as built departs from or extends this document in a few places
> (a NULL-safe join in §6.4, column-encoded data files, extra derived extracts, a site-computed
> "waiting since eligible", and several chart controls). Every such change is logged with its date,
> reason and verification in `docs/DESIGN_UPDATES.md`; this document is left as originally written.

Normative companion: `input_example_01/store_contents/*.md` (the store's own documentation).
When this document and the store documentation disagree about the data, the store documentation
wins. The assembled version with the generated tables and 14 worked recipes is
the slurmsnap ingest project's `docs/STORE_CONTENTS.md`.

---

## 1. Purpose, audience, non-goals

**Purpose.** An HPC admin opens a folder of HTML pages on a laptop and, for one snapshot of one
Slurm cluster, answers three questions:

1. Why is this job running and that one not? What is Slurm's stated reason, and what evidence in
   the snapshot supports or contradicts it?
2. How do the priority factors (age, fair share, job size, partition, QOS, nice), the fair-share
   tree (shares, raw usage, level fair share), the QOS and association limits, the partition
   tiers and preemption, and reservations enter each job's position in the queue?
3. What does the queue look like by job attribute: size (nodes, CPUs, GPUs, memory), time limit,
   partition, QOS, account, user, state, reason, array membership?

**Audience.** Cluster administrators who know Slurm. The site explains Slurm's mechanisms briefly
where a number needs context (what Fair Tree's `level_fair_share` is), not from scratch.

**Deployment.** The site is a folder. It is opened from `file://` in a current Chrome, Safari or
Firefox. No web server, no network, no install beyond the folder.

**Non-goals.**
- No anonymization. User names, accounts, paths, commands and comments are shown as stored.
  The folder is treated like the store itself: admin-only, never published.
- No server process, no database access at browse time, no writes to the store.
- One snapshot per site. Comparing snapshots is out of scope (see §10).
- No live data. The site is a report of what the store holds.
- No reimplementation of the scheduler. The site shows Slurm's reasons and the data that bears on
  them; where it computes a check (a user's usage against a limit), it labels the check as the
  site's arithmetic and shows the inputs.

---

## 2. The input: the slurmsnap store in one page

One DuckDB file holds one snapshot bundle: eleven Slurm commands captured seconds apart on a
login node, parsed once into typed tables. Open it **read-only**.

**Three schemas.**
- `core`: typed tables, one or more per source, with child tables for lists, and the views.
  Everything the site needs is here.
- `meta`: the bundle, its files (`meta.source_file`), header lines, parse issues, and the
  catalogs `meta.table_catalog` and `meta.column_catalog` (grain, keys, units, what NULL means).
- `raw`: every value as Slurm printed it. **The site never reads `raw`.**

**Sources and their main tables** (all under `core`, each with a `latest_<table>` view that
selects the newest usable file per cluster):

| Source | Table(s) | One row is | Key |
|---|---|---|---|
| squeue | `squeue_job` + `_tres`, `_node`, `_partition`, `_dependency` | a job or an array task, pending tasks expanded | `job_ref` |
| scontrol show job | `scontrol_job` + `_tres`, `_node`, `_partition`, `_dependency`, `_priority_by_partition`, `_allocation` | a controller job record, pending array tasks **collapsed** | `job_id` |
| sprio | `sprio_priority` | an eligible pending job **per partition** | `job_id`, `partition` |
| sshare | `sshare_share` + `_tres` | a row of the fair-share tree | `record_no` (tree order); `assoc_id` joins |
| sacct | `sacct_job`, `sacct_step` + children; views `sacct_job_dedup`, `sacct_step_dedup` | a job / a step in the window | `job_ref`; `job_ref`, `step_name` |
| scontrol show node | `scontrol_node` + `_tres`, `_gres`, `_feature`, `_partition` | a node | `node_name` |
| scontrol show partition | `scontrol_partition` + `_node`, `_tres`, `_access` | a partition | `partition` |
| scontrol show reservation | `scontrol_reservation` + `_node`, `_tres`, `_access` | a reservation | `reservation` |
| scontrol show config | `scontrol_config` | a setting | `section`, `key` |
| sacctmgr show assoc | `sacctmgr_assoc` + `_qos`, `_tres_limit` | an association | `assoc_id` |
| sacctmgr show qos | `sacctmgr_qos` + `_preempt`, `_tres_limit` | a QOS | `qos_id`; `qos` unique |

**Identity rules the site must follow.**
- Jobs join across squeue, scontrol-job and sacct on `job_ref` plus `cluster`. `job_ref` is `N`,
  `N_k` (array task) or `N+M` (heterogeneous component).
- sprio joins on `job_id` plus `partition`; it has no array task index. One job listing several
  partitions has one sprio row per partition.
- squeue expands pending array tasks (one row per `N_k`); scontrol-job keeps the not-yet-started
  tasks in **one** record whose `job_ref` is `N`, with `array_task_range` (`4-11`),
  `array_task_throttle` and `array_max_tasks`. To find a pending task's controller record, join
  the task's `array_job_id` to `scontrol_job.job_id`. In the example: 10 660 pending squeue rows,
  5 941 pending scontrol records, 264 of them collapsed.
- A job that lists several partitions has `partition` NULL and `partition_printed` set; the
  child `<parent>_partition` has one row per name. Per-partition views must use the child.
- `assoc_id` joins jobs to `sacctmgr_assoc` and `sshare_share`. `qos` (a name) joins to
  `sacctmgr_qos`. `node_name` joins all node lists. `reservation` joins jobs, nodes, reservations.
- Always add `cluster` to a cross-source join; `file_id` when both sides are the same source.

**Values.**
- `TIMESTAMP` columns (`_at`) are UTC with no zone. Durations (`_s`) are seconds. Memory
  (`_bytes`) is bytes, 1024-based. Counts are `BIGINT`, fractions `DOUBLE`.
- NULL means exactly what `meta.column_catalog.null_means` says for that column: `not set`,
  `unlimited`, `not applicable`, `no estimate`, `not in this file`, `placeholder`, `any`,
  `blanked`. NULL is never zero and never unlimited by default. A limit column has an
  `_unlimited` partner: NULL with partner true is "no limit"; NULL with partner false is "not set".
- `_printed` partners hold the text as Slurm printed it. Show them on hover; never parse them.
- Small enumerations are `VARCHAR[]` (`state_flags`, `flags`, `preempt_mode`); anything joined or
  filtered is a child table (TRES items, nodes, partitions, features, access lists, dependencies).
- TRES children have `kind` (which printed list), `tres_type` (`cpu`, `mem`, `node`, `billing`,
  `gres`, …), `tres_name` (`gpu`, `gpu:h200`, NULL for cpu/mem), `value` and `unit`.

**Trust and skew.** `meta.source_file` has each file's `captured_at`, `exit_status`,
`ingest_status` and `item_count`; `meta.parse_issue` lists oddities. The `latest_` views already
skip unusable files. The eleven files were captured over 19 seconds in the example; a job can
start between squeue and sacct. Every page shows the `captured_at` of the sources it used.

**What a reader must and must not do (store §11, binding on the builder).**
Do: depend on `core` and `meta` only; check `meta.schema_version` major and refuse a store whose
major is not 1; open read-only; start from `latest_` views; join on the shared columns; read the
catalog for units and NULL meanings; treat timestamps as UTC. Do not: parse `raw`, `_printed` or
`command` text for a value a typed column holds; merge sources into one job or node table;
read NULL as zero or unlimited; compare `job_id` across squeue and scontrol-job for array tasks;
convert timestamps as local time at the storage layer; write to the store.

---

## 3. Architecture

### 3.1 Build step

```
build_site.py <store.duckdb> <out_dir> [--title ...] [--tz America/New_York]
```

Python ≥ 3.11, `duckdb` 2.x, `jinja2`. The script:

1. Opens the store read-only. Reads `meta.schema_version`; refuses if `max(major) != 1`.
   Records the exact version in the manifest (the example store is 1.6).
2. Reads `meta.table_catalog` and `meta.column_catalog` and keeps them: units and `null_means`
   drive formatting; `enum_values` drive legends; the builder must not hard-code what the catalog
   provides. A column the catalog lists that the script does not know is passed through to the
   job table, not dropped.
3. Reads `meta.source_file` and `meta.parse_issue`; notes which sources are absent or
   `partial`. Every page degrades per source: a missing sprio file makes the Priority Explorer
   render "sprio source absent in this store" with the file list, not an error.
4. Runs the extract queries of §7 against the `latest_` views, computes the derived tables of
   §6, and writes the output folder.
5. Prints the verification report of §9 (row counts, reconciliation checks, output sizes).

### 3.2 Output folder

```
site/
  index.html                 Overview
  priority.html              Priority Explorer
  job.html                   Job Inspector (one page; the job is chosen client-side)
  queue.html                 Queue Explorer
  partitions.html
  fairshare.html
  qos.html
  nodes.html
  history.html               sacct window
  config.html                Configuration & provenance
  manifest.json              cluster, capture window, schema version, row counts, extract list, build time
  data/
    manifest.js              window.SLURMSNAP.manifest = {...};
    jobs.js                  window.SLURMSNAP.jobs = [...];
    sprio.js, sshare_users.js, sshare_accounts.js, assoc.js, qos.js, partitions.js, nodes.js,
    reservations.js, sacct_jobs.js, config.js, files.js, derived_*.js
  assets/
    plotly.min.js            bundled copy, pinned version recorded in manifest
    site.css
    site.js                  table sort/filter/CSV, formatting helpers, URL-hash state, tz toggle
    inspector.js, priority.js, ...   one small module per page, plain scripts (no ES module imports)
```

**Why `.js` data files and not `.json`.** Chromium blocks `fetch()` and `XMLHttpRequest` of
`file://` URLs. A `<script src="data/jobs.js">` tag loads from `file://` in every browser. Each
data file is one assignment, `window.SLURMSNAP.<name> = <JSON literal>;`. Pages include only the
data files they need. `manifest.json` is also written as plain JSON for tooling.

**Other `file://` constraints.** No ES-module `import` across files (use classic scripts in
order), no Web Workers, no service workers, relative links only, no CDN. Plotly is loaded once
per page from `assets/plotly.min.js`.

### 3.3 Rendering model

HTML shells are rendered by Jinja at build time with static content (headings, tables of
configuration, the file list). Charts and the large tables are built in the browser from the
embedded data by per-page scripts. There is no framework; `site.js` provides:

- `fmt.bytes`, `fmt.seconds` (`1-03:52:54` style), `fmt.ts` (UTC, with a toggle to the
  `--tz` zone), `fmt.null(column)` (renders `—` and puts the catalog's `null_means` on hover),
  `fmt.unlimited` (`∞`);
- a table helper: client-side sort, text filter per column, column chooser, CSV export, row
  limit with "show all";
- URL-hash state (`job.html#job_ref=1234567_12`, `partitions.html#p=p_normal`) so a view is
  linkable from another page;
- Plotly defaults: one shared config object (fonts, margins, hover mode, colorway from §8, dark
  mode by `prefers-color-scheme` with its own validated palette).

### 3.4 Size budget

Measured on the example store: 15 798 job rows, 4 364 sprio rows, 11 717 sshare rows, 11 717
associations, 1 317 nodes, 157 partitions, 157 QOS, 21 reservations, 15 420 sacct job rows,
24 897 steps. Expected embedded data: `jobs.js` 8–14 MB (≈40 scalar fields plus folded children),
`sshare_users.js` 2–3 MB, `sacct_jobs.js` 4–6 MB, everything else small. Target: total `site/`
under 40 MB and every page interactive within two seconds of open on a laptop. The build prints
the actual size per file. If `jobs.js` exceeds 20 MB, split terminal-state jobs into
`jobs_done.js` loaded only by the Queue Explorer and the Inspector on demand.

---

## 4. Cross-cutting conventions

- **Time.** Stored UTC is shown as UTC by default with a `UTC / local` toggle in the header;
  the local zone is the `--tz` build argument, else the browser's. Every timestamp cell carries
  the other form as a tooltip. Relative times ("pending for 8 h 17 m") are computed against the
  **capture time of the source file**, never against the browser clock.
- **Units.** Bytes shown as GiB/TiB (1024-based) with one decimal; seconds as `D-HH:MM:SS`
  when ≥ 1 day, else `HH:MM:SS`; counts with thousands separators. Raw values on hover.
- **NULL and limits.** `—` with the catalog phrase on hover. A limit whose `_unlimited` partner
  is true renders `∞`. Never render NULL as 0.
- **Array tasks.** Identity is `job_ref` (`N_k`). A collapsed scontrol record is shown as
  `N[range]%throttle`. The Inspector always says which record it is showing.
- **Multi-partition jobs.** Counted once in cluster totals and once per listed partition in any
  per-partition breakdown; the breakdown's caption says so.
- **Source skew.** Page footers list the sources used with `file_id` and `captured_at`. When two
  sources disagree about one job (squeue PENDING, sacct RUNNING), the Inspector shows both with
  their capture times and does not pick one.
- **Links.** Every job id links to `job.html#job_ref=…`; every user to `fairshare.html#user=…`
  and `queue.html#user=…`; every partition to `partitions.html#p=…`; every QOS to `qos.html#q=…`;
  every node to `nodes.html#n=…`.
- **Tables accompany every chart.** A chart is never the only way to read a number.

---

## 5. Pages

Each page below states the question it answers, its layout top to bottom, its charts (form chosen
by the data's job, see §8), its tables, its filters, and the extracts it loads.

### 5.1 Overview (`index.html`)

*Question: what is this snapshot, and what is the state of the cluster and the queue right now?*

1. **Provenance strip.** Cluster, Slurm version, schema version, capture window (first and last
   `captured_at`), count of files and any that are absent/partial/with issues (link to §5.10).
2. **Headline tiles** (stat tiles, not charts): jobs pending / running; CPUs allocated / usable;
   GPUs allocated / usable; nodes unavailable; users with pending jobs; oldest pending age.
3. **Queue by state** — horizontal bar, fixed state order (§8). Table beside it.
4. **Pending by reason** — horizontal bar, top 8 reasons then "Other"; table with all reasons.
5. **Capacity** — three segmented bars (CPU, memory, GPU): allocated / available / unavailable
   per §6.7, with a per-GPU-type sub-bar as in the earlier site. Legend + table.
6. **Priority weights** — one bar chart of the six `PriorityWeight*` values with `PriorityMaxAge`,
   `PriorityDecayHalfLife`, `PriorityFavorSmall`, `PriorityType` as text beneath. Link to §5.2.
7. **Top partitions by pending jobs** — table (partition, tier, pending, running, free CPUs,
   free GPUs), ten rows, link to §5.5.

Extracts: `manifest`, `files`, `jobs` (aggregates only), `derived_capacity`, `config`,
`partitions`.

### 5.2 Priority Explorer (`priority.html`)

*Question: how is each pending job's priority composed, and which factor actually separates jobs
in a partition?*

1. **Explanation panel** (collapsible, open by default on first visit). The formula as Slurm
   applies it, with this cluster's weights filled in:
   `priority = w_age·age + w_fs·fair_share + w_size·job_size + w_part·partition + w_qos·qos + w_assoc·assoc + site − nice`;
   each normalized factor is in [0, 1]; `partition_normalized = priority_job_factor / max over
   partitions`; `qos_normalized = qos.priority / max over QOS`; age saturates at
   `PriorityMaxAge`; fair share is Fair Tree's `fair_share` from sshare. State that the sum of the
   `_weighted` columns reproduces the printed `priority` within rounding (±2 on 4 361 of 4 364
   example rows; the three larger deltas are flagged in the table).
2. **Filters** (one row): partition, user, account, QOS, reason; text search on job id.
3. **Who has a row.** A note that sprio lists only *eligible* pending jobs: in the example,
   Dependency, JobHeldUser/Admin, BeginTime and most JobArrayTaskLimit jobs have no sprio row.
   Count of pending jobs with / without a row, linked to the Queue Explorer.
4. **Stacked bars of weighted factors** for the top N (default 40) jobs of the selected
   partition, sorted by priority; segments in fixed factor order (§8); `nice` drawn as a negative
   segment. Hover shows weighted and normalized value, user, account, QOS, reason, pending time.
5. **What separates jobs here** — for the selected partition's eligible set, a small table and
   bar: for each factor, `(max − min) of the weighted factor ÷ (max − min) of priority`
   (§6.3). Example: in `p_normal` fair share explains 57 % of the spread and nice 40 %;
   in `p_preempt` fair share 98 %; in `p_dept_normal` age and fair share both matter.
   The caption explains that a share > 1 means factors move in opposite directions.
6. **Distributions** — one histogram per factor (small multiples, shared x in weighted units)
   for the filtered set; a scatter of `priority` vs `pending_s` colored by reason (identity
   palette), with hover to the Inspector.
7. **Full table** — one row per sprio row: job, partition, user, account, QOS, reason, rank in
   partition / eligible count, priority, reconstructed sum, delta, each factor weighted and
   normalized, nice, est. start (from scontrol-job), pending time. Sortable, filterable, CSV.

Extracts: `sprio`, `derived_rank`, `jobs` (for reason, pending_s, est. start), `partitions`
(job factor, tier), `qos` (priority), `config` (weights).

### 5.3 Job Inspector (`job.html`)

*Question: why is this job in the state it is in, and what would have to change?*

Search box accepting `job_ref`, `job_id`, or a user name (then a pick list). The page shows one
job. Sections, in order, each stating its source and capture time:

1. **Identity.** `job_ref`, `job_id`, array/het context, name, user, group, account, `assoc_id`,
   QOS, WCKey, submit host, work dir, command / `submit_line`, comments.
2. **State and reason.** squeue `state`, `reason`, `reason_detail`, `reason_list_printed`;
   scontrol `state`, `state_flags`, `reason`, `state_description`, `is_held`, `flags`
   (highlight `DEPENDENT`, `BACKFILL_ATTEMPTED`, `SCHEDULING_ATTEMPTED`, `PARTITION_ASSIGNED`,
   `JOB_IMPLICIT_MAX_NODES`); sacct `state` and `reason` if present. When sources disagree, show
   both with capture times.
3. **Timeline.** Horizontal time axis from `submit_at` to the latest of `end_at`, estimated
   start, and capture time: markers for submit, eligible, accrue, last scheduler evaluation,
   capture, estimated start (`scontrol_job.start_at` for a pending job; NULL means "no
   estimate"), time limit end. Text: pending for `pending_s`, time used / limit.
4. **Request.** Node count, min/max nodes, CPUs, tasks, CPUs per task, memory (per node or per
   CPU, which one), tmp disk, time limit and min time, features / prefer / constraints, licenses,
   required / excluded nodes, reservation, exclusive, requeue, begin time, deadline. TRES by
   `kind` from `squeue_job_tres` and `scontrol_job_tres` (`req`, `per_node`, `per_job`,
   `per_task`, `cpus_per_tres`, `mem_per_tres`).
5. **Partitions and priority.** One row per listed partition: partition tier and job factor,
   `scontrol_job_priority_by_partition.priority`, sprio priority, rank among eligible jobs in that
   partition, eligible count; a factor waterfall (one bar per partition, segments per factor).
   If no sprio row: say why (not eligible: held / dependency / begin time / array throttle).
6. **Fair share.** The user's `sshare_share` row (shares raw/normalized, usage raw/normalized/
   effective, `fair_share`, `level_fair_share`) and the account's row; the account's share of
   cluster usage; the user's rank by `fair_share` among users with pending jobs; TRES run-minutes
   of the account.
7. **QOS and limits.** Job QOS and partition QOS (per listed partition), which one is
   *effective* for limits (§6.4), its flags, priority, `MaxTRESPerUser` / `GrpTRES` /
   `MaxTRESPerJob` rows, `max_jobs_per_user`, `max_wall_s`. Beside each `MaxTRESPerUser` row: the
   user's **running usage in that QOS scope**, this job's request, and the sum, colored against the
   limit. Association row: `grp_jobs`, `max_jobs`, `max_submit_jobs`, `max_wall_s`, GrpTRES, each
   against the user's running / submitted counts.
8. **Dependencies.** One row per `squeue_job_dependency` item: type, target job (link), target's
   current state, `dep_state`, delay; `is_dependency_any`.
9. **Array.** For a task or a collapsed record: `array_job_id`, task range, throttle,
   `array_max_tasks`, running tasks now, pending tasks; whether the throttle is saturated (§6.5).
10. **Can it fit anywhere?** (pending jobs) Per listed partition, from §6.6: nodes in the
    partition; nodes whose configured CPUs, memory, GPU type/count and features satisfy the
    request; of those, nodes not DOWN/DRAIN/NOT_RESPONDING/RESERVED; of those, nodes with enough
    *free* CPUs, memory and GPUs right now. A list of the ten best candidates with what is missing.
    Caveat text: this is a configured-resource check, not the scheduler's; it ignores
    `GrpTRESRunMins`, licenses, topology and reservations' job access lists.
11. **Running / finished detail.** For a running job: allocated nodes with per-node CPUs and
    memory (`scontrol_job_allocation`), GRES detail, `time_used/time_limit`, nodes' states. For a
    finished job in the sacct window: elapsed, exit code, derived exit, steps with `max_rss_bytes`
    against requested memory, `planned_s` (time waiting as sacct records it).

**Reason → evidence map.** The Inspector opens the relevant sections and adds a one-line verdict
header built from this table. The verdict is phrased as evidence ("usage 96 of 96 CPUs in QOS
p_normal; this job asks 16"), never as a diagnosis.

| squeue `reason` | Evidence sections opened | Check the page performs |
|---|---|---|
| `Priority` | 5 (partitions & priority), 10 (fit) | rank in each partition; est. start; which factor it loses on vs the top job |
| `Resources` | 10, 5, 3 | candidate nodes that fit; free now; `sched_nodes`; est. start |
| `QOSMaxCpuPerUserLimit`, `QOSMaxMemoryPerUser`, `QOSMaxGRESPerUser`, `QOSMaxJobsPerUserLimit` | 7 | effective QOS; usage + request vs `MaxTRESPerUser` / `max_jobs_per_user` |
| `QOSGrp*` | 7 | QOS `GrpTRES` vs all running usage in the QOS |
| `AssocMaxJobsLimit`, `AssocGrp*` | 7 | association `max_jobs` / `grp_jobs` (user and account level) vs running |
| `JobArrayTaskLimit` | 9 | running tasks vs `array_max_tasks` |
| `Dependency`, `DependencyNeverSatisfied` | 8 | each target's state |
| `JobHeldUser`, `JobHeldAdmin` | 2, 3 | `is_held`, `eligible_at` NULL, `priority` 0 |
| `BeginTime` | 3 | `eligible_at` in the future relative to capture |
| `ReqNodeNotAvail`, `Nodes`, `Reservation`, `ReservationDeleted` | 4, 10, reservations | required nodes' states, reservations on them, `reason_detail` |
| `BadConstraints`, `PartitionTimeLimit`, `PartitionNodeLimit`, `PartitionDown` | 4, 5 | request vs partition `max_time_s`, `max_nodes`, state, allowed QOS/accounts |
| NULL (printed `None`) | 2, 3 | `last_sched_eval_at`, `SCHEDULING_ATTEMPTED`/`BACKFILL_ATTEMPTED` flags, `accrue_at`; text: "not yet evaluated or reason cleared" |
| `user`, `job` (requeued-held texts) | 2 | `reason_detail`, `restart_count`, `is_requeue_allowed` |
| any other | 2 | shows `reason_printed` and `state_description` only |

Extracts: `jobs`, `sprio`, `derived_rank`, `sshare_users`, `sshare_accounts`, `assoc`, `qos`,
`qos_tres_limits`, `partitions`, `nodes`, `reservations`, `sacct_jobs`, `derived_usage_vs_limits`,
`derived_array`, `derived_fit` (or computed client-side from `nodes` + `partitions`; see §6.6).

### 5.4 Queue Explorer (`queue.html`)

*Question: what is in the queue, broken down by any attribute?*

1. **Pivot controls**: dimension A (required), dimension B (optional), measure, state filter
   (pending / running / all), plus the common filters (partition, user, account, QOS, reason).
   Dimensions: partition (per listed partition), QOS, account, user, state, reason, node-count
   bucket (1, 2–4, 5–16, 17+), CPU bucket (1, 2–8, 9–32, 33–128, 129+), memory bucket (≤ 8 GiB,
   ≤ 32, ≤ 128, ≤ 512, more), time-limit bucket (≤ 1 h, ≤ 4 h, ≤ 12 h, ≤ 1 d, ≤ 7 d, more,
   unlimited), GPU type requested (none, per `tres_name`), array / plain, held / not held.
   Measures: jobs, CPUs, GPUs, memory, node·hours of time limit, pending-time sum.
2. **Primary chart**: horizontal bars for one dimension; a heatmap (sequential palette) for two
   dimensions. Default view: partition × reason, pending jobs.
3. **Fixed panels** below: pending time by partition (box plots, top 12 partitions by pending
   count); time-limit histograms pending vs running (two small multiples, shared x); CPU vs
   memory request scatter (log–log, colored by state) with density hint when > 5 000 points.
4. **Job table**: every job, default columns job, user, account, partition(s), QOS, state,
   reason, nodes, CPUs, GPUs, memory, time limit, pending time, priority; column chooser offers
   every catalog column of `squeue_job` plus the scontrol fields; CSV export of the filtered set.

Extracts: `jobs`.

### 5.5 Partitions (`partitions.html`)

*Question: what are the partitions, how do they rank and preempt each other, and what is their
queue and capacity?*

1. **Tier diagram**: partitions grouped by `priority_tier` (100, 75, 50, 25, 10, 1 in the
   example) left to right, each a chip sized by node count, marked when `preempt_mode` contains
   `REQUEUE` (preemptable). Text: `PreemptType=preempt/partition_prio`: a job in a higher tier
   may preempt jobs in lower-tier partitions whose mode allows it; `preempt_youngest_first`.
2. **Partition table** (157 rows): name, state, default/hidden, tier, job factor, nodes, CPUs,
   GPUs by type, memory, `max_time_s`, `default_time_s`, `max_nodes`, preempt mode,
   oversubscribe, partition QOS, allowed QOS (`ALL` or the list), allowed/denied accounts,
   pending jobs, running jobs, free CPUs, idle nodes, nodes unavailable.
3. **Partition detail panel** (selected by click or `#p=`): node state×flags counts; the
   eligible queue ranked by priority with factor stacks (first 50, link to Priority Explorer
   filtered); pending by reason; running jobs by user (top 15); pending by user (top 15); node
   overlap: other partitions sharing these nodes with the overlap count (every node is in 2–6
   partitions in the example; `p_system_all` and `p_ops_all` cover nearly all);
   reservations touching its nodes; the QOS limits of its partition QOS.

Extracts: `partitions` (with access lists, node lists, TRES), `nodes`, `jobs` (aggregates),
`sprio`, `derived_rank`, `reservations`, `qos_tres_limits`.

### 5.6 Fair Share & Accounts (`fairshare.html`)

*Question: who has used the cluster, what shares do they hold, and how does that become the
fair-share factor?*

1. **Explanation**: Fair Tree in four sentences. Each level's `level_fair_share` = normalized
   shares ÷ effective usage at that level (`inf` when no usage); siblings are ranked by it; a
   user's `fair_share` is its rank position in [0, 1] over all users; `usage_raw` decays with
   `PriorityDecayHalfLife` (7 d) and is in billing-TRES-seconds; `FairShareDampeningFactor` 1.
2. **Account treemap** of `usage_raw` (one hue, size = usage; label with share of total). In the
   example `acct_general` holds 87 %.
3. **Account table** (46 rows): account, shares raw and normalized, usage raw / normalized /
   effective, `level_fair_share`, users, users with usage, pending and running jobs, TRES
   run-minutes (cpu, gpu, mem) from `sshare_share_tres` kind `tres_run_mins`.
4. **Users of the selected account**: scatter `fair_share` vs `usage_effective` (log x) with
   pending-job count as marker size; table: user, shares, usage raw/norm/effective, level FS,
   `fair_share`, pending, running, partition-specific association rows if any (608 in the
   example). Link each user to Inspector/Queue.
5. **Users with pending jobs**: histogram of their `fair_share` and of their
   `fair_share_weighted` from sprio; a check that sprio's `fair_share_normalized` equals sshare's
   `fair_share` (true on all 1 937 joinable rows in the example; report mismatches).

Extracts: `sshare_accounts`, `sshare_users`, `sshare_tres`, `jobs` (counts), `sprio`.

### 5.7 QOS & Limits (`qos.html`)

*Question: which QOS exist, which limits do they carry, and who is at a limit?*

1. **QOS table** (157 rows): name, priority (and `qos_normalized` it yields), flags
   (`PARTITION_TIME_LIMIT`, `DENY_LIMIT`, `OVERRIDE_PARTITION_QOS`, `REQUIRED_RESERVATION`, …),
   usage factor, preempt mode and preempt list, grace time, `max_wall_s`, `max_jobs_per_user`,
   `max_submit_jobs_per_user`, `grp_jobs`, TRES limits as compact text, jobs using it (pending /
   running), partitions whose partition QOS it is.
2. **Where limits bind**: table of (QOS, limit, TRES) × (users at ≥ 90 % of the limit, users at
   100 %), computed by §6.4. Example: `p_normal` MaxTRESPerUser cpu 96, mem 386 GiB;
   `p_normal_gpu` gpu 2; `p_preempt` gpu 4 / cpu 1 024.
3. **Users vs limits** (selected QOS): bars of each user's running usage against the limit for
   cpu, mem, gpu, with their pending jobs blocked on a `QOSMax*` reason as a count.
4. **Partition → QOS matrix**: partitions as rows, allowed QOS as columns (`ALL` as a filled row),
   the partition's own QOS highlighted.
5. **Association limits**: the few associations with a non-unlimited `max_jobs`, `grp_jobs`,
   `max_submit_jobs`, `max_wall_s` or `GrpTRES`, with the user's running / pending counts.

Extracts: `qos`, `qos_tres_limits`, `assoc` (limited rows), `partitions`, `derived_usage_vs_limits`.

### 5.8 Nodes & Resources (`nodes.html`)

*Question: what capacity exists, what is unavailable and why, and why do idle nodes not absorb
the pending work?*

1. **State matrix**: base `state` × flag set, counts and CPUs (example: IDLE 387, MIXED 379,
   ALLOCATED 320, MIXED+PLANNED 105, UNKNOWN+NOT_RESPONDING 83, …).
2. **Capacity by GPU type**: for each `gpu:<model>` configured, allocated, free, and pending
   demand (§6.8) as grouped bars; a note for demand on the generic `gpu` type that cannot be
   assigned to a model. Example: l40s 354 configured, 311 allocated, 1 029 GPUs requested by
   988 pending jobs.
3. **Drained / down / not responding**: table with `reason`, `reason_user`, `reason_at` and age,
   partitions, GRES, CPUs lost; sorted by age.
4. **Idle but unused**: idle nodes (state IDLE, no flags) grouped by partition set, CPU/memory/GPU
   shape and features; beside each group, the count of pending jobs in those partitions that would
   fit on the configured shape (§6.6 run per node group) and the top reasons they are pending.
   Caption: an idle node with pending jobs that fit usually means a limit, a reservation, PLANNED
   state (backfill holding it for a scheduled job), or a feature mismatch; the site shows the
   candidates, not the cause.
5. **Reservations**: Gantt (one row per reservation, bar from `start_at` to `end_at`, capture
   time as a vertical line; ACTIVE vs INACTIVE as status colors), table with flags, node and core
   counts, partition, users/accounts, and node list; `MAINT`/`ALL_NODES` reservations flagged
   (example: `monthly_maint` over all 1 317 nodes from 2026-11-17).
6. **Node table**: every node with state, flags, partitions, CPUs total/alloc, memory
   total/alloc/free, GPUs cfg/used, features, reservation, load, reason; click → side panel with
   the jobs on it (from `squeue_job_node` kind `alloc`).

Extracts: `nodes` (+tres, gres, features, partitions), `reservations` (+nodes), `jobs`
(node lists and pending requests), `derived_capacity`, `derived_fit_groups`.

### 5.9 Recent History (`history.html`)

*Question: in the sacct window, how long did jobs wait, how did they end, and what did they use?*

1. **Window banner**: the `# window:` header (`now-1hours .. now` in the example), capture time,
   job and step counts; the caveat that jobs active in the window appear with their state at
   capture, so pending and running jobs are included and "completed" counts are not throughput
   over the window.
2. **Wait time** (`start_at − eligible_at`, started jobs only): box plots by partition (top 12),
   by QOS, by CPU bucket, by GPU type; table with median and p90 (example: median 593 s overall;
   `p_normal` 894 s / p90 9 826 s; `p_normal_gpu` p90 20 446 s).
3. **Outcomes**: states (COMPLETED, CANCELLED, TIMEOUT, FAILED, OUT_OF_MEMORY, PREEMPTED, …) by
   partition as stacked bars; exit codes table; TIMEOUT jobs vs their time limit; OOM jobs with
   `max_rss_bytes` vs requested memory.
4. **Requested vs allocated**: `sacct_job_tres` kind `req` vs `alloc` per TRES type.
5. **Memory efficiency** for finished jobs: `max_rss_bytes` (step max) over requested memory,
   histogram and table (recipe 11 of the store docs).
6. **Job table** for the window with a link to the Inspector when the job is also in squeue.

Extracts: `sacct_jobs`, `sacct_steps_summary`.

### 5.10 Configuration & Provenance (`config.html`)

1. **Scheduling settings pinned**: `PriorityType`, `PriorityWeight*`, `PriorityMaxAge`,
   `PriorityDecayHalfLife`, `PriorityCalcPeriod`, `PriorityFavorSmall`, `PriorityFlags`,
   `FairShareDampeningFactor`, `SchedulerType`, `SchedulerParameters` (split on commas into a
   table), `PreemptType`, `PreemptMode`, `PreemptParameters`, `PreemptExemptTime`,
   `AccountingStorageEnforce`, `EnforcePartLimits`, `SelectType`, `SelectTypeParameters`,
   `DefMemPerCPU`, `MaxJobCount`, `MaxArraySize`, `TopologyPlugin`, `GresTypes`.
2. **Full config**: searchable table of every `scontrol_config` row (section, key, value as
   printed, typed value when present), 237 rows in the example.
3. **Files**: `meta.source_file` with `file_id`, source, `captured_at`, Slurm version, exit
   status, ingest status, item count, warning; `meta.parse_issue` rows grouped by code with the
   store's explanation of each code (store §10); `meta.schema_version` rows; `meta.ingest_run`.
4. **How to read this site**: a short page-local copy of §4 conventions and the store's §11 rules.

Extracts: `config`, `files`, `manifest`.

---

## 6. Derived metrics and their SQL

All queries below ran against the example store and returned rows. They use the `latest_` views,
so they pick the newest usable file per source automatically. The builder may move them into the
Python build or compute some in the browser (the Inspector's fit check), but the definitions are
fixed here.

### 6.1 Rank in partition and reconstructed priority

```sql
SELECT cluster, job_id, partition, user_name, account, qos, priority,
       row_number() OVER (PARTITION BY cluster, partition ORDER BY priority DESC, job_id)
         AS rank_in_partition,
       count(*)     OVER (PARTITION BY cluster, partition) AS eligible_in_partition,
       age_weighted + assoc_weighted + fair_share_weighted + job_size_weighted
         + partition_weighted + qos_weighted + coalesce(site_weighted, 0) - nice
         AS reconstructed,
       priority - (age_weighted + assoc_weighted + fair_share_weighted + job_size_weighted
         + partition_weighted + qos_weighted + coalesce(site_weighted, 0) - nice) AS delta
FROM core.latest_sprio_priority
ORDER BY cluster, partition, rank_in_partition
```

Expect `delta` in {−2, −1, 0, 1} from Slurm's rounding. Flag |delta| > 2 in the table (three rows
in the example, where sprio and the controller evidently disagreed at capture).

### 6.2 Priority weights

```sql
SELECT key, value_printed, value_int, value_s, value_bool
FROM core.latest_scontrol_config
WHERE section = 'main' AND key LIKE 'Priority%'
ORDER BY key
```

`PriorityWeightTRES` prints `(null)` when unset; `PriorityFlags` may be NULL. Show
`value_printed` when the typed column is NULL.

### 6.3 Which factor separates jobs in a partition

```sql
SELECT partition, count(*) AS jobs,
       max(priority) - min(priority) AS priority_spread,
       round((max(fair_share_weighted) - min(fair_share_weighted)) * 1.0
             / nullif(max(priority) - min(priority), 0), 3) AS fair_share_share,
       round((max(age_weighted) - min(age_weighted)) * 1.0
             / nullif(max(priority) - min(priority), 0), 3) AS age_share,
       round((max(qos_weighted) - min(qos_weighted)) * 1.0
             / nullif(max(priority) - min(priority), 0), 3) AS qos_share,
       round((max(job_size_weighted) - min(job_size_weighted)) * 1.0
             / nullif(max(priority) - min(priority), 0), 3) AS job_size_share,
       round((max(nice) - min(nice)) * 1.0
             / nullif(max(priority) - min(priority), 0), 3) AS nice_share
FROM core.latest_sprio_priority
GROUP BY partition
HAVING count(*) >= 20
ORDER BY jobs DESC
```

Within one partition `partition_weighted` is constant, so it is omitted. Shares can exceed 1
when factors move against each other; say so in the caption.

### 6.4 Effective QOS and usage against `MaxTRESPerUser`

Rule, verified against the example: the limit that binds a job is the **partition QOS** of the
partition it listed, unless the job's own QOS carries `OVERRIDE_PARTITION_QOS`, in which case
the job's QOS binds. A running job's allocated TRES counts toward **both** its own QOS and its
partition's QOS. With this rule, "running usage + this job's request > limit" holds for 221 of
229 `QOSMaxCpuPerUserLimit` jobs and 386 of 620 `QOSMaxGRESPerUser` jobs, but only 30 of 444
`QOSMaxMemoryPerUser` jobs. A variant that does not charge a job's usage to the partition QOS when its own
QOS overrides it matched slightly worse (357 and 219), so the rule above stands; it does produce
fractions above 1 for users whose reservation-QOS jobs also count toward `p_normal_gpu`, and the
QOS page labels those rows. The site therefore shows the three numbers (usage, request, limit)
and lets the admin judge; it does not claim the arithmetic reproduces Slurm, and it states these
match rates in the QOS page's method note.

```sql
WITH qflags AS (
    SELECT qos, list_contains(flags, 'OVERRIDE_PARTITION_QOS') AS override
    FROM core.latest_sacctmgr_qos
), jp AS (                      -- every (job, listed partition) with its effective QOS
    SELECT j.file_id, j.job_ref, j.user_name, j.state, j.reason, j.qos AS job_qos,
           pp.partition, pt.qos AS part_qos,
           CASE WHEN qf.override THEN j.qos ELSE coalesce(pt.qos, j.qos) END AS eff_qos
    FROM core.latest_squeue_job AS j
    JOIN core.latest_squeue_job_partition AS pp USING (file_id, job_ref)
    LEFT JOIN core.latest_scontrol_partition AS pt ON pt.partition = pp.partition
    LEFT JOIN qflags AS qf ON qf.qos = j.qos
), req AS (                     -- a job's TRES (allocated for running, requested for pending)
    SELECT file_id, job_ref, tres_type, tres_name, sum(value) AS v
    FROM core.latest_squeue_job_tres WHERE kind = 'alloc'
    GROUP BY ALL
), usage AS (                   -- running usage charged to each QOS scope
    SELECT user_name, eff AS qos, tres_type, tres_name, sum(v) AS used
    FROM (SELECT DISTINCT jp.file_id, jp.job_ref, jp.user_name,
                 unnest([jp.job_qos, jp.part_qos]) AS eff
          FROM jp WHERE jp.state = 'RUNNING') AS s
    JOIN req USING (file_id, job_ref)
    WHERE eff IS NOT NULL
    GROUP BY ALL
), lim AS (
    SELECT q.qos, l.tres_type, l.tres_name, l.value AS lim, l.unit
    FROM core.latest_sacctmgr_qos AS q
    JOIN core.latest_sacctmgr_qos_tres_limit AS l USING (file_id, qos_id)
    WHERE l.limit_name = 'MaxTRESPerUser'
)
SELECT u.user_name, u.qos, u.tres_type, u.tres_name, u.used, l.lim, l.unit,
       round(u.used / l.lim, 3) AS fraction
FROM usage AS u
JOIN lim AS l USING (qos, tres_type, tres_name)
ORDER BY fraction DESC, u.user_name
```

For the Inspector, join the pending job's `req` row for the reason's TRES (`cpu`, `mem`, or
`gres`/`gpu`) and show `used + v` against `lim`. A model-specific limit (`gpu:h200`) is matched
on `tres_name` exactly; a generic `gpu` limit is matched by the job's generic `gpu` request.

### 6.5 Association limits and array throttles

```sql
-- associations with any job limit, and the user's running count
SELECT a.user_name, a.account, a.max_jobs, a.max_jobs_unlimited, a.grp_jobs, a.grp_jobs_unlimited,
       a.max_submit_jobs, a.max_submit_jobs_unlimited,
       count(j.job_ref) FILTER (WHERE j.state = 'RUNNING') AS running,
       count(j.job_ref) FILTER (WHERE j.state = 'PENDING') AS pending
FROM core.latest_sacctmgr_assoc AS a
LEFT JOIN core.latest_squeue_job AS j ON j.cluster = a.cluster AND j.assoc_id = a.assoc_id
WHERE NOT a.max_jobs_unlimited OR NOT a.grp_jobs_unlimited OR NOT a.max_submit_jobs_unlimited
GROUP BY ALL
ORDER BY running DESC
```

Note from the example: the one user behind all 279 `AssocMaxJobsLimit` rows has `grp_jobs = 5`
on the *user* association and 5 running jobs; `max_jobs` is unlimited. Show both columns.

```sql
-- array throttle: running tasks vs array_max_tasks on the collapsed record
SELECT c.cluster, c.job_id AS array_job_id, c.array_task_range, c.array_task_throttle,
       c.array_max_tasks,
       count(*) FILTER (WHERE q.state = 'RUNNING') AS running_tasks,
       count(*) FILTER (WHERE q.state = 'PENDING') AS pending_tasks
FROM core.latest_scontrol_job AS c
JOIN core.latest_squeue_job AS q ON q.cluster = c.cluster AND q.array_job_id = c.job_id
WHERE c.array_task_range IS NOT NULL
GROUP BY ALL
ORDER BY pending_tasks DESC
```

`array_max_tasks = 0` means no throttle (kept as printed, see store §14).

### 6.6 Can this job fit? (configured and free capacity per candidate node)

Run per pending job (Inspector) or per node group (Nodes page). Memory needed per node is
`memory_per_node_bytes`, else `memory_per_cpu_bytes × cpu_count / node_count`.

```sql
WITH job AS (
    SELECT c.cluster, c.job_id, c.cpu_count, c.node_count, c.features,
           coalesce(c.memory_per_node_bytes,
                    c.memory_per_cpu_bytes * c.cpu_count / greatest(c.node_count, 1))
             AS mem_per_node_needed
    FROM core.latest_scontrol_job AS c
    WHERE c.job_id = 1234567            -- the job under inspection
), gpu_req AS (
    SELECT t.job_id, t.tres_name, sum(t.value) AS gpus
    FROM core.latest_scontrol_job_tres AS t JOIN job USING (job_id)
    WHERE t.tres_type = 'gres' AND t.kind IN ('per_node', 'per_job')
    GROUP BY ALL
), cand AS (
    SELECT DISTINCT pn.partition, pn.node_name
    FROM core.latest_scontrol_job_partition AS jp JOIN job USING (job_id)
    JOIN core.latest_scontrol_partition_node AS pn ON pn.partition = jp.partition
)
SELECT cand.partition, count(*) AS candidates,
       count(*) FILTER (WHERE n.cpu_effective_count >= job.cpu_count
                          AND n.real_memory_bytes >= job.mem_per_node_needed) AS fits_configured,
       count(*) FILTER (WHERE n.cpu_effective_count >= job.cpu_count
                          AND n.real_memory_bytes >= job.mem_per_node_needed
                          AND n.state NOT IN ('DOWN', 'UNKNOWN')
                          AND NOT list_has_any(n.state_flags, ['DRAIN', 'NOT_RESPONDING', 'RESERVED'])
                          AND n.cpu_count - n.cpu_alloc_count >= job.cpu_count
                          AND n.real_memory_bytes - n.alloc_memory_bytes >= job.mem_per_node_needed)
         AS free_now
FROM job, cand
JOIN core.latest_scontrol_node AS n ON n.cluster = job.cluster AND n.node_name = cand.node_name
GROUP BY ALL
```

GPU: join `scontrol_node_tres` kind `cfg` (and `scontrol_node_gres` kind `used`) on
`tres_name` for each `gpu_req` row and require `cfg ≥ gpus` (configured) and `cfg − used ≥ gpus`
(free). Features: support `a`, `a&b`, `a|b` and `[a|b]` against `scontrol_node_feature` kind
`active`; for any other expression mark the check "not evaluated" and show the expression.
State the caveats of §5.3 item 10 next to every result.

### 6.7 Capacity classes

```sql
SELECT CASE WHEN state IN ('DOWN', 'UNKNOWN')
              OR list_has_any(state_flags, ['DRAIN', 'NOT_RESPONDING']) THEN 'unavailable'
            ELSE 'usable' END AS class,
       count(*) AS nodes, sum(cpu_count) AS cpus, sum(cpu_alloc_count) AS cpus_allocated,
       sum(real_memory_bytes) AS mem_bytes, sum(alloc_memory_bytes) AS mem_allocated_bytes
FROM core.latest_scontrol_node
GROUP BY 1
```

Allocated = `cpu_alloc_count` / `alloc_memory_bytes` / gres `alloc` on usable nodes; available =
usable − allocated; unavailable = everything on unavailable nodes. Nodes with `RESERVED` or
`PLANNED` flags are usable but shown as a hatched sub-segment of "available" with their own
count. GPUs use `scontrol_node_tres` kinds `cfg` and `alloc` with `tres_type = 'gres'`.

### 6.8 GPU supply vs pending demand by type

```sql
WITH cfg AS (
    SELECT tres_name, sum(value) AS configured FROM core.latest_scontrol_node_tres
    WHERE kind = 'cfg' AND tres_type = 'gres' AND tres_name LIKE 'gpu:%' GROUP BY 1
), alloc AS (
    SELECT tres_name, sum(value) AS allocated FROM core.latest_scontrol_node_tres
    WHERE kind = 'alloc' AND tres_type = 'gres' AND tres_name LIKE 'gpu:%' GROUP BY 1
), demand AS (
    SELECT t.tres_name,
           sum(CASE t.kind WHEN 'per_node' THEN t.value * coalesce(c.node_count, 1)
                           WHEN 'per_task' THEN t.value * coalesce(c.task_count, 1)
                           ELSE t.value END) AS pending_gpus,
           count(DISTINCT c.job_id) AS pending_jobs
    FROM core.latest_scontrol_job AS c
    JOIN core.latest_scontrol_job_tres AS t USING (file_id, job_id)
    WHERE c.state = 'PENDING' AND t.tres_type = 'gres' AND t.kind IN ('per_job', 'per_node', 'per_task')
    GROUP BY 1
)
SELECT coalesce(cfg.tres_name, demand.tres_name) AS gpu_type,
       cfg.configured, alloc.allocated, cfg.configured - coalesce(alloc.allocated, 0) AS free,
       demand.pending_gpus, demand.pending_jobs
FROM cfg FULL JOIN alloc USING (tres_name) FULL JOIN demand USING (tres_name)
ORDER BY configured DESC NULLS LAST
```

Pending demand is taken from scontrol-job because squeue has no `per_node` list. Demand on the
generic type `gpu` (405 GPUs over 334 jobs in the example) is shown as its own row with the note
that it can be satisfied by any model.

### 6.9 Per-partition free resources

```sql
SELECT pn.partition, count(*) AS nodes,
       count(*) FILTER (WHERE n.state = 'IDLE' AND n.state_flags = []) AS idle_clean,
       sum(n.cpu_count - n.cpu_alloc_count)
         FILTER (WHERE n.state NOT IN ('DOWN', 'UNKNOWN')
                   AND NOT list_has_any(n.state_flags, ['DRAIN', 'NOT_RESPONDING'])) AS free_cpus,
       sum(n.cpu_count) AS cpus
FROM core.latest_scontrol_partition_node AS pn
JOIN core.latest_scontrol_node AS n ON n.cluster = pn.cluster AND n.node_name = pn.node_name
GROUP BY 1
ORDER BY free_cpus DESC
```

### 6.10 Wait time in the sacct window

```sql
SELECT partition, count(*) AS jobs,
       median(epoch(start_at) - epoch(eligible_at))::BIGINT AS median_wait_s,
       quantile_cont(epoch(start_at) - epoch(eligible_at), 0.9)::BIGINT AS p90_wait_s
FROM core.sacct_job_dedup
WHERE start_at IS NOT NULL AND eligible_at IS NOT NULL AND start_at >= eligible_at
GROUP BY 1
ORDER BY jobs DESC
```

### 6.11 Dependencies with target state

```sql
SELECT d.job_ref, d.dep_type, d.target_job_ref, d.target_all_tasks, d.delay_s, d.dep_state,
       t.state AS target_state, t.reason AS target_reason
FROM core.latest_squeue_job_dependency AS d
LEFT JOIN core.latest_squeue_job AS t ON t.cluster = d.cluster AND t.job_ref = d.target_job_ref
ORDER BY d.job_ref, d.ord
```

A target absent from squeue has `target_state` NULL: finished and purged, or never existed.

### 6.12 Joining the two job sources for the `jobs` extract

```sql
SELECT q.*,                                                  -- squeue fields
       coalesce(c.job_id, cc.job_id)              AS sc_job_id,  -- scontrol fields, prefixed, never blended
       coalesce(c.state, cc.state)                AS sc_state,
       coalesce(c.state_flags, cc.state_flags)    AS sc_state_flags,
       coalesce(c.reason, cc.reason)              AS sc_reason,
       coalesce(c.state_description, cc.state_description) AS sc_state_description,
       coalesce(c.is_held, cc.is_held)            AS sc_is_held,
       coalesce(c.flags, cc.flags)                AS sc_flags,
       coalesce(c.start_at, cc.start_at)          AS sc_start_at,
       coalesce(c.last_sched_eval_at, cc.last_sched_eval_at) AS sc_last_sched_eval_at,
       cc.array_task_range                        AS sc_array_task_range,
       coalesce(c.array_max_tasks, cc.array_max_tasks) AS sc_array_max_tasks,
       coalesce(c.memory_per_node_bytes, cc.memory_per_node_bytes) AS sc_memory_per_node_bytes,
       coalesce(c.memory_per_cpu_bytes, cc.memory_per_cpu_bytes)   AS sc_memory_per_cpu_bytes,
       c.job_id IS NULL AND cc.job_id IS NOT NULL AS sc_is_collapsed_record
FROM core.latest_squeue_job AS q
LEFT JOIN core.latest_scontrol_job AS c                      -- direct record, same job_ref
       ON c.cluster = q.cluster AND c.job_ref = q.job_ref
LEFT JOIN core.latest_scontrol_job AS cc                     -- collapsed array record, only when no direct one
       ON cc.cluster = q.cluster AND cc.job_id = q.array_job_id
      AND cc.array_task_range IS NOT NULL AND c.job_id IS NULL
```

Every squeue row finds exactly one record this way in the example (15 798 rows: 10 784 direct,
5 014 via the collapsed array record). The second join is guarded by `c.job_id IS NULL`; a single
`OR` join would duplicate running array tasks, which match both ways. The extract keeps the two sources as labelled field groups; the UI shows which
record the scontrol fields came from.

**Caveats to print next to derived numbers.** They are the site's arithmetic on a snapshot
whose files are seconds apart; limits Slurm enforces that are not in the store (`GrpTRESRunMins`
accounting, licenses, topology, reservation access rules) are not checked; start estimates are
Slurm's own backfill estimates and exist for a minority of pending jobs (1 244 of 5 941 in the
example).

---

## 7. Extracts: data files and their sources

| Extract (`data/<name>.js`) | Source views | Grain | Keys / notes | Consumers |
|---|---|---|---|---|
| `manifest` | `meta.bundle`, `meta.schema_version`, `meta.source_file` | 1 | cluster, versions, capture window, counts, sizes, build time, Plotly version | all |
| `files` | `meta.source_file`, `meta.parse_issue`, `meta.header_line`, `meta.ingest_run` | file / issue | recipe 13 | Overview, Config |
| `config` | `latest_scontrol_config` | setting | section, key; typed values; `SchedulerParameters` split | Overview, Priority, Config |
| `jobs` | `latest_squeue_job` ⟗ `latest_scontrol_job` (§6.12) + children folded in: `squeue_job_tres`, `squeue_job_partition`, `squeue_job_dependency`, `squeue_job_node` (alloc, req, exc, sched), `scontrol_job_tres` (req, per_node), `scontrol_job_allocation`, `scontrol_job_priority_by_partition` | job / array task | `job_ref`; children as arrays on the record | Overview, Inspector, Queue, Partitions, Nodes |
| `sprio` | `latest_sprio_priority` + §6.1 | job × partition | `job_id`, `partition`; rank, reconstructed, delta | Priority, Inspector, Partitions |
| `sshare_accounts` | `latest_sshare_share` (user_name IS NULL) + `_tres` | account row | `assoc_id`, `account`, `depth`, `parent_account` | Fair share, Inspector |
| `sshare_users` | `latest_sshare_share` (user_name IS NOT NULL) | user row | `assoc_id`; includes partition-specific rows | Fair share, Inspector |
| `assoc` | `latest_sacctmgr_assoc` + `_qos` + `_tres_limit` | association | `assoc_id`; only limited rows need the full limit set | QOS, Inspector |
| `qos` | `latest_sacctmgr_qos` + `_preempt` + `_tres_limit` | QOS | `qos_id`, `qos` | QOS, Priority, Inspector, Partitions |
| `partitions` | `latest_scontrol_partition` + `_access`, `_node`, `_tres` | partition | `partition`; node list as array; allowed-QOS list; §6.9 numbers | Overview, Partitions, QOS, Inspector |
| `nodes` | `latest_scontrol_node` + `_tres`, `_gres`, `_feature`, `_partition` | node | `node_name` | Nodes, Partitions, Inspector |
| `reservations` | `latest_scontrol_reservation` + `_node`, `_access`, `_tres` | reservation | `reservation` (recipe 12) | Nodes, Partitions, Inspector |
| `sacct_jobs` | `sacct_job_dedup` + `sacct_job_tres` (req, alloc) | job / task | `job_ref`, `submit_at`; wait = start − eligible | History, Inspector |
| `sacct_steps_summary` | `sacct_step_dedup` | per job: max of step `max_rss_bytes`, sum `total_cpu_s`, step count, worst exit | `job_ref` | History, Inspector |
| `derived_usage_vs_limits` | §6.4, §6.5 | (user, qos, tres) and (assoc) | | QOS, Inspector |
| `derived_array` | §6.5 | array | `array_job_id` | Inspector, Queue |
| `derived_capacity` | §6.7, §6.8 | class × resource; gpu type | | Overview, Nodes |
| `derived_fit_groups` | §6.6 per idle-node shape group | node group | | Nodes |

The Inspector's per-job fit check (§6.6) is computed in the browser from `nodes` and
`partitions` when the admin opens a job; the build precomputes it only for the idle-node groups.

Store recipes to reuse directly: 2 (pending by partition and reason), 5 (factors per partition),
6 (weights), 7 (node resources), 8 (node counts both ways, as a build check), 9 (drained nodes),
10 (a user's association, shares and limits), 11 (step memory), 12 (reservations), 13 (files and
issues), 14 (catalog at run time).

---

## 8. Visual design

Before writing any chart code, the builder loads the `dataviz` skill and follows its procedure:
pick the form from the data's job; assign color by job (identity, magnitude, polarity, status);
run `scripts/validate_palette.js` on the categorical palette for light and dark surfaces; apply
the mark specs (thin marks, 2 px gaps between stacked segments, direct labels only where they
help); ship hover tooltips on every chart; keep a legend for ≥ 2 series and a table view for
every chart; dark mode uses its own validated steps, not an inverted light palette. One axis per
chart; two measures of different scale are two charts.

Fixed categorical orders, identical on every page (the palette's hue order is assigned to these
positions and never cycled):

- **Job states:** PENDING, RUNNING, COMPLETING, COMPLETED, CANCELLED, FAILED, TIMEOUT,
  OUT_OF_MEMORY, PREEMPTED, other (fold RESV_DEL_HOLD, REQUEUED, … into "other" in charts; tables
  show the word).
- **Priority factors:** partition, qos, fair_share, age, job_size, assoc, site; `nice` is drawn
  as a negative segment in a neutral gray, never in a factor hue.
- **Capacity classes (status palette):** allocated = serious, available = good, unavailable =
  critical, planned/reserved = warning (hatched). Status colors are never reused for series.
- **Pending reasons:** by frequency in the snapshot, first eight get hues, the rest fold into
  "Other"; the mapping is computed once at build time and stored in the manifest so every page
  agrees.
- **GPU types:** by configured count, same rule (eight hues then "Other").

Sequential (one hue, light→dark) for heatmaps and treemaps; the pending-time scale is sequential,
not diverging. Text is never colored by series. Every chart has a title that states the filter in
force ("Pending jobs in p_normal by reason, squeue 03:46:58 UTC").

Layout: a top navbar with the ten pages, the cluster name and the capture time; a filter row
above the charts on pages that have filters; cards with one chart and its table; the earlier
generated prototype site (navbar, tabs, cards,
`sv-table`, muted provenance lines) is an acceptable visual starting point for `site.css`.

---

## 9. Build, verification and acceptance

**Build.**
```
uv run --with duckdb --with jinja2 python build_site.py input_example_01/cnh_store.duckdb site/
```
The build must complete on the example store in under two minutes and must not write anything
outside `site/`.

**Automated checks the build prints** (fail the build on the first three):

1. Schema version read; major is 1; version string recorded.
2. Every `latest_` view used has rows for every source present in `meta.source_file`; sources
   absent are listed and the affected pages marked degraded.
3. Row counts per extract vs `meta.source_file.item_count` for the parent tables (squeue, sprio,
   sshare, nodes, partitions, reservations, QOS, assoc, scontrol-job).
4. sprio reconstruction: histogram of `delta` (§6.1); expect |delta| ≤ 2 for > 99 % of rows.
5. Priority agreement: squeue `priority` = scontrol-job `priority` for every plain job joinable
   on `job_id`; sprio `priority` = `scontrol_job_priority_by_partition.priority` on every
   joinable (job_id, partition).
6. Fair share agreement: sprio `fair_share_normalized` = sshare `fair_share` via `assoc_id`.
7. Partition node counts from both sides agree (store recipe 8).
8. Every squeue row found a scontrol record directly or via its array (§6.12); count of each.
9. Output sizes per file and total; warn above 40 MB.

**Manual acceptance (checklist for the builder, performed in a browser from `file://`).**

- Overview: tiles, four charts and tables render; capture times match `meta.source_file`.
- Priority Explorer: choose `p_normal`; top job's stacked bar sums to its priority within 2;
  "what separates jobs" shows fair share as the largest share; filter by a user narrows table
  and charts together; a job link opens the Inspector on that job.
- Job Inspector: open one job for each reason in the reason→evidence table (the example has
  all of Priority, Resources, QOSMax{Cpu,Memory,GRES}PerUser, AssocMaxJobsLimit,
  JobArrayTaskLimit, Dependency, JobHeldUser, BeginTime, ReqNodeNotAvail, NULL); the right
  sections open; a pending array task (`N_k`) shows its collapsed record and throttle; a
  multi-partition job shows one priority row per partition; a running job shows its allocation
  per node; sources' capture times appear in each section.
- Queue Explorer: partition × reason heatmap renders; switching measure to GPUs changes values;
  CSV export of a filtered set opens in a spreadsheet with correct units in headers.
- Partitions: tier diagram shows six tiers with REQUEUE partitions marked; selecting
  `p_preempt` shows 677 nodes and its overlap with `p_normal`.
- Fair Share: treemap shows `acct_general` ≈ 87 %; selecting it lists its users; the
  sprio-vs-sshare check reports zero mismatches.
- QOS: `p_normal` shows cpu 96 / mem limit; "users at ≥ 90 %" lists users; matrix shows
  `ALL` for `p_normal*`.
- Nodes: GPU supply/demand shows l40s and h200 oversubscribed by pending demand; drained table
  lists reasons with ages; reservation Gantt shows `monthly_maint` INACTIVE in the future.
- History: wait-time box plots render; window banner shows `now-1hours .. now`.
- Config: `PriorityWeightQOS` 2 000 000 pinned; full table searchable; files table lists 11 files
  with status ok.
- Time toggle switches every timestamp on the page; dark mode renders with the dark palette.
- Open the site in Chrome, Safari and Firefox from `file://`: no console errors, no network
  requests.

**Degradation tests.** Build from a store with (a) no sprio file (simulate by a copy of the
store with that `meta.source_file` row's `ingest_status` set to `failed` in a scratch copy, or a
bundle lacking the file): the Priority Explorer renders its "source absent" state and the
Inspector omits section 5 with a note; (b) a `partial` file: the issues are listed and the pages
still build; (c) an idle cluster (empty squeue): every page renders zeros, no division by zero.

---

## 10. Open questions and extensions

- **Time zone default.** The design shows UTC by default with a toggle. If admins always think
  in one zone, pass `--tz` at build and default the toggle to it.
- **DuckDB-WASM explorer.** An ad-hoc SQL page over the extracts would be useful. It is deferred
  because the store is DuckDB 2.0 storage (format version 999) and DuckDB-WASM releases lag the
  native engine; writing the extracts additionally as Parquet would let a future WASM page read
  them regardless of the store's version. A WASM page also needs a local HTTP server
  (`python -m http.server`), which breaks the pure `file://` promise; keep it optional.
- **Multi-snapshot.** The store holds one snapshot by design. If a later version compares two
  builds (what changed in the queue, which jobs started, wait-time trends), the `jobs` extract's
  `job_ref` + `submit_at` identity and the per-page URL-hash state are the hooks to build on.
- **Memory-limit arithmetic.** §6.4 reproduces Slurm's CPU and GPU per-user limits well but not
  the memory limit (30 of 444). Investigate whether Slurm counts memory from `DefMemPerCPU`-
  derived requests or includes a different job set before presenting memory limit checks as
  anything more than three numbers side by side.
- **Heterogeneous jobs** (`N+M`) are untested on real data (store §14); the Inspector should
  show `het_job_id` and offset when present and not assume anything else.
- **Reason text variants.** The reason column is Slurm's code word; new Slurm releases add codes.
  The reason→evidence map falls through to "show `reason_printed` and `state_description`" for
  anything unknown, so a new code degrades gracefully.
