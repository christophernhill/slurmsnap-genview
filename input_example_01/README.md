# input_example_01

`store_contents/` is the documentation of the slurmsnap store this project was developed against. It
is normative for the data: where the design and these files disagree about the data, these files win.
Cluster and bundle names in `store_contents/example_store.json` are placeholders.

The store itself is **not in this repository**. It is a snapshot of a production cluster and holds
real user names, job names and command lines (`store_contents/13_example_store.md`). `*.duckdb` files
are git-ignored; keep it that way.

To build a site, pass any slurmsnap store (schema major version 1) to the build script:

```
uv run python build_site.py /path/to/store.duckdb site/
```

To run the tests, place a store at `input_example_01/cnh_store.duckdb`. Without one the tests skip.
Several tests assert properties of a busy cluster snapshot (pending jobs with sprio rows, fair-share
rows), so a very small or idle store may fail them.
