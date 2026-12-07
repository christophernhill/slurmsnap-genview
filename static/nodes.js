/* Nodes & Resources: state×flags matrix, GPU supply vs demand (§6.8), drained/down table, idle-but-unused groups
   (§6.6 per shape group, precomputed), reservation Gantt + table, node table with a side panel of the jobs on a node. */
document.addEventListener("DOMContentLoaded", () => {
  const D = SLURMSNAP, m = SV.m, nodes = D.nodes || [], resvs = D.reservations || [], cap = D.derived_capacity || {}, FG = D.derived_fit_groups || {};
  const capN = SV.capOf("scontrol-node");
  if (!SV.has("scontrol-node")) { SV.$$(".card").forEach((c) => (c.innerHTML = SV.absent("scontrol-node"))); return; }
  const flagsText = (n) => ((n.state_flags || []).length ? n.state_flags.join("+") : "");
  const gpuCfg = (n) => SV.sum((n.tres || []).filter((t) => t[0] === "cfg" && t[1] === "gres" && t[2] === "gpu"), (t) => t[3]);
  const gpuAlloc = (n) => SV.sum((n.tres || []).filter((t) => t[0] === "alloc" && t[1] === "gres" && t[2] === "gpu"), (t) => t[3]);
  const gpuTypes = (n) => (n.tres || []).filter((t) => t[0] === "cfg" && t[1] === "gres" && t[2] && t[2].startsWith("gpu:")).map((t) => `${t[2].slice(4)}×${t[3]}`).join(" ");
  const unavailable = (n) => ["DOWN", "UNKNOWN"].includes(n.state) || (n.state_flags || []).some((f) => ["DRAIN", "NOT_RESPONDING"].includes(f));

  // ---- state matrix
  const sm = SV.by(nodes, (n) => `${n.state}|${flagsText(n)}`);
  const smRows = SV.sortBy(Array.from(sm.entries()).map(([k, ns]) => { const [state, flags] = k.split("|"); return { state, flags, nodes: ns.length, cpus: SV.sum(ns, (n) => n.cpu_count), cpus_alloc: SV.sum(ns, (n) => n.cpu_alloc_count), gpus: SV.sum(ns, gpuCfg), unavailable: unavailable(ns[0]) ? "yes" : "no" }; }), (r) => r.nodes, true);
  SV.table("#table-state-matrix", { rows: smRows, compact: true, limit: null, filters: false, csv: "node_state_matrix", columns: [{ key: "state", label: "state", fmt: (v) => `<a href="#state=${encodeURIComponent(v)}">${SV.esc(v)}</a>` }, { key: "flags", label: "flags", fmt: (v) => (v ? SV.esc(v) : '<span class="muted">none</span>') }, { key: "nodes", label: "nodes", num: true, fmt: "num" }, { key: "cpus", label: "CPUs", num: true, fmt: "num" }, { key: "cpus_alloc", label: "CPUs alloc", num: true, fmt: "num" }, { key: "gpus", label: "GPUs", num: true, fmt: "num" }, { key: "unavailable", label: "class unavailable (§6.7)" }], total: true });

  // ---- GPU supply vs demand
  function drawGpu() {
    const t = SV.theme();
    const rows = (cap.gpu_demand || []).slice();
    const typed = rows.filter((r) => r.gpu_type !== "gpu"), generic = rows.find((r) => r.gpu_type === "gpu");
    const order = SV.sortBy(typed, (r) => r.configured || 0, true);
    SV.plot("#chart-gpu", [
      { type: "bar", name: "configured", x: order.map((r) => r.gpu_type), y: order.map((r) => r.configured || 0), marker: { color: t.series[0], line: SV.barLine() } },
      { type: "bar", name: "allocated", x: order.map((r) => r.gpu_type), y: order.map((r) => r.allocated || 0), marker: { color: t.series[1], line: SV.barLine() } },
      { type: "bar", name: "free", x: order.map((r) => r.gpu_type), y: order.map((r) => r.free || 0), marker: { color: t.series[2], line: SV.barLine() } },
      { type: "bar", name: "pending demand (GPUs requested)", x: order.map((r) => r.gpu_type), y: order.map((r) => r.pending_gpus || 0), marker: { color: t.series[3], line: SV.barLine() }, customdata: order.map((r) => r.pending_jobs || 0), hovertemplate: "%{x}: %{y:,} GPUs requested by %{customdata:,} pending jobs<extra></extra>" }],
      { barmode: "group", height: 380, title: `GPU supply vs pending demand by type · nodes ${SV.tsText(capN)}, scontrol-job ${SV.tsText(SV.capOf("scontrol-job"))}`, yaxis: { title: "GPUs" }, xaxis: { tickangle: -30, automargin: true } });
    SV.table("#table-gpu", { rows, compact: true, limit: null, filters: false, csv: "gpu_supply_demand", columns: [{ key: "gpu_type", label: "GPU type", fmt: (v) => (v === "gpu" ? `<strong>gpu</strong> <span class="muted">(generic: satisfiable by any model)</span>` : SV.esc(v)) }, { key: "configured", label: "configured", num: true, fmt: "num", nullText: "no node configures this type" }, { key: "allocated", label: "allocated", num: true, fmt: "num", nullText: "no node allocates this type" }, { key: "free", label: "free", num: true, fmt: "num", nullText: "not configured" }, { key: "pending_gpus", label: "pending demand (GPUs)", num: true, fmt: "num", nullText: "no pending request" }, { key: "pending_jobs", label: "pending jobs", num: true, fmt: "num", nullText: "no pending request" }, { key: "pending_gpus", label: "demand ÷ free", num: true, fmt: (v, r) => (v == null || !r.free ? "—" : (v / r.free).toFixed(1) + "×") }] });
    if (generic) SV.$("#table-gpu").insertAdjacentHTML("beforeend", `<p class="muted small">Demand on the generic type <code>gpu</code>: ${SV.fmt.num(generic.pending_gpus)} GPUs over ${SV.fmt.num(generic.pending_jobs)} pending jobs; it can be satisfied by any model and is not assigned to a row above.</p>`);
  }

  // ---- drained / down / not responding
  const dr = nodes.filter(unavailable).map((n) => ({ node: n.node_name, state: n.state, flags: flagsText(n), reason: n.reason, reason_user: n.reason_user, reason_at: n.reason_at, age_s: n.reason_at != null ? capN - n.reason_at : null, partitions: (n.partitions || []).join(","), gres: n.gres_printed, cpus: n.cpu_count, gpus: gpuCfg(n), reason_printed: n.reason_printed }));
  SV.table("#table-drained", { rows: dr, limit: 200, csv: "nodes_unavailable", hashKey: "tbl.drained", sort: { key: "age_s", desc: true }, columns: [{ key: "node", label: "node", fmt: "node" }, { key: "state", label: "state" }, { key: "flags", label: "flags" }, { key: "reason", label: "reason", table: "scontrol_node", clip: true, fmt: (v, r) => (v == null ? SV.fmt.nul(SV.nullMeans("scontrol_node", "reason")) : `<span title="${SV.esc(r.reason_printed || "")}">${SV.esc(v)}</span>`) }, { key: "reason_user", label: "set by", table: "scontrol_node" }, { key: "reason_at", label: "since", fmt: "ts", table: "scontrol_node" }, { key: "age_s", label: "age at capture", num: true, fmt: "ago", nullText: "no reason time" }, { key: "partitions", label: "partitions", clip: true, fmt: (v) => v.split(",").filter(Boolean).map(SV.link.partition).join(", ") }, { key: "gres", label: "GRES", clip: true }, { key: "cpus", label: "CPUs lost", num: true, fmt: "num" }, { key: "gpus", label: "GPUs lost", num: true, fmt: "num" }], total: true });

  // ---- idle but unused groups
  SV.html("#idle-caption", `Idle nodes (state IDLE, no flags) grouped by partition set, CPU/memory/GPU shape and active features. Beside each group: pending controller records (and their squeue tasks) in those partitions whose configured request fits the shape (§6.6 run per group at build time), and the top reasons they are pending. An idle node with pending jobs that fit usually means a limit, a reservation, PLANNED state (backfill holding it for a scheduled job), or a feature mismatch; the site shows the candidates, not the cause. ${SV.esc(FG.caveat || "")} Pending records checked: ${SV.fmt.num(FG.pending_records)}.`);
  const fg = (FG.groups || []).map((g) => Object.assign({}, g, { parts_text: g.partitions.join(","), gpu_text: g.gpus.map((x) => `${x[0].slice(4)}×${x[1]}`).join(" "), feat_text: g.features.join(","), reasons: g.top_reasons.map((r) => `${r.reason} ${r.tasks}`).join("; "), nodes_text: g.nodes.slice(0, 8).join(",") + (g.nodes.length > 8 ? ` … (${g.nodes.length})` : "") }));
  SV.table("#table-idle-groups", { rows: fg, limit: 100, csv: "idle_groups", empty: "no idle node without flags", columns: [{ key: "node_count", label: "idle nodes", num: true, fmt: "num" }, { key: "nodes_text", label: "nodes", clip: true, fmt: (v, r) => r.nodes.slice(0, 8).map(SV.link.node).join(", ") + (r.nodes.length > 8 ? ` <span class="muted">… ${r.nodes.length}</span>` : "") }, { key: "parts_text", label: "partition set", clip: true, fmt: (v) => v.split(",").map(SV.link.partition).join(", ") }, { key: "cpus", label: "CPUs (CPUEfctv)", num: true, fmt: "num" }, { key: "mem_bytes", label: "memory", num: true, fmt: "bytes" }, { key: "gpu_text", label: "GPUs" }, { key: "feat_text", label: "active features", clip: true }, { key: "fit_jobs", label: "pending records that fit", num: true, fmt: "num" }, { key: "fit_tasks", label: "their squeue tasks", num: true, fmt: "num" }, { key: "features_unevaluated", label: "features not evaluated", num: true, fmt: "num" }, { key: "reasons", label: "top reasons (tasks)", clip: true }] });

  // ---- reservations
  function drawResv() {
    const t = SV.theme();
    if (!SV.has("scontrol-reservation")) { SV.html("#chart-resv", SV.absent("scontrol-reservation")); return; }
    const rs = SV.sortBy(resvs, (r) => r.start_at);
    const capR = SV.capOf("scontrol-reservation");
    const traces = ["ACTIVE", "INACTIVE"].map((st) => { const g = rs.filter((r) => r.state === st); return { type: "bar", orientation: "h", name: st, y: g.map((r) => r.reservation), base: g.map((r) => SV.tsAxis(r.start_at)), x: g.map((r) => ((r.end_at || capR) - r.start_at) * 1000), marker: { color: st === "ACTIVE" ? SV.pal.status.good : SV.pal.gray, line: SV.barLine() }, customdata: g.map((r) => [SV.tsText(r.start_at), SV.tsText(r.end_at), r.node_count, (r.flags || []).join(",")]), hovertemplate: "%{y}<br>%{customdata[0]} → %{customdata[1]}<br>%{customdata[2]} nodes · %{customdata[3]}<extra>" + st + "</extra>" }; });
    const el = SV.plot("#chart-resv", traces, { height: Math.max(300, 24 * rs.length + 100), title: `Reservations (${rs.length}), capture time as the dotted line · scontrol-reservation ${SV.tsText(capR)} (${SV.tzLabel()})`, margin: { l: 10 }, yaxis: { type: "category", autorange: "reversed", automargin: true }, xaxis: { type: "date", range: [SV.tsAxis(capR - 14 * 86400), SV.tsAxis(capR + 30 * 86400)] }, shapes: [{ type: "line", x0: SV.tsAxis(capR), x1: SV.tsAxis(capR), yref: "paper", y0: 0, y1: 1, line: { color: t.ink, width: 1, dash: "dot" } }], legend: { y: -0.1 } });
    el.removeAllListeners && el.removeAllListeners("plotly_click");
    el.on("plotly_click", (ev) => { const p = ev.points && ev.points[0]; if (p) SV.hash.update({ r: p.y }); });
    const rows = rs.map((r) => Object.assign({}, r, { flags_text: (r.flags || []).join(","), users: ((r.access || {}).user || []).join(","), accounts: ((r.access || {}).account || []).join(","), maint: (r.flags || []).some((f) => f === "MAINT" || f === "ALL_NODES"), nodes_text: r.nodes_printed, parts: Object.keys(r.partitions_touched || {}).join(",") }));
    SV.table("#table-resv", { rows, limit: 100, csv: "reservations", rowClass: (r) => (r.maint ? "flag" : ""), columns: [{ key: "reservation", label: "reservation", fmt: (v, r) => `<a id="resv-${SV.esc(v)}" href="#r=${encodeURIComponent(v)}">${SV.esc(v)}</a>${r.maint ? ' <span class="badge hl">MAINT/ALL_NODES</span>' : ""}` }, { key: "state", label: "state", table: "scontrol_reservation" }, { key: "start_at", label: "start", fmt: "ts" }, { key: "end_at", label: "end", fmt: "ts" }, { key: "duration_s", label: "duration", num: true, fmt: "seconds", table: "scontrol_reservation" }, { key: "flags_text", label: "flags", clip: true }, { key: "node_count", label: "nodes", num: true, fmt: "num" }, { key: "core_count", label: "cores", num: true, fmt: "num" }, { key: "partition", label: "partition", fmt: (v) => (v == null ? SV.fmt.nul("not set") : SV.link.partition(v)) }, { key: "parts", label: "partitions of its nodes", clip: true }, { key: "users", label: "users", clip: true }, { key: "accounts", label: "accounts", clip: true }, { key: "nodes_text", label: "node list", clip: true }] });
  }

  // ---- node table
  const nrows = nodes.map((n) => Object.assign({}, n, { flags: flagsText(n), parts: (n.partitions || []).join(","), gpu_cfg: gpuCfg(n), gpu_alloc: gpuAlloc(n), gpu_types: gpuTypes(n), feats: (n.features_active || []).join(","), jobs_n: (n.jobs || []).length, mem_free_calc: (n.real_memory_bytes || 0) - (n.alloc_memory_bytes || 0) }));
  const T = "scontrol_node";
  const h0 = SV.hash.get();
  const nodeTable = SV.table("#table-nodes", { rows: nrows, limit: 200, csv: "nodes", hashKey: "tbl.nodes", sort: { key: "node_name", desc: false }, onRow: (r) => SV.hash.update({ n: r.node_name }), columns: [
    { key: "node_name", label: "node", fmt: (v) => `<a href="#n=${encodeURIComponent(v)}">${SV.esc(v)}</a>` }, { key: "state", label: "state", table: T }, { key: "flags", label: "flags" }, { key: "parts", label: "partitions", clip: true }, { key: "cpu_count", label: "CPUs", num: true, table: T }, { key: "cpu_alloc_count", label: "CPUs alloc", num: true, table: T }, { key: "cpu_effective_count", label: "CPUEfctv", num: true, table: T },
    { key: "real_memory_bytes", label: "memory", num: true, table: T }, { key: "alloc_memory_bytes", label: "mem alloc", num: true, table: T }, { key: "mem_free_calc", label: "mem unallocated (site)", num: true, fmt: "bytes" }, { key: "free_memory_bytes", label: "FreeMem (OS)", num: true, table: T },
    { key: "gpu_cfg", label: "GPUs cfg", num: true, fmt: "num" }, { key: "gpu_alloc", label: "GPUs alloc", num: true, fmt: "num" }, { key: "gpu_types", label: "GPU types" }, { key: "feats", label: "active features", clip: true }, { key: "reservation", label: "reservation", table: T, fmt: (v) => (v == null ? SV.fmt.nul(SV.nullMeans(T, "reservation")) : SV.link.reservation(v)) }, { key: "cpu_load", label: "CPULoad", num: true, table: T }, { key: "reason", label: "reason", table: T, clip: true }, { key: "jobs_n", label: "jobs", num: true, fmt: "num" }] });
  if (h0.state) nodeTable.setFilter("state", [h0.state]);

  function panel() {
    const h = SV.hash.get(); const el = SV.$("#node-detail");
    if (h.r && SV.$(`#resv-${h.r}`)) { SV.$(`#resv-${h.r}`).closest("tr").classList.add("selected"); }
    if (!h.n) { el.hidden = true; el.innerHTML = ""; if (nodeTable.state.filters.node_name) nodeTable.setFilter("node_name", null); return; }
    const n = nodes.find((x) => x.node_name === h.n);
    el.hidden = false;
    const back = `<a class="chip" href="#" id="node-detail-close">× close, show all nodes</a>`;
    if (!n) { el.innerHTML = `<h2>Node ${SV.esc(h.n)} ${back}</h2>${SV.note("This node is not in scontrol show node for this snapshot.")}`; SV.$("#node-detail-close").onclick = (e) => { e.preventDefault(); SV.hash.update({ n: "" }); panel(); }; return; }
    const fl = flagsText(n);
    const unav = unavailable(n);
    const resv = n.reservation ? resvs.find((r) => r.reservation === n.reservation) : null;
    const resvTouch = resvs.filter((r) => (r.nodes || []).includes(n.node_name));
    const jobsHere = n.jobs || [];
    el.innerHTML = `<h2 style="font-size:1.3rem">Node ${SV.esc(n.node_name)} <span class="state-pill" style="border-color:${SV.stateColor(n.state)}">${SV.esc(n.state)}${fl ? "+" + fl : ""}</span> ${back}</h2>
      <p class="muted small">scontrol show node · file ${(m.sources["scontrol-node"] || {}).file_id} · ${SV.fmt.ts(capN)}${unav ? " · <strong>counted as unavailable</strong> (§6.7)" : ""}. Jobs from squeue ${SV.fmt.ts(SV.capOf("squeue"))}; per-node CPUs and memory from the controller's job_resources.</p>
      <div class="tiles">
        <div class="tile"><div class="label">CPUs allocated / total</div><div class="value">${SV.fmt.num(n.cpu_alloc_count)} / ${SV.fmt.num(n.cpu_count)}</div><div class="sub">CPUEfctv ${SV.fmt.num(n.cpu_effective_count)} · CPULoad ${SV.fmt.cell(n.cpu_load, "cpu_load", T)}</div></div>
        <div class="tile"><div class="label">Memory allocated / real</div><div class="value">${SV.fmt.bytes(n.alloc_memory_bytes)} / ${SV.fmt.bytes(n.real_memory_bytes)}</div><div class="sub">FreeMem (OS) ${SV.fmt.cell(n.free_memory_bytes, "free_memory_bytes", T)}</div></div>
        <div class="tile"><div class="label">GPUs allocated / configured</div><div class="value">${SV.fmt.num(gpuAlloc(n))} / ${SV.fmt.num(gpuCfg(n))}</div><div class="sub">${SV.esc(gpuTypes(n) || "no GPUs")}</div></div>
        <div class="tile"><div class="label">Jobs on this node</div><div class="value">${jobsHere.length}</div><div class="sub">${SV.uniq(jobsHere.map((j) => j[1])).length} users</div></div>
      </div>
      <div class="kv2"><div>` + SV.kv([
        ["partitions", (n.partitions || []).map(SV.link.partition).join(", ") || "—"],
        ["reason", n.reason ? `${SV.esc(n.reason)} <span class="muted">set by ${SV.esc(n.reason_user || "?")} at ${SV.fmt.ts(n.reason_at)}${n.reason_at != null ? ` (${SV.fmt.ago(capN - n.reason_at)} before capture)` : ""}</span>` : SV.fmt.nul(SV.nullMeans(T, "reason"))],
        ["reservation", resv ? `${SV.link.reservation(resv.reservation)} <span class="muted">${resv.state}, ${SV.fmt.ts(resv.start_at)} → ${SV.fmt.ts(resv.end_at)}</span>` : n.reservation ? SV.esc(n.reservation) : SV.fmt.nul(SV.nullMeans(T, "reservation"))],
        resvTouch.length ? ["other reservations listing this node", resvTouch.filter((r) => !resv || r.reservation !== resv.reservation).map((r) => `${SV.link.reservation(r.reservation)} (${r.state})`).join(", ") || "—"] : null,
        ["features active / available", `${(n.features_active || []).join(",") || "—"} / ${(n.features_available || []).join(",") || "—"}`],
        ["CfgTRES", (n.tres || []).filter((t) => t[0] === "cfg").map((t) => `${t[1]}${t[2] ? "/" + t[2] : ""}=${t[1] === "mem" ? SV.fmt.bytes(t[3]) : t[3]}`).join(", ")],
        ["AllocTRES", (n.tres || []).filter((t) => t[0] === "alloc").map((t) => `${t[1]}${t[2] ? "/" + t[2] : ""}=${t[1] === "mem" ? SV.fmt.bytes(t[3]) : t[3]}`).join(", ") || "—"],
        ["Gres cfg / used", `${SV.esc(n.gres_printed || "—")} / ${SV.esc(n.gres_used_printed || "—")}`]]) + `</div><div>` + SV.kv([
        ["boot / slurmd start", `${SV.fmt.ts(n.boot_at)} / ${SV.fmt.ts(n.slurmd_start_at)}`], ["last busy", SV.fmt.ts(n.last_busy_at)],
        ["weight / OS / arch", `${SV.fmt.cell(n.weight, "weight", T)} / ${SV.esc(n.os || "—")} / ${SV.esc(n.arch || "—")}`],
        ["sockets × cores × threads", `${SV.fmt.num(n.socket_count)} × ${SV.fmt.num(n.cores_per_socket)} × ${SV.fmt.num(n.threads_per_core)}`],
        ["state as printed", SV.fmt.code(n.state_printed)], ["comment / extra", `${SV.fmt.cell(n.comment, "comment", T)} / ${SV.fmt.cell(n.extra, "extra", T)}`]]) + `</div></div>
      <h3>Jobs on this node (${jobsHere.length})</h3><div id="panel-jobs"></div>`;
    SV.$("#node-detail-close").onclick = (e) => { e.preventDefault(); SV.hash.update({ n: "" }); panel(); };
    SV.table("#panel-jobs", { rows: jobsHere.map((j) => ({ job_ref: j[0], user: j[1], account: j[2], state: j[3], cpus: j[4], mem: j[5] })), compact: true, limit: null, filters: false, csv: `jobs_${n.node_name}`, empty: "no job lists this node", columns: [{ key: "job_ref", label: "job", fmt: "job" }, { key: "user", label: "user", fmt: "user" }, { key: "account", label: "account", fmt: "account" }, { key: "state", label: "state", fmt: (v) => `<span class="state-pill" style="border-color:${SV.stateColor(v)}">${SV.esc(v)}</span>` }, { key: "cpus", label: "CPUs here", num: true, fmt: "num", nullText: "no allocation row (array or completed)" }, { key: "mem", label: "memory here", num: true, fmt: "bytes", nullText: "no allocation row" }] });
    nodeTable.setFilter("node_name", [n.node_name]);
    SV.applyTz(el);
    window.scrollTo({ top: 0 });
  }
  function draw() { drawGpu(); drawResv(); panel(); SV.applyTz(); }
  draw();
  window.addEventListener("hashchange", panel);
  SV.onTz(draw); SV.redrawOnTheme(draw);
});
