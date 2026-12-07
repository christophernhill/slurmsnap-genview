<!-- hand-written part of docs/STORE_CONTENTS.md; the assembled file is generated -->
## 3. The three schemas

| Schema | Holds | Read it for |
|---|---|---|
| `core` | typed, regularized tables: one or more per source, with child tables for lists, and the views | everything a tool normally needs |
| `meta` | the bundle, the files, every header line, the ingest runs, every issue the ingest met, and the catalogs of `core` | provenance, trust, and the schema at run time |
| `raw` | every value of every file exactly as Slurm printed it, as text or JSON | audits, and re-deriving a value the typed columns do not have |

**The boundary.** The store knows how Slurm *prints* a value and nothing about what the value
*means* for scheduling. `1-03:52:54` became 100374 seconds; `MIXED+DRAIN` became the state
`MIXED` with the flag `DRAIN`; `cpu=2,mem=4G,gres/gpu:l40s=1` became three rows with a type, a
name, a number and a unit. Why a job pends, whether a node is really unavailable, how efficient a
job was: those are the reader's conclusions to draw, from `core`. The store draws none.

**Stability.** `core` and `meta` are the contract: their names, types and meanings are versioned
as section 2 says. `raw` is lossless but its column set follows the input: a `raw.<source>` table
has one text column per field the Slurm command printed, and a later file can add a column.
Depend on `core` and `meta`; use `raw` only to look behind a typed value.
