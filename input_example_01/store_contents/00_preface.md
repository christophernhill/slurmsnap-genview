<!-- hand-written part of docs/STORE_CONTENTS.md; the assembled file is generated -->
# The slurmsnap store: what it holds and how to read it

<!-- generated: preface -->

The store is a DuckDB file that holds one snapshot of one Slurm cluster: the output of eleven
Slurm commands, captured seconds apart, parsed once into typed tables. This document is for the
people and tools that read the store. It assumes you know Slurm and SQL. It does not assume you
know the project that wrote the store, and you do not need its code to use the store.

DuckDB can tell you the tables, columns and types. This document tells you the rest: what a row
is, how the sources relate, which columns join them, what the numbers and NULLs mean, which views
to read first, how far to trust a file, and what you must not do with the data. Appendix A lists
every `core` table and column; Appendix C every `meta` and `raw` table.
