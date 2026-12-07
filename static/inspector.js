/* Job Inspector: one job, chosen client-side (#job_ref=, #job_id=, #user=). Eleven sections, each labelled with
   its source and capture time; a reason→evidence verdict header opens the relevant sections. All derived numbers
   are the site's arithmetic with inputs visible. */
document.addEventListener("DOMContentLoaded", () => {
  const D = SLURMSNAP, m = SV.m;
  const jobs = D.jobs || [], sprio = D.sprio || [], rank = D.derived_rank || {};
  const users = D.sshare_users || [], accounts = (D.sshare_accounts || {}).rows || [];
  const assoc = D.assoc || [], qosList = D.qos || [], parts = D.partitions || [], nodes = D.nodes || [];
  const resvs = D.reservations || [], sacct = D.sacct_jobs || [], steps = D.sacct_steps_summary || [];
  const UL = D.derived_usage_vs_limits || {}, ARR = D.derived_array || {};
  const capQ = SV.capOf("squeue"), capC = SV.capOf("scontrol-job");

  // ---- indexes
  const byRef = SV.index(jobs, "job_ref");
  const byJobId = SV.by(jobs, (j) => j.job_id), byArray = SV.by(jobs.filter((j) => j.array_job_id != null), (j) => j.array_job_id);
  const byUser = SV.by(jobs, (j) => j.user_name);
  const sprioByJob = SV.by(sprio, (s) => s.job_id), sprioByPart = SV.by(sprio, (s) => s.partition);
  const usersByName = SV.by(users, (u) => u.user_name), acctByName = SV.index(accounts, "account");
  const assocById = SV.index(assoc, "assoc_id"), qosByName = SV.index(qosList, "qos"), partByName = SV.index(parts, "partition");
  const nodeByName = SV.index(nodes, "node_name"), resvByName = SV.index(resvs, "reservation");
  const sacctByRef = SV.by(sacct, (s) => s.job_ref), stepsByRef = SV.index(steps, "job_ref");
  const usageKey = (u, q, t, n) => `${u}|${q}|${t}|${n || ""}`;
  const usageAll = new Map((UL.usage_all || []).map((r) => [usageKey(r.user_name, r.qos, r.tres_type, r.tres_name), r]));
  const qosUsage = new Map((UL.qos_usage || []).map((r) => [`${r.qos}|${r.tres_type}|${r.tres_name || ""}`, r]));
  const userQosJobs = new Map((UL.user_qos_jobs || []).map((r) => [`${r.user_name}|${r.qos}`, r]));
  const assocCounts = UL.assoc_counts || {}, acctCounts = UL.account_counts || {};
  const arrThrottled = SV.index(ARR.throttled || [], "array_job_id"), arrAll = SV.index(ARR.all || [], "array_job_id");
  const usersPending = users.filter((u) => u.pending && u.fair_share != null);
  const fsRankOrder = SV.sortBy(usersPending, (u) => u.fair_share, true);
  const totalUsage = (D.sshare_accounts || {}).total_usage_raw_depth1;

  // ---- search
  const input = SV.$("#search"), hint = SV.$("#search-hint");
  function resolve(q) {
    q = (q || "").trim();
    if (!q) return { list: [] };
    if (byRef.has(q)) return { job: byRef.get(q) };
    if (/^\d+$/.test(q)) {
      const n = Number(q); const l = (byJobId.get(n) || []).concat((byArray.get(n) || []).filter((j) => j.job_id !== n));
      if (l.length === 1) return { job: l[0] };
      if (l.length) return { list: l, what: `job id ${q}` };
      // a collapsed record's id
      const coll = jobs.filter((j) => j.sc_job_id === n);
      if (coll.length) return { list: coll, what: `controller record ${q}` };
      return { list: [], what: q };
    }
    const l = byUser.get(q) || jobs.filter((j) => (j.user_name || "").toLowerCase() === q.toLowerCase());
    return { list: l, what: `user ${q}` };
  }
  function go(q, push) {
    const r = resolve(q);
    SV.html("#picklist", "");
    if (r.job) { SV.hash.set({ job_ref: r.job.job_ref }, !push); show(r.job); hint.textContent = ""; return; }
    SV.html("#job-view", "");
    if (!r.list.length) { hint.textContent = q ? `nothing in squeue matches "${q}" (${SV.fmt.num(jobs.length)} rows)` : ""; return; }
    hint.textContent = `${r.list.length} squeue rows for ${r.what}; pick one`;
    SV.table("#picklist", { rows: SV.sortBy(r.list, (j) => j.state === "RUNNING" ? 0 : j.state === "PENDING" ? 1 : 2), limit: 100, csv: false, columns: [
      { key: "job_ref", label: "job_ref", fmt: (v) => `<a href="#job_ref=${encodeURIComponent(v)}">${SV.esc(v)}</a>` }, { key: "job_name", label: "name", clip: true },
      { key: "user_name", label: "user" }, { key: "account", label: "account" }, { key: "parts", label: "partition(s)", fmt: "list" }, { key: "qos", label: "QOS" },
      { key: "state", label: "state" }, { key: "reason", label: "reason", table: "squeue_job" }, { key: "eligible_wait_s", label: "waiting since eligible", fmt: "ago", num: true, title: SV.WAIT_NOTE, nullText: "eligible_at not set" }, { key: "pending_s", label: "since submit", fmt: "ago", num: true },
      { key: "cpu_count", label: "CPUs", num: true }, { key: "node_count", label: "nodes", num: true }, { key: "priority", label: "priority", num: true, fmt: "num" }] });
  }
  SV.$("#search-go").addEventListener("click", () => go(input.value, true));
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(input.value, true); });
  function fromHash() { const h = SV.hash.get(); const q = h.job_ref || h.job_id || h.user || ""; if (q) { input.value = q; go(q, false); } }
  window.addEventListener("hashchange", fromHash);

  // ---- helpers
  const Q = "squeue_job", C = "scontrol_job";
  const cq = (j, k, kind) => SV.fmt.cell(j[k], k, Q, kind);
  const cc = (j, k, kind) => SV.fmt.cell(j["sc_" + k], k, C, kind);
  const pill = (s) => (s == null ? SV.fmt.nul() : `<span class="state-pill" style="border-color:${SV.stateColor(s)}"><i class="swatch" style="background:${SV.stateColor(s)}"></i>${SV.esc(s)}</span>`);
  const srcQ = () => `squeue · file ${(m.sources.squeue || {}).file_id} · ${SV.fmt.ts(capQ)}`;
  const srcC = (j) => SV.has("scontrol-job") ? `scontrol show job · file ${(m.sources["scontrol-job"] || {}).file_id} · ${SV.fmt.ts(capC)}${j.sc_is_collapsed_record ? ` · <strong>collapsed array record ${j.sc_job_id}[${SV.esc(j.sc_array_task_range || "")}]${j.sc_array_task_throttle ? "%" + j.sc_array_task_throttle : ""}</strong>` : (j.sc_job_id != null ? ` · record ${j.sc_job_id}` : " · no record")}` : "scontrol show job · absent";
  const section = (n, title, src, body, open, opened) => `<details class="isec${opened ? " opened" : ""}" id="sec-${n}" ${open ? "open" : ""}><summary><span>${n}. ${title}</span><span class="src">${src}</span></summary><div class="body">${body}</div></details>`;
  const meterRow = (used, req, lim) => {
    if (lim == null || lim === "inf") return "";
    const f = (used + (req || 0)) / lim; const cls = f > 1 ? "crit" : f >= 0.9 ? "warn" : "ok";
    return `<div class="meter" title="(usage ${used} + request ${req || 0}) / limit ${lim} = ${(100 * f).toFixed(0)} %"><i class="${cls}" style="width:${Math.min(100, 100 * f).toFixed(1)}%"></i></div>`;
  };
  const effectiveQos = (j, p) => { // §6.4: partition QOS binds unless the job's QOS has OVERRIDE_PARTITION_QOS
    const jq = qosByName.get(j.qos); const pq = p ? p.qos : null;
    if (jq && (jq.flags || []).includes("OVERRIDE_PARTITION_QOS")) return { eff: j.qos, why: "job QOS carries OVERRIDE_PARTITION_QOS" };
    if (pq) return { eff: pq, why: "partition QOS binds" };
    return { eff: j.qos, why: "partition has no QOS; job QOS binds" };
  };
  const jobReq = (j) => { // the job's TRES request: squeue alloc list (requested for pending, allocated for running)
    const out = {};
    for (const t of j.tres || []) if (t[0] === "alloc") out[`${t[1]}|${t[2] || ""}`] = (out[`${t[1]}|${t[2] || ""}`] || 0) + t[3];
    return out;
  };
  const memNeeded = (j) => {
    if (j.sc_memory_per_node_bytes != null) return { v: j.sc_memory_per_node_bytes, how: "memory_per_node_bytes" };
    if (j.sc_memory_per_cpu_bytes != null) return { v: j.sc_memory_per_cpu_bytes * (j.sc_cpu_count || j.cpu_count || 0) / Math.max(j.sc_node_count || j.node_count || 1, 1), how: "memory_per_cpu_bytes × cpu_count ÷ node_count" };
    if (j.min_memory_bytes != null) return { v: j.min_memory_bytes, how: "squeue MinMemory (per-node or per-CPU not distinguished by the store)" };
    return { v: null, how: "no memory request in either source" };
  };

  // ---- §6.6 fit check per listed partition, computed here from nodes + partitions
  function fitCheck(j) {
    const cpu = j.sc_cpu_count != null ? j.sc_cpu_count : j.cpu_count;
    const mem = memNeeded(j);
    const gpuReq = {};
    for (const t of j.sc_tres || []) if (t[1] === "gres" && (t[0] === "per_node" || t[0] === "per_job")) gpuReq[t[2]] = (gpuReq[t[2]] || 0) + t[3];
    if (!Object.keys(gpuReq).length) for (const t of j.tres || []) if (t[0] === "alloc" && t[1] === "gres" && t[2] && t[2].startsWith("gpu") && (j.sc_tres || []).length === 0) gpuReq[t[2]] = (gpuReq[t[2]] || 0) + t[3];
    const fexpr = j.sc_features != null ? j.sc_features : j.features;
    const feat = SV.featurePredicate(fexpr);
    const result = { cpu, mem, gpuReq, fexpr, featStatus: feat.status, partitions: [], candidates: [] };
    const seen = new Set();
    for (const pname of j.parts || []) {
      const p = partByName.get(pname); if (!p) { result.partitions.push({ partition: pname, missing: true }); continue; }
      const r = { partition: pname, candidates: 0, fits_configured: 0, available: 0, free_now: 0, feat_unevaluated: 0 };
      for (const nn of p.nodes || []) {
        const n = nodeByName.get(nn); if (!n) continue;
        r.candidates++;
        const miss = [];
        if (!((n.cpu_effective_count || 0) >= (cpu || 0))) miss.push(`CPUs ${n.cpu_effective_count} < ${cpu}`);
        if (mem.v != null && !((n.real_memory_bytes || 0) >= mem.v)) miss.push(`memory ${SV.fmt.bytes(n.real_memory_bytes)} < ${SV.fmt.bytes(mem.v)}`);
        const cfg = {}; for (const t of n.tres || []) if (t[0] === "cfg" && t[1] === "gres") cfg[t[2]] = t[3];
        const used = {}; for (const g of n.gres || []) if (g[0] === "used" && g[1] === "gres") used[g[2]] = g[3];
        for (const t of n.tres || []) if (t[0] === "alloc" && t[1] === "gres" && used[t[2]] == null) used[t[2]] = t[3];
        for (const name in gpuReq) if (!((cfg[name] || 0) >= gpuReq[name])) miss.push(`${name} ${cfg[name] || 0} < ${gpuReq[name]}`);
        let featOk = true;
        if (feat.status === "ok") { featOk = feat.test(new Set(n.features_active || [])); if (!featOk) miss.push(`features ${fexpr}`); } else r.feat_unevaluated++;
        if (miss.length) { if (seen.size < 2000) result.candidates.push({ node: nn, partition: pname, stage: "configured", missing: miss.join("; "), free_cpus: (n.cpu_count || 0) - (n.cpu_alloc_count || 0) }); continue; }
        r.fits_configured++;
        const flags = n.state_flags || [];
        if (["DOWN", "UNKNOWN"].includes(n.state) || flags.some((f) => ["DRAIN", "NOT_RESPONDING", "RESERVED"].includes(f))) { result.candidates.push({ node: nn, partition: pname, stage: "state", missing: `${n.state}${flags.length ? "+" + flags.join("+") : ""}`, free_cpus: (n.cpu_count || 0) - (n.cpu_alloc_count || 0) }); continue; }
        r.available++;
        const miss2 = [];
        const freeCpu = (n.cpu_count || 0) - (n.cpu_alloc_count || 0);
        if (!(freeCpu >= (cpu || 0))) miss2.push(`free CPUs ${freeCpu} < ${cpu}`);
        const freeMem = (n.real_memory_bytes || 0) - (n.alloc_memory_bytes || 0);
        if (mem.v != null && !(freeMem >= mem.v)) miss2.push(`free memory ${SV.fmt.bytes(freeMem)} < ${SV.fmt.bytes(mem.v)}`);
        for (const name in gpuReq) { const free = (cfg[name] || 0) - (used[name] || 0); if (!(free >= gpuReq[name])) miss2.push(`free ${name} ${free} < ${gpuReq[name]}`); }
        if (miss2.length) { result.candidates.push({ node: nn, partition: pname, stage: "free", missing: miss2.join("; "), free_cpus: freeCpu, flags: flags.join("+") }); continue; }
        r.free_now++;
        result.candidates.push({ node: nn, partition: pname, stage: "fits now", missing: "", free_cpus: freeCpu, flags: flags.join("+") });
      }
      result.partitions.push(r);
    }
    const order = { "fits now": 0, free: 1, state: 2, configured: 3 };
    result.candidates.sort((a, b) => (order[a.stage] - order[b.stage]) || (b.free_cpus - a.free_cpus));
    return result;
  }

  // ---- reason → evidence
  const REASON_MAP = [
    [/^Priority$/, [5, 10], "rank in each partition; est. start; which factor it loses on vs the top job"],
    [/^Resources$/, [10, 5, 3], "candidate nodes that fit; free now; sched_nodes; est. start"],
    [/^QOSMax(Cpu|Memory|GRES|Jobs)PerUser/, [7], "effective QOS; usage + request vs MaxTRESPerUser / max_jobs_per_user"],
    [/^QOSGrp/, [7], "QOS GrpTRES vs all running usage in the QOS"],
    [/^Assoc(MaxJobsLimit|Grp)/, [7], "association max_jobs / grp_jobs (user and account level) vs running"],
    [/^JobArrayTaskLimit$/, [9], "running tasks vs array_max_tasks"],
    [/^Dependency(NeverSatisfied)?$/, [8], "each target's state"],
    [/^JobHeld(User|Admin)$/, [2, 3], "is_held, eligible_at NULL, priority 0"],
    [/^BeginTime$/, [3], "eligible_at in the future relative to capture"],
    [/^(ReqNodeNotAvail|Nodes|Reservation|ReservationDeleted)$/, [4, 10], "required nodes' states, reservations on them, reason_detail"],
    [/^(BadConstraints|PartitionTimeLimit|PartitionNodeLimit|PartitionDown)$/, [4, 5], "request vs partition max_time_s, max_nodes, state, allowed QOS/accounts"],
    [/^(user|job)$/, [2], "reason_detail, restart_count, is_requeue_allowed"],
  ];
  function evidence(j, ctx) {
    const r = j.reason;
    const out = { open: new Set(), lines: [], check: "" };
    if (j.state !== "PENDING") { out.open.add(11); out.lines.push(`${j.state}: ${j.state === "RUNNING" ? `running in partition ${j.partition ? SV.link.partition(j.partition) : SV.esc(j.partition_printed || "?")} on ${SV.esc(j.nodes_printed || "?")} for ${SV.fmt.seconds(j.time_used_s)} of ${j.time_limit_unlimited ? "∞" : SV.fmt.seconds(j.time_limit_s)}` : "see state, timeline and finished detail"}`); return out; }
    if (r == null) { out.open.add(2); out.open.add(3); out.check = "last_sched_eval_at, SCHEDULING_ATTEMPTED/BACKFILL_ATTEMPTED flags, accrue_at";
      out.lines.push(`reason NULL (printed <code>${SV.esc(j.reason_printed || "None")}</code>): not yet evaluated or reason cleared. Last scheduler evaluation ${j.sc_last_sched_eval_at != null ? SV.fmt.ts(j.sc_last_sched_eval_at) + " (" + SV.fmt.ago(capC - j.sc_last_sched_eval_at) + " before the controller capture)" : SV.fmt.nul(SV.nullMeans(C, "last_sched_eval_at"))}; flags ${["SCHEDULING_ATTEMPTED", "BACKFILL_ATTEMPTED"].map((f) => `${f}=${(j.sc_flags || []).includes(f) ? "yes" : "no"}`).join(", ")}; accrue_at ${j.accrue_at != null ? SV.fmt.ts(j.accrue_at) : SV.fmt.nul(SV.nullMeans(Q, "accrue_at"))}.`); return out; }
    let matched = false;
    for (const [re, secs, check] of REASON_MAP) {
      if (!re.test(r)) continue;
      matched = true; secs.forEach((s) => out.open.add(s)); out.check = check;
      if (/^Priority$/.test(r)) {
        for (const pr of ctx.partRows) if (pr.sprio) {
          let lose = "";
          const top = (sprioByPart.get(pr.partition) || []).find((s) => s.rank_in_partition === 1);
          if (top && top !== pr.sprio) { let best = null; for (const f of SV.factorOrder) { const d = (top[f + "_weighted"] || 0) - (pr.sprio[f + "_weighted"] || 0); if (best == null || d > best.d) best = { f, d }; } if (best && best.d > 0) lose = `; loses most on ${best.f} (${SV.fmt.num(best.d)} below job ${SV.link.job(top.job_ref)} at rank 1)`; }
          out.lines.push(`in ${SV.link.partition(pr.partition)}: rank ${pr.sprio.rank_in_partition} of ${pr.sprio.eligible_in_partition} eligible, priority ${SV.fmt.num(pr.sprio.priority)}${lose}`);
        }
        out.lines.push(`estimated start ${j.sc_start_at != null ? SV.fmt.ts(j.sc_start_at) : "none (scontrol start_at NULL: no estimate)"}`);
      } else if (/^Resources$/.test(r)) {
        for (const p of ctx.fit.partitions) if (!p.missing) out.lines.push(`in ${SV.link.partition(p.partition)}: ${p.candidates} nodes, ${p.fits_configured} fit the configured request, ${p.available} of those not DOWN/DRAIN/NOT_RESPONDING/RESERVED, ${p.free_now} with enough free CPUs/memory/GPUs now`);
        out.lines.push(`sched_nodes ${j.sched_nodes_printed ? SV.esc(j.sched_nodes_printed) : SV.fmt.nul("not set")}; estimated start ${j.sc_start_at != null ? SV.fmt.ts(j.sc_start_at) : "none"}`);
      } else if (/^QOSMax(Cpu|Memory|GRES)PerUser/.test(r)) {
        const tt = /Cpu/.test(r) ? "cpu" : /Memory/.test(r) ? "mem" : "gres";
        for (const pr of ctx.partRows) {
          const eq = pr.effq.eff; const q = qosByName.get(eq); if (!q) continue;
          for (const l of (q.tres_limits || []).filter((l) => l.limit === "MaxTRESPerUser" && l.tres_type === tt)) {
            const u = usageAll.get(usageKey(j.user_name, eq, l.tres_type, l.tres_name)) || {};
            const req = ctx.req[`${l.tres_type}|${l.tres_name || ""}`] || 0;
            const nm = l.tres_type + (l.tres_name ? "/" + l.tres_name : "");
            const f = l.tres_type === "mem" ? SV.fmt.bytes : SV.fmt.num;
            out.lines.push(`usage ${f(u.used || 0)} of ${f(l.value)} ${nm} in QOS ${SV.link.qos(eq)} (${pr.effq.why}, partition ${SV.link.partition(pr.partition)}); this job asks ${f(req)}; sum ${f((u.used || 0) + req)} ${(u.used || 0) + req > l.value ? "exceeds" : "is within"} the limit`);
          }
        }
      } else if (/^QOSMaxJobsPerUser/.test(r)) {
        for (const pr of ctx.partRows) { const q = qosByName.get(pr.effq.eff); if (!q) continue; const uj = userQosJobs.get(`${j.user_name}|${q.qos}`) || {}; out.lines.push(`QOS ${SV.link.qos(q.qos)}: max_jobs_per_user ${q.max_jobs_per_user == null ? "not set" : q.max_jobs_per_user === "inf" ? "∞" : q.max_jobs_per_user}; user has ${uj.running || 0} running and ${uj.pending || 0} pending jobs in that scope`); }
      } else if (/^QOSGrp/.test(r)) {
        for (const pr of ctx.partRows) { const q = qosByName.get(pr.effq.eff); if (!q) continue; for (const l of (q.tres_limits || []).filter((l) => l.limit === "GrpTRES")) { const u = qosUsage.get(`${q.qos}|${l.tres_type}|${l.tres_name || ""}`) || {}; const f = l.tres_type === "mem" ? SV.fmt.bytes : SV.fmt.num; out.lines.push(`QOS ${SV.link.qos(q.qos)} GrpTRES ${l.tres_type}${l.tres_name ? "/" + l.tres_name : ""}: all running usage ${f(u.used || 0)} of ${f(l.value)}`); } }
      } else if (/^Assoc/.test(r)) {
        const a = assocById.get(j.assoc_id); const ac = assocCounts[j.assoc_id] || {};
        if (a) { const L = a.lim || {}; out.lines.push(`user association ${a.assoc_id} (${SV.esc(a.user_name || "")}/${SV.esc(a.account || "")}${a.partition ? "/" + SV.esc(a.partition) : ""}): grp_jobs ${L.grp_jobs == null ? "not set" : L.grp_jobs === "inf" ? "∞" : L.grp_jobs}, max_jobs ${L.max_jobs == null ? "not set" : L.max_jobs === "inf" ? "∞" : L.max_jobs}, max_submit_jobs ${L.max_submit_jobs == null ? "not set" : L.max_submit_jobs === "inf" ? "∞" : L.max_submit_jobs}; running ${ac.running || 0}, pending ${ac.pending || 0}, submitted ${ac.submitted || 0}`); }
        const pa = assoc.find((x) => x.account === j.account && x.user_name == null); const pc = acctCounts[j.account] || {};
        if (pa) { const L = pa.lim || {}; out.lines.push(`account association ${pa.assoc_id} (${SV.esc(pa.account)}): grp_jobs ${L.grp_jobs == null ? "not set" : L.grp_jobs === "inf" ? "∞" : L.grp_jobs}, max_jobs ${L.max_jobs == null ? "not set" : L.max_jobs === "inf" ? "∞" : L.max_jobs}; account running ${pc.running || 0}, pending ${pc.pending || 0}`); }
      } else if (/^JobArrayTaskLimit$/.test(r)) {
        const a = arrThrottled.get(j.array_job_id) || arrAll.get(j.array_job_id);
        if (a) out.lines.push(`array ${SV.link.job(String(j.array_job_id))}: ${a.running_tasks || 0} running tasks vs array_max_tasks ${a.array_max_tasks == null ? SV.fmt.nul("not set (no collapsed record)") : a.array_max_tasks === 0 ? "0 (no throttle, kept as printed)" : a.array_max_tasks}; ${a.pending_tasks || 0} pending${a.array_max_tasks && (a.running_tasks || 0) >= a.array_max_tasks ? "; throttle saturated" : ""}`);
      } else if (/^Dependency/.test(r)) {
        for (const d of j.deps || []) out.lines.push(`${SV.esc(d.type)} ${d.target ? SV.link.job(d.target) : "(singleton)"}${d.all_tasks ? " (all tasks)" : ""}: target ${d.target_state ? pill(d.target_state) + (d.target_reason ? " " + SV.esc(d.target_reason) : "") : "<em>absent from squeue</em> (finished and purged, or never existed)"}; dep_state ${SV.esc(d.state || "—")}`);
        if (!(j.deps || []).length) out.lines.push(`no dependency rows in squeue; printed: <code>${SV.esc(j.dependency_printed || "")}</code>`);
      } else if (/^JobHeld/.test(r)) {
        out.lines.push(`scontrol is_held ${cc(j, "is_held")}; eligible_at ${j.eligible_at != null ? SV.fmt.ts(j.eligible_at) : "NULL (not set)"}; priority ${SV.fmt.num(j.priority)}${j.priority === 0 ? " (held jobs have priority 0)" : ""}`);
      } else if (/^BeginTime$/.test(r)) {
        out.lines.push(`eligible_at ${j.eligible_at != null ? SV.fmt.ts(j.eligible_at) + (j.eligible_at > capQ ? ` is ${SV.fmt.ago(j.eligible_at - capQ)} after the squeue capture` : ` is not in the future relative to the squeue capture`) : "NULL"}`);
      } else if (/^(ReqNodeNotAvail|Nodes|Reservation|ReservationDeleted)$/.test(r)) {
        for (const nn of (j.nodes_req || []).slice(0, 20)) { const n = nodeByName.get(nn); out.lines.push(`required node ${SV.link.node(nn)}: ${n ? pill(n.state) + (n.state_flags && n.state_flags.length ? "+" + n.state_flags.join("+") : "") + (n.reason ? " · " + SV.esc(n.reason) : "") + (n.reservation ? " · reservation " + SV.link.reservation(n.reservation) : "") : "not in scontrol show node"}`); }
        if (j.reservation) out.lines.push(`job reservation ${SV.link.reservation(j.reservation)}${resvByName.has(j.reservation) ? "" : " (not in scontrol show reservation)"}`);
        out.lines.push(`reason_detail: ${j.reason_detail ? SV.esc(j.reason_detail) : "—"}`);
      } else if (/^(BadConstraints|PartitionTimeLimit|PartitionNodeLimit|PartitionDown)$/.test(r)) {
        for (const pr of ctx.partRows) { const p = pr.p; if (!p) continue; out.lines.push(`${SV.link.partition(p.partition)}: state ${p.state}, max_time ${p.max_time_s === "inf" ? "∞" : SV.fmt.seconds(p.max_time_s)} vs request ${j.time_limit_unlimited ? "∞" : SV.fmt.seconds(j.time_limit_s)}; max_nodes ${p.max_nodes === "inf" ? "∞" : p.max_nodes} vs ${j.node_count}; AllowQos ${p.is_allow_qos_all ? "ALL" : ((p.access || {}).allow_qos || []).join(",")}; AllowAccounts ${p.is_allow_account_all ? "ALL" : ((p.access || {}).allow_account || []).join(",")}`); }
      } else if (/^(user|job)$/.test(r)) {
        out.lines.push(`reason_detail: ${j.reason_detail ? SV.esc(j.reason_detail) : "—"}; restart_count ${cq(j, "restart_count")}; is_requeue_allowed ${cq(j, "is_requeue_allowed")}`);
      }
      break;
    }
    if (!matched) { out.open.add(2); out.check = "reason_printed and state_description"; out.lines.push(`reason <code>${SV.esc(j.reason_printed || r)}</code>; controller state_description: ${j.sc_state_description ? SV.esc(j.sc_state_description) : "—"}`); }
    return out;
  }

  // ---- render one job
  function show(j) {
    const partRows = (j.parts || []).map((pn) => { const p = partByName.get(pn); const s = (sprioByJob.get(j.job_id) || []).find((x) => x.partition === pn) || ((j.array_job_id != null ? sprioByJob.get(j.array_job_id) : []) || []).find((x) => x.partition === pn); const pbp = (j.pbp || []).find((x) => x[0] === pn); return { partition: pn, p, sprio: s, pbp: pbp ? pbp[1] : null, effq: effectiveQos(j, p) }; });
    const req = jobReq(j);
    const fit = j.state === "PENDING" ? fitCheck(j) : null;
    const ev = evidence(j, { partRows, fit, req });
    const sacctRows = sacctByRef.get(j.job_ref) || [];
    const sa = sacctRows.length ? sacctRows[sacctRows.length - 1] : null;
    const partText = j.partition ? SV.link.partition(j.partition) : (j.parts || []).length ? SV.link.partitions(j.parts) + (j.parts.length > 1 ? ' <span class="muted small">(listed, none assigned yet)</span>' : "") : SV.fmt.nul(SV.nullMeans(Q, "partition"));
    let h = `<header><h2 style="font-size:1.3rem">${SV.esc(j.job_ref)} <span class="muted small">${SV.esc(j.job_name || "")}</span> ${pill(j.state)}</h2>`;
    h += `<p class="small" style="margin:-0.2rem 0 0.4rem">partition ${partText} · QOS ${SV.link.qos(j.qos)} · user ${SV.link.user(j.user_name)} · account ${SV.link.account(j.account)}${j.state === "RUNNING" || j.state === "COMPLETING" ? ` · nodes ${j.nodes_alloc ? SV.link.nodes(j.nodes_alloc, 8) : SV.esc(j.nodes_printed || "—")}` : ""}</p>`;
    h += `<div class="verdict"><div><span class="reason">${j.state} · reason ${j.reason == null ? `NULL (printed ${SV.esc(j.reason_printed || "None")})` : SV.esc(j.reason)}</span>${ev.check ? ` <span class="muted small">· check: ${ev.check}</span>` : ""}</div>`;
    h += ev.lines.length ? `<ul class="small" style="margin:0.3rem 0 0;padding-left:1.1rem">${ev.lines.map((l) => `<li>${l}</li>`).join("")}</ul>` : "";
    h += `<div class="muted small">Evidence from the snapshot, phrased as the site's arithmetic; not a diagnosis. squeue ${SV.fmt.ts(capQ)}${SV.has("scontrol-job") ? ", scontrol-job " + SV.fmt.ts(capC) : ""}.</div></div></header>`;
    const o = (n) => ev.open.has(n);

    // 1 identity
    h += section(1, "Identity", srcQ() + (j.sc_submit_line ? " + " + srcC(j) : ""), SV.kv([
      ["job_ref", `<code>${SV.esc(j.job_ref)}</code>`], ["job_id (squeue)", cq(j, "job_id")],
      j.array_job_id != null ? ["array", `task ${cq(j, "array_task_id")} of array ${SV.link.job(String(j.array_job_id))}${j.sc_array_task_range ? ` · controller record ${j.sc_job_id}[${SV.esc(j.sc_array_task_range)}]${j.sc_array_task_throttle ? "%" + j.sc_array_task_throttle : ""}` : ""}`] : null,
      j.het_job_id != null ? ["heterogeneous", `het_job_id ${j.het_job_id} offset ${j.het_job_offset} · set ${SV.esc(j.het_job_id_set_printed || "")} (untested on real data, store §14)`] : null,
      ["name", cq(j, "job_name")], ["user", `${SV.link.user(j.user_name)} <span class="muted">uid ${cq(j, "user_id")}</span>`], ["group", `${cq(j, "group_name")} <span class="muted">gid ${cq(j, "group_id")}</span>`],
      ["account", SV.link.account(j.account)], ["assoc_id", cq(j, "assoc_id")],
      ["partition(s)", `${partText} <span class="muted small">squeue Partition: <code>${SV.esc(j.partition_printed || "—")}</code>${j.sc_job_id != null ? `; controller priority rows: ${(j.pbp || []).length || "none"}` : ""} · <a href="#sec-5">priority per partition ↓</a></span>`],
      ["QOS", SV.link.qos(j.qos)], ["WCKey", cq(j, "wckey")], ["submit host (alloc_node)", cq(j, "alloc_node")],
      ["work dir", `<code class="cmd">${SV.esc(j.work_dir || "—")}</code>`], ["command", `<code class="cmd">${SV.esc(j.command || "—")}</code>`],
      ["submit_line (scontrol)", j.sc_submit_line ? `<code class="cmd">${SV.esc(j.sc_submit_line)}</code>` : SV.fmt.nul(SV.nullMeans(C, "submit_line"))],
      ["stdout / stderr", `<code class="cmd">${SV.esc(j.stdout_path || "—")}</code><br><code class="cmd">${SV.esc(j.stderr_path || "—")}</code>`],
      ["comment", cq(j, "comment")], ["admin_comment", cq(j, "admin_comment")], ["system_comment", cq(j, "system_comment")], ["batch", `is_batch ${cq(j, "is_batch")} · batch_flag ${cq(j, "batch_flag")} · batch_host ${cq(j, "batch_host")}`],
    ]), true);

    // 2 state and reason
    const disagree = j.sc_state != null && j.sc_state !== j.state;
    const hl = ["DEPENDENT", "BACKFILL_ATTEMPTED", "SCHEDULING_ATTEMPTED", "PARTITION_ASSIGNED", "JOB_IMPLICIT_MAX_NODES"];
    let s2 = `<div class="kv2"><div><h4>squeue · ${SV.fmt.ts(capQ)}</h4>` + SV.kv([["state", pill(j.state)], ["reason", cq(j, "reason")], ["reason_detail", cq(j, "reason_detail")], ["reason_printed", cq(j, "reason_printed")], ["reason_list_printed", cq(j, "reason_list_printed")], ["priority", cq(j, "priority")], ["nice", cq(j, "nice")], ["restart_count", cq(j, "restart_count")], ["requeue allowed", cq(j, "is_requeue_allowed")], ["exit code / signal", `${cq(j, "exit_code")} / ${cq(j, "exit_signal")} · derived ${cq(j, "derived_exit_code")}`]]) + `</div>`;
    s2 += `<div><h4>${srcC(j)}</h4>` + (j.sc_job_id == null ? SV.note("no controller record joins this squeue row") : SV.kv([["state", `${pill(j.sc_state)}${disagree ? ` <span class="disagree">differs from squeue (${SV.fmt.ago(Math.abs((capC || 0) - (capQ || 0)))} apart)</span>` : ""}`], ["state_flags", cc(j, "state_flags")], ["reason", cc(j, "reason")], ["state_description", cc(j, "state_description")], ["is_held", cc(j, "is_held")],
      ["flags", (j.sc_flags || []).length ? j.sc_flags.map((f) => `<span class="badge${hl.includes(f) ? " hl" : ""}">${SV.esc(f)}</span>`).join(" ") : SV.fmt.nul(SV.nullMeans(C, "flags"))], ["priority", cc(j, "priority")], ["last_sched_eval_at", cc(j, "last_sched_eval_at")]])) + `</div>`;
    if (sa) s2 += `<div><h4>sacct · file ${(m.sources.sacct || {}).file_id} · ${SV.fmt.ts(SV.capOf("sacct"))}</h4>` + SV.kv([["state", `${pill(sa.state)}${sa.state !== j.state ? ` <span class="disagree">differs from squeue (${SV.fmt.ago(Math.abs(SV.capOf("sacct") - capQ))} apart)</span>` : ""}`], ["reason", SV.fmt.cell(sa.reason, "reason", "sacct_job")], ["start / end", `${SV.fmt.cell(sa.start_at, "start_at", "sacct_job")} / ${SV.fmt.cell(sa.end_at, "end_at", "sacct_job")}`], ["elapsed", SV.fmt.cell(sa.elapsed_s, "elapsed_s", "sacct_job")]]) + `</div>`;
    else if (SV.has("sacct")) s2 += `<div><h4>sacct</h4><p class="muted small">not in the sacct window (${SV.esc((D.files || {}).sacct_window || "")})</p></div>`;
    s2 += `</div>`;
    h += section(2, "State and reason", `${srcQ()}${SV.has("scontrol-job") ? " · scontrol-job" : ""}${sa ? " · sacct" : ""}`, s2, o(2) || disagree, o(2));

    // 3 timeline
    h += section(3, "Timeline", `${srcQ()}${SV.has("scontrol-job") ? " · " + srcC(j) : ""}`, `<div class="chart short" id="tl-chart"></div><div id="tl-text"></div>`, true, o(3));

    // 4 request
    const kinds = (list, src) => { const rows = (list || []).map((t) => ({ kind: t[0], type: t[1], name: t[2], value: t[3], src })); return rows; };
    const tresRows = kinds(j.tres, "squeue").concat(kinds(j.sc_tres, "scontrol"));
    const mn = memNeeded(j);
    h += section(4, "Request", `${srcQ()}${SV.has("scontrol-job") ? " · " + srcC(j) : ""}`, `<div class="kv2"><div>` + SV.kv([
      ["nodes", `${cq(j, "node_count")} <span class="muted">min_nodes / max_nodes (scontrol) ${cc(j, "node_count")} / ${cc(j, "max_nodes")}</span>`], ["CPUs", `${cq(j, "cpu_count")} · min per node ${cq(j, "min_cpus_per_node")} · max ${cq(j, "max_cpus")}`], ["tasks", `${cq(j, "task_count")} · cpus_per_task ${cq(j, "cpus_per_task")} · per node ${cq(j, "tasks_per_node")}`],
      ["memory (squeue MinMemory)", cq(j, "min_memory_bytes")], ["memory (scontrol)", `per node ${cc(j, "memory_per_node_bytes")} · per CPU ${cc(j, "memory_per_cpu_bytes")} → needed per node (site) ${mn.v == null ? "—" : SV.fmt.bytes(mn.v)} <span class="muted">(${mn.how})</span>`],
      ["tmp disk", cq(j, "min_tmp_disk_bytes")], ["time limit / min time", `${j.time_limit_unlimited ? SV.fmt.inf() : cq(j, "time_limit_s")} / ${cq(j, "time_min_s")}`], ["features / prefer", `${cq(j, "features")} / ${cq(j, "prefer")}`], ["cluster features", cq(j, "cluster_features")], ["licenses", `${cq(j, "licenses_printed")} · allocated ${cq(j, "licenses_alloc_printed")}`],
      ["required nodes", j.nodes_req ? SV.link.nodes(j.nodes_req) : cq(j, "req_nodes_printed")], ["excluded nodes", cq(j, "exc_nodes_printed")], ["sched_nodes", j.nodes_sched ? SV.link.nodes(j.nodes_sched) : cq(j, "sched_nodes_printed")],
      ["reservation", j.reservation ? SV.link.reservation(j.reservation) : cq(j, "reservation")], ["exclusive / oversubscribe", `${cq(j, "exclusive")} / ${cq(j, "oversubscribe")}`], ["requeue / reboot / contiguous", `${cq(j, "is_requeue_allowed")} / ${cq(j, "is_reboot_requested")} / ${cq(j, "is_contiguous")}`],
      ["begin time (eligible_at) / deadline", `${cq(j, "eligible_at")} / ${cq(j, "deadline_at")}`], ["sockets / cores / threads", `${cq(j, "sockets_per_node")} / ${cq(j, "cores_per_socket")} / ${cq(j, "threads_per_core")}`], ["gres_detail (scontrol)", cc(j, "gres_detail")], ["tres_bind / tres_freq", `${cq(j, "tres_bind")} / ${cq(j, "tres_freq")}`]]) + `</div><div><h4>TRES by kind</h4><div id="tres-table"></div></div></div>`, o(4), o(4));

    // 5 partitions and priority
    let s5 = SV.has("sprio") ? "" : SV.absent("sprio");
    if (!(j.parts || []).length) s5 += SV.note("no partition listed");
    s5 += `<div id="part-table"></div>`;
    if (j.state === "PENDING" && !partRows.some((r) => r.sprio)) {
      const why = j.sc_is_held || /^JobHeld/.test(j.reason || "") ? "held" : /^Dependency/.test(j.reason || "") ? "waiting on a dependency" : j.reason === "BeginTime" ? "waiting for its begin time" : j.reason === "JobArrayTaskLimit" ? "an array task beyond the throttle" : "not eligible at the sprio capture";
      s5 += SV.note(`No sprio row for this job (job_id ${j.job_id}${j.array_job_id != null ? ", array " + j.array_job_id : ""}): sprio lists eligible pending jobs only; this job is ${why}.`);
    }
    s5 += `<div class="chart short" id="waterfall"></div>`;
    h += section(5, "Partitions and priority", `${SV.has("sprio") ? "sprio · file " + (m.sources.sprio || {}).file_id + " · " + SV.fmt.ts(SV.capOf("sprio")) : "sprio absent"} · scontrol-partition · scontrol-job priority_by_partition`, s5, o(5) || j.state === "PENDING", o(5));

    // 6 fair share
    let s6 = "";
    if (!SV.has("sshare")) s6 = SV.absent("sshare");
    else {
      const urows = (usersByName.get(j.user_name) || []).filter((u) => u.account === j.account || u.assoc_id === j.assoc_id);
      const arow = acctByName.get(j.account);
      const myRank = fsRankOrder.findIndex((u) => u.assoc_id === j.assoc_id);
      s6 += `<div id="fs-table"></div>`;
      s6 += SV.kv([
        ["account's share of cluster usage", arow && totalUsage ? `${SV.fmt.pct((arow.usage_raw || 0) / totalUsage)} <span class="muted">(usage_raw ${SV.fmt.num(arow.usage_raw)} of ${SV.fmt.num(totalUsage)} over depth-1 accounts; site arithmetic)</span>` : "—"],
        ["user's rank by fair_share among users with pending jobs", myRank >= 0 ? `${myRank + 1} of ${fsRankOrder.length}` : `not ranked (${urows.length ? "no pending jobs counted on the association" : "no sshare row"})`],
        ["account TRES run-minutes (sshare TRESRunMins)", arow ? ((arow.tres || []).filter((t) => t[0] === "tres_run_mins" && (["cpu", "mem", "node", "billing"].includes(t[1]) || t[2] === "gpu")).map((t) => `${t[1]}${t[2] ? "/" + t[2] : ""} ${SV.fmt.num(t[3])}`).join(" · ") || "—") : "—"],
      ]);
      s6 += `<p class="muted small">Fair Tree: a user's <code>fair_share</code> is its rank position in [0, 1] over all users; <code>level_fair_share</code> = normalized shares ÷ effective usage at that level (∞ when no usage). Weighted factor = fair_share × PriorityWeightFairShare (${SV.fmt.num(m.weights && m.weights.fair_share)}).</p>`;
    }
    h += section(6, "Fair share", SV.has("sshare") ? `sshare · file ${(m.sources.sshare || {}).file_id} · ${SV.fmt.ts(SV.capOf("sshare"))}` : "sshare absent", s6, o(6), o(6));

    // 7 QOS and limits
    h += section(7, "QOS and limits", `sacctmgr show qos · sacctmgr show assoc · scontrol-partition · usage from squeue`, `<div id="qos-sec"></div>`, o(7), o(7));

    // 8 dependencies
    let s8 = `<p class="small">is_dependency_any: ${cq(j, "is_dependency_any")} · printed: <code>${SV.esc(j.dependency_printed || "—")}</code></p><div id="dep-table"></div>`;
    h += section(8, "Dependencies", srcQ(), s8, o(8) || (j.deps || []).length > 0, o(8));

    // 9 array
    let s9;
    if (j.array_job_id == null && !j.sc_array_task_range) s9 = `<p class="muted small">Not an array job (array_job_id NULL: not applicable).</p>`;
    else {
      const a = arrThrottled.get(j.array_job_id) || arrAll.get(j.array_job_id) || {};
      const sat = a.array_max_tasks && (a.running_tasks || 0) >= a.array_max_tasks;
      s9 = SV.kv([["array_job_id", SV.link.job(String(j.array_job_id))], ["this task", cq(j, "array_task_id")], ["collapsed record", j.sc_array_task_range ? `${j.sc_job_id}[${SV.esc(j.sc_array_task_range)}]${j.sc_array_task_throttle ? "%" + j.sc_array_task_throttle : ""} (pending tasks not yet split)` : "none: this task has its own controller record"],
        ["task range / throttle / array_max_tasks", `${SV.esc(j.sc_array_task_range || "—")} / ${j.sc_array_task_throttle == null ? "—" : j.sc_array_task_throttle} / ${a.array_max_tasks == null ? "—" : a.array_max_tasks === 0 ? "0 (no throttle, kept as printed)" : a.array_max_tasks}`],
        ["tasks in squeue", `${a.tasks_in_squeue || 0} · running ${a.running_tasks || 0} · pending ${a.pending_tasks || 0}`],
        ["throttle saturated (site check: running ≥ array_max_tasks)", a.array_max_tasks ? (sat ? "<strong>yes</strong>" : "no") : "no throttle"]]);
    }
    h += section(9, "Array", `${srcQ()} · ${srcC(j)}`, s9, o(9), o(9));

    // 10 fit
    let s10 = "";
    if (j.state !== "PENDING") s10 = `<p class="muted small">Fit check runs for pending jobs only.</p>`;
    else if (!SV.has("scontrol-node") || !SV.has("scontrol-partition")) s10 = SV.absent("scontrol-node / scontrol-partition");
    else {
      s10 += `<p class="small">Request used: CPUs ${fit.cpu == null ? "—" : fit.cpu} (compared with each node's CPUEfctv and free CPUs, as §6.6 defines, also for multi-node jobs), memory per node ${fit.mem.v == null ? "— (not checked)" : SV.fmt.bytes(fit.mem.v)} <span class="muted">(${fit.mem.how})</span>, GPUs ${Object.keys(fit.gpuReq).length ? Object.entries(fit.gpuReq).map(([k, v]) => `${k}=${v}`).join(", ") : "none"}, features <code>${SV.esc(fit.fexpr || "none")}</code>${fit.featStatus === "skip" ? " <strong>(expression not evaluated: only a, a&amp;b, a|b and [a|b] are supported)</strong>" : ""}.</p>`;
      s10 += `<div id="fit-table"></div><h4>Best candidates</h4><div id="fit-cand"></div>`;
      s10 += SV.note("Caveat: this is a configured-resource check, not the scheduler's. It ignores GrpTRESRunMins, licenses, topology and reservations' job access lists, and it compares the job's total CPU count with each node.");
    }
    h += section(10, "Can it fit anywhere?", `scontrol-node · file ${(m.sources["scontrol-node"] || {}).file_id} · ${SV.fmt.ts(SV.capOf("scontrol-node"))} · scontrol-partition`, s10, o(10), o(10));

    // 11 running / finished
    let s11 = "";
    if (j.state === "RUNNING" || j.state === "COMPLETING" || (j.alloc || []).length) {
      s11 += `<p class="small">time used ${cq(j, "time_used_s")} of ${j.time_limit_unlimited ? "∞" : cq(j, "time_limit_s")} · time left ${j.time_left_unlimited ? "∞" : cq(j, "time_left_s")} · start ${cq(j, "start_at")} · end ${cq(j, "end_at")} · nodes ${j.nodes_alloc ? SV.link.nodes(j.nodes_alloc, 30) : cq(j, "nodes_printed")} · gres_detail ${cc(j, "gres_detail")} · whole node ${cc(j, "is_allocation_whole_node")}</p><div id="alloc-table"></div>`;
    }
    if (sa) {
      const st = stepsByRef.get(j.job_ref);
      s11 += `<h4>sacct (window ${SV.esc((D.files || {}).sacct_window || "")}, ${SV.fmt.ts(SV.capOf("sacct"))})</h4>` + SV.kv([["state", pill(sa.state)], ["elapsed", SV.fmt.cell(sa.elapsed_s, "elapsed_s", "sacct_job")], ["exit code / signal", `${SV.fmt.cell(sa.exit_code, "exit_code", "sacct_job")} / ${SV.fmt.cell(sa.exit_signal, "exit_signal", "sacct_job")}`], ["derived exit", `${SV.fmt.cell(sa.derived_exit_code, "derived_exit_code", "sacct_job")} / ${SV.fmt.cell(sa.derived_exit_signal, "derived_exit_signal", "sacct_job")}`], ["planned_s (time waiting as sacct records it)", SV.fmt.cell(sa.planned_s, "planned_s", "sacct_job")], ["wait (start − eligible, site)", sa.wait_s == null ? "—" : SV.fmt.seconds(sa.wait_s)], ["requested memory", SV.fmt.cell(sa.min_memory_bytes, "min_memory_bytes", "sacct_job")], ["steps", st ? `${st.steps} · max_rss ${SV.fmt.bytes(st.max_rss_bytes)} · total_cpu ${SV.fmt.seconds(st.total_cpu_s)} · worst exit ${st.worst_exit_code == null ? "—" : st.worst_exit_code} · <span class="muted">${SV.esc(st.step_states || "")}</span>` : "no step rows"], ["alloc CPUs / nodes", `${SV.fmt.num(sa.alloc_cpu_count)} / ${SV.fmt.num(sa.alloc_node_count)} · ${SV.esc(sa.nodes_printed || "")}`]]);
    }
    if (!s11) s11 = `<p class="muted small">Pending job without allocation; not in the sacct window${SV.has("sacct") ? "" : " (sacct absent)"}.</p>`;
    h += section(11, "Running / finished detail", `${srcC(j)}${sa ? " · sacct" : ""}`, s11, o(11) || j.state === "RUNNING", o(11));

    SV.html("#job-view", h);
    SV.applyTz(SV.$("#job-view"));

    // tables and charts inside the sections
    SV.table("#tres-table", { rows: tresRows, compact: true, limit: null, filters: false, csv: `tres_${j.job_ref}`, columns: [{ key: "src", label: "source" }, { key: "kind", label: "kind" }, { key: "type", label: "tres_type" }, { key: "name", label: "tres_name", nullText: "not set (type has no name)" }, { key: "value", label: "value", num: true, fmt: (v, r) => (r.type === "mem" ? SV.fmt.bytes(v) : SV.fmt.num(v)) }] });
    drawTimeline(j, sa);
    SV.table("#part-table", { rows: partRows, compact: true, limit: null, filters: false, csv: `partitions_${j.job_ref}`, columns: [
      { key: "partition", label: "partition", fmt: "partition" }, { key: "p", label: "tier", num: true, fmt: (p) => (p ? SV.fmt.num(p.priority_tier) : "—") }, { key: "p", label: "job factor", num: true, fmt: (p) => (p ? SV.fmt.num(p.priority_job_factor) : "—") },
      { key: "p", label: "partition normalized", num: true, fmt: (p) => (p && rank.max_partition_job_factor ? SV.fmt.frac(p.priority_job_factor / rank.max_partition_job_factor, 3) : "—"), title: "priority_job_factor ÷ max over partitions (site arithmetic)" },
      { key: "pbp", label: "scontrol priority_by_partition", num: true, fmt: "num", nullText: "no row for this (job, partition)" }, { key: "sprio", label: "sprio priority", num: true, fmt: (s) => (s ? SV.fmt.num(s.priority) : "—") },
      { key: "sprio", label: "rank / eligible", num: true, fmt: (s) => (s ? `${s.rank_in_partition} / ${s.eligible_in_partition}` : "—") }, { key: "sprio", label: "reconstructed (delta)", num: true, fmt: (s) => (s ? `${SV.fmt.num(s.reconstructed)} (${s.delta})` : "—") },
      { key: "partition", label: "explorer", fmt: (v) => `<a href="priority.html#partition=${encodeURIComponent(v)}">open</a>` }] });
    drawWaterfall(j, partRows);
    if (SV.has("sshare")) {
      const urows = (usersByName.get(j.user_name) || []).filter((u) => u.account === j.account || u.assoc_id === j.assoc_id).map((u) => Object.assign({ row: "user" + (u.assoc_id === j.assoc_id ? " (job's assoc)" : ""), name: u.user_name }, u));
      const arow = acctByName.get(j.account); const rows = urows.concat(arow ? [Object.assign({ row: "account", name: arow.account }, arow)] : []);
      SV.table("#fs-table", { rows, compact: true, limit: null, filters: false, csv: `fairshare_${j.job_ref}`, empty: `no sshare row for user ${j.user_name} in account ${j.account}`, columns: [
        { key: "row", label: "row" }, { key: "name", label: "name" }, { key: "assoc_id", label: "assoc_id", num: true, fmt: "num" }, { key: "partition", label: "partition", table: "sshare_share" },
        { key: "shares_raw", label: "shares raw", num: true, table: "sshare_share" }, { key: "shares_normalized", label: "shares norm", num: true, fmt: "frac", table: "sshare_share" },
        { key: "usage_raw", label: "usage raw", num: true, table: "sshare_share" }, { key: "usage_normalized", label: "usage norm", num: true, fmt: "frac", digits: 6, table: "sshare_share" }, { key: "usage_effective", label: "usage effective", num: true, fmt: "frac", digits: 6, table: "sshare_share" },
        { key: "fair_share", label: "fair_share", num: true, fmt: "frac", digits: 6, table: "sshare_share" }, { key: "level_fair_share", label: "level_fair_share", num: true, fmt: (v, r) => (r.level_fair_share_unlimited ? SV.fmt.inf() : v == null ? SV.fmt.nul(SV.nullMeans("sshare_share", "level_fair_share")) : SV.fmt.frac(v, 4)) },
        { key: "pending", label: "pending", num: true, fmt: (v) => SV.fmt.num(v || 0) }, { key: "running", label: "running", num: true, fmt: (v) => SV.fmt.num(v || 0) }] });
    }
    renderQos(j, partRows, req);
    SV.table("#dep-table", { rows: (j.deps || []), compact: true, limit: null, filters: false, csv: `deps_${j.job_ref}`, empty: "no dependency items", columns: [
      { key: "type", label: "type" }, { key: "target", label: "target job", fmt: (v) => (v ? SV.link.job(v) : SV.fmt.nul("not applicable (singleton)")) }, { key: "all_tasks", label: "all tasks", fmt: "bool" },
      { key: "target_state", label: "target state now", fmt: (v) => (v ? pill(v) : "<em>absent from squeue</em>") }, { key: "target_reason", label: "target reason" }, { key: "state", label: "dep_state" }, { key: "delay_s", label: "delay", fmt: "seconds", num: true }] });
    if (fit && SV.has("scontrol-node")) {
      SV.table("#fit-table", { rows: fit.partitions, compact: true, limit: null, filters: false, csv: `fit_${j.job_ref}`, columns: [
        { key: "partition", label: "partition", fmt: "partition" }, { key: "candidates", label: "nodes in partition", num: true, fmt: "num" }, { key: "fits_configured", label: "fit configured CPUs/mem/GPU/features", num: true, fmt: "num" },
        { key: "available", label: "…and not DOWN/DRAIN/NOT_RESPONDING/RESERVED", num: true, fmt: "num" }, { key: "free_now", label: "…and enough free CPUs/mem/GPUs now", num: true, fmt: "num" }, { key: "feat_unevaluated", label: "features not evaluated", num: true, fmt: "num" }] });
      SV.table("#fit-cand", { rows: fit.candidates.slice(0, 10), compact: true, limit: null, filters: false, csv: false, columns: [
        { key: "node", label: "node", fmt: "node" }, { key: "partition", label: "partition" }, { key: "stage", label: "result" }, { key: "free_cpus", label: "free CPUs", num: true, fmt: "num" }, { key: "flags", label: "flags" }, { key: "missing", label: "what is missing", wrap: true, fmt: (v) => (v ? SV.esc(v) : "<strong>fits now</strong>") }] });
    }
    if ((j.alloc || []).length) {
      SV.table("#alloc-table", { rows: j.alloc.map((a) => { const n = nodeByName.get(a[0]) || {}; return { node: a[0], cpus: a[1], mem: a[2], cpu_used: a[3], mem_used: a[4], state: n.state, flags: (n.state_flags || []).join("+"), load: n.cpu_load, free_mem: n.free_memory_bytes }; }), compact: true, limit: null, csv: `alloc_${j.job_ref}`, columns: [
        { key: "node", label: "node", fmt: "node" }, { key: "cpus", label: "CPUs allocated", num: true, fmt: "num" }, { key: "cpu_used", label: "CPUs used", num: true, fmt: "num" }, { key: "mem", label: "memory allocated", num: true, fmt: "bytes" }, { key: "mem_used", label: "memory used", num: true, fmt: "bytes" },
        { key: "state", label: "node state", fmt: (v) => pill(v) }, { key: "flags", label: "flags" }, { key: "load", label: "CPULoad", num: true, fmt: "num" }, { key: "free_mem", label: "node FreeMem", num: true, fmt: "bytes" }] });
    }
    // open the evidence sections
    for (const n of ev.open) { const el = SV.$(`#sec-${n}`); if (el) el.open = true; }
    const first = SV.$(".isec.opened"); if (first && location.hash.includes("job_ref")) first.scrollIntoView({ block: "nearest" });
  }

  function drawTimeline(j, sa) {
    const el = SV.$("#tl-chart"); if (!el) return;
    const pts = [];
    const add = (label, e, src) => { if (e != null) pts.push({ label, e, src }); };
    add("submit", j.submit_at, "squeue"); add("eligible", j.eligible_at, "squeue"); add("accrue", j.accrue_at, "squeue");
    add("last sched eval", j.sc_last_sched_eval_at != null ? j.sc_last_sched_eval_at : j.last_sched_eval_at, j.sc_last_sched_eval_at != null ? "scontrol" : "squeue");
    add("squeue capture", capQ, "squeue");
    if (j.state === "PENDING") { add("est. start (scontrol)", j.sc_start_at, "scontrol"); if (j.sc_start_at != null && j.time_limit_s != null) add("time limit end (est.)", j.sc_start_at + j.time_limit_s, "site"); }
    else { add("start", j.start_at, "squeue"); if (j.start_at != null && j.time_limit_s != null && !j.time_limit_unlimited) add("time limit end", j.start_at + j.time_limit_s, "site"); add("end", j.end_at, "squeue"); }
    if (sa) { add("sacct start", sa.start_at, "sacct"); add("sacct end", sa.end_at, "sacct"); }
    const text = [];
    if (j.state === "PENDING") text.push(`waiting since eligible: ${j.eligible_wait_s != null ? SV.fmt.seconds(j.eligible_wait_s) + (j.eligible_in_future ? " (eligible_at is still in the future)" : "") : "— (eligible_at not set)"} · since submit: ${SV.fmt.seconds(j.pending_s)} (squeue PendingTime), both against the squeue capture${j.sc_start_at != null ? `; Slurm's start estimate is ${SV.fmt.ago(Math.abs(j.sc_start_at - capQ))} ${j.sc_start_at >= capQ ? "after" : "before"} the capture` : "; no start estimate (scontrol start_at NULL)"}`);
    else text.push(`time used ${SV.fmt.seconds(j.time_used_s)} of ${j.time_limit_unlimited ? "∞" : SV.fmt.seconds(j.time_limit_s)}`);
    SV.html("#tl-text", `<p class="small">${text.join(". ")}.</p><div id="tl-table"></div>`);
    SV.table("#tl-table", { rows: pts, compact: true, limit: null, filters: false, csv: false, columns: [{ key: "label", label: "marker" }, { key: "e", label: "time", fmt: "ts" }, { key: "e", label: "relative to squeue capture", fmt: (v) => (v === capQ ? "0" : (v > capQ ? "+" : "−") + SV.fmt.ago(Math.abs(v - capQ))) }, { key: "src", label: "source" }] });
    if (!pts.length) { SV.emptyChart(el, "no timestamps"); return; }
    const t = SV.theme();
    const colors = { squeue: t.series[0], scontrol: t.series[1], sacct: t.series[2], site: SV.pal.gray };
    SV.plot(el, [{ type: "scatter", mode: "markers+text", x: pts.map((p) => SV.tsAxis(p.e)), y: pts.map(() => 0), text: pts.map((p) => p.label), textposition: pts.map((p, i) => (i % 2 ? "bottom center" : "top center")), marker: { size: 10, color: pts.map((p) => colors[p.src]), line: { width: 2, color: t.surface } }, hovertemplate: "%{text}<br>%{x}<extra></extra>" }],
      { height: 200, margin: { l: 20, r: 20, t: 30, b: 40 }, title: `Timeline (${SV.tzLabel()})`, yaxis: { visible: false, range: [-1, 1] }, xaxis: { type: "date", showgrid: true }, showlegend: false, shapes: [{ type: "line", x0: SV.tsAxis(capQ), x1: SV.tsAxis(capQ), y0: -1, y1: 1, line: { color: t.axis, width: 1, dash: "dot" } }] });
  }

  function drawWaterfall(j, partRows) {
    const el = SV.$("#waterfall"); if (!el) return;
    const rows = partRows.filter((r) => r.sprio);
    if (!rows.length) { el.remove(); return; }
    const t = SV.theme(); const traces = [];
    for (const f of SV.factorOrder) {
      const vals = rows.map((r) => r.sprio[f + "_weighted"] || 0);
      if (!vals.some((v) => v)) continue;
      traces.push({ type: "bar", orientation: "h", name: f, y: rows.map((r) => r.partition), x: vals, marker: { color: SV.factorColor(f), line: SV.barLine() }, customdata: rows.map((r) => r.sprio[f + "_normalized"]), hovertemplate: `${f}: %{x:,} (normalized %{customdata:.4f})<extra></extra>` });
    }
    if (rows.some((r) => r.sprio.nice)) traces.push({ type: "bar", orientation: "h", name: "nice (negative)", y: rows.map((r) => r.partition), x: rows.map((r) => -(r.sprio.nice || 0)), marker: { color: t.nice, line: SV.barLine() }, hovertemplate: "nice: %{x:,}<extra></extra>" });
    SV.plot(el, traces, { barmode: "relative", height: 80 + 40 * rows.length, title: `Weighted factors per listed partition (sprio ${SV.tsText(SV.capOf("sprio"))}); bar total = priority`, margin: { l: 10 }, yaxis: { type: "category", automargin: true }, xaxis: { title: "weighted priority units" }, legend: { y: -0.5 } });
  }

  function renderQos(j, partRows, req) {
    const el = SV.$("#qos-sec"); if (!el) return;
    if (!SV.has("sacctmgr-qos")) { el.innerHTML = SV.absent("sacctmgr-qos"); return; }
    let h = "";
    const qosNames = SV.uniq([j.qos].concat(partRows.map((r) => r.effq.eff), partRows.map((r) => (r.p ? r.p.qos : null))).filter(Boolean));
    h += `<div id="qos-eff"></div>`;
    for (const qn of qosNames) {
      const q = qosByName.get(qn); if (!q) { h += SV.note(`QOS ${SV.esc(qn)} not in sacctmgr show qos`); continue; }
      const roles = [];
      if (qn === j.qos) roles.push("job QOS");
      for (const r of partRows) { if (r.p && r.p.qos === qn) roles.push(`partition QOS of ${r.partition}`); if (r.effq.eff === qn) roles.push(`<strong>effective for ${r.partition}</strong>`); }
      h += `<h4>${SV.link.qos(qn)} <span class="muted small">${SV.uniq(roles).join(" · ")}</span></h4>`;
      h += `<p class="small">flags ${(q.flags || []).length ? q.flags.map((f) => `<span class="badge">${SV.esc(f)}</span>`).join(" ") : "none"} · priority ${SV.fmt.cell(q.priority, "priority", "sacctmgr_qos")}${q.qos_normalized != null ? ` (normalized ${SV.fmt.frac(q.qos_normalized, 3)})` : ""} · max_wall ${SV.fmt.cell(q.max_wall_s, "max_wall_s", "sacctmgr_qos")} · max_jobs_per_user ${SV.fmt.cell(q.max_jobs_per_user, "max_jobs_per_user", "sacctmgr_qos")} · max_submit_jobs_per_user ${SV.fmt.cell(q.max_submit_jobs_per_user, "max_submit_jobs_per_user", "sacctmgr_qos")} · grp_jobs ${SV.fmt.cell(q.grp_jobs, "grp_jobs", "sacctmgr_qos")} · usage_factor ${SV.fmt.cell(q.usage_factor, "usage_factor", "sacctmgr_qos")} · preempt_mode ${SV.fmt.list(q.preempt_mode)}</p>`;
      const uj = userQosJobs.get(`${j.user_name}|${qn}`) || {};
      if (q.max_jobs_per_user != null) h += `<p class="small">max_jobs_per_user ${q.max_jobs_per_user === "inf" ? "∞" : q.max_jobs_per_user}: user has ${uj.running || 0} running, ${uj.pending || 0} pending in this QOS scope ${q.max_jobs_per_user !== "inf" ? meterRow(uj.running || 0, j.state === "PENDING" ? 1 : 0, q.max_jobs_per_user) : ""}</p>`;
      const lims = (q.tres_limits || []).map((l) => {
        const key = `${l.tres_type}|${l.tres_name || ""}`;
        const u = l.limit === "MaxTRESPerUser" ? (usageAll.get(usageKey(j.user_name, qn, l.tres_type, l.tres_name)) || {}) : l.limit === "GrpTRES" ? (qosUsage.get(`${qn}|${key}`) || {}) : {};
        const r = j.state === "PENDING" ? (req[key] || 0) : 0;
        return { limit: l.limit, tres: l.tres_type + (l.tres_name ? "/" + l.tres_name : ""), type: l.tres_type, value: l.value, used: u.used, jobs: u.jobs, req: r, sum: (u.used || 0) + r, scope: l.limit === "MaxTRESPerUser" ? `user ${j.user_name}` : l.limit === "GrpTRES" ? "all users" : "per job" };
      });
      h += `<div id="qos-lim-${SV.esc(qn).replace(/[^a-zA-Z0-9_-]/g, "_")}" data-qos="${SV.esc(qn)}"></div>`;
      el._lims = el._lims || {}; el._lims[qn] = lims;
    }
    // association rows
    const a = assocById.get(j.assoc_id), ac = assocCounts[j.assoc_id] || {};
    const pa = assoc.find((x) => x.account === j.account && x.user_name == null), pc = acctCounts[j.account] || {};
    h += `<h4>Association limits (sacctmgr show assoc) vs squeue counts</h4><div id="assoc-table"></div>`;
    el.innerHTML = h;
    const effRows = partRows.map((r) => ({ partition: r.partition, job_qos: j.qos, part_qos: r.p ? r.p.qos : null, eff: r.effq.eff, why: r.effq.why }));
    SV.table("#qos-eff", { rows: effRows, compact: true, limit: null, filters: false, csv: false, columns: [{ key: "partition", label: "partition", fmt: "partition" }, { key: "job_qos", label: "job QOS", fmt: "qos" }, { key: "part_qos", label: "partition QOS", fmt: (v) => (v == null ? SV.fmt.nul("not set (partition has no QOS)") : SV.link.qos(v)) }, { key: "eff", label: "effective for limits (§6.4)", fmt: "qos" }, { key: "why", label: "rule" }] });
    for (const qn in el._lims) {
      const tgt = el.querySelector(`[data-qos="${qn.replace(/"/g, '\\"')}"]`);
      const f = (r, v) => (r.type === "mem" ? SV.fmt.bytes(v) : SV.fmt.num(v));
      SV.table(tgt, { rows: el._lims[qn], compact: true, limit: null, filters: false, csv: `qos_limits_${j.job_ref}`, empty: "no TRES limits on this QOS", rowClass: (r) => (r.value != null && r.sum > r.value && r.limit !== "MaxTRESPerJob" ? "over" : ""), columns: [
        { key: "limit", label: "limit" }, { key: "tres", label: "TRES" }, { key: "value", label: "limit value", num: true, fmt: (v, r) => f(r, v) }, { key: "scope", label: "usage scope" },
        { key: "used", label: "running usage now", num: true, fmt: (v, r) => (r.limit === "MaxTRESPerJob" ? "—" : f(r, v || 0)) }, { key: "jobs", label: "jobs", num: true, fmt: (v, r) => (r.limit === "MaxTRESPerJob" ? "—" : SV.fmt.num(v || 0)) },
        { key: "req", label: "this job's request", num: true, fmt: (v, r) => f(r, v) }, { key: "sum", label: "usage + request", num: true, fmt: (v, r) => (r.limit === "MaxTRESPerJob" ? f(r, r.req) : f(r, v)) },
        { key: "sum", label: "vs limit", fmt: (v, r) => (r.limit === "MaxTRESPerJob" ? meterRow(r.req, 0, r.value) : meterRow(r.used || 0, r.req, r.value)) }] });
    }
    const arows = [];
    if (a) arows.push({ level: "user association", assoc_id: a.assoc_id, who: `${a.user_name || ""} / ${a.account}${a.partition ? " / " + a.partition : ""}`, lim: a.lim || {}, tres: a.tres_limits || [], running: ac.running || 0, pending: ac.pending || 0, submitted: ac.submitted || 0 });
    if (pa) arows.push({ level: "account association", assoc_id: pa.assoc_id, who: pa.account, lim: pa.lim || {}, tres: pa.tres_limits || [], running: pc.running || 0, pending: pc.pending || 0, submitted: (pc.running || 0) + (pc.pending || 0) });
    const L = (v) => (v == null ? SV.fmt.nul("not set") : v === "inf" ? SV.fmt.inf() : SV.fmt.num(v));
    SV.table("#assoc-table", { rows: arows, compact: true, limit: null, filters: false, csv: false, empty: SV.has("sacctmgr-assoc") ? `assoc_id ${j.assoc_id} not in sacctmgr show assoc` : "sacctmgr-assoc absent", columns: [
      { key: "level", label: "level" }, { key: "assoc_id", label: "assoc_id", num: true }, { key: "who", label: "association" },
      { key: "lim", label: "grp_jobs", num: true, fmt: (l, r) => `${L(l.grp_jobs)} ${typeof l.grp_jobs === "number" ? meterRow(r.running, 0, l.grp_jobs) : ""}` }, { key: "lim", label: "max_jobs", num: true, fmt: (l, r) => `${L(l.max_jobs)} ${typeof l.max_jobs === "number" ? meterRow(r.running, 0, l.max_jobs) : ""}` },
      { key: "lim", label: "max_submit_jobs", num: true, fmt: (l, r) => `${L(l.max_submit_jobs)} ${typeof l.max_submit_jobs === "number" ? meterRow(r.submitted, 0, l.max_submit_jobs) : ""}` }, { key: "lim", label: "max_wall", num: true, fmt: (l) => (l.max_wall_s == null ? SV.fmt.nul("not set") : l.max_wall_s === "inf" ? SV.fmt.inf() : SV.fmt.seconds(l.max_wall_s)) },
      { key: "tres", label: "GrpTRES", fmt: (t) => (t.length ? t.map((x) => `${x.limit} ${x.tres_type}${x.tres_name ? "/" + x.tres_name : ""}=${x.value}`).join("; ") : "—") },
      { key: "running", label: "running", num: true, fmt: "num" }, { key: "pending", label: "pending", num: true, fmt: "num" }, { key: "submitted", label: "submitted (in squeue)", num: true, fmt: "num" }] });
  }

  SV.onTz(() => { const h = SV.hash.get(); if (h.job_ref && byRef.has(h.job_ref)) show(byRef.get(h.job_ref)); });
  SV.redrawOnTheme(() => { const h = SV.hash.get(); if (h.job_ref && byRef.has(h.job_ref)) show(byRef.get(h.job_ref)); });
  if (!SV.has("squeue")) { SV.html("#job-view", SV.absent("squeue")); return; }
  fromHash();
});
