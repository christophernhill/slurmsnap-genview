<!-- hand-written part of docs/STORE_CONTENTS.md; the assembled file is generated -->
## 10. Issue codes and what they mean for trust

Every oddity the ingest met is one row of `meta.parse_issue`, with one of the codes below. An
`error` makes the file `partial`; a `warning` or `info` does not change the file's status. The
views skip a file whose command exited non-zero (`nonzero_exit`) and a file whose transaction
failed (`ingest_failed`); every other file is usable.

Before you trust a file, look at its issues. The ones that matter most to a reader:

- `missing_field`: a field the schema knows was absent from the file, so its column is NULL in
  every row (`not in this file`). A different Slurm release, or a site option.
- `unparsed_value`: a value did not match its column's parser and is NULL; `raw` keeps the text.
- `missing_key` and `key_conflict`: a row had no key or repeated one; it is in `raw` only.
- `blanked_field`: sprio's snapshot script emptied a column after sprio crashed on it.
- `unmapped_field`: Slurm printed a field the schema does not map; it is in `raw` only.
- `nonzero_exit` and `header_warning`: the Slurm command complained; the file is still here.
- `empty_collection`: a source that should have items had none, such as an idle cluster's job
  list or a failed accounting query.

<!-- generated: issue_codes -->
