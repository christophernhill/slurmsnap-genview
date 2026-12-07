/* QOS & Limits: QOS table, where limits bind (§6.4), users vs limits for a selected QOS, partition→QOS matrix,
   association limits (§6.5). */
document.addEventListener("DOMContentLoaded", () => {
  const D = SLURMSNAP, m = SV.m, qosList = D.qos || [], assoc = D.assoc || [], parts = D.partitions || [], UL = D.derived_usage_vs_limits || {};
  if (!SV.has("sacctmgr-qos")) { SV.$$(".card").forEach((c) => (c.innerHTML = SV.absent("sacctmgr-qos"))); return; }
  const maxP = Math.max(0, ...qosList.map((q) => (typeof q.priority === "number" ? q.priority : 0)));
  const Tq = "sacctmgr_qos";
  const limText = (q) => (q.tres_limits || []).map((l) => `${l.limit}:${l.tres_type}${l.tres_name ? "/" + l.tres_name : ""}=${l.tres_type === "mem" ? SV.fmt.bytes(l.value) : l.value}`).join(" ");
  const rows = qosList.map((q) => Object.assign({}, q, { lim_text: limText(q), flags_text: (q.flags || []).join(","), preempt_text: (q.preempt_mode || []).join("+"), preempt_list: (q.preempt || []).join(","), parts_text: (q.partitions || []).join(",") }));
  // one column per (limit, TRES) combination present in the store, e.g. "MaxTRESPerUser cpu"; the common ones are shown by
  // default, the rest are in the column chooser
  const combos = new Map();
  for (const q of qosList) for (const l of q.tres_limits || []) { const k = `${l.limit}|${l.tres_type}|${l.tres_name || ""}`; combos.set(k, (combos.get(k) || 0) + 1); }
  const LIM_ORDER = ["MaxTRESPerUser", "GrpTRES", "MaxTRESPerJob", "MaxTRESPerNode", "MaxTRESPerAccount", "MaxTRESMinsPerJob", "GrpTRESMins", "GrpTRESRunMins", "MinTRESPerJob"];
  const TRES_ORDER = ["cpu", "mem", "node", "billing", "gres"];
  const comboKeys = SV.sortBy(Array.from(combos.keys()), (k) => { const [lim, tt, tn] = k.split("|"); const li = LIM_ORDER.indexOf(lim); const ti = TRES_ORDER.indexOf(tt); return `${li < 0 ? 9 : li}${ti < 0 ? 9 : ti}${tn}`; });
  const shortLim = (lim) => lim; // keep Slurm's own limit names (MaxTRESPerUser, GrpTRES, …) so the columns are recognisable
  const limCols = comboKeys.map((k) => { const [lim, tt, tn] = k.split("|"); const nm = tt + (tn ? "/" + tn : ""); return {
    key: "lim:" + k, label: `${lim} ${nm}`, num: true, title: `${lim} limit on TRES ${nm} (${combos.get(k)} QOS carry it)`,
    get: (q) => { const l = (q.tres_limits || []).find((x) => x.limit === lim && x.tres_type === tt && (x.tres_name || "") === tn); return l ? l.value : null; },
    fmt: (v) => (v == null ? '<span class="null" title="no such limit on this QOS">—</span>' : tt === "mem" ? SV.fmt.bytes(v) : SV.fmt.num(v)), unit: tt === "mem" ? "bytes" : "count",
    raw: (v) => (v == null ? "" : String(v)) }; });
  const defaultLim = new Set(["MaxTRESPerUser|cpu|", "MaxTRESPerUser|mem|", "MaxTRESPerUser|gres|gpu", "GrpTRES|cpu|", "GrpTRES|mem|", "GrpTRES|gres|gpu", "MaxTRESPerJob|cpu|", "MaxTRESPerJob|node|"]);
  const baseCols = [
    { key: "qos", label: "QOS", fmt: (v) => `<a href="#q=${encodeURIComponent(v)}">${SV.esc(v)}</a>` }, { key: "priority", label: "priority", num: true, table: Tq }, { key: "qos_normalized", label: "qos_normalized", num: true, fmt: "frac", digits: 3, nullText: `priority not numeric or max is 0 (max ${maxP})` },
    { key: "flags_text", label: "flags", clip: true }, { key: "usage_factor", label: "usage factor", num: true, table: Tq }, { key: "preempt_text", label: "preempt mode" }, { key: "preempt_list", label: "preempts", clip: true }, { key: "grace_time_s", label: "grace", num: true, fmt: "seconds", table: Tq },
    { key: "max_wall_s", label: "max wall", num: true, fmt: "seconds", table: Tq }, { key: "max_jobs_per_user", label: "max jobs/user", num: true, table: Tq }, { key: "max_submit_jobs_per_user", label: "max submit/user", num: true, table: Tq }, { key: "grp_jobs", label: "grp jobs", num: true, table: Tq },
    { key: "lim_text", label: "all TRES limits (text)", clip: true, wrap: false }, { key: "pending_jobs", label: "pending", num: true, fmt: "num" }, { key: "running_jobs", label: "running", num: true, fmt: "num" }, { key: "parts_text", label: "partition QOS of", clip: true, fmt: (v) => (v ? v.split(",").map(SV.link.partition).join(", ") : "—") }];
  const tailKeys = new Set(["lim_text", "pending_jobs", "running_jobs", "parts_text"]);
  const allCols = baseCols.filter((c) => !tailKeys.has(c.key)).concat(limCols, baseCols.filter((c) => tailKeys.has(c.key)));
  const shownCols = allCols.filter((c) => !c.key.startsWith("lim:") ? c.key !== "lim_text" : defaultLim.has(c.key.slice(4)) || limCols.length <= 8);
  SV.table("#table-qos", { rows, limit: 200, csv: "qos", hashKey: "tbl.qos", sort: { key: "running_jobs", desc: true }, rowClass: (r) => (r.qos === SV.hash.get().q ? "selected" : ""), columns: shownCols, allColumns: allCols });
  SV.$("#table-qos").insertAdjacentHTML("beforebegin", `<p class="muted small">TRES limits are one column per limit and resource (${limCols.length} combinations in this store; ${shownCols.filter((c) => c.key.startsWith("lim:")).length} shown, the rest and the single text column are in the column chooser). Column names are Slurm's limit name followed by the TRES (cpu, mem, node, gres/gpu, gres/gpu:&lt;model&gt; for a model-specific limit). — means the QOS has no such limit.</p>`);

  // ---- where limits bind
  const uvl = UL.usage_vs_limits || [];
  const mr = UL.match_rates || [];
  SV.html("#method-note", `<strong>Method (§6.4).</strong> The limit that binds a job is the <em>partition QOS</em> of the partition it listed unless the job's own QOS carries <code>OVERRIDE_PARTITION_QOS</code>, in which case the job's QOS binds. A running job's allocated TRES counts toward both its own QOS and its partition's QOS. Usage = squeue <code>tres-alloc</code> of RUNNING jobs. With this rule, "running usage + this job's request &gt; limit" holds for ${mr.map((r) => `${r.over} of ${r.jobs} ${r.reason} jobs`).join(", ") || "n/a"} in this snapshot. The site shows the three numbers (usage, request, limit) and lets the admin judge; it does not claim to reproduce Slurm. Rows with usage above the limit (fraction &gt; 1) can occur when reservation-QOS jobs also count toward a partition QOS. Sources: squeue ${SV.fmt.ts(SV.capOf("squeue"))}, sacctmgr-qos ${SV.fmt.ts(SV.capOf("sacctmgr-qos"))}.`);
  const groups = SV.by(uvl, (r) => `${r.qos}|${r.tres_type}|${r.tres_name || ""}`);
  const bind = Array.from(groups.entries()).map(([k, rs]) => { const [qos, tt, tn] = k.split("|"); return { qos, tres: tt + (tn ? "/" + tn : ""), type: tt, limit: rs[0].lim, users: rs.length, at90: rs.filter((r) => r.fraction >= 0.9).length, at100: rs.filter((r) => r.fraction >= 1).length, over: rs.filter((r) => r.fraction > 1).length, max_user: SV.sortBy(rs, (r) => r.fraction, true)[0] }; });
  SV.table("#table-binding", { rows: SV.sortBy(bind, (r) => r.at90, true), limit: 100, csv: "limits_binding", columns: [
    { key: "qos", label: "QOS", fmt: (v) => `<a href="#q=${encodeURIComponent(v)}">${SV.esc(v)}</a>` }, { key: "tres", label: "TRES" }, { key: "limit", label: "MaxTRESPerUser", num: true, fmt: (v, r) => (r.type === "mem" ? SV.fmt.bytes(v) : SV.fmt.num(v)) }, { key: "users", label: "users with running usage in scope", num: true, fmt: "num" },
    { key: "at90", label: "users at ≥ 90 %", num: true, fmt: "num" }, { key: "at100", label: "users at 100 %", num: true, fmt: "num" }, { key: "over", label: "users above (> 100 %)", num: true, fmt: "num", title: "usage above the limit: reservation-QOS jobs charged to the partition QOS, or skew" }, { key: "max_user", label: "highest", fmt: (u) => (u ? `${SV.link.user(u.user_name)} ${SV.fmt.pct(u.fraction, 0)}` : "—") }] });

  // ---- users vs limits for selected QOS
  const withLimits = qosList.filter((q) => (q.tres_limits || []).some((l) => l.limit === "MaxTRESPerUser"));
  const sel = SV.$("#sel-qos");
  sel.innerHTML = withLimits.map((q) => `<option value="${SV.esc(q.qos)}">${SV.esc(q.qos)}</option>`).join("");
  const blocked = new Map(); // user|qos -> pending QOSMax* jobs (from user_qos_jobs we only have totals; use usage rows' jobs; pending blocked counts come from jobs via derived? approximate with user_qos_jobs.pending)
  for (const r of UL.user_qos_jobs || []) blocked.set(`${r.user_name}|${r.qos}`, r);
  function drawUsers() {
    const h = SV.hash.get(); const qn = h.q && withLimits.some((q) => q.qos === h.q) ? h.q : (sel.value || (withLimits[0] || {}).qos);
    if (!qn) { SV.html("#chart-users", "<p class='muted small'>no QOS carries a MaxTRESPerUser limit</p>"); return; }
    sel.value = qn;
    const q = qosList.find((x) => x.qos === qn);
    SV.html("#users-title", `Users vs MaxTRESPerUser limits in QOS ${SV.esc(qn)}`);
    const t = SV.theme();
    const lims = (q.tres_limits || []).filter((l) => l.limit === "MaxTRESPerUser");
    const rs = uvl.filter((r) => r.qos === qn);
    const usersHere = SV.uniq(rs.map((r) => r.user_name));
    const order = SV.sortBy(usersHere, (u) => Math.max(0, ...rs.filter((r) => r.user_name === u).map((r) => r.fraction)), true).slice(0, 40);
    const types = SV.uniq(lims.map((l) => l.tres_type + "|" + (l.tres_name || "")));
    if (!order.length) SV.emptyChart("#chart-users", "no user has running usage in this QOS scope");
    else SV.plot("#chart-users", types.map((k, i) => { const [tt, tn] = k.split("|"); const lim = lims.find((l) => l.tres_type === tt && (l.tres_name || "") === tn); return { type: "bar", name: `${tt}${tn ? "/" + tn : ""} (limit ${tt === "mem" ? SV.fmt.bytes(lim.value) : lim.value})`, x: order, y: order.map((u) => { const r = rs.find((r) => r.user_name === u && r.tres_type === tt && (r.tres_name || "") === tn); return r ? r.fraction : 0; }), marker: { color: t.series[i % 8], line: SV.barLine() }, hovertemplate: `%{x}<br>${tt}${tn ? "/" + tn : ""}: %{y:.0%} of the limit<extra></extra>` }; }), { barmode: "group", height: 380, title: `Running usage as a fraction of MaxTRESPerUser, QOS ${qn} (top ${order.length} users) · squeue ${SV.tsText(SV.capOf("squeue"))}`, yaxis: { title: "fraction of limit", tickformat: ".0%" }, xaxis: { tickangle: -45, automargin: true }, shapes: [{ type: "line", x0: -0.5, x1: order.length - 0.5, y0: 1, y1: 1, line: { color: SV.pal.status.critical, width: 1, dash: "dot" } }] });
    const trows = usersHere.map((u) => { const o = { user: u }; for (const k of types) { const [tt, tn] = k.split("|"); const r = rs.find((r) => r.user_name === u && r.tres_type === tt && (r.tres_name || "") === tn); o["u:" + k] = r ? r.used : 0; o["f:" + k] = r ? r.fraction : 0; } const b = blocked.get(`${u}|${qn}`) || {}; o.pending = b.pending || 0; o.running = b.running || 0; return o; });
    SV.table("#table-users", { rows: trows, limit: 100, csv: `users_vs_limits_${qn}`, sort: { key: "f:" + types[0], desc: true }, columns: [{ key: "user", label: "user", fmt: "user" }].concat(types.flatMap((k) => { const [tt, tn] = k.split("|"); const lim = lims.find((l) => l.tres_type === tt && (l.tres_name || "") === tn); const nm = tt + (tn ? "/" + tn : ""); return [{ key: "u:" + k, label: `${nm} running usage`, num: true, fmt: tt === "mem" ? "bytes" : "num" }, { key: "f:" + k, label: `${nm} / limit ${tt === "mem" ? SV.fmt.bytes(lim.value) : lim.value}`, num: true, fmt: (v) => `${SV.fmt.pct(v, 0)} <div class="meter"><i class="${v > 1 ? "crit" : v >= 0.9 ? "warn" : "ok"}" style="width:${Math.min(100, 100 * v)}%"></i></div>` }]; })).concat([{ key: "running", label: "running jobs in scope", num: true, fmt: "num" }, { key: "pending", label: "pending jobs in scope", num: true, fmt: "num", title: "pending jobs whose job or partition QOS is this QOS (not only QOSMax* reasons)" }]) });
  }
  sel.addEventListener("change", () => SV.hash.update({ q: sel.value }));
  window.addEventListener("hashchange", () => { drawUsers(); SV.$$("#table-qos tbody tr").forEach((tr) => tr.classList.toggle("selected", tr.firstElementChild.textContent.trim() === SV.hash.get().q)); });
  drawUsers();

  // ---- partition → QOS matrix
  if (!SV.has("scontrol-partition")) SV.html("#matrix", SV.absent("scontrol-partition"));
  else {
    const named = SV.uniq(parts.flatMap((p) => ((p.access || {}).allow_qos || []).concat(p.qos ? [p.qos] : []))).sort();
    let h = `<div class="matrix"><table><thead><tr><th>partition</th><th>ALL</th>${named.map((q) => `<th>${SV.esc(q)}</th>`).join("")}</tr></thead><tbody>`;
    for (const p of SV.sortBy(parts, (p) => p.partition)) {
      const allowed = new Set(((p.access || {}).allow_qos || []));
      const denied = new Set(((p.access || {}).deny_qos || []));
      h += `<tr><th>${SV.link.partition(p.partition)}</th><td class="${p.is_allow_qos_all ? "all" : ""}" title="${p.is_allow_qos_all ? "AllowQos=ALL" : ""}">${p.is_allow_qos_all ? "ALL" : ""}</td>`;
      for (const q of named) { const own = p.qos === q; const on = p.is_allow_qos_all || allowed.has(q); const den = denied.has(q); h += `<td class="${own ? "own" : on && !den ? "on" : ""}" title="${SV.esc(p.partition)} / ${SV.esc(q)}${own ? ": partition QOS" : ""}${den ? ": denied" : on ? ": allowed" : ""}">${own ? "◆" : den ? "✕" : ""}</td>`; }
      h += `</tr>`;
    }
    h += `</tbody></table></div><p class="muted small">Columns are the QOS named in any AllowQos list or set as a partition QOS; ✕ marks DenyQos.</p>`;
    SV.html("#matrix", h);
  }

  // ---- association limits
  const al = UL.assoc_limits || [];
  const alRows = al.map((a) => Object.assign({}, a));
  const grpAssoc = assoc.filter((a) => (a.tres_limits || []).length).map((a) => ({ assoc_id: a.assoc_id, user_name: a.user_name, account: a.account, partition: a.partition, grp_tres: a.tres_limits.map((t) => `${t.limit} ${t.tres_type}${t.tres_name ? "/" + t.tres_name : ""}=${t.value}`).join("; "), running: (UL.assoc_counts[a.assoc_id] || {}).running || 0, pending: (UL.assoc_counts[a.assoc_id] || {}).pending || 0 }));
  const L = (v, unl) => (v != null ? SV.fmt.num(v) : unl ? SV.fmt.inf() : SV.fmt.nul("not set"));
  SV.html("#table-assoc-limits", `<div id="t-al"></div><h4>Associations with GrpTRES limits</h4><div id="t-grp"></div>`);
  SV.table("#t-al", { rows: alRows, limit: 100, csv: "assoc_limits", empty: SV.has("sacctmgr-assoc") ? "no association carries a job or wall limit" : "sacctmgr-assoc absent", columns: [
    { key: "assoc_id", label: "assoc_id", num: true }, { key: "user_name", label: "user", fmt: (v) => (v == null ? '<span class="muted">(account level)</span>' : SV.link.user(v)) }, { key: "account", label: "account", fmt: "account" }, { key: "partition", label: "partition", nullText: "not set" },
    { key: "max_jobs", label: "max_jobs", num: true, fmt: (v, r) => L(v, r.max_jobs_unlimited) }, { key: "grp_jobs", label: "grp_jobs", num: true, fmt: (v, r) => L(v, r.grp_jobs_unlimited) }, { key: "max_submit_jobs", label: "max_submit_jobs", num: true, fmt: (v, r) => L(v, r.max_submit_jobs_unlimited) }, { key: "max_wall_s", label: "max_wall", num: true, fmt: (v, r) => (v != null ? SV.fmt.seconds(v) : r.max_wall_unlimited ? SV.fmt.inf() : SV.fmt.nul("not set")) },
    { key: "running", label: "running", num: true, fmt: "num" }, { key: "pending", label: "pending", num: true, fmt: "num" }] });
  SV.table("#t-grp", { rows: grpAssoc, limit: 100, csv: "assoc_grptres", empty: "no association carries a TRES limit", columns: [{ key: "assoc_id", label: "assoc_id", num: true }, { key: "user_name", label: "user", fmt: (v) => (v == null ? '<span class="muted">(account level)</span>' : SV.link.user(v)) }, { key: "account", label: "account", fmt: "account" }, { key: "partition", label: "partition", nullText: "not set" }, { key: "grp_tres", label: "TRES limits" }, { key: "running", label: "running", num: true, fmt: "num" }, { key: "pending", label: "pending", num: true, fmt: "num" }] });
  SV.onTz(drawUsers); SV.redrawOnTheme(drawUsers);
});
