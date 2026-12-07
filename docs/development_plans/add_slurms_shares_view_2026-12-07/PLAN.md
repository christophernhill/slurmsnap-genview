# Development plan: add an "Association Shares" page to the slurmsnap analysis site

Written 2026-12-07. Status: **implemented 2026-12-07**; see `docs/DESIGN_UPDATES.md` entry J for what was
built and where it differs from this plan (two data files instead of one, redraw-from-data rendering
with a 4 000-row cap, one extra synthetic test). The upstream items of §3 remain open and optional.

This plan is for an agent or a person starting with no prior context. It says what to build, why,
what was already checked against the example store, every file to change, and how to verify the
result. Read `AGENTS.md` at the repository root before starting; its rules are binding and this
plan follows them.

Contents:

0. Orientation
1. What the old report shows (the target for parity)
2. Is the needed information in the store?
3. Upstream work
4. Changes in this repository
5. Verification
6. Order of work
7. Open points

---

## 0. Orientation

### 0.1 This project

`build_site.py` reads one *slurmsnap store* (a DuckDB file holding one snapshot of one Slurm
cluster) and writes a stand-alone web site into `site/`. An HPC admin opens the site from
`file://` with no server and no network. Today the site has ten pages. The specification is
`docs/SITE_DESIGN.md`; every later change is recorded in `docs/DESIGN_UPDATES.md`.

### 0.2 What is being ported

A separate one-file tool, `slurm_shares_html.py`, in the user's local checkout at
`~/projects/aicr-slurm-tools/sassoc/slurm-shares-html/` (read the script and its `README.md`;
they are short). It parses the text printed by

```
sacctmgr -P show associations tree format=cluster,account,user,share,qos
```

and writes one self-contained HTML report of the cluster's accounting tree. Section 1 describes
the report in full, so the script is a reference, not a dependency.

The input text looks like this (placeholder names). Depth in the tree is the number of leading
spaces in the Account column; a row with an empty User is an account, otherwise a user:

```
Cluster|Account|User|Share|QOS
clusterA|root||1|normal
clusterA| root|root|1|normal
clusterA| acct_a||100|normal,long
clusterA|  acct_a|alice|1|normal,long
clusterA|  acct_a1||10|normal
clusterA|   acct_a1|bob|1|normal
```

### 0.3 The task

Add an eleventh page to the site that shows the same information as that report, generated
**only from the DuckDB store**. The page build must not read sacctmgr text and must not need any
new capture command.

### 0.4 The pipeline that produces the store

| Stage | Repository | Usual local checkout (sibling of this project) | Role |
|---|---|---|---|
| capture | `slurmsnap-capture` | `../script-form/scripts` | shell scripts that run Slurm commands and save the output as a bundle |
| ingest | `slurmsnap-bdle2ddb` | `../script-form/conv-to-duckdb-and-meta` | turns a bundle into the DuckDB store (`core`, `meta`, `raw` schemas) |
| site | `slurmsnap-genview` | this repository | builds the web site from the store |

### 0.5 The example store and privacy

`input_example_01/cnh_store.duckdb` is a snapshot of a production cluster with real user names
and command lines. It is git-ignored, as is the `site/` built from it. Never commit either, never
copy rows of the store into documents, commit messages or external services, and stage files by
explicit path (not `git add -A`). Documents use placeholder cluster, account and user names.
Aggregate counts are fine and are used throughout this plan.

### 0.6 How to query the store

Read-only, from the repository root:

```
uv run --with duckdb python -I - <<'EOF'
import duckdb
c = duckdb.connect('input_example_01/cnh_store.duckdb', read_only=True)
print(c.execute("select count(*) from core.latest_sacctmgr_assoc").fetchall())
EOF
```

### 0.7 Store rules that apply to this work

From the store documentation in `input_example_01/store_contents/` (`06_sources.md` describes
`sacctmgr-assoc`; `11_rules.md` lists the rules):

- Read `core` and `meta` only, starting from the `latest_` views. Open read-only.
- Join on the shared columns plus `cluster`.
- A NULL means what `meta.column_catalog.null_means` says for that column. It is never zero and
  never a default value.
- Never parse `raw`, `_printed` text or the `lineage` text for a typed value.
- Never merge two sources into one table. A number from another source sits in its own labelled
  column.

### 0.8 Site rules that apply to this work

From `AGENTS.md` and `docs/SITE_DESIGN.md` §4, §8:

- Every number the site computes itself is labelled as the site's arithmetic, with inputs visible.
- A missing or partial source degrades a page with a note; it never breaks the build or the page.
- Every page footer lists its sources with `file_id` and `captured_at` (the base template does it).
- Front end: plain scripts only (no ES modules, no fetch, no workers, no CDN, relative links).
- Never place an `SV.multiPick` inside a `<label>`.
- The whole site stays under 40 MB; the build prints sizes.

---

## 1. What the old report shows (the target for parity)

An *association* is one row of Slurm's accounting tree: an account under a parent account, or a
user under an account.

**Header.** Cluster name, input file name, generation time.

**Four summary cards.**

| Card | Value |
|---|---|
| Cluster | the cluster name(s) |
| Accounts | number of account rows, the root included |
| User associations | number of user rows |
| Top-level shares | sum of raw shares of the root's direct children |

**Toolbar.** "Expand all", "Collapse all", and a search box. The search keeps every row whose
name (account name for an account, user name for a user) contains the text, case-insensitively,
plus all ancestors of those rows.

**A collapsible tree table**, one row per association. On load the root is open, its direct
children are visible, and everything deeper is collapsed. Columns:

| # | Column | Content |
|---|---|---|
| 1 | Association | indented name with an expand caret; an account shows "N users" (user rows anywhere below it); a user shows "in <account>"; hovering shows the full path and the exact numbers |
| 2 | Type | a badge: root, account or user |
| 3 | Share | the raw shares value |
| 4 | Level Total | sum of raw shares over the row's sibling group: all rows with the same parent, accounts and users together |
| 5 | % of Level | Share ÷ Level Total, with a bar, 2 decimals |
| 6 | % of Cluster | product of the "% of Level" fractions along the path from the root, with a bar scaled to the largest value found below the root, 4 decimals |
| 7 | QOS | the association's allowed QOS names, comma separated |

**Footer.** Total association count and the source file.

**The arithmetic** (functions `compute_shares` and `count_users` in the old script):

- The level total of the roots is the sum of the roots' shares. With one root, the root's
  "% of Level" and "% of Cluster" are both 100 %.
- The level total of every other row is the sum of shares over its parent's children.
- Level fraction = share ÷ level total (0 when the total is 0).
- Cluster fraction = parent's cluster fraction × own level fraction; a root's parent value is 1.
- An empty share cell is read as 1. **The new page does not copy this** (see §4.2).

---

## 2. Is the needed information in the store? Yes

The capture runs `sacctmgr --json show assoc cluster=<name>` (source name `sacctmgr-assoc`), and
ingest loads it into `core.sacctmgr_assoc` and its child `core.sacctmgr_assoc_qos`. That JSON is
a superset of the five text columns.

Relevant columns of `core.latest_sacctmgr_assoc`: `cluster`, `item_no`, `assoc_id`, `account`,
`user_name`, `partition`, `parent_account`, `lineage`, `shares_raw` (plus limits not needed here).
Columns of `core.latest_sacctmgr_assoc_qos`: `cluster`, `assoc_id`, `ord`, `qos`, `negated`.

### 2.1 Findings in the example store (aggregates only)

| Report needs | Store column | Finding |
|---|---|---|
| Cluster | `cluster` | 1 cluster; 11 717 associations; `assoc_id` is unique |
| Account, User | `account`, `user_name` (NULL on an account row) | 46 account rows, of which 1 is the root; 11 671 user rows |
| Share | `shares_raw` BIGINT | never NULL in the example; catalog `null_means` is "not in this file" |
| Tree shape (leading spaces in the text) | `parent_account` on account rows (NULL on the root); a user row has `parent_account` NULL and its parent is the account row named by its own `account` | every parent resolves to exactly one account row; no account name appears twice. The example happens to be shallow (root → accounts → users), but **nothing limits depth**: accounts can nest to any level and the build must follow `parent_account` however deep it goes |
| Row order of the `tree` output | `item_no` (position in the JSON document) | a parent always precedes its children, so `item_no` serves as sibling order |
| QOS list | `sacctmgr_assoc_qos` | every association has at least one row; 57 distinct lists; `negated` is always false |

### 2.2 Three more facts that shape the design

1. **Partition-scoped associations.** 608 user rows have `partition` set, and 3 (account, user)
   pairs have several rows (up to 4). The sacctmgr text has no partition column, so these appear
   there as identical duplicate rows, and the old script counts each as its own sibling. The new
   page does the same and adds a Partition column so the rows can be told apart. No account row
   has a partition in the example.
2. **An independent cross-check exists.** The source `sshare` (`core.latest_sshare_share`)
   carries Slurm's own normalized shares in `shares_normalized`. Joined on (`cluster`,
   `assoc_id`), all 11 717 associations match, and the page's "% of Level" equals
   `shares_normalized` (within 1e-6) on 11 716 of them. The one difference is the root row: the
   page computes 1.0, sshare prints 0.0.
3. **All shares in the example store are 1.** Real data therefore exercises the arithmetic only
   lightly; the tests in §4.8 add synthetic cases with unequal shares and deeper nesting.

### 2.3 Queries to reproduce the findings

```sql
-- counts
SELECT count(*), count(DISTINCT cluster), count(DISTINCT assoc_id),
       count(*) FILTER (WHERE user_name IS NULL)                              AS account_rows,
       count(*) FILTER (WHERE user_name IS NULL AND parent_account IS NULL)   AS roots,
       count(*) FILTER (WHERE partition IS NOT NULL)                          AS partition_scoped,
       count(*) FILTER (WHERE shares_raw IS NULL)                             AS null_shares,
       min(shares_raw), max(shares_raw)
FROM core.latest_sacctmgr_assoc;

-- account parents that do not resolve (expect 0)
SELECT count(*) FROM core.latest_sacctmgr_assoc a
WHERE user_name IS NULL AND parent_account IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM core.latest_sacctmgr_assoc b
                  WHERE b.cluster = a.cluster AND b.user_name IS NULL AND b.account = a.parent_account);

-- agreement of "% of level" with sshare
WITH a AS (SELECT cluster, assoc_id, shares_raw,
                  coalesce(parent_account, CASE WHEN user_name IS NOT NULL THEN account END) AS grp
           FROM core.latest_sacctmgr_assoc),
     t AS (SELECT cluster, grp, sum(shares_raw) AS tot FROM a GROUP BY 1, 2)
SELECT count(*), count(*) FILTER (WHERE abs(a.shares_raw * 1.0 / t.tot - s.shares_normalized) < 1e-6)
FROM a JOIN t ON t.cluster = a.cluster AND t.grp IS NOT DISTINCT FROM a.grp
       JOIN core.latest_sshare_share s ON s.cluster = a.cluster AND s.assoc_id = a.assoc_id;
```

---

## 3. Upstream work

**None is required** for the page to match the old report: the store already carries every input.

Two optional improvements follow, both in the ingest repository `slurmsnap-bdle2ddb`. Neither
blocks this work, and neither should be started as part of it without the user's agreement.

### 3.1 `Fairshare=parent` (optional, unverified)

Slurm lets an association inherit its parent's shares. In the text output the share cell then
holds the word `parent` (the old script would fail on it). How the JSON represents it has **not
been verified**: the example store has no such row. The likely form is a sentinel integer,
2147483647, in `shares_raw`.

Wanted upstream:

1. Confirm the JSON form on a cluster that uses the setting.
2. Add a `shares_is_parent` BOOLEAN column to `core.sacctmgr_assoc`, with `shares_raw` NULL on
   those rows and `null_means` updated in the catalog.
3. Files: `packages/slurmsnap-ingest/src/slurmsnap_ingest/sources/sacctmgr_assoc.py`; a new
   migration after `store/migrations/0006_core_accounts_and_config.sql` (schema minor version
   1.7); `plans/tables/core.sacctmgr_assoc.md`; `docs/STORE_CONTENTS.md`; the integration test
   `tests/integration/test_example_bundle.py`.

Until then the page guards against the sentinel (§4.2). When the column exists, the page should
read it in place of the sentinel test; the site accepts any store with schema major version 1.

### 3.2 Document the row order (optional, documentation only)

State in the store documentation that `item_no` order of `sacctmgr_assoc` is Slurm's tree order
(parents before children), so downstream code may rely on it for sibling order.

### 3.3 Capture repository

`slurmsnap-capture` needs no change. `sacctmgr-snapshot.sh` already collects the association
JSON; the `tree format=...` text command is not needed.

---

## 4. Changes in this repository

### 4.0 Existing pieces to reuse

| Where | What | Use |
|---|---|---|
| `build_site.py` | `PAGES` (near the top) | page registry: slug, file, title, sources, data files, page script |
| `build_site.py` | `Builder.st.rows(sql)`, `Builder.st.scalar_rows(sql)` | query helpers returning dicts or tuples |
| `build_site.py` | `Builder.has(src)`, `Builder.cap(src)` | whether a source is present; its capture time |
| `build_site.py` | `encode_columnar`, `decode_columnar`, `_write_js` | compact encoding of large row lists; `_write_js` applies it to a top-level list of 200+ dicts |
| `build_site.py` | `run_checks()`, `self.checks.add(name, ok, detail)` | build checks printed and stored in the manifest |
| `build_site.py` | `extract_sshare()`, `extract_assoc()` | models for an extract |
| `templates/base.html.j2` | navbar, degraded notice, sources footer | every page extends it |
| `templates/qos.html.j2`, `static/qos.js` | a short page shell and page script | models to copy |
| `static/site.js` | `SV.table`, `SV.hash`, `SV.esc`, `SV.fmt`, `SV.nullMeans`, `SV.absent`, `SV.html`, `SV.$`, `SV.pal`, `SLURMSNAP.decode` | shared helpers |
| `tests/test_build.py` | `built` fixture, `read_js`, `test_absent_sprio` | test patterns |

### 4.1 `build_site.py` — register the page

Add to `PAGES`, directly after the `fairshare` entry:

```python
("shares", "shares.html", "Association Shares", ["sacctmgr-assoc", "sshare"],
 ["manifest", "assoc_tree"], "shares.js"),
```

The navbar and the footer are generated from this list. In `build()`, call the new
`self.extract_assoc_tree()` directly after `self.extract_assoc()`.

### 4.2 `build_site.py` — the tree arithmetic (a new derived metric)

Write the arithmetic as a **module-level pure function** so tests can call it with synthetic
input and no store:

```python
def assoc_tree_rows(assoc_rows, qos_by_id, norm_by_id):
    """assoc_rows: dicts with cluster, assoc_id, item_no, account, user_name, partition,
    parent_account, shares_raw, in any order.
    qos_by_id: {assoc_id: [qos names in ord order]}.
    norm_by_id: {assoc_id: sshare shares_normalized}, empty when sshare is absent.
    Returns (rows, qos_lists, summary)."""
```

`Builder.extract_assoc_tree()` runs the queries and calls it.

**Queries.**

```sql
SELECT cluster, assoc_id, item_no, account, user_name, partition, parent_account, shares_raw
FROM core.latest_sacctmgr_assoc ORDER BY item_no;

SELECT assoc_id, qos FROM core.latest_sacctmgr_assoc_qos ORDER BY assoc_id, ord;

-- only when sshare is present
SELECT assoc_id, shares_normalized FROM core.latest_sshare_share;
```

**Rules.**

1. **Parent.** An account row's parent is the account row (`user_name` NULL) of the same cluster
   whose `account` equals its `parent_account`. A user row's parent is the account row of the same
   cluster with the same `account`. A row with neither is a root. Do not use `lineage`. If a
   parent name does not resolve, treat the row as a root and let the check in §4.3 report it.
2. **Depth** is the number of ancestors, found by walking parents. No maximum is assumed. Guard
   the walk against a cycle (stop and report through the check) so bad data cannot hang the build.
3. **Level total** = sum of `shares_raw` over the rows sharing a parent; for roots, over the
   roots of that cluster.
4. **Level fraction** (`local_frac`) = `shares_raw / level_total`; 0 when the total is 0.
5. **Cluster fraction** (`global_frac`) = parent's cluster fraction × own level fraction; the
   parent value for a root is 1.
6. **User count** (`n_users`) on an account row = number of user rows anywhere below it.
7. **Output order** is depth-first, siblings in `item_no` order.
8. **NULL share.** Do not read a NULL `shares_raw` as 1. Leave it null. The level total of that
   sibling group is null, and so is every fraction in that group and below it. The page prints
   the catalog's `null_means` text in those cells.
9. **Sentinel share.** Treat `shares_raw >= 2147483647` like NULL for the arithmetic and mark the
   row `parent_share: true` (§3.1). The page prints "parent" in the Share cell for such a row.

**Row fields.**

| Field | Meaning |
|---|---|
| `id` | `assoc_id` |
| `parent` | parent's `assoc_id`, or null for a root |
| `depth` | 0 for a root |
| `account`, `user`, `partition` | names; `user` null on an account row |
| `shares_raw` | as stored |
| `level_total`, `local_frac`, `global_frac` | site arithmetic, null where rule 8 or 9 applies |
| `n_users` | account rows only |
| `qos` | index into `qos_lists`, the list of distinct QOS lists (57 in the example) |
| `norm_sshare` | Slurm's `shares_normalized`, a separate labelled column, never mixed into the site's numbers |
| `parent_share` | true when rule 9 applies |

**Summary.** Cluster names; account-row count; user-association count; top-level shares (sum over
the roots' direct children, null if rule 8 or 9 applies there); the largest cluster fraction at
depth ≥ 1 (for bar scaling); counts of null and sentinel shares; the deepest depth.

**Extract.**

```python
self.extracts["assoc_tree"] = {
    "present": self.has("sacctmgr-assoc"), "captured_at": self.cap("sacctmgr-assoc"),
    "rows": rows, "qos_lists": qos_lists, "summary": summary,
}
```

When `sacctmgr-assoc` is absent, `present` is false and `rows` is empty. `_write_js` column-encodes
only a top-level list, so here `rows` is nested: either encode it explicitly
(`"rows": encode_columnar(rows)` and `SLURMSNAP.decode(...)` in the page script) or write the rows
as their own data file `assoc_tree_rows` and add it to the page's data-file list. Pick whichever
is simpler after reading `_write_js` and `write_data`; expected size is well under 1 MB.

### 4.3 `build_site.py` — checks in `run_checks()`

Add three; each is skipped when its source is absent.

| Check name | Passes when | Detail text |
|---|---|---|
| association tree closed | one root per cluster and every other row has exactly one parent, no cycle | counts of roots and unresolved parents |
| share fractions sum to 1 per sibling group | for every group with no null share and a non-zero total, the level fractions sum to 1 within 1e-9 | number of groups checked |
| site % of level = sshare shares_normalized | all joinable non-root rows agree within 1e-6 | `agree / joinable`; expected 11 716 / 11 716 on the example |

If the third check finds disagreements on some other store, do not change the arithmetic: keep it
as written, let the check report the numbers, and show them on the page (the project's rule for
derived metrics).

### 4.4 `templates/shares.html.j2` (new; extends `base.html.j2`)

In order:

1. A one-line lede, for example "What share of the cluster does each account and user hold, level
   by level?"
2. The four summary cards (`<div class="cards">`), filled by the page script.
3. A toolbar: "Expand all" and "Collapse all" buttons and a search input with a visible label.
4. A short legend explaining Share, Level Total, % of Level and % of Cluster. It says plainly
   that the two percentages are the site's own arithmetic on `shares_raw`, and that Share and QOS
   are Slurm's values.
5. `<section class="card">` holding `<div id="tree">`.
6. `<section class="card">` "All associations (flat)" holding `<div id="table-flat">`.
7. `<section class="card">` "Check: % of level against sshare" holding `<div id="check-norm">`.

The base template's footer (source, `file_id`, capture time) replaces the old report's
"parsed from … generated …" line.

### 4.5 `static/shares.js` (new; a plain script)

- **Data.** Read `SLURMSNAP.assoc_tree`; build `byId` and `childrenOf` (parent id → child rows,
  in the extract's order) once.
- **Absent source.** If `present` is false, put `SV.absent("sacctmgr-assoc")` in `#tree` and
  stop.
- **Tree table.** Columns in this order: Association, Type, Partition, Share, Level Total,
  % of Level, % of Cluster, QOS. Cell content as in §1: indent by `depth`; a caret button with an
  `aria-expanded` attribute on rows with children; "N users" on accounts; "in <account>" on users;
  a `title` with the path and exact numbers; 2 decimals for % of Level and 4 for % of Cluster;
  bar width = the percentage for % of Level, and `global_frac / summary.max_global` for
  % of Cluster. A null value shows the `null_means` text, not 0. Escape every name with `SV.esc`.
- **Initial state** as the old report: roots open, their children visible, deeper rows collapsed.
- **Render lazily.** Create the DOM rows of a sibling group only when its parent is expanded, and
  remove or hide them on collapse. One group in the example has over 1 000 rows; the old report
  puts all rows in the DOM and runs one `querySelector` per ancestor while filtering, which is too
  slow at this size. "Expand all" on the example creates about 11 700 rows: measure it, and if it
  takes more than about a second, render in chunks or cap with a visible "show the remaining N"
  row.
- **Search** runs on the data: case-insensitive substring on the row name; collect the matches
  and all their ancestors into a set; render only those rows, all expanded. Clearing the box
  restores the previous expand state. Show the match count next to the box.
- **URL hash** through `SV.hash`: the search text (`q`) and the opened ids (`open`), so a link
  restores the view. Check how other page scripts read and write `SV.hash` and follow them.
- **Links.** Account names link to `fairshare.html#account=<name>`, user names to
  `fairshare.html#user=<name>` (the site's convention; see `SV.link` in `site.js`).
- **Flat card.** `SV.table` over the same rows with an added `path` column ("root / acct / user"),
  `hashKey: "flat"`, `csv: "association_shares"`. This adds sorting, filter chips and CSV export,
  which the old report lacks.
- **Check card.** Show the agreement count from the manifest's checks, or a note that sshare is
  absent.
- **No Plotly chart** on this page. The bars are decoration inside table cells, so the rule
  "every chart has a table beside it" is met.

### 4.6 `static/site.css`

Add styles for the tree: `.sv-tree` table, indent, caret, the three type badges, bar cells (a
positioned bar behind right-aligned tabular numbers). Build them from the existing theme variables
so light and dark mode both work. Do not copy the old report's hard-coded colours.

### 4.7 `static/fairshare.js`

One sentence under the Accounts table linking to `shares.html` ("Configured shares for every
association: Association Shares").

### 4.8 `tests/test_build.py`

Tests that need the example store skip when it is missing (existing module-level `pytestmark`).
The synthetic tests must run without it, so give them their own marker or move the skip from the
module level onto the store-dependent tests.

| Test | Needs store | What it asserts |
|---|---|---|
| `test_size_budget_and_layout` (existing) | yes | add `shares.html` to its file list |
| `test_assoc_tree_example` | yes | the extract has as many rows as `core.latest_sacctmgr_assoc`; the three new checks are ok |
| `test_assoc_tree_oracle` | yes | write the extract's tree into `tmp_path` as `Cluster\|Account\|User\|Share\|QOS` text with one leading space per depth level; run a short port (about 30 lines, kept in the test file) of the old script's `parse_associations` and `compute_shares`; compare share, level total and both fractions row by row |
| `test_assoc_tree_synthetic_deep` | no | call `assoc_tree_rows` with a hand-made tree: accounts nested 4–5 levels deep, unequal shares, a user directly under the root, two partition-scoped rows for one (account, user); assert level totals, both fractions, depths and user counts against values worked out by hand |
| `test_assoc_tree_null_and_sentinel` | no | synthetic input with one NULL share and one sentinel share; the affected groups and their descendants have null fractions; other groups are unchanged |
| `test_absent_assoc` | yes | a scratch copy of the store with the `sacctmgr-assoc` file marked failed, following `test_absent_sprio`; the build succeeds and `shares.html` contains "Degraded page" |

A worked synthetic example for `test_assoc_tree_synthetic_deep` (placeholder names):

```
root (share 1)                     level total 1    level 100 %    cluster 100 %
├─ acct_a (share 60)               level total 100  level 60 %     cluster 60 %
│  ├─ alice (share 1)              level total 4    level 25 %     cluster 15 %
│  └─ acct_a1 (share 3)            level total 4    level 75 %     cluster 45 %
│     └─ acct_a2 (share 5)         level total 5    level 100 %    cluster 45 %
│        ├─ bob (share 1)          level total 2    level 50 %     cluster 22.5 %
│        └─ bob, partition p1 (1)  level total 2    level 50 %     cluster 22.5 %
└─ acct_b (share 40)               level total 100  level 40 %     cluster 40 %
```

`n_users`: root 3, acct_a 3, acct_a1 2, acct_a2 2, acct_b 0.

### 4.9 Documents

- `docs/DESIGN_UPDATES.md`: a new dated entry "J" in the style of the existing ones. Contents:
  the new page and its sections; the arithmetic definition from §4.2; the departures from the old
  report (Partition column, NULL share not read as 1, capture time in place of generation time,
  lazy rendering, flat table with CSV); the sshare agreement numbers; the open `Fairshare=parent`
  question; how the change was verified.
- `README.md`: "ten HTML pages" becomes eleven; add a row to the page table; update the test
  count.
- `AGENTS.md`: "Ten pages" becomes eleven; add `shares` to the page-script list in the layout
  block; update the test count and the status section; add this plan's directory to the
  "Read these" list or the layout block.
- `docs/SITE_DESIGN.md` is **not** edited; by project convention the amendment log carries changes.
- When the work is finished, change the status line at the top of this plan to "implemented" with
  the date and the DESIGN_UPDATES entry letter.
- Use placeholder cluster, account and user names everywhere.

---

## 5. Verification

Follow the "Every change" list in `AGENTS.md`.

1. **Build.** `uv run python build_site.py input_example_01/cnh_store.duckdb site/`. All checks
   print ok, including the three new ones. Total size stays under 40 MB; note the size of the new
   data file.
2. **Tests.** `uv run --group dev pytest -q`. The existing 12 plus the 5 new ones pass.
3. **Parity with the real old tool**, done once in a scratch directory under `/tmp` (never inside
   the repository): export the store's associations as sacctmgr tree text; run the old
   `slurm_shares_html.py` on it; compare its four summary cards and a sample of rows (share, level
   total, both percentages, QOS) with `site/data/assoc_tree.js`. Delete the scratch files
   afterwards, since they hold real names.
4. **Browser**, with Playwright from `file://` (`uv run --with playwright python -I <script>`,
   `p.chromium.launch(channel="chrome")`, then the `firefox` and `webkit` engines), in light and
   dark mode, on `shares.html`:
   - zero console errors and zero non-file network requests;
   - the four cards show the same numbers as the extract's summary;
   - expand a first-level account and read back the number of child rows;
   - "Expand all" then "Collapse all"; time "Expand all";
   - type a search, confirm matching rows and their ancestors are shown and the count is right;
   - reload with the hash and confirm the state returns;
   - the flat table sorts, filters and exports CSV;
   - look at a screenshot in each mode.
   Also load `fairshare.html` and follow the new link.
5. **Degraded build.** Covered by `test_absent_assoc`; open that scratch site's `shares.html`
   once and confirm the page shows the note and no console error.
6. **Git.** Nothing under `input_example_01/*.duckdb` or `site/` is staged. Stage by explicit
   path. Commit only when the user asks.

---

## 6. Order of work

1. Re-run the queries of §2.3 to confirm the findings still hold for the store in hand.
2. `assoc_tree_rows` and the two synthetic tests (no store needed).
3. `extract_assoc_tree`, the `PAGES` entry, the three checks; build; the store-based tests.
4. Template, page script, CSS; browser checks.
5. The Fair Share link; documents; final build, tests and browser pass.

## 7. Open points

- `Fairshare=parent` in the JSON is unverified (§3.1). The guard in §4.2 rule 9 is a best guess
  at the sentinel; say so in the DESIGN_UPDATES entry.
- The root row disagrees with sshare (1.0 against 0.0). The check leaves root rows out; the page's
  check card should state this.
- "Expand all" performance at about 11 700 rows is to be measured (§4.5).
- A store holding several clusters does not occur today (one store is one cluster). The function
  keys parents on `cluster` so several roots would render as several trees, as in the old script,
  but this is untested beyond a synthetic case if one is added.
