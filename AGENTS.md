# AGENTS.md — working on the slurmsnap analysis site

For an agent or a person picking this project up. Read this first, then the documents it points to.
Last updated 2026-12-07.

## What this project is

A **build script** (`build_site.py`) reads one *slurmsnap* store (a DuckDB file holding one snapshot of
one Slurm cluster: squeue, sprio, sshare, sacct, scontrol show job/node/partition/reservation/config,
sacctmgr assoc/qos) and writes a **stand-alone web site** (`site/`) that an HPC admin opens from
`file://` with no server and no network. Eleven pages answer three questions: why is this job running and
that one not; how do priority factors, fair share, QOS/association limits, partition tiers and
reservations shape each job's place in the queue; what does the queue look like by any attribute.

The site is a report of a snapshot, not a scheduler simulator: it shows Slurm's own numbers and labels
every number it derives itself as "site arithmetic" with the inputs visible.

Public repository: https://github.com/christophernhill/slurmsnap-genview (MIT). The example store
`input_example_01/cnh_store.duckdb` holds real user names and command lines and is **not** in the
repository; neither is the `site/` built from it. Both are git-ignored and must stay so: never commit
them, never copy rows of the store into documents, commit messages or external services, and stage
files by explicit path rather than `git add -A`. Cluster, partition, QOS and account names and job ids
in the documents are placeholders (DESIGN_UPDATES entry I); do not put the real ones back.

## Read these, in this order

1. `docs/SITE_DESIGN.md` — the specification: purpose, the store in one page (§2), architecture (§3),
   conventions (§4), every page (§5), the fixed SQL for derived metrics (§6), extracts (§7), visual
   design (§8), verification and acceptance (§9). Treat it as the spec, as originally written.
2. `docs/DESIGN_UPDATES.md` — the **dated amendment log**: every place the built site departs from,
   corrects or extends the design, with reason and verification (entries A–J so far). This is where the
   current state of the design actually lives; the spec plus this log equals the site.
3. `docs/BUILDER_PROMPT.md` — the original build brief and its hard constraints (file:// only, no
   anonymization, read-only store, caveats printed, degradation on missing sources).
4. `input_example_01/store_contents/*.md` — the store's own documentation. It is **normative for the
   data**: if the design and the store docs disagree about the data, the store docs win. §4 (reading
   core), §5 (one entity, several sources), §7 (views), §11 (rules) matter most.
5. `README.md` — build, open, what each page answers, what the build prints, tests.

## Layout

```
build_site.py        extract layer (§7), derived metrics (§6), checks (§9), Jinja rendering; ~1 500 lines
templates/*.html.j2  one page shell per page + base.html.j2 (navbar, footer with sources, data <script>s)
static/site.js       shared helpers: SLURMSNAP.decode, SV.fmt, SV.table (sort/filter/chooser/CSV/hash),
                     SV.multiPick (chip picker), SV.hash, Plotly defaults, palette, tz toggle
static/site.css      theme (light + dark via prefers-color-scheme), tables, pickers, cards
static/<page>.js     one plain script per page (overview, priority, inspector, queue, partitions,
                     fairshare, shares, qos, nodes, history, config)
vendor/plotly.min.js plotly.js 4.1.1 (from the `plotly` pip package); copied into site/assets
tests/test_build.py  17 pytest tests: §9 checks + four degradation builds (absent sprio, absent assoc, partial file,
                     idle cluster) on scratch copies of the store
docs/development_plans/  one dated directory per planned change, each with a PLAN.md
site/                the built output for the example store (regenerate; do not hand-edit)
```

Data flow: `build_site.py` → `site/data/*.js` (one `window.SLURMSNAP.<name> = …;` assignment each;
large extracts are column/dictionary-encoded and decoded by `SLURMSNAP.decode` at load) → page script
reads `SLURMSNAP.*` and renders charts (Plotly) and tables (`SV.table`).

## Guidelines to follow

**Store rules (store docs §11, binding).** Read `core` and `meta` only; start from `latest_` views;
check `meta.schema_version` major = 1; open read-only; join on the shared columns plus `cluster`; read
NULL as the catalog's `null_means` (never zero, never unlimited by default; `_unlimited` partners);
timestamps are UTC. Never parse `raw`, `_printed` or `command` text for a typed value; never merge
sources into one table; never compare `job_id` across squeue and scontrol-job for array tasks.

**Design rules (SITE_DESIGN §4, §6, §8).** Every chart has a table beside it; every page footer lists
its sources with `file_id` and `captured_at`; derived numbers are labelled as the site's arithmetic;
missing or partial sources degrade a page with a note, never break it; fixed categorical orders (states,
factors, reasons top-8, GPU types) and the validated palette in `SV.pal`; one axis per chart; UTC default
with a local toggle.

**Do not change the §6 SQL definitions.** If one looks wrong, implement it as written, flag it in the UI
and in `docs/DESIGN_UPDATES.md` with evidence from the store. The one exception so far (the NULL-safe
join in §6.4) is documented there with the numbers that justify it.

**Check facts against the store before coding.** Several past fixes came from querying the example
store first (what `PendingTime` measures, when `eligible_at` is NULL, how array tasks get `job_id`).
Use `uv run --with duckdb python -I -` with `duckdb.connect(path, read_only=True)`.

**Front-end constraints.** Plain scripts only (no ES modules, no fetch, no workers, no CDN, relative
links). plotly.js 4 drops string axis titles: always go through `SV.layout`, which normalises them.
Never place an `SV.multiPick` inside a `<label>` (label activation removes a chip). Call `SV.plot` /
`SV.emptyChart` for charts so stale Plotly state is purged. Keep the 40 MB size budget; the build prints
sizes.

**Every change:** rebuild, run the tests, open the affected pages headlessly from `file://` and check
for console errors and non-file requests, drive the new control and read the result back, look at a
screenshot, then add a dated entry to `docs/DESIGN_UPDATES.md`.

## Commands

```
uv run python build_site.py input_example_01/cnh_store.duckdb site/ [--tz America/New_York]
uv run --group dev pytest -q
open site/index.html
```

Browser checks were done with Playwright: `uv run --with playwright python -I <script>` using
`p.chromium.launch(channel="chrome")` (the installed Chrome; cached Playwright Chromium builds are
version-mismatched) and the Playwright `firefox` / `webkit` engines (installed with
`uv run --with playwright playwright install firefox webkit`). The scratch scripts lived in `/tmp/sat/`
(`check_site.py`: load each page light+dark, count console errors and network requests, screenshot;
`interact.py`: scripted acceptance checks) and may need recreating; the pattern is short: open
`file://<abs>/page.html#hash`, wait ~1.5 s, `page.evaluate` on the DOM or `el._fullLayout`.

## Current status

- All eleven pages implemented; all §9 automated checks pass on the example store; 17 tests pass (3 of
  them need no store); output 26–27 MiB; every page loads in Chrome, Firefox and WebKit from `file://` with zero console errors.
- The amendment log `docs/DESIGN_UPDATES.md` is the authoritative record of what has been added since
  the design: Priority Explorer controls (fixed axis, cutoff markers, top/bottom N with stride,
  multi-value filters), Fair Share users chart (plain-English help, highlighted user, filters, y-axis
  measures), Nodes detail card, Inspector partition line, waiting-since-eligible, QOS limit columns,
  chip pickers in every table filter row with URL-hash state, the Association Shares page (entry J;
  its plan is `docs/development_plans/add_slurms_shares_view_2026-12-07/PLAN.md`).
- Known design notes still open (see SITE_DESIGN §10 and DESIGN_UPDATES A2/A7): §6.6 compares a job's
  total CPU count with each node even for multi-node jobs (kept as written, flagged in the UI); the
  design's fair-share agreement count of 1 937 was not reproduced (4 362 joinable rows, all agree);
  the memory-limit arithmetic of §6.4 matches Slurm poorly (30 of 444) and is shown as three numbers.
- No work is in progress. The next natural items, if wanted: the same multi-value pickers on the
  remaining page-level filters (Queue Explorer's state select, History), a `--tz` default in the UI
  text, and a DuckDB-WASM explorer (explicitly deferred by the design, §10).
