# slurmsnap analysis site

A stand-alone web site that analyses one Slurm scheduling snapshot held in a slurmsnap DuckDB
store. The build reads the store once (read-only) and writes a folder of eleven HTML pages with their
data embedded; the folder is opened from `file://` in Chrome, Safari or Firefox with no server, no
network and no install. The design is `docs/SITE_DESIGN.md`; the store's own documentation is
`input_example_01/store_contents/*.md` and is normative for the data.

## Getting a store

The example store the site was developed against is not in this repository: it is a snapshot of a
production cluster and holds real user data (see `input_example_01/README.md`). Use your own
slurmsnap store in place of `input_example_01/cnh_store.duckdb` in the commands below. Cluster,
partition, QOS and account names and job ids in the documents are placeholders; the numbers quoted
there were measured on the real example store.

## Build

```
uv run python build_site.py input_example_01/cnh_store.duckdb site/ [--tz America/New_York] [--title "..."]
```

Equivalent without the project environment: `uv run --with duckdb --with jinja2 python build_site.py …`.
Python ≥ 3.11; dependencies are `duckdb` and `jinja2` only (`pyproject.toml`). The build takes a
few seconds on the example store and writes nothing outside the output folder. Plotly.js is copied
from `vendor/plotly.min.js` (version recorded in `manifest.json`).

`--tz` sets the zone the header's "local" toggle uses (default: the browser's zone). Stored times are
UTC and are shown as UTC by default.

## Open

Open `site/index.html` in a browser (double-click, or `open site/index.html`). Everything is relative:
the folder can be moved or zipped. No page fetches anything; data files are `<script>` tags of the form
`window.SLURMSNAP.<name> = …;` (large extracts are column-encoded and decoded by `assets/site.js`).

The folder holds real user names, commands and paths exactly as the store does. Treat it like the store:
admin-only, never published.

## Pages

| Page | Question it answers |
|---|---|
| `index.html` Overview | What is this snapshot; what is the state of the cluster and the queue right now? Provenance, headline tiles, queue by state, pending by reason, capacity (allocated / available / unavailable, per GPU type), priority weights, top partitions. |
| `priority.html` Priority Explorer | How is each pending job's priority composed, and which factor separates jobs in a partition? Formula with the cluster's weights, who has an sprio row, stacked weighted factors for the top N jobs, "what separates jobs here" (§6.3), factor distributions, priority vs pending time, full sprio table with rank and reconstruction delta. |
| `job.html` Job Inspector | Why is this job in its state, and what would have to change? One job (`#job_ref=`, `#job_id=` or `#user=`), eleven sections each labelled with source and capture time, a reason→evidence verdict header, both sources shown when they disagree, a configured-resource fit check per listed partition. |
| `queue.html` Queue Explorer | What is in the queue, by any attribute? Pivot (one or two dimensions × a measure), pending time by partition, time-limit histograms, CPU vs memory scatter, the full job table with a column chooser over every catalog column and CSV export. |
| `partitions.html` Partitions | How do partitions rank and preempt each other; what is their queue and capacity? Tier diagram, partition table, detail panel (node states, eligible queue with factor stacks, reasons, users, node overlap, reservations, partition QOS limits). |
| `fairshare.html` Fair Share & Accounts | Who has used the cluster, what shares do they hold, how does that become the fair-share factor? Account treemap and table, users of an account, fair_share histograms, sprio-vs-sshare check. |
| `shares.html` Association Shares | What share of the cluster does each account and user hold, level by level? Collapsible account/user tree from `sacctmgr show assoc` with raw share, level total, % of level and % of cluster (site arithmetic), partition and QOS; the same rows as a flat table with CSV; cross-check against sshare `shares_normalized`. |
| `qos.html` QOS & Limits | Which QOS exist, which limits do they carry, who is at a limit? QOS table, where MaxTRESPerUser binds (§6.4 with its method note and match rates), users vs limits, partition→QOS matrix, association limits. |
| `nodes.html` Nodes & Resources | What capacity exists, what is unavailable and why, why do idle nodes not absorb pending work? State × flags, GPU supply vs pending demand by type, drained/down table, idle-node shape groups with the pending jobs that fit, reservation Gantt, node table with a jobs-on-node panel. |
| `history.html` Recent History | In the sacct window, how long did jobs wait, how did they end, what did they use? Wait-time box plots, outcomes, exit codes, TIMEOUT and OOM tables, requested vs allocated TRES, memory efficiency, job table. |
| `config.html` Configuration & Provenance | Pinned scheduling settings, the full searchable config, `meta.source_file` / parse issues / schema version / ingest runs, the build checks and output sizes, and how to read the site. |

Conventions: timestamps carry the other zone on hover; `—` is NULL with the catalog's meaning on hover;
`∞` is a limit whose `_unlimited` partner is true; every chart has a table beside it; every derived number
is labelled as the site's arithmetic with its inputs visible; page footers list the sources used with
`file_id` and `captured_at`. A missing or partial source degrades the affected page with a visible note.

## What the build prints

1. Schema version (refuses a store whose major is not 1).
2. Whether every `latest_` view has rows for every present source; absent and partial sources.
3. Row counts per parent table vs `meta.source_file.item_count` (fails the build on mismatch).
4. The sprio reconstruction delta histogram and the share of rows with |delta| ≤ 2.
5. Priority agreement squeue = scontrol-job, and sprio = `priority_by_partition`.
6. Fair-share agreement sprio `fair_share_normalized` = sshare `fair_share`.
7. Partition node counts from both sides (store recipe 8).
8. How many squeue rows joined a controller record directly vs via the collapsed array record.
9. Association tree: whether it is closed (one root, every parent resolves), whether share fractions
   sum to 1 in every sibling group, and agreement of the site's % of level with sshare
   `shares_normalized`.
10. Output size per file and the total, with a warning above 40 MB.

The same checks are in `manifest.json` and on `config.html`.

## Tests

```
uv run --group dev pytest
```

`tests/test_build.py` builds into a temporary folder and asserts the checks above, then builds three
scratch copies of the store: sprio marked `failed` (Priority Explorer renders its absent state), a
`partial` file with an injected parse issue, and an idle cluster with squeue, sprio and scontrol-job
emptied. A fourth scratch build marks sacctmgr-assoc `failed` for the Association Shares page, whose
share arithmetic is also tested on small hand-made trees.

The tests that build a site need a store at `input_example_01/cnh_store.duckdb` and skip when it is
absent; the three hand-made tree tests run without one.

## Change log

`docs/DESIGN_UPDATES.md` is the dated record of every departure from or extension to
`docs/SITE_DESIGN.md` and `docs/BUILDER_PROMPT.md`, with reasons and verification.

## License

MIT, see `LICENSE`. The vendored `vendor/plotly.min.js` is plotly.js, also MIT licensed
(`vendor/plotly.LICENSE`).
