/* Overview page: provenance strip (static), headline tiles, queue by state, pending by reason,
   capacity segmented bars (§6.7), priority weights (§6.2), top partitions by pending jobs. */
document.addEventListener("DOMContentLoaded", () => {
  const D = SLURMSNAP, m = SV.m, Q = D.derived_queue_summary || {}, cap = D.derived_capacity || {};
  const cfg = D.config || {}, weights = cfg.weights || {};
  const parts = D.partitions || [];

  // ---- tiles
  const classes = cap.classes || [];
  const usable = classes.find((c) => c.class === "usable") || {}, unavail = classes.find((c) => c.class === "unavailable") || {};
  const gpuUsable = (cap.gpu_classes || []).filter((g) => g.class === "usable" && g.tres_name === "gpu");
  const gpuCfg = SV.sum(gpuUsable, (g) => g.cfg), gpuAlloc = SV.sum(gpuUsable, (g) => g.alloc);
  const tiles = [];
  if (SV.has("squeue")) {
    tiles.push(["Jobs pending / running", `${SV.fmt.num(Q.pending)} / ${SV.fmt.num(Q.running)}`, `${SV.fmt.num(Q.jobs)} squeue rows incl. ${SV.fmt.num(Q.multi_partition_jobs)} multi-partition`]);
    tiles.push(["Users with pending jobs", SV.fmt.num(Q.users_pending), `${SV.fmt.num(Q.users_running)} with running jobs`]);
    tiles.push(["Longest wait since eligible", Q.oldest_eligible_wait_s == null ? "—" : SV.fmt.ago(Q.oldest_eligible_wait_s), `${Q.oldest_eligible_job ? `job ${SV.link.job(Q.oldest_eligible_job)} · ` : ""}capture − eligible_at (site); oldest since submit ${Q.oldest_pending_s == null ? "—" : SV.fmt.ago(Q.oldest_pending_s)}${Q.pending_without_eligible ? ` · ${SV.fmt.num(Q.pending_without_eligible)} pending jobs have no eligible_at` : ""}`]);
  } else tiles.push(["Jobs", "—", "squeue absent"]);
  if (SV.has("scontrol-node")) {
    tiles.push(["CPUs allocated / usable", `${SV.fmt.num(usable.cpus_allocated || 0)} / ${SV.fmt.num(usable.cpus || 0)}`, `${SV.fmt.num(unavail.cpus || 0)} CPUs on unavailable nodes`]);
    tiles.push(["GPUs allocated / usable", `${SV.fmt.num(gpuAlloc)} / ${SV.fmt.num(gpuCfg)}`, `gres/gpu on usable nodes`]);
    tiles.push(["Nodes unavailable", SV.fmt.num(unavail.nodes || 0), `of ${SV.fmt.num((usable.nodes || 0) + (unavail.nodes || 0))} · DOWN, UNKNOWN, DRAIN or NOT_RESPONDING`]);
  } else tiles.push(["Nodes", "—", "scontrol-node absent"]);
  SV.html("#tiles", tiles.map(([l, v, s]) => `<div class="tile"><div class="label">${l}</div><div class="value">${v}</div><div class="sub">${s || ""}</div></div>`).join(""));

  function draw() {
    const t = SV.theme();
    // ---- queue by state
    if (SV.has("squeue")) {
      const byState = new Map((Q.by_state || []).map((r) => [r.state, r]));
      const order = SV.stateOrder.filter((s) => s !== "other");
      const items = order.map((s) => ({ label: s, value: (byState.get(s) || {}).jobs || 0, color: SV.stateColor(s) }));
      const otherRows = (Q.by_state || []).filter((r) => !order.includes(r.state));
      if (otherRows.length) items.push({ label: "other", value: SV.sum(otherRows, (r) => r.jobs), color: SV.pal.gray, hover: otherRows.map((r) => `${r.state} ${r.jobs}`).join(", ") });
      SV.hbar("#chart-state", items.filter((i) => i.value > 0), { title: `Jobs by state, squeue ${SV.tsText(SV.capOf("squeue"))}`, xTitle: "jobs" });
      SV.table("#table-state", { rows: Q.by_state || [], compact: true, limit: null, filters: false, csv: "queue_by_state", columns: [
        { key: "state", label: "state", fmt: (v) => `<i class="swatch" style="background:${SV.stateColor(v)}"></i>${SV.esc(v)}` },
        { key: "jobs", label: "jobs", num: true, fmt: "num" }, { key: "cpus", label: "CPUs", num: true, fmt: "num", title: "sum of NumCPUs" }] });
    } else { SV.html("#card-state", `<h2>Queue by state</h2>${SV.absent("squeue")}`); }
    // ---- pending by reason
    if (SV.has("squeue")) {
      const rows = Q.by_reason || [];
      const top = rows.slice(0, 8), rest = rows.slice(8);
      const items = top.map((r) => ({ label: r.reason, value: r.jobs, color: SV.reasonColor(r.reason) }));
      if (rest.length) items.push({ label: "Other", value: SV.sum(rest, (r) => r.jobs), color: SV.pal.gray, hover: rest.map((r) => `${r.reason} ${r.jobs}`).join(", ") });
      SV.hbar("#chart-reason", items, { title: `Pending jobs by reason (${SV.fmt.num(Q.pending)} pending), squeue ${SV.tsText(SV.capOf("squeue"))}`, xTitle: "pending jobs" });
      SV.table("#table-reason", { rows, compact: true, limit: null, filters: false, csv: "pending_by_reason", columns: [
        { key: "reason", label: "reason", fmt: (v) => `<i class="swatch" style="background:${SV.reasonColor(v)}"></i>${v === "None" ? '<span title="NULL reason, printed None: not yet evaluated or reason cleared">None</span>' : SV.esc(v)} <a class="small" href="queue.html#state=PENDING&reason=${encodeURIComponent(v)}">queue</a>`},
        { key: "jobs", label: "jobs", num: true, fmt: "num" },
        { key: "jobs", label: "share", num: true, fmt: (v) => SV.fmt.pct(v / (Q.pending || 1)) }] });
    } else SV.html("#card-reason", `<h2>Pending by reason</h2>${SV.absent("squeue")}`);
    // ---- capacity
    if (SV.has("scontrol-node") && classes.length) {
      const cpuParts = [
        { label: "allocated", value: usable.cpus_allocated || 0, cls: "serious" },
        { label: "available", value: (usable.cpus || 0) - (usable.cpus_allocated || 0) - (usable.cpus_free_planned_or_reserved || 0), cls: "good" },
        { label: "available, PLANNED/RESERVED", value: usable.cpus_free_planned_or_reserved || 0, cls: "warning", hatch: true },
        { label: "unavailable", value: unavail.cpus || 0, cls: "critical" }];
      const memParts = [
        { label: "allocated", value: usable.mem_allocated_bytes || 0, cls: "serious" },
        { label: "available", value: (usable.mem_bytes || 0) - (usable.mem_allocated_bytes || 0) - (usable.mem_free_planned_or_reserved || 0), cls: "good" },
        { label: "available, PLANNED/RESERVED", value: usable.mem_free_planned_or_reserved || 0, cls: "warning", hatch: true },
        { label: "unavailable", value: unavail.mem_bytes || 0, cls: "critical" }];
      const gU = (cap.gpu_classes || []).filter((g) => g.tres_name === "gpu");
      const gu = gU.find((g) => g.class === "usable") || {}, gn = gU.find((g) => g.class === "unavailable") || {};
      const gpuParts = [
        { label: "allocated", value: gu.alloc || 0, cls: "serious" },
        { label: "available", value: (gu.cfg || 0) - (gu.alloc || 0) - (gu.free_planned_or_reserved || 0), cls: "good" },
        { label: "available, PLANNED/RESERVED", value: gu.free_planned_or_reserved || 0, cls: "warning", hatch: true },
        { label: "unavailable", value: gn.cfg || 0, cls: "critical" }];
      let h = `<h3>CPUs (${SV.fmt.num((usable.cpus || 0) + (unavail.cpus || 0))} total)</h3>` + SV.segbar(cpuParts, SV.fmt.num);
      h += `<h3>Memory (${SV.fmt.bytes((usable.mem_bytes || 0) + (unavail.mem_bytes || 0))} total)</h3>` + SV.segbar(memParts, SV.fmt.bytes);
      h += `<h3>GPUs (gres/gpu, ${SV.fmt.num((gu.cfg || 0) + (gn.cfg || 0))} total)</h3>` + SV.segbar(gpuParts, SV.fmt.num);
      const types = (cap.gpu_classes || []).filter((g) => g.tres_name && g.tres_name.startsWith("gpu:"));
      const byType = SV.by(types, (g) => g.tres_name);
      const typeOrder = Array.from(byType.keys()).sort((a, b) => SV.sum(byType.get(b), (g) => g.cfg) - SV.sum(byType.get(a), (g) => g.cfg));
      h += `<h4>Per GPU type</h4><div class="kv2">`;
      for (const tname of typeOrder) {
        const u = byType.get(tname).find((g) => g.class === "usable") || {}, n = byType.get(tname).find((g) => g.class === "unavailable") || {};
        const p = [{ label: "allocated", value: u.alloc || 0, cls: "serious" }, { label: "available", value: (u.cfg || 0) - (u.alloc || 0) - (u.free_planned_or_reserved || 0), cls: "good" },
          { label: "available, PLANNED/RESERVED", value: u.free_planned_or_reserved || 0, cls: "warning", hatch: true }, { label: "unavailable", value: n.cfg || 0, cls: "critical" }];
        h += `<div><div class="small"><strong>${SV.esc(tname)}</strong> · ${SV.fmt.num((u.cfg || 0) + (n.cfg || 0))} configured</div>${SV.segbar(p, SV.fmt.num)}</div>`;
      }
      h += `</div><div id="table-capacity"></div>`;
      SV.html("#capacity", h);
      const trows = [];
      for (const [res, ps, f] of [["CPUs", cpuParts, SV.fmt.num], ["Memory", memParts, SV.fmt.bytes], ["GPUs", gpuParts, SV.fmt.num]]) {
        for (const p of ps) trows.push({ resource: res, cls: p.label, value: p.value, text: f(p.value) });
      }
      for (const tname of typeOrder) { const u = byType.get(tname).find((g) => g.class === "usable") || {}, n = byType.get(tname).find((g) => g.class === "unavailable") || {};
        trows.push({ resource: tname, cls: "configured (usable)", value: u.cfg || 0, text: SV.fmt.num(u.cfg || 0) }, { resource: tname, cls: "allocated", value: u.alloc || 0, text: SV.fmt.num(u.alloc || 0) }, { resource: tname, cls: "unavailable", value: n.cfg || 0, text: SV.fmt.num(n.cfg || 0) }); }
      SV.table("#table-capacity", { rows: trows, compact: true, limit: null, filters: false, csv: "capacity", columns: [{ key: "resource", label: "resource" }, { key: "cls", label: "class" }, { key: "value", label: "raw value", num: true, fmt: "num" }, { key: "text", label: "formatted" }] });
    } else SV.html("#capacity", SV.absent("scontrol-node"));
    // ---- priority weights
    if (SV.has("scontrol-config")) {
      const ws = SV.factorOrder.filter((f) => f !== "site").map((f) => ({ label: f, value: weights[f] == null ? 0 : weights[f], color: SV.factorColor(f) }));
      SV.hbar("#chart-weights", ws, { title: "PriorityWeight* (scontrol show config)", xTitle: "weight", labels: true });
      const pin = new Map((cfg.pinned || []).map((p) => [p.key, p]));
      const txt = ["PriorityMaxAge", "PriorityDecayHalfLife", "PriorityFavorSmall", "PriorityType", "PriorityFlags", "PriorityWeightTRES", "PriorityCalcPeriod", "FairShareDampeningFactor"].map((k) => { const p = pin.get(k) || {}; return `<dt>${k}</dt><dd>${p.missing ? "<span class='muted'>not in this file</span>" : SV.fmt.code(p.value_printed == null ? "—" : p.value_printed)}${p.value_s != null ? ` <span class="muted">= ${SV.fmt.num(p.value_s)} s</span>` : ""}</dd>`; }).join("");
      SV.html("#weights-text", `<dl class="kv">${txt}</dl><div id="table-weights"></div>`);
      SV.table("#table-weights", { rows: ws, compact: true, limit: null, filters: false, csv: "priority_weights", columns: [{ key: "label", label: "factor", fmt: (v) => `<i class="swatch" style="background:${SV.factorColor(v)}"></i>${v}` }, { key: "value", label: "weight", num: true, fmt: "num" }] });
    } else SV.html("#card-weights", `<h2>Priority weights</h2>${SV.absent("scontrol-config")}`);
    // ---- top partitions
    if (SV.has("scontrol-partition")) {
      const rows = SV.sortBy(parts, (p) => p.pending_jobs || 0, true).slice(0, 10).map((p) => ({
        partition: p.partition, tier: p.priority_tier, pending: p.pending_jobs || 0, running: p.running_jobs || 0,
        free_cpus: (p.derived || {}).free_cpus, idle: (p.derived || {}).idle_clean, nodes: p.node_count,
        free_gpus: p.gpus ? SV.sum(Object.values(p.gpus), (g) => (g.cfg_usable || 0) - (g.alloc_usable || 0)) : null,
      }));
      SV.table("#table-top-partitions", { rows, compact: true, limit: null, filters: false, csv: "top_partitions", columns: [
        { key: "partition", label: "partition", fmt: "partition" }, { key: "tier", label: "tier", num: true, fmt: "num" },
        { key: "pending", label: "pending", num: true, fmt: "num" }, { key: "running", label: "running", num: true, fmt: "num" },
        { key: "nodes", label: "nodes", num: true, fmt: "num" }, { key: "idle", label: "idle nodes", num: true, fmt: "num", title: "IDLE with no flags" },
        { key: "free_cpus", label: "free CPUs", num: true, fmt: "num", title: "CPUTot − CPUAlloc on usable nodes (§6.9)" },
        { key: "free_gpus", label: "free GPUs", num: true, fmt: "num", title: "cfg − alloc of gpu:* TRES on usable nodes", nullText: "no GPUs configured in this partition" }] });
    } else SV.html("#card-top", `<h2>Top partitions by pending jobs</h2>${SV.absent("scontrol-partition")}`);
    SV.applyTz();
  }
  draw();
  SV.onTz(draw);
  SV.redrawOnTheme(draw);
});
