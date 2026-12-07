/* Configuration & Provenance: searchable full config table and the parse-issue table (the rest is static Jinja). */
document.addEventListener("DOMContentLoaded", () => {
  const D = SLURMSNAP, cfg = D.config || {}, F = D.files || {};
  if (!SV.has("scontrol-config")) SV.html("#table-config", SV.absent("scontrol-config"));
  else SV.table("#table-config", { rows: cfg.rows || [], limit: 300, csv: "scontrol_config", hashKey: "tbl.config", columns: [
    { key: "section", label: "section" }, { key: "key", label: "key", fmt: "code" }, { key: "value_printed", label: "value as printed", fmt: (v) => (v == null ? SV.fmt.nul(SV.nullMeans("scontrol_config", "value_printed")) : `<code>${SV.esc(v)}</code>`), wrap: true },
    { key: "value_int", label: "int", num: true, table: "scontrol_config" }, { key: "value_s", label: "seconds", num: true, fmt: "seconds", table: "scontrol_config" }, { key: "value_bool", label: "bool", fmt: "bool", table: "scontrol_config" }, { key: "value_bytes", label: "bytes", num: true, fmt: "bytes", table: "scontrol_config" }, { key: "value_at", label: "time", fmt: "ts", table: "scontrol_config" }] });
  if ((F.issues || []).length) SV.table("#table-issues", { rows: F.issues, limit: 200, csv: "parse_issues", columns: [{ key: "issue_id", label: "id", num: true }, { key: "file_id", label: "file", num: true }, { key: "position", label: "position" }, { key: "field", label: "field" }, { key: "severity", label: "severity" }, { key: "code", label: "code", fmt: "code" }, { key: "detail", label: "detail", wrap: true }, { key: "action", label: "action", wrap: true }] });
  SV.applyTz();
});
