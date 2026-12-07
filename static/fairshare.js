/* Fair Share & Accounts: Fair Tree explanation, account treemap of usage_raw, account table, users of the selected
   account (scatter + table), fair_share histograms for users with pending jobs, sprio-vs-sshare check. */
document.addEventListener("DOMContentLoaded", () => {
  const D = SLURMSNAP, m = SV.m, A = D.sshare_accounts || {}, accounts = A.rows || [], users = D.sshare_users || [], sprio = D.sprio || [];
  const pin = new Map(((D.config || {}).pinned || []).map((p) => [p.key, p]));
  SV.html("#explain-body", `<p class="small">Fair Tree ranks the tree level by level: at each level, every sibling's <code>level_fair_share</code> = normalized shares ÷ effective usage at that level (<code>inf</code> when the sibling has no usage), and siblings are ordered by it. A user's <code>fair_share</code> is its position in that global ordering, scaled into [0, 1]: the best-placed user gets 1.0. <code>usage_raw</code> is in billing-TRES-seconds and decays with PriorityDecayHalfLife = <code>${SV.esc((pin.get("PriorityDecayHalfLife") || {}).value_printed || "?")}</code>; FairShareDampeningFactor = <code>${SV.esc((pin.get("FairShareDampeningFactor") || {}).value_printed || "?")}</code>. The weighted factor in sprio is <code>fair_share × PriorityWeightFairShare</code> (${SV.fmt.num((m.weights || {}).fair_share)}). Source: sshare ${SV.has("sshare") ? `file ${(m.sources.sshare || {}).file_id}, ${SV.fmt.ts(SV.capOf("sshare"))}` : "absent"}.</p>`);
  if (!SV.has("sshare")) { SV.$$(".card:not(.explain)").forEach((c) => (c.innerHTML = SV.absent("sshare"))); return; }
  const depth1 = accounts.filter((a) => a.depth === 1);
  const total = A.total_usage_raw_depth1 || SV.sum(depth1, (a) => a.usage_raw) || 1;
  const byAcct = SV.by(users, (u) => u.account);
  const state = SV.hash.get();
  const tresOf = (a, kind, type, name) => { const r = (a.tres || []).find((t) => t[0] === kind && t[1] === type && (name === undefined || t[2] === name)); return r ? r[3] : null; };

  function drawTreemap() {
    const t = SV.theme();
    const rows = depth1.filter((a) => (a.usage_raw || 0) > 0);
    if (!rows.length) { SV.emptyChart("#chart-treemap", "no account has usage"); return; }
    const other = depth1.filter((a) => !(a.usage_raw > 0));
    const seq = SV.pal.seq;
    const el = SV.plot("#chart-treemap", [{ type: "treemap", labels: rows.map((a) => a.account), parents: rows.map(() => ""), values: rows.map((a) => a.usage_raw), text: rows.map((a) => `${(100 * a.usage_raw / total).toFixed(1)} %`), textinfo: "label+text", marker: { colors: rows.map((a) => a.usage_raw), colorscale: seq.map((c, i) => [i / (seq.length - 1), c]), showscale: false, line: { width: 2, color: t.surface } }, hovertemplate: "%{label}<br>usage_raw %{value:,}<br>%{text} of root usage_raw<extra></extra>", tiling: { pad: 2 } }], { height: 440, title: `usage_raw by depth-1 account (${rows.length} with usage, ${other.length} without) · sshare ${SV.tsText(SV.capOf("sshare"))}`, margin: { l: 4, r: 4, t: 36, b: 4 } });
    el.removeAllListeners && el.removeAllListeners("plotly_click");
    el.on("plotly_click", (ev) => { const p = ev.points && ev.points[0]; if (p) SV.hash.set({ account: p.label }); });
  }
  const acctRows = accounts.map((a) => Object.assign({}, a, { share: a.depth === 1 ? (a.usage_raw || 0) / total : null, run_cpu: tresOf(a, "tres_run_mins", "cpu"), run_gpu: tresOf(a, "tres_run_mins", "gres", "gpu"), run_mem: tresOf(a, "tres_run_mins", "mem") }));
  const S = "sshare_share";
  SV.table("#table-accounts", { rows: acctRows, limit: 100, csv: "sshare_accounts", hashKey: "tbl.accounts", sort: { key: "usage_raw", desc: true }, onRow: (r) => SV.hash.set({ account: r.account }), columns: [
    { key: "account", label: "account", fmt: (v, r) => `<a href="#account=${encodeURIComponent(v)}">${SV.esc(v)}</a>${r.depth === 0 ? ' <span class="muted">(root)</span>' : ""}` }, { key: "parent_account", label: "parent", table: S }, { key: "shares_raw", label: "shares raw", num: true, table: S }, { key: "shares_normalized", label: "shares norm", num: true, fmt: "frac", table: S },
    { key: "usage_raw", label: "usage raw", num: true, table: S }, { key: "share", label: "share of root usage", num: true, fmt: "pct", nullText: "not applicable (depth ≠ 1)" }, { key: "usage_normalized", label: "usage norm", num: true, fmt: "frac", digits: 6, table: S }, { key: "usage_effective", label: "usage effective", num: true, fmt: "frac", digits: 6, table: S },
    { key: "level_fair_share", label: "level FS", num: true, fmt: (v, r) => (r.level_fair_share_unlimited ? SV.fmt.inf() : v == null ? SV.fmt.nul(SV.nullMeans(S, "level_fair_share")) : SV.fmt.frac(v, 3)) }, { key: "users", label: "users", num: true, fmt: "num" }, { key: "users_with_usage", label: "users with usage", num: true, fmt: "num" },
    { key: "pending", label: "pending", num: true, fmt: "num" }, { key: "running", label: "running", num: true, fmt: "num" }, { key: "run_cpu", label: "TRESRunMins cpu", num: true, fmt: "num", nullText: "no cpu item" }, { key: "run_gpu", label: "TRESRunMins gpu", num: true, fmt: "num", nullText: "no gpu item" }, { key: "run_mem", label: "TRESRunMins mem", num: true, fmt: "num", nullText: "no mem item" }] });
  SV.$("#table-accounts").insertAdjacentHTML("afterend", `<p class="muted small">Configured shares of every account and user, level by level: <a href="shares.html">Association Shares</a>.</p>`);

  const wFS = (m.weights || {}).fair_share;
  SV.html("#users-help-body", `
    <p><strong>What each dot is.</strong> One user in this account, as sshare reports them. Hover a dot for the name, its numbers and its pending and running job counts; click a dot to highlight that user and the matching row in the table below. The orange dot is the highlighted user.</p>
    <p><strong>Left to right: how much of the cluster this user has used lately</strong> (<code>usage_effective</code>). It is the user's share of all the recent work done on the cluster, where "recent" means usage decays with a half-life of ${(pin.get("PriorityDecayHalfLife") || {}).value_s ? `${+((pin.get("PriorityDecayHalfLife").value_s) / 86400).toFixed(1)} days` : SV.esc((pin.get("PriorityDecayHalfLife") || {}).value_printed || "?")}, so work done one half-life ago counts half as much as work done now. The scale is logarithmic: each gridline is ten times the previous one. "1n" (one billionth) at the far left is effectively "used nothing"; "0.01" means about 1 % of everything the cluster did recently. The scale is logarithmic so that both tiny and heavy users stay visible.</p>
    <p><strong>Bottom to top: the fair-share factor Slurm gives the user in return</strong> (<code>fair_share</code>, between 0 and 1). Slurm's Fair Tree algorithm lines up every user on the cluster from "has used the most relative to their share" to "has used the least", and this number is the user's position in that line: 1.0 is the best place, 0 the worst. Higher is better for the user's pending jobs. Users with no usage at all share the same top value for their account, which is why several dots stack vertically at the far left.</p>
    <p><strong>What it means for job priority.</strong> The factor is multiplied by this cluster's <code>PriorityWeightFairShare</code> = ${SV.fmt.num(wFS)}. A difference of 0.01 between two users is therefore worth ${SV.fmt.num(Math.round((wFS || 0) * 0.01))} priority points. The downward staircase is expected: the more a user has consumed, the lower their factor, so heavy users wait behind light users at the same partition, QOS and age.</p>
    <p><strong>Why the dots sit in a narrow band.</strong> The ranking is over all ${SV.fmt.num(users.length)} user associations on the cluster, not just this account, so one account's users occupy a slice of it. Compare the spread within the band, not its distance from 0 or 1: the whole band is a slice of the cluster-wide ranking.</p>
    <p class="muted">Source: sshare ${SV.has("sshare") ? SV.fmt.ts(SV.capOf("sshare")) : ""}. The pending and running counts come from squeue; everything else is Slurm's own output, not the site's arithmetic.</p>`);
  SV.$("#users-help-btn").addEventListener("click", () => { const d = SV.$("#users-help"); d.open = !d.open; SV.$("#users-help-btn").setAttribute("aria-expanded", String(d.open)); if (d.open) d.scrollIntoView({ block: "nearest" }); });
  // squeue jobs per user × listed partition × job QOS (built at build time), for the "users with jobs in …" filters
  const UJ = D.derived_user_jobs || [];
  const ujByUser = SV.by(UJ, (r) => r.u);
  const partNames = SV.sortBy(SV.uniq(UJ.map((r) => r.p)), (x) => x), qosNames = SV.sortBy(SV.uniq(UJ.map((r) => r.q).filter(Boolean)), (x) => x);
  const partJobs = new Map(), qosJobs = new Map();
  for (const r of UJ) { partJobs.set(r.p, (partJobs.get(r.p) || 0) + r.f[0]); if (r.q) qosJobs.set(r.q, (qosJobs.get(r.q) || 0) + r.f[0]); }
  const splitList = (v) => (v ? String(v).split(",").map((x) => x.trim()).filter(Boolean) : []);
  const picks = {};
  const mkPick = (id, key, values, placeholder) => { picks[key] = SV.multiPick(id, { values, selected: splitList(SV.hash.get()[key]), placeholder, onChange: (sel) => { SV.hash.update({ [key]: sel.join(",") }); drawUsers(); } }); };
  mkPick("#uf-partition", "fp", SV.sortBy(partNames, (p) => -(partJobs.get(p) || 0)).map((p) => ({ v: p, label: `${partJobs.get(p) || 0} jobs` })), "any partition");
  mkPick("#uf-qos", "fq", SV.sortBy(qosNames, (q) => -(qosJobs.get(q) || 0)).map((q) => ({ v: q, label: `${qosJobs.get(q) || 0} jobs` })), "any QOS");
  mkPick("#uf-names", "fu", SV.sortBy(SV.uniq(users.map((u) => u.user_name)), (x) => x).map((u) => ({ v: u, label: (ujByUser.get(u) || []).length ? `${SV.sum(ujByUser.get(u), (r) => r.f[0])} jobs` : "" })), "any user");
  // per-user measures over the counted jobs: index into the f/w vectors of derived_user_jobs
  const GiB = 1073741824;
  const MEASURES = {
    fair_share: { label: "Fair-share factor (sshare fair_share), 0 worst – 1 best ↑", short: "fair_share", get: (u, a) => u.fair_share, fmt: (v) => SV.fmt.frac(v, 4) },
    jobs: { label: "Jobs counted (squeue)", short: "jobs", get: (u, a) => a[0], fmt: (v) => SV.fmt.num(Math.round(v)) },
    cpus: { label: "CPUs requested, sum over counted jobs", short: "CPUs", get: (u, a) => a[1], fmt: (v) => SV.fmt.num(Math.round(v)) },
    mem: { label: "Memory requested, sum over counted jobs (GiB; squeue MinMemory × nodes)", short: "memory GiB", get: (u, a) => a[2] / GiB, fmt: (v) => SV.fmt.num(v, 1) },
    gpus: { label: "GPUs requested (gres/gpu), sum over counted jobs", short: "GPUs", get: (u, a) => a[3], fmt: (v) => SV.fmt.num(Math.round(v)) },
    nodes: { label: "Nodes requested, sum over counted jobs", short: "nodes", get: (u, a) => a[4], fmt: (v) => SV.fmt.num(Math.round(v)) },
    tl_sum: { label: "Job length: time limit summed over counted jobs (hours; unlimited counts 0)", short: "limit hours (sum)", get: (u, a) => a[5] / 3600, fmt: (v) => SV.fmt.num(v, 1) },
    tl_mean: { label: "Job length: mean time limit of counted jobs (hours)", short: "limit hours (mean)", get: (u, a) => (a[0] ? a[5] / 3600 / a[0] : 0), fmt: (v) => SV.fmt.num(v, 1) },
    cpu_h: { label: "CPU·hours requested: Σ CPUs × time limit", short: "CPU·h", get: (u, a) => a[6], fmt: (v) => SV.fmt.num(Math.round(v)) },
    vol: { label: "Length × CPUs × memory requested: Σ time limit (h) × CPUs × GiB", short: "CPU·GiB·h", get: (u, a) => a[7], fmt: (v) => SV.fmt.num(Math.round(v)) },
    pending_h: { label: "Pending time, summed over counted pending jobs (hours)", short: "pending hours", get: (u, a) => a[8] / 3600, fmt: (v) => SV.fmt.num(v, 1) },
  };
  SV.$("#uf-y").innerHTML = Object.entries(MEASURES).map(([k, m]) => `<option value="${k}">${SV.esc(m.short)}</option>`).join("");
  const uf = { partition: [], qos: [], names: [], jobs: "", view: "both", y: "fair_share", logy: false };
  const readUf = () => { const h = SV.hash.get(); uf.partition = splitList(h.fp); uf.qos = splitList(h.fq); uf.names = splitList(h.fu); uf.jobs = h.fj || ""; uf.view = h.fv || "both"; uf.y = MEASURES[h.fy] ? h.fy : "fair_share"; uf.logy = h.fl === "1";
    picks.fp.set(uf.partition, true); picks.fq.set(uf.qos, true); picks.fu.set(uf.names, true); SV.$("#uf-jobs").value = uf.jobs; SV.$("#uf-view").value = uf.view; SV.$("#uf-y").value = uf.y; SV.$("#uf-logy").checked = uf.logy; };
  // one plain (non-wildcard) partition selected -> full job values; otherwise per-partition-weighted values so a job listing several partitions counts once
  const onePart = () => (uf.partition.length === 1 && !uf.partition[0].includes("*"));
  SV.$("#uf-jobs").addEventListener("change", () => { SV.hash.update({ fj: SV.$("#uf-jobs").value }); drawUsers(); });
  SV.$("#uf-view").addEventListener("change", () => { const v = SV.$("#uf-view").value; SV.hash.update({ fv: v === "both" ? "" : v }); drawUsers(); });
  SV.$("#uf-y").addEventListener("change", () => { const v = SV.$("#uf-y").value; SV.hash.update({ fy: v === "fair_share" ? "" : v }); drawUsers(); });
  SV.$("#uf-logy").addEventListener("change", () => { SV.hash.update({ fl: SV.$("#uf-logy").checked ? "1" : "" }); drawUsers(); });
  const stateOk = (r, view) => (view === "running" ? r.s === "RUNNING" : view === "pending" ? r.s === "PENDING" : true);
  // a user passes when one squeue job of theirs matches partition, QOS and state together
  const userHasJobs = (u, kind, parts, qoss) => (ujByUser.get(u.user_name) || []).some((r) => SV.multiMatch(parts, r.p) && SV.multiMatch(qoss, r.q) && (kind === "pending" ? r.s === "PENDING" : kind === "running" ? r.s === "RUNNING" : true));
  // aggregate vector over the counted jobs of a user
  const aggFor = (u) => { const out = new Array(10).fill(0); const full = onePart(); for (const r of ujByUser.get(u.user_name) || []) { if (!SV.multiMatch(uf.partition, r.p) || !SV.multiMatch(uf.qos, r.q) || !stateOk(r, uf.view)) continue; const v = full ? r.f : r.w; for (let i = 0; i < 10; i++) out[i] += v[i] || 0; } return out; };
  let scatterFor = null;
  function drawUsers() {
    const h = SV.hash.get(); let acct = h.account; const user = h.user;
    readUf();
    if (!acct && user) { const u = users.find((x) => x.user_name === user); if (u) acct = u.account; }
    if (!acct) acct = SV.sortBy(depth1, (a) => a.usage_raw || 0, true)[0] && SV.sortBy(depth1, (a) => a.usage_raw || 0, true)[0].account;
    const usAll = byAcct.get(acct) || [];
    const us = usAll.filter((u) => SV.multiMatch(uf.names, u.user_name) && ((!uf.partition.length && !uf.qos.length && !uf.jobs) || userHasJobs(u, uf.jobs || "any", uf.partition, uf.qos)));
    const ftxt = [uf.partition.length ? `with jobs in ${uf.partition.join(" | ")}` : "", uf.qos.length ? `with QOS ${uf.qos.join(" | ")}` : "", uf.names.length ? `named ${uf.names.join(" | ")}` : "", uf.jobs ? `with ${uf.jobs === "any" ? "any" : uf.jobs} jobs` : ""].filter(Boolean).join(", ");
    SV.html("#users-title", `Users of ${SV.esc(acct || "—")}${ftxt ? " " + SV.esc(ftxt) : ""} (${us.length}${us.length !== usAll.length ? ` of ${usAll.length}` : ""} rows${user ? `; highlighted: ${SV.esc(user)}` : ""})`);
    if (user && !us.some((u) => u.user_name === user) && usAll.some((u) => u.user_name === user)) SV.html("#users-title", SV.$("#users-title").innerHTML + ` <span class="badge hl" title="the highlighted user is excluded by the filters above">${SV.esc(user)} filtered out</span>`);
    SV.$$("#table-accounts tbody tr").forEach((tr) => tr.classList.toggle("selected", tr.firstElementChild && tr.firstElementChild.textContent.trim().startsWith(acct || "\u0000")));
    scatterFor = (rowsShown) => {
    const t = SV.theme();
    const M = MEASURES[uf.y];
    const viewTxt = uf.view === "both" ? "running and pending" : "only " + uf.view;
    const withAgg = rowsShown.map((u) => { const a = aggFor(u); return Object.assign({}, u, { _a: a, _y: M.get(u, a), _n: a[0] }); });
    const pts = withAgg.filter((u) => u._y != null && (!uf.logy || u._y > 0));
    const hlRows = pts.filter((u) => u.user_name === user), rest = pts.filter((u) => u.user_name !== user);
    const mk = (g, hl) => ({ type: "scatter", mode: hl ? "markers+text" : "markers", name: hl ? `highlighted: ${user}` : "users", x: g.map((u) => Math.max(u.usage_effective || 0, 1e-9)), y: g.map((u) => u._y),
      text: hl ? g.map((u) => u.user_name + (u.partition ? " @" + u.partition : "")) : undefined, textposition: "top right", textfont: { size: 11, color: t.ink },
      marker: { size: g.map((u) => (hl ? 16 : 7) + Math.sqrt(u._n || 0) * 2.5), color: hl ? t.series[1] : t.series[0], line: { width: hl ? 3 : 2, color: hl ? t.ink : t.surface }, opacity: hl ? 1 : 0.75, symbol: hl ? "diamond" : "circle" },
      customdata: g.map((u) => [u.user_name, u.pending || 0, u.running || 0, u.partition ? " @" + u.partition : "", M.fmt(u._y), SV.fmt.frac(u.fair_share, 4), Math.round(u._n), SV.fmt.num(Math.round(u._a[1])), SV.fmt.num(u._a[2] / GiB, 1), SV.fmt.num(Math.round(u._a[3]))]),
      hovertemplate: `%{customdata[0]}%{customdata[3]}<br>${M.short}: %{customdata[4]} · fair_share %{customdata[5]} · usage_effective %{x:.3g}<br>jobs counted %{customdata[6]} (${viewTxt}): %{customdata[7]} CPUs · %{customdata[8]} GiB · %{customdata[9]} GPUs<br>pending %{customdata[1]} · running %{customdata[2]} (all partitions)<extra></extra>` });
    if (!pts.length) SV.emptyChart("#chart-users", "no user rows with fair_share");
    else {
      const traces = [mk(rest, false)];
      if (hlRows.length) traces.push(mk(hlRows, true)); // drawn last, so it sits on top of the crowd
      const annotations = hlRows.slice(0, 1).map((u) => ({ x: Math.log10(Math.max(u.usage_effective || 0, 1e-9)), y: uf.logy ? Math.log10(u._y) : u._y, text: `${SV.esc(u.user_name)}: ${M.short} ${M.fmt(u._y)}, usage ${Number(u.usage_effective || 0).toPrecision(3)}, ${Math.round(u._n)} jobs counted`, showarrow: true, arrowhead: 2, arrowcolor: t.ink, ax: 0, ay: -60, bgcolor: t.surface, bordercolor: t.ink, borderpad: 4, font: { size: 11, color: t.ink } }));
      const dropped = withAgg.length - pts.length;
      const el = SV.plot("#chart-users", traces, { height: 380, title: `Users of ${acct}${ftxt ? " " + ftxt : ""}: recent usage against ${uf.y === "fair_share" ? "the fair-share factor it earns them" : M.short + " of their " + viewTxt + " jobs"}; dot size = jobs counted (${pts.length} shown${dropped ? `, ${dropped} at 0 hidden by log y` : ""}) · sshare ${SV.tsText(SV.capOf("sshare"))}, squeue ${SV.tsText(SV.capOf("squeue"))}`, xaxis: { type: "log", title: "Recent share of the cluster's usage, log scale (sshare usage_effective) → heavier users to the right" }, yaxis: { title: M.label + (uf.logy ? " (log)" : ""), type: uf.logy ? "log" : "linear" }, showlegend: hlRows.length > 0, annotations });
      el.removeAllListeners && el.removeAllListeners("plotly_click");
      el.on("plotly_click", (ev) => { const p = ev.points && ev.points[0]; if (p) SV.hash.update({ user: p.customdata[0], account: acct }); });
      if (user && !hlRows.length && !SV.$("#chart-users + .notice")) SV.$("#chart-users").insertAdjacentHTML("afterend", SV.note(`${SV.esc(user)} is not among the rows shown (filtered out, or no sshare row with a fair_share value in account ${SV.esc(acct)}).`));
      else if (hlRows.length) { const n = SV.$("#chart-users + .notice"); if (n) n.remove(); }
    }
    };
    const usSorted = user ? us.filter((u) => u.user_name === user).concat(us.filter((u) => u.user_name !== user)) : us;
    SV.table("#table-users", { rows: usSorted, limit: 100, csv: `users_${acct}`, hashKey: "tbl.users", sort: user ? null : { key: "fair_share", desc: true }, onRender: (api, rows) => scatterFor(rows), rowClass: (r) => (r.user_name === user ? "selected" : ""), columns: [
      { key: "user_name", label: "user", fmt: (v) => `<a href="#account=${encodeURIComponent(acct)}&user=${encodeURIComponent(v)}">${SV.esc(v)}</a> <a class="small" href="job.html#user=${encodeURIComponent(v)}" title="Inspector">⊡</a> <a class="small" href="queue.html#user=${encodeURIComponent(v)}" title="Queue">⌕</a>` }, { key: "partition", label: "partition-specific sshare row", table: S, title: "set only on the few associations that exist for one partition; it is not where the user's jobs run — use the filter above the chart for that" }, { key: "assoc_id", label: "assoc_id", num: true },
      { key: "shares_raw", label: "shares raw", num: true, table: S }, { key: "shares_normalized", label: "shares norm", num: true, fmt: "frac", digits: 6, table: S }, { key: "usage_raw", label: "usage raw", num: true, table: S }, { key: "usage_normalized", label: "usage norm", num: true, fmt: "frac", digits: 6, table: S }, { key: "usage_effective", label: "usage effective", num: true, fmt: "frac", digits: 6, table: S },
      { key: "level_fair_share", label: "level FS", num: true, fmt: (v, r) => (r.level_fair_share_unlimited ? SV.fmt.inf() : v == null ? SV.fmt.nul(SV.nullMeans(S, "level_fair_share")) : SV.fmt.frac(v, 3)) }, { key: "fair_share", label: "fair_share", num: true, fmt: "frac", digits: 6, table: S },
      { key: "_m", label: MEASURES[uf.y].short + (uf.y === "fair_share" ? " (y)" : " (y, counted jobs)"), num: true, get: (u) => (uf.y === "fair_share" ? u.fair_share : MEASURES[uf.y].get(u, aggFor(u))), fmt: (v) => (v == null ? "—" : MEASURES[uf.y].fmt(v)) },
      { key: "pending", label: "pending", num: true, fmt: (v) => SV.fmt.num(v || 0) }, { key: "running", label: "running", num: true, fmt: (v) => SV.fmt.num(v || 0) }] });
  }
  function drawHists() {
    const t = SV.theme();
    const up = users.filter((u) => u.pending && u.fair_share != null);
    SV.plot("#chart-fs-hist", [{ type: "histogram", x: up.map((u) => u.fair_share), nbinsx: 40, marker: { color: SV.factorColor("fair_share"), line: SV.barLine() }, hovertemplate: "fair_share %{x}: %{y} users<extra></extra>" }], { height: 300, title: `sshare fair_share of ${up.length} user associations with pending jobs · sshare ${SV.tsText(SV.capOf("sshare"))}`, xaxis: { title: "fair_share", range: [0, 1.02] }, yaxis: { title: "users" }, showlegend: false });
    const bins = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.01];
    SV.table("#table-fs-hist", { rows: bins.slice(0, -1).map((b, i) => ({ bin: `${b.toFixed(1)} – ${Math.min(1, bins[i + 1]).toFixed(1)}`, users: up.filter((u) => u.fair_share >= b && u.fair_share < bins[i + 1]).length, pending: SV.sum(up.filter((u) => u.fair_share >= b && u.fair_share < bins[i + 1]), (u) => u.pending) })), compact: true, limit: null, filters: false, csv: "fair_share_hist", columns: [{ key: "bin", label: "fair_share" }, { key: "users", label: "users", num: true, fmt: "num" }, { key: "pending", label: "their pending jobs", num: true, fmt: "num" }] });
    if (!SV.has("sprio")) { SV.html("#chart-fsw-hist", SV.absent("sprio")); SV.html("#check-fs", SV.absent("sprio")); return; }
    const byAssoc = new Map(); for (const s of sprio) if (s.q_assoc_id != null && !byAssoc.has(s.q_assoc_id)) byAssoc.set(s.q_assoc_id, s);
    const w = Array.from(byAssoc.values()).map((s) => s.fair_share_weighted);
    SV.plot("#chart-fsw-hist", [{ type: "histogram", x: w, nbinsx: 40, marker: { color: SV.factorColor("fair_share"), line: SV.barLine() }, hovertemplate: "%{x}: %{y} users<extra></extra>" }], { height: 300, title: `sprio fair_share_weighted, one value per user association with an sprio row (${w.length}) · sprio ${SV.tsText(SV.capOf("sprio"))}`, xaxis: { title: "fair_share_weighted" }, yaxis: { title: "users" }, showlegend: false });
    const ws = w.slice().sort((a, b) => a - b);
    SV.table("#table-fsw-hist", { rows: [{ stat: "min", v: ws[0] }, { stat: "median", v: SV.quantile(ws, 0.5) }, { stat: "p90", v: SV.quantile(ws, 0.9) }, { stat: "max", v: ws[ws.length - 1] }], compact: true, limit: null, filters: false, csv: false, columns: [{ key: "stat", label: "statistic" }, { key: "v", label: "fair_share_weighted", num: true, fmt: "num", digits: 0 }] });
    // check
    const uByAssoc = SV.index(users, "assoc_id");
    let joinable = 0, agree = 0; const mism = [];
    for (const s of sprio) { if (s.q_assoc_id == null) continue; const u = uByAssoc.get(s.q_assoc_id); if (!u || u.fair_share == null) continue; joinable++; if (Math.abs(u.fair_share - s.fair_share_normalized) < 1e-6) agree++; else if (mism.length < 50) mism.push({ job_ref: s.job_ref, partition: s.partition, user: s.user_name, assoc_id: s.q_assoc_id, sprio: s.fair_share_normalized, sshare: u.fair_share }); }
    const fc = m.fair_share_check;
    SV.html("#check-fs", `<p class="small">sprio <code>fair_share_normalized</code> equals sshare <code>fair_share</code> (joined on the squeue row's <code>assoc_id</code>) on <strong>${SV.fmt.num(agree)} of ${SV.fmt.num(joinable)}</strong> joinable sprio rows${joinable === agree ? ": zero mismatches" : ""}.${fc ? ` Build-time check: ${fc.agree}/${fc.joinable}.` : ""} ${sprio.length - joinable} sprio rows could not be joined (no squeue row or no sshare row for the association).</p><div id="check-fs-t"></div>`);
    SV.table("#check-fs-t", { rows: mism, compact: true, limit: 50, filters: false, csv: "fair_share_mismatches", empty: "no mismatches", columns: [{ key: "job_ref", label: "job", fmt: "job" }, { key: "partition", label: "partition" }, { key: "user", label: "user" }, { key: "assoc_id", label: "assoc_id" }, { key: "sprio", label: "sprio fair_share_normalized", num: true, fmt: "frac", digits: 6 }, { key: "sshare", label: "sshare fair_share", num: true, fmt: "frac", digits: 6 }] });
  }
  function draw() { drawTreemap(); drawUsers(); drawHists(); SV.applyTz(); }
  draw();
  window.addEventListener("hashchange", drawUsers);
  SV.onTz(draw);
  SV.redrawOnTheme(draw);
});
