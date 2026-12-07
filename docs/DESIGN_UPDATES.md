# Design and builder updates: dated log

This log records every place where the built site departs from, extends, or corrects
`docs/SITE_DESIGN.md` (the specification) and `docs/BUILDER_PROMPT.md` (the build brief), in the
order the changes were made. Each entry says what changed, which part of the design it amends, why,
how it was implemented, and how it was verified. The design document itself is left as written; this
file is the amendment record. Section numbers (§) refer to `SITE_DESIGN.md`.

Store used throughout: `input_example_01/cnh_store.duckdb` (schema 1.6, cluster `cluster1`, Slurm 26.05.4,
eleven files captured 2026-11-14 03:46:58 – 03:47:17 UTC).

---

## 2026-11-20 — Initial build

### Scope delivered

All ten pages of §3.2 / §5, the `data/*.js` extracts of §7, `build_site.py` with the §9 automated checks,
`tests/test_build.py` (12 tests including the three §9 degradation cases), `README.md`, and
`vendor/plotly.min.js` (plotly.js 4.1.1, taken from the `plotly` Python package; version recorded in
`manifest.json`). Build time about 3 s; output 25.4 MiB, under the §3.4 budget of 40 MB.

### Amendments to the design made during the initial build

**A1. §6.4 limit join made NULL-safe (correction).**
The §6.4 SQL joins usage to limits with `USING (qos, tres_type, tres_name)`. `tres_name` is NULL for the
cpu and mem limits, and SQL `USING` never matches NULL to NULL, so as written the query can only ever
return GPU limits; the QOS page showed no cpu or mem rows and "users at ≥ 90 %" was empty for
`p_normal`. The one join condition was changed to
`l.tres_name IS NOT DISTINCT FROM u.tres_name`. Everything else in §6.4 is as written. With the fix the
design's own quoted match rates reproduce exactly: usage + request > limit for 221 of 229
`QOSMaxCpuPerUserLimit` jobs, 386 of 620 `QOSMaxGRESPerUser`, 30 of 444 `QOSMaxMemoryPerUser`. The
QOS page prints these rates in its method note.

**A2. §6.6 kept literally, flagged in the UI (no change to the definition).**
The fit check compares the job's total `cpu_count` with each node's `CPUEfctv` and free CPUs, also for
multi-node jobs, exactly as §6.6 writes it. This is conservative for multi-node jobs. The Inspector's
section 10 says so next to every result rather than silently dividing by node count.

**A3. Column-oriented data files (§3.2 shape).**
§3.2 specifies `window.SLURMSNAP.<name> = [...]` as a plain JSON literal. Plain row objects came to
107 MB for the example store (jobs.js alone 61 MB), far over the 40 MB budget, because the ~130 column
names were repeated 15 798 times. Extracts with 200 rows or more are now written as one assignment of
the form `window.SLURMSNAP.<name> = SLURMSNAP.decode({...})`, where the payload is column-oriented
(dense, sparse `{i, v}` or dictionary-coded `{d, v}` per column, whichever is smallest) and `decode`
in `assets/site.js` rebuilds the array of row objects at load. The public shape the page scripts see
is unchanged (an array of objects). `site.js` therefore loads before the data files (§3.2 listed it
after). `build_site.decode_columnar` mirrors the decoder for the tests. Result: jobs.js 12.6 MB,
total 25.4 MiB.

**A4. Extract trimming for size (§7).**
- `sacct_jobs`: `submit_line` and `work_dir` omitted (the Inspector shows squeue's command and
  work directory; the History page does not need them).
- `jobs`: the controller (`sc_`) field group is a curated set of fields that add to squeue's
  (state, flags, reason, is_held, priority, timestamps, start estimate, array range/throttle/max tasks,
  memory per node/CPU, request sizes, features, submit_line, gres_detail, allocation fields, exit codes,
  `tres_per_node_printed`); same-meaning duplicates of squeue columns (paths, printed lists, identity) are
  left to the squeue record. Pending tasks of a not-yet-split array carry the collapsed record's fields
  and are marked `sc_is_collapsed_record`.
- `sshare_users`: no per-user TRES rows (the example has 433 529 rows per TRES kind). Accounts keep
  `GrpTRESRaw` and `TRESRunMins` for cpu, mem, node, billing and gpu.
- `assoc`: limits are folded into a `lim` object (`"inf"` when the `_unlimited` partner is true,
  absent when not set); the allowed-QOS list is kept only for associations that carry a limit;
  `lineage` dropped.
- All DOUBLE values that are integral are written as integers; other doubles to 7 significant digits.

**A5. Two extra aggregate extracts (§7 additions).**
`derived_queue_summary` (state and reason counts, user counts, oldest waits, per-partition pending/running)
and `derived_partition_queue` (per listed partition: pending by reason, running and pending by user, running
CPUs by user). They let the Overview and Partitions pages avoid loading the 12 MB `jobs.js`, as §5.1/§5.5
intend ("jobs (aggregates only)").

**A6. Who-has-a-row counts (§5.2 item 3).**
Computed at build time into `derived_rank.with_without` (pending squeue rows with / without an sprio row
per reason), joining sprio to squeue on `job_id`. Note from the store: in this Slurm version pending array
tasks that have been split carry their own `job_id`, so the join is on `squeue_job.job_id` directly.

**A7. Builder checks (§9) as printed.**
Checks 1–3 are fatal. Check 6 (fair-share agreement) joins sprio → squeue (distinct `job_id`, `assoc_id`)
→ sshare: 4 362 of 4 362 joinable rows agree. The design quotes 1 937 joinable rows; no join reproducing
that number was found. Treemap share uses root `usage_raw` as the total (87.2 % for `acct_general`,
matching the design's ≈ 87 %; the depth-1 sum would give 88.0 %).

**A8. Browser verification method (§9 manual checklist).**
Run headlessly with Playwright: Chrome via the installed browser (`channel="chrome"`), plus the
Playwright Firefox and WebKit engines; light and dark colour schemes; console errors and non-`file://`
requests counted (zero on every page). The Safari application itself was not driven.

---

## 2026-11-21 — Priority Explorer layout and chart-state fix

**B1. "Who has a row" panel compacted (§5.2 item 3, layout).**
The reason-by-reason table sat between the filter row and the weighted-factors chart, so after choosing
a filter the result was below the fold. It is now a one-line collapsed `<details>` strip placed *after*
the weighted-factors card, with the three counts in its summary line and the table inside.

**B2. Stale Plotly state after an empty filter result (bug, all pages).**
When a filter produced zero rows the chart element was replaced by a text message, but the element kept
Plotly's internal state; every later `Plotly.react` on it then drew nothing (the "top 40 of 59 rows" card
showing "no sprio rows match"). `SV.plot` now purges stale state when the element has no plot container,
and `SV.emptyChart` purges before writing its message. The fix is in `site.js`, so it covers every chart.
The empty message also names the filters in force.

---

## 2026-11-21 — Weighted-factors chart controls (§5.2 item 4 extensions)

**C1. Fixed x axis toggle.** An `auto | fixed` toggle beside the chart title. Fixed pins the axis to
`[0, roundUp(max priority in the whole snapshot)]`, where `roundUp` rounds up to the next two-digit round
number (steps of half a decade: 533 861 → 550 000; 601 000 → 650 000). It does not change with filters.
Negative `nice` segments are clipped at 0 in fixed mode (the note beside the toggle says so; the table
keeps the values). A first version extended the axis to cover the largest negative nice; removed on
request. Persisted in `localStorage` and in the URL hash as `axis=fixed`.

**C2. Priority cutoff markers.** Vertical markers at the lowest-25 %, median (solid), lowest-75 %, 90 %
and 95 % points of a selectable set of priorities: the selected partition's whole eligible set (default),
the filtered rows, or all sprio rows in the snapshot. Labels are staggered over three rows; a text line
prints the five values and the row count; hash key `stats=`.

**C3. Y-range pinned to the category count.** With Top N = 500 the chart showed large empty bands at
both ends: Plotly pads a category axis around the thin "printed priority" scatter markers, and with 500
categories the padding grew to ~27 rows each side. The y range is now set to exactly `[N − 0.5, −0.5]`.

**C4. Top / bottom N and stride.** The single "Top N" input became three controls: `top N | bottom N`,
`N` (1–5000), and `stride` (keep every k-th of the selected rows). Bars are always drawn highest first.
The stride anchors at the extreme row, so the single highest (top) or lowest (bottom) priority is always
shown. Title and table state the selection ("bottom 90, every 3rd row (30 shown) of 1574 sprio rows").
Hash keys `end=`, `topn=`, `stride=` (defaults omitted).

---

## 2026-11-21 — Fair Share users chart (§5.6 item 4 extensions and corrections)

**D1. Axis titles were missing on every chart (bug, all pages).**
plotly.js 4 silently ignores an axis `title` given as a plain string (the design's Plotly default
config in §3.3 predates this). `SV.layout` now normalises every `xaxis*/yaxis*` title to `{text}`.
Axis labels appeared on all charts as a result.

**D2. Plain-English labelling and help panel.** Axis titles: "Recent share of the cluster's usage,
log scale (sshare usage_effective) → heavier users to the right" and "Fair-share factor (sshare
fair_share), 0 worst – 1 best ↑". A "? What am I looking at" button opens a "How to read this chart"
panel explaining each dot, both axes (including why the x scale is logarithmic and what "1n" means),
what the factor is worth in priority points on this cluster (× PriorityWeightFairShare), why the dots
form a downward staircase, and why one account's users occupy a narrow band of the cluster-wide ranking.
Half-life is quoted in days.

**D3. Highlighted user drawn on top.** The highlighted user was in the same trace as the other
10 615 dots and was buried under larger neighbours. It is now a separate orange diamond trace drawn last,
with a dark outline, a name label, a callout annotation (fair_share, usage, counted jobs) and a legend
entry; the user's row is moved to the top of the table. A note appears if the user is not among the
rows shown.

**D4. Filters that drive chart and table together.** The sshare `partition` column (now labelled
"partition-specific sshare row", with a hover explanation) marks the few partition-specific associations
and is not where a user's jobs run, which is what a reader filtering by partition expects. A filter row
above the chart now offers:
- *Users with jobs in partition …* and *… with QOS …*, combined on the same squeue job;
- *Users*: all / with any job / with pending jobs / with running jobs;
- *Jobs counted*: running and pending / only running / only pending (which jobs feed the y measures and
  the dot size);
- *Y axis*: fair_share (default), jobs counted, CPUs requested, memory requested (GiB, squeue MinMemory ×
  nodes), GPUs requested, nodes requested, job length as time-limit sum and mean (hours; unlimited counts
  0), CPU·hours (Σ CPUs × limit), CPU·GiB·hours (Σ limit × CPUs × GiB), pending hours; plus a *log y*
  checkbox (the title reports how many users at 0 the log scale hides).
The chart shows exactly the rows of the table, so the table's column filters narrow the chart too
(`SV.table` gained an `onRender` hook). The chosen measure is added as a table column. Hash keys
`fp=`, `fq=`, `fj=`, `fv=`, `fy=`, `fl=`.

**D5. New extract `derived_user_jobs` (§7 addition).** Per user × listed partition × job QOS × state:
a vector of ten sums (jobs, CPUs, memory bytes, GPUs, nodes, time-limit seconds, CPU·hours,
CPU·GiB·hours, pending seconds, unlimited-count) in two forms: `f` = full job values, used when one
partition is selected; `w` = each job's values divided by the number of partitions it lists, used when
summing over all partitions so a multi-partition job counts once. 141 KB. Replaces the earlier
`derived_partition_queue`-based user→partition lookup on this page.

---

## 2026-11-21 — Nodes page and Inspector navigation

**E1. Node detail card (§5.8 item 6).** A node link (`nodes.html#n=<node>`) used to open a floating
side panel over the right edge of the full Nodes page, which read as noise. It now renders a node-detail
card at the top of the page: state pill, source and capture time, four tiles (CPUs, memory, GPUs, jobs
on the node), partitions, reason with age, reservation and other reservations listing the node,
features, CfgTRES/AllocTRES, Gres, boot/slurmd/last-busy times, hardware layout, and the table of jobs
on the node with per-node CPUs and memory from `scontrol_job_allocation`. The node table at the bottom is
filtered to the node while the card is open; "× close, show all nodes" clears it.

**E2. Partition visible on the Inspector immediately (§5.3).** The partition only appeared in section 5,
which is collapsed for running jobs. It is now in a summary line under the job title (partition · QOS ·
user · account · nodes), in the verdict line for running jobs ("running in partition P on nodes …"), and
as a "partition(s)" row in the Identity section with a link to section 5. Pending multi-partition jobs
list all partitions with a note that none is assigned yet.

---

## 2026-11-21 — Waiting time since eligible (§4 "Time", §5.2, §5.3, §5.4, §5.1 correction)

**F1. Finding.** squeue's `PendingTime` (store column `pending_s`), which the design's pages used as
"pending time", equals capture − `submit_at` on all 10 660 pending rows of the example. 1 308 of them
became eligible more than a minute after submission (dependencies, array throttles, begin times), 3 027
have no `eligible_at` (held or dependency jobs) and 91 have an `eligible_at` in the future.

**F2. New site-derived field.** `eligible_wait_s`: for a pending job `max(0, captured_at − eligible_at)`;
for a job that has started `max(0, start_at − eligible_at)` (squeue's PendingTime likewise stops at start:
it equals start − submit on every started row of the example); NULL when `eligible_at` is NULL. Plus
`eligible_in_future`. On every `jobs` row and as `q_eligible_wait_s` on every sprio row. *Correction
2026-11-21:* the first version used capture − eligible_at for every state, so running jobs showed a "wait"
that included their run time and exceeded the since-submit figure. Labelled everywhere as site arithmetic; squeue's since-submit figure stays alongside as
"since submit (PendingTime)".

**F3. Where it is used.** Priority Explorer: scatter x axis and its per-reason table (both medians);
full table (both columns). Queue Explorer: box plots (jobs without an eligible time excluded, caption
says so), table (both), pivot measure "waiting-time sum" (eligible, falling back to since-submit when
NULL) and a separate "since submit" measure, default job-table column. Inspector: timeline text shows
both, flags an eligible time in the future; pick list shows both. Partitions: eligible queue shows both.
Overview: tile renamed "Longest wait since eligible", with the oldest since-submit value and the count of
pending jobs without an eligible time beneath. `derived_queue_summary` gained
`oldest_eligible_wait_s`, `oldest_eligible_job`, `pending_without_eligible`.

---

---

## 2026-11-21 — Multi-value filters (§5.2 item 2, §5.4 item 1)

**G1. Picker component.** `SV.multiPick` in `site.js`: a box holding removable chips plus a type-ahead
input backed by a `<datalist>` of the known values with their row counts. Enter or choosing a suggestion
adds a chip; × or Backspace on an empty input removes one; an empty box means "any". A chip containing
`*` is a wildcard (`p_*` matches every value starting with `p_`, case-insensitive). Values inside a box
combine with OR, boxes with AND. `SV.multiMatch(selected, value)` is the shared predicate. A ▾ button opens a
choice list: every value with its row count as checkboxes, a search field (Enter adds the typed text), "none",
and ✕/Escape/outside click to close; the list keeps its scroll position while ticking.

*Correction (same day):* the pickers were first placed inside the filter row's `<label>` elements. A click on
text inside such a label activates the label's first labelable control, which was the first chip's × button,
so the first selection silently disappeared when a menu item's text, the menu header or a chip's text was
clicked. The pickers now sit in plain `<div class="field">` wrappers.

**G2. Priority Explorer.** Partition, user, account, QOS and reason are now multi-value. With several
partitions selected, the stacked bars carry an `@partition` suffix, the "what separates jobs" panel and the
cutoff markers use the union of the selected partitions' eligible sets (and the panel notes that the
partition factor then varies too), and titles list the values joined by `|`. Hash keys are unchanged
(`partition=`, `user=`, `account=`, `qos=`, `reason=`) with comma-separated values; an explicitly emptied
partition box is written as `partition=~all` so "all partitions" survives a reload (the default with no
hash remains the busiest partition). Clear resets every box to that default state.

**G3. Queue Explorer.** The same five filters became multi-value with the same semantics; a job listing
several partitions matches when any listed partition matches. The reason filter applies to pending jobs
only, as before.

---

## 2026-11-21 — Chip pickers in every table's filter row (§3.3 table helper)

**H1. Column filters.** The shared table helper `SV.table` now gives every non-numeric column (strings,
lists such as listed partitions or flags, booleans) a compact chip picker in the filter row: ▾ opens a
searchable checkbox list of the column's distinct values with row counts, chips combine with OR, `*`
wildcards work, and a list-valued cell matches when any element matches. Numeric, byte, duration and
timestamp columns keep the text box with `>`, `<`, `=`. A column can force either with
`filter: "pick" | "text"`. No cardinality limit (the list draws at most 400 items and the search field
narrows it). The toolbar prints the active filters ("filters: preempt mode ∈ {OFF, REQUEUE}; nodes >100")
and "clear filters" resets both kinds. CSV export follows the filtered rows as before.

**H2. Picker component.** `SV.multiPick` gained `compact` (small chips for table cells), `portal` (the
choice list is appended to `<body>` with fixed positioning and re-positioned on scroll/resize, so the
table's scrolling container cannot clip it), `menu`/`onMenu` (a caller that re-renders the picker can
keep the list open, with its search text and scroll position) and `destroy()` (removes the document
listeners and the portal element; the table calls it before every re-render so listeners do not
accumulate).

**H3. Hash state.** `SV.table` accepts `hashKey`; the main tables (`tbl.partitions`, `tbl.nodes`,
`tbl.drained`, `tbl.sacct`, `tbl.qos`, `tbl.accounts`, `tbl.users`, `tbl.config`) write each column
filter to the URL as `<hashKey>.<column>=…` and read it back on load. `api.setFilter(key, value)` is the
programmatic entry point; the Nodes page uses it to show the open node as a chip in the node table.

Verified in headless Chrome: ticking items by clicking their text (the earlier label bug), menu staying
open across ticks, numeric filter, reload restoring chips and text, clear, the Inspector pick list, and
zero console errors on all ten pages.

## 2026-12-07 — Publication as a public repository

**I1. Repository.** The project is now the public git repository
`github.com/christophernhill/slurmsnap-genview`, MIT licensed (`LICENSE`; plotly.js licence in
`vendor/plotly.LICENSE`). The example store and the `site/` built from it are not in the repository
and are git-ignored, because the store holds real user names, job names and command lines (store
documentation §13). `input_example_01/README.md` says how to supply a store.

**I2. Placeholders in the documents.** In `SITE_DESIGN.md`, in this file and in
`input_example_01/store_contents/example_store.json` the cluster name, the partition, QOS and account
names used as examples, one job id, the bundle name and two absolute local paths were replaced by
placeholders (`cluster1`, `p_normal`, `p_normal_gpu`, `p_preempt`, `p_dept_normal`, `p_system_all`,
`p_ops_all`, `acct_general`, `1234567`, `example-bundle`). This is the one edit made to the text of
`SITE_DESIGN.md` since it was written; no statement, SQL or number in it changed. The wildcard
example in the filter help text (`static/site.js`, `templates/priority.html.j2`,
`templates/queue.html.j2`) became `p_*`, and the job-id input placeholders in `templates/job.html.j2`
and `templates/priority.html.j2` became `1234567_12` / `1234567`, for the same reason; behaviour is
unchanged. Every number quoted
was measured on the real example store, so a reader cannot reproduce them from the repository alone.

**I3. Tests.** Unchanged. They skip when `input_example_01/cnh_store.duckdb` is absent, which is the
case in a fresh clone.

Verification: before publishing, every user name, node name, account, partition, QOS and cluster name
in the store was matched against every tracked file; the tracked tree was checked for store files,
built output and absolute local paths; the 12 tests pass with the store present and skip in a fresh
clone.

## 2026-12-07 — Association Shares page (new page; extends §5 and §6)

Plan: `docs/development_plans/add_slurms_shares_view_2026-12-07/PLAN.md`. The page carries the
information of a separate one-file report that parsed the text of
`sacctmgr -P show associations tree format=cluster,account,user,share,qos`; here it is built from the
store alone (`core.latest_sacctmgr_assoc`, `core.latest_sacctmgr_assoc_qos`). No upstream change was
needed: the association JSON the capture already collects is a superset of those five text columns.

**J1. The page.** `shares.html`, "Association Shares", eleventh page, placed after Fair Share in the
navbar. Sources: `sacctmgr-assoc`, `sshare`. Sections: four headline tiles (cluster, account rows,
user associations, top-level shares); a collapsible tree table of every association with the columns
association, type (root / account / user), partition, share, level total, % of level, % of cluster,
QOS; the same rows as a flat `SV.table` with a `path` column, filters and CSV; a check card. The
tree opens with the root expanded and deeper levels closed; Expand all, Collapse all and a name
search (matching rows plus their ancestors) are above it; the opened rows and the search text are in
the URL hash (`open`, `q`). The Fair Share page links to it under its Accounts table.

**J2. Derived metric: association share arithmetic** (an addition to §6; labelled as site arithmetic
on the page). Implemented by the pure function `assoc_tree_rows` in `build_site.py`:

- parent of an account row = the account row (`user_name` NULL) of the same cluster whose `account`
  equals its `parent_account`; parent of a user row = the account row of the same cluster with the
  same `account`; a row with neither is a root. `lineage` is not parsed. Depth is not limited.
- level total = sum of `shares_raw` over the rows with the same parent (roots: over the roots of
  the cluster), accounts and users together;
- % of level = `shares_raw` ÷ level total; % of cluster = the product of % of level from the root;
- users below an account = user rows anywhere under it; siblings are ordered by `item_no`.

**J3. Departures from the old report**, each deliberate:

- *Partition column.* An association for one partition is its own row in Slurm (608 user rows in the
  example; 3 (account, user) pairs have several rows). The text format shows them as identical
  duplicate rows; the page shows the partition.
- *A missing share is not a number.* The old report read an empty share as 1. The catalog says a NULL
  `shares_raw` means "not in this file", so the page leaves it NULL: that sibling group has no level
  total, and every percentage in the group and below it is NULL, shown with the reason on hover.
- *`Fairshare=parent`.* The text prints the word `parent`; how the JSON carries it is **unverified**,
  because the example store has no such row (every share is 1). The build treats
  `shares_raw ≥ 2147483647` as that marker: shown as "parent", left out of the arithmetic like a
  NULL, and counted in a page note. This is a guess at the sentinel, to be confirmed on a cluster
  that uses the setting; the proper fix is a typed column upstream (plan §3.1).
- *Capture time, not generation time.* The footer lists the source files with `file_id` and
  `captured_at`, as on every page.
- *Only visible rows are in the DOM.* The tree is redrawn from the data on each expand, collapse or
  search, and a redraw of more than 4 000 rows stops there with a "show the remaining N rows" button.
  Drawing all 11 717 rows of the example takes 0.2–0.3 s in the three browser engines.
- *Bad trees degrade.* An unresolved parent or a parent cycle makes the affected row a root, is
  counted in a page note and fails the build check below; it does not stop the build.

**J4. Build checks** (printed, in the manifest and on `config.html`):

| Check | Example store |
|---|---|
| association tree closed (one root per cluster, every parent resolves, no duplicate account row, no cycle) | 11 717 associations, 1 root, deepest level 2 |
| share fractions sum to 1 per sibling group | 46 of 46 groups |
| site % of level = sshare `shares_normalized`, joined on `cluster` + `assoc_id`, root rows left out | 11 716 of 11 716 |

The root is left out of the third check because the two sources define it differently: the site
gives the root 100 % of its level, sshare prints 0. `shares_normalized` is shown in its own column of
the flat table; the sources are not merged.

**J5. Data files.** `data/assoc_tree.js` (presence, capture time, the 57 distinct QOS lists, summary)
and `data/assoc_tree_rows.js` (one row per association, column-encoded, 1.0 MiB). Site total 26.7 MiB.

**J6. Tests.** Five added, 17 in all. Three need no store and run in a fresh clone: a hand-worked tree
five levels deep with unequal shares, a user directly under the root and a partition-scoped
duplicate; NULL and sentinel shares with an unresolved parent; a parent cycle and two clusters. Two
need the example store: the extract against the row counts and the three checks, and a build with
`sacctmgr-assoc` marked failed. The deep tree and the example extract are also compared row by row
with an independent port of the old report's parser and arithmetic kept in the test file. The
module-level skip became a per-test `needs_store` marker so the synthetic tests always run.

Verification: build with all checks ok; 17 tests pass; the real old script, run on the store's
associations exported as sacctmgr tree text in a scratch directory, gave the same share, level
total, both fractions, user count and QOS on all 11 717 rows and the same three summary numbers; in
Chrome, Firefox and WebKit, light and dark, from `file://`: zero console errors and zero non-file
requests, expanding an account adds exactly its child rows, Expand all and Collapse all, a search
shows the matching rows with their ancestors, the hash restores the view, the flat table sorts,
filters and exports CSV; the degraded build shows the absent-source note; all eleven pages reloaded
with zero console errors; screenshots read in both colour schemes.

## Builder-brief items (BUILDER_PROMPT.md) and how they stand

| Brief item | Status |
|---|---|
| `build_site.py <store> <out> [--tz]`, duckdb + jinja2 only, `uv run` | As specified; `--title` also accepted (from §3.1). |
| `site/` layout of §3.2 | As specified, plus the extra extracts listed above (A5, D5). Large data files are column-encoded (A3). |
| Tests asserting the §9 checks | `tests/test_build.py`: schema major, row counts vs `item_count`, sprio |delta| ≤ 2 on > 99 %, both priority agreements, fair-share agreement, partition node counts, every squeue row joined, size < 40 MB, output layout and `file://` constraints, and the three degradation builds. |
| README | Present: build, open, what each page answers, what the build prints, tests. |
| `file://` constraints | No fetch, no modules, no workers, no CDN, relative links; verified in Chrome, Firefox and WebKit engines with zero network requests. |
| No anonymization, read-only store, caveats printed, degradation notes | As specified. |
| "Do not change §6 definitions; flag instead" | One join condition in §6.4 changed to be NULL-safe (A1), because as written it cannot return the cpu/mem rows the design's own numbers depend on. §6.6 kept literally and flagged (A2). All other §6 SQL runs as written. |
| Load the dataviz skill; §8 palette and orders | Reference palette validated for light and dark surfaces with the skill's validator; fixed orders for states, factors, reasons (top 8 by frequency, computed at build time into the manifest) and GPU types; status colours reserved for capacity classes; every chart has a table. |

## Verification habits used for every change

Rebuild with `uv run python build_site.py input_example_01/cnh_store.duckdb site/`; run
`uv run --group dev pytest`; open the affected pages headlessly from `file://` in Chrome (light and
dark) and count console errors and non-file requests; drive the new control with Playwright and read
back the Plotly layout (`_fullLayout`) and table contents to confirm the behaviour, then eyeball a
screenshot.
