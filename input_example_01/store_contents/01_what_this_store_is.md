<!-- hand-written part of docs/STORE_CONTENTS.md; the assembled file is generated -->
## 1. What this store is

**One file holds one snapshot bundle.** A bundle is a set of snapshot files written on a Slurm
login node by a set of small scripts, one per Slurm command: `squeue`, `sprio`, `sshare`,
`sacct`, `scontrol show node`, `scontrol show partition`, `scontrol show reservation`,
`scontrol show config`, `scontrol show job`, `sacctmgr show assoc` and `sacctmgr show qos`. Each
file is one run of one command at one moment. The files of a bundle are captured seconds apart,
not at the same instant. A bundle may also lack a source, and a directory filled over time may
hold several files of one source.

**Every row knows its file.** Each `core` row starts with `file_id`, `captured_at` and `cluster`,
copied from the file it came from. `file_id` points to `meta.source_file`, which has the file's
command, capture time, exit status and ingest status. When you compare rows from two sources,
compare their `captured_at` values too: a job can start between the squeue capture and the sacct
capture.

**Nothing is merged across bundles.** A store never holds two snapshots. To compare two
snapshots, open two stores: `ATTACH 'other.duckdb' AS other (READ_ONLY);` and join across them.
That comparison, and everything else that interprets the data, is the reader's work. The store
only makes the printed values typed and joinable.

**Three words this document uses.** A *source* is one of the eleven commands, named as in the file
names: `squeue`, `scontrol-node`, `sacctmgr-qos`, and so on. The *grain* of a table is what one
row is. The *printed form* of a value is the text Slurm wrote; the store keeps it next to the
typed value wherever parsing could lose something.
