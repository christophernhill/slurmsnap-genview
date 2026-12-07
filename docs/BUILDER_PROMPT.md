Build the stand-alone Slurm scheduling-analysis web site specified in `docs/SITE_DESIGN.md`.

## Inputs

- `docs/SITE_DESIGN.md` is the specification. Follow it section by section. Its §6 SQL blocks all
  run against the example store; reuse them as written and keep the definitions fixed.
- `input_example_01/store_contents/*.md` is the normative description of the data (the slurmsnap
  store). If the design document and the store documentation disagree about the data, the store
  documentation wins. Its §11 rules are binding: read `core` and `meta` only, start from the
  `latest_` views, open read-only, check that `meta.schema_version` major is 1, treat NULL per
  `meta.column_catalog.null_means`, timestamps are UTC, never parse `raw` or `_printed` columns,
  never merge sources into one table.
- `input_example_01/cnh_store.duckdb` is the example store (DuckDB 2.0 format). Query it with
  `uv run --with duckdb python -I -` or any DuckDB 2.x client, read-only.
- Load the `dataviz` skill before writing any chart code and follow its procedure (§8 of the
  design fixes the categorical orders you must use).

## Deliverables

1. `build_site.py <store.duckdb> <out_dir> [--tz ZONE]` — Python ≥ 3.11, dependencies `duckdb`
   and `jinja2` only, declared in a `pyproject.toml` runnable with `uv run`. It reads the store once
   and writes a self-contained `site/` folder exactly as laid out in §3.2.
2. `site/` built from the example store: ten HTML pages, `data/*.js` files of the form
   `window.SLURMSNAP.<name> = {...};`, `assets/plotly.min.js` (pinned version recorded in
   `manifest.json`), `assets/site.css`, `assets/site.js`, per-page scripts.
3. Tests: a pytest file that runs the build against the example store and asserts the automated
   checks of §9 (schema major, row counts vs `meta.source_file.item_count`, sprio reconstruction
   |delta| ≤ 2 on > 99 % of rows, priority agreement across sources, fair-share agreement,
   partition node counts both ways, every squeue row joined to exactly one scontrol record, total
   size under 40 MB).
4. A short `README.md` in the project root: how to build, how to open, what each page answers,
   what the build prints.

## Hard constraints

- The site must work opened from `file://` in current Chrome, Safari and Firefox: no `fetch()`
  of data, no ES-module imports across files, no Web Workers, no CDN, no network requests,
  relative links only.
- No server process at browse time. No writes to the store, ever.
- No anonymization. This is an admin-only tool browsed locally; user names, commands and paths
  are shown as stored.
- Every chart has a table beside it; every page footer lists the source files it used with their
  `file_id` and `captured_at`.
- Every derived number (§6) is labelled as the site's arithmetic with its inputs visible, never
  presented as Slurm's verdict. Print the §6 caveats where the design says to.
- A missing or `partial` source must degrade the affected page with a visible note, not break
  the build or the page.

## Order of work

1. Read `docs/SITE_DESIGN.md` fully, then `store_contents/04_reading_core.md`, `05_one_entity_several_sources.md`, `07_views.md`, `11_rules.md`.
2. Write the extract layer (§7) and the derived metrics (§6) in `build_site.py`; run them
   against the example store and confirm the row counts quoted in the design.
3. Write the automated checks (§9) and make the build print them.
4. Build the page shells and `site.js` helpers (§3.3, §4), then the pages in this order:
   Overview, Job Inspector, Priority Explorer, Queue Explorer, Partitions, QOS, Fair Share,
   Nodes, History, Configuration. The Inspector and Priority Explorer are the core; do them well
   before polishing the rest.
5. Open the built site from `file://` and go through the manual acceptance checklist in §9. For
   the Inspector, open one job for every reason listed in the reason-to-evidence table.
6. Run the degradation tests of §9.

## How to report

When you finish, report: the build command and its printed check output; the size of each
`data/*.js` file and the total; which acceptance checklist items passed, and for any that did
not, what you saw; anything in the design you could not implement as written, with what you did
instead and why; and any place where the store's data contradicted the design's stated numbers.
Do not report the task as complete while any check fails or any page is unimplemented.

## Scope limits

Do not add a server, a DuckDB-WASM page, multi-snapshot comparison, or anonymization. Do not
change the derived-metric definitions in §6; if one looks wrong, keep it, implement it, and flag
it in your report with evidence from the store.
