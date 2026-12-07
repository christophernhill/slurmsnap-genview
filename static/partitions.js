/* Partitions: tier diagram, partition table, detail panel (node states, eligible queue with factor stacks,
   pending by reason, running/pending by user, node overlap, reservations touching, partition QOS limits). */
document.addEventListener("DOMContentLoaded", () => {
  const D = SLURMSNAP, m = SV.m, parts = D.partitions || [], nodes = D.nodes || [], PQ = D.derived_partition_queue || {};
  const sprio = D.sprio || [], resvs = D.reservations || [], qosList = D.qos || [];
  if (!SV.has("scontrol-partition")) { SV.$$(".card").forEach((c) => (c.innerHTML = SV.absent("scontrol-partition"))); return; }
  const nodeByName = SV.index(nodes, "node_name"), qosByName = SV.index(qosList, "qos"), partByName = SV.index(parts, "partition");
  const sprioByPart = SV.by(sprio, (s) => s.partition);
  const pin = new Map(((D.config || {}).pinned || []).map((p) => [p.key, p]));
  const isPreempt = (p) => (p.preempt_mode || []).some((x) => /REQUEUE|CANCEL|SUSPEND/.test(x));
  const gpuTotal = (p) => (p.gpus ? SV.sum(Object.values(p.gpus), (g) => g.cfg) : 0);
  const gpuText = (p) => (p.gpus ? Object.entries(p.gpus).map(([k, g]) => `${k.replace("gpu:", "")} ${g.cfg}`).join(", ") : "");
  const partMem = (p) => SV.tresGet(p.tres, "tres", "mem");

  // ---- tiers
  const tiers = SV.sortBy(SV.uniq(parts.map((p) => p.priority_tier)), (x) => x, true);
  SV.html("#tier-text", `PreemptType=<code>${SV.esc((m.sources["scontrol-config"] && m.sources["scontrol-config"].present && D.config) ? "" : "")}${SV.esc(((D.config || {}).pinned || []).length ? "" : "")}</code>`);
  SV.html("#tier-text", `${tiers.length} tiers (PriorityTier). With <code>PreemptType=preempt/partition_prio</code> a job in a higher-tier partition may preempt jobs in lower-tier partitions whose PreemptMode allows it (<code>PreemptMode=REQUEUE</code> here; <code>PreemptParameters=preempt_youngest_first</code>). Dashed chips are partitions whose mode contains REQUEUE/CANCEL/SUSPEND (preemptable). Chip text is node count. Click a chip for the detail below.`);
  SV.html("#tiers", `<div class="tiers">` + tiers.map((t) => { const ps = SV.sortBy(parts.filter((p) => p.priority_tier === t), (p) => -(p.node_count || 0)); return `<div class="tier"><h3>tier ${t} <span class="muted small">· ${ps.length} partitions · ${SV.fmt.num(SV.sum(ps, (p) => p.node_count))} node slots</span></h3><div class="chips">${ps.map((p) => `<a class="chip${isPreempt(p) ? " preempt" : ""}" href="#p=${encodeURIComponent(p.partition)}" title="${SV.esc(p.partition)}: ${p.node_count} nodes, job factor ${p.priority_job_factor}, preempt ${(p.preempt_mode || []).join("+")}" style="font-size:${Math.min(1.05, 0.72 + Math.log10((p.node_count || 1) + 1) * 0.12)}rem">${SV.esc(p.partition)} <span class="muted">${p.node_count}</span></a>`).join("")}</div></div>`; }).join("") + `</div>`);

  // ---- table
  const rows = parts.map((p) => Object.assign({}, p, { d: p.derived || {}, gpu_total: gpuTotal(p), gpu_text: gpuText(p), mem_total: partMem(p), preempt_text: (p.preempt_mode || []).join("+"), allow_qos: p.is_allow_qos_all ? "ALL" : ((p.access || {}).allow_qos || []).join(","), allow_acc: p.is_allow_account_all ? "ALL" : ((p.access || {}).allow_account || []).join(","), deny_acc: ((p.access || {}).deny_account || []).join(","), free_gpus: p.gpus ? SV.sum(Object.values(p.gpus), (g) => (g.cfg_usable || 0) - (g.alloc_usable || 0)) : null }));
  const T = "scontrol_partition";
  SV.table("#table-partitions", { rows, limit: 200, csv: "partitions", hashKey: "tbl.partitions", sort: { key: "pending_jobs", desc: true }, onRow: (r) => SV.hash.set({ p: r.partition }), columns: [
    { key: "partition", label: "name", fmt: (v) => `<a href="#p=${encodeURIComponent(v)}">${SV.esc(v)}</a>` }, { key: "state", label: "state", table: T }, { key: "is_default", label: "default", fmt: "bool" }, { key: "is_hidden", label: "hidden", fmt: "bool" },
    { key: "priority_tier", label: "tier", num: true, table: T }, { key: "priority_job_factor", label: "job factor", num: true, table: T }, { key: "node_count", label: "nodes", num: true, table: T }, { key: "cpu_count", label: "CPUs", num: true, table: T },
    { key: "gpu_total", label: "GPUs", num: true, fmt: (v, r) => (v ? `<span title="${SV.esc(r.gpu_text)}">${SV.fmt.num(v)}</span>` : "0") }, { key: "mem_total", label: "memory", num: true, fmt: "bytes", nullText: "no mem item in TRES" },
    { key: "max_time_s", label: "max time", num: true, fmt: "seconds", table: T }, { key: "default_time_s", label: "default time", num: true, fmt: "seconds", table: T }, { key: "max_nodes", label: "max nodes", num: true, table: T },
    { key: "preempt_text", label: "preempt mode" }, { key: "oversubscribe", label: "oversubscribe", table: T }, { key: "qos", label: "partition QOS", fmt: (v) => (v == null ? SV.fmt.nul("not set (no partition QOS)") : SV.link.qos(v)) }, { key: "allow_qos", label: "allowed QOS", clip: true },
    { key: "allow_acc", label: "allowed accounts", clip: true }, { key: "deny_acc", label: "denied accounts", clip: true }, { key: "pending_jobs", label: "pending", num: true, fmt: (v) => SV.fmt.num(v || 0) }, { key: "running_jobs", label: "running", num: true, fmt: (v) => SV.fmt.num(v || 0) },
    { key: "d", label: "free CPUs", num: true, get: (r) => r.d.free_cpus, fmt: "num", title: "§6.9 on usable nodes" }, { key: "d", label: "idle nodes", num: true, get: (r) => r.d.idle_clean, fmt: "num" }, { key: "d", label: "nodes unavailable", num: true, get: (r) => r.d.nodes_unavailable, fmt: "num" }, { key: "free_gpus", label: "free GPUs", num: true, fmt: "num", nullText: "no GPUs configured" }] });

  // ---- detail
  function detail() {
    const name = SV.hash.get().p; const p = partByName.get(name);
    if (!p) { SV.html("#detail-title", "Partition detail"); SV.html("#detail", `<p class="muted small">Select a partition in the table or open <code>partitions.html#p=&lt;name&gt;</code>.</p>`); return; }
    SV.$$("#table-partitions tbody tr").forEach((tr) => tr.classList.toggle("selected", tr.textContent.startsWith(name)));
    const t = SV.theme();
    SV.html("#detail-title", `Partition ${SV.esc(name)} <span class="muted small">tier ${p.priority_tier} · job factor ${p.priority_job_factor} · ${p.node_count} nodes · ${(p.preempt_mode || []).join("+")} · QOS ${p.qos || "—"}</span>`);
    const pn = (p.nodes || []).map((n) => nodeByName.get(n)).filter(Boolean);
    let h = `<div class="cards">`;
    h += `<div class="card"><h3>Node state × flags (${pn.length} nodes, scontrol-node ${SV.fmt.ts(SV.capOf("scontrol-node"))})</h3><div id="d-states"></div></div>`;
    h += `<div class="card"><h3>Pending by reason (per listed partition)</h3><div id="d-reason"></div></div>`;
    h += `</div><div class="card"><h3>Eligible queue ranked by priority (sprio ${SV.fmt.ts(SV.capOf("sprio"))}; first 50 of ${(sprioByPart.get(name) || []).length}) · <a href="priority.html#partition=${encodeURIComponent(name)}">Priority Explorer</a></h3><div class="chart tall" id="d-stack"></div><div id="d-queue"></div></div>`;
    h += `<div class="cards"><div class="card"><h3>Running jobs by user (top 15)</h3><div id="d-run"></div></div><div class="card"><h3>Pending by user (top 15)</h3><div id="d-pend"></div></div></div>`;
    h += `<div class="cards"><div class="card"><h3>Node overlap with other partitions</h3><div id="d-overlap"></div></div><div class="card"><h3>Reservations touching its nodes</h3><div id="d-resv"></div></div></div>`;
    h += `<div class="card"><h3>Partition QOS limits</h3><div id="d-qos"></div></div>`;
    SV.html("#detail", h);
    // node states
    const st = SV.count(pn, (n) => `${n.state}${(n.state_flags || []).length ? "+" + n.state_flags.join("+") : ""}`);
    const stRows = SV.sortBy(Array.from(st.keys()), (k) => st.get(k), true).map((k) => ({ state: k, nodes: st.get(k), cpus: SV.sum(pn.filter((n) => `${n.state}${(n.state_flags || []).length ? "+" + n.state_flags.join("+") : ""}` === k), (n) => n.cpu_count), free_cpus: SV.sum(pn.filter((n) => `${n.state}${(n.state_flags || []).length ? "+" + n.state_flags.join("+") : ""}` === k), (n) => (n.cpu_count || 0) - (n.cpu_alloc_count || 0)) }));
    SV.table("#d-states", { rows: stRows, compact: true, limit: null, filters: false, csv: `nodes_${name}`, columns: [{ key: "state", label: "state+flags" }, { key: "nodes", label: "nodes", num: true, fmt: "num" }, { key: "cpus", label: "CPUs", num: true, fmt: "num" }, { key: "free_cpus", label: "CPUs free", num: true, fmt: "num" }], total: true });
    // reasons
    const q = PQ[name] || { by_reason: {}, running_by_user: {}, pending_by_user: {}, running_cpus_by_user: {} };
    const rr = SV.sortBy(Object.entries(q.by_reason), (e) => e[1], true).map(([k, v]) => ({ reason: k, jobs: v }));
    SV.table("#d-reason", { rows: rr, compact: true, limit: null, filters: false, csv: `pending_reason_${name}`, empty: "no pending jobs list this partition", columns: [{ key: "reason", label: "reason", fmt: (v) => `<i class="swatch" style="background:${SV.reasonColor(v)}"></i>${SV.esc(v)} <a class="small" href="queue.html#state=PENDING&partition=${encodeURIComponent(name)}&reason=${encodeURIComponent(v)}">queue</a>` }, { key: "jobs", label: "pending", num: true, fmt: "num" }], total: true });
    // eligible queue
    const sp = SV.sortBy(sprioByPart.get(name) || [], (s) => s.rank_in_partition).slice(0, 50);
    if (!SV.has("sprio")) SV.html("#d-stack", SV.absent("sprio"));
    else if (!sp.length) SV.emptyChart("#d-stack", "no eligible pending jobs in sprio for this partition");
    else {
      const labels = sp.map((s) => s.job_ref || String(s.job_id));
      const traces = SV.factorOrder.filter((f) => sp.some((s) => s[f + "_weighted"])).map((f) => ({ type: "bar", orientation: "h", name: f, y: labels, x: sp.map((s) => s[f + "_weighted"] || 0), marker: { color: SV.factorColor(f), line: SV.barLine() }, hovertemplate: `%{y}<br>${f}: %{x:,}<extra></extra>` }));
      if (sp.some((s) => s.nice)) traces.push({ type: "bar", orientation: "h", name: "nice (negative)", y: labels, x: sp.map((s) => -(s.nice || 0)), marker: { color: t.nice, line: SV.barLine() } });
      SV.plot("#d-stack", traces, { barmode: "relative", height: Math.max(300, 20 * sp.length + 120), title: `Eligible jobs in ${name} by priority, sprio ${SV.tsText(SV.capOf("sprio"))}`, margin: { l: 10 }, yaxis: { type: "category", autorange: "reversed", automargin: true }, xaxis: { title: "weighted priority units" }, legend: { y: -0.06 } });
    }
    SV.table("#d-queue", { rows: sp, compact: true, limit: 50, csv: `eligible_${name}`, columns: [{ key: "rank_in_partition", label: "rank", num: true }, { key: "job_ref", label: "job", fmt: "job" }, { key: "user_name", label: "user", fmt: "user" }, { key: "account", label: "account", fmt: "account" }, { key: "qos", label: "QOS", fmt: "qos" }, { key: "q_reason", label: "reason", fmt: (v) => SV.esc(v == null ? "None" : v) }, { key: "priority", label: "priority", num: true, fmt: "num" }].concat(SV.factorOrder.filter((f) => sp.some((s) => s[f + "_weighted"])).map((f) => ({ key: f + "_weighted", label: f, num: true, fmt: "num" }))).concat([{ key: "nice", label: "nice", num: true }, { key: "q_eligible_wait_s", label: "waiting since eligible", num: true, fmt: "seconds", title: SV.WAIT_NOTE }, { key: "q_pending_s", label: "since submit", num: true, fmt: "seconds" }, { key: "sc_start_at", label: "est. start", fmt: (v) => (v == null ? SV.fmt.nul("no estimate") : SV.fmt.ts(v)) }]) });
    // users
    const ru = SV.sortBy(Object.entries(q.running_by_user), (e) => e[1], true).slice(0, 15).map(([u, v]) => ({ user: u, jobs: v, cpus: q.running_cpus_by_user[u] }));
    SV.table("#d-run", { rows: ru, compact: true, limit: null, filters: false, csv: `running_users_${name}`, empty: "no running jobs", columns: [{ key: "user", label: "user", fmt: "user" }, { key: "jobs", label: "running jobs", num: true, fmt: "num" }, { key: "cpus", label: "CPUs", num: true, fmt: "num" }] });
    const pu = SV.sortBy(Object.entries(q.pending_by_user), (e) => e[1], true).slice(0, 15).map(([u, v]) => ({ user: u, jobs: v }));
    SV.table("#d-pend", { rows: pu, compact: true, limit: null, filters: false, csv: `pending_users_${name}`, empty: "no pending jobs", columns: [{ key: "user", label: "user", fmt: "user" }, { key: "jobs", label: "pending jobs", num: true, fmt: "num" }] });
    // overlap
    const ov = new Map(); for (const n of pn) for (const op of n.partitions || []) if (op !== name) ov.set(op, (ov.get(op) || 0) + 1);
    const ovRows = SV.sortBy(Array.from(ov.keys()), (k) => ov.get(k), true).map((k) => ({ partition: k, shared: ov.get(k), of: (partByName.get(k) || {}).node_count, share: ov.get(k) / (pn.length || 1) }));
    SV.table("#d-overlap", { rows: ovRows, compact: true, limit: 30, csv: `overlap_${name}`, empty: "no node is shared with another partition", columns: [{ key: "partition", label: "other partition", fmt: (v) => `<a href="#p=${encodeURIComponent(v)}">${SV.esc(v)}</a>` }, { key: "shared", label: "shared nodes", num: true, fmt: "num" }, { key: "share", label: `share of ${SV.esc(name)}'s nodes`, num: true, fmt: "pct" }, { key: "of", label: "other's node count", num: true, fmt: "num" }] });
    // reservations
    const nset = new Set(p.nodes || []);
    const rv = resvs.filter((r) => (r.nodes || []).some((n) => nset.has(n))).map((r) => ({ reservation: r.reservation, state: r.state, start_at: r.start_at, end_at: r.end_at, nodes_here: (r.nodes || []).filter((n) => nset.has(n)).length, node_count: r.node_count, flags: (r.flags || []).join(","), users: ((r.access || {}).user || []).join(","), accounts: ((r.access || {}).account || []).join(",") }));
    SV.table("#d-resv", { rows: rv, compact: true, limit: null, filters: false, csv: `reservations_${name}`, empty: SV.has("scontrol-reservation") ? "no reservation touches these nodes" : "scontrol-reservation absent", columns: [{ key: "reservation", label: "reservation", fmt: "reservation" }, { key: "state", label: "state" }, { key: "start_at", label: "start", fmt: "ts" }, { key: "end_at", label: "end", fmt: "ts" }, { key: "nodes_here", label: "nodes in partition", num: true, fmt: "num" }, { key: "node_count", label: "nodes total", num: true, fmt: "num" }, { key: "flags", label: "flags", clip: true }, { key: "users", label: "users", clip: true }, { key: "accounts", label: "accounts", clip: true }] });
    // QOS limits
    const qq = p.qos ? qosByName.get(p.qos) : null;
    if (!p.qos) SV.html("#d-qos", `<p class="muted small">No partition QOS (QoS printed N/A → NULL).</p>`);
    else if (!qq) SV.html("#d-qos", SV.note(`QOS ${SV.esc(p.qos)} not in sacctmgr show qos${SV.has("sacctmgr-qos") ? "" : " (absent)"}`));
    else {
      SV.html("#d-qos", `<p class="small">${SV.link.qos(qq.qos)}: flags ${(qq.flags || []).map((f) => `<span class="badge">${SV.esc(f)}</span>`).join(" ") || "none"} · priority ${SV.fmt.cell(qq.priority, "priority", "sacctmgr_qos")} · max_wall ${SV.fmt.cell(qq.max_wall_s, "max_wall_s", "sacctmgr_qos")} · max_jobs_per_user ${SV.fmt.cell(qq.max_jobs_per_user, "max_jobs_per_user", "sacctmgr_qos")} · max_submit_jobs_per_user ${SV.fmt.cell(qq.max_submit_jobs_per_user, "max_submit_jobs_per_user", "sacctmgr_qos")} · grp_jobs ${SV.fmt.cell(qq.grp_jobs, "grp_jobs", "sacctmgr_qos")}</p><div id="d-qos-t"></div>`);
      SV.table("#d-qos-t", { rows: qq.tres_limits || [], compact: true, limit: null, filters: false, csv: `qos_limits_${name}`, empty: "no TRES limits", columns: [{ key: "limit", label: "limit" }, { key: "tres_type", label: "tres_type" }, { key: "tres_name", label: "tres_name", nullText: "not set (type has no name)" }, { key: "value", label: "value", num: true, fmt: (v, r) => (r.tres_type === "mem" ? SV.fmt.bytes(v) : SV.fmt.num(v)) }, { key: "unit", label: "unit" }] });
    }
    SV.applyTz(SV.$("#detail"));
    if (location.hash) SV.$("#card-detail").scrollIntoView({ block: "start" });
  }
  detail();
  window.addEventListener("hashchange", detail);
  SV.onTz(detail);
  SV.redrawOnTheme(detail);
});
