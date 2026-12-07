/* slurmsnap site helpers: data decoding, formatting (units, NULL, timestamps with UTC/local toggle),
   table helper (sort / filter / column chooser / CSV / row limit), URL-hash state, Plotly defaults, palette.
   Plain script, no modules, no fetch: everything works from file://. */
window.SLURMSNAP = window.SLURMSNAP || {};

SLURMSNAP.decode = function (c) {
  const n = c.n, rows = new Array(n);
  for (let i = 0; i < n; i++) rows[i] = {};
  for (const k in c.cols) {
    const col = c.cols[k];
    if (Array.isArray(col)) { for (let i = 0; i < n; i++) if (col[i] !== null) rows[i][k] = col[i]; }
    else if (col.d) {
      const d = col.d, v = col.v;
      if (col.i) { const idx = col.i; for (let j = 0; j < idx.length; j++) rows[idx[j]][k] = d[v[j]]; }
      else { for (let i = 0; i < n; i++) if (v[i] !== null) rows[i][k] = d[v[i]]; }
    } else { const idx = col.i, v = col.v; for (let j = 0; j < idx.length; j++) rows[idx[j]][k] = v[j]; }
  }
  return rows;
};

(function () {
  const SV = window.SV = {};
  const D = SLURMSNAP;
  SV.D = D;
  // manifest-dependent values are read lazily: site.js loads before the data files
  Object.defineProperty(SV, "m", { get: () => D.manifest || {} });

  // ------------------------------------------------------------------ palette (dataviz reference instance)
  SV.pal = {
    light: ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"],
    dark: ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#008300", "#9085e9", "#e66767"],
    status: { good: "#0ca30c", warning: "#fab219", serious: "#ec835a", critical: "#d03b3b" },
    seq: ["#cde2fb", "#b7d3f6", "#9ec5f4", "#86b6ef", "#6da7ec", "#5598e7", "#3987e5", "#2a78d6", "#256abf", "#1c5cab", "#184f95", "#104281", "#0d366b"],
    gray: "#898781", grayLight: "#c3c2b7", grayDark: "#52514e",
  };
  SV.isDark = () => window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  SV.theme = function () {
    const dark = SV.isDark();
    return {
      dark, series: dark ? SV.pal.dark : SV.pal.light,
      surface: dark ? "#1a1a19" : "#fcfcfb", ink: dark ? "#f0efec" : "#0b0b0b", ink2: dark ? "#c3c2b7" : "#52514e",
      muted: "#898781", grid: dark ? "#2c2c2a" : "#e1e0d9", axis: dark ? "#383835" : "#c3c2b7",
      seq: dark ? SV.pal.seq.slice().reverse() : SV.pal.seq, status: SV.pal.status,
      nice: dark ? "#52514e" : "#c3c2b7",
    };
  };
  // fixed-order color assignment: category -> slot by its position in `order`; anything else is "Other" gray
  SV.colorFor = function (cat, order) {
    const i = order.indexOf(cat);
    return i >= 0 && i < 8 ? SV.theme().series[i] : SV.pal.gray;
  };
  SV.foldOther = (cat, order) => (order.indexOf(cat) >= 0 && order.indexOf(cat) < 8 ? cat : "Other");
  Object.defineProperty(SV, "stateOrder", { get: () => SV.m.state_order || ["PENDING", "RUNNING", "COMPLETING", "COMPLETED", "CANCELLED", "FAILED", "TIMEOUT", "OUT_OF_MEMORY", "PREEMPTED", "other"] });
  Object.defineProperty(SV, "factorOrder", { get: () => SV.m.factor_order || ["partition", "qos", "fair_share", "age", "job_size", "assoc", "site"] });
  Object.defineProperty(SV, "reasonOrder", { get: () => SV.m.reason_order || [] });
  Object.defineProperty(SV, "gpuOrder", { get: () => SV.m.gpu_type_order || [] });
  // states: PENDING..PREEMPTED are 9 names for 8 hues; PREEMPTED shares the "other" gray
  SV.stateColor = (s) => { const i = SV.stateOrder.indexOf(s); return (i >= 0 && i < 8) ? SV.theme().series[i] : SV.pal.gray; };
  SV.stateFold = (s) => (SV.stateOrder.indexOf(s) >= 0 && SV.stateOrder.indexOf(s) < 8 ? s : "other");
  SV.factorColor = (f) => SV.colorFor(f, SV.factorOrder);
  SV.reasonColor = (r) => SV.colorFor(r, SV.reasonOrder);
  SV.gpuColor = (g) => SV.colorFor(g, SV.gpuOrder);

  // ------------------------------------------------------------------ small DOM / text helpers
  SV.esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  SV.$ = (sel, root) => (root || document).querySelector(sel);
  SV.$$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  SV.html = (el, html) => { if (typeof el === "string") el = SV.$(el); if (el) el.innerHTML = html; return el; };
  SV.sum = (arr, f) => arr.reduce((a, x) => a + (f ? (f(x) || 0) : (x || 0)), 0);
  SV.by = (arr, keyFn) => { const m = new Map(); for (const x of arr) { const k = keyFn(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return m; };
  SV.count = (arr, keyFn) => { const m = new Map(); for (const x of arr) { const k = keyFn(x); m.set(k, (m.get(k) || 0) + 1); } return m; };
  SV.uniq = (arr) => Array.from(new Set(arr));
  SV.sortBy = (arr, f, desc) => arr.slice().sort((a, b) => { const x = f(a), y = f(b); if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1; return (x < y ? -1 : x > y ? 1 : 0) * (desc ? -1 : 1); });
  SV.quantile = (sorted, q) => { if (!sorted.length) return null; const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos); return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo); };
  SV.median = (vals) => SV.quantile(vals.filter((v) => v != null).sort((a, b) => a - b), 0.5);
  SV.index = (arr, key) => { const m = new Map(); for (const x of arr) m.set(x[key], x); return m; };

  // ------------------------------------------------------------------ links
  SV.link = {
    job: (ref, text) => `<a href="job.html#job_ref=${encodeURIComponent(ref)}">${SV.esc(text == null ? ref : text)}</a>`,
    user: (u) => u == null ? SV.fmt.nul() : `<a href="fairshare.html#user=${encodeURIComponent(u)}" title="fair share">${SV.esc(u)}</a> <a class="small muted" href="queue.html#user=${encodeURIComponent(u)}" title="queue">⌕</a>`,
    account: (a) => a == null ? SV.fmt.nul() : `<a href="fairshare.html#account=${encodeURIComponent(a)}">${SV.esc(a)}</a>`,
    partition: (p) => p == null ? SV.fmt.nul() : `<a href="partitions.html#p=${encodeURIComponent(p)}">${SV.esc(p)}</a>`,
    partitions: (list) => (list || []).map(SV.link.partition).join(", "),
    qos: (q) => q == null ? SV.fmt.nul() : `<a href="qos.html#q=${encodeURIComponent(q)}">${SV.esc(q)}</a>`,
    node: (n) => n == null ? SV.fmt.nul() : `<a href="nodes.html#n=${encodeURIComponent(n)}">${SV.esc(n)}</a>`,
    nodes: (list, max) => { list = list || []; const m = max || 12; return list.slice(0, m).map(SV.link.node).join(", ") + (list.length > m ? ` <span class="muted">… ${list.length - m} more</span>` : ""); },
    reservation: (r) => r == null ? SV.fmt.nul() : `<a href="nodes.html#r=${encodeURIComponent(r)}">${SV.esc(r)}</a>`,
  };

  // ------------------------------------------------------------------ time zone handling
  let stored = null; try { stored = localStorage.getItem("slurmsnap.tz"); } catch (e) {}
  SV.tz = { mode: stored || "utc", zone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  const fmtUTC = new Intl.DateTimeFormat("sv-SE", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  let fmtLocal = fmtUTC;
  SV.initTz = function () { // called once the manifest is loaded: the --tz build argument wins over the browser zone
    const zone = SV.m.tz || Intl.DateTimeFormat().resolvedOptions().timeZone;
    try { fmtLocal = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZoneName: "short" }); SV.tz.zone = zone; }
    catch (e) { SV.tz.zone = Intl.DateTimeFormat().resolvedOptions().timeZone; fmtLocal = new Intl.DateTimeFormat("sv-SE", { timeZone: SV.tz.zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZoneName: "short" }); }
  };
  SV.tsUTC = (e) => (e == null ? "—" : fmtUTC.format(new Date(e * 1000)).replace(",", "") + " UTC");
  SV.tsLocal = (e) => (e == null ? "—" : fmtLocal.format(new Date(e * 1000)).replace(",", ""));
  SV.tsText = (e) => (SV.tz.mode === "local" ? SV.tsLocal(e) : SV.tsUTC(e));
  SV.tsOther = (e) => (SV.tz.mode === "local" ? SV.tsUTC(e) : SV.tsLocal(e));
  SV.applyTz = function (root) {
    SV.$$(".ts[data-ts]", root).forEach((el) => {
      const e = el.dataset.ts === "" || el.dataset.ts === "None" ? null : Number(el.dataset.ts);
      if (e == null || Number.isNaN(e)) { el.textContent = "—"; return; }
      el.textContent = SV.tsText(e); el.title = SV.tsOther(e);
    });
    SV.$$("#tz-utc, #tz-local").forEach((b) => { const on = (b.id === "tz-local") === (SV.tz.mode === "local"); b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); });
  };
  SV.setTz = function (mode) { SV.tz.mode = mode; try { localStorage.setItem("slurmsnap.tz", mode); } catch (e) {} SV.applyTz(); (SV._tzListeners || []).forEach((f) => f()); };
  SV.onTz = (f) => { (SV._tzListeners = SV._tzListeners || []).push(f); };
  // Plotly wants ISO strings for date axes; build them in the active zone
  SV.tsAxis = function (e) { if (e == null) return null; return (SV.tz.mode === "local" ? SV.tsLocal(e).slice(0, 19) : SV.tsUTC(e).slice(0, 19)).replace(" ", "T"); };
  SV.tzLabel = () => (SV.tz.mode === "local" ? SV.tz.zone : "UTC");

  // ------------------------------------------------------------------ formatting
  const NULL_DEFAULT = "NULL: see the catalog";
  const cat = () => SV.m.catalog || {};
  SV.nullMeans = (table, col) => ((cat()[table] || {})[col] || {}).null_means || NULL_DEFAULT;
  SV.unitOf = (table, col) => ((cat()[table] || {})[col] || {}).unit || null;
  SV.catCols = (table) => Object.keys(cat()[table] || {});
  SV.fmt = {
    nul: (why) => `<span class="null" title="${SV.esc(why || "NULL")}">—</span>`,
    inf: () => `<span title="unlimited (the _unlimited partner is true)">∞</span>`,
    num: (n, d) => (n == null ? "—" : (typeof n === "number" ? (Number.isInteger(n) ? n.toLocaleString("en-US") : n.toLocaleString("en-US", { maximumFractionDigits: d == null ? 3 : d })) : String(n))),
    pct: (f, d) => (f == null ? "—" : (100 * f).toFixed(d == null ? 1 : d) + " %"),
    frac: (f, d) => (f == null ? "—" : Number(f).toFixed(d == null ? 4 : d)),
    bytes: (b) => {
      if (b == null) return "—";
      if (b === "inf") return "∞";
      const u = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"]; let i = 0, v = Number(b);
      while (Math.abs(v) >= 1024 && i < u.length - 1) { v /= 1024; i++; }
      return (i >= 3 ? v.toFixed(1) : (Number.isInteger(v) ? v : v.toFixed(1))) + " " + u[i];
    },
    gib: (b) => (b == null ? null : Number(b) / 1073741824),
    seconds: (s) => {
      if (s == null) return "—";
      if (s === "inf") return "∞";
      s = Math.round(Number(s)); const neg = s < 0; s = Math.abs(s);
      const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
      const p = (n) => String(n).padStart(2, "0");
      return (neg ? "-" : "") + (d ? d + "-" : "") + p(h) + ":" + p(m) + ":" + p(x);
    },
    hours: (s) => (s == null ? null : Number(s) / 3600),
    ago: (s) => { // relative text against the capture time; s = seconds
      if (s == null) return "—"; s = Math.round(s); if (s < 60) return s + " s";
      const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), d = Math.floor(h / 24);
      if (d >= 1) return `${d} d ${h % 24} h`; if (h >= 1) return `${h} h ${m} m`; return `${m} m`;
    },
    ts: (e) => (e == null ? "—" : `<span class="ts" data-ts="${e}" title="${SV.esc(SV.tsOther(e))}">${SV.esc(SV.tsText(e))}</span>`),
    bool: (b) => (b == null ? "—" : (b ? "yes" : "no")),
    list: (l) => (l == null ? "—" : (Array.isArray(l) ? (l.length ? l.map(SV.esc).join(", ") : "<span class='muted'>[]</span>") : SV.esc(l))),
    code: (s) => (s == null ? "—" : `<code>${SV.esc(s)}</code>`),
    str: (s) => (s == null ? "—" : SV.esc(s)),
    // value with the catalog's NULL meaning on hover and the raw value on hover for units
    cell: function (v, col, table, kind) {
      if (v == null || v === undefined) return SV.fmt.nul(SV.nullMeans(table, col));
      if (v === "inf") return SV.fmt.inf();
      const unit = kind || SV.unitOf(table, col) || "";
      if (unit === "bytes") return `<span title="${v} bytes">${SV.fmt.bytes(v)}</span>`;
      if (unit === "seconds") return `<span title="${v} s">${SV.fmt.seconds(v)}</span>`;
      if (unit === "UTC" || kind === "ts") return SV.fmt.ts(v);
      if (unit === "fraction") return `<span title="${v}">${SV.fmt.frac(v)}</span>`;
      if (typeof v === "boolean") return SV.fmt.bool(v);
      if (typeof v === "number") return SV.fmt.num(v);
      if (Array.isArray(v)) return SV.fmt.list(v);
      if (typeof v === "object") return `<code>${SV.esc(JSON.stringify(v))}</code>`;
      return SV.esc(v);
    },
  };
  // waiting time shown on the site: since eligible_at when known (site arithmetic), else squeue's since-submit PendingTime
  SV.WAIT_NOTE = "waiting since eligible (site arithmetic): pending job = capture − eligible_at (0 if eligible_at is in the future); started job = start_at − eligible_at. squeue's PendingTime is the same span measured from submit_at";
  SV.waitOf = (j) => (j.eligible_wait_s != null ? j.eligible_wait_s : j.pending_s);
  SV.tresGpus = (tres, kind) => { // sum of gres/gpu items of a tres array [[kind,type,name,value],...]
    let g = 0, typed = 0;
    for (const t of tres || []) { if (t[0] === kind && t[1] === "gres" && t[2] === "gpu") g += t[3]; else if (t[0] === kind && t[1] === "gres" && t[2] && t[2].startsWith("gpu:")) typed += t[3]; }
    return g || typed;
  };
  SV.tresGet = (tres, kind, type, name) => { let s = 0, any = false; for (const t of tres || []) if (t[0] === kind && t[1] === type && (name === undefined || t[2] === name)) { s += t[3]; any = true; } return any ? s : null; };
  SV.tresGpuTypes = (tres, kind) => (tres || []).filter((t) => t[0] === kind && t[1] === "gres" && t[2] && t[2].startsWith("gpu:")).map((t) => t[2]);

  // ------------------------------------------------------------------ multi-value picker (chips + type-ahead; "*" wildcards)
  // SV.multiPick(el, {values: [{v, label}], selected: [...], placeholder, onChange(selected), compact, portal,
  //                   menu: {open, query, scroll}, onMenu(menuState)}) -> api {get, set, matches, text, destroy}
  // An empty selection means "any". A chip containing * is a wildcard (p_* matches every partition starting mit_).
  // compact: small chips for table filter cells. portal: the choice list is appended to <body> with fixed positioning so a
  // scrolling container (a table) cannot clip it. menu/onMenu let a caller that re-renders the picker keep the list open.
  let pickSeq = 0;
  SV.multiMatch = function (selected, value) {
    if (!selected || !selected.length) return true;
    const v = value == null ? "None" : String(value);
    return selected.some((c) => (c.includes("*") ? new RegExp("^" + c.split("*").map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$", "i").test(v) : c === v));
  };
  SV.multiPick = function (el, opts) {
    if (typeof el === "string") el = SV.$(el);
    const id = "mp" + (++pickSeq);
    const state = { sel: (opts.selected || []).filter(Boolean), values: opts.values || [] };
    const labelOf = (v) => { const o = state.values.find((x) => x.v === v); return o && o.label ? o.label : ""; };
    let menuOpen = !!(opts.menu && opts.menu.open), menuQuery = (opts.menu && opts.menu.query) || "", menuScroll = (opts.menu && opts.menu.scroll) || 0;
    let menuEl = null; // the choice list (inside el, or in <body> when portal)
    const api = {
      get: () => state.sel.slice(),
      set: (arr, silent) => { state.sel = SV.uniq((arr || []).filter(Boolean)); render(); if (!silent && opts.onChange) opts.onChange(api.get()); },
      matches: (value) => SV.multiMatch(state.sel, value),
      text: () => state.sel.join(", "),
      destroy: () => { removeMenu(); document.removeEventListener("click", onDocClick); window.removeEventListener("scroll", position, true); window.removeEventListener("resize", position); },
    };
    const report = () => { if (opts.onMenu) opts.onMenu({ open: menuOpen, query: menuQuery, scroll: menuEl ? (menuEl.querySelector(".list") || {}).scrollTop || 0 : menuScroll }); };
    const changed = () => { if (opts.onChange) opts.onChange(api.get()); };
    const removeMenu = () => { if (menuEl) { menuEl.remove(); menuEl = null; } };
    const position = () => { if (!menuEl || !opts.portal) return; const r = el.getBoundingClientRect(); const below = window.innerHeight - r.bottom; menuEl.style.left = Math.max(4, Math.min(r.left, window.innerWidth - menuEl.offsetWidth - 8)) + "px"; if (below < 240 && r.top > below) { menuEl.style.top = ""; menuEl.style.bottom = (window.innerHeight - r.top + 4) + "px"; } else { menuEl.style.bottom = ""; menuEl.style.top = (r.bottom + 4) + "px"; } };
    const onDocClick = (e) => { if (menuOpen && !el.contains(e.target) && !(menuEl && menuEl.contains(e.target))) { menuOpen = false; render(); report(); } };
    el.classList.add("mpick"); if (opts.compact) el.classList.add("compact");
    el.addEventListener("click", (e) => { if (e.target === el) { const i = el.querySelector("input:not(.q)"); if (i) i.focus(); } });
    function render() {
      const oldList = menuEl ? menuEl.querySelector(".list") : null; if (oldList) menuScroll = oldList.scrollTop;
      const hadFocus = (menuEl && menuEl.contains(document.activeElement)) ? "q" : el.contains(document.activeElement) ? "main" : null;
      removeMenu();
      el.innerHTML = state.sel.map((c, i) => `<span class="chip on" data-i="${i}" title="${SV.esc(labelOf(c))}">${SV.esc(c)} <button type="button" class="x" aria-label="remove ${SV.esc(c)}">×</button></span>`).join("")
        + `<input list="${id}" placeholder="${SV.esc(state.sel.length ? (opts.compact ? "" : "add…") : (opts.placeholder || "any"))}" aria-label="${SV.esc(opts.placeholder || "filter")}"><datalist id="${id}">${(opts.compact ? [] : state.values).map((o) => `<option value="${SV.esc(o.v)}">${SV.esc(o.label || "")}</option>`).join("")}</datalist>`
        + `<button type="button" class="dd" aria-label="show choices" aria-expanded="${menuOpen}" title="list the ${state.values.length} choices">▾</button>`;
      const inp = el.querySelector("input:not(.q)");
      const add = (v) => { v = (v == null ? inp.value : v).trim(); if (!v) return; inp.value = ""; if (!state.sel.includes(v)) { state.sel.push(v); render(); changed(); if (!menuOpen) { const i = el.querySelector("input"); if (i) i.focus(); } } };
      inp.addEventListener("change", () => add());
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } else if (e.key === "Backspace" && !inp.value && state.sel.length) { state.sel.pop(); render(); changed(); const i = el.querySelector("input"); if (i) i.focus(); } else if (e.key === "Escape" && menuOpen) { menuOpen = false; render(); report(); } });
      el.querySelectorAll(".chip .x").forEach((b) => b.addEventListener("click", () => { state.sel.splice(Number(b.parentElement.dataset.i), 1); render(); changed(); }));
      el.querySelector(".dd").addEventListener("click", (e) => { e.stopPropagation(); menuOpen = !menuOpen; menuQuery = ""; menuScroll = 0; render(); report(); if (menuOpen && menuEl) { const q = menuEl.querySelector("input.q"); if (q) q.focus(); } });
      if (menuOpen) {
        menuEl = document.createElement("div"); menuEl.className = "mpick-menu" + (opts.portal ? " portal" : ""); menuEl.setAttribute("role", "listbox");
        menuEl.innerHTML = `<div class="head"><input class="q" type="search" placeholder="search ${state.values.length} choices…" value="${SV.esc(menuQuery)}"><button type="button" class="clear" title="remove all chips">none</button><button type="button" class="close" aria-label="close">✕</button></div><div class="list">${renderMenuItems()}</div>`;
        (opts.portal ? document.body : el).appendChild(menuEl);
        position();
        const list = menuEl.querySelector(".list"); list.scrollTop = menuScroll;
        list.addEventListener("scroll", () => { menuScroll = list.scrollTop; });
        menuEl.addEventListener("click", (e) => e.stopPropagation());
        const q = menuEl.querySelector("input.q");
        q.addEventListener("input", () => { menuQuery = q.value; list.innerHTML = renderMenuItems(); bindItems(); report(); });
        q.addEventListener("keydown", (e) => { if (e.key === "Escape") { menuOpen = false; render(); report(); } if (e.key === "Enter" && q.value.trim()) { e.preventDefault(); add(q.value); } });
        menuEl.querySelector(".close").addEventListener("click", () => { menuOpen = false; render(); report(); });
        menuEl.querySelector(".clear").addEventListener("click", () => { state.sel = []; render(); changed(); });
        bindItems();
        if (hadFocus === "q" || hadFocus === null) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
      }
      function bindItems() {
        menuEl.querySelectorAll(".list input[type=checkbox]").forEach((cb) => cb.addEventListener("change", () => { const v = cb.value; if (cb.checked) { if (!state.sel.includes(v)) state.sel.push(v); } else state.sel = state.sel.filter((x) => x !== v); render(); report(); changed(); }));
      }
    }
    function renderMenuItems() {
      const q = menuQuery.trim().toLowerCase();
      const items = state.values.filter((o) => !q || String(o.v).toLowerCase().includes(q) || (o.label || "").toLowerCase().includes(q));
      const shown = items.slice(0, 400);
      return shown.map((o) => `<label><input type="checkbox" value="${SV.esc(o.v)}" ${state.sel.includes(o.v) ? "checked" : ""}> ${SV.esc(o.v)}${o.label ? ` <span class="muted">${SV.esc(o.label)}</span>` : ""}</label>`).join("")
        + (items.length > shown.length ? `<div class="muted small">… ${items.length - shown.length} more; type to narrow</div>` : "") + (!items.length ? `<div class="muted small">no match${q ? `; press Enter to add "${SV.esc(menuQuery.trim())}" as typed (use * for a wildcard)` : ""}</div>` : "");
    }
    document.addEventListener("click", onDocClick);
    if (opts.portal) { window.addEventListener("scroll", position, true); window.addEventListener("resize", position); }
    render();
    return api;
  };

  // ------------------------------------------------------------------ URL hash state
  SV.hash = {
    get: () => { const o = {}; const h = location.hash.replace(/^#/, ""); if (!h) return o; for (const part of h.split("&")) { const [k, v] = part.split("="); if (k) o[decodeURIComponent(k)] = v == null ? "" : decodeURIComponent(v); } return o; },
    set: (o, replace) => { const parts = []; for (const k in o) if (o[k] != null && o[k] !== "") parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(o[k])); const h = "#" + parts.join("&"); if (replace) history.replaceState(null, "", h); else if (location.hash !== h) location.hash = h; },
    update: (patch) => { const o = SV.hash.get(); Object.assign(o, patch); SV.hash.set(o, true); },
  };

  // ------------------------------------------------------------------ notes
  SV.note = (msg, cls) => `<div class="notice ${cls || "info"} small">${msg}</div>`;
  SV.absent = (src) => SV.note(`<strong>${SV.esc(src)} source absent in this store.</strong> This section needs it; see <a href="config.html#files">the file list</a>.`, "degraded");
  SV.srcLine = function (src) {
    const s = (SV.m.sources || {})[src];
    if (!s) return `<span class="src">${SV.esc(src)}</span>`;
    if (!s.present) return `<span class="src">${SV.esc(src)}: absent</span>`;
    return `<span class="src">${SV.esc(src)} · file ${s.file_id} · ${SV.fmt.ts(s.captured_at)}${s.partial ? " · partial" : ""}</span>`;
  };
  SV.capOf = (src) => ((SV.m.sources || {})[src] || {}).captured_at;
  SV.has = (src) => !!(((SV.m.sources || {})[src] || {}).present);

  // ------------------------------------------------------------------ table helper
  // columns: [{key, label, fmt: name|fn(v,row), num: bool, unit: 'bytes'|'seconds'|..., table: catalog table, title, width,
  //            filter: 'pick' | 'text' (override of the automatic choice)}]
  // opts: rows, columns, allColumns (chooser), limit (default 200), csv (name), rowClass(row), onRow(row, tr), filters (bool),
  //       sort: {key, desc}, total: bool, onRender(api, rows), hashKey (persist column filters in the URL hash as <hashKey>.<col>)
  // Filter row: non-numeric columns get a chip picker (choice list with counts, * wildcards, OR within a column); numeric,
  // byte, duration and timestamp columns keep a text box with >, <, = operators. Filters of different columns combine with AND.
  const NUMERIC_FMTS = new Set(["num", "bytes", "seconds", "ago", "ts", "pct", "frac"]);
  const NULL_TOKEN = "—";
  SV.table = function (el, opts) {
    if (typeof el === "string") el = SV.$(el);
    if (!el) return null;
    const state = {
      rows: opts.rows || [], cols: (opts.columns || []).slice(), all: opts.allColumns || null,
      limit: opts.limit === undefined ? 200 : opts.limit, filters: {}, sort: opts.sort || null, showAll: false,
      filterRow: opts.filters !== false && (opts.rows || []).length > 12,
      meta: {}, pickers: {}, pickMenu: {},
    };
    const api = { state, el };
    const colByKey = (k) => state.cols.find((c) => c.key === k) || (state.all || []).find((c) => c.key === k);
    const fmtCell = (c, v, row) => {
      if (typeof c.fmt === "function") return c.fmt(v, row);
      if (v == null) return SV.fmt.nul(c.table ? SV.nullMeans(c.table, c.key) : (c.nullText || "NULL"));
      if (v === "inf") return SV.fmt.inf();
      switch (c.fmt) {
        case "bytes": return `<span title="${v} bytes">${SV.fmt.bytes(v)}</span>`;
        case "seconds": return `<span title="${v} s">${SV.fmt.seconds(v)}</span>`;
        case "ago": return `<span title="${v} s">${SV.fmt.ago(v)}</span>`;
        case "ts": return SV.fmt.ts(v);
        case "num": return SV.fmt.num(v, c.digits);
        case "pct": return SV.fmt.pct(v, c.digits);
        case "frac": return SV.fmt.frac(v, c.digits);
        case "bool": return SV.fmt.bool(v);
        case "list": return SV.fmt.list(v);
        case "code": return SV.fmt.code(v);
        case "job": return SV.link.job(v);
        case "user": return SV.link.user(v);
        case "account": return SV.link.account(v);
        case "partition": return SV.link.partition(v);
        case "partitions": return SV.link.partitions(v);
        case "qos": return SV.link.qos(v);
        case "node": return SV.link.node(v);
        case "nodes": return SV.link.nodes(v);
        default: return SV.fmt.cell(v, c.key, c.table, c.unit);
      }
    };
    const rawCell = (c, v, row) => {
      if (c.raw) return c.raw(v, row);
      if (v == null) return "";
      if (Array.isArray(v)) return v.join(";");
      if (typeof v === "object") return JSON.stringify(v);
      return String(v);
    };
    const getv = (c, row) => (c.get ? c.get(row) : row[c.key]);
    const unitLabel = (c) => c.unit || (c.table && SV.unitOf(c.table, c.key)) || (c.fmt === "bytes" ? "bytes" : c.fmt === "seconds" || c.fmt === "ago" ? "seconds" : c.fmt === "ts" ? "UTC" : "");
    // filter kind and distinct values per column, computed lazily and cached until update()
    const tok = (v) => (v == null ? NULL_TOKEN : v === true ? "yes" : v === false ? "no" : typeof v === "object" && !Array.isArray(v) ? JSON.stringify(v) : String(v));
    const tokens = (v) => (Array.isArray(v) ? (v.length ? v.map(tok) : [NULL_TOKEN]) : [tok(v)]);
    const meta = (c) => {
      if (state.meta[c.key]) return state.meta[c.key];
      let kind = c.filter;
      if (!kind) {
        if (c.num || (typeof c.fmt === "string" && NUMERIC_FMTS.has(c.fmt))) kind = "text";
        else { let n = 0, numeric = 0; for (const r of state.rows) { const v = getv(c, r); if (v == null || v === "inf") continue; n++; if (typeof v === "number") numeric++; if (n >= 50) break; } kind = n && numeric === n ? "text" : "pick"; }
      }
      const m = { kind, values: [] };
      if (kind === "pick") {
        const counts = new Map();
        for (const r of state.rows) for (const t of tokens(getv(c, r))) counts.set(t, (counts.get(t) || 0) + 1);
        m.values = SV.sortBy(Array.from(counts.keys()), (k) => counts.get(k), true).map((k) => ({ v: k, label: `${counts.get(k).toLocaleString()} rows` }));
      }
      state.meta[c.key] = m; return m;
    };
    const activeFilters = () => Object.keys(state.filters).filter((k) => { const f = state.filters[k]; return f && (typeof f === "string" ? f.trim() : f.sel && f.sel.length); });
    api.filtered = function () {
      let rows = state.rows;
      const fk = activeFilters();
      if (fk.length) {
        rows = rows.filter((r) => fk.every((k) => {
          const c = colByKey(k); if (!c) return true;
          const f = state.filters[k]; const v = getv(c, r);
          if (typeof f !== "string") return tokens(v).some((t) => SV.multiMatch(f.sel, t)); // picker: OR over chips, any list element
          const q = f.toLowerCase();
          const s = (v == null ? "" : (Array.isArray(v) ? v.join(" ") : String(v))).toLowerCase();
          if (q.startsWith(">") || q.startsWith("<")) { const n = parseFloat(q.slice(1)); const x = Number(v); if (Number.isNaN(n) || Number.isNaN(x) || v == null) return false; return q[0] === ">" ? x > n : x < n; }
          if (q.startsWith("=")) return s === q.slice(1);
          return s.includes(q);
        }));
      }
      if (state.sort) {
        const c = state.cols.find((c) => c.key === state.sort.key);
        if (c) rows = SV.sortBy(rows, (r) => { const v = getv(c, r); return v === "inf" ? Infinity : v; }, state.sort.desc);
      }
      return rows;
    };
    const filterText = () => activeFilters().map((k) => { const c = colByKey(k) || { label: k }; const f = state.filters[k]; return typeof f === "string" ? `${c.label || k} ${/^[<>=]/.test(f.trim()) ? f.trim() : "contains “" + f.trim() + "”"}` : `${c.label || k} ∈ {${f.sel.join(", ")}}`; }).join("; ");
    // URL hash persistence (opt-in): <hashKey>.<col> = comma list (picker) or text
    const hashName = (k) => `${opts.hashKey}.${k}`;
    const writeHash = () => { if (!opts.hashKey) return; const patch = {}; for (const c of (state.all || state.cols)) { const f = state.filters[c.key]; patch[hashName(c.key)] = !f ? "" : typeof f === "string" ? f : f.sel.join(","); } for (const k of Object.keys(state.filters)) if (!(hashName(k) in patch)) { const f = state.filters[k]; patch[hashName(k)] = !f ? "" : typeof f === "string" ? f : f.sel.join(","); } SV.hash.update(patch); };
    const readHash = () => { if (!opts.hashKey) return; const h = SV.hash.get(); const pre = opts.hashKey + "."; for (const k in h) if (k.startsWith(pre) && h[k]) { const col = k.slice(pre.length); const c = colByKey(col); if (!c) continue; state.filters[col] = meta(c).kind === "pick" ? { sel: h[k].split(",").map((x) => x.trim()).filter(Boolean) } : h[k]; } };
    readHash();
    api.setFilter = function (key, value) { // value: string (text) or array (picker chips) or null
      if (value == null || value === "" || (Array.isArray(value) && !value.length)) delete state.filters[key];
      else state.filters[key] = Array.isArray(value) ? { sel: value.slice() } : value;
      writeHash(); return api.render();
    };
    api.csv = function () {
      const rows = api.filtered();
      const head = state.cols.map((c) => { const u = unitLabel(c); return '"' + (c.label || c.key) + (u ? ` (${u})` : "") + '"'; }).join(",");
      const lines = rows.map((r) => state.cols.map((c) => '"' + rawCell(c, getv(c, r), r).replace(/"/g, '""') + '"').join(","));
      const blob = new Blob(["﻿" + head + "\n" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = (opts.csv || "table") + ".csv"; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    };
    api.render = function () {
      for (const k in state.pickers) state.pickers[k].destroy(); state.pickers = {};
      const rows = api.filtered();
      const shown = state.showAll || state.limit == null ? rows : rows.slice(0, state.limit);
      const ft = filterText();
      let h = `<div class="sv-tablewrap"><div class="sv-toolbar">`;
      h += `<span>${rows.length.toLocaleString()} row${rows.length === 1 ? "" : "s"}${rows.length !== state.rows.length ? ` (of ${state.rows.length.toLocaleString()})` : ""}${shown.length < rows.length ? `, showing ${shown.length}` : ""}</span>`;
      if (shown.length < rows.length) h += `<button type="button" data-act="all">show all</button>`;
      else if (state.showAll && state.limit != null && rows.length > state.limit) h += `<button type="button" data-act="less">show ${state.limit}</button>`;
      if (opts.csv !== false) h += `<button type="button" data-act="csv">CSV</button>`;
      if (state.all) {
        h += `<details><summary>columns</summary><div>` + state.all.map((c) => `<label><input type="checkbox" data-col="${SV.esc(c.key)}" ${state.cols.some((x) => x.key === c.key) ? "checked" : ""}> ${SV.esc(c.label || c.key)}${unitLabel(c) ? ` <span class="muted">(${unitLabel(c)})</span>` : ""}</label>`).join("") + `</div></details>`;
      }
      if (ft) h += `<button type="button" data-act="clearf">clear filters</button><span class="sv-filtertext" title="${SV.esc(ft)}">filters: ${SV.esc(ft)}</span>`;
      h += `</div><div class="table-scroll${opts.short ? " short" : ""}"><table class="sv-table${opts.compact ? " compact" : ""}"><thead><tr>`;
      for (const c of state.cols) {
        const sorted = state.sort && state.sort.key === c.key ? (state.sort.desc ? "descending" : "ascending") : "none";
        const u = unitLabel(c);
        h += `<th class="${c.num ? "num" : ""}" data-key="${SV.esc(c.key)}" aria-sort="${sorted}" title="${SV.esc(c.title || c.key)}">${SV.esc(c.label || c.key)}${u && opts.units !== false ? ` <span class="unit">${SV.esc(u === "UTC" ? "" : u)}</span>` : ""}</th>`;
      }
      h += `</tr>`;
      if (state.filterRow) {
        h += `<tr class="sv-filters">` + state.cols.map((c) => {
          const m = meta(c); const f = state.filters[c.key];
          if (m.kind === "pick") return `<th><div data-pick="${SV.esc(c.key)}"></div></th>`;
          return `<th><input type="search" data-filter="${SV.esc(c.key)}" value="${SV.esc(typeof f === "string" ? f : "")}" placeholder="${c.num || NUMERIC_FMTS.has(c.fmt) ? "> < =" : "filter"}" title="text: substring; =exact; >n or <n for numbers" aria-label="filter ${SV.esc(c.label || c.key)}"></th>`;
        }).join("") + `</tr>`;
      }
      h += `</thead><tbody>`;
      if (!shown.length) h += `<tr><td colspan="${state.cols.length}" class="sv-empty">${SV.esc(opts.empty || "no rows")}</td></tr>`;
      const parts = [];
      shown.forEach((r, i) => {
        const cls = opts.rowClass ? opts.rowClass(r) : "";
        parts.push(`<tr data-i="${i}"${cls ? ` class="${cls}"` : ""}>` + state.cols.map((c) => `<td class="${c.num ? "num" : ""}${c.clip ? " clip" : ""}${c.wrap ? " wrap" : ""}">${fmtCell(c, getv(c, r), r)}</td>`).join("") + `</tr>`);
      });
      h += parts.join("") + `</tbody>`;
      if (opts.total) {
        h += `<tfoot><tr>` + state.cols.map((c, i) => { if (i === 0) return `<th>Total (${rows.length})</th>`; if (!c.num || c.noTotal) return `<th></th>`; const s = SV.sum(rows, (r) => { const v = getv(c, r); return typeof v === "number" ? v : 0; }); return `<th class="num">${fmtCell(c, s, null)}</th>`; }).join("") + `</tr></tfoot>`;
      }
      h += `</table></div></div>`;
      el.innerHTML = h;
      api.shown = shown;
      // events
      el.querySelector(".sv-toolbar").addEventListener("click", (ev) => {
        const b = ev.target.closest("button"); if (!b) return;
        const act = b.dataset.act;
        if (act === "all") { state.showAll = true; api.render(); }
        else if (act === "less") { state.showAll = false; api.render(); }
        else if (act === "csv") api.csv();
        else if (act === "clearf") { state.filters = {}; state.pickMenu = {}; writeHash(); api.render(); }
      });
      el.querySelectorAll(".sv-toolbar input[data-col]").forEach((cb) => cb.addEventListener("change", () => {
        const key = cb.dataset.col; const def = state.all.find((c) => c.key === key);
        if (cb.checked) { if (!state.cols.some((c) => c.key === key)) state.cols.push(def); }
        else state.cols = state.cols.filter((c) => c.key !== key);
        api.render();
      }));
      el.querySelectorAll("thead tr:first-child th").forEach((th) => th.addEventListener("click", () => {
        const key = th.dataset.key;
        if (state.sort && state.sort.key === key) state.sort = state.sort.desc ? null : { key, desc: true };
        else state.sort = { key, desc: false };
        api.render();
      }));
      el.querySelectorAll("input[data-filter]").forEach((inp) => {
        let t; inp.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => { state.filters[inp.dataset.filter] = inp.value; writeHash(); const pos = inp.selectionStart; api.render(); const again = el.querySelector(`input[data-filter="${inp.dataset.filter}"]`); if (again) { again.focus(); try { again.setSelectionRange(pos, pos); } catch (e) {} } }, 250); });
      });
      el.querySelectorAll("div[data-pick]").forEach((cell) => {
        const key = cell.dataset.pick; const c = colByKey(key); const m = meta(c); const f = state.filters[key];
        state.pickers[key] = SV.multiPick(cell, { values: m.values, selected: f && typeof f !== "string" ? f.sel : [], placeholder: "any", compact: true, portal: true,
          menu: state.pickMenu[key], onMenu: (ms) => { state.pickMenu[key] = ms.open ? ms : null; },
          onChange: (sel) => { if (sel.length) state.filters[key] = { sel }; else delete state.filters[key]; writeHash(); api.render(); } });
      });
      if (opts.onRow) el.querySelectorAll("tbody tr[data-i]").forEach((tr) => tr.addEventListener("click", (ev) => { if (ev.target.closest("a")) return; opts.onRow(shown[Number(tr.dataset.i)], tr); }));
      SV.applyTz(el);
      if (opts.onRender) opts.onRender(api, rows); // lets a chart follow the table's filtered rows
      return api;
    };
    api.update = function (rows) { state.rows = rows; state.showAll = false; state.meta = {}; return api.render(); };
    return api.render();
  };

  // simple key/value grid
  SV.kv = function (pairs) {
    return `<dl class="kv">` + pairs.filter((p) => p).map(([k, v, title]) => `<dt${title ? ` title="${SV.esc(title)}"` : ""}>${k}</dt><dd>${v == null ? SV.fmt.nul() : v}</dd>`).join("") + `</dl>`;
  };

  // ------------------------------------------------------------------ Plotly defaults
  SV.plotConfig = { displaylogo: false, responsive: true, modeBarButtonsToRemove: ["lasso2d", "select2d", "autoScale2d", "toggleSpikelines"], toImageButtonOptions: { format: "png", scale: 2 } };
  SV.layout = function (over) {
    const t = SV.theme();
    const base = {
      font: { family: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', size: 12, color: t.ink2 },
      paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)",
      margin: { l: 60, r: 16, t: 36, b: 48 }, hovermode: "closest",
      hoverlabel: { bgcolor: t.surface, bordercolor: t.axis, font: { color: t.ink, size: 12 } },
      colorway: t.series, bargap: 0.35, bargroupgap: 0.08,
      xaxis: { gridcolor: t.grid, zerolinecolor: t.axis, linecolor: t.axis, tickfont: { color: t.muted }, automargin: true },
      yaxis: { gridcolor: t.grid, zerolinecolor: t.axis, linecolor: t.axis, tickfont: { color: t.muted }, automargin: true },
      legend: { orientation: "h", y: -0.18, x: 0, font: { color: t.ink2 } },
      title: { font: { size: 13, color: t.ink2 }, x: 0, xanchor: "left" },
    };
    const out = Object.assign({}, base, over || {});
    if (over && over.xaxis) out.xaxis = Object.assign({}, base.xaxis, over.xaxis);
    if (over && over.yaxis) out.yaxis = Object.assign({}, base.yaxis, over.yaxis);
    for (const k in over || {}) if (/^(x|y)axis\d+$/.test(k)) out[k] = Object.assign({}, base[k[0] + "axis"], over[k]);
    if (over && over.margin) out.margin = Object.assign({}, base.margin, over.margin);
    if (over && over.legend) out.legend = Object.assign({}, base.legend, over.legend);
    if (over && over.title && typeof over.title === "string") out.title = Object.assign({}, base.title, { text: over.title });
    // plotly.js 4 ignores a plain-string axis title; normalise every axis title to {text}
    for (const k in out) if (/^(x|y)axis\d*$/.test(k) && out[k] && typeof out[k].title === "string") out[k] = Object.assign({}, out[k], { title: { text: out[k].title, font: { size: 12, color: t.ink2 } } });
    return out;
  };
  SV.barLine = () => ({ width: 2, color: SV.theme().surface }); // 2px surface gap between fills
  SV.plot = function (el, traces, layout, config) {
    if (typeof el === "string") el = SV.$(el);
    if (!el) return;
    if (!window.Plotly) { el.innerHTML = SV.note("Plotly failed to load (assets/plotly.min.js)."); return; }
    // an element whose plot was replaced by text (emptyChart / a note) still carries Plotly state; purge it first
    if (el._fullLayout && !el.querySelector(".plot-container")) { try { Plotly.purge(el); } catch (e) {} el.innerHTML = ""; }
    try { Plotly.react(el, traces, SV.layout(layout), Object.assign({}, SV.plotConfig, config || {})); }
    catch (e) { console.error(e); el.innerHTML = SV.note("chart error: " + SV.esc(e.message), "degraded"); }
    return el;
  };
  SV.emptyChart = (el, msg) => { if (typeof el === "string") el = SV.$(el); if (!el) return; if (window.Plotly && el._fullLayout) { try { Plotly.purge(el); } catch (e) {} } el.innerHTML = `<div class="sv-empty">${SV.esc(msg || "no data")}</div>`; };
  // horizontal bar helper: items [{label, value, color, hover}]
  SV.hbar = function (el, items, opts) {
    opts = opts || {};
    const t = SV.theme();
    const trace = {
      type: "bar", orientation: "h", y: items.map((i) => i.label), x: items.map((i) => i.value),
      marker: { color: items.map((i) => i.color || t.series[0]), line: SV.barLine() },
      text: opts.labels ? items.map((i) => SV.fmt.num(i.value)) : undefined, textposition: "outside", cliponaxis: false,
      hovertemplate: "%{y}: %{x:,}" + (opts.unit ? " " + opts.unit : "") + "<extra></extra>", customdata: items.map((i) => i.hover || ""),
    };
    if (items.some((i) => i.hover)) trace.hovertemplate = "%{y}: %{x:,}<br>%{customdata}<extra></extra>";
    const h = Math.max(200, 28 * items.length + 70);
    SV.plot(el, [trace], { height: h, title: opts.title, margin: { l: 10, r: 60 }, yaxis: { autorange: "reversed", automargin: true, type: "category" }, xaxis: { title: opts.xTitle || "", rangemode: "tozero" }, showlegend: false });
  };
  SV.redrawOnTheme = function (fn) {
    if (window.matchMedia) { try { window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", fn); } catch (e) {} }
  };

  // ------------------------------------------------------------------ segmented capacity bar (allocated / available / unavailable)
  // parts: [{label, value, cls:'serious'|'good'|'critical'|'warning', hatch}], fmt: fn(value)
  SV.segbar = function (parts, fmt) {
    const total = SV.sum(parts, (p) => p.value) || 1;
    const col = { serious: SV.pal.status.serious, good: SV.pal.status.good, critical: SV.pal.status.critical, warning: SV.pal.status.warning, gray: SV.pal.gray };
    let h = `<div class="segbar" role="img" aria-label="${SV.esc(parts.map((p) => `${p.label} ${fmt(p.value)}`).join(", "))}">`;
    for (const p of parts) {
      if (!p.value) continue;
      const w = (100 * p.value / total);
      const dark = p.cls === "warning";
      h += `<div class="${p.hatch ? "hatch " : ""}${dark ? "dark" : ""}" style="flex:${w} 0 0;background:${col[p.cls] || SV.pal.gray}" title="${SV.esc(p.label)}: ${SV.esc(fmt(p.value))} (${w.toFixed(1)} %)">${w > 9 ? SV.esc((100 * p.value / total).toFixed(0) + " %") : ""}</div>`;
    }
    h += `</div><div class="legend">` + parts.map((p) => `<span><i class="swatch ${p.hatch ? "hatch" : ""}" style="background:${col[p.cls] || SV.pal.gray}"></i>${SV.esc(p.label)} ${SV.esc(fmt(p.value))}</span>`).join("") + `</div>`;
    return h;
  };

  // ------------------------------------------------------------------ feature expressions (§6.6): a, a&b, a|b, [a|b]
  SV.featurePredicate = function (expr) {
    if (!expr) return { status: "ok", test: () => true };
    let e = expr.trim(); if (e.startsWith("[") && e.endsWith("]")) e = e.slice(1, -1);
    if ((e.includes("&") && e.includes("|")) || /[()*#%]/.test(e)) return { status: "skip", test: null };
    if (e.includes("&")) { const names = e.split("&").map((s) => s.trim()).filter(Boolean); return { status: "ok", test: (f) => names.every((n) => f.has(n)) }; }
    if (e.includes("|")) { const names = e.split("|").map((s) => s.trim()).filter(Boolean); return { status: "ok", test: (f) => names.some((n) => f.has(n)) }; }
    return { status: "ok", test: (f) => f.has(e) };
  };

  // bucket helpers (Queue Explorer / History)
  SV.bucket = {
    nodes: (n) => (n == null ? "—" : n <= 1 ? "1" : n <= 4 ? "2–4" : n <= 16 ? "5–16" : "17+"),
    nodesOrder: ["1", "2–4", "5–16", "17+", "—"],
    cpus: (n) => (n == null ? "—" : n <= 1 ? "1" : n <= 8 ? "2–8" : n <= 32 ? "9–32" : n <= 128 ? "33–128" : "129+"),
    cpusOrder: ["1", "2–8", "9–32", "33–128", "129+", "—"],
    mem: (b) => { if (b == null) return "—"; const g = b / 1073741824; return g <= 8 ? "≤ 8 GiB" : g <= 32 ? "≤ 32 GiB" : g <= 128 ? "≤ 128 GiB" : g <= 512 ? "≤ 512 GiB" : "> 512 GiB"; },
    memOrder: ["≤ 8 GiB", "≤ 32 GiB", "≤ 128 GiB", "≤ 512 GiB", "> 512 GiB", "—"],
    tl: (s, unl) => { if (unl) return "unlimited"; if (s == null) return "—"; const h = s / 3600; return h <= 1 ? "≤ 1 h" : h <= 4 ? "≤ 4 h" : h <= 12 ? "≤ 12 h" : h <= 24 ? "≤ 1 d" : h <= 168 ? "≤ 7 d" : "> 7 d"; },
    tlOrder: ["≤ 1 h", "≤ 4 h", "≤ 12 h", "≤ 1 d", "≤ 7 d", "> 7 d", "unlimited", "—"],
  };

  // ------------------------------------------------------------------ boot
  document.addEventListener("DOMContentLoaded", () => {
    SV.initTz();
    const u = SV.$("#tz-utc"), l = SV.$("#tz-local");
    if (u) u.addEventListener("click", () => SV.setTz("utc"));
    if (l) { l.title = "local zone: " + SV.tz.zone; l.addEventListener("click", () => SV.setTz("local")); }
    SV.applyTz();
    if (SV.m.jobs_split && D.jobs && D.jobs_done) D.jobs = D.jobs.concat(D.jobs_done);
  });
})();
