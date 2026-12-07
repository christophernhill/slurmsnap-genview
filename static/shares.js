/* Association Shares: the accounting tree of sacctmgr show assoc with each association's raw share (Slurm's value) and
   the site's arithmetic on it: level total, % of level, % of cluster (build_site.assoc_tree_rows). A collapsible tree
   table, the same rows as a flat SV.table, and the cross-check against sshare's shares_normalized.
   Only the visible rows are in the DOM: the tree is redrawn from the data on every expand, collapse or search. */
document.addEventListener("DOMContentLoaded", () => {
  const D = SLURMSNAP, T = D.assoc_tree || {}, rows = D.assoc_tree_rows || [], S = T.summary || {}, qosLists = T.qos_lists || [];
  if (!T.present || !SV.has("sacctmgr-assoc")) { SV.$$("main .card").forEach((c) => (c.innerHTML = SV.absent("sacctmgr-assoc"))); SV.html("#tiles", ""); return; }
  const TA = "sacctmgr_assoc", RENDER_CAP = 4000;
  const NO_TOTAL = "not computed: a share in this sibling group is NULL or 'parent', so the group has no total (site arithmetic)";

  // ---- index
  const byId = new Map(), kids = new Map(), roots = [];
  for (const r of rows) { byId.set(r.id, r); r.name = r.user != null ? r.user : r.account; }
  for (const r of rows) { if (r.parent == null) roots.push(r); else { if (!kids.has(r.parent)) kids.set(r.parent, []); kids.get(r.parent).push(r); } }
  const kidsOf = (r) => kids.get(r.id) || [];
  const typeOf = (r) => (r.depth === 0 ? "root" : r.user != null ? "user" : "account");
  const pathOf = (r) => { const p = []; for (let c = r; c; c = c.parent == null ? null : byId.get(c.parent)) p.push(c.name + (c.partition != null ? ` [${c.partition}]` : "")); return p.reverse().join(" / "); };
  const qosOf = (r) => qosLists[r.qos] || [];
  const withKids = rows.filter((r) => kids.has(r.id));

  // ---- tiles
  const nUsersText = `${SV.fmt.num(S.partition_scoped || 0)} for one partition`;
  SV.html("#tiles", [
    ["Cluster", SV.esc((S.clusters || []).join(", ") || "—"), `${SV.fmt.num(S.associations)} associations, deepest level ${S.max_depth}`],
    ["Accounts", SV.fmt.num(S.accounts), "account rows, the root included"],
    ["User associations", SV.fmt.num(S.users), nUsersText],
    ["Top-level shares", S.top_level_shares == null ? SV.fmt.nul(NO_TOTAL) : SV.fmt.num(S.top_level_shares), "sum of shares directly under the root (site arithmetic)"],
  ].map(([l, v, s]) => `<div class="tile"><div class="label">${l}</div><div class="value">${v}</div><div class="sub">${s}</div></div>`).join(""));

  const notes = [];
  if (S.null_shares) notes.push(`${SV.fmt.num(S.null_shares)} association(s) have no <code>shares_raw</code> (${SV.esc(SV.nullMeans(TA, "shares_raw"))}). The site does not read a missing share as a number: their sibling groups have no total and no percentages.`);
  if (S.parent_shares) notes.push(`${SV.fmt.num(S.parent_shares)} association(s) carry Slurm's <code>Fairshare=parent</code> marker (shares_raw ≥ 2147483647). They are shown as “parent” and left out of the arithmetic, as are their sibling groups.`);
  if (S.unresolved_parents || S.cycles || S.duplicate_accounts) notes.push(`The tree is not closed: ${S.unresolved_parents} unresolved parent(s), ${S.duplicate_accounts} duplicate account row(s), ${S.cycles} cycle(s). Affected rows are shown as roots.`);
  SV.html("#tree-notes", notes.map((n) => SV.note(n, "")).join(""));

  // ---- tree state: opened ids and the search text, both in the URL hash
  const defaultOpen = () => new Set(roots.filter((r) => kids.has(r.id)).map((r) => r.id));
  const h0 = SV.hash.get();
  let open = h0.open != null && h0.open !== "" ? new Set(h0.open.split(",").map(Number).filter((id) => kids.has(id))) : defaultOpen();
  if (h0.open === "none") open = new Set();
  let q = (h0.q || "").trim(), showAllRows = false;
  const sameSet = (a, b) => a.size === b.size && Array.from(a).every((x) => b.has(x));
  const writeHash = () => SV.hash.update({ q, open: sameSet(open, defaultOpen()) ? "" : open.size ? Array.from(open).join(",") : "none" });

  const visible = () => {
    const out = [];
    if (q) {
      const needle = q.toLowerCase(), show = new Set(); let matches = 0;
      for (const r of rows) if (r.name.toLowerCase().includes(needle)) { matches++; for (let c = r; c && !show.has(c.id); c = c.parent == null ? null : byId.get(c.parent)) show.add(c.id); }
      for (const r of rows) if (show.has(r.id)) out.push(r); // rows are already in depth-first order
      return { list: out, matches };
    }
    const stack = roots.slice().reverse();
    while (stack.length) { const r = stack.pop(); out.push(r); if (open.has(r.id)) { const k = kidsOf(r); for (let i = k.length - 1; i >= 0; i--) stack.push(k[i]); } }
    return { list: out, matches: null };
  };

  const pctCell = (f, digits, width, cls) => f == null ? `<td class="num">${SV.fmt.nul(NO_TOTAL)}</td>`
    : `<td class="num barcell"><span class="bar ${cls}" style="width:${Math.max(0, Math.min(100, width)).toFixed(2)}%"></span><span class="bar-text">${SV.fmt.pct(f, digits)}</span></td>`;
  const shareCell = (r) => r.parent_share ? `<td class="num"><span title="Fairshare=parent: shares_raw ${r.shares_raw}">parent</span></td>`
    : `<td class="num">${r.shares_raw == null ? SV.fmt.nul(SV.nullMeans(TA, "shares_raw")) : SV.fmt.num(r.shares_raw)}</td>`;
  const rowHtml = (r, expanded) => {
    const k = kidsOf(r), type = typeOf(r);
    const tip = `${pathOf(r)}\nshare ${r.shares_raw == null ? "NULL" : r.parent_share ? "parent" : r.shares_raw} of level total ${r.level_total == null ? "(none)" : r.level_total}`
      + (r.local_frac == null ? "" : ` = ${SV.fmt.pct(r.local_frac, 4)} of level\nacross all levels = ${SV.fmt.pct(r.global_frac, 6)} of cluster (site arithmetic)`);
    const caret = k.length ? `<button type="button" class="caret" data-id="${r.id}" aria-expanded="${expanded}" aria-label="${expanded ? "collapse" : "expand"} ${SV.esc(r.name)}">${expanded ? "▾" : "▸"}</button>` : `<span class="caret none"></span>`;
    const name = type === "user" ? `<a href="fairshare.html#user=${encodeURIComponent(r.user)}">${SV.esc(r.user)}</a>` : `<a href="fairshare.html#account=${encodeURIComponent(r.account)}">${SV.esc(r.account)}</a>`;
    const extra = type === "user" ? `<span class="muted small">in ${SV.esc(r.account)}</span>` : `<span class="muted small">${k.length ? `${SV.fmt.num(r.n_users || 0)} user${r.n_users === 1 ? "" : "s"}` : "no members"}</span>`;
    const qos = qosOf(r);
    return `<tr class="d${Math.min(r.depth, 1)} t-${type}" data-id="${r.id}"><td><div class="name-cell" style="padding-left:${(r.depth * 1.25).toFixed(2)}rem" title="${SV.esc(tip)}">${caret}<span>${name}</span>${extra}</div></td>`
      + `<td><span class="badge ty-${type}">${type}</span></td>`
      + `<td>${r.partition == null ? `<span class="null" title="the association is not limited to one partition">—</span>` : SV.link.partition(r.partition)}</td>`
      + shareCell(r)
      + `<td class="num">${r.level_total == null ? SV.fmt.nul(NO_TOTAL) : SV.fmt.num(r.level_total)}</td>`
      + pctCell(r.local_frac, 2, 100 * (r.local_frac || 0), "local")
      + pctCell(r.global_frac, 4, r.depth === 0 ? 100 : 100 * (r.global_frac || 0) / (S.max_global || 1), "global")
      + `<td class="qos">${qos.length ? qos.map(SV.link.qos).join(", ") : `<span class="null" title="no allowed QOS listed">—</span>`}</td></tr>`;
  };
  const HEAD = `<thead><tr><th title="account or user; ▸ expands">association</th><th>type</th><th title="set when the association is for one partition">partition</th>`
    + `<th class="num" title="shares_raw: Slurm's configured shares">share</th><th class="num" title="site arithmetic: sum of shares over the rows with the same parent">level total</th>`
    + `<th class="num" title="site arithmetic: share ÷ level total">% of level</th><th class="num" title="site arithmetic: % of level multiplied down the path from the root">% of cluster</th><th title="allowed QOS of the association">QOS</th></tr></thead>`;

  const render = () => {
    const { list, matches } = visible();
    const shown = showAllRows ? list : list.slice(0, RENDER_CAP);
    let body = shown.map((r) => rowHtml(r, q ? kids.has(r.id) : open.has(r.id))).join("");
    if (shown.length < list.length) body += `<tr class="more"><td colspan="8"><button type="button" id="tree-more">show the remaining ${SV.fmt.num(list.length - shown.length)} rows</button></td></tr>`;
    if (!list.length) body = `<tr><td colspan="8" class="sv-empty">no account or user name contains “${SV.esc(q)}”</td></tr>`;
    SV.html("#tree", `<div class="table-scroll tall"><table class="sv-table sv-tree">${HEAD}<tbody>${body}</tbody></table></div>`);
    SV.$("#tree-status").textContent = q ? `${matches.toLocaleString()} match${matches === 1 ? "" : "es"}, ${list.length.toLocaleString()} rows with their parents`
      : `${list.length.toLocaleString()} of ${rows.length.toLocaleString()} rows shown`;
    SV.$("#tree").dataset.rows = String(list.length);
  };

  SV.$("#tree").addEventListener("click", (ev) => {
    if (ev.target.closest("#tree-more")) { showAllRows = true; render(); return; }
    const b = ev.target.closest("button.caret"); if (!b || q) return; // while searching every shown branch is open
    const id = Number(b.dataset.id); if (open.has(id)) open.delete(id); else open.add(id);
    writeHash(); render();
    const again = SV.$(`#tree button.caret[data-id="${id}"]`); if (again) again.focus();
  });
  SV.$("#btn-expand").addEventListener("click", () => { open = new Set(withKids.map((r) => r.id)); showAllRows = false; writeHash(); render(); });
  SV.$("#btn-collapse").addEventListener("click", () => { open = new Set(); showAllRows = false; writeHash(); render(); });
  const qEl = SV.$("#tree-q"); qEl.value = q;
  let timer = null;
  qEl.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => { q = qEl.value.trim(); showAllRows = false; writeHash(); render(); }, 120); });
  render();

  // ---- flat table
  const flat = rows.map((r) => Object.assign({}, r, { type: typeOf(r), path: pathOf(r), qos_names: qosOf(r) }));
  const pctCol = (key, label, digits, title) => ({ key, label, num: true, title, fmt: (v) => (v == null ? SV.fmt.nul(NO_TOTAL) : `<span title="${v}">${SV.fmt.pct(v, digits)}</span>`), raw: (v) => (v == null ? "" : (100 * v).toFixed(6)) });
  SV.table("#table-flat", { rows: flat, limit: 200, csv: "association_shares", hashKey: "flat", columns: [
    { key: "path", label: "path", clip: true, title: "accounts from the root down to this association" },
    { key: "type", label: "type" }, { key: "account", label: "account", fmt: "account" }, { key: "user", label: "user", fmt: (v) => (v == null ? `<span class="null" title="${SV.esc(SV.nullMeans(TA, "user_name"))}">—</span>` : SV.link.user(v)) },
    { key: "partition", label: "partition", fmt: (v) => (v == null ? `<span class="null" title="${SV.esc(SV.nullMeans(TA, "partition"))}">—</span>` : SV.link.partition(v)) },
    { key: "depth", label: "depth", num: true, title: "levels below the root (site)" },
    { key: "shares_raw", label: "share", num: true, table: TA, fmt: (v, r) => (r.parent_share ? "parent" : v == null ? SV.fmt.nul(SV.nullMeans(TA, "shares_raw")) : SV.fmt.num(v)) },
    { key: "level_total", label: "level total", num: true, title: "site arithmetic: sum of shares over the rows with the same parent", fmt: (v) => (v == null ? SV.fmt.nul(NO_TOTAL) : SV.fmt.num(v)) },
    pctCol("local_frac", "% of level", 2, "site arithmetic: share ÷ level total"),
    pctCol("global_frac", "% of cluster", 4, "site arithmetic: % of level multiplied down the path from the root"),
    { key: "norm_sshare", label: "sshare normalized", num: true, fmt: "frac", digits: 6, nullText: "no sshare row for this association", title: "sshare shares_normalized (Slurm's value, a different source)" },
    { key: "n_users", label: "users below", num: true, nullText: "not applicable (a user association)" },
    { key: "qos_names", label: "QOS", fmt: (v) => (v && v.length ? v.map(SV.link.qos).join(", ") : "—"), clip: true },
  ] });

  // ---- check against sshare
  if (!T.sshare_present) SV.html("#check-norm", SV.absent("sshare"));
  else {
    const mism = flat.filter((r) => r.parent != null && r.norm_sshare != null && r.local_frac != null && Math.abs(r.local_frac - r.norm_sshare) >= 1e-6);
    const rootRows = flat.filter((r) => r.parent == null && r.norm_sshare != null);
    SV.html("#check-norm", `<p class="small">The site's <strong>% of level</strong> equals sshare's <code>shares_normalized</code> (joined on <code>cluster</code>, <code>assoc_id</code>) on <strong>${SV.fmt.num(S.norm_agree)} of ${SV.fmt.num(S.norm_joinable)}</strong> associations below the root${S.norm_agree === S.norm_joinable ? ": zero mismatches" : ""}. `
      + `Root rows are left out: the site gives a root 100 % of its level, sshare prints ${rootRows.length ? SV.esc(rootRows.map((r) => SV.fmt.frac(r.norm_sshare, 2)).join(", ")) : "no value"} for it. `
      + `${SV.fmt.num(rows.length - roots.length - S.norm_joinable)} associations could not be compared (no sshare row, or no level total).</p><div id="check-norm-t"></div>`);
    SV.table("#check-norm-t", { rows: mism, compact: true, limit: 50, filters: false, csv: "share_mismatches", empty: "no mismatches", columns: [
      { key: "path", label: "path" }, { key: "partition", label: "partition" }, { key: "shares_raw", label: "share", num: true }, { key: "level_total", label: "level total", num: true },
      { key: "local_frac", label: "site % of level (fraction)", num: true, fmt: "frac", digits: 6 }, { key: "norm_sshare", label: "sshare shares_normalized", num: true, fmt: "frac", digits: 6 }] });
  }
});
