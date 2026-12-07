/* Queue Explorer: pivot by one or two dimensions with a chosen measure, fixed panels, full job table. */
document.addEventListener("DOMContentLoaded", () => {
  const D = SLURMSNAP, m = SV.m, jobs = D.jobs || [];
  if (!SV.has("squeue")) { SV.$$(".card").forEach((c) => (c.innerHTML = SV.absent("squeue"))); SV.$("#controls").hidden = true; return; }
  const capTxt = `squeue ${SV.tsText(SV.capOf("squeue"))}`;
  const B = SV.bucket;
  const gpuType = (j) => { const t = SV.tresGpuTypes(j.tres, "alloc"); if (t.length) return t[0]; return SV.tresGpus(j.tres, "alloc") ? "gpu (generic)" : "none"; };
  const DIMS = {
    partition: { label: "partition (per listed partition)", get: (j) => j.parts || ["—"], multi: true, link: "partition" },
    qos: { label: "QOS", get: (j) => j.qos || "—", link: "qos" },
    account: { label: "account", get: (j) => j.account || "—", link: "account" },
    user: { label: "user", get: (j) => j.user_name || "—", link: "user" },
    state: { label: "state", get: (j) => j.state || "—", order: SV.stateOrder },
    reason: { label: "reason", get: (j) => (j.state === "PENDING" ? (j.reason == null ? "None" : j.reason) : (j.state === "RUNNING" ? "(running)" : "(" + (j.state || "").toLowerCase() + ")")) },
    nodes: { label: "node-count bucket", get: (j) => B.nodes(j.node_count), order: B.nodesOrder },
    cpus: { label: "CPU bucket", get: (j) => B.cpus(j.cpu_count), order: B.cpusOrder },
    mem: { label: "memory bucket (MinMemory)", get: (j) => B.mem(j.min_memory_bytes), order: B.memOrder },
    tl: { label: "time-limit bucket", get: (j) => B.tl(j.time_limit_s, j.time_limit_unlimited), order: B.tlOrder },
    gpu: { label: "GPU type requested", get: gpuType },
    array: { label: "array / plain", get: (j) => (j.array_job_id != null ? "array task" : "plain"), order: ["plain", "array task"] },
    held: { label: "held / not held", get: (j) => (j.sc_is_held || /^JobHeld/.test(j.reason || "") ? "held" : "not held"), order: ["not held", "held"] },
  };
  const MEASURES = {
    jobs: { label: "jobs", get: () => 1, fmt: SV.fmt.num, unit: "jobs" },
    cpus: { label: "CPUs", get: (j) => j.cpu_count || 0, fmt: SV.fmt.num, unit: "CPUs" },
    gpus: { label: "GPUs", get: (j) => SV.tresGpus(j.tres, "alloc"), fmt: SV.fmt.num, unit: "GPUs" },
    mem: { label: "memory (MinMemory)", get: (j) => j.min_memory_bytes || 0, fmt: SV.fmt.bytes, unit: "bytes" },
    nodehours: { label: "node·hours of time limit", get: (j) => (j.time_limit_unlimited || j.time_limit_s == null ? 0 : (j.node_count || 0) * j.time_limit_s / 3600), fmt: (v) => SV.fmt.num(Math.round(v)), unit: "node·hours" },
    pending: { label: "waiting-time sum (since eligible; since submit when eligible_at is NULL)", get: (j) => (j.state === "PENDING" ? SV.waitOf(j) || 0 : 0), fmt: SV.fmt.seconds, unit: "seconds" },
    pending_submit: { label: "pending-time sum since submit (squeue PendingTime)", get: (j) => (j.state === "PENDING" ? j.pending_s || 0 : 0), fmt: SV.fmt.seconds, unit: "seconds" },
  };
  const fill = (id, obj, none) => { const e = SV.$(id); e.innerHTML = (none ? `<option value="">(none)</option>` : "") + Object.keys(obj).map((k) => `<option value="${k}">${SV.esc(obj[k].label)}</option>`).join(""); };
  fill("#dimA", DIMS); fill("#dimB", DIMS, true); fill("#measure", MEASURES);
  const splitList = (v) => (v ? String(v).split(",").map((x) => x.trim()).filter(Boolean) : []);
  const cnt = (fn) => { const c = new Map(); for (const j of jobs) { const v = fn(j); if (Array.isArray(v)) v.forEach((x) => c.set(x, (c.get(x) || 0) + 1)); else if (v != null) c.set(v, (c.get(v) || 0) + 1); } return c; };
  const valuesOf = (counts, byCount) => (byCount ? SV.sortBy(Array.from(counts.keys()), (k) => counts.get(k), true) : SV.sortBy(Array.from(counts.keys()), (k) => k)).map((k) => ({ v: k, label: `${counts.get(k)} jobs` }));
  const LIST = ["partition", "user", "account", "qos", "reason"], SCALAR = ["dimA", "dimB", "measure", "state"];
  const ids = { dimA: "#dimA", dimB: "#dimB", measure: "#measure", state: "#f-state" };
  const h0 = SV.hash.get();
  const state = { dimA: h0.dimA || "partition", dimB: h0.dimB != null ? h0.dimB : "reason", measure: h0.measure || "jobs", state: h0.state != null ? h0.state : "PENDING",
    partition: splitList(h0.partition), user: splitList(h0.user), account: splitList(h0.account), qos: splitList(h0.qos), reason: splitList(h0.reason) };
  const writeHash = () => SV.hash.update({ dimA: state.dimA, dimB: state.dimB, measure: state.measure, state: state.state, partition: state.partition.join(","), user: state.user.join(","), account: state.account.join(","), qos: state.qos.join(","), reason: state.reason.join(",") });
  const picks = {};
  const mkPick = (k, values, placeholder) => { picks[k] = SV.multiPick("#f-" + k, { values, selected: state[k], placeholder, onChange: (sel) => { state[k] = sel; writeHash(); draw(); } }); };
  mkPick("partition", valuesOf(cnt((j) => j.parts || []), true), "any partition"); mkPick("user", valuesOf(cnt((j) => j.user_name), false), "any user"); mkPick("account", valuesOf(cnt((j) => j.account), false), "any account");
  mkPick("qos", valuesOf(cnt((j) => j.qos), true), "any QOS"); mkPick("reason", valuesOf(cnt((j) => (j.state === "PENDING" ? (j.reason == null ? "None" : j.reason) : null)), true), "any reason");
  const apply = () => { for (const k in ids) { const e = SV.$(ids[k]); if (state[k] != null) e.value = state[k]; } };
  apply();
  for (const k in ids) { const e = SV.$(ids[k]); e.addEventListener("change", () => { state[k] = e.value; writeHash(); draw(); }); }
  SV.$("#f-clear").addEventListener("click", () => { Object.assign(state, { dimA: "partition", dimB: "reason", measure: "jobs", state: "PENDING", partition: [], user: [], account: [], qos: [], reason: [] }); LIST.forEach((k) => picks[k].set([], true)); apply(); SV.hash.set({}, true); draw(); });
  window.addEventListener("hashchange", () => { const h = SV.hash.get(); SCALAR.forEach((k) => { if (h[k] != null) state[k] = h[k]; }); LIST.forEach((k) => { state[k] = splitList(h[k]); picks[k].set(state[k], true); }); apply(); draw(); });
  const m_ = (k, v) => SV.multiMatch(state[k], v);

  const partMatch = (j) => !state.partition.length || (j.parts || []).some((p) => m_("partition", p));
  const common = (j) => partMatch(j) && m_("user", j.user_name) && m_("account", j.account) && m_("qos", j.qos) && (!state.reason.length || (j.state === "PENDING" && m_("reason", j.reason == null ? "None" : j.reason)));
  const filtered = () => jobs.filter((j) => (!state.state || j.state === state.state) && common(j));
  const lt = (k, word) => (state[k].length ? `${word}${state[k].length > 1 ? "s" : ""} ${state[k].join(" | ")}` : "");
  const ftxt = () => [state.state ? state.state.toLowerCase() : "all states", lt("partition", "partition"), lt("user", "user"), lt("account", "account"), lt("qos", "QOS"), lt("reason", "reason")].filter(Boolean).join(", ");
  const orderKeys = (dim, keys, totals) => (dim.order ? dim.order.filter((k) => keys.includes(k)).concat(keys.filter((k) => !dim.order.includes(k))) : SV.sortBy(keys, (k) => totals.get(k) || 0, true));

  let jobTable = null;
  const scCols = ["sc_state", "sc_state_flags", "sc_reason", "sc_state_description", "sc_is_held", "sc_flags", "sc_priority", "sc_start_at", "sc_last_sched_eval_at", "sc_array_task_range", "sc_array_task_throttle", "sc_array_max_tasks", "sc_memory_per_node_bytes", "sc_memory_per_cpu_bytes", "sc_cpu_count", "sc_node_count", "sc_task_count", "sc_time_limit_s", "sc_features", "sc_submit_line", "sc_is_collapsed_record", "sc_job_id"];
  const allCols = [{ key: "job_ref", label: "job", fmt: "job" }].concat(
    SV.catCols("squeue_job").filter((c) => !["file_id", "captured_at", "cluster", "record_no", "job_ref"].includes(c)).map((c) => { const u = SV.unitOf("squeue_job", c); const t = (m.catalog.squeue_job[c] || {}).type || ""; return { key: c, label: c, table: "squeue_job", num: u === "bytes" || u === "seconds" || u === "count" || /INT|DOUBLE/.test(t), fmt: c === "user_name" ? "user" : c === "account" ? "account" : c === "qos" ? "qos" : c === "partition" ? "partition" : undefined, clip: /command|work_dir|path|comment/.test(c) }; }),
    [{ key: "parts", label: "partitions (listed)", fmt: "partitions" }, { key: "gpus", label: "GPUs", num: true, get: (j) => SV.tresGpus(j.tres, "alloc"), fmt: "num" }, { key: "gpu_type", label: "GPU type", get: gpuType },
     { key: "eligible_wait_s", label: "waiting since eligible", num: true, fmt: "seconds", title: SV.WAIT_NOTE, nullText: "eligible_at not set (held / dependency)" }],
    scCols.map((c) => { const base = c.slice(3); const u = SV.unitOf("scontrol_job", base); return { key: c, label: c, table: "scontrol_job", num: u === "bytes" || u === "seconds" || u === "count", fmt: (v) => SV.fmt.cell(v, base, "scontrol_job"), clip: c === "sc_submit_line" }; }));
  const defaultKeys = ["job_ref", "user_name", "account", "parts", "qos", "state", "reason", "node_count", "cpu_count", "gpus", "min_memory_bytes", "time_limit_s", "eligible_wait_s", "pending_s", "priority"];

  function draw() {
    const t = SV.theme();
    const rows = filtered(); const A = DIMS[state.dimA] || DIMS.partition, Bd = state.dimB ? DIMS[state.dimB] : null, M = MEASURES[state.measure] || MEASURES.jobs;
    const ft = ftxt();
    // ---- pivot
    const cells = new Map(), totA = new Map(), totB = new Map();
    const add = (a, b, v) => { const k = a + "\u0001" + (b == null ? "" : b); cells.set(k, (cells.get(k) || 0) + v); totA.set(a, (totA.get(a) || 0) + v); if (b != null) totB.set(b, (totB.get(b) || 0) + v); };
    for (const j of rows) { const v = M.get(j); const as = A.multi ? A.get(j) : [A.get(j)]; const bs = Bd ? (Bd.multi ? Bd.get(j) : [Bd.get(j)]) : [null]; for (const a of as) for (const b of bs) add(a, b, v); }
    const aKeys = orderKeys(A, Array.from(totA.keys()), totA), bKeys = Bd ? orderKeys(Bd, Array.from(totB.keys()), totB) : [];
    const multiNote = (A.multi || (Bd && Bd.multi)) ? " (multi-partition jobs counted once per listed partition)" : "";
    SV.html("#pivot-title", `${SV.esc(M.label)} by ${SV.esc(A.label)}${Bd ? " × " + SV.esc(Bd.label) : ""} — ${SV.esc(ft)}${multiNote}`);
    if (!aKeys.length) SV.emptyChart("#chart-pivot", "no jobs match");
    else if (!Bd) {
      const top = aKeys.slice(0, 60);
      SV.plot("#chart-pivot", [{ type: "bar", orientation: "h", y: top, x: top.map((k) => totA.get(k)), marker: { color: t.series[0], line: SV.barLine() }, hovertemplate: `%{y}: %{x:,} ${M.unit}<extra></extra>` }], { height: Math.max(320, 24 * top.length + 100), title: `${M.label} by ${A.label}, ${ft} · ${capTxt}${aKeys.length > 60 ? ` (top 60 of ${aKeys.length})` : ""}`, margin: { l: 10 }, yaxis: { type: "category", autorange: "reversed", automargin: true }, xaxis: { title: M.unit }, showlegend: false });
    } else {
      const ak = aKeys.slice(0, 40), bk = bKeys.slice(0, 30);
      const z = ak.map((a) => bk.map((b) => cells.get(a + "\u0001" + b) || 0));
      SV.plot("#chart-pivot", [{ type: "heatmap", x: bk, y: ak, z, colorscale: SV.pal.seq.map((c, i) => [i / (SV.pal.seq.length - 1), c]), xgap: 2, ygap: 2, hovertemplate: `${A.label}: %{y}<br>${Bd.label}: %{x}<br>${M.label}: %{z:,}<extra></extra>`, colorbar: { title: { text: M.unit }, thickness: 12, outlinewidth: 0 } }], { height: Math.max(360, 22 * ak.length + 160), title: `${M.label}, ${A.label} × ${Bd.label}, ${ft} · ${capTxt}${aKeys.length > 40 || bKeys.length > 30 ? " (top rows/columns)" : ""}`, margin: { l: 10, b: 120 }, yaxis: { type: "category", autorange: "reversed", automargin: true }, xaxis: { type: "category", tickangle: -45, automargin: true } });
    }
    const prow = aKeys.map((a) => { const o = { key: a, total: totA.get(a) }; for (const b of bKeys) o["c:" + b] = cells.get(a + "\u0001" + b) || 0; return o; });
    const linkFmt = A.link ? SV.link[A.link] : (v) => SV.esc(v);
    SV.table("#table-pivot", { rows: prow, limit: 100, csv: "pivot", columns: [{ key: "key", label: A.label, fmt: (v) => (v === "—" || v === "None" || v.startsWith("(") ? SV.esc(v) : linkFmt(v)) }, { key: "total", label: `${M.label} total`, num: true, fmt: M.fmt, unit: M.unit }].concat(bKeys.slice(0, 30).map((b) => ({ key: "c:" + b, label: b, num: true, fmt: M.fmt, unit: M.unit }))), total: true });
    // ---- pending time by partition (box plots, top 12 by pending count) — uses the common filters but pending jobs only
    const pend = jobs.filter((j) => j.state === "PENDING" && common(j));
    const pc = new Map(); for (const j of pend) for (const p of j.parts || []) pc.set(p, (pc.get(p) || 0) + 1);
    const topP = SV.sortBy(Array.from(pc.keys()), (p) => pc.get(p), true).slice(0, 12);
    const elig = pend.filter((j) => j.eligible_wait_s != null);
    SV.html("#box-title", `Waiting time since eligible by partition (top ${topP.length} by pending count; ${elig.length} of ${pend.length} pending jobs have an eligible_at)`);
    if (!topP.length) SV.emptyChart("#chart-pending-box", "no pending jobs");
    else SV.plot("#chart-pending-box", topP.map((p) => ({ type: "box", name: p, y: elig.filter((j) => (j.parts || []).includes(p)).map((j) => j.eligible_wait_s / 3600), marker: { color: t.series[0], size: 3 }, line: { color: t.series[0], width: 2 }, boxpoints: "outliers", hovertemplate: "%{y:.1f} h<extra>%{x}</extra>" })), { height: 360, title: `capture − eligible_at per pending job (hours; site arithmetic) · ${capTxt}`, showlegend: false, yaxis: { title: "hours waiting since eligible" }, xaxis: { tickangle: -30, automargin: true } });
    SV.table("#table-pending-box", { rows: topP.map((p) => { const g = pend.filter((j) => (j.parts || []).includes(p)); const v = g.map((j) => j.eligible_wait_s).filter((x) => x != null).sort((a, b) => a - b); const sv = g.map((j) => j.pending_s).sort((a, b) => a - b); return { partition: p, jobs: g.length, with_eligible: v.length, median: SV.quantile(v, 0.5), p90: SV.quantile(v, 0.9), max: v[v.length - 1], median_submit: SV.quantile(sv, 0.5) }; }), compact: true, limit: null, filters: false, csv: "waiting_by_partition", columns: [{ key: "partition", label: "partition", fmt: "partition" }, { key: "jobs", label: "pending", num: true, fmt: "num" }, { key: "with_eligible", label: "with eligible_at", num: true, fmt: "num" }, { key: "median", label: "median waiting since eligible", num: true, fmt: "seconds", title: SV.WAIT_NOTE }, { key: "p90", label: "p90", num: true, fmt: "seconds" }, { key: "max", label: "max", num: true, fmt: "seconds" }, { key: "median_submit", label: "median since submit", num: true, fmt: "seconds" }] });
    // ---- time-limit histograms pending vs running (shared x)
    const base = jobs.filter((j) => partMatch(j) && m_("user", j.user_name) && m_("account", j.account) && m_("qos", j.qos));
    const tlP = base.filter((j) => j.state === "PENDING" && j.time_limit_s != null).map((j) => j.time_limit_s / 3600), tlR = base.filter((j) => j.state === "RUNNING" && j.time_limit_s != null).map((j) => j.time_limit_s / 3600);
    const xmax = Math.max(1, ...tlP, ...tlR);
    SV.plot("#chart-tl-hist", [{ type: "histogram", name: "pending", x: tlP, xaxis: "x", yaxis: "y", marker: { color: SV.stateColor("PENDING"), line: SV.barLine() }, xbins: { start: 0, end: xmax, size: xmax / 40 } }, { type: "histogram", name: "running", x: tlR, xaxis: "x", yaxis: "y2", marker: { color: SV.stateColor("RUNNING"), line: SV.barLine() }, xbins: { start: 0, end: xmax, size: xmax / 40 } }], { height: 360, title: `Time limit (hours), pending ${tlP.length} vs running ${tlR.length} · ${capTxt}`, grid: { rows: 2, columns: 1, pattern: "coupled", roworder: "top to bottom" }, xaxis: { title: "time limit (hours)" }, yaxis: { title: "pending" }, yaxis2: { title: "running" }, showlegend: true });
    const tlRows = B.tlOrder.map((b) => ({ bucket: b, pending: base.filter((j) => j.state === "PENDING" && B.tl(j.time_limit_s, j.time_limit_unlimited) === b).length, running: base.filter((j) => j.state === "RUNNING" && B.tl(j.time_limit_s, j.time_limit_unlimited) === b).length })).filter((r) => r.pending || r.running);
    SV.table("#table-tl-hist", { rows: tlRows, compact: true, limit: null, filters: false, csv: "time_limit_buckets", columns: [{ key: "bucket", label: "time-limit bucket" }, { key: "pending", label: "pending", num: true, fmt: "num" }, { key: "running", label: "running", num: true, fmt: "num" }] });
    // ---- CPU vs memory scatter (log–log, by state); density when > 5000 points
    const sc = rows.filter((j) => j.cpu_count > 0 && j.min_memory_bytes > 0);
    SV.html("#scatter-title", `CPU vs memory request (${sc.length} jobs, ${SV.esc(ft)})`);
    if (!sc.length) SV.emptyChart("#chart-scatter", "no jobs");
    else if (sc.length > 5000) SV.plot("#chart-scatter", [{ type: "histogram2d", x: sc.map((j) => Math.log10(j.cpu_count)), y: sc.map((j) => Math.log10(j.min_memory_bytes / 1073741824)), nbinsx: 40, nbinsy: 40, colorscale: SV.pal.seq.map((c, i) => [i / (SV.pal.seq.length - 1), c]), colorbar: { title: { text: "jobs" }, thickness: 12, outlinewidth: 0 }, hovertemplate: "log10 CPUs %{x:.2f}, log10 GiB %{y:.2f}: %{z} jobs<extra></extra>" }], { height: 420, title: `Density: log10(CPUs) vs log10(MinMemory GiB), ${sc.length} jobs (> 5 000 points) · ${capTxt}`, xaxis: { title: "log10 CPUs" }, yaxis: { title: "log10 memory (GiB)" } });
    else {
      const groups = SV.by(sc, (j) => SV.stateFold(j.state));
      SV.plot("#chart-scatter", SV.stateOrder.filter((s) => groups.has(s)).map((s) => { const g = groups.get(s); return { type: "scattergl", mode: "markers", name: s, x: g.map((j) => j.cpu_count), y: g.map((j) => j.min_memory_bytes / 1073741824), marker: { color: SV.stateColor(s), size: 7, line: { width: 1, color: t.surface } }, customdata: g.map((j) => j.job_ref), hovertemplate: "%{customdata}<br>%{x} CPUs · %{y:.1f} GiB<extra>" + s + "</extra>" }; }), { height: 420, title: `CPUs vs MinMemory by state · ${capTxt}`, xaxis: { type: "log", title: "CPUs" }, yaxis: { type: "log", title: "memory (GiB)" } });
    }
    SV.table("#table-scatter", { rows: B.cpusOrder.map((cb) => ({ cpus: cb, jobs: sc.filter((j) => B.cpus(j.cpu_count) === cb).length, median_mem: SV.median(sc.filter((j) => B.cpus(j.cpu_count) === cb).map((j) => j.min_memory_bytes)) })).filter((r) => r.jobs), compact: true, limit: null, filters: false, csv: "cpu_vs_mem", columns: [{ key: "cpus", label: "CPU bucket" }, { key: "jobs", label: "jobs", num: true, fmt: "num" }, { key: "median_mem", label: "median MinMemory", num: true, fmt: "bytes" }] });
    // ---- job table
    SV.html("#jobs-title", `Jobs (${rows.length.toLocaleString()} of ${jobs.length.toLocaleString()}; ${SV.esc(ft)})`);
    if (jobTable) jobTable.update(rows);
    else jobTable = SV.table("#table-jobs", { rows, columns: defaultKeys.map((k) => allCols.find((c) => c.key === k)).filter(Boolean), allColumns: allCols, limit: 200, csv: "jobs_filtered", sort: { key: "priority", desc: true } });
    SV.applyTz();
  }
  draw();
  SV.onTz(draw);
  SV.redrawOnTheme(draw);
});
