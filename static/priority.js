/* Priority Explorer: formula with this cluster's weights, filters, who-has-a-row, stacked weighted factors for the
   top N jobs of a partition, "what separates jobs" (§6.3), factor distributions, priority vs pending scatter, full table. */
document.addEventListener("DOMContentLoaded", () => {
  const D = SLURMSNAP, m = SV.m, R = D.derived_rank || {}, W = (D.config || {}).weights || m.weights || {};
  const sprio = D.sprio || [], parts = D.partitions || [], qosList = D.qos || [];
  const partByName = SV.index(parts, "partition"), qosByName = SV.index(qosList, "qos");
  const pin = new Map(((D.config || {}).pinned || []).map((p) => [p.key, p]));
  const F = SV.factorOrder;

  // ---- explanation
  const wv = (k) => (W[k] == null ? "?" : SV.fmt.num(W[k]));
  const maxJF = R.max_partition_job_factor, maxQ = R.max_qos_priority;
  SV.html("#explain-body", `
    <div class="formula">priority = ${wv("age")}·age + ${wv("fair_share")}·fair_share + ${wv("job_size")}·job_size + ${wv("partition")}·partition + ${wv("qos")}·qos + ${wv("assoc")}·assoc + site − nice</div>
    <p class="small">Each normalized factor is in [0, 1]. <code>partition_normalized = priority_job_factor ÷ max over partitions</code> (max here ${SV.fmt.num(maxJF)}); <code>qos_normalized = qos.priority ÷ max over QOS</code> (max here ${SV.fmt.num(maxQ)}); age saturates at PriorityMaxAge = <code>${SV.esc((pin.get("PriorityMaxAge") || {}).value_printed || "?")}</code>; fair share is Fair Tree's <code>fair_share</code> from sshare, decayed with PriorityDecayHalfLife = <code>${SV.esc((pin.get("PriorityDecayHalfLife") || {}).value_printed || "?")}</code>; PriorityFavorSmall = <code>${SV.esc((pin.get("PriorityFavorSmall") || {}).value_printed || "?")}</code>; PriorityType = <code>${SV.esc((pin.get("PriorityType") || {}).value_printed || "?")}</code>. Weights are the <code>PriorityWeight*</code> rows of <code>scontrol show config</code>${SV.has("scontrol-config") ? ` (file ${(m.sources["scontrol-config"] || {}).file_id}, ${SV.fmt.ts(SV.capOf("scontrol-config"))})` : " (absent)"}.</p>
    <p class="small"><strong>Check:</strong> the sum of the <code>_weighted</code> columns minus <code>nice</code> reproduces the printed <code>priority</code> within rounding on ${(R.delta_histogram || []).filter((d) => Math.abs(d.delta) <= 2).reduce((a, d) => a + d.rows, 0).toLocaleString()} of ${sprio.length.toLocaleString()} sprio rows (|delta| ≤ 2); the ${(R.delta_histogram || []).filter((d) => Math.abs(d.delta) > 2).reduce((a, d) => a + d.rows, 0)} larger deltas are flagged in the table. Delta histogram: ${(R.delta_histogram || []).map((d) => `${d.delta}: ${d.rows}`).join(", ")}.</p>`);
  if (!SV.has("sprio")) { SV.$("#sprio-absent").hidden = false; SV.$$(".card").forEach((c) => { if (c.id !== "explain") c.hidden = true; }); SV.$("#filters").hidden = true; return; }

  // ---- fixed x-axis: highest priority in the snapshot rounded up to a two-digit round number (…50,000 / …00,000 steps)
  const roundUp2 = (x) => { if (!(x > 0)) return 0; const step = Math.pow(10, Math.floor(Math.log10(x))) / 2; return Math.ceil(x / step) * step; };
  const globalMax = Math.max(0, ...sprio.map((s) => s.priority || 0)), globalNice = Math.max(0, ...sprio.map((s) => s.nice || 0));
  const fixedRange = [0, roundUp2(globalMax)]; // negative nice segments are clipped at 0 in fixed mode; the table keeps them
  let stored = null; try { stored = localStorage.getItem("slurmsnap.priority.axis"); } catch (e) {}
  const axis = { fixed: stored === "fixed" };
  const setAxis = (fixed) => { axis.fixed = fixed; try { localStorage.setItem("slurmsnap.priority.axis", fixed ? "fixed" : "auto"); } catch (e) {} SV.hash.update({ axis: fixed ? "fixed" : "" }); SV.$("#axis-auto").classList.toggle("on", !fixed); SV.$("#axis-auto").setAttribute("aria-pressed", String(!fixed)); SV.$("#axis-fixed").classList.toggle("on", fixed); SV.$("#axis-fixed").setAttribute("aria-pressed", String(fixed)); SV.html("#axis-note", fixed ? `0 – ${SV.fmt.num(fixedRange[1])} (highest priority ${SV.fmt.num(globalMax)} in the snapshot, rounded up${globalNice ? "; negative nice segments are clipped at 0" : ""})` : ""); draw(); };
  let storedSet = null; try { storedSet = localStorage.getItem("slurmsnap.priority.stats"); } catch (e) {}
  axis.statSet = SV.hash.get().stats || storedSet || "partition";
  SV.$("#stat-set").value = axis.statSet;
  SV.$("#stat-set").addEventListener("change", () => { axis.statSet = SV.$("#stat-set").value; try { localStorage.setItem("slurmsnap.priority.stats", axis.statSet); } catch (e) {} SV.hash.update({ stats: axis.statSet === "partition" ? "" : axis.statSet }); draw(); });
  const CUTS = [[0.25, "lowest 25 %"], [0.5, "median"], [0.75, "lowest 75 %"], [0.9, "lowest 90 %"], [0.95, "lowest 95 %"]];
  SV.$("#axis-auto").addEventListener("click", () => setAxis(false));
  SV.$("#axis-fixed").addEventListener("click", () => setAxis(true));

  // ---- filters: multi-value pickers for partition / user / account / QOS / reason; plain inputs for the rest
  const partCounts = SV.count(sprio, (s) => s.partition);
  const partOrder = SV.sortBy(Array.from(partCounts.keys()), (p) => partCounts.get(p), true);
  const reasonCounts = SV.count(sprio, (s) => s.q_reason || "None");
  const qosCounts = SV.count(sprio, (s) => s.qos), userCounts = SV.count(sprio, (s) => s.user_name), acctCounts = SV.count(sprio, (s) => s.account);
  const valuesOf = (counts, byCount) => (byCount ? SV.sortBy(Array.from(counts.keys()), (k) => counts.get(k), true) : SV.sortBy(Array.from(counts.keys()), (k) => k)).filter((k) => k != null).map((k) => ({ v: k, label: `${counts.get(k)} rows` }));
  const LIST = ["partition", "user", "account", "qos", "reason"], SCALAR = ["job", "topn", "end", "stride"];
  const ids = LIST.concat(SCALAR);
  const h0 = SV.hash.get();
  const ALL = "~all"; // hash token for an explicitly emptied partition box (the default is the busiest partition)
  const splitList = (v) => (v && v !== ALL ? String(v).split(",").map((x) => x.trim()).filter(Boolean) : []);
  const state = { partition: h0.partition != null ? splitList(h0.partition) : (partOrder[0] ? [partOrder[0]] : []), user: splitList(h0.user), account: splitList(h0.account), qos: splitList(h0.qos), reason: splitList(h0.reason),
    job: h0.job || "", topn: h0.topn || "40", end: h0.end || "top", stride: h0.stride || "1" };
  const writeHash = () => SV.hash.update({ partition: state.partition.length ? state.partition.join(",") : ALL, user: state.user.join(","), account: state.account.join(","), qos: state.qos.join(","), reason: state.reason.join(","),
    job: state.job, topn: state.topn === "40" ? "" : state.topn, end: state.end === "top" ? "" : state.end, stride: state.stride === "1" ? "" : state.stride });
  // note: an explicitly empty partition list ("partition=" in the hash) means all partitions; the default is the busiest one
  const picks = {};
  const mk = (k, values, placeholder) => { picks[k] = SV.multiPick("#f-" + k, { values, selected: state[k], placeholder, onChange: (sel) => { state[k] = sel; writeHash(); draw(); } }); };
  mk("partition", valuesOf(partCounts, true), "any partition"); mk("user", valuesOf(userCounts, false), "any user"); mk("account", valuesOf(acctCounts, false), "any account");
  mk("qos", valuesOf(qosCounts, true), "any QOS"); mk("reason", valuesOf(reasonCounts, true), "any reason");
  SCALAR.forEach((k) => { const e = SV.$("#f-" + k); if (e && state[k] != null) e.value = state[k]; e.addEventListener(e.tagName === "SELECT" ? "change" : "input", () => { state[k] = e.value; writeHash(); draw(); }); });
  SV.$("#f-clear").addEventListener("click", () => { LIST.forEach((k) => { state[k] = []; picks[k].set([], true); }); state.job = ""; state.topn = "40"; state.end = "top"; state.stride = "1"; SCALAR.forEach((k) => { const e = SV.$("#f-" + k); if (e) e.value = state[k]; }); SV.hash.set(Object.assign({ partition: ALL }, axis.fixed ? { axis: "fixed" } : {}, axis.statSet !== "partition" ? { stats: axis.statSet } : {}), true); draw(); });
  window.addEventListener("hashchange", () => { const h = SV.hash.get(); LIST.forEach((k) => { state[k] = splitList(h[k]); picks[k].set(state[k], true); }); SCALAR.forEach((k) => { if (h[k] != null) { state[k] = h[k]; const e = SV.$("#f-" + k); if (e) e.value = h[k]; } }); draw(); });
  const m_ = (k, v) => SV.multiMatch(state[k], v);
  const filtered = (withPartition) => sprio.filter((s) => (!withPartition || m_("partition", s.partition)) && m_("user", s.user_name) && m_("account", s.account) && m_("qos", s.qos) && m_("reason", s.q_reason || "None") && (!state.job || String(s.job_id).startsWith(state.job) || (s.job_ref || "").startsWith(state.job)));
  const lt = (k, word) => (state[k].length ? `${word}${state[k].length > 1 ? "s" : ""} ${state[k].join(" | ")}` : "");
  const filterText = () => [state.partition.length ? lt("partition", "partition") : "all partitions", lt("user", "user"), lt("account", "account"), lt("qos", "QOS"), lt("reason", "reason"), state.job ? `job ${state.job}*` : ""].filter(Boolean).join(", ");
  const onePartition = () => (state.partition.length === 1 && !state.partition[0].includes("*") ? state.partition[0] : null);
  const capTxt = `sprio ${SV.tsText(SV.capOf("sprio"))}`;
  const hover = (s) => `job ${s.job_ref || s.job_id} · ${s.user_name || ""} / ${s.account || ""} · QOS ${s.qos || ""}<br>reason ${s.q_reason || "None"} · waiting since eligible ${SV.fmt.seconds(s.q_eligible_wait_s)} · since submit ${SV.fmt.seconds(s.q_pending_s)}`;

  // ---- who has a row (built once; not filtered)
  (function () {
    const ww = R.with_without || [];
    const tot = SV.sum(ww, (r) => r.pending), wt = SV.sum(ww, (r) => r.with_sprio);
    SV.html("#who-summary", `${SV.fmt.num(tot)} pending squeue rows: ${SV.fmt.num(wt)} with an sprio row, ${SV.fmt.num(tot - wt)} without`);
    SV.html("#who-has-row", `<div id="who-table"></div>`);
    SV.table("#who-table", { rows: ww.map((r) => ({ reason: r.reason == null ? "None" : r.reason, pending: r.pending, with_sprio: r.with_sprio, without: r.pending - r.with_sprio })), compact: true, limit: null, filters: false, csv: "sprio_coverage_by_reason", columns: [
      { key: "reason", label: "squeue reason", fmt: (v) => `<i class="swatch" style="background:${SV.reasonColor(v)}"></i>${SV.esc(v)} <a class="small" href="queue.html#state=PENDING&reason=${encodeURIComponent(v)}">queue</a>` }, { key: "pending", label: "pending rows", num: true, fmt: "num" }, { key: "with_sprio", label: "with sprio row", num: true, fmt: "num" }, { key: "without", label: "without", num: true, fmt: "num" }] });
  })();

  const fullCols = [
    { key: "job_ref", label: "job", fmt: "job" }, { key: "partition", label: "partition", fmt: "partition" }, { key: "user_name", label: "user", fmt: "user", table: "sprio_priority" }, { key: "account", label: "account", fmt: "account", table: "sprio_priority" }, { key: "qos", label: "QOS", fmt: "qos", table: "sprio_priority" },
    { key: "q_reason", label: "reason (squeue)", fmt: (v) => (v == null ? '<span class="null" title="NULL reason, printed None">None</span>' : SV.esc(v)) }, { key: "rank_in_partition", label: "rank", num: true, fmt: "num" }, { key: "eligible_in_partition", label: "eligible", num: true, fmt: "num" },
    { key: "priority", label: "priority", num: true, fmt: "num", table: "sprio_priority" }, { key: "reconstructed", label: "reconstructed", num: true, fmt: "num", title: "sum of weighted factors − nice (site)" }, { key: "delta", label: "delta", num: true, fmt: (v) => (Math.abs(v) > 2 ? `<strong title="|delta| > 2: sprio and the controller evidently disagreed at capture">${v}</strong>` : String(v)) },
  ].concat(F.flatMap((f) => [{ key: f + "_weighted", label: f + " w", num: true, fmt: "num", table: "sprio_priority" }, { key: f + "_normalized", label: f + " n", num: true, fmt: "frac", digits: 4, table: "sprio_priority" }])).concat([
    { key: "nice", label: "nice", num: true, fmt: "num", table: "sprio_priority" }, { key: "sc_start_at", label: "est. start (scontrol)", fmt: (v) => (v == null ? SV.fmt.nul("no estimate (scontrol start_at NULL)") : SV.fmt.ts(v)) },
    { key: "q_eligible_wait_s", label: "waiting since eligible", num: true, fmt: "seconds", title: SV.WAIT_NOTE, nullText: "eligible_at not set" }, { key: "q_pending_s", label: "since submit (PendingTime)", num: true, fmt: "seconds", title: "squeue PendingTime: capture − submit" },
    { key: "q_cpu_count", label: "CPUs", num: true }, { key: "q_node_count", label: "nodes", num: true }, { key: "q_time_limit_s", label: "time limit", num: true, fmt: "seconds" }, { key: "sc_last_sched_eval_at", label: "last sched eval", fmt: "ts" }]);
  let fullTable = null;

  function draw() {
    const t = SV.theme();
    const set = filtered(true); // partition-scoped set (stack, separation, distributions, table)
    const topN = Math.max(1, Number(state.topn) || 40), stride = Math.max(1, Math.round(Number(state.stride)) || 1), bottom = state.end === "bottom";
    const ftxt = filterText();
    // ---- stacked bars: top or bottom N by priority, then every stride-th row; always drawn highest first
    const sorted = SV.sortBy(set, (s) => s.priority, true);
    const picked = bottom ? sorted.slice(Math.max(0, sorted.length - topN)) : sorted.slice(0, topN);
    // stride anchors at the extreme row: the highest (top) or the lowest (bottom) is always kept
    const top = stride > 1 ? picked.filter((s, i) => (bottom ? picked.length - 1 - i : i) % stride === 0) : picked;
    const selText = `${bottom ? "bottom" : "top"} ${picked.length}${stride > 1 ? `, every ${stride}${stride === 2 ? "nd" : stride === 3 ? "rd" : "th"} row (${top.length} shown)` : ""}`;
    SV.html("#stack-title", `Weighted factors, ${selText} of ${set.length} sprio rows (${SV.esc(ftxt)})`);
    SV.$("#chart-stack").classList.toggle("tall", top.length > 0);
    if (!top.length) SV.emptyChart("#chart-stack", `no sprio rows match (${ftxt}); widen the filters or press Clear`);
    else {
      const labels = top.map((s) => `${s.job_ref || s.job_id}${onePartition() ? "" : " @" + s.partition}`);
      const traces = F.filter((f) => top.some((s) => s[f + "_weighted"])).map((f) => ({ type: "bar", orientation: "h", name: f, y: labels, x: top.map((s) => s[f + "_weighted"] || 0), marker: { color: SV.factorColor(f), line: SV.barLine() }, customdata: top.map((s) => [s[f + "_normalized"], hover(s)]), hovertemplate: `%{y}<br>${f}: %{x:,} (normalized %{customdata[0]:.4f})<br>%{customdata[1]}<extra></extra>` }));
      if (top.some((s) => s.nice)) traces.push({ type: "bar", orientation: "h", name: "nice (negative)", y: labels, x: top.map((s) => -(s.nice || 0)), marker: { color: t.nice, line: SV.barLine() }, hovertemplate: "%{y}<br>nice: %{x:,}<extra></extra>" });
      traces.push({ type: "scatter", mode: "markers", name: "printed priority", y: labels, x: top.map((s) => s.priority), marker: { color: t.ink, size: 5, symbol: "line-ns", line: { width: 1, color: t.ink } }, hovertemplate: "%{y}: priority %{x:,}<extra></extra>" });
      const xaxis = axis.fixed ? { title: "weighted priority units (fixed axis)", range: fixedRange, autorange: false } : { title: "weighted priority units" };
      // priority cutoffs over the chosen set: vertical markers at the 25 / 50 / 75 / 90 / 95 % points
      const statRows = axis.statSet === "all" ? sprio : axis.statSet === "filtered" ? set : (state.partition.length ? sprio.filter((s) => m_("partition", s.partition)) : sprio);
      const statName = axis.statSet === "all" ? "all sprio rows" : axis.statSet === "filtered" ? `filtered rows (${ftxt})` : (state.partition.length ? `eligible set of ${state.partition.join(" | ")}` : "all sprio rows (no partition selected)");
      const sortedP = statRows.map((s) => s.priority).filter((v) => v != null).sort((a, b) => a - b);
      const cuts = sortedP.length ? CUTS.map(([q, label]) => ({ q, label, v: SV.quantile(sortedP, q) })) : [];
      const shapes = cuts.map((c) => ({ type: "line", x0: c.v, x1: c.v, y0: 0, y1: 1, yref: "paper", line: { color: c.q === 0.5 ? t.ink : t.muted, width: c.q === 0.5 ? 2 : 1, dash: c.q === 0.5 ? "solid" : "dot" } }));
      const annotations = cuts.map((c, i) => ({ x: c.v, y: 1, yref: "paper", yanchor: "bottom", yshift: (i % 3) * 11, text: c.q === 0.5 ? "median" : `${Math.round(100 * c.q)} %`, showarrow: false, font: { size: 10, color: c.q === 0.5 ? t.ink : t.muted }, hovertext: `${c.label}: ${SV.fmt.num(Math.round(c.v))} (${statName}, ${sortedP.length} rows)` }));
      SV.html("#stat-note", sortedP.length ? `${sortedP.length} rows: ` + cuts.map((c) => `${c.label} ${SV.fmt.num(Math.round(c.v))}`).join(" · ") : "no rows in the chosen set");
      SV.plot("#chart-stack", traces, { barmode: "relative", height: Math.max(360, 22 * top.length + 140), title: `${selText.charAt(0).toUpperCase() + selText.slice(1)} by priority, highest first, ${SV.esc(ftxt)} · ${capTxt}`, margin: { l: 10, t: 72 }, yaxis: { type: "category", range: [top.length - 0.5, -0.5], autorange: false, automargin: true }, xaxis, legend: { y: -0.08 }, shapes, annotations });
    }
    SV.table("#table-stack", { rows: top, compact: true, limit: 50, csv: "priority_top", columns: [{ key: "job_ref", label: "job", fmt: "job" }, { key: "partition", label: "partition", fmt: "partition" }, { key: "user_name", label: "user", fmt: "user" }, { key: "priority", label: "priority", num: true, fmt: "num" }].concat(F.map((f) => ({ key: f + "_weighted", label: f, num: true, fmt: "num" }))).concat([{ key: "nice", label: "nice", num: true, fmt: "num" }, { key: "delta", label: "delta", num: true }]) });
    // ---- separation (§6.3) for the selected partition's eligible set (all rows of the partition, not the user filter)
    const partSet = state.partition.length ? sprio.filter((s) => m_("partition", s.partition)) : sprio;
    const spread = partSet.length ? Math.max(...partSet.map((s) => s.priority)) - Math.min(...partSet.map((s) => s.priority)) : 0;
    const sepRows = F.concat(["nice"]).map((f) => { const key = f === "nice" ? "nice" : f + "_weighted"; const vals = partSet.map((s) => s[key] || 0); const d = vals.length ? Math.max(...vals) - Math.min(...vals) : 0; return { factor: f, range: d, share: spread ? d / spread : null }; });
    SV.html("#sep-title", `What separates jobs in ${state.partition.length ? SV.esc(state.partition.join(" | ")) : "all partitions"} (${partSet.length} eligible rows, priority spread ${SV.fmt.num(spread)})${state.partition.length > 1 || (state.partition[0] || "").includes("*") ? ' <span class="muted small">— several partitions: the partition factor now varies too</span>' : ""}`);
    if (!partSet.length) SV.emptyChart("#chart-sep", "no rows");
    else SV.plot("#chart-sep", [{ type: "bar", orientation: "h", y: sepRows.map((r) => r.factor), x: sepRows.map((r) => r.share == null ? 0 : r.share), marker: { color: sepRows.map((r) => (r.factor === "nice" ? t.nice : SV.factorColor(r.factor))), line: SV.barLine() }, text: sepRows.map((r) => (r.share == null ? "—" : (100 * r.share).toFixed(0) + " %")), textposition: "outside", cliponaxis: false, hovertemplate: "%{y}: range %{customdata:,} ÷ spread = %{x:.3f}<extra></extra>", customdata: sepRows.map((r) => r.range) }], { height: 300, title: `(max − min of weighted factor) ÷ (max − min of priority), ${SV.esc(state.partition.length ? state.partition.join(" | ") : "all")} · ${capTxt}`, margin: { l: 10, r: 60 }, yaxis: { type: "category", autorange: "reversed" }, xaxis: { title: "share of priority spread", rangemode: "tozero" }, showlegend: false });
    SV.table("#table-sep", { rows: sepRows, compact: true, limit: null, filters: false, csv: "separation", columns: [{ key: "factor", label: "factor" }, { key: "range", label: "max − min (weighted)", num: true, fmt: "num" }, { key: "share", label: "share of priority spread", num: true, fmt: (v) => (v == null ? SV.fmt.nul("priority spread is 0") : SV.fmt.frac(v, 3)) }] });
    if (R.separation && R.separation.length) { // build-time table for all partitions ≥ 20 rows as a reference
      if (!SV.$("#table-sep-all")) SV.$("#table-sep").insertAdjacentHTML("afterend", `<h4>All partitions with ≥ 20 eligible rows (build time)</h4><div id="table-sep-all"></div>`);
      SV.table("#table-sep-all", { rows: R.separation.filter((r) => r.jobs >= 20), compact: true, limit: 25, csv: "separation_all", columns: [{ key: "partition", label: "partition", fmt: (v) => `<a href="#partition=${encodeURIComponent(v)}">${SV.esc(v)}</a>` }, { key: "jobs", label: "rows", num: true, fmt: "num" }, { key: "priority_spread", label: "spread", num: true, fmt: "num" }, { key: "fair_share_share", label: "fair share", num: true, fmt: "frac", digits: 3 }, { key: "age_share", label: "age", num: true, fmt: "frac", digits: 3 }, { key: "qos_share", label: "qos", num: true, fmt: "frac", digits: 3 }, { key: "job_size_share", label: "job size", num: true, fmt: "frac", digits: 3 }, { key: "assoc_share", label: "assoc", num: true, fmt: "frac", digits: 3 }, { key: "nice_share", label: "nice", num: true, fmt: "frac", digits: 3 }] });
    }
    // ---- distributions: one histogram per factor, shared x in weighted units
    const dist = SV.$("#charts-dist"); SV.html("#dist-title", `Factor distributions in weighted units (${set.length} rows, ${SV.esc(ftxt)})`);
    const facts = F.filter((f) => set.some((s) => s[f + "_weighted"]));
    dist.innerHTML = facts.map((f) => `<div class="chart" id="dist-${f}"></div>`).join("") || `<div class="sv-empty">no rows</div>`;
    const xmax = Math.max(1, ...facts.map((f) => Math.max(...set.map((s) => s[f + "_weighted"] || 0))));
    for (const f of facts) SV.plot(`#dist-${f}`, [{ type: "histogram", x: set.map((s) => s[f + "_weighted"] || 0), marker: { color: SV.factorColor(f), line: SV.barLine() }, nbinsx: 40, hovertemplate: "%{x}: %{y} rows<extra></extra>" }], { height: 200, title: f, margin: { l: 40, r: 10, t: 30, b: 36 }, xaxis: { range: [0, xmax * 1.02], title: "" }, yaxis: { title: "rows" }, showlegend: false });
    const distRows = facts.map((f) => { const v = set.map((s) => s[f + "_weighted"] || 0).sort((a, b) => a - b); return { factor: f, min: v[0], median: SV.quantile(v, 0.5), p90: SV.quantile(v, 0.9), max: v[v.length - 1], mean: SV.sum(v) / (v.length || 1) }; });
    SV.table("#table-dist", { rows: distRows, compact: true, limit: null, filters: false, csv: "factor_distribution", columns: [{ key: "factor", label: "factor" }, { key: "min", label: "min", num: true, fmt: "num" }, { key: "median", label: "median", num: true, fmt: "num", digits: 0 }, { key: "mean", label: "mean", num: true, fmt: "num", digits: 0 }, { key: "p90", label: "p90", num: true, fmt: "num", digits: 0 }, { key: "max", label: "max", num: true, fmt: "num" }] });
    // ---- scatter priority vs pending_s, colored by reason (identity palette, first eight reasons then Other)
    const sc = filtered(true).filter((s) => s.q_eligible_wait_s != null);
    SV.html("#scatter-title", `Priority vs waiting time since eligible (${sc.length} rows, ${SV.esc(ftxt)})`);
    const groups = SV.by(sc, (s) => SV.foldOther(s.q_reason || "None", SV.reasonOrder));
    const order = SV.reasonOrder.concat(["Other"]).filter((r) => groups.has(r));
    if (!sc.length) SV.emptyChart("#chart-scatter", "no rows");
    else {
      const traces = order.map((r) => { const g = groups.get(r); return { type: "scattergl", mode: "markers", name: r, x: g.map((s) => s.q_eligible_wait_s / 3600), y: g.map((s) => s.priority), marker: { color: r === "Other" ? SV.pal.gray : SV.reasonColor(r), size: 7, line: { width: 1, color: t.surface } }, customdata: g.map((s) => [s.job_ref || String(s.job_id), hover(s)]), hovertemplate: "%{customdata[1]}<br>priority %{y:,} · waiting %{x:.1f} h since eligible<extra></extra>" }; });
      const el = SV.plot("#chart-scatter", traces, { height: 380, title: `Priority vs waiting time since eligible, by squeue reason · ${capTxt}`, xaxis: { title: "waiting since eligible_at (hours; capture − eligible_at, site arithmetic)" }, yaxis: { title: "priority" } });
      el.removeAllListeners && el.removeAllListeners("plotly_click");
      el.on("plotly_click", (ev) => { const p = ev.points && ev.points[0]; if (p && p.customdata) location.href = `job.html#job_ref=${encodeURIComponent(p.customdata[0])}`; });
    }
    SV.table("#table-scatter", { rows: order.map((r) => { const g = groups.get(r); const ps = g.map((s) => s.q_eligible_wait_s).sort((a, b) => a - b); const ss = g.map((s) => s.q_pending_s).filter((v) => v != null).sort((a, b) => a - b); return { reason: r, rows: g.length, median_wait: SV.quantile(ps, 0.5), median_submit: SV.quantile(ss, 0.5), median_priority: SV.median(g.map((s) => s.priority)) }; }), compact: true, limit: null, filters: false, csv: "scatter_summary", columns: [{ key: "reason", label: "reason", fmt: (v) => `<i class="swatch" style="background:${v === "Other" ? SV.pal.gray : SV.reasonColor(v)}"></i>${SV.esc(v)}` }, { key: "rows", label: "rows", num: true, fmt: "num" }, { key: "median_wait", label: "median waiting since eligible", num: true, fmt: "seconds", title: SV.WAIT_NOTE }, { key: "median_submit", label: "median since submit", num: true, fmt: "seconds" }, { key: "median_priority", label: "median priority", num: true, fmt: "num", digits: 0 }] });
    // ---- full table
    const rows = filtered(true);
    const dc = fullCols.slice(0, 11).concat(F.filter((f) => rows.some((s) => s[f + "_weighted"])).flatMap((f) => fullCols.filter((c) => c.key === f + "_weighted" || c.key === f + "_normalized"))).concat(fullCols.slice(-6));
    if (fullTable) { fullTable.state.cols = fullTable.state.cols.length ? fullTable.state.cols : dc; fullTable.update(rows); }
    else fullTable = SV.table("#table-full", { rows, columns: dc, allColumns: fullCols, limit: 200, csv: "sprio_filtered", sort: { key: "priority", desc: true }, rowClass: (r) => (Math.abs(r.delta) > 2 ? "flag" : "") });
    SV.applyTz();
  }
  if (SV.hash.get().axis === "fixed") axis.fixed = true;
  if (axis.fixed) setAxis(true); else draw();
  SV.onTz(draw);
  SV.redrawOnTheme(draw);
});
